// Main-adapted atomic Validator publication: the server side of
// supabase/migrations/20261210010000_validation_run_atomic_publication.sql,
// extended by 20261211120000_validation_authority_input_fence.sql (S1).
//
// persistValidationRun is the only caller of publish_validation_run. It
// prepares the whole projection (finding ids included, because the published
// project summary names them), then commits findings, evidence, resolutions,
// the project's validation state and the run completion in one call.
//
// Protection boundaries are stated in the migration headers: atomic and
// concurrent publication, superseded-run refusal, exact replay, complete prior
// reads, durable activity and exclusive downstream synchronization
// (20261210010000); run ownership with a bounded lease, and input freshness
// against the project's authority-input revision and its latest publication
// (20261211120000). The run binds its inputs (markValidationInputsRead) before
// any input is read; publication is refused if an input changed since.

import type { ActivityInput } from '@/lib/server/activity/logActivityEvent';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';

type AdminClient = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

export const VALIDATION_PUBLICATION_STALE_READ = 'validation_publication_read_stale';
/**
 * Executions per request when publication is refused because an input changed
 * during execution: the first, then bounded re-executions from a fresh binding.
 */
export const VALIDATION_INPUT_FENCE_MAX_EXECUTIONS = 3;
/**
 * Wall-clock budget for one validation request, first execution included. A
 * re-execution starts only if the time already spent plus the previous
 * execution's duration still fits: no execution starts that the request
 * cannot be expected to finish. It sits inside the 300 s duration the
 * Validator's longest server route declares (validation-downstream-recovery)
 * and far inside the 15-minute run lease.
 */
export const VALIDATION_REQUEST_EXECUTION_BUDGET_MS = 240_000;
/** Bounded optimistic retries when another publication commits between read and publish. */
export const VALIDATION_PUBLICATION_MAX_ATTEMPTS = 3;

export type ValidationPublicationEvidence = {
  evidence_type: string;
  source_document_id: string | null;
  source_page: number | null;
  fact_id: string | null;
  record_id: string | null;
  field_name: string | null;
  field_value: string | null;
  note: string | null;
};

export type ValidationPublicationItem = {
  ordinal: number;
  id: string;
  /** The open finding this attempt read for the check key, when it carries one. */
  existing_finding_id: string | null;
  rule_id: string;
  check_key: string;
  category: string;
  severity: string;
  status: string;
  subject_type: string;
  subject_id: string;
  field: string | null;
  expected: string | null;
  actual: string | null;
  variance: number | null;
  variance_unit: string | null;
  blocked_reason: string | null;
  decision_eligible: boolean;
  action_eligible: boolean;
  linked_decision_id: string | null;
  linked_action_id: string | null;
  resolved_by_user_id: string | null;
  resolved_at: string | null;
  evidence: ValidationPublicationEvidence[];
};

/**
 * An activity event the publication writes in its own transaction. The
 * database supplies organization, project, actor (the run's triggering user)
 * and run id, and refuses an event that does not name what the publication did.
 */
export type ValidationPublicationActivity = Pick<ActivityInput, 'entity_type' | 'entity_id' | 'event_type'> & {
  old_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
};

export function publicationActivity(event: ActivityInput): ValidationPublicationActivity {
  return {
    entity_type: event.entity_type,
    entity_id: event.entity_id,
    event_type: event.event_type,
    old_value: event.old_value ?? null,
    new_value: event.new_value ?? null,
  };
}

/**
 * A run's input binding (mark_validation_inputs_read): database clock, the
 * project's authority-input revision and latest publication when the run began
 * reading, and the lease that makes this worker the run's only publisher.
 */
export type ValidationInputsBinding = {
  inputsReadAt: string;
  inputsAuthorityRevision: number;
  inputsPublicationRunId: string | null;
  leaseToken: string;
  leaseExpiresAt: string;
};

export type ValidationPublicationRequest = {
  organizationId: string;
  projectId: string;
  runId: string;
  /** The lease token the run's binding returned. */
  leaseToken: string;
  readPublicationRunId: string | null;
  rulesApplied: readonly string[];
  validationStatus: string;
  validationSummary: unknown;
  counts: { findings_count: number; critical_count: number; warning_count: number; info_count: number };
  items: readonly ValidationPublicationItem[];
  resolveFindingIds: readonly string[];
  /**
   * Every other open finding the attempt read and leaves open. With the
   * carried and resolved ids it must account for every open finding of the
   * project, or the database refuses the read as stale.
   */
  heldFindingIds: readonly string[];
  activity: readonly ValidationPublicationActivity[];
};

export type ValidationPublicationOutcome =
  | {
      status: 'published';
      findings: Array<{ ordinal: number; check_key: string; id: string; carried: boolean }>;
      resolved: string[];
      /** Activity events committed with the publication. */
      activityEventCount: number;
      decidedAt: string;
    }
  | {
      status: 'already_published';
      findings: Array<{ check_key: string; id: string }>;
      decidedAt: string;
    }
  | { status: 'refused_superseded'; supersededByRunId: string | null; decidedAt: string }
  | {
      /**
       * An input changed after the run bound its inputs (the revision moved),
       * or another publication committed since (supersededByRunId names it).
       */
      status: 'refused_inputs_changed';
      supersededByRunId: string | null;
      inputsAuthorityRevision: number | null;
      currentAuthorityRevision: number | null;
      decidedAt: string;
    }
  | { status: 'refused_lease_expired'; decidedAt: string };

export type ValidationPublicationRefusal =
  | 'refused_superseded'
  | 'refused_inputs_changed'
  | 'refused_lease_expired'
  | 'stale_read_exhausted';

/** A publication the database refused: nothing it carried was applied. */
export class ValidationPublicationRefusedError extends Error {
  constructor(
    readonly reason: ValidationPublicationRefusal,
    readonly runId: string,
    readonly supersededByRunId: string | null = null,
    /** refused_inputs_changed only: an input changed (not only a publication intervened). */
    readonly inputsChanged = false,
  ) {
    super(`Validation publication refused (${reason}) for run ${runId}`);
    this.name = 'ValidationPublicationRefusedError';
  }
}

/**
 * Re-execution stopped while the project's inputs kept changing. Every
 * execution was refused with nothing applied, so the previously published
 * validation result, its findings and its status stand. The message reaches
 * the operator as is (revalidate route, Validator tab).
 */
export class ValidationInputsUnsettledError extends Error {
  readonly code = 'VALIDATION_INPUTS_CHANGING';
  constructor(
    /** executions_exhausted: the bounded count was reached; deadline_reached: another execution would not fit the request budget. */
    readonly stoppedBy: 'executions_exhausted' | 'deadline_reached',
    /** The refused runs, oldest first; each has its refused_inputs_changed ledger row. */
    readonly refusedRunIds: readonly string[],
    readonly lastRefusal: ValidationPublicationRefusedError,
  ) {
    const executions = refusedRunIds.length;
    super(
      `Validation did not publish: project inputs changed while it ran (${executions} `
      + `${executions === 1 ? 'execution' : 'executions'}; ${stoppedBy === 'deadline_reached'
        ? 'request time limit reached' : 'retry limit reached'}). The previously published validation results, `
      + 'findings and status are unchanged. Run validation again once document, fact or relationship edits on '
      + 'this project have finished.',
    );
    this.name = 'ValidationInputsUnsettledError';
  }
}

/** Whether a refusal is cured by executing again from a fresh binding. */
export function shouldReexecuteAfterRefusal(error: unknown): boolean {
  return error instanceof ValidationPublicationRefusedError
    && error.reason === 'refused_inputs_changed'
    && error.inputsChanged;
}

type RpcError = { code?: string; message?: string } | null;

export function isStaleReadError(error: unknown): boolean {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message.includes(VALIDATION_PUBLICATION_STALE_READ);
}

/** A PostgreSQL error carries a SQLSTATE; a lost response (network, timeout) does not. */
function isTransportError(error: RpcError): boolean {
  return Boolean(error) && !(typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code));
}

/**
 * Binds a created, running run's inputs, before any input is read. The
 * database retires the project's runs whose lease expired, then records the
 * binding once and returns it.
 */
export async function markValidationInputsRead(
  admin: AdminClient,
  params: { organizationId: string; projectId: string; runId: string },
): Promise<ValidationInputsBinding> {
  const { data, error } = await admin.rpc('mark_validation_inputs_read', {
    p_organization_id: params.organizationId,
    p_project_id: params.projectId,
    p_run_id: params.runId,
  });
  const value = (data ?? null) as Record<string, unknown> | null;
  const revision = Number(value?.inputs_authority_revision);
  if (error || !value || typeof value.lease_token !== 'string' || typeof value.inputs_read_at !== 'string'
      || !Number.isSafeInteger(revision)) {
    throw new Error(`Failed to bind validation inputs for run ${params.runId}: ${error?.message ?? 'no binding'}`);
  }
  return {
    inputsReadAt: value.inputs_read_at,
    inputsAuthorityRevision: revision,
    inputsPublicationRunId: typeof value.inputs_publication_run_id === 'string' ? value.inputs_publication_run_id : null,
    leaseToken: value.lease_token,
    leaseExpiresAt: String(value.lease_expires_at ?? ''),
  };
}

/** The project's most recent publication, read before the findings it is compared with. */
export async function loadLatestPublishedRunId(admin: AdminClient, projectId: string): Promise<string | null> {
  const { data, error } = await admin
    .from('project_validation_publications')
    .select('run_id')
    .eq('project_id', projectId)
    .eq('outcome', 'published')
    .order('decided_at', { ascending: false })
    .order('run_id', { ascending: false })
    .limit(1);
  if (error) {
    throw new Error(`Failed to load the latest validation publication for ${projectId}: ${error.message}`);
  }
  const row = (data ?? [])[0] as { run_id?: string } | undefined;
  return row?.run_id ?? null;
}

function parseOutcome(raw: unknown): ValidationPublicationOutcome {
  const value = (raw ?? {}) as Record<string, unknown>;
  const decidedAt = String(value.decided_at ?? '');
  if (value.status === 'published') {
    return {
      status: 'published',
      findings: (value.findings as Array<{ ordinal: number; check_key: string; id: string; carried: boolean }>) ?? [],
      resolved: (value.resolved as string[]) ?? [],
      activityEventCount: Number(value.activity_event_count ?? 0),
      decidedAt,
    };
  }
  if (value.status === 'already_published') {
    return { status: 'already_published', findings: (value.findings as Array<{ check_key: string; id: string }>) ?? [], decidedAt };
  }
  if (value.status === 'refused_superseded') {
    return { status: 'refused_superseded', supersededByRunId: (value.superseded_by_run_id as string | null) ?? null, decidedAt };
  }
  if (value.status === 'refused_inputs_changed') {
    const revision = (key: string) => (value[key] == null ? null : Number(value[key]));
    return {
      status: 'refused_inputs_changed',
      supersededByRunId: (value.superseded_by_run_id as string | null) ?? null,
      inputsAuthorityRevision: revision('inputs_authority_revision'),
      currentAuthorityRevision: revision('current_authority_revision'),
      decidedAt,
    };
  }
  if (value.status === 'refused_lease_expired') {
    return { status: 'refused_lease_expired', decidedAt };
  }
  throw new Error(`Unexpected validation publication outcome: ${JSON.stringify(value.status ?? null)}`);
}

/**
 * One atomic publication. A lost response is retried once with the identical
 * request: the database recognises the decided run and applies nothing again.
 */
export async function publishValidationRun(
  admin: AdminClient,
  request: ValidationPublicationRequest,
): Promise<ValidationPublicationOutcome> {
  const args = {
    p_organization_id: request.organizationId,
    p_project_id: request.projectId,
    p_run_id: request.runId,
    p_lease_token: request.leaseToken,
    p_read_publication_run_id: request.readPublicationRunId,
    p_rules_applied: [...request.rulesApplied],
    p_validation_status: request.validationStatus,
    p_validation_summary: request.validationSummary,
    p_counts: request.counts,
    p_findings: request.items,
    p_resolve_finding_ids: [...request.resolveFindingIds],
    p_held_finding_ids: [...request.heldFindingIds],
    p_activity: request.activity,
  };
  let { data, error } = await admin.rpc('publish_validation_run', args);
  if (isTransportError(error as RpcError)) {
    ({ data, error } = await admin.rpc('publish_validation_run', args));
  }
  if (error) {
    const failure = new Error(`Validation publication failed for run ${request.runId}: ${error.message}`);
    (failure as Error & { code?: string }).code = (error as { code?: string }).code;
    throw failure;
  }
  return parseOutcome(data);
}

export type ValidationDownstreamStatus = 'pending' | 'complete' | 'failed' | 'superseded' | 'not_published';

/**
 * Longer than any server function may run (Vercel caps a function at 800 s),
 * so an expired claim means its holder is gone and a step it began has ended.
 */
export const VALIDATION_DOWNSTREAM_LEASE_SECONDS = 15 * 60;

export async function loadValidationDownstreamStatus(
  admin: AdminClient,
  runId: string,
): Promise<ValidationDownstreamStatus> {
  const { data, error } = await admin
    .from('project_validation_publications')
    .select('downstream_status')
    .eq('run_id', runId)
    .eq('outcome', 'published')
    .maybeSingle();
  if (error) throw new Error(`Failed to load downstream status for run ${runId}: ${error.message}`);
  return ((data as { downstream_status?: ValidationDownstreamStatus } | null)?.downstream_status) ?? 'not_published';
}

export type ValidationDownstreamClaim =
  | { status: 'claimed'; claimToken: string; claimedUntil: string }
  | { status: 'busy'; heldByRunId: string | null; claimedUntil: string | null }
  | { status: Exclude<ValidationDownstreamStatus, 'pending' | 'failed'> };

/** One synchronization per project at a time (claim_validation_downstream). */
export async function claimValidationDownstream(
  admin: AdminClient,
  params: { runId: string; claimant: string; leaseSeconds?: number },
): Promise<ValidationDownstreamClaim> {
  const { data, error } = await admin.rpc('claim_validation_downstream', {
    p_run_id: params.runId,
    p_claimant: params.claimant,
    p_lease_seconds: params.leaseSeconds ?? VALIDATION_DOWNSTREAM_LEASE_SECONDS,
  });
  if (error) throw new Error(`Failed to claim downstream synchronization for run ${params.runId}: ${error.message}`);
  const value = (data ?? {}) as Record<string, unknown>;
  if (value.status === 'claimed' && typeof value.claim_token === 'string') {
    return { status: 'claimed', claimToken: value.claim_token, claimedUntil: String(value.claimed_until ?? '') };
  }
  if (value.status === 'busy') {
    return {
      status: 'busy',
      heldByRunId: typeof value.held_by_run_id === 'string' ? value.held_by_run_id : null,
      claimedUntil: typeof value.claimed_until === 'string' ? value.claimed_until : null,
    };
  }
  if (value.status === 'complete' || value.status === 'superseded' || value.status === 'not_published') {
    return { status: value.status };
  }
  throw new Error(`Unexpected downstream claim outcome for run ${params.runId}: ${JSON.stringify(value.status ?? null)}`);
}

export type ValidationDownstreamClaimState = 'active' | 'expired' | 'lost' | ValidationDownstreamStatus;

/** Whether the holder may run its next step. */
export async function checkValidationDownstreamClaim(
  admin: AdminClient,
  params: { runId: string; claimToken: string },
): Promise<ValidationDownstreamClaimState> {
  const { data, error } = await admin.rpc('check_validation_downstream_claim', {
    p_run_id: params.runId,
    p_claim_token: params.claimToken,
  });
  if (error) throw new Error(`Failed to check downstream claim for run ${params.runId}: ${error.message}`);
  return data as ValidationDownstreamClaimState;
}

/** Records the holder's outcome and ends its claim; 'released' only ends it. */
export async function recordValidationDownstreamOutcome(
  admin: AdminClient,
  params: { runId: string; claimToken: string; outcome: 'complete' | 'failed' | 'released'; error?: string | null },
): Promise<ValidationDownstreamStatus | 'claim_lost'> {
  const { data, error } = await admin.rpc('record_validation_downstream_outcome', {
    p_run_id: params.runId,
    p_claim_token: params.claimToken,
    p_outcome: params.outcome,
    p_error: params.error ?? null,
  });
  if (error) throw new Error(`Failed to record downstream outcome for run ${params.runId}: ${error.message}`);
  return data as ValidationDownstreamStatus | 'claim_lost';
}
