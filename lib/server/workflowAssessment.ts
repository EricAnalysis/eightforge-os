// lib/server/workflowAssessment.ts
// Server seam for the Forgewing workflow assessment.
//
// This is the only production module permitted to reach the Forgewing workflow
// assessment task (see lib/architecture/importBoundaries.test.ts). It exists
// because the task itself is pure: Forgewing may not import a database client,
// so loading the immutable submission and persisting the derived assessment
// happen here, on the trusted side of the boundary.
//
// The persisted intake submission is the sole authority for assessment input.
// Caller-supplied prose is never accepted: this module takes a submission id
// and reads the row through the SECURITY DEFINER seam.
//
// Every write here is authorized by the attempt's database-issued claim token
// (20261108120000): a provider call is dispatched only after its intent is
// durable, each result is recorded exactly once before any later stage, and
// the assessment is persisted atomically with the attempt's success. An
// expired or terminal claim can write nothing.
//
// Nothing here writes canonical truth, Validator state, Project Truth,
// decisions, actions, or any executable rule. The output is a proposal.

import { canonicalJson, hashCanonical, sha256Hex } from '@/lib/extraction/domain/hash';
import type { ForgewingProviderObservation, ForgewingProviderRequest } from '@/lib/forgewing/runtime/client';
import { createObservedWorkflowAssessmentStageProvider } from '@/lib/forgewing/runtime/observedWorkflowAssessmentClient';
import {
  runDecomposedWorkflowAssessment,
  type WorkflowAssessmentStageOutcome,
} from '@/lib/forgewing/tasks/workflowAssessmentDecomposed';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import {
  getForgewingWorkflowAssessmentGenerationMode,
  isForgewingWorkflowAssessmentEnabled,
} from '@/lib/forgewing/runtime/modelConfig';
import { loadWorkflowIntakeSubmission } from '@/lib/server/workflowIntakeRead';
import { loadAssessmentAttachmentContext } from '@/lib/server/workflowAssessmentEvidence';

export const WORKFLOW_ASSESSMENT_TABLE = 'workflow_assessments' as const;
export const WORKFLOW_ASSESSMENT_BEGIN_CALL_FUNCTION = 'begin_workflow_assessment_provider_call' as const;
export const WORKFLOW_ASSESSMENT_RECORD_CALL_FUNCTION = 'record_workflow_assessment_provider_call_result' as const;
export const WORKFLOW_ASSESSMENT_SUCCEED_FUNCTION = 'succeed_workflow_assessment_attempt' as const;

/**
 * Whether assessment is enabled, re-exported through this seam.
 *
 * This module is already the single authorized Forgewing consumer. Exposing the
 * flag here lets the production caller check it without becoming a second
 * Forgewing consumer itself, so the non-authority seal keeps exactly the
 * consumers it had.
 */
export function isWorkflowAssessmentEnabled(): boolean {
  return isForgewingWorkflowAssessmentEnabled();
}

/**
 * Whether the configured generation mode is the qualified one. Only the exact
 * `decomposed` value (P5_RUN3_QUALIFIED) may run; an absent, invalid or
 * single-call mode fails closed instead of falling back to the unqualified
 * single-call path. Checked before any claim, so it never spends an attempt.
 */
export function isWorkflowAssessmentGenerationQualified(): boolean {
  return getForgewingWorkflowAssessmentGenerationMode() === 'decomposed';
}

// Re-exported so this module's public surface is unchanged. The
// implementation lives in a neutral module the review read seam also uses,
// so neither guarded seam has to import the other.
export {
  WORKFLOW_INTAKE_READ_FUNCTION,
  type LoadedWorkflowIntakeSubmission,
} from '@/lib/server/workflowIntakeRead';
export { loadWorkflowIntakeSubmission };

/** The claim that authorizes this run: issued once by the database claim. */
export type WorkflowAssessmentClaimContext = Readonly<{
  attemptId: string;
  submissionId: string;
  claimToken: string;
  leaseExpiresAt: string;
}>;

export type WorkflowAssessmentRunResult =
  | Readonly<{ status: 'submission_not_found' }>
  | Readonly<{ status: 'not_configured' }>
  | Readonly<{ status: 'generation_mode_unsupported' }>
  | Readonly<{ status: 'assessment_not_produced'; reason: string }>
  | Readonly<{ status: 'persist_failed'; reason: string }>
  // The claim expired or was terminalized: nothing more may be written for it.
  | Readonly<{ status: 'claim_lost'; reason: string }>
  // A required accounting write could not be made; no further provider call
  // was started and nothing was persisted.
  | Readonly<{ status: 'accounting_failed'; reason: string }>
  | Readonly<{
      status: 'assessment_recorded';
      assessmentId: string;
      sourceSubmissionId: string;
      assessmentVersion: number;
      requiresHumanReview: true;
      authority: 'non_authoritative';
    }>;

type AdminClient = NonNullable<ReturnType<typeof getSupabaseAdmin>>;
type RpcError = Readonly<{ message?: string }> | null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

const CLAIM_LOST_CODES = [
  'workflow_assessment_claim_expired',
  'workflow_assessment_claim_terminal',
  'workflow_assessment_claim_token_mismatch',
  'workflow_assessment_claim_not_found',
  'workflow_assessment_insufficient_lease',
] as const;

/** Reason codes only; database error prose is never surfaced. */
function lifecycleReason(error: RpcError): { claimLost: boolean; reason: string } {
  const message = error?.message ?? '';
  const code = CLAIM_LOST_CODES.find((candidate) => message.includes(candidate));
  if (code) return { claimLost: true, reason: code };
  const known = /workflow_assessment_[a-z_]+/.exec(message)?.[0];
  return { claimLost: false, reason: known ?? 'rpc_error' };
}

class WorkflowAssessmentLifecycleError extends Error {
  constructor(readonly claimLost: boolean, readonly reason: string) {
    super(reason);
    this.name = 'WorkflowAssessmentLifecycleError';
  }
}

/** Content-free identity of one stage request: digests only, never text. */
export function workflowAssessmentStageRequestDigest(
  attemptId: string,
  request: ForgewingProviderRequest,
  call: Readonly<{ stage: 'A' | 'B'; batch: number; prompt: string; grammar: Record<string, unknown> }>,
): string {
  return sha256Hex(canonicalJson({
    workflow: 'workflow_assessment', attemptId, stage: call.stage, batch: call.batch,
    model: request.model, maxOutputTokens: request.maxOutputTokens, timeoutMs: request.timeoutMs,
    promptSha256: sha256Hex(call.prompt), grammarSha256: sha256Hex(JSON.stringify(call.grammar)),
    inputSha256: sha256Hex(request.inputJson),
  }));
}

const RESULT_RECORD_ATTEMPTS = 3;

/**
 * Runs one bounded, decomposed assessment for one persisted submission under
 * its claim. Every failure mode leaves the intake row untouched: this function
 * only ever reads the submission and writes through the claim-fenced RPCs.
 */
export async function runAndRecordWorkflowAssessment(
  submissionId: string,
  attempt: WorkflowAssessmentClaimContext,
): Promise<WorkflowAssessmentRunResult> {
  // Defense in depth: the claim path already refused, before claiming.
  if (!isWorkflowAssessmentGenerationQualified()) return { status: 'generation_mode_unsupported' };
  const admin = getSupabaseAdmin();
  if (!admin) return { status: 'not_configured' };
  if (attempt?.submissionId !== submissionId) return { status: 'claim_lost', reason: 'claim_submission_mismatch' };

  const submission = await loadWorkflowIntakeSubmission(submissionId, admin);
  if (!submission) return { status: 'submission_not_found' };

  let attachments;
  try {
    attachments = await loadAssessmentAttachmentContext(admin, submission.submissionId,
      submission.organizationId, submission.attachmentManifest);
  } catch {
    return { status: 'assessment_not_produced', reason: 'attachment_identity_closure_failed' };
  }

  const taskInput = {
    submissionId: submission.submissionId,
    submissionSchemaVersion: submission.submissionSchemaVersion,
    answers: submission.answers,
    ...(attachments.length ? { attachments } : {}),
  };

  const run = await runDecomposedUnderClaim(admin, attempt, taskInput);
  if (run.lifecycle) {
    return run.lifecycle.claimLost
      ? { status: 'claim_lost', reason: run.lifecycle.reason }
      : { status: 'accounting_failed', reason: run.lifecycle.reason };
  }
  const result = run.result;
  if (result.status !== 'requires_human_review') {
    // Reason codes only. The source answers describe a visitor's business process
    // and are never logged from here.
    return { status: 'assessment_not_produced', reason: result.status };
  }

  // One transaction: claim re-validated, every call accounted, the assessment
  // inserted once and linked, and the attempt marked succeeded.
  const persisted = await admin.rpc(WORKFLOW_ASSESSMENT_SUCCEED_FUNCTION, {
    p_attempt_id: attempt.attemptId,
    p_claim_token: attempt.claimToken,
    p_assessment: result.assessment,
    p_assessment_digest_sha256: hashCanonical(result.assessment),
    p_model: result.metadata.model,
    p_prompt_template_id: result.metadata.promptTemplateId,
    p_prompt_template_version: result.metadata.promptTemplateVersion,
  });
  if (persisted.error) {
    const failure = lifecycleReason(persisted.error);
    return failure.claimLost
      ? { status: 'claim_lost', reason: failure.reason }
      : { status: 'persist_failed', reason: failure.reason };
  }
  const row = Array.isArray(persisted.data) ? persisted.data[0] : persisted.data;
  const assessmentVersion = isRecord(row) && typeof row.assessment_version === 'number' ? row.assessment_version : 1;

  return {
    status: 'assessment_recorded',
    assessmentId: result.assessment.assessmentId,
    sourceSubmissionId: result.assessment.sourceSubmissionId,
    assessmentVersion,
    requiresHumanReview: true,
    authority: 'non_authoritative',
  };
}

type TaskInput = Parameters<typeof runDecomposedWorkflowAssessment>[0];
type TaskResult = Awaited<ReturnType<typeof runDecomposedWorkflowAssessment>>;

/**
 * Decomposed mode under the claim. For each stage call: the intent is made
 * durable first (begin), the request is dispatched with its timeout bounded by
 * the database deadline, and the result is recorded, exactly once, before any
 * later stage may begin. If a required accounting write fails, the run stops
 * spending and reports it; every call already in flight is awaited so its
 * outcome is recorded where the claim still allows it. The pure task runner
 * and its prompts, grammars, schemas, limits and composition are unchanged.
 */
async function runDecomposedUnderClaim(
  admin: AdminClient, attempt: WorkflowAssessmentClaimContext, input: TaskInput,
): Promise<Readonly<{ result: TaskResult; lifecycle: WorkflowAssessmentLifecycleError | null }>> {
  const observations = new Map<string, ForgewingProviderObservation>();
  const begun = new Map<string, { callId: string; startedAt: number }>();
  const pending = new Set<Promise<unknown>>();
  let lifecycle: WorkflowAssessmentLifecycleError | null = null;
  const track = <T>(promise: Promise<T>): Promise<T> => {
    pending.add(promise);
    void promise.finally(() => pending.delete(promise)).catch(() => undefined);
    return promise;
  };
  const stop = (error: WorkflowAssessmentLifecycleError) => {
    lifecycle ??= error;
    return error;
  };
  const observed = createObservedWorkflowAssessmentStageProvider((observation, call) => {
    observations.set(`${call.stage}:${call.batch}`, observation);
  });

  const recordSettled = async (entry: WorkflowAssessmentStageOutcome) => {
    const key = `${entry.stage}:${entry.batch}`;
    const call = begun.get(key);
    if (!call) return; // never begun, so never dispatched: nothing to account
    const observation = observations.get(key);
    let lastError: RpcError = null;
    for (let tryNumber = 0; tryNumber < RESULT_RECORD_ATTEMPTS; tryNumber += 1) {
      let recorded: { error: RpcError };
      try {
        recorded = await admin.rpc(WORKFLOW_ASSESSMENT_RECORD_CALL_FUNCTION, {
          p_attempt_id: attempt.attemptId,
          p_claim_token: attempt.claimToken,
          p_call_id: call.callId,
          p_outcome: entry.outcome,
          p_returned_model: observation?.returnedModel ?? null,
          p_provider_request_id: observation?.requestId ?? null,
          p_stop_reason: observation?.stopReason ?? null,
          p_input_tokens: observation?.inputTokens ?? null,
          p_output_tokens: observation?.outputTokens ?? null,
          p_latency_ms: Math.max(0, Math.round(observation?.latencyMs ?? performance.now() - call.startedAt)),
        });
      } catch {
        recorded = { error: { message: 'record_rpc_threw' } };
      }
      if (!recorded.error) return;
      lastError = recorded.error;
      // A fenced refusal is final; only a transport/database failure is retried
      // (idempotent: an identical repeat reports already_recorded).
      if (lifecycleReason(lastError).claimLost) break;
    }
    const failure = lifecycleReason(lastError);
    throw stop(new WorkflowAssessmentLifecycleError(failure.claimLost,
      failure.claimLost ? failure.reason : 'call_result_not_recorded'));
  };

  const stageProvider = async (
    request: ForgewingProviderRequest,
    call: Readonly<{ stage: 'A' | 'B'; batch: number; prompt: string; grammar: Record<string, unknown> }>,
  ): Promise<string> => {
    if (lifecycle) throw lifecycle; // accounting already failed: start nothing new
    const key = `${call.stage}:${call.batch}`;
    let begin: { data: unknown; error: RpcError };
    try {
      begin = await admin.rpc(WORKFLOW_ASSESSMENT_BEGIN_CALL_FUNCTION, {
        p_attempt_id: attempt.attemptId,
        p_claim_token: attempt.claimToken,
        p_stage: call.stage,
        p_stage_batch: call.batch,
        p_model: request.model,
        p_request_digest_sha256: workflowAssessmentStageRequestDigest(attempt.attemptId, request, call),
        p_timeout_ms: request.timeoutMs,
      });
    } catch {
      begin = { data: null, error: { message: 'begin_rpc_threw' } };
    }
    const row = Array.isArray(begin.data) ? begin.data[0] : begin.data;
    if (begin.error || !isRecord(row) || typeof row.call_id !== 'string'
        || typeof row.dispatch_deadline_at !== 'string') {
      const failure = lifecycleReason(begin.error);
      // No durable intent, so no dispatch: provably no spend for this call.
      throw stop(new WorkflowAssessmentLifecycleError(failure.claimLost,
        failure.claimLost ? failure.reason : 'call_intent_not_recorded'));
    }
    begun.set(key, { callId: row.call_id, startedAt: performance.now() });
    // The call must end by the database deadline, which always leaves the
    // recording margin inside the lease. Unchanged unless dispatch was delayed.
    const remaining = Date.parse(row.dispatch_deadline_at) - Date.now();
    if (!Number.isFinite(remaining) || remaining < 1_000) {
      throw stop(new WorkflowAssessmentLifecycleError(true, 'workflow_assessment_insufficient_lease'));
    }
    return track(observed({ ...request, timeoutMs: Math.min(request.timeoutMs, Math.floor(remaining)) }, call));
  };

  // Every call already dispatched, and every result being recorded, settles
  // before the run reports: a sibling stage-B batch keeps its accounting even
  // when another batch ended the run. A macrotask turn lets a just-settled
  // call's recording register before the set is re-checked.
  const drain = async () => {
    do {
      await Promise.allSettled([...pending]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    } while (pending.size > 0);
  };

  let result: TaskResult;
  try {
    result = await runDecomposedWorkflowAssessment(input, {
      stageProvider,
      onStageCallSettled: (entry) => track(recordSettled(entry)),
    });
  } catch (error) {
    await drain();
    if (!lifecycle && !(error instanceof WorkflowAssessmentLifecycleError)) throw error;
    const failure = lifecycle ?? (error as WorkflowAssessmentLifecycleError);
    return { result: { status: 'provider_failed', reason: failure.reason } as TaskResult, lifecycle: failure };
  }
  await drain();
  return { result, lifecycle };
}
