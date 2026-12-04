import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

import { inspectControlledEngineeringEvidence } from '@/lib/evaluation/selfImprovement/controlledEngineeringEvidence';
import { resolveProjectAskModel } from '@/lib/server/ai/askModel';
import {
  buildEngineeringEvidenceReport,
  FORGEWING_ENGINEERING_COMPATIBLE_MODELS,
  loadBoundImprovementSubmission,
  mergeEvidenceSets,
  runForgewingEngineeringInvestigation,
  type EngineeringInvestigationOutcome,
  type LoadedBoundSubmission,
} from '@/lib/server/ai/forgewingEngineeringInvestigation';
import { isForgewingModelAvailable } from '@/lib/server/ai/forgewingModelAvailability';
import { ForgewingConversationUnavailable } from '@/lib/server/ai/forgewingToolConversation';
import { recordEngineeringEvidenceAccess } from '@/lib/server/controlledEngineeringEvidenceAccess';
import { readEngineeringArtifactConfig, type EngineeringArtifactConfig } from '@/lib/server/engineeringArtifactResolver';
import { ENGINEERING_EXECUTION_CONTEXT, type EngineeringAuditWriter } from '@/lib/server/engineeringInvestigationTools';
import { engineeringInvestigationActivation, resolveForgewingWorkflowEligibility } from '@/lib/server/forgewingGates';
import { buildQualificationEvidenceRef, type QualificationEvidenceRef } from '@/lib/server/qualificationEvidenceRef';
import { resolveWorkflowPlatformReviewAccess } from '@/lib/server/workflowPlatformReviewAccess';

/**
 * Request handling for `POST /api/internal/forgewing/engineering-investigation`,
 * kept out of the route file so every gate is testable. Order:
 *   1. platform owner, or a journaled denial;
 *   2. strict input; the evidence set is built by the platform owner from
 *      content-addressed identities and/or the bound submission's attached
 *      references, never by the model;
 *   3. provider disclosure: only listed reference digests, only for the
 *      named provider, only in this request;
 *   4. evidence_report mode stops here: provider-free retrieval and
 *      verification, every access journaled;
 *   5. conversation mode adds the capability's own code ceiling, its own
 *      qualified-model list, the organization gates and budget, and the key.
 */

const turn = z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(1200) }).strict();
const sha = z.string().regex(/^[a-f0-9]{64}$/u);

export const EngineeringInvestigationBodySchema = z.object({
  mode: z.enum(['conversation', 'evidence_report']).default('conversation'),
  question: z.string().trim().max(1200).optional(),
  history: z.array(turn).max(8).default([]),
  submissionId: z.string().uuid().optional(),
  evidence: z.array(z.object({ kind: z.string().min(1).max(64), identity: z.record(z.unknown()) }).strict()).max(12).default([]),
  providerDisclosure: z.object({
    providerId: z.literal('anthropic'),
    approvedRefDigests: z.array(sha).max(24),
  }).strict().optional(),
  requestedModel: z.string().regex(/^claude-[a-z0-9-]{1,80}$/u).optional(),
}).strict();

export type EngineeringInvestigationActor = Readonly<{
  actorId: string; organizationId: string; email?: string | null; role?: string | null; platformOwner?: boolean | null;
}>;

export type EngineeringInvestigationResponse = Readonly<{ status: number; body: Record<string, unknown> }>;

export type EngineeringInvestigationDependencies = Readonly<{
  env?: Readonly<Record<string, string | undefined>>;
  now?: () => Date;
  newRequestId?: () => string;
  artifactConfig?: EngineeringArtifactConfig;
  recordAudit?: EngineeringAuditWriter;
  loadSubmission?: typeof loadBoundImprovementSubmission;
  resolveEligibility?: typeof resolveForgewingWorkflowEligibility;
  runConversation?: typeof runForgewingEngineeringInvestigation;
  buildReport?: typeof buildEngineeringEvidenceReport;
  qualifiedModels?: readonly string[];
  /** The capability's own code-ceiling decision; defaults to the real gate. */
  activation?: (env: Readonly<Record<string, string | undefined>>) => string;
}>;

const fail = (status: number, code: string, extra: Record<string, unknown> = {}): EngineeringInvestigationResponse =>
  ({ status, body: { ok: false, error: code, ...extra } });

export async function handleEngineeringInvestigationRequest(
  admin: SupabaseClient,
  actor: EngineeringInvestigationActor,
  rawBody: unknown,
  deps: EngineeringInvestigationDependencies = {},
): Promise<EngineeringInvestigationResponse> {
  const env = deps.env ?? process.env;
  const requestId = (deps.newRequestId ?? randomUUID)();
  const recordAudit = deps.recordAudit ?? recordEngineeringEvidenceAccess;
  const reviewer = { actorId: actor.actorId, email: actor.email ?? null, role: actor.role ?? null,
    platformOwner: actor.platformOwner === true };

  if (!resolveWorkflowPlatformReviewAccess(reviewer).allowed) {
    // A customer can never reach engineering evidence; the refused attempt is journaled.
    try {
      await inspectControlledEngineeringEvidence({ executionContext: ENGINEERING_EXECUTION_CONTEXT, requestId,
        actor: reviewer, reference: null, artifactBytes: null, providerId: null, approvedProviderId: null,
        recordDecision: (decision) => recordAudit(admin, decision, null, null) });
    } catch { /* access is refused either way */ }
    return fail(403, 'not_platform_owner');
  }

  const parsed = EngineeringInvestigationBodySchema.safeParse(rawBody);
  if (!parsed.success) return fail(400, 'invalid_input', { issues: parsed.error.issues.map((i) => i.path.join('.') || 'body') });
  const body = parsed.data;
  if (body.mode === 'conversation' && !body.question) return fail(400, 'question_required');

  const attachedAt = (deps.now?.() ?? new Date()).toISOString();
  const supplied: QualificationEvidenceRef[] = [];
  for (const [index, item] of body.evidence.entries()) {
    const built = buildQualificationEvidenceRef({ reviewer, kind: item.kind, identity: item.identity, attachedAt });
    if (!built.ok) return fail(400, 'invalid_evidence_reference', { index, reason: built.reason });
    supplied.push(built.ref);
  }

  let submission: LoadedBoundSubmission | null = null;
  if (body.submissionId) {
    const loaded = await (deps.loadSubmission ?? loadBoundImprovementSubmission)({ admin, submissionId: body.submissionId,
      reviewer, providerId: 'anthropic' });
    if (loaded.status === 'submission_not_found') return fail(404, 'submission_not_found');
    if (loaded.status === 'not_platform_owner') return fail(403, 'not_platform_owner');
    if (loaded.status !== 'ok') return fail(503, 'submission_unavailable');
    submission = loaded.submission;
  }
  const evidence = mergeEvidenceSets(supplied, submission?.attachedRefs ?? []);
  if (evidence.length === 0) return fail(400, 'evidence_required');

  const digests = new Set(evidence.map((ref) => ref.refDigestSha256));
  const approved = new Set(body.providerDisclosure?.approvedRefDigests ?? []);
  for (const digest of approved) if (!digests.has(digest)) return fail(400, 'disclosure_outside_evidence_set', { digest });

  const common = { admin, actor: reviewer, requestId, evidence, providerId: 'anthropic' as const,
    approvedDisclosure: approved, artifactConfig: deps.artifactConfig ?? readEngineeringArtifactConfig(env),
    submission, recordAudit };

  const run = async (work: () => Promise<EngineeringInvestigationOutcome>): Promise<EngineeringInvestigationResponse> => {
    try {
      return { status: 200, body: { ok: true, ...(await work()) } };
    } catch (caught) {
      if (caught instanceof ForgewingConversationUnavailable && caught.reason === 'budget_exhausted') {
        return fail(429, 'budget_exhausted', { requestId });
      }
      if (caught instanceof Error && caught.message === 'engineering_evidence_audit_failed') {
        return fail(503, 'engineering_evidence_audit_failed', { requestId });
      }
      console.error('[forgewingEngineeringInvestigation] failed', {
        requestId, errorClass: caught instanceof Error ? caught.name : typeof caught });
      return fail(503, 'engineering_investigation_failed', { requestId });
    }
  };

  if (body.mode === 'evidence_report') return run(() => (deps.buildReport ?? buildEngineeringEvidenceReport)(common));

  if ((deps.activation ?? engineeringInvestigationActivation)(env) !== 'enabled') {
    return fail(503, 'engineering_investigation_unqualified', { requestId });
  }
  const model = resolveProjectAskModel(env, body.requestedModel);
  if (!isForgewingModelAvailable(model.model, deps.qualifiedModels ?? FORGEWING_ENGINEERING_COMPATIBLE_MODELS, env)) {
    return fail(503, 'engineering_model_unqualified', { model: model.model, requestId });
  }
  const eligibility = await (deps.resolveEligibility ?? resolveForgewingWorkflowEligibility)(admin, {
    organizationId: actor.organizationId, workflow: 'engineering_investigation', contentClasses: ['text_excerpts'],
  }, { env });
  if (!eligibility.eligible) return fail(403, 'forgewing_not_permitted', { reason: eligibility.reason, requestId });
  if (!env.ANTHROPIC_API_KEY?.trim()) return fail(503, 'ai_not_configured', { requestId });
  return run(() => (deps.runConversation ?? runForgewingEngineeringInvestigation)({ ...common,
    organizationId: actor.organizationId, question: body.question!, history: body.history,
    model: model.model, dailyCap: eligibility.dailyCap }));
}
