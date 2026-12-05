import type { SupabaseClient } from '@supabase/supabase-js';
import { terminalStatusOfFeedbackRecord, type DecisionFeedbackRecord } from '@/lib/decisions/feedbackTerminalStatus';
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

const HUMAN_RECORD_BATCH_SIZE = 100;

/**
 * The status a person last set on each decision, read from the records only
 * human paths write: attributed status events and decision feedback. Closures a
 * validation run once logged under its initiator ("Suppressed ...") are not a
 * person's. Throws when the records cannot be read, so nothing is overwritten
 * on a guess.
 */
export async function loadHumanStatuses(
  admin: SupabaseClient,
  decisionIds: readonly string[],
): Promise<Map<string, string>> {
  const latest = new Map<string, { status: string; at: string }>();
  const record = (id: string, status: string, at: string | null | undefined) => {
    const current = latest.get(id);
    if (!current || (at ?? '') >= current.at) latest.set(id, { status, at: at ?? '' });
  };

  for (let index = 0; index < decisionIds.length; index += HUMAN_RECORD_BATCH_SIZE) {
    const batch = decisionIds.slice(index, index + HUMAN_RECORD_BATCH_SIZE);
    const events = await admin
      .from('activity_events')
      .select('entity_id, changed_by, new_value, created_at')
      .eq('entity_type', 'decision')
      .eq('event_type', 'status_changed')
      .in('entity_id', batch);
    if (events.error) throw new Error(`Failed to read decision status history: ${events.error.message}`);
    for (const event of (events.data ?? []) as Array<{
      entity_id: string;
      changed_by: string | null;
      new_value: Record<string, unknown> | null;
      created_at: string | null;
    }>) {
      const status = event.new_value?.status;
      const action = event.new_value?.operator_action;
      if (!event.changed_by || typeof status !== 'string') continue;
      if (typeof action === 'string' && action.startsWith('Suppressed')) continue;
      record(event.entity_id, status, event.created_at);
    }

    const feedback = await admin
      .from('decision_feedback')
      .select('decision_id, created_by, created_at, decision_status_at_feedback, disposition, is_correct, feedback_type')
      .in('decision_id', batch);
    if (feedback.error) throw new Error(`Failed to read decision feedback: ${feedback.error.message}`);
    for (const row of (feedback.data ?? []) as Array<DecisionFeedbackRecord & { created_at: string | null }>) {
      if (!row.created_by) continue;
      const status = terminalStatusOfFeedbackRecord(row);
      if (status) record(row.decision_id, status, row.created_at);
    }
  }

  return new Map([...latest].map(([id, value]) => [id, value.status]));
}

/** A person closed it and that is still its status. `resolved_at` is set only by human closure. */
export function isHumanClosed(
  decision: { id: string; status: string; resolved_at?: string | null },
  humanStatuses: ReadonlyMap<string, string>,
): boolean {
  if (decision.status !== 'resolved' && decision.status !== 'dismissed') return false;
  if (decision.status === 'resolved' && decision.resolved_at) return true;
  return humanStatuses.get(decision.id) === decision.status;
}

/** A document's human-closed decisions for one generator key, newest first. */
export async function loadHumanClosedDecisions(
  admin: SupabaseClient,
  params: { documentId: string; column: 'decision_type' | 'decision_rule_id'; value: string },
): Promise<Array<{ id: string; status: string; details: Record<string, unknown> | null }>> {
  const { data, error } = await admin
    .from('decisions')
    .select('id, status, details, resolved_at')
    .eq('document_id', params.documentId)
    .eq(params.column, params.value)
    .in('status', ['resolved', 'dismissed'])
    .order('created_at', { ascending: false });
  if (error) throw new Error(`Failed to read closed decisions: ${error.message}`);

  const rows = (data ?? []) as Array<{
    id: string;
    status: string;
    details: Record<string, unknown> | null;
    resolved_at: string | null;
  }>;
  const humanStatuses = await loadHumanStatuses(admin, rows.map((row) => row.id));
  return rows.filter((row) => isHumanClosed(row, humanStatuses));
}

export async function hasOpenLinkedFindings(admin: SupabaseClient, decisionId: string): Promise<boolean> {
  const { data, error } = await admin
    .from('project_validation_findings')
    .select('id')
    .eq('linked_decision_id', decisionId)
    .eq('status', 'open');
  if (error) throw new Error(`Failed to read findings linked to decision ${decisionId}: ${error.message}`);
  return (data ?? []).length > 0;
}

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
