import type { SupabaseClient } from '@supabase/supabase-js';
import { logActivityEvent } from '@/lib/server/activity/logActivityEvent';

/**
 * What deterministic processing may do to a decision it no longer raises.
 *
 * Only a person resolves or dismisses a decision (`finalizeDecision`). The
 * system's own outcome is `suppressed`: out of the active queue, still on
 * record, reactivated if the issue is raised again. A decision a person has
 * engaged with, or that still has an open finding, keeps its status and is
 * only annotated: it is awaiting a human decision.
 *
 * No linked finding, task or execution item is changed here, and no person is
 * recorded as the actor. The user who started the run is kept separately.
 */
export type SystemDispositionKind =
  /** Validation analysed the issue and deterministically does not raise it. */
  | 'issue_suppressed'
  /** A later generation of system decisions replaced this one. */
  | 'superseded';

export type SystemDisposition = {
  kind: SystemDispositionKind;
  reason: string;
  applied_at: string;
  run_id: string | null;
  previous_status: string;
  outcome: 'suppressed' | 'awaiting_human_decision';
};

export type SystemDispositionDecision = {
  id: string;
  organization_id: string;
  project_id: string | null;
  status: string;
  details: Record<string, unknown> | null;
};

export function systemDispositionOf(
  details: Record<string, unknown> | null | undefined,
): SystemDisposition | null {
  const value = details?.system_disposition;
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? value as SystemDisposition
    : null;
}

async function logSystemDisposition(params: {
  decision: SystemDispositionDecision;
  status: string;
  newValue: Record<string, unknown>;
  runId: string | null;
  initiatedByUserId?: string | null;
}) {
  const result = await logActivityEvent({
    organization_id: params.decision.organization_id,
    project_id: params.decision.project_id,
    entity_type: 'decision',
    entity_id: params.decision.id,
    event_type: params.status === params.decision.status ? 'updated' : 'status_changed',
    changed_by: null,
    old_value: { status: params.decision.status },
    new_value: {
      status: params.status,
      actor_kind: 'system',
      ...(params.runId ? { run_id: params.runId } : {}),
      ...(params.initiatedByUserId ? { initiated_by_user_id: params.initiatedByUserId } : {}),
      ...params.newValue,
    },
  });
  if (!result.ok) {
    console.error('[decisionSystemDisposition] failed to log system disposition', {
      decisionId: params.decision.id,
      error: result.error,
    });
  }
}

/** Writes only if the status is still the one read, so a concurrent human action wins. */
async function writeDecision(
  admin: SupabaseClient,
  decision: SystemDispositionDecision,
  patch: Record<string, unknown>,
) {
  const { error } = await admin
    .from('decisions')
    .update(patch)
    .eq('id', decision.id)
    .eq('status', decision.status);
  if (error) {
    throw new Error(`Failed to record system disposition for decision ${decision.id}: ${error.message}`);
  }
}

/** Returns false when this disposition is already recorded. */
export async function applySystemDisposition(params: {
  admin: SupabaseClient;
  decision: SystemDispositionDecision;
  kind: SystemDispositionKind;
  reason: string;
  /** True keeps the status: the decision is a person's to close. */
  awaitingHuman: boolean;
  extraDetails?: Record<string, unknown>;
  runId?: string | null;
  initiatedByUserId?: string | null;
  now?: string;
}): Promise<boolean> {
  const { decision, awaitingHuman } = params;
  const current = systemDispositionOf(decision.details);
  if (awaitingHuman && current?.kind === params.kind && current.reason === params.reason) return false;

  const now = params.now ?? new Date().toISOString();
  const status = awaitingHuman ? decision.status : 'suppressed';
  const disposition: SystemDisposition = {
    kind: params.kind,
    reason: params.reason,
    applied_at: now,
    run_id: params.runId ?? null,
    previous_status: decision.status,
    outcome: awaitingHuman ? 'awaiting_human_decision' : 'suppressed',
  };

  await writeDecision(params.admin, decision, {
    status,
    details: { ...(decision.details ?? {}), ...params.extraDetails, system_disposition: disposition },
    updated_at: now,
  });
  await logSystemDisposition({
    decision,
    status,
    newValue: { system_disposition: disposition },
    runId: params.runId ?? null,
    initiatedByUserId: params.initiatedByUserId,
  });
  return true;
}

/** The issue is raised again: restore the status and remove the system disposition. */
export async function clearSystemDisposition(params: {
  admin: SupabaseClient;
  decision: SystemDispositionDecision;
  runId?: string | null;
  initiatedByUserId?: string | null;
}): Promise<boolean> {
  const current = systemDispositionOf(params.decision.details);
  if (!current) return false;

  const status = params.decision.status === 'suppressed' ? current.previous_status : params.decision.status;
  const details = { ...(params.decision.details ?? {}) };
  delete details.system_disposition;

  await writeDecision(params.admin, params.decision, {
    status,
    details,
    updated_at: new Date().toISOString(),
  });
  await logSystemDisposition({
    decision: params.decision,
    status,
    newValue: { system_disposition_cleared: current.kind },
    runId: params.runId ?? null,
    initiatedByUserId: params.initiatedByUserId,
  });
  return true;
}
