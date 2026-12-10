// Recovery for post-commit Validator synchronization.
//
// A published validation run's execution items, validator decisions and
// suppressed contract decision closure are reconciled after the publication
// commits (runValidationDownstream). Their outcome is recorded on
// project_validation_publications. A publication whose synchronization failed,
// or stalled as 'pending' (the request ended before recording it), is
// re-synchronized here from what was published: the run's findings and
// evidence and the project's published validation state. Nothing is re-derived
// from inputs and nothing is republished.
//
// Idempotent: every step is an existing reconciliation against the published
// findings. Only the latest publication of a project can be unfinished (a newer
// publication marks older unfinished ones superseded), and a run superseded
// while it is being recovered stops at its next step.

import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import {
  runValidationDownstream,
  type PersistedValidationFinding,
  type ProjectValidationActivityContext,
  type ValidationDownstreamOutcome,
} from '@/lib/validator/persistValidationRun';
import type { ValidationEvidence, ValidatorResult } from '@/types/validator';

/** A 'pending' synchronization older than this is treated as abandoned. */
export const VALIDATION_DOWNSTREAM_STALE_AFTER_MS = 15 * 60 * 1000;
export const VALIDATION_DOWNSTREAM_RECOVERY_BATCH = 5;
const PAGE_SIZE = 1000;
const EVIDENCE_BATCH = 200;

type AdminClient = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

export type ValidationDownstreamRecoveryEntry = {
  runId: string;
  projectId: string;
  status: ValidationDownstreamOutcome['status'] | 'skipped';
  reason?: string;
  errors?: readonly string[];
};

type LedgerRow = {
  run_id: string;
  project_id: string;
  downstream_status: string;
  downstream_updated_at: string | null;
};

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
    const { data, error } = await admin
      .from('project_validation_evidence')
      .select('*')
      .in('finding_id', batch);
    if (error) throw new Error(`Failed to load published evidence for run ${runId}: ${error.message}`);
    for (const row of (data ?? []) as ValidationEvidence[]) {
      const list = evidenceByFinding.get(row.finding_id) ?? [];
      list.push(row);
      evidenceByFinding.set(row.finding_id, list);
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
  // The project's published state is this run's: it is the latest publication.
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
  });
  return { ...base, status: outcome.status, errors: outcome.errors };
}

/**
 * Re-synchronizes up to `limit` publications whose downstream synchronization
 * failed or was abandoned. Each publication is independent: one failure does
 * not stop the batch, and is recorded on the ledger for the next attempt.
 */
export async function recoverValidationDownstream(options: {
  limit?: number;
  now?: Date;
  staleAfterMs?: number;
} = {}): Promise<{ attempted: ValidationDownstreamRecoveryEntry[] }> {
  const admin = getSupabaseAdmin();
  if (!admin) throw new Error('Server validation client is not configured.');
  const limit = options.limit ?? VALIDATION_DOWNSTREAM_RECOVERY_BATCH;
  const staleBefore = (options.now ?? new Date()).getTime() - (options.staleAfterMs ?? VALIDATION_DOWNSTREAM_STALE_AFTER_MS);

  const { data, error } = await admin
    .from('project_validation_publications')
    .select('run_id, project_id, downstream_status, downstream_updated_at')
    .eq('outcome', 'published')
    .in('downstream_status', ['pending', 'failed'])
    .order('downstream_updated_at', { ascending: true })
    .limit(limit * 4);
  if (error) throw new Error(`Failed to load unfinished validation synchronizations: ${error.message}`);

  const candidates = ((data ?? []) as LedgerRow[]).filter((row) =>
    row.downstream_status === 'failed'
    || (row.downstream_updated_at != null && new Date(row.downstream_updated_at).getTime() < staleBefore),
  ).slice(0, limit);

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
