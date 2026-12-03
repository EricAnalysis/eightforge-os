import type { RepositoryPlanRunRequest, TriagedSignalRepositoryPlanRunRequest } from '@/lib/repositoryPlanRunWire';
import { IMPROVEMENT_SIGNAL_SUBMISSIONS_TABLE } from '@/lib/server/improvementSignalSubmissions';
import { IMPROVEMENT_SIGNAL_TRIAGE_TABLE } from '@/lib/server/improvementSignalTriage';
import {
  createRepositoryPlanGenerationJob,
  createRepositoryPlanGenerationJobFromTriage,
  readRepositoryPlanGenerationJob,
} from '@/lib/server/repositoryPlanGenerationJobs';
import { resolveForgewingDataPolicy, type AiDataPolicyDecision } from '@/lib/server/forgewingGates';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { resolveEffectiveReviewedSpecification } from '@/lib/workflowEffectiveReviewedSpecification';
import { buildTriagedSignalImplementationPlan } from '@/lib/triagedSignalImplementationPlan';
import type { TrustedImplementationPlanArtifact } from '@/lib/triagedSignalPlanSchema';
import { buildWorkflowImplementationPlan } from '@/lib/workflowImplementationPlan';

type QueryResult = PromiseLike<{ data: unknown; error: unknown }>;
type Query = {
  select(columns: string): Query;
  eq(column: string, value: unknown): Query;
  maybeSingle(): QueryResult;
  then<TResult1 = { data: unknown; error: unknown }, TResult2 = never>(
    onfulfilled?: ((value: { data: unknown; error: unknown }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>;
};
type AdminClient = Readonly<{
  from(table: string): Readonly<{ select(columns: string): Query }>;
  rpc: (name: string, args?: Record<string, unknown>) => QueryResult;
}>;

export type RepositoryPlanRunActor = Readonly<{
  actorId: string;
  email: string | null;
  role: string | null;
}>;

const publicFailureCodes = new Set([
  'provider_disabled', 'provider_timeout', 'provider_failed', 'invalid_provider_output',
  'trusted_source_invalid', 'repository_mismatch', 'persistence_failed', 'worker_failed',
]);

/**
 * G-6 provider disclosure (B4): approval for EightForge platform staff (G-5) is
 * not approval for an AI provider. An operator-reported improvement's plan sends
 * the reviewer summary (text derived from customer content) to the provider, so
 * the organization's existing ForgeWing data policy must currently approve
 * `text_excerpts` for that provider. Nothing is inferred from the G-5 approval.
 * The worker's source read enforces the same rule in the database.
 */
export const OPERATOR_IMPROVEMENT_PROVIDER = 'anthropic' as const;
export const OPERATOR_IMPROVEMENT_PROVIDER_CONTENT_CLASS = 'text_excerpts' as const;

type TrustedPlanRead =
  | Readonly<{ ok: true; plan: TrustedImplementationPlanArtifact; organizationId: string | null }>
  | Readonly<{ ok: false }>;

/**
 * B8.3d: the plan of one exact triage review, from allowlisted columns only.
 * The rationale and the reviewer are never selected. The job RPC re-checks that
 * this triage is current, routed to engineering, and of this classification.
 * G-6: the reviewer summary and the approved-proposal digest are read for the
 * builder; the original statement table and the proposal text are never read.
 */
async function readTriagedSignalPlan(pin: TriagedSignalRepositoryPlanRunRequest, admin: AdminClient): Promise<TrustedPlanRead> {
  const triage = await admin.from(IMPROVEMENT_SIGNAL_TRIAGE_TABLE)
    .select('id, submission_id, signal_kind, triage_version, disposition, capability_scope, semantics_defect_class, plan_classification, reviewed_summary, reviewed_disclosure_digest_sha256')
    .eq('id', pin.triageReviewId).eq('triage_version', pin.triageVersion).maybeSingle();
  if (triage.error || triage.data === null || typeof triage.data !== 'object') return { ok: false };
  const submissionId = (triage.data as { submission_id?: unknown }).submission_id;
  const submission = await admin.from(IMPROVEMENT_SIGNAL_SUBMISSIONS_TABLE)
    .select('id, signal_kind, signal_code, payload').eq('id', submissionId).maybeSingle();
  if (submission.error || submission.data === null) return { ok: false };
  const planned = buildTriagedSignalImplementationPlan({ submissionRow: submission.data, triageRow: triage.data });
  if (!planned.ok) return { ok: false };
  if (!isOperatorImprovementPlan(planned.artifact)) return { ok: true, plan: planned.artifact, organizationId: null };
  // Operator kind only: the organization, for the provider data-policy check. It
  // never enters the plan.
  const scope = await admin.from(IMPROVEMENT_SIGNAL_SUBMISSIONS_TABLE)
    .select('organization_id').eq('id', submissionId).maybeSingle();
  const organizationId = !scope.error && scope.data !== null && typeof scope.data === 'object'
    ? (scope.data as { organization_id?: unknown }).organization_id : null;
  return { ok: true, plan: planned.artifact, organizationId: typeof organizationId === 'string' ? organizationId : null };
}

function isOperatorImprovementPlan(plan: TrustedImplementationPlanArtifact): boolean {
  return plan.plannedSteps.some((step) => 'specification' in step && typeof step.specification === 'object'
    && step.specification !== null
    && (step.specification as { signalKind?: unknown }).signalKind === 'operator_reported_improvement');
}

async function readTrustedPlan(pin: RepositoryPlanRunRequest, admin: AdminClient): Promise<TrustedPlanRead> {
  if ('triageReviewId' in pin) return readTriagedSignalPlan(pin, admin);
  const plan = await readAssessmentPlan(pin, admin);
  return plan ? { ok: true, plan, organizationId: null } : { ok: false };
}

async function readAssessmentPlan(pin: Exclude<RepositoryPlanRunRequest, TriagedSignalRepositoryPlanRunRequest>,
  admin: AdminClient): Promise<TrustedImplementationPlanArtifact | null> {
  const assessment = await admin.from('workflow_assessments')
    .select('id, assessment_version, source_submission_id, assessment, authority, requires_human_review, created_at')
    .eq('id', pin.assessmentId).eq('assessment_version', pin.assessmentVersion).maybeSingle();
  if (assessment.error || assessment.data === null) return null;
  const review = await admin.from('workflow_assessment_reviews')
    .select('id, assessment_id, assessment_version, source_submission_id, review_version, reviewer_actor_id, overall_disposition, reviewer_summary, created_at')
    .eq('id', pin.reviewId).eq('review_version', pin.reviewVersion)
    .eq('assessment_id', pin.assessmentId).eq('assessment_version', pin.assessmentVersion).maybeSingle();
  if (review.error || review.data === null) return null;
  const steps = await admin.from('workflow_assessment_step_reviews')
    .select('id, review_id, assessment_step_id, proposed_classification, reviewed_classification, disposition, reviewer_notes, accepted_specification, created_at')
    .eq('review_id', pin.reviewId);
  if (steps.error || !Array.isArray(steps.data)) return null;
  const resolved = resolveEffectiveReviewedSpecification({ pin, assessmentRow: assessment.data,
    reviewRow: review.data, stepReviewRows: steps.data });
  if (!resolved.ok) return null;
  const planned = buildWorkflowImplementationPlan(resolved.artifact);
  return planned.ok ? planned.artifact : null;
}

/** Derives the immutable Plan V1 server-side, then queues only its exact identity. */
export async function createWorkflowRepositoryPlanRun(
  request: RepositoryPlanRunRequest,
  actor: RepositoryPlanRunActor,
  dependencies: Readonly<{ admin?: AdminClient; resolveDataPolicy?: typeof resolveForgewingDataPolicy }> = {},
) {
  const configuredAdmin = dependencies.admin ? null : getSupabaseAdmin();
  const admin: AdminClient | null = dependencies.admin
    ?? (configuredAdmin as unknown as AdminClient | null);
  if (!admin) return { ok: false, code: 'not_configured' } as const;
  try {
    const read = await readTrustedPlan(request, admin);
    if (!read.ok) return { ok: false, code: 'invalid_pin' } as const;
    const plan = read.plan;
    if (!plan.plannedSteps.some((step) => step.effectiveClassification === request.classification)) {
      return { ok: false, code: 'classification_not_present' } as const;
    }
    if (isOperatorImprovementPlan(plan)) {
      // Actionable, not inferred: no job until the organization's own ForgeWing
      // data policy approves this content class for this provider.
      const decision: AiDataPolicyDecision = read.organizationId === null
        ? { approved: false, reason: 'lookup_failed', contentClass: OPERATOR_IMPROVEMENT_PROVIDER_CONTENT_CLASS }
        : await (dependencies.resolveDataPolicy ?? resolveForgewingDataPolicy)(
          admin as unknown as Parameters<typeof resolveForgewingDataPolicy>[0], {
            organizationId: read.organizationId, provider: OPERATOR_IMPROVEMENT_PROVIDER,
            contentClasses: [OPERATOR_IMPROVEMENT_PROVIDER_CONTENT_CLASS] });
      if (!decision.approved) return { ok: false, code: 'provider_disclosure_not_authorized',
        blocked: { provider: OPERATOR_IMPROVEMENT_PROVIDER, contentClass: OPERATOR_IMPROVEMENT_PROVIDER_CONTENT_CLASS,
          reason: decision.reason } } as const;
    }
    const created = 'triageReviewId' in request
      ? await createRepositoryPlanGenerationJobFromTriage({
        ...request,
        requestedByActorId: actor.actorId,
        implementationPlanV1DigestSha256: plan.digest.value,
      }, { control: admin })
      : await createRepositoryPlanGenerationJob({
        ...request,
        requestedByActorId: actor.actorId,
        implementationPlanV1DigestSha256: plan.digest.value,
      }, { control: admin });
    if (!created.ok) return { ok: false,
      code: created.code === 'not_configured' ? 'not_configured' : 'create_failed' } as const;
    return { ok: true, job: { jobId: created.jobId, status: created.status,
      classification: request.classification } } as const;
  } catch {
    return { ok: false, code: 'create_failed' } as const;
  }
}

/** Maps the private job row to the bounded operator status contract. */
export async function readWorkflowRepositoryPlanRun(
  jobId: string,
  dependencies: Readonly<{ admin?: AdminClient }> = {},
) {
  const configuredAdmin = dependencies.admin ? null : getSupabaseAdmin();
  const admin: AdminClient | null = dependencies.admin
    ?? (configuredAdmin as unknown as AdminClient | null);
  if (!admin) return { ok: false, code: 'not_configured' } as const;
  const read = await readRepositoryPlanGenerationJob(jobId, { control: admin });
  if (!read.ok) return { ok: false,
    code: read.code === 'not_found' ? 'not_found'
      : read.code === 'not_configured' ? 'not_configured' : 'read_failed' } as const;
  const row = read.job;
  const base = { jobId: row.job_id, classification: row.classification, status: row.job_status };
  if (row.job_status === 'failed') return { ok: true,
    job: { ...base, status: 'failed' as const,
      failureCode: row.failure_code && publicFailureCodes.has(row.failure_code)
        ? row.failure_code : 'worker_failed' } } as const;
  if (row.job_status === 'succeeded') {
    if (!row.plan_v2_run_id || !row.plan_v2_digest_sha256 || !row.repository_commit_sha) {
      return { ok: false, code: 'read_failed' } as const;
    }
    return { ok: true, job: { ...base, status: 'succeeded' as const, result: {
      planV2RunId: row.plan_v2_run_id, planV2DigestSha256: row.plan_v2_digest_sha256,
      repositoryCommitSha: row.repository_commit_sha,
      providerCallCount: row.provider_call_count as 0 | 1,
    } } } as const;
  }
  return { ok: true, job: { ...base, status: row.job_status } } as const;
}
