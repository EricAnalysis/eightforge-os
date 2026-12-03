import type { SupabaseClient } from '@supabase/supabase-js';
import { pickPreferredExtractionBlob } from '@/lib/blobExtractionSelection';
import { sha256Hex } from '@/lib/extraction/domain/hash';
import { readCompleteBlobCandidateSet } from '@/lib/server/blobExtractionPublication';
import {
  buildNormalizationCandidates,
  type SerializedNormalizationCandidate,
} from '@/lib/server/sourceBoundNormalizationPublication';

/**
 * Gate 3 LEG-3 (assessment) and LEG-2 (bootstrap) runner.
 *
 * The database is the ledger and the judge: it re-checks the complete blob set,
 * the preferred blob's recorded source binding, the candidate inventory and
 * every claim, and records the outcome. This runner only supplies what the
 * database cannot see itself: the current stored bytes (hashed, with the
 * storage version read before and after the download), the existing preferred
 * selection, and the existing normalizer's candidate set.
 *
 * Assessment never writes blobs, facts or authority. Bootstrap is a separate,
 * explicit call per document and the database refuses it unless the mode is
 * authoritative and the document's latest assessment is evidence_complete and
 * still current.
 */

export type LegacyBackfillOutcome =
  | 'evidence_complete' | 'evidence_incomplete' | 'source_unbound' | 'source_changed'
  | 'no_extraction' | 'already_initialized' | 'failed';

export type LegacySourceArtifact = Readonly<{
  id: string;
  storageBucket: string;
  storagePath: string;
}>;

export type CurrentSourceIdentity = Readonly<{ sha256: string; storageObjectVersion: string }>;

type BlobRow = Readonly<{ id: string; created_at: string | null; data: Record<string, unknown> | null }>;

export type LegacyBackfillStore = Readonly<{
  listPending(input: { organizationId: string; runId: string; afterDocumentId: string | null; limit: number }):
    Promise<readonly { documentId: string; failedAttempts: number }[]>;
  /** The complete blob set in the database's authority order. */
  listBlobs(documentId: string): Promise<readonly BlobRow[]>;
  /** The verified source the shadow writer recorded for this blob, if any. */
  boundSourceArtifact(documentId: string, extractionId: string): Promise<LegacySourceArtifact | null>;
  readStorageVersion(artifact: LegacySourceArtifact): Promise<string>;
  downloadSourceBytes(artifact: LegacySourceArtifact): Promise<ArrayBuffer>;
  recordAssessment(input: {
    organizationId: string; documentId: string; runId: string;
    candidateIds: readonly string[]; preferredExtractionId: string | null;
    current: CurrentSourceIdentity | null;
    candidates: readonly SerializedNormalizationCandidate[];
  }): Promise<{ assessmentId: string; outcome: LegacyBackfillOutcome }>;
  recordFailure(input: { organizationId: string; documentId: string; runId: string; reason: string }): Promise<void>;
  readAssessment(organizationId: string, documentId: string, assessmentId: string):
    Promise<{ sourceArtifact: LegacySourceArtifact | null } | null>;
  bootstrap(input: {
    organizationId: string; documentId: string; assessmentId: string; requestId: string;
    current: CurrentSourceIdentity;
  }): Promise<{ publicationId: string; generationId: string; authorityVersion: string; replayed: boolean }>;
}>;

export type LegacyAssessmentSummary = Readonly<{
  assessed: number;
  failed: number;
  skippedAfterMaxFailures: number;
  outcomes: Readonly<Partial<Record<LegacyBackfillOutcome, number>>>;
}>;

/**
 * Reads the current stored bytes. A version that changes across the download
 * is not a stable identity: the result is null, which the database records as
 * source_changed, never a manufactured identity.
 */
export async function readCurrentSourceIdentity(
  store: Pick<LegacyBackfillStore, 'readStorageVersion' | 'downloadSourceBytes'>,
  artifact: LegacySourceArtifact,
): Promise<CurrentSourceIdentity | null> {
  const before = await store.readStorageVersion(artifact);
  const bytes = await store.downloadSourceBytes(artifact);
  const after = await store.readStorageVersion(artifact);
  if (!before || before !== after) return null;
  return { sha256: sha256Hex(bytes), storageObjectVersion: after };
}

async function assessDocument(
  store: LegacyBackfillStore,
  organizationId: string,
  documentId: string,
  runId: string,
): Promise<LegacyBackfillOutcome> {
  const blobs = await store.listBlobs(documentId);
  const preferred = pickPreferredExtractionBlob(blobs);
  const artifact = preferred ? await store.boundSourceArtifact(documentId, preferred.id) : null;
  const current = artifact ? await readCurrentSourceIdentity(store, artifact) : null;
  const candidates = preferred?.data
    ? buildNormalizationCandidates({
      organizationId, documentId, sourceArtifactId: artifact?.id ?? null, payload: preferred.data,
    })
    : [];
  const { outcome } = await store.recordAssessment({
    organizationId, documentId, runId,
    candidateIds: blobs.map((row) => row.id),
    preferredExtractionId: preferred?.id ?? null,
    current, candidates,
  });
  return outcome;
}

/**
 * Assesses every pending document of one organization for one run, in stable
 * document-ID order. A failure is recorded durably and the document stays
 * pending for the next pass of the same run, up to maxFailedAttempts.
 */
export async function assessLegacyDocuments(
  store: LegacyBackfillStore,
  params: Readonly<{ organizationId: string; runId: string; pageSize?: number; maxFailedAttempts?: number }>,
): Promise<LegacyAssessmentSummary> {
  const pageSize = params.pageSize ?? 100;
  const maxFailedAttempts = params.maxFailedAttempts ?? 3;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) throw new Error('Invalid backfill page size');
  if (!Number.isInteger(maxFailedAttempts) || maxFailedAttempts < 1) throw new Error('Invalid failure limit');
  if (!params.organizationId || !params.runId || params.runId.length > 128) throw new Error('Invalid backfill run');

  const outcomes: Partial<Record<LegacyBackfillOutcome, number>> = {};
  let assessed = 0;
  let failed = 0;
  let skipped = 0;
  // The cursor only bounds this pass; durable progress is the database ledger.
  for (let after: string | null = null; ;) {
    const page = await store.listPending({
      organizationId: params.organizationId, runId: params.runId, afterDocumentId: after, limit: pageSize,
    });
    if (page.length > pageSize) throw new Error('Backfill page exceeded its bound');
    if (page.length === 0) break;
    for (const row of page) {
      if (after !== null && row.documentId <= after) throw new Error('Backfill pages must be in strict ID order');
      after = row.documentId;
      if (row.failedAttempts >= maxFailedAttempts) { skipped += 1; continue; }
      try {
        const outcome = await assessDocument(store, params.organizationId, row.documentId, params.runId);
        outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
        if (outcome === 'failed') failed += 1; else assessed += 1;
      } catch (error) {
        failed += 1;
        await store.recordFailure({
          organizationId: params.organizationId, documentId: row.documentId, runId: params.runId,
          reason: (error instanceof Error ? error.message : String(error)).slice(0, 500) || 'assessment failed',
        });
      }
    }
  }
  return { assessed, failed, skippedAfterMaxFailures: skipped, outcomes };
}

/**
 * LEG-2: bootstrap one assessed document. The stored bytes are re-read and
 * re-hashed immediately before the call; the database refuses unless they
 * still equal the bound source artifact, the mode is authoritative, and the
 * assessment is the document's latest evidence_complete one.
 */
export async function bootstrapLegacyDocument(
  store: LegacyBackfillStore,
  params: Readonly<{ organizationId: string; documentId: string; assessmentId: string; requestId: string }>,
) {
  const assessment = await store.readAssessment(params.organizationId, params.documentId, params.assessmentId);
  if (!assessment?.sourceArtifact) throw new Error('Assessment has no bound source artifact');
  const current = await readCurrentSourceIdentity(store, assessment.sourceArtifact);
  if (!current) throw new Error('Source storage version changed during verification');
  return store.bootstrap({ ...params, current });
}

function rpcFailure(name: string, error: { code?: string; message: string } | null): Error {
  return Object.assign(new Error(`${name} failed: ${error?.message ?? 'empty response'}`), { code: error?.code });
}

async function readArtifact(admin: SupabaseClient, organizationId: string, documentId: string, id: string) {
  const { data, error } = await admin.from('extraction_source_artifacts')
    .select('id, storage_bucket, storage_path')
    .eq('id', id).eq('organization_id', organizationId).eq('source_document_id', documentId)
    .maybeSingle();
  if (error) throw rpcFailure('read source artifact', error);
  const row = data as { id: string; storage_bucket: string | null; storage_path: string | null } | null;
  if (!row?.storage_bucket || !row.storage_path) return null;
  return { id: row.id, storageBucket: row.storage_bucket, storagePath: row.storage_path };
}

/** Supabase-backed store. Storage access is injected (same contract as the source identity backfill). */
export function createSupabaseLegacyBackfillStore(
  admin: SupabaseClient,
  organizationId: string,
  storage: Pick<LegacyBackfillStore, 'readStorageVersion' | 'downloadSourceBytes'>,
): LegacyBackfillStore {
  return {
    ...storage,
    async listPending(input) {
      const { data, error } = await admin.rpc('list_legacy_backfill_pending', {
        p_organization_id: input.organizationId, p_run_id: input.runId,
        p_after_document_id: input.afterDocumentId, p_limit: input.limit,
      });
      if (error || !Array.isArray(data)) throw rpcFailure('list_legacy_backfill_pending', error);
      return (data as { document_id: string; failed_attempts: number }[])
        .map((row) => ({ documentId: row.document_id, failedAttempts: row.failed_attempts }));
    },
    async listBlobs(documentId) {
      return readCompleteBlobCandidateSet(admin, documentId);
    },
    async boundSourceArtifact(documentId, extractionId) {
      const { data, error } = await admin.from('document_extraction_shadow_writes')
        .select('source_artifact_id')
        .eq('organization_id', organizationId).eq('document_id', documentId)
        .eq('extraction_id', extractionId).eq('operation', 'insert')
        .not('source_artifact_id', 'is', null)
        .order('created_at', { ascending: true }).limit(1);
      if (error || !Array.isArray(data)) throw rpcFailure('read shadow binding', error);
      const id = (data[0] as { source_artifact_id?: string } | undefined)?.source_artifact_id;
      return id ? readArtifact(admin, organizationId, documentId, id) : null;
    },
    async recordAssessment(input) {
      const { data, error } = await admin.rpc('record_legacy_backfill_assessment', {
        p_organization_id: input.organizationId, p_document_id: input.documentId, p_run_id: input.runId,
        p_candidate_ids: input.candidateIds, p_preferred_extraction_id: input.preferredExtractionId,
        p_current_sha256: input.current?.sha256 ?? null,
        p_current_storage_version: input.current?.storageObjectVersion ?? null,
        p_candidates: input.candidates,
      }).single();
      const row = data as { assessment_id?: string; outcome?: LegacyBackfillOutcome } | null;
      if (error || !row?.assessment_id || !row.outcome) throw rpcFailure('record_legacy_backfill_assessment', error);
      return { assessmentId: row.assessment_id, outcome: row.outcome };
    },
    async recordFailure(input) {
      const { error } = await admin.rpc('record_legacy_backfill_failure', {
        p_organization_id: input.organizationId, p_document_id: input.documentId,
        p_run_id: input.runId, p_reason: input.reason,
      });
      if (error) throw rpcFailure('record_legacy_backfill_failure', error);
    },
    async readAssessment(orgId, documentId, assessmentId) {
      const { data, error } = await admin.from('document_extraction_backfill_assessments')
        .select('source_artifact_id')
        .eq('id', assessmentId).eq('organization_id', orgId).eq('document_id', documentId)
        .maybeSingle();
      if (error) throw rpcFailure('read assessment', error);
      if (!data) return null;
      const id = (data as { source_artifact_id: string | null }).source_artifact_id;
      return { sourceArtifact: id ? await readArtifact(admin, orgId, documentId, id) : null };
    },
    async bootstrap(input) {
      const { data, error } = await admin.rpc('bootstrap_legacy_extraction_authority', {
        p_organization_id: input.organizationId, p_document_id: input.documentId,
        p_assessment_id: input.assessmentId, p_request_id: input.requestId,
        p_current_sha256: input.current.sha256, p_current_storage_version: input.current.storageObjectVersion,
      }).single();
      const row = data as { publication_id?: string; generation_id?: string;
        authority_version?: number | string; replayed?: boolean } | null;
      if (error || !row?.publication_id || !row.generation_id || row.authority_version === undefined
        || typeof row.replayed !== 'boolean') {
        throw rpcFailure('bootstrap_legacy_extraction_authority', error);
      }
      return { publicationId: row.publication_id, generationId: row.generation_id,
        authorityVersion: String(row.authority_version), replayed: row.replayed };
    },
  };
}
