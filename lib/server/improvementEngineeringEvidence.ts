import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import {
  buildQualificationEvidenceRef,
  QUALIFICATION_EVIDENCE_REF_VERSION,
  verifyQualificationEvidenceRef,
  type QualificationEvidenceRef,
} from '@/lib/server/qualificationEvidenceRef';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { resolveWorkflowPlatformReviewAccess, type WorkflowPlatformReviewer } from '@/lib/server/workflowPlatformReviewAccess';

/**
 * Phase B: persistence of qualification evidence references
 * (qualification_evidence_ref_v1) on an improvement submission.
 *
 * - Only the platform owner attaches, through the sole-writer RPC, which
 *   re-checks service_role and the platform-owner grant ledger in SQL.
 * - A reference is engineering evidence, never canonical truth, and never an
 *   access grant: EightForge stores no artifact bytes, so reading a reference
 *   returns its identity and an explicit, actionable "artifact unavailable"
 *   state, not the artifact.
 * - Every stored row is re-verified against the contract on read; a row that
 *   no longer verifies is reported as such and is never silently trusted.
 */

export const IMPROVEMENT_ENGINEERING_EVIDENCE_TABLE = 'improvement_engineering_evidence_refs' as const;
export const IMPROVEMENT_ENGINEERING_EVIDENCE_ATTACH_FUNCTION = 'attach_improvement_engineering_evidence_ref' as const;

type Reviewer = (WorkflowPlatformReviewer & { actorId?: string }) | null | undefined;
type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };
type Rows = PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;
export type EngineeringEvidenceClient = {
  rpc(name: string, params: Record<string, unknown>): PromiseLike<RpcResult>;
  from(table: string): { select(columns: string): { eq(column: string, value: string): { order(column: string, options: { ascending: boolean }): Rows } } };
};

export const AttachEngineeringEvidenceInputSchema = z.object({
  submissionId: z.string().uuid(),
  kind: z.string().min(1).max(64),
  identity: z.record(z.unknown()),
}).strict();

export type AttachEngineeringEvidenceResult =
  | Readonly<{ status: 'attached' | 'already_attached'; refId: string; ref: QualificationEvidenceRef }>
  | Readonly<{ status: 'not_platform_owner' | 'invalid_input' | 'not_configured' | 'submission_not_found' | 'digest_conflict' | 'persist_failed' }>;

function client(admin: EngineeringEvidenceClient | null | undefined): EngineeringEvidenceClient | null {
  return admin === undefined ? getSupabaseAdmin() as unknown as EngineeringEvidenceClient | null : admin;
}

export async function attachImprovementEngineeringEvidence(
  input: unknown,
  reviewer: Reviewer,
  dependencies: Readonly<{ admin?: EngineeringEvidenceClient | null; newId?: () => string; now?: () => Date }> = {},
): Promise<AttachEngineeringEvidenceResult> {
  if (!resolveWorkflowPlatformReviewAccess(reviewer).allowed) return { status: 'not_platform_owner' };
  const parsed = AttachEngineeringEvidenceInputSchema.safeParse(input);
  if (!parsed.success) return { status: 'invalid_input' };
  const built = buildQualificationEvidenceRef({ reviewer, kind: parsed.data.kind, identity: parsed.data.identity,
    attachedAt: (dependencies.now?.() ?? new Date()).toISOString() });
  if (!built.ok) return { status: built.reason === 'not_platform_owner' || built.reason === 'identity_missing' ? 'not_platform_owner' : 'invalid_input' };
  const admin = client(dependencies.admin);
  if (!admin) return { status: 'not_configured' };

  const ref = built.ref;
  const { data, error } = await admin.rpc(IMPROVEMENT_ENGINEERING_EVIDENCE_ATTACH_FUNCTION, {
    p_reviewer_id: ref.provenance.attachedBy,
    p_submission_id: parsed.data.submissionId,
    p_ref_id: (dependencies.newId ?? randomUUID)(),
    p_kind: ref.kind,
    p_identity: ref.identity,
    p_ref_digest_sha256: ref.refDigestSha256,
    p_attached_at: ref.provenance.attachedAt,
  });
  if (error) {
    if (error.code === '42501') return { status: 'not_platform_owner' };
    if (error.code === 'P0002') return { status: 'submission_not_found' };
    if (error.code === '23505') return { status: 'digest_conflict' };
    if (error.code === '22023') return { status: 'invalid_input' };
    return { status: 'persist_failed' };
  }
  const row = Array.isArray(data) ? data[0] as { ref_id?: unknown; ref_digest_sha256?: unknown; inserted?: unknown } | undefined : undefined;
  if (!row || typeof row.ref_id !== 'string' || row.ref_digest_sha256 !== ref.refDigestSha256 || typeof row.inserted !== 'boolean') {
    return { status: 'persist_failed' };
  }
  return { status: row.inserted ? 'attached' : 'already_attached', refId: row.ref_id, ref };
}

/** What a reader can do about the artifact itself: EightForge never holds it. */
export const ENGINEERING_ARTIFACT_UNAVAILABLE = Object.freeze({
  status: 'unavailable' as const,
  reason: 'artifact_bytes_not_stored' as const,
  action: 'EightForge stores only this reference, not the artifact. Obtain the artifact from its source (the run directory, '
    + 'manifest or repository commit named here) and verify it offline against the identity before relying on it.',
});

export type StoredEngineeringEvidence = Readonly<{
  refId: string;
  verification: 'verified' | 'invalid_shape' | 'digest_mismatch';
  ref: QualificationEvidenceRef | null;
  kind: string;
  refDigestSha256: string;
  attachedBy: string;
  attachedAt: string;
  artifact: typeof ENGINEERING_ARTIFACT_UNAVAILABLE;
}>;

export type ReadEngineeringEvidenceResult =
  | Readonly<{ status: 'ok'; submissionId: string; refs: readonly StoredEngineeringEvidence[] }>
  | Readonly<{ status: 'not_platform_owner' | 'invalid_input' | 'not_configured' | 'read_failed' }>;

type StoredRow = {
  id: string; schema_version: string; kind: string; scope: string; identity: unknown; ref_digest_sha256: string;
  attached_by: string; attached_at: string; source: string;
};

function toIso(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

export async function readImprovementEngineeringEvidence(
  submissionId: unknown,
  reviewer: Reviewer,
  dependencies: Readonly<{ admin?: EngineeringEvidenceClient | null }> = {},
): Promise<ReadEngineeringEvidenceResult> {
  if (!resolveWorkflowPlatformReviewAccess(reviewer).allowed) return { status: 'not_platform_owner' };
  const id = z.string().uuid().safeParse(submissionId);
  if (!id.success) return { status: 'invalid_input' };
  const admin = client(dependencies.admin);
  if (!admin) return { status: 'not_configured' };
  const { data, error } = await admin.from(IMPROVEMENT_ENGINEERING_EVIDENCE_TABLE)
    .select('id, schema_version, kind, scope, identity, ref_digest_sha256, attached_by, attached_at, source')
    .eq('submission_id', id.data)
    .order('recorded_at', { ascending: true });
  if (error || !Array.isArray(data)) return { status: 'read_failed' };
  const refs = (data as StoredRow[]).map((row): StoredEngineeringEvidence => {
    const verified = verifyQualificationEvidenceRef({
      schemaVersion: row.schema_version, kind: row.kind, scope: row.scope, identity: row.identity,
      provenance: { attachedBy: row.attached_by, attachedAt: toIso(row.attached_at), source: row.source },
      refDigestSha256: row.ref_digest_sha256,
    });
    return Object.freeze({
      refId: row.id, verification: verified.ok ? 'verified' : verified.reason, ref: verified.ok ? verified.ref : null,
      kind: row.kind, refDigestSha256: row.ref_digest_sha256, attachedBy: row.attached_by, attachedAt: row.attached_at,
      artifact: ENGINEERING_ARTIFACT_UNAVAILABLE,
    });
  });
  return { status: 'ok', submissionId: id.data, refs: Object.freeze(refs) };
}

export type EngineeringEvidenceOccurrenceRows =
  | Readonly<{ status: 'ok'; rows: ReadonlyArray<Record<string, unknown>>; queries: number }>
  | Readonly<{ status: 'not_platform_owner' | 'not_configured' | 'read_failed' }>;

type OccurrenceQuery = {
  from(table: string): { select(columns: string): {
    in(column: string, values: readonly string[]): { limit(count: number): Rows };
    eq(column: string, value: string): { eq(column: string, value: string): { limit(count: number): Rows } };
  } };
};

/**
 * Platform-only cross-submission lookup: rows referencing the same artifact
 * digest, or the same verifier fail-closed reason. This service is the only
 * reader of the evidence table; callers receive rows and never query it.
 */
export async function findImprovementEngineeringEvidenceOccurrences(
  query: Readonly<{ digests: readonly string[]; failureClasses: readonly string[]; limit: number }>,
  reviewer: Reviewer,
  dependencies: Readonly<{ admin?: unknown }> = {},
): Promise<EngineeringEvidenceOccurrenceRows> {
  if (!resolveWorkflowPlatformReviewAccess(reviewer).allowed) return { status: 'not_platform_owner' };
  const admin = (dependencies.admin === undefined ? getSupabaseAdmin() : dependencies.admin) as OccurrenceQuery | null;
  if (!admin) return { status: 'not_configured' };
  const columns = 'submission_id, kind, ref_digest_sha256, identity, attached_at, signal_kind';
  const table = () => admin.from(IMPROVEMENT_ENGINEERING_EVIDENCE_TABLE).select(columns);
  const reads: Rows[] = [];
  if (query.digests.length > 0) reads.push(table().in('ref_digest_sha256', query.digests).limit(query.limit));
  for (const failClosedReason of query.failureClasses) {
    reads.push(table().eq('kind', 'verifier_assertion').eq('identity->>failClosedReason', failClosedReason)
      .limit(query.limit));
  }
  const results = await Promise.all(reads);
  if (results.some((result) => result.error)) return { status: 'read_failed' };
  return { status: 'ok', queries: reads.length,
    rows: results.flatMap((result) => (Array.isArray(result.data) ? result.data : []) as Array<Record<string, unknown>>) };
}

export { QUALIFICATION_EVIDENCE_REF_VERSION };
