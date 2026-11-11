import type { SupabaseClient } from '@supabase/supabase-js';
import {
  materializeReservedBlobCandidates,
  pickPreferredExtractionBlob,
} from '@/lib/blobExtractionSelection';
import {
  bindNormalizationToPublishedAuthority,
  type SourceBoundNormalizationPublication,
} from '@/lib/server/sourceBoundNormalizationPublication';

type BlobRow = {
  id: string;
  created_at: string | null;
  data: Record<string, unknown> | null;
};

type ReservedCandidate = {
  reservation_id: string;
  candidate_id: string;
  candidate_created_at: string | null;
  authority_version: number | string;
  candidate_rank: number;
};

type PublishedCandidate = {
  extraction_id: string;
  preferred_extraction_id: string | null;
  authority_version: number | string;
  created_at: string | null;
};

const CANDIDATE_PAGE_SIZE = 500;

/** A deliberate authority refusal. Callers must reread before recomputing; never replay stale inputs. */
export class BlobExtractionAuthorityConflict extends Error {
  readonly code = '55000';

  constructor(readonly stage: 'reserve' | 'publish', message: string) {
    super(`Failed to ${stage} extraction authority: ${message}`);
    this.name = 'BlobExtractionAuthorityConflict';
  }
}

/**
 * The blob and its A1 authority committed, but the normalized facts could not be
 * bound to that authority version. The previous fact generation stays active and
 * the A2 read boundary reports it stale; callers must not report success.
 */
export class NormalizationBindingFailure extends Error {
  readonly code: string | null;

  constructor(readonly extractionId: string, readonly authorityVersion: string, cause: unknown) {
    super(`Extraction ${extractionId} published at authority version ${authorityVersion}, `
      + `but its normalized facts were not bound: ${cause instanceof Error ? cause.message : String(cause)}`,
    { cause });
    this.name = 'NormalizationBindingFailure';
    this.code = (cause as { code?: unknown } | null)?.code === '55000' ? '55000' : null;
  }
}

function publicationFailure(
  stage: 'reserve' | 'publish',
  error: { code?: string; message: string } | null,
): Error {
  if (error?.code === '55000') {
    return new BlobExtractionAuthorityConflict(stage, error.message);
  }
  return new Error(`Failed to ${stage} extraction ${stage === 'reserve' ? 'publication' : 'authority'}: ${error?.message ?? 'empty response'}`);
}

function canonicalAuthorityVersion(value: number | string): string {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    throw new Error('Invalid extraction authority version');
  }
  const version = String(value);
  if (!/^(0|[1-9][0-9]*)$/.test(version)) {
    throw new Error('Invalid extraction authority version');
  }
  return version;
}

async function readCompleteBlobCandidateSet(
  admin: SupabaseClient,
  documentId: string,
): Promise<BlobRow[]> {
  const rows: BlobRow[] = [];
  for (let offset = 0; ;) {
    const { data, error } = await admin
      .from('document_extractions')
      .select('id, created_at, data')
      .eq('document_id', documentId)
      .is('field_key', null)
      .order('created_at', { ascending: false, nullsFirst: true })
      .order('id', { ascending: false })
      .range(offset, offset + CANDIDATE_PAGE_SIZE - 1);
    if (error || !data) {
      throw new Error(`Failed to read complete extraction candidate set: ${error?.message ?? 'empty response'}`);
    }
    if (data.length === 0) return rows;
    rows.push(...data as BlobRow[]);
    offset += data.length;
  }
}

async function publishBlobExtraction(
  admin: SupabaseClient,
  params: {
    operation: 'insert' | 'update';
    documentId: string;
    organizationId: string;
    candidateData: Record<string, unknown>;
    targetExtractionId?: string;
    expectedTargetData?: Record<string, unknown>;
  },
): Promise<BlobPublicationResult> {
  const { data: reservedData, error: reserveError } = await admin.rpc(
    'reserve_blob_extraction_publication',
    {
      p_document_id: params.documentId,
      p_organization_id: params.organizationId,
      p_operation: params.operation,
      p_candidate_data: params.candidateData,
      p_target_extraction_id: params.targetExtractionId ?? null,
      p_expected_target_data: params.expectedTargetData ?? null,
    },
  ).single();
  if (reserveError || !reservedData) {
    throw publicationFailure('reserve', reserveError);
  }
  const reserved = reservedData as ReservedCandidate;
  if (!reserved.reservation_id || !reserved.candidate_id
    || !Number.isSafeInteger(reserved.candidate_rank)
    || (reserved.candidate_created_at !== null && typeof reserved.candidate_created_at !== 'string')) {
    throw new Error('Invalid extraction publication reservation');
  }
  const reservedVersion = canonicalAuthorityVersion(reserved.authority_version);

  // The database orders candidates and ranks its reserved candidate. TypeScript
  // applies the sole usability predicate; the publish RPC validates this entire
  // ordered identity set before committing either the blob or authority pointer.
  const existing = await readCompleteBlobCandidateSet(admin, params.documentId);
  const candidate: BlobRow = {
    id: reserved.candidate_id,
    created_at: reserved.candidate_created_at,
    data: params.candidateData,
  };
  const candidates = materializeReservedBlobCandidates(
    existing,
    candidate,
    reserved.candidate_rank,
    params.operation,
  );
  const preferred = pickPreferredExtractionBlob(candidates);
  const { data: publishedData, error: publishError } = await admin.rpc(
    'publish_blob_extraction_reservation',
    {
      p_reservation_id: reserved.reservation_id,
      p_expected_version: reservedVersion,
      p_candidate_ids: candidates.map((row) => row.id),
      p_preferred_extraction_id: preferred?.id ?? null,
    },
  ).single();
  if (publishError || !publishedData) {
    throw publicationFailure('publish', publishError);
  }
  const published = publishedData as PublishedCandidate;
  if (published.extraction_id !== reserved.candidate_id
    || published.preferred_extraction_id !== (preferred?.id ?? null)
    || published.created_at !== reserved.candidate_created_at) {
    throw new Error('Extraction publication response does not match the reserved candidate');
  }
  const publishedVersion = canonicalAuthorityVersion(published.authority_version);
  if (BigInt(publishedVersion) !== BigInt(reservedVersion) + BigInt(1)) {
    throw new Error('Extraction publication did not advance authority version exactly once');
  }
  // Every committed authority advance rebinds normalization to the preferred
  // blob at exactly this version (A2). `preferred` is the candidate A1 just
  // verified, carrying its stored data.
  let normalization: SourceBoundNormalizationPublication | null;
  try {
    normalization = await bindNormalizationToPublishedAuthority(admin, {
      organizationId: params.organizationId,
      documentId: params.documentId,
      authorityVersion: publishedVersion,
      preferred: preferred ? { id: preferred.id, data: preferred.data } : null,
    });
  } catch (error) {
    throw new NormalizationBindingFailure(published.extraction_id, publishedVersion, error);
  }
  return {
    extraction: { id: published.extraction_id, created_at: published.created_at, data: params.candidateData },
    authorityVersion: publishedVersion,
    preferredExtractionId: published.preferred_extraction_id,
    normalization,
  };
}

export type BlobPublicationResult = {
  extraction: BlobRow;
  authorityVersion: string;
  preferredExtractionId: string | null;
  normalization: SourceBoundNormalizationPublication | null;
};

export async function publishNewBlobExtraction(
  admin: SupabaseClient,
  params: { documentId: string; organizationId: string; data: Record<string, unknown> },
): Promise<BlobPublicationResult> {
  return publishBlobExtraction(admin, {
    operation: 'insert',
    documentId: params.documentId,
    organizationId: params.organizationId,
    candidateData: params.data,
  });
}

export async function publishUpdatedBlobExtraction(
  admin: SupabaseClient,
  params: {
    documentId: string;
    organizationId: string;
    extractionId: string;
    expectedData: Record<string, unknown>;
    data: Record<string, unknown>;
  },
): Promise<void> {
  await publishBlobExtraction(admin, {
    operation: 'update',
    documentId: params.documentId,
    organizationId: params.organizationId,
    targetExtractionId: params.extractionId,
    expectedTargetData: params.expectedData,
    candidateData: params.data,
  });
}
