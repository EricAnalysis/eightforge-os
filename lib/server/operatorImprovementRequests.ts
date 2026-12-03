import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import { hashCanonical, sha256Hex } from '@/lib/extraction/domain/hash';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';

/**
 * Durable, organization-scoped submission of one operator-reported improvement
 * (a conversational defect report, feature request, or workflow suggestion)
 * into the existing improvement lifecycle. Trusted server only.
 *
 * This is the novel-request half of the ForgeWing improvement intake. The
 * existing computed-friction-signal half stays in `improvementSignalSubmissions`
 * and its `{signalId}` route; nothing here touches that path.
 *
 * The operator's raw statement is kept tenant-local in
 * `improvement_conversation_requests`. The platform-triage ledger receives only
 * a text-free projection (`operator_improvement_submission_v1`): the request id,
 * the request kind, the statement digest, and per-document evidence digests.
 * The raw statement never leaves the organization. G-5: an owner/admin may also
 * approve a separate shareable proposal (`improvement_request_disclosures`,
 * written only by `approve_operator_improvement_disclosure`). It is the only
 * customer-authored request text platform reviewers can read. A platform owner
 * may route the request to engineering only with that proposal's digest and a
 * reviewer-authored `reviewed_summary` (D-1), and both are database-enforced.
 *
 * Both rows are written atomically by the `submit_operator_improvement_request`
 * SECURITY DEFINER function, which re-derives the digests, re-checks the actor's
 * owner/admin role and the project/document scope, and is idempotent on
 * `(organization_id, idempotency_key)`. This service recomputes the identical
 * payload so the function accepts it, and never widens the data written.
 */

export const OPERATOR_IMPROVEMENT_SUBMIT_FUNCTION = 'submit_operator_improvement_request' as const;
export const OPERATOR_IMPROVEMENT_PAYLOAD_SCHEMA_VERSION = 'operator_improvement_v1' as const;
export const OPERATOR_IMPROVEMENT_SIGNAL_KIND = 'operator_reported_improvement' as const;
const MAX_DOCUMENTS = 10;

export const OperatorImprovementRequestInputSchema = z.object({
  organizationId: z.string().uuid(),
  actorId: z.string().uuid(),
  projectId: z.string().uuid(),
  statement: z.string().refine((value) => {
    const length = value.trim().length;
    return length >= 1 && length <= 2000;
  }, 'statement must be 1 to 2000 non-blank characters'),
  requestKind: z.enum(['defect', 'enhancement', 'unsure']),
  documentIds: z.array(z.string().uuid()).max(MAX_DOCUMENTS).optional(),
  idempotencyKey: z.string().uuid(),
  /**
   * G-5: the customer-approved shareable proposal, optional. The exact text an
   * owner/admin approved for EightForge platform staff, plus the SHA-256 of
   * the text they were shown. It may differ from (edit or redact) the
   * statement. Without it the request can be triaged but never routed to
   * engineering.
   */
  disclosure: z.object({
    approvedText: z.string().max(2_000).refine((value) => /\S/u.test(value), 'approved text must not be blank'),
    approvedTextDigestSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  }).strict().optional(),
}).strict();

export type OperatorImprovementRequestInput = z.infer<typeof OperatorImprovementRequestInputSchema>;

export type OperatorImprovementSubmissionPayload = Readonly<{
  schemaVersion: typeof OPERATOR_IMPROVEMENT_PAYLOAD_SCHEMA_VERSION;
  signalKind: typeof OPERATOR_IMPROVEMENT_SIGNAL_KIND;
  code: typeof OPERATOR_IMPROVEMENT_SIGNAL_KIND;
  requestId: string;
  requestKind: OperatorImprovementRequestInput['requestKind'];
  statementDigestSha256: string;
  evidenceRefs: readonly string[];
}>;

export const OPERATOR_IMPROVEMENT_DISCLOSURE_FUNCTION = 'approve_operator_improvement_disclosure' as const;

/** The approved proposal's state, as acknowledged by the database (never echoes the text). */
export type OperatorImprovementDisclosureAck = Readonly<{
  status: 'approved' | 'already_approved';
  disclosureId: string;
  approvedTextDigestSha256: string;
}>;

export type OperatorImprovementRequestResult =
  | Readonly<{
    status: 'submitted' | 'already_submitted';
    requestId: string;
    submissionId: string;
    statementDigestSha256: string;
    disclosure: OperatorImprovementDisclosureAck | null;
  }>
  | Readonly<{ status: 'invalid_input' | 'not_configured' | 'scope_unavailable' | 'replay_conflict' | 'retryable' }>
  /** The request is durable, but the proposal was refused; it stays unroutable. */
  | Readonly<{ status: 'disclosure_conflict' | 'disclosure_invalid'; requestId: string; submissionId: string }>
  | Readonly<{ status: 'persist_failed'; reason: string }>;

type RpcResult = PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;
type SelectResult = PromiseLike<{ data: unknown; error: unknown }>;
type SelectQuery = SelectResult & { eq(column: string, value: unknown): SelectQuery; limit(count: number): SelectQuery };
export type OperatorImprovementWriteClient = {
  from(table: string): { select(columns: string): SelectQuery };
  rpc(fn: string, args: Record<string, unknown>): RpcResult;
};

/** Deduplicated, lowercase, ascending document ids — the ordering the SQL function digests. */
export function normalizeDocumentIds(documentIds: readonly string[] | undefined): string[] {
  return [...new Set((documentIds ?? []).map((id) => id.toLowerCase()))].sort();
}

/** The exact text-free projection the SQL function re-derives and validates. Pure. */
export function buildOperatorImprovementPayload(params: Readonly<{
  requestId: string;
  requestKind: OperatorImprovementRequestInput['requestKind'];
  statement: string;
  documentIds: readonly string[];
}>): OperatorImprovementSubmissionPayload {
  return {
    schemaVersion: OPERATOR_IMPROVEMENT_PAYLOAD_SCHEMA_VERSION,
    signalKind: OPERATOR_IMPROVEMENT_SIGNAL_KIND,
    code: OPERATOR_IMPROVEMENT_SIGNAL_KIND,
    requestId: params.requestId,
    requestKind: params.requestKind,
    statementDigestSha256: sha256Hex(params.statement),
    evidenceRefs: params.documentIds.map((id) => `sha256:${sha256Hex(id)}`),
  };
}

function firstRow(data: unknown): Record<string, unknown> | null {
  const row = Array.isArray(data) ? data[0] : data;
  return row !== null && typeof row === 'object' && !Array.isArray(row) ? (row as Record<string, unknown>) : null;
}

/**
 * Best-effort deterministic duplicate detection: an identical statement already
 * submitted for this organization and project is surfaced rather than appended
 * again. The authoritative guarantee is the function's idempotency on
 * `(organization_id, idempotency_key)`; this only spares an operator who
 * re-opens a fresh draft of the same text. It never compares statements
 * semantically and never crosses organizations.
 */
async function findExistingRequest(
  admin: OperatorImprovementWriteClient,
  organizationId: string,
  projectId: string,
  statementDigest: string,
): Promise<Readonly<{ requestId: string; submissionId: string }> | null> {
  const requestRead = await admin.from('improvement_conversation_requests').select('id')
    .eq('organization_id', organizationId).eq('project_id', projectId)
    .eq('statement_digest_sha256', statementDigest).limit(1);
  if (requestRead.error) return null;
  const requestRow = firstRow(Array.isArray(requestRead.data) ? requestRead.data : [requestRead.data]);
  const requestId = requestRow && typeof requestRow.id === 'string' ? requestRow.id : null;
  if (!requestId) return null;

  const submissionRead = await admin.from('improvement_signal_submissions').select('id')
    .eq('organization_id', organizationId).eq('operator_request_id', requestId).limit(1);
  if (submissionRead.error) return null;
  const submissionRow = firstRow(Array.isArray(submissionRead.data) ? submissionRead.data : [submissionRead.data]);
  const submissionId = submissionRow && typeof submissionRow.id === 'string' ? submissionRow.id : null;
  return submissionId ? { requestId, submissionId } : null;
}

type DisclosureOutcome =
  | Readonly<{ ok: true; ack: OperatorImprovementDisclosureAck | null }>
  | Readonly<{ ok: false; status: 'disclosure_conflict' | 'disclosure_invalid' | 'scope_unavailable' | 'persist_failed'; reason?: string }>;

/**
 * Records the customer-approved proposal for a durable request through its
 * sole writer. Idempotent: the same text again acknowledges the existing
 * approval; different text is refused. Never logs or echoes the text.
 */
async function approveDisclosure(
  admin: OperatorImprovementWriteClient,
  params: Readonly<{ organizationId: string; actorId: string; requestId: string; disclosureId: string;
    disclosure: OperatorImprovementRequestInput['disclosure'] }>,
): Promise<DisclosureOutcome> {
  if (!params.disclosure) return { ok: true, ack: null };
  const { data, error } = await admin.rpc(OPERATOR_IMPROVEMENT_DISCLOSURE_FUNCTION, {
    p_organization_id: params.organizationId,
    p_actor_id: params.actorId,
    p_request_id: params.requestId,
    p_disclosure_id: params.disclosureId,
    p_approved_text: params.disclosure.approvedText,
    p_approved_text_digest_sha256: params.disclosure.approvedTextDigestSha256,
  });
  if (error) {
    switch (error.code) {
      case '23505': return { ok: false, status: 'disclosure_conflict' };
      case '22023': return { ok: false, status: 'disclosure_invalid' };
      case '42501': return { ok: false, status: 'scope_unavailable' };
      default: return { ok: false, status: 'persist_failed', reason: error.message ?? 'disclosure_failed' };
    }
  }
  const row = firstRow(data);
  if (!row || typeof row.disclosure_id !== 'string' || typeof row.approved_text_digest_sha256 !== 'string'
    || typeof row.inserted !== 'boolean') {
    return { ok: false, status: 'persist_failed', reason: 'disclosure_acknowledgement_invalid' };
  }
  return { ok: true, ack: { status: row.inserted ? 'approved' : 'already_approved',
    disclosureId: row.disclosure_id, approvedTextDigestSha256: row.approved_text_digest_sha256 } };
}

async function withDisclosure(
  admin: OperatorImprovementWriteClient,
  base: Readonly<{ status: 'submitted' | 'already_submitted'; requestId: string; submissionId: string; statementDigestSha256: string }>,
  params: Readonly<{ organizationId: string; actorId: string; disclosureId: string;
    disclosure: OperatorImprovementRequestInput['disclosure'] }>,
): Promise<OperatorImprovementRequestResult> {
  const outcome = await approveDisclosure(admin, { ...params, requestId: base.requestId });
  if (outcome.ok) return { ...base, disclosure: outcome.ack };
  if (outcome.status === 'disclosure_conflict' || outcome.status === 'disclosure_invalid') {
    return { status: outcome.status, requestId: base.requestId, submissionId: base.submissionId };
  }
  if (outcome.status === 'scope_unavailable') return { status: 'scope_unavailable' };
  return { status: 'persist_failed', reason: outcome.reason ?? 'disclosure_failed' };
}

export async function submitOperatorImprovementRequest(
  input: unknown,
  dependencies: Readonly<{
    admin?: OperatorImprovementWriteClient | null;
    newRequestId?: () => string;
    newSubmissionId?: () => string;
    newDisclosureId?: () => string;
  }> = {},
): Promise<OperatorImprovementRequestResult> {
  const parsed = OperatorImprovementRequestInputSchema.safeParse(input);
  if (!parsed.success) return { status: 'invalid_input' };
  const admin = dependencies.admin === undefined
    ? getSupabaseAdmin() as unknown as OperatorImprovementWriteClient | null
    : dependencies.admin;
  if (!admin) return { status: 'not_configured' };

  const { organizationId, actorId, projectId, statement, requestKind, idempotencyKey } = parsed.data;
  const documentIds = normalizeDocumentIds(parsed.data.documentIds);
  const statementDigest = sha256Hex(statement);

  const disclosureParams = { organizationId, actorId, disclosure: parsed.data.disclosure,
    disclosureId: (dependencies.newDisclosureId ?? randomUUID)() };

  const existing = await findExistingRequest(admin, organizationId, projectId, statementDigest);
  if (existing) {
    return withDisclosure(admin, {
      status: 'already_submitted',
      requestId: existing.requestId,
      submissionId: existing.submissionId,
      statementDigestSha256: statementDigest,
    }, disclosureParams);
  }

  const requestId = (dependencies.newRequestId ?? randomUUID)();
  const submissionId = (dependencies.newSubmissionId ?? randomUUID)();
  const payload = buildOperatorImprovementPayload({ requestId, requestKind, statement, documentIds });

  const { data, error } = await admin.rpc(OPERATOR_IMPROVEMENT_SUBMIT_FUNCTION, {
    p_organization_id: organizationId,
    p_actor_id: actorId,
    p_project_id: projectId,
    p_document_ids: documentIds,
    p_statement: statement,
    p_request_kind: requestKind,
    p_idempotency_key: idempotencyKey,
    p_request_id: requestId,
    p_submission_id: submissionId,
    p_payload: payload,
    p_payload_digest_sha256: hashCanonical(payload),
  });

  if (error) {
    switch (error.code) {
      case '42501': return { status: 'scope_unavailable' };
      case '22023': return { status: 'invalid_input' };
      case '23505': return { status: 'replay_conflict' };
      case '55000': return { status: 'retryable' };
      default: return { status: 'persist_failed', reason: error.message ?? 'submit_failed' };
    }
  }

  const row = firstRow(data);
  const resolvedRequestId = row && typeof row.request_id === 'string' ? row.request_id : null;
  const resolvedSubmissionId = row && typeof row.submission_id === 'string' ? row.submission_id : null;
  const inserted = row && typeof row.inserted === 'boolean' ? row.inserted : null;
  if (!resolvedRequestId || !resolvedSubmissionId || inserted === null) {
    return { status: 'persist_failed', reason: 'submit_acknowledgement_invalid' };
  }
  return withDisclosure(admin, {
    status: inserted ? 'submitted' : 'already_submitted',
    requestId: resolvedRequestId,
    submissionId: resolvedSubmissionId,
    statementDigestSha256: statementDigest,
  }, disclosureParams);
}
