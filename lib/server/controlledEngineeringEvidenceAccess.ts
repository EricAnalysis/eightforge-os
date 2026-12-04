import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { inspectControlledEngineeringEvidence,
  type EngineeringEvidenceDecision } from '@/lib/evaluation/selfImprovement/controlledEngineeringEvidence';
import { SCENARIO_EVIDENCE } from '@/lib/evaluation/selfImprovement/run4Inv02Scenario';
import { verifyQualificationEvidenceRef, type QualificationEvidenceRef } from '@/lib/server/qualificationEvidenceRef';
import { resolveWorkflowPlatformReviewAccess, type WorkflowPlatformReviewer } from '@/lib/server/workflowPlatformReviewAccess';

const REPORT = SCENARIO_EVIDENCE.find((item) => item.id === 'E6')!;
const REPORT_IDENTITY = REPORT.identity as { repository: string; commitSha: string; path: string; blobSha: string };

/** Only this reviewed repository object is available to the local Run 4 replay. */
function pinnedReportBytes(): Uint8Array {
  const spec = `${REPORT_IDENTITY.commitSha}:${REPORT_IDENTITY.path}`;
  const blob = execFileSync('git', ['rev-parse', spec], { timeout: 5_000, encoding: 'utf8' }).trim();
  if (blob !== REPORT_IDENTITY.blobSha) throw new Error('engineering_artifact_provenance_mismatch');
  return execFileSync('git', ['cat-file', 'blob', spec], { timeout: 5_000, maxBuffer: 128_000 });
}

export type EngineeringEvidenceAuditClient = Pick<SupabaseClient, 'from'>;

/** A failed durable insert refuses access. No evidence bytes enter the journal. */
export async function recordEngineeringEvidenceAccess(
  admin: EngineeringEvidenceAuditClient,
  decision: EngineeringEvidenceDecision,
  reference: QualificationEvidenceRef | null,
  bytes: Uint8Array | null,
): Promise<void> {
  const { error } = await admin.from('engineering_evidence_access_events').insert({
    id: randomUUID(), request_id: decision.requestId, actor_id: decision.actorId,
    execution_context: decision.executionContext, ref_digest_sha256: decision.refDigestSha256,
    artifact_identity: reference?.identity ?? null,
    retrieved_sha256: decision.retrieval === 'verified' && bytes
      ? createHash('sha256').update(bytes).digest('hex') : null,
    provider_id: decision.providerId, authorization_decision: decision.authorization,
    retrieval: decision.retrieval, provider_disclosure: decision.providerDisclosure,
  });
  if (error) throw new Error('engineering_evidence_audit_failed');
}

export async function readControlledRun4Evidence(params: Readonly<{
  admin: EngineeringEvidenceAuditClient;
  actor: WorkflowPlatformReviewer & { actorId: string };
  requestId: string;
  reference: unknown;
  providerId: string | null;
  /** Trusted provider-disclosure decision, never copied from a model/tool argument. */
  approvedProviderId: string | null;
  loadPinnedReport?: () => Uint8Array;
  recordAudit?: typeof recordEngineeringEvidenceAccess;
}>): Promise<Readonly<{
  status: 'verified' | 'blocked';
  reason?: string;
  inspection?: unknown;
  providerPayload?: string;
}>> {
  const checked = verifyQualificationEvidenceRef(params.reference);
  const permitted = resolveWorkflowPlatformReviewAccess(params.actor).allowed;
  const identity = checked.ok && checked.ref.kind === REPORT.kind
    ? checked.ref.identity as typeof REPORT_IDENTITY : null;
  const pinned = identity !== null && identity.repository === REPORT_IDENTITY.repository
    && identity.commitSha === REPORT_IDENTITY.commitSha && identity.path === REPORT_IDENTITY.path
    && identity.blobSha === REPORT_IDENTITY.blobSha;
  let artifactBytes: Uint8Array | null = null;
  if (permitted && pinned) {
    try { artifactBytes = (params.loadPinnedReport ?? pinnedReportBytes)(); } catch { /* audited as unavailable */ }
  }
  const result = await inspectControlledEngineeringEvidence({
    executionContext: 'controlled_engineering_qualification', requestId: params.requestId,
    actor: params.actor, reference: params.reference, artifactBytes,
    providerId: params.providerId, approvedProviderId: params.approvedProviderId,
    recordDecision: (decision) => (params.recordAudit ?? recordEngineeringEvidenceAccess)(
      params.admin, decision, checked.ok && pinned ? checked.ref : null, artifactBytes),
  });
  if (result.status !== 'verified' || !pinned) return { status: 'blocked',
    reason: !pinned && checked.ok ? 'artifact_not_allowlisted' : result.reason };
  let inspection: unknown;
  try { inspection = JSON.parse(Buffer.from(result.inspectionBytes!).toString('utf8')); }
  catch { return { status: 'blocked', reason: 'artifact_invalid_json' }; }
  return { status: 'verified', inspection,
    ...(result.providerBytes ? { providerPayload: Buffer.from(result.providerBytes).toString('utf8') } : {}) };
}
