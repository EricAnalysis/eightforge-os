// lib/server/workflowAssessmentClaim.ts
// The one path to a workflow assessment provider call.
//
// Both the scheduled sweep and the manual trigger converge here. Neither may
// reach the provider without first holding a claim, which is what closes
// sweep/sweep, sweep/manual and manual/manual double-spend with a single rule
// rather than three.
//
// The claim is acquired atomically in the database before any provider access
// and carries a one-time claim token and an immutable lease (20261108120000).
// Every later write -- call intent, call result, the assessment with the
// attempt's success, or the attempt's failure -- presents that token and is
// refused once the claim is expired or terminal. A caller that loses the race
// receives `nothing_claimable` and does nothing.
//
// Attempts are operational coordination state. Nothing here writes canonical
// truth, Validator state, Project Truth, decisions, actions, or any executable
// rule, and an attempt row is never reviewed-specification authority.

import type { SupabaseClient } from '@supabase/supabase-js';

import {
  readForgewingWorkflowDailyCap,
  resolveForgewingWorkflowEligibility,
  type AiProviderContentClass,
} from '@/lib/server/forgewingGates';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import {
  isWorkflowAssessmentEnabled,
  isWorkflowAssessmentGenerationQualified,
  runAndRecordWorkflowAssessment,
  type WorkflowAssessmentRunResult,
} from '@/lib/server/workflowAssessment';

export const WORKFLOW_ASSESSMENT_CLAIM_FUNCTION =
  'claim_fenced_workflow_assessment_attempt' as const;
export const WORKFLOW_ASSESSMENT_FAIL_FUNCTION =
  'fail_workflow_assessment_attempt' as const;
export const WORKFLOW_ASSESSMENT_RECOVER_FUNCTION =
  'recover_abandoned_workflow_assessment_attempts' as const;
export const WORKFLOW_ASSESSMENT_CANDIDATE_ORGANIZATIONS_FUNCTION =
  'list_workflow_assessment_candidate_organizations' as const;

/**
 * What an assessment sends to the provider: intake answers and bounded
 * attachment excerpts, all text. Images are never sent.
 */
export const WORKFLOW_ASSESSMENT_CONTENT_CLASSES: readonly AiProviderContentClass[] = Object.freeze(['text_excerpts']);

/**
 * Total attempts per submission: one execution plus one automatic retry.
 *
 * Deliberately small. This is the first path from a public submission to
 * provider spend, and one retry absorbs a transient failure without funding
 * repeated attempts on a submission that will never succeed. After the second
 * failure the submission is exhausted and excluded from automatic execution, so
 * a permanently failing row cannot starve later work. A recovered (abandoned)
 * attempt is never followed by an automatic attempt at all.
 *
 * Server-side only. It is never read from client input and never appears in
 * provider output, so neither can widen it.
 */
export const WORKFLOW_ASSESSMENT_MAX_ATTEMPTS = 2;

/**
 * Maximum provider attempts one scheduled sweep may make.
 *
 * The cron is daily, so this is the scheduled ceiling on provider spend: at
 * most one attempt per day, independent of how many submissions are waiting.
 * It counts ATTEMPTS, not successes -- a failure consumes the batch just as a
 * success would.
 *
 * One, not three, since D2 (2026-11-06): a single attempt may run up to 600 s (D4),
 * so only one fits the sweep route's 660 s budget, which is also the claim lease.
 *
 * It does not interact with the per-submission ceiling. A submission still gets
 * at most WORKFLOW_ASSESSMENT_MAX_ATTEMPTS across its whole lifetime, and never
 * more than one attempt within a single sweep.
 *
 * A V1 safety constant rather than a tuned value: it exists to bound exposure
 * before there is any usage, latency, failure-rate or cost measurement to tune
 * against. Server-side only, never client- or provider-configurable.
 */
export const WORKFLOW_ASSESSMENT_SWEEP_BATCH_SIZE = 1;

/** Abandoned claims one sweep may terminalize. Database-only work; no provider. */
export const WORKFLOW_ASSESSMENT_RECOVERY_BATCH_SIZE = 10;

/**
 * Organizations whose submissions may be claimed, resolved through the shared
 * Forgewing gates before any claim: kill switch, workflow activation,
 * commercial entitlement, data-processing authorization for every content
 * class, and a configured daily cap. A denied organization's submissions are
 * never claimed, so a denial never spends a lifetime attempt. The budget slot
 * itself is reserved atomically with the claim, in the database.
 */
export type WorkflowAssessmentOrganizationGate =
  | Readonly<{ status: 'eligible'; organizationIds: readonly string[]; dailyCap: number; candidates: number }>
  | Readonly<{ status: 'no_eligible_organization'; candidates: number }>
  | Readonly<{ status: 'gate_lookup_failed' }>;

export type WorkflowAssessmentGateDependencies = Readonly<{
  resolveEligibility?: typeof resolveForgewingWorkflowEligibility;
}>;

export async function resolveWorkflowAssessmentOrganizationGate(
  admin: SupabaseClient,
  dependencies: WorkflowAssessmentGateDependencies = {},
): Promise<WorkflowAssessmentOrganizationGate> {
  let candidates: string[];
  try {
    const listed = await admin.rpc(WORKFLOW_ASSESSMENT_CANDIDATE_ORGANIZATIONS_FUNCTION);
    if (listed.error || !Array.isArray(listed.data)) return { status: 'gate_lookup_failed' };
    candidates = [...new Set((listed.data as Array<{ organization_id?: unknown }>)
      .map((row) => row?.organization_id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0))];
  } catch {
    return { status: 'gate_lookup_failed' };
  }
  const resolve = dependencies.resolveEligibility ?? resolveForgewingWorkflowEligibility;
  const eligible: string[] = [];
  for (const organizationId of candidates) {
    const decision = await resolve(admin, {
      organizationId, workflow: 'workflow_assessment', contentClasses: WORKFLOW_ASSESSMENT_CONTENT_CLASSES,
    });
    if (decision.eligible) eligible.push(organizationId);
  }
  if (eligible.length === 0) return { status: 'no_eligible_organization', candidates: candidates.length };
  return {
    status: 'eligible',
    organizationIds: eligible,
    dailyCap: readForgewingWorkflowDailyCap('workflow_assessment'),
    candidates: candidates.length,
  };
}

type AttemptIdentity = Readonly<{
  attemptId: string;
  submissionId: string;
  attemptNumber: number;
  outcome: WorkflowAssessmentRunResult['status'];
  recorded: boolean;
}>;

export type WorkflowAssessmentExecutionResult =
  | Readonly<{ status: 'not_configured' }>
  | Readonly<{ status: 'assessment_disabled' }>
  | Readonly<{ status: 'generation_mode_unsupported' }>
  | Readonly<{ status: 'no_eligible_organization'; candidates: number }>
  | Readonly<{ status: 'gate_lookup_failed' }>
  | Readonly<{ status: 'nothing_claimable' }>
  | Readonly<{ status: 'claim_failed'; reason: string }>
  | (AttemptIdentity & Readonly<{
      status: 'attempt_finalization_failed';
      reason: 'finalization_rpc_error' | 'finalization_rpc_threw';
    }>)
  // The claim can no longer be finalized by its owner (expired, or a dispatched
  // call is unaccounted). It stays claimed until recovery terminalizes it; it
  // is never retried automatically.
  | (AttemptIdentity & Readonly<{ status: 'attempt_left_for_recovery'; reason: string }>)
  | (AttemptIdentity & Readonly<{ status: 'attempt_completed' }>);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

const RECOVERY_ROUTED_FAILURES = [
  'workflow_assessment_call_unresolved',
  'workflow_assessment_claim_expired',
] as const;

/**
 * Claims one submission, assesses it, and finalizes the attempt.
 *
 * `submissionId` narrows the claim to a specific submission for the manual
 * trigger. It does not relax eligibility: an exhausted, recovered or
 * already-claimed submission is refused identically, so manual execution
 * cannot bypass the retry cap that bounds the sweep.
 */
export async function executeClaimedWorkflowAssessment(
  submissionId?: string,
  excludeSubmissionIds: readonly string[] = [],
  /** Resolved once per sweep; resolved here when absent. */
  organizationGate?: WorkflowAssessmentOrganizationGate,
  dependencies: WorkflowAssessmentGateDependencies = {},
): Promise<WorkflowAssessmentExecutionResult> {
  // Checked before the claim: a disabled deployment must not create attempt
  // rows, let alone approach the provider.
  if (!isWorkflowAssessmentEnabled()) return { status: 'assessment_disabled' };
  // Only the qualified decomposed generation may run. An absent, invalid or
  // single-call mode fails closed here, before any claim or attempt.
  if (!isWorkflowAssessmentGenerationQualified()) return { status: 'generation_mode_unsupported' };

  const admin = getSupabaseAdmin();
  if (!admin) return { status: 'not_configured' };

  // The organization gates, also before the claim: a denied organization's
  // submission is never claimed, so it keeps both lifetime attempts.
  const gate = organizationGate ?? await resolveWorkflowAssessmentOrganizationGate(admin, dependencies);
  if (gate.status !== 'eligible') return gate;

  const claim = await admin.rpc(WORKFLOW_ASSESSMENT_CLAIM_FUNCTION, {
    p_max_attempts: WORKFLOW_ASSESSMENT_MAX_ATTEMPTS,
    p_submission_id: submissionId ?? null,
    // Submissions already attempted in this sweep. A failed attempt is terminal
    // and may leave the submission eligible again, so without this the next
    // claim in the same invocation could immediately spend its second attempt.
    p_exclude_submission_ids: excludeSubmissionIds.length > 0
      ? [...excludeSubmissionIds] : null,
    // Narrowing only: the claim selects within these organizations and spends
    // the claimed organization's durable budget slot in the same transaction.
    p_eligible_organization_ids: [...gate.organizationIds],
    p_daily_cap: gate.dailyCap,
  });
  if (claim.error) return { status: 'claim_failed', reason: claim.error.message };

  const row = Array.isArray(claim.data) ? claim.data[0] : claim.data;
  // No row means nothing was eligible: already assessed, already claimed by a
  // concurrent caller, recovered, or out of attempts. In every case, no
  // provider call.
  if (!isRecord(row)) return { status: 'nothing_claimable' };

  const attemptId = row.attempt_id;
  const claimedSubmission = row.source_submission_id;
  const attemptNumber = row.attempt_number;
  const claimToken = row.claim_token;
  const leaseExpiresAt = row.lease_expires_at;
  if (typeof attemptId !== 'string' || typeof claimedSubmission !== 'string') {
    return { status: 'claim_failed', reason: 'claim_row_malformed' };
  }
  // A claim without a token is not fenced: refuse it rather than run unfenced.
  // It expires and is recovered without any provider call.
  if (typeof claimToken !== 'string' || typeof leaseExpiresAt !== 'string') {
    return { status: 'claim_failed', reason: 'claim_unfenced' };
  }

  // The provider call happens here, and only here, while the claim is held.
  let outcome: WorkflowAssessmentRunResult;
  let executionThrew = false;
  try {
    outcome = await runAndRecordWorkflowAssessment(claimedSubmission, {
      attemptId, submissionId: claimedSubmission, claimToken, leaseExpiresAt,
    });
  } catch {
    // The error itself is never surfaced: it may quote provider output.
    executionThrew = true;
    outcome = { status: 'assessment_not_produced', reason: 'execution_threw' };
  }

  const recorded = outcome.status === 'assessment_recorded';
  const attempt: AttemptIdentity = {
    attemptId,
    submissionId: claimedSubmission,
    attemptNumber: typeof attemptNumber === 'number' ? attemptNumber : 0,
    outcome: outcome.status,
    recorded,
  };
  // Success was finalized atomically with the assessment, inside the run.
  if (recorded) return { status: 'attempt_completed', ...attempt };

  const failureClass = executionThrew ? 'execution_threw'
    : outcome.status === 'accounting_failed' ? 'call_accounting_failed'
      : outcome.status;
  try {
    const failed = await admin.rpc(WORKFLOW_ASSESSMENT_FAIL_FUNCTION, {
      p_attempt_id: attemptId,
      p_claim_token: claimToken,
      // Reason code only, never provider or intake prose.
      p_failure_class: failureClass,
    });
    if (failed.error) {
      const message = failed.error.message ?? '';
      const routed = RECOVERY_ROUTED_FAILURES.find((code) => message.includes(code));
      // An unaccounted call or an expired claim cannot be failed by its owner;
      // recovery terminalizes it after the lease. Never retried here.
      if (routed || outcome.status === 'claim_lost') {
        return {
          status: 'attempt_left_for_recovery', ...attempt,
          reason: routed ?? (outcome.status === 'claim_lost' ? outcome.reason : 'claim_lost'),
        };
      }
      return { status: 'attempt_finalization_failed', ...attempt, reason: 'finalization_rpc_error' };
    }
  } catch {
    // The database state cannot be inferred after a transport failure. Preserve
    // the known assessment outcome without asserting a terminal attempt state.
    // Never retry either finalization or provider execution implicitly.
    return { status: 'attempt_finalization_failed', ...attempt, reason: 'finalization_rpc_threw' };
  }

  return { status: 'attempt_completed', ...attempt };
}

export type RecoveredWorkflowAssessmentAttempt = Readonly<{
  attemptId: string;
  submissionId: string;
  outcome: string;
  failureClass: string | null;
  unknownCalls: number;
}>;

/** The operator-facing projection: attempt identifiers and reason codes only. */
export function summarizeRecoveredWorkflowAssessmentAttempts(
  recovered: readonly RecoveredWorkflowAssessmentAttempt[] | undefined,
): ReadonlyArray<Readonly<{ attemptId: string; outcome: string; failureClass: string | null; unknownCalls: number }>> {
  return (recovered ?? []).map((entry) => ({
    attemptId: entry.attemptId, outcome: entry.outcome,
    failureClass: entry.failureClass, unknownCalls: entry.unknownCalls,
  }));
}

export type WorkflowAssessmentRecoveryResult =
  | Readonly<{ status: 'not_configured' }>
  | Readonly<{ status: 'recovery_failed'; reason: string }>
  | Readonly<{ status: 'ok'; recovered: readonly RecoveredWorkflowAssessmentAttempt[] }>;

/**
 * Terminalizes abandoned claims (lease plus grace elapsed) through the
 * privileged database recovery. No provider call, no new attempt, no budget
 * change; recovered submissions are never claimed again automatically.
 * Identifiers and reason codes only.
 */
export async function recoverAbandonedWorkflowAssessmentAttempts(): Promise<WorkflowAssessmentRecoveryResult> {
  const admin = getSupabaseAdmin();
  if (!admin) return { status: 'not_configured' };
  try {
    const result = await admin.rpc(WORKFLOW_ASSESSMENT_RECOVER_FUNCTION, {
      p_limit: WORKFLOW_ASSESSMENT_RECOVERY_BATCH_SIZE,
      p_recovered_by: 'sweep',
    });
    if (result.error) return { status: 'recovery_failed', reason: 'recovery_rpc_error' };
    const recovered = (Array.isArray(result.data) ? result.data : []).flatMap(
      (entry): RecoveredWorkflowAssessmentAttempt[] => {
        if (!isRecord(entry) || typeof entry.attempt_id !== 'string'
          || typeof entry.source_submission_id !== 'string') return [];
        return [{
          attemptId: entry.attempt_id,
          submissionId: entry.source_submission_id,
          outcome: typeof entry.outcome === 'string' ? entry.outcome : 'unknown',
          failureClass: typeof entry.failure_class === 'string' ? entry.failure_class : null,
          unknownCalls: typeof entry.unknown_calls === 'number' ? entry.unknown_calls : 0,
        }];
      });
    return { status: 'ok', recovered };
  } catch {
    return { status: 'recovery_failed', reason: 'recovery_rpc_threw' };
  }
}

export type WorkflowAssessmentSweepResult = Readonly<{
  attempted: number;
  recorded: number;
  outcomes: readonly WorkflowAssessmentExecutionResult[];
  recovered: readonly RecoveredWorkflowAssessmentAttempt[];
  recoveryFailed: boolean;
  stoppedBecause: 'batch_full' | 'nothing_claimable' | 'disabled' | 'not_configured'
    | 'generation_mode_unsupported' | 'no_eligible_organization' | 'gate_lookup_failed'
    | 'claim_failed' | 'attempt_finalization_failed' | 'attempt_left_for_recovery';
}>;

/**
 * One scheduled sweep: recover abandoned claims, then claim, assess, finalize,
 * repeat, up to the batch cap.
 *
 * Recovery runs first and regardless of enablement: it is database-only
 * bookkeeping (no provider call, no attempt, no budget), and a disabled
 * deployment must still be able to terminalize claims left by a previous one.
 *
 * Deliberately "find next eligible, claim, process" rather than "select three
 * then process those three". A projection taken up front goes stale the moment
 * a concurrent sweep claims one of them, and acting on it would either waste
 * the batch or authorize a second call on a submission already being assessed.
 * The database claim is consulted afresh each iteration and remains the only
 * thing that authorizes provider access.
 *
 * Sequential, never parallel: three concurrent provider calls would be three
 * simultaneous costs and a much wider failure window.
 */
export async function sweepWorkflowAssessments(
  dependencies: WorkflowAssessmentGateDependencies = {},
): Promise<WorkflowAssessmentSweepResult> {
  const outcomes: WorkflowAssessmentExecutionResult[] = [];
  const attemptedSubmissions: string[] = [];
  const admin = getSupabaseAdmin();
  const recovery = admin ? await recoverAbandonedWorkflowAssessmentAttempts() : null;
  const recovered = recovery?.status === 'ok' ? recovery.recovered : [];
  const recoveryFailed = recovery?.status === 'recovery_failed';
  const done = (stoppedBecause: WorkflowAssessmentSweepResult['stoppedBecause']): WorkflowAssessmentSweepResult => ({
    attempted: outcomes.length,
    recorded: outcomes.filter((entry) => 'recorded' in entry && entry.recorded).length,
    outcomes,
    recovered,
    recoveryFailed,
    stoppedBecause,
  });

  if (!isWorkflowAssessmentEnabled()) return done('disabled');
  if (!isWorkflowAssessmentGenerationQualified()) return done('generation_mode_unsupported');
  if (!admin) return done('not_configured');
  // One gate resolution per sweep. The claim still reserves each call's budget.
  const gate = await resolveWorkflowAssessmentOrganizationGate(admin, dependencies);
  if (gate.status !== 'eligible') return done(gate.status);

  for (let index = 0; index < WORKFLOW_ASSESSMENT_SWEEP_BATCH_SIZE; index += 1) {
    const result = await executeClaimedWorkflowAssessment(undefined, attemptedSubmissions, gate);

    if (result.status === 'attempt_finalization_failed' || result.status === 'attempt_left_for_recovery') {
      outcomes.push(result);
      return done(result.status);
    }

    if (result.status !== 'attempt_completed') {
      // Nothing left to claim, or a condition that applies to the whole sweep.
      return done(result.status === 'nothing_claimable' ? 'nothing_claimable'
        : result.status === 'assessment_disabled' ? 'disabled'
          : result.status === 'generation_mode_unsupported' ? 'generation_mode_unsupported'
            : result.status === 'not_configured' ? 'not_configured'
              : result.status === 'no_eligible_organization' ? 'no_eligible_organization'
                : result.status === 'gate_lookup_failed' ? 'gate_lookup_failed'
                  : 'claim_failed');
    }

    outcomes.push(result);
    attemptedSubmissions.push(result.submissionId);
  }

  return done('batch_full');
}
