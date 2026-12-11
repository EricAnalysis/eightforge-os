// Recovery for post-commit Validator synchronization.
//
// A published validation run's execution items, validator decisions and
// suppressed contract decision closure are reconciled after the publication
// commits (runValidationDownstream). Their outcome is recorded on
// project_validation_publications. A publication whose synchronization failed,
// or stalled as 'pending' (the request ended before recording it, or found the
// project's claim busy), is re-synchronized here from what was published: the
// run's findings and evidence and the project's published validation state.
// Nothing is re-derived from inputs and nothing is republished.
//
// Exclusive and idempotent: every attempt runs under the project's downstream
// claim (claim_validation_downstream), so overlapping recovery sweeps, or a
// sweep and a publishing request, never synchronize one project at the same
// time; a candidate whose project is claimed is skipped as busy. Only the
// latest publication of a project can be unfinished (a newer publication marks
// older unfinished ones superseded, and the claim refuses them), and a run
// superseded while it is being recovered stops at its next step.
//
// Operation: POST /api/internal/validation-downstream-recovery (CRON_SECRET)
// with an optional JSON body { "runId": "<uuid>", "limit": 5, "dryRun": true }.
// It is not scheduled; activating a schedule is an operational decision.

import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import {
  runValidationDownstream,
  type PersistedValidationFinding,
  type ProjectValidationActivityContext,
  type ValidationDownstreamOutcome,
} from '@/lib/validator/persistValidationRun';
import type { ValidationEvidence, ValidatorResult } from '@/types/validator';

/** A 'pending' synchronization untouched for this long, with no live claim, is treated as abandoned. */
export const VALIDATION_DOWNSTREAM_STALE_AFTER_MS = 5 * 60 * 1000;
export const VALIDATION_DOWNSTREAM_RECOVERY_BATCH = 5;
export const VALIDATION_DOWNSTREAM_RECOVERY_MAX_BATCH = 50;
const PAGE_SIZE = 1000;
const EVIDENCE_BATCH = 200;

type AdminClient = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

export type ValidationDownstreamRecoveryEntry = {
  runId: string;
  projectId: string;
  status: ValidationDownstreamOutcome['status'] | 'skipped' | 'eligible';
  reason?: string;
  errors?: readonly string[];
};

type LedgerRow = {
  run_id: string;
  project_id: string;
  downstream_status: string;
  downstream_updated_at: string | null;
  downstream_claimed_until: string | null;
};

const LEDGER_COLUMNS = 'run_id, project_id, downstream_status, downstream_updated_at, downstream_claimed_until';

async function loadPublishedFindings(admin: AdminClient, runId: string): Promise<PersistedValidationFinding[]> {
  const findings: PersistedValidationFinding[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await admin
      .from('project_validation_findings')
      .select('*')
      .eq('run_id', runId)
      .order('id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(`Failed to load published findings for run ${runId}: ${error.message}`);
    const rows = (data ?? []) as PersistedValidationFinding[];
    findings.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }
  const evidenceByFinding = new Map<string, ValidationEvidence[]>();
  const ids = findings.map((finding) => finding.id);
  for (let index = 0; index < ids.length; index += EVIDENCE_BATCH) {
    const batch = ids.slice(index, index + EVIDENCE_BATCH);
    // A batch of findings can carry more evidence rows than one response holds.
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data, error } = await admin
        .from('project_validation_evidence')
        .select('*')
        .in('finding_id', batch)
        .order('id', { ascending: true })
        .range(offset, offset + PAGE_SIZE - 1);
      if (error) throw new Error(`Failed to load published evidence for run ${runId}: ${error.message}`);
      const rows = (data ?? []) as ValidationEvidence[];
      for (const row of rows) {
        const list = evidenceByFinding.get(row.finding_id) ?? [];
        list.push(row);
        evidenceByFinding.set(row.finding_id, list);
      }
      if (rows.length < PAGE_SIZE) break;
    }
  }
  return findings.map((finding) => ({ ...finding, evidence: evidenceByFinding.get(finding.id) ?? [] }));
}

async function recoverOne(admin: AdminClient, row: LedgerRow): Promise<ValidationDownstreamRecoveryEntry> {
  const base = { runId: row.run_id, projectId: row.project_id };
  const { data: run, error: runError } = await admin
    .from('project_validation_runs')
    .select('id, project_id, status, rules_applied, triggered_by_user_id')
    .eq('id', row.run_id)
    .maybeSingle();
  if (runError) throw new Error(`Failed to load run ${row.run_id}: ${runError.message}`);
  const runRow = run as { status?: string; rules_applied?: string[]; triggered_by_user_id?: string | null } | null;
  if (!runRow || runRow.status !== 'complete') {
    return { ...base, status: 'skipped', reason: 'run_not_complete' };
  }

  const { data: projectData, error: projectError } = await admin
    .from('projects')
    .select('id, organization_id, name, code, validation_status, validation_summary_json')
    .eq('id', row.project_id)
    .maybeSingle();
  if (projectError) throw new Error(`Failed to load project ${row.project_id}: ${projectError.message}`);
  const project = projectData as (ProjectValidationActivityContext & {
    validation_status: ValidatorResult['status'];
    validation_summary_json: ValidatorResult['summary'] | null;
  }) | null;
  if (!project || !project.validation_summary_json) {
    return { ...base, status: 'skipped', reason: 'published_state_missing' };
  }

  const findings = await loadPublishedFindings(admin, row.run_id);
  const summary = project.validation_summary_json;
  // The project's published state is this run's: only the latest publication
  // can be unfinished, and the claim refuses a superseded one.
  const effectiveResult = {
    status: project.validation_status,
    rulesApplied: runRow.rules_applied ?? [],
    blocked_reasons: (summary as { blocked_reasons?: unknown }).blocked_reasons ?? [],
    findings,
    summary,
  } as unknown as ValidatorResult;

  const outcome = await runValidationDownstream({
    projectId: row.project_id,
    project: { id: project.id, organization_id: project.organization_id, name: project.name, code: project.code },
    runId: row.run_id,
    actorId: runRow.triggered_by_user_id ?? undefined,
    effectiveResult,
    findings,
    claimant: 'recovery',
    claimWaitMs: 0,
  });
  if (outcome.status === 'pending') {
    return { ...base, status: 'skipped', reason: 'busy', errors: outcome.errors };
  }
  return { ...base, status: outcome.status, errors: outcome.errors };
}

function isEligible(row: LedgerRow, now: number, staleBefore: number): boolean {
  const claimLive = row.downstream_claimed_until != null && new Date(row.downstream_claimed_until).getTime() > now;
  if (claimLive) return false;
  if (row.downstream_status === 'failed') return true;
  return row.downstream_status === 'pending'
    && row.downstream_updated_at != null
    && new Date(row.downstream_updated_at).getTime() < staleBefore;
}

/**
 * Re-synchronizes up to `limit` publications whose downstream synchronization
 * failed or was abandoned (or exactly `runId`, if given). Each publication is
 * independent: one failure does not stop the batch, and is recorded on the
 * ledger for the next attempt. `dryRun` lists what would be attempted and
 * changes nothing.
 */
export async function recoverValidationDownstream(options: {
  limit?: number;
  now?: Date;
  staleAfterMs?: number;
  runId?: string;
  dryRun?: boolean;
} = {}): Promise<{ attempted: ValidationDownstreamRecoveryEntry[] }> {
  const admin = getSupabaseAdmin();
  if (!admin) throw new Error('Server validation client is not configured.');
  const limit = Math.max(1, Math.min(options.limit ?? VALIDATION_DOWNSTREAM_RECOVERY_BATCH, VALIDATION_DOWNSTREAM_RECOVERY_MAX_BATCH));
  const now = (options.now ?? new Date()).getTime();
  const staleBefore = now - (options.staleAfterMs ?? VALIDATION_DOWNSTREAM_STALE_AFTER_MS);

  let candidates: LedgerRow[];
  if (options.runId) {
    const { data, error } = await admin
      .from('project_validation_publications')
      .select(LEDGER_COLUMNS)
      .eq('run_id', options.runId)
      .eq('outcome', 'published')
      .maybeSingle();
    if (error) throw new Error(`Failed to load validation publication ${options.runId}: ${error.message}`);
    const row = data as LedgerRow | null;
    if (!row) return { attempted: [{ runId: options.runId, projectId: '', status: 'skipped', reason: 'not_published' }] };
    if (row.downstream_status !== 'pending' && row.downstream_status !== 'failed') {
      return { attempted: [{ runId: row.run_id, projectId: row.project_id, status: 'skipped', reason: row.downstream_status }] };
    }
    if (row.downstream_claimed_until != null && new Date(row.downstream_claimed_until).getTime() > now) {
      return { attempted: [{ runId: row.run_id, projectId: row.project_id, status: 'skipped', reason: 'busy' }] };
    }
    // An operator naming a run may retry a pending one before it is stale; a live claim still wins.
    candidates = [row];
  } else {
    const { data, error } = await admin
      .from('project_validation_publications')
      .select(LEDGER_COLUMNS)
      .eq('outcome', 'published')
      .in('downstream_status', ['pending', 'failed'])
      .order('downstream_updated_at', { ascending: true })
      .limit(limit * 4);
    if (error) throw new Error(`Failed to load unfinished validation synchronizations: ${error.message}`);
    candidates = ((data ?? []) as LedgerRow[]).filter((row) => isEligible(row, now, staleBefore)).slice(0, limit);
  }

  if (options.dryRun) {
    return {
      attempted: candidates.map((row) => ({
        runId: row.run_id,
        projectId: row.project_id,
        status: 'eligible',
        reason: row.downstream_status,
      })),
    };
  }

  const attempted: ValidationDownstreamRecoveryEntry[] = [];
  for (const row of candidates) {
    try {
      attempted.push(await recoverOne(admin, row));
    } catch (recoveryError) {
      console.error('[validationDownstreamRecovery] recovery attempt failed', {
        runId: row.run_id,
        projectId: row.project_id,
        error: recoveryError instanceof Error ? recoveryError.message : String(recoveryError),
      });
      attempted.push({
        runId: row.run_id,
        projectId: row.project_id,
        status: 'failed',
        errors: [recoveryError instanceof Error ? recoveryError.message : String(recoveryError)],
      });
    }
  }
  return { attempted };
}
