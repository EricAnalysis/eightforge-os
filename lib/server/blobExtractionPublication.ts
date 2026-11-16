import type { SupabaseClient } from '@supabase/supabase-js';
import { sha256Hex } from '@/lib/extraction/domain/hash';
import {
  materializeReservedBlobCandidates,
  pickPreferredExtractionBlob,
} from '@/lib/blobExtractionSelection';
import {
  bindNormalizationToPublishedAuthority,
  buildLegacyFactRows,
  buildNormalizationCandidates,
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
  publication_id: string;
  source_artifact_id: string;
  replayed: boolean;
  preferred_payload_snapshot: Record<string, unknown>;
  extraction_payload_snapshot: Record<string, unknown>;
};

export type VerifiedExtractionSource = Readonly<{
  sourceArtifactId: string;
  sourceSha256: string;
  storageObjectVersion: string;
}>;

/** Keep unverifiable extraction output inspectable without advancing authority. */
export async function preserveUnboundExtractionCandidate(
  admin: SupabaseClient,
  params: { organizationId: string; documentId: string; requestId: string;
    data: Record<string, unknown>; reason: string },
): Promise<string> {
  const { data, error } = await admin.rpc('preserve_unbound_extraction_candidate', {
    p_organization_id: params.organizationId,
    p_document_id: params.documentId,
    p_request_id: params.requestId,
    p_payload: params.data,
    p_reason: params.reason,
  });
  if (error || typeof data !== 'string') {
    throw new Error(`Failed to preserve unbound extraction: ${error?.message ?? 'invalid response'}`);
  }
  return data;
}

const CANDIDATE_PAGE_SIZE = 500;

/**
 * The database-held canonical authority mode. 'shadow' keeps the existing
 * production writes as the only authority; the database requires
 * 'authoritative' for any A1/A2 authority. Anything else fails closed.
 */
export type CanonicalAuthorityMode = 'shadow' | 'authoritative';

export class CanonicalAuthorityModeUnavailable extends Error {
  constructor(detail: string) {
    super(`Canonical extraction authority mode is unavailable: ${detail}`);
    this.name = 'CanonicalAuthorityModeUnavailable';
  }
}

export async function readCanonicalAuthorityMode(admin: SupabaseClient): Promise<CanonicalAuthorityMode> {
  const { data, error } = await admin.rpc('read_canonical_authority_mode');
  if (error) throw new CanonicalAuthorityModeUnavailable(error.message);
  if (data !== 'shadow' && data !== 'authoritative') {
    throw new CanonicalAuthorityModeUnavailable(`unexpected mode ${JSON.stringify(data)}`);
  }
  return data;
}

export type ShadowBlobPublicationResult = Readonly<{
  mode: 'shadow';
  extraction: BlobRow;
  replayed: boolean;
  factsReplaced: number;
  shadowGenerationId: string | null;
  shadowStatus: string | null;
}>;

export type ProcessedBlobPublicationResult =
  | (BlobPublicationResult & { mode: 'authoritative' })
  | ShadowBlobPublicationResult;

/**
 * Shadow-only write: the existing production blob insert (and, for document
 * processing, its fact replacement), with non-authoritative A2 diagnostics
 * recorded beside it. Never touches A1/A2 authority.
 */
async function publishShadowBlobExtraction(
  admin: SupabaseClient,
  params: {
    documentId: string; organizationId: string; requestId: string;
    data: Record<string, unknown>; legacyFactPayload: Record<string, unknown> | null;
    sourceArtifactId: string | null;
  },
): Promise<ShadowBlobPublicationResult> {
  const candidates = buildNormalizationCandidates({
    organizationId: params.organizationId, documentId: params.documentId,
    sourceArtifactId: params.sourceArtifactId, payload: params.data,
  });
  const legacyFacts = params.legacyFactPayload
    ? buildLegacyFactRows({ organizationId: params.organizationId, documentId: params.documentId,
      payload: params.legacyFactPayload })
    : [];
  const { data, error } = await admin.rpc('publish_shadow_blob_extraction', {
    p_organization_id: params.organizationId,
    p_document_id: params.documentId,
    p_request_id: params.requestId,
    p_data: params.data,
    p_source_artifact_id: params.sourceArtifactId,
    p_replace_facts: params.legacyFactPayload !== null,
    p_legacy_facts: legacyFacts,
    p_candidates: candidates,
  }).single();
  if (error || !data) {
    throw new Error(`Failed to write shadow extraction: ${error?.message ?? 'empty response'}`);
  }
  const row = data as Record<string, unknown>;
  if (typeof row.extraction_id !== 'string' || typeof row.replayed !== 'boolean'
    || typeof row.facts_replaced !== 'number') {
    throw new Error('Invalid shadow extraction acknowledgement');
  }
  return {
    mode: 'shadow',
    extraction: { id: row.extraction_id, created_at: (row.created_at as string | null) ?? null,
      data: params.data },
    replayed: row.replayed,
    factsReplaced: row.facts_replaced,
    shadowGenerationId: typeof row.shadow_generation_id === 'string' ? row.shadow_generation_id : null,
    shadowStatus: typeof row.shadow_status === 'string' ? row.shadow_status : null,
  };
}

/**
 * The existing production fact replacement for a document that writes no blob
 * (spreadsheet transaction data). Shadow-only; returns null in authoritative
 * mode, where such a document has no A1 source to bind facts to.
 */
export async function replaceShadowLegacyFacts(
  admin: SupabaseClient,
  params: { documentId: string; organizationId: string; legacyFactPayload: Record<string, unknown> },
): Promise<number | null> {
  if (await readCanonicalAuthorityMode(admin) !== 'shadow') return null;
  const facts = buildLegacyFactRows({ organizationId: params.organizationId,
    documentId: params.documentId, payload: params.legacyFactPayload });
  const { data, error } = await admin.rpc('replace_shadow_legacy_facts', {
    p_organization_id: params.organizationId,
    p_document_id: params.documentId,
    p_legacy_facts: facts,
  });
  if (error || typeof data !== 'number') {
    throw new Error(`Failed to replace shadow facts: ${error?.message ?? 'invalid response'}`);
  }
  return data;
}

/**
 * The single entry point for a newly processed extraction. The database mode
 * selects the path and every write re-checks it, so a stale read only refuses.
 *
 * shadow:        the existing production write; a verified source is optional,
 *                as it was before Gate 3.
 * authoritative: A1 publication and A2 binding; an unverifiable source is
 *                preserved as a diagnostic candidate and the job fails.
 */
export async function publishProcessedBlobExtraction(
  admin: SupabaseClient,
  params: {
    documentId: string; organizationId: string; requestId: string;
    data: Record<string, unknown>;
    /** The payload the existing writer normalized into facts, or null if it wrote none. */
    legacyFactPayload: Record<string, unknown> | null;
    verifiedSource: VerifiedExtractionSource | null;
    unverifiedSource?: { code: string; safeMessage: string };
  },
): Promise<ProcessedBlobPublicationResult> {
  const mode = await readCanonicalAuthorityMode(admin);
  if (mode === 'shadow') {
    return publishShadowBlobExtraction(admin, {
      documentId: params.documentId, organizationId: params.organizationId,
      requestId: params.requestId, data: params.data,
      legacyFactPayload: params.legacyFactPayload,
      sourceArtifactId: params.verifiedSource?.sourceArtifactId ?? null,
    });
  }
  if (!params.verifiedSource) {
    await preserveUnboundExtractionCandidate(admin, {
      organizationId: params.organizationId, documentId: params.documentId,
      requestId: params.requestId, data: params.data,
      reason: params.unverifiedSource?.code ?? 'source_identity_unavailable',
    });
    throw new Error(`Extraction source identity is unavailable: ${
      params.unverifiedSource?.safeMessage ?? 'no verified source'}`);
  }
  return {
    mode: 'authoritative',
    ...await publishNewBlobExtraction(admin, {
      documentId: params.documentId, organizationId: params.organizationId,
      data: params.data, verifiedSource: params.verifiedSource, requestId: params.requestId,
    }),
  };
}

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

export async function readCompleteBlobCandidateSet(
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
    verifiedSource?: VerifiedExtractionSource;
    requestId: string;
    reason: string;
  },
): Promise<BlobPublicationResult> {
  if (params.operation === 'update') {
    const { data: replayData, error: replayError } = await admin.rpc(
      'read_verified_blob_publication_replay', {
        p_organization_id: params.organizationId,
        p_document_id: params.documentId,
        p_operation: params.operation,
        p_target_extraction_id: params.targetExtractionId ?? null,
        p_candidate_data: params.candidateData,
        p_source_artifact_id: params.verifiedSource?.sourceArtifactId ?? null,
        p_source_sha256: params.verifiedSource?.sourceSha256 ?? null,
        p_storage_object_version: params.verifiedSource?.storageObjectVersion ?? null,
        p_request_id: params.requestId,
        p_reason: params.reason,
      },
    ).maybeSingle();
    if (replayError) throw publicationFailure('publish', replayError);
    if (replayData) {
      const replay = replayData as PublishedCandidate & {
        publication_id: string;
        source_artifact_id: string;
        preferred_payload_snapshot: Record<string, unknown>;
        extraction_payload_snapshot: Record<string, unknown>;
      };
      const authorityVersion = canonicalAuthorityVersion(replay.authority_version);
      if (!replay.publication_id || !replay.source_artifact_id || !replay.preferred_extraction_id
        || !replay.extraction_payload_snapshot || !replay.preferred_payload_snapshot) {
        throw new Error('Invalid extraction publication replay response');
      }
      let normalization: SourceBoundNormalizationPublication | null;
      try {
        normalization = await bindNormalizationToPublishedAuthority(admin, {
          organizationId: params.organizationId,
          documentId: params.documentId,
          authorityVersion,
          publicationId: replay.publication_id,
          sourceArtifactId: replay.source_artifact_id,
          preferred: { id: replay.preferred_extraction_id, data: replay.preferred_payload_snapshot },
        });
      } catch (error) {
        throw new NormalizationBindingFailure(replay.extraction_id, authorityVersion, error);
      }
      return {
        extraction: { id: replay.extraction_id, created_at: replay.created_at,
          data: replay.extraction_payload_snapshot },
        authorityVersion, publicationId: replay.publication_id,
        preferredExtractionId: replay.preferred_extraction_id, normalization,
      };
    }
  }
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
    'publish_verified_blob_extraction_reservation',
    {
      p_reservation_id: reserved.reservation_id,
      p_expected_version: reservedVersion,
      p_candidate_ids: candidates.map((row) => row.id),
      p_preferred_extraction_id: preferred?.id ?? null,
      p_source_artifact_id: params.verifiedSource?.sourceArtifactId ?? null,
      p_source_sha256: params.verifiedSource?.sourceSha256 ?? null,
      p_storage_object_version: params.verifiedSource?.storageObjectVersion ?? null,
      p_request_id: params.requestId,
      p_reason: params.reason,
    },
  ).single();
  if (publishError || !publishedData) {
    throw publicationFailure('publish', publishError);
  }
  const published = publishedData as PublishedCandidate;
  if (!published.publication_id || !published.source_artifact_id || typeof published.replayed !== 'boolean'
    || !published.preferred_payload_snapshot || !published.extraction_payload_snapshot
    || (!published.replayed && (published.extraction_id !== reserved.candidate_id
    || published.preferred_extraction_id !== (preferred?.id ?? null)
    || published.created_at !== reserved.candidate_created_at))) {
    throw new Error('Extraction publication response does not match the reserved candidate');
  }
  const publishedVersion = canonicalAuthorityVersion(published.authority_version);
  if (!published.replayed && BigInt(publishedVersion) !== BigInt(reservedVersion) + BigInt(1)) {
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
      publicationId: published.publication_id,
      sourceArtifactId: published.source_artifact_id,
      preferred: published.preferred_extraction_id
        ? { id: published.preferred_extraction_id, data: published.preferred_payload_snapshot }
        : null,
    });
  } catch (error) {
    throw new NormalizationBindingFailure(published.extraction_id, publishedVersion, error);
  }
  return {
    extraction: { id: published.extraction_id, created_at: published.created_at,
      data: published.extraction_payload_snapshot },
    authorityVersion: publishedVersion,
    publicationId: published.publication_id,
    preferredExtractionId: published.preferred_extraction_id,
    normalization,
  };
}

export type BlobPublicationResult = {
  extraction: BlobRow;
  authorityVersion: string;
  publicationId: string;
  preferredExtractionId: string | null;
  normalization: SourceBoundNormalizationPublication | null;
};

export async function publishNewBlobExtraction(
  admin: SupabaseClient,
  params: { documentId: string; organizationId: string; data: Record<string, unknown>;
    verifiedSource: VerifiedExtractionSource; requestId: string },
): Promise<BlobPublicationResult> {
  if (!params.verifiedSource?.sourceArtifactId || !params.verifiedSource.sourceSha256
    || !params.verifiedSource.storageObjectVersion || !params.requestId) {
    throw new Error('Verified source and stable request identity are required for extraction authority');
  }
  return publishBlobExtraction(admin, {
    operation: 'insert',
    documentId: params.documentId,
    organizationId: params.organizationId,
    candidateData: params.data,
    verifiedSource: params.verifiedSource,
    requestId: params.requestId,
    reason: 'extraction_processing',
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
    requestId?: string;
    verifiedSource?: VerifiedExtractionSource;
  },
): Promise<void> {
  const requestId = params.requestId ?? `diagnostics:${sha256Hex(JSON.stringify({
    documentId: params.documentId, extractionId: params.extractionId,
    expectedData: params.expectedData, data: params.data,
  }))}`;
  if (await readCanonicalAuthorityMode(admin) === 'shadow') {
    // The existing production diagnostics write: this blob's data only.
    const { error } = await admin.rpc('update_shadow_blob_extraction', {
      p_organization_id: params.organizationId,
      p_document_id: params.documentId,
      p_extraction_id: params.extractionId,
      p_request_id: requestId,
      p_data: params.data,
    });
    if (error) throw new Error(`Failed to update shadow extraction: ${error.message}`);
    return;
  }
  await publishBlobExtraction(admin, {
    operation: 'update',
    documentId: params.documentId,
    organizationId: params.organizationId,
    targetExtractionId: params.extractionId,
    expectedTargetData: params.expectedData,
    candidateData: params.data,
    verifiedSource: params.verifiedSource,
    requestId,
    reason: 'diagnostics_update',
  });
}
