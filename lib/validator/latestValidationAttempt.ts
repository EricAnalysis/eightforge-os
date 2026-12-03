/**
 * Latest validation attempt, for the operator-facing Validator.
 *
 * Founder product decision (2026-12-01): the latest validation attempt drives
 * the primary Validator view, whether it completed, failed or was refused.
 * The latest attempt and the latest published (completed) validation are
 * distinct: only a completed validation on current inputs can make anything
 * eligible for approval (R-3), and nothing here changes that. This module only
 * classifies the newest run row and turns its recorded reason into
 * deterministic operator text. It reads no canonical facts and decides no
 * eligibility.
 */

/** The newest run row, as the Validator reads it. */
export type LatestValidationAttemptRun = {
  id: string;
  status: string | null;
  run_at: string | null;
  completed_at: string | null;
  /** Set by the admitted (leased) run lifecycle (20261117320500). */
  terminal_reason?: string | null;
};

/**
 * The reason recorded for a failed run: the `new_value` of its
 * `status_changed` activity event (see `validationAttemptFailureRecord`).
 */
export type LatestValidationAttemptFailure = {
  reason_code: string | null;
  reason: string | null;
};

export type LatestValidationAttemptState =
  | { kind: 'none' }
  | { kind: 'complete'; runId: string }
  | { kind: 'in_progress'; runId: string; startedAt: string | null }
  | { kind: 'stalled'; runId: string; startedAt: string | null; headline: string; reason: string; guidance: string }
  | {
      kind: 'failed' | 'refused';
      runId: string;
      endedAt: string | null;
      headline: string;
      reason: string;
      guidance: string;
    };

/**
 * A pending or running attempt older than this has not finished within any
 * function duration the platform allows; its worker is gone. Only the admitted
 * (leased) lifecycle retires such rows in the database, and only on the next
 * admission, so the Validator must not wait on them forever.
 */
export const STALLED_VALIDATION_ATTEMPT_MS = 15 * 60_000;

/** Reason codes the server records when a run it owned stops without completing. */
export type ValidationAttemptFailureCode =
  | 'inputs_changed'
  | 'changed_during_load'
  | 'inputs_unfenced'
  | 'processing_error';

const REVALIDATE = 'Revalidate the project to get a current result.';

const REFUSED_CODES = new Set(['inputs_changed', 'changed_during_load', 'inputs_unfenced']);

function reasonText(code: string | null | undefined, message: string | null | undefined): { reason: string; guidance: string } {
  switch (code) {
    case 'inputs_changed':
    case 'changed_during_load':
      return {
        reason: 'Project inputs (documents, facts or corrections) changed while this validation was running, so its result was refused and nothing was published.',
        guidance: 'An ordinary validation reruns automatically on the new inputs, up to 3 times. If inputs were still changing, finish the edits, then revalidate.',
      };
    case 'inputs_unfenced':
      return {
        reason: 'The validation could not confirm which version of the project inputs it read, so its result was refused and nothing was published.',
        guidance: REVALIDATE,
      };
    case 'processing_error':
      return {
        reason: message ? `Validation stopped with an error: ${message}` : 'Validation stopped with an error.',
        guidance: `${REVALIDATE} If the same error repeats, it needs engineering attention; the error is also recorded in Audit.`,
      };
    case 'lease_expired':
      return {
        reason: 'The validation worker stopped responding before it finished, and its lease expired.',
        guidance: REVALIDATE,
      };
    case 'reservation_expired':
      return {
        reason: 'The validation was queued but never started before its reservation expired.',
        guidance: REVALIDATE,
      };
    case 'worker_failed':
      return {
        reason: 'The validation worker reported a failure before it finished. No more specific reason was recorded.',
        guidance: REVALIDATE,
      };
    default:
      return { reason: 'No reason was recorded for this attempt.', guidance: REVALIDATE };
  }
}

export function resolveLatestValidationAttempt(
  run: LatestValidationAttemptRun | null,
  failure: LatestValidationAttemptFailure | null,
  nowMs: number,
): LatestValidationAttemptState {
  if (!run) return { kind: 'none' };
  if (run.status === 'complete') return { kind: 'complete', runId: run.id };
  if (run.status === 'pending' || run.status === 'running') {
    const startedMs = run.run_at ? Date.parse(run.run_at) : Number.NaN;
    if (Number.isFinite(startedMs) && nowMs - startedMs > STALLED_VALIDATION_ATTEMPT_MS) {
      return {
        kind: 'stalled',
        runId: run.id,
        startedAt: run.run_at,
        headline: 'Latest validation attempt did not finish',
        reason: 'It started but recorded no result, and it has been running far longer than any validation can. Its worker has stopped.',
        guidance: REVALIDATE,
      };
    }
    return { kind: 'in_progress', runId: run.id, startedAt: run.run_at };
  }
  // A failed run: the server's recorded reason first, then the leased lifecycle's.
  const code = failure?.reason_code ?? run.terminal_reason ?? null;
  const text = reasonText(code, failure?.reason ?? null);
  const refused = code != null && REFUSED_CODES.has(code);
  return {
    kind: refused ? 'refused' : 'failed',
    runId: run.id,
    endedAt: run.completed_at,
    headline: refused ? 'Latest validation attempt was refused' : 'Latest validation attempt failed',
    ...text,
  };
}

/** The manual Revalidate action stays available unless an attempt is genuinely in flight. */
export function latestValidationAttemptBlocksRevalidate(state: LatestValidationAttemptState): boolean {
  return state.kind === 'in_progress';
}

/** True when the latest attempt did not produce a validated result the operator should know about. */
export function latestValidationAttemptNeedsAttention(
  state: LatestValidationAttemptState,
): state is Extract<LatestValidationAttemptState, { kind: 'failed' | 'refused' | 'stalled' }> {
  return state.kind === 'failed' || state.kind === 'refused' || state.kind === 'stalled';
}

/**
 * The activity record for a run the server failed: a `status_changed` event on
 * the run, carrying a deterministic reason code. It reuses the existing audit
 * event type, so no schema change is needed.
 */
export function validationAttemptFailureRecord(error: unknown): {
  reason_code: ValidationAttemptFailureCode;
  reason: string | null;
} {
  const fenceReason = (error as { name?: unknown; reason?: unknown } | null)?.name === 'ValidationInputsChangedError'
    ? (error as { reason?: unknown }).reason
    : null;
  if (fenceReason === 'inputs_changed' || fenceReason === 'changed_during_load' || fenceReason === 'inputs_unfenced') {
    return { reason_code: fenceReason, reason: null };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { reason_code: 'processing_error', reason: message.length > 300 ? `${message.slice(0, 297)}...` : message };
}

/**
 * C-3 (2026-12-01): is the last completed validation built on the project's
 * current inputs? Every input write (a correction, a reviewed value, a
 * precedence change) moves `projects.authority_input_revision` in the
 * writer's own transaction (R-3), and every completed run records the
 * revision it read. When they differ, the shown result predates an input
 * change, whatever happened to the revalidation request (ran, skipped,
 * failed or dropped). Presentation only: approval eligibility makes the same
 * comparison independently (`currentApprovalEligibility`).
 */
export type ValidationCurrency =
  | { kind: 'current' }
  | { kind: 'no_completed_run' }
  | { kind: 'inputs_changed'; headline: string; detail: string }
  | { kind: 'unbound'; headline: string; detail: string }
  | { kind: 'unknown' };

export function resolveValidationCurrency(
  projectRevision: number | null | undefined,
  lastCompletedRun: { inputs_authority_revision?: number | null } | null | undefined,
): ValidationCurrency {
  if (typeof projectRevision !== 'number') return { kind: 'unknown' };
  if (!lastCompletedRun) return { kind: 'no_completed_run' };
  const runRevision = lastCompletedRun.inputs_authority_revision;
  if (typeof runRevision !== 'number') {
    return {
      kind: 'unbound',
      headline: 'Revalidation needed',
      detail: 'The last completed validation predates input tracking, so it cannot be shown to include the current documents, corrections and precedence. Revalidate the project.',
    };
  }
  if (runRevision === projectRevision) return { kind: 'current' };
  return {
    kind: 'inputs_changed',
    headline: 'Revalidation needed: project inputs changed',
    detail: 'A correction, reviewed value, document or precedence change was recorded after the last completed validation, so the result shown does not include it yet. A rerun starts automatically after most changes; if none is in progress, use Revalidate Project. Approval waits for a current validation.',
  };
}
