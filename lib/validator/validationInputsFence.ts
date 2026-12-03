/**
 * V1 R-3 (independent audit remediation): the validated-snapshot contract.
 *
 * `projects.authority_input_revision` is database-owned and only increases
 * (migrations 20261129010000 + 20261129020000). Every write to a table the
 * strict loader reads bumps it in the writer's own transaction. Therefore:
 *
 *  1. The loader reads the revision first (its project row), then every input.
 *  2. It reads the revision again after the last input read. Equal values mean
 *     no fenced input write committed between them, so every read observed
 *     the committed state at that revision. Unequal (or unreadable) values
 *     invalidate the candidate input set; the loader retries a bounded number
 *     of times, then refuses with this error.
 *  3. The run completes only through the database completion functions
 *     (public.complete_validation_run_bound /
 *     public.complete_precedence_validation_run). Under the project row lock,
 *     those refuse (55000) unless the revision is still current, and they bind
 *     the revision, publish project state and complete the run in one
 *     transaction.
 *  4. The approval task writer is fenced on the run's bound revision.
 *
 * The guarantee covers writers that run through the fenced tables' triggers.
 * Owner-level maintenance that disables triggers is outside it.
 */

export type ValidationInputsFenceReason =
  /** The revision moved while the inputs were being read. */
  | 'changed_during_load'
  /** The revision moved after the inputs were read, before completion. */
  | 'inputs_changed'
  /** No revision is known for the inputs (missing or unreadable). */
  | 'inputs_unfenced';

export class ValidationInputsChangedError extends Error {
  constructor(
    readonly reason: ValidationInputsFenceReason,
    readonly projectId: string,
    detail?: string,
  ) {
    super(`Validation inputs for project ${projectId} are not current (${reason})${detail ? `: ${detail}` : ''}`);
    this.name = 'ValidationInputsChangedError';
  }
}

/** Load attempts before a load that keeps racing input writes is refused. */
export const MAX_VALIDATION_LOAD_ATTEMPTS = 3;

type RevisionReadClient = {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        maybeSingle: () => PromiseLike<{ data: unknown; error: { message: string } | null }>;
      };
    };
  };
};

/** The project's current authority-input revision; null when it is not available. */
export async function readProjectAuthorityInputRevision(
  admin: RevisionReadClient,
  projectId: string,
): Promise<number | null> {
  const { data, error } = await admin
    .from('projects')
    .select('authority_input_revision')
    .eq('id', projectId)
    .maybeSingle();
  if (error) throw new Error(`Failed to read the authority input revision for project ${projectId}: ${error.message}`);
  const value = (data as { authority_input_revision?: unknown } | null)?.authority_input_revision;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const COMPLETION_REFUSALS: Readonly<Record<string, ValidationInputsFenceReason>> = {
  validation_inputs_changed: 'inputs_changed',
  validation_inputs_unfenced: 'inputs_unfenced',
};

/** A completion function's 55000 refusal of stale or unfenced inputs, if that is what `error` is. */
export function completionRefusal(
  error: { code?: unknown; message?: unknown; details?: unknown } | null | undefined,
  projectId: string,
): ValidationInputsChangedError | null {
  if (!error || error.code !== '55000' || typeof error.message !== 'string') return null;
  const reason = COMPLETION_REFUSALS[error.message];
  return reason
    ? new ValidationInputsChangedError(reason, projectId, typeof error.details === 'string' ? error.details : undefined)
    : null;
}
