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
 * organization and the project/document scope, and is idempotent on
 * `(organization_id, idempotency_key)`. This service recomputes the identical
 * payload so the function accepts it, and never widens the data written.
 *
 * G-4 (owner-approved D-G4-1/2/3) lives in the database, not here:
 * - an equivalent ACTIVE request (same organization, project, normalized
 *   statement and document scope; any idempotency key, also concurrent) is
 *   returned as `already_reported` and nothing is written;
 * - after the earlier equivalent request is terminal (rejected, closed as
 *   customer configuration, or deployed) a new request is accepted and linked
 *   as a recurrence (`recurrenceOfSubmissionId`);
 * - a changed proposal is an explicit, separately approved replacement
 *   revision (`replaceOperatorImprovementProposal`), never an edit.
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
export const OPERATOR_IMPROVEMENT_DISCLOSURE_REPLACEMENT_FUNCTION = 'replace_operator_improvement_disclosure' as const;

/** The approved proposal's state, as acknowledged by the database (never echoes the text). */
export type OperatorImprovementDisclosureAck = Readonly<{
  status: 'approved' | 'already_approved';
  disclosureId: string;
  approvedTextDigestSha256: string;
  /** 1 for the first approval; each explicit replacement adds one. */
  revision: number;
}>;

/** How the database resolved the submission (G-4). */
export type OperatorImprovementSubmitOutcome = 'inserted' | 'recurrence' | 'replayed' | 'existing_active';
const SUBMIT_OUTCOMES: readonly OperatorImprovementSubmitOutcome[] = ['inserted', 'recurrence', 'replayed', 'existing_active'];

export type OperatorImprovementRequestResult =
  | Readonly<{
    /** submitted: a new request (possibly a recurrence); already_submitted: a same-key replay. */
    status: 'submitted' | 'already_submitted';
    outcome: OperatorImprovementSubmitOutcome;
    requestId: string;
    submissionId: string;
    statementDigestSha256: string;
    /** The terminal earlier equivalent request this one recurs after, when any. */
    recurrenceOfSubmissionId: string | null;
    disclosure: OperatorImprovementDisclosureAck | null;
  }>
  /**
   * An equivalent request is already active in this organization and project.
   * Nothing was written and no proposal was approved: the existing request's
   * proposal changes only through an explicit replacement.
   */
  | Readonly<{
    status: 'already_reported';
    outcome: 'existing_active';
    requestId: string;
    submissionId: string;
    statementDigestSha256: string;
    recurrenceOfSubmissionId: string | null;
    disclosure: null;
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
  const ack = disclosureAck(data);
  return ack ? { ok: true, ack } : { ok: false, status: 'persist_failed', reason: 'disclosure_acknowledgement_invalid' };
}

function disclosureAck(data: unknown): OperatorImprovementDisclosureAck | null {
  const row = firstRow(data);
  if (!row || typeof row.disclosure_id !== 'string' || typeof row.approved_text_digest_sha256 !== 'string'
    || typeof row.inserted !== 'boolean' || typeof row.revision !== 'number' || !Number.isInteger(row.revision)
    || row.revision < 1) {
    return null;
  }
  return { status: row.inserted ? 'approved' : 'already_approved', disclosureId: row.disclosure_id,
    approvedTextDigestSha256: row.approved_text_digest_sha256, revision: row.revision };
}

async function withDisclosure(
  admin: OperatorImprovementWriteClient,
  base: Readonly<{ status: 'submitted' | 'already_submitted'; outcome: OperatorImprovementSubmitOutcome; requestId: string;
    submissionId: string; statementDigestSha256: string; recurrenceOfSubmissionId: string | null }>,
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
  const outcome = row && typeof row.outcome === 'string' && (SUBMIT_OUTCOMES as readonly string[]).includes(row.outcome)
    ? row.outcome as OperatorImprovementSubmitOutcome : null;
  const recurrence = row ? row.recurrence_of_submission_id : undefined;
  if (!resolvedRequestId || !resolvedSubmissionId || inserted === null || outcome === null
    || (recurrence !== null && typeof recurrence !== 'string')
    || inserted !== (outcome === 'inserted' || outcome === 'recurrence')) {
    return { status: 'persist_failed', reason: 'submit_acknowledgement_invalid' };
  }
  const base = { requestId: resolvedRequestId, submissionId: resolvedSubmissionId,
    statementDigestSha256: statementDigest, recurrenceOfSubmissionId: recurrence as string | null };
  if (outcome === 'existing_active') {
    // Another equivalent request is active: write nothing, approve nothing.
    return { status: 'already_reported', outcome, ...base, disclosure: null };
  }
  return withDisclosure(admin, { status: inserted ? 'submitted' : 'already_submitted', outcome, ...base }, disclosureParams);
}

export const OperatorImprovementProposalReplacementSchema = z.object({
  organizationId: z.string().uuid(),
  actorId: z.string().uuid(),
  projectId: z.string().uuid(),
  requestId: z.string().uuid(),
  /** The proposal revision the actor saw and is replacing; it must still be current. */
  supersedesDisclosureId: z.string().uuid(),
  approvedText: z.string().max(2_000).refine((value) => /\S/u.test(value), 'approved text must not be blank'),
  approvedTextDigestSha256: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();

export type OperatorImprovementProposalReplacementResult =
  | Readonly<{ status: 'replaced' | 'already_replaced'; disclosure: OperatorImprovementDisclosureAck }>
  | Readonly<{ status: 'invalid_input' | 'not_configured' | 'scope_unavailable' | 'stale_or_conflict'
    | 'unchanged_or_mismatch' | 'request_not_active' }>
  | Readonly<{ status: 'persist_failed'; reason: string }>;

/**
 * D-G4-2: replaces the current approved proposal of an active request with new
 * text the actor explicitly approved. The earlier revision stays immutable and
 * remains the digest any earlier triage or plan was bound to; the new revision
 * names the one it supersedes and never inherits its approval. Never echoes text.
 */
export async function replaceOperatorImprovementProposal(
  input: unknown,
  dependencies: Readonly<{ admin?: OperatorImprovementWriteClient | null; newDisclosureId?: () => string }> = {},
): Promise<OperatorImprovementProposalReplacementResult> {
  const parsed = OperatorImprovementProposalReplacementSchema.safeParse(input);
  if (!parsed.success) return { status: 'invalid_input' };
  const admin = dependencies.admin === undefined
    ? getSupabaseAdmin() as unknown as OperatorImprovementWriteClient | null
    : dependencies.admin;
  if (!admin) return { status: 'not_configured' };
  const value = parsed.data;
  const { data, error } = await admin.rpc(OPERATOR_IMPROVEMENT_DISCLOSURE_REPLACEMENT_FUNCTION, {
    p_organization_id: value.organizationId,
    p_actor_id: value.actorId,
    p_project_id: value.projectId,
    p_request_id: value.requestId,
    p_supersedes_disclosure_id: value.supersedesDisclosureId,
    p_disclosure_id: (dependencies.newDisclosureId ?? randomUUID)(),
    p_approved_text: value.approvedText,
    p_approved_text_digest_sha256: value.approvedTextDigestSha256,
  });
  if (error) {
    switch (error.code) {
      case '42501': return { status: 'scope_unavailable' };
      case '23505': return { status: 'stale_or_conflict' };
      case '22023': return { status: 'unchanged_or_mismatch' };
      case '55000': return { status: 'request_not_active' };
      default: return { status: 'persist_failed', reason: error.message ?? 'replacement_failed' };
    }
  }
  const ack = disclosureAck(data);
  if (!ack) return { status: 'persist_failed', reason: 'replacement_acknowledgement_invalid' };
  return { status: ack.status === 'approved' ? 'replaced' : 'already_replaced', disclosure: ack };
}
