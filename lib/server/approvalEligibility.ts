import { getLatestApprovalSnapshot, type ProjectApprovalSnapshot } from '@/lib/server/approvalSnapshots';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';

/**
 * V1 operator authority integrity (S4): whether the project's latest approval
 * snapshot is still a CURRENT approval.
 *
 * A snapshot is history: it records what a completed validation run concluded
 * and is never rewritten. It is current only while
 *   - its own run is complete, and
 *   - that run's inputs hash equals the hash of the project's inputs now.
 * A later run over different inputs therefore always makes it not current (the
 * current hash differs), while a later run over the same inputs that wrote no
 * new snapshot does not.
 * The current hash is computed exactly as a validation trigger computes it
 * (strict source snapshot → effective input → digest); when the inputs cannot be
 * loaded (the strict loader refuses an incomplete or stale source) nothing can
 * be current. This is the same completed-run + inputs-hash rule the Project
 * Truth shadow publication already applies (publishProjectTruthShadow).
 */
export type ApprovalNotCurrentReason =
  | 'snapshot_without_run'
  | 'snapshot_project_mismatch'
  | 'run_project_mismatch'
  | 'run_not_complete'
  | 'inputs_changed'
  | 'inputs_unavailable'
  | 'inputs_unfenced'
  | 'read_failed';

export type ApprovalEligibility =
  | Readonly<{ current: null; snapshot: null }>
  | Readonly<{ current: true; snapshot: ProjectApprovalSnapshot; /** V1 R-3: the fence revision of the snapshot's run. */ inputsAuthorityRevision: number }>
  | Readonly<{ current: false; snapshot: ProjectApprovalSnapshot; reason: ApprovalNotCurrentReason }>;

export type ApprovalEligibilityDependencies = Readonly<{
  readLatestSnapshot?: (projectId: string) => Promise<ProjectApprovalSnapshot | null>;
  readRun?: (runId: string) => Promise<Readonly<{ id: string; project_id?: string; status: string; inputs_snapshot_hash: string | null;
    inputs_authority_revision?: number | null }> | null>;
  /** Throws when the project's inputs cannot be loaded. */
  loadCurrentInputsHash?: (projectId: string) => Promise<string>;
}>;

async function readRun(runId: string) {
  const admin = getSupabaseAdmin();
  if (!admin) throw new Error('Server not configured');
  const { data, error } = await admin.from('project_validation_runs')
    .select('id, project_id, status, inputs_snapshot_hash, inputs_authority_revision')
    .eq('id', runId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as { id: string; project_id?: string; status: string; inputs_snapshot_hash: string | null;
    inputs_authority_revision?: number | null } | null) ?? null;
}

async function loadCurrentInputsHash(projectId: string): Promise<string> {
  // Loaded lazily: the validation trigger module persists runs, which execute
  // approval actions, which consult this module.
  const { loadCurrentValidationInputsSnapshotHash } = await import('@/lib/validator/triggerProjectValidation');
  return loadCurrentValidationInputsSnapshotHash(projectId);
}

export async function currentApprovalEligibility(
  projectId: string,
  deps: ApprovalEligibilityDependencies = {},
): Promise<ApprovalEligibility> {
  const snapshot = await (deps.readLatestSnapshot ?? getLatestApprovalSnapshot)(projectId);
  if (!snapshot) return { current: null, snapshot: null };
  const notCurrent = (reason: ApprovalNotCurrentReason): ApprovalEligibility => ({ current: false, snapshot, reason });
  if (snapshot.project_id !== projectId) return notCurrent('snapshot_project_mismatch');
  if (!snapshot.run_id) return notCurrent('snapshot_without_run');
  let run: Awaited<ReturnType<typeof readRun>>;
  try {
    run = await (deps.readRun ?? readRun)(snapshot.run_id);
  } catch {
    return notCurrent('read_failed');
  }
  if (run?.project_id && run.project_id !== projectId) return notCurrent('run_project_mismatch');
  if (!run || run.status !== 'complete' || !run.inputs_snapshot_hash) return notCurrent('run_not_complete');
  // V1 R-3: an approval can authorize a write only through the fence, which
  // needs the revision the run's inputs were read at.
  const revision = run.inputs_authority_revision;
  if (typeof revision !== 'number') return notCurrent('inputs_unfenced');
  let currentHash: string;
  try {
    currentHash = await (deps.loadCurrentInputsHash ?? loadCurrentInputsHash)(projectId);
  } catch {
    return notCurrent('inputs_unavailable');
  }
  return currentHash === run.inputs_snapshot_hash
    ? { current: true, snapshot, inputsAuthorityRevision: revision }
    : notCurrent('inputs_changed');
}

/** Approval statuses that grant something an action may rely on. */
export function isApprovalGrantingStatus(status: string | null | undefined): boolean {
  return status === 'approved' || status === 'approved_with_exceptions';
}
