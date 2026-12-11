import { randomUUID } from 'node:crypto';

import type { ProjectTruthAuthorityMetadata } from '@/lib/canonical/authority/canonicalExecutionContext';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { observeDeploymentIdentity } from '@/lib/server/deploymentIdentity';
import { validatorRuleCatalogueFingerprint } from '@/lib/validator/ruleCatalogueFingerprint';
import type { ActivityInput } from '@/lib/server/activity/logActivityEvent';
import { finalizeDecision } from '@/lib/server/decisionClosure';
import { syncExecutionItems } from '@/lib/execution/syncExecutionItems';
import {
  asRecord,
  asString,
  buildEvidenceInserts,
  clearedRecurrenceOf,
  loadHistoricalResolvedFindings,
  persistableFindingsForResult,
} from '@/lib/validator/persistedFindingProjection';
import { persistApprovalSnapshot } from '@/lib/server/approvalSnapshots';
import { executeApprovalActions } from '@/lib/server/approvalActionEngine';
import { buildValidationFindingLifecycleActivity } from '@/lib/validator/validationFindingActivity';
import type { ValidationTriggerEntity } from '@/lib/validator/validationTriggerAttribution';
import type { ProjectValidatorSummarySnapshot } from '@/lib/projectOverview';
import { syncValidatorDecisions } from '@/lib/validator/validatorDecisionSync';
import { partitionAbsentFindings, ruleCoverageFromRulesApplied } from '@/lib/validator/ruleCoverage';
import { buildValidationSummary } from '@/lib/validator/shared';
import { buildValidationFindingOperationalRollup } from '@/lib/validator/validationFindingOperationalRollup';
import {
  VALIDATION_PUBLICATION_MAX_ATTEMPTS,
  ValidationPublicationRefusedError,
  checkValidationDownstreamClaim,
  claimValidationDownstream,
  isStaleReadError,
  loadLatestPublishedRunId,
  markValidationInputsRead,
  publicationActivity,
  publishValidationRun,
  recordValidationDownstreamOutcome,
  type ValidationDownstreamClaim,
  type ValidationInputsBinding,
  type ValidationPublicationActivity,
  type ValidationPublicationItem,
  type ValidationPublicationOutcome,
} from '@/lib/validator/validationPublication';
import {
  blockerFindingCount,
  infoFindingCount,
  isBlockingFinding,
  normalizeValidationFinding,
  requiresReviewFindingCount,
  warningFindingCount,
} from '@/lib/validator/findingSemantics';
import type {
  ValidationEvidence,
  ValidationFinding,
  ValidationStatus,
  ValidationTriggerSource,
  ValidatorResult,
} from '@/types/validator';

const RULE_VERSION = '1.0.0';
/** PostgREST returns at most this many rows per request; every full read pages by it. */
const FINDING_PAGE_SIZE = 1000;
const CONTRACT_INTELLIGENCE_DECISION_PREFIX = 'contract_intelligence:';
const ACTIVE_CONTRACT_DECISION_STATUSES = ['open', 'in_review'] as const;
const CONTRACT_ISSUE_TYPE_BY_SUPPRESSED_ISSUE_ID: Record<string, string> = {
  activation_trigger_status_unresolved: 'conditional_without_trigger_status',
  pricing_applicability_requires_context: 'pricing_applicability_unclear',
  documentation_gate_unclear: 'documentation_prerequisite_unclear',
  fema_gate_ambiguous: 'fema_gate_ambiguous',
  'missing_required_clause:term_trigger': 'missing_required_clause',
  'missing_required_clause:activation_trigger': 'missing_required_clause',
};

export {
  buildEvidenceInserts,
  extractUuidPrefix,
  loadHistoricalResolvedFindings,
  persistedOpenFindingsForResult,
  type HistoricalResolvedFindingRow,
} from '@/lib/validator/persistedFindingProjection';

export type PersistedValidationFinding = ValidationFinding & {
  evidence?: ValidationEvidence[];
};

type PersistableValidationFinding = PersistedValidationFinding;

export type ValidationDownstreamOutcome = {
  /**
   * complete: every post-commit synchronization succeeded and was recorded.
   * failed: at least one did not; the publication ledger records it for recovery.
   * superseded: a newer publication took over; its own synchronization reconciles.
   * pending: not finished here (another synchronization of the project holds the
   * claim, or this one lost it); the ledger keeps it pending for recovery.
   */
  readonly status: 'complete' | 'failed' | 'superseded' | 'pending';
  readonly errors: readonly string[];
};

export type PersistValidationRunResult = {
  readonly runId: string;
  readonly effectiveResult: ValidatorResult;
  readonly persistedFindings: readonly PersistedValidationFinding[];
  readonly publication: {
    /** published: committed now. already_published: an exact replay applied nothing again. */
    readonly status: 'published' | 'already_published';
    readonly downstream: ValidationDownstreamOutcome;
  };
};

type ExistingOpenFindingRow = ValidationFinding & { id: string };



export type ProjectValidationActivityContext = {
  id: string;
  organization_id: string;
  name: string | null;
  code: string | null;
};

type PreviousRunRow = {
  id: string;
};

type SuppressedContractIssue = {
  issue_id: string;
  reason: string;
};

type ExistingContractDecisionRow = {
  id: string;
  organization_id: string;
  project_id: string | null;
  document_id: string | null;
  decision_type: string;
  status: string | null;
  severity: string | null;
  details: Record<string, unknown> | null;
};

type HistoricalFindingIdentityRow = Pick<
  ValidationFinding,
  'check_key' | 'rule_id' | 'subject_id' | 'status'
>;

type ValidationFindingDiff = {
  new_findings: number;
  resolved_findings: number;
};

function requireAdminClient() {
  const admin = getSupabaseAdmin();
  if (!admin) {
    throw new Error('Server validation client is not configured.');
  }

  return admin;
}






function summarizeFindings(findings: readonly ValidationFinding[]) {
  return {
    findings_count: findings.length,
    critical_count: blockerFindingCount(findings),
    warning_count: warningFindingCount(findings) + requiresReviewFindingCount(findings),
    info_count: infoFindingCount(findings),
  };
}

function deriveOperationalValidationStatus(params: {
  baseStatus: ValidationStatus;
  findings: readonly ValidationFinding[];
}): ValidationStatus {
  const openFindings = params.findings.filter((finding) => finding.status === 'open');

  if (openFindings.some((finding) => isBlockingFinding(finding))) {
    return 'BLOCKED';
  }

  if (openFindings.length > 0) {
    return 'FINDINGS_OPEN';
  }

  if (params.baseStatus === 'NOT_READY' && params.findings.length === 0) {
    return 'NOT_READY';
  }

  return 'VALIDATED';
}



function findingIdentity(
  finding: Pick<ValidationFinding, 'check_key' | 'rule_id' | 'subject_id'>,
): string {
  const checkKey = finding.check_key.trim();
  return checkKey.length > 0 ? checkKey : `${finding.rule_id}:${finding.subject_id}`;
}









function openFindingIdentitySet(
  findings: readonly Pick<ValidationFinding, 'check_key' | 'rule_id' | 'subject_id' | 'status'>[],
): Set<string> {
  return new Set(
    findings
      .filter((finding) => finding.status === 'open')
      .map((finding) => findingIdentity(finding)),
  );
}

function diffFindings(params: {
  currentFindings: readonly PersistableValidationFinding[];
  previousFindings: readonly HistoricalFindingIdentityRow[];
}): ValidationFindingDiff {
  const currentIdentities = openFindingIdentitySet(params.currentFindings);
  const previousIdentities = openFindingIdentitySet(params.previousFindings);

  let newFindings = 0;
  for (const identity of currentIdentities) {
    if (!previousIdentities.has(identity)) {
      newFindings += 1;
    }
  }

  let resolvedFindings = 0;
  for (const identity of previousIdentities) {
    if (!currentIdentities.has(identity)) {
      resolvedFindings += 1;
    }
  }

  return {
    new_findings: newFindings,
    resolved_findings: resolvedFindings,
  };
}

async function insertRunRow(params: {
  projectId: string;
  triggerSource: ValidationTriggerSource;
  triggeredByUserId?: string;
  rulesApplied: string[];
  inputsSnapshotHash?: string | null;
}): Promise<string> {
  const admin = requireAdminClient();
  const row = {
    project_id: params.projectId,
    triggered_by: params.triggerSource,
    triggered_by_user_id: params.triggeredByUserId ?? null,
    rules_applied: params.rulesApplied,
    rule_version: RULE_VERSION,
    status: 'running',
    findings_count: 0,
    critical_count: 0,
    warning_count: 0,
    info_count: 0,
    inputs_snapshot_hash: params.inputsSnapshotHash ?? null,
  };
  // B8.4b: the producer of this run, written once. Unreported values stay
  // null ("producer not recorded"); nothing is inferred.
  const deployment = observeDeploymentIdentity();
  const stamped = {
    ...row,
    deployment_revision: deployment.deployment_revision,
    deployment_environment: deployment.deployment_environment,
    rule_catalogue_fingerprint: validatorRuleCatalogueFingerprint(),
  };
  let { data, error } = await admin.from('project_validation_runs').insert(stamped).select('id').single();
  if (error && (error as { code?: unknown }).code === 'PGRST204') {
    // The identity columns are not in this database yet (migration ordering):
    // keep validating, unstamped, which reads as "producer not recorded".
    console.warn('[persistValidationRun] run identity columns unavailable; run left unstamped');
    ({ data, error } = await admin.from('project_validation_runs').insert(row).select('id').single());
  }

  if (error || !data?.id) {
    throw new Error(`Failed to create validation run: ${error?.message ?? 'unknown error'}`);
  }

  return data.id;
}

async function loadProjectValidationActivityContext(
  projectId: string,
): Promise<ProjectValidationActivityContext> {
  const admin = requireAdminClient();
  const { data, error } = await admin
    .from('projects')
    .select('id, organization_id, name, code')
    .eq('id', projectId)
    .single();

  if (error || !data) {
    throw new Error(`Failed to load validation activity context for ${projectId}: ${error?.message ?? 'not found'}`);
  }

  return data as ProjectValidationActivityContext;
}

async function loadPreviousCompletedRun(
  projectId: string,
): Promise<PreviousRunRow | null> {
  const admin = requireAdminClient();
  const { data, error } = await admin
    .from('project_validation_runs')
    .select('id')
    .eq('project_id', projectId)
    .eq('status', 'complete')
    .order('completed_at', { ascending: false, nullsFirst: false })
    .order('run_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to load previous validation run for ${projectId}: ${error.message}`);
  }

  return (data ?? null) as PreviousRunRow | null;
}

async function loadRunFindingIdentities(
  runId: string,
): Promise<HistoricalFindingIdentityRow[]> {
  const admin = requireAdminClient();
  const rows: HistoricalFindingIdentityRow[] = [];
  for (let offset = 0; ; offset += FINDING_PAGE_SIZE) {
    const { data, error } = await admin
      .from('project_validation_findings')
      .select('id, check_key, rule_id, subject_id, status')
      .eq('run_id', runId)
      .order('id', { ascending: true })
      .range(offset, offset + FINDING_PAGE_SIZE - 1);

    if (error) {
      throw new Error(`Failed to load validation findings for run ${runId}: ${error.message}`);
    }
    const page = (data ?? []) as HistoricalFindingIdentityRow[];
    rows.push(...page);
    if (page.length < FINDING_PAGE_SIZE) break;
  }

  return rows;
}

/**
 * Every open finding of the project, read in deterministic id order, page by
 * page (PostgREST caps a response at 1000 rows). Pages are separate reads, so
 * this is not a snapshot: publish_validation_run proves completeness instead,
 * refusing the publication as a stale read when any open finding of the
 * project is neither carried, listed for resolution nor listed as held.
 */
async function loadAllExistingOpenFindings(
  projectId: string,
): Promise<ExistingOpenFindingRow[]> {
  const admin = requireAdminClient();
  const byId = new Map<string, ExistingOpenFindingRow>();
  for (let offset = 0; ; offset += FINDING_PAGE_SIZE) {
    const { data, error } = await admin
      .from('project_validation_findings')
      .select('*')
      .eq('project_id', projectId)
      .eq('status', 'open')
      .order('id', { ascending: true })
      .range(offset, offset + FINDING_PAGE_SIZE - 1);

    if (error) {
      throw new Error(`Failed to load open validation findings for ${projectId}: ${error.message}`);
    }
    const page = (data ?? []) as ExistingOpenFindingRow[];
    for (const row of page) byId.set(row.id, row);
    if (page.length < FINDING_PAGE_SIZE) break;
  }

  return [...byId.values()];
}

/** The open finding of each check key (one per key: project_validation_findings_open_dedup_uniq). */
function openFindingsByCheckKey(
  priorOpen: readonly ExistingOpenFindingRow[],
): Map<string, ExistingOpenFindingRow> {
  const byCheckKey = new Map<string, ExistingOpenFindingRow>();
  for (const row of [...priorOpen].sort((a, b) =>
    String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')))) {
    if (!byCheckKey.has(row.check_key)) byCheckKey.set(row.check_key, row);
  }
  return byCheckKey;
}

type PublicationPlan = {
  readPublicationRunId: string | null;
  items: ValidationPublicationItem[];
  /** Aligned with items, by index. */
  persistedFindings: PersistableValidationFinding[];
  effectivePersistedFindings: PersistableValidationFinding[];
  effectiveResult: ValidatorResult;
  resolveFindingIds: string[];
  /** Every other open finding read and left open (held producers, cleared recurrences). */
  heldFindingIds: string[];
  /** Written by the database in the publication transaction. */
  activity: ValidationPublicationActivity[];
};

/**
 * Prepares one publication from a fresh read. Nothing is written here. The
 * latest publication is read first: a publication committed after it makes
 * this read stale, and the database refuses the attempt so it is re-planned.
 *
 * Resolution: only prior open findings whose producer positively ran in this
 * attempt are listed for system resolution; the rest are held open
 * (lib/validator/ruleCoverage.ts, 76ae6ce audit DL-2).
 */
async function buildPublicationPlan(params: {
  project: ProjectValidationActivityContext;
  projectId: string;
  findings: readonly PersistableValidationFinding[];
  result: ValidatorResult;
  triggerSource: ValidationTriggerSource;
  triggeredByUserId?: string;
  runId: string;
}): Promise<PublicationPlan> {
  const admin = requireAdminClient();
  const readPublicationRunId = await loadLatestPublishedRunId(admin, params.projectId);
  const checkKeys = params.findings.map((finding) => finding.check_key);
  const priorOpen = await loadAllExistingOpenFindings(params.projectId);
  const existingOpenFindings = openFindingsByCheckKey(priorOpen);
  const historicalResolvedFindings = await loadHistoricalResolvedFindings(params.projectId, checkKeys);
  const previousCompletedRun = await loadPreviousCompletedRun(params.projectId);
  const previousFindings = previousCompletedRun
    ? await loadRunFindingIdentities(previousCompletedRun.id)
    : [];

  const items: ValidationPublicationItem[] = [];
  const persistedFindings: PersistableValidationFinding[] = [];
  const previousByOrdinal = new Map<number, ExistingOpenFindingRow | undefined>();

  for (const finding of params.findings) {
    // An operator-cleared finding observed again unchanged stays cleared.
    if (clearedRecurrenceOf({ projectId: params.projectId, finding, history: historicalResolvedFindings })) {
      continue;
    }
    const existing = finding.status === 'open' ? existingOpenFindings.get(finding.check_key) : undefined;
    const id = existing?.id ?? randomUUID();
    const ordinal = items.length;
    items.push({
      ordinal,
      id,
      existing_finding_id: existing?.id ?? null,
      rule_id: finding.rule_id,
      check_key: finding.check_key,
      category: finding.category,
      severity: finding.severity,
      status: finding.status,
      subject_type: finding.subject_type,
      subject_id: finding.subject_id,
      field: finding.field ?? null,
      expected: finding.expected ?? null,
      actual: finding.actual ?? null,
      variance: finding.variance ?? null,
      variance_unit: finding.variance_unit ?? null,
      blocked_reason: finding.blocked_reason ?? null,
      decision_eligible: Boolean(finding.decision_eligible),
      action_eligible: Boolean(finding.action_eligible),
      linked_decision_id: finding.linked_decision_id ?? null,
      linked_action_id: finding.linked_action_id ?? null,
      resolved_by_user_id: finding.resolved_by_user_id ?? null,
      resolved_at: finding.resolved_at ?? null,
      evidence: buildEvidenceInserts(id, finding.evidence ?? []).map((row) => ({
        evidence_type: row.evidence_type,
        source_document_id: row.source_document_id ?? null,
        source_page: row.source_page ?? null,
        fact_id: row.fact_id ?? null,
        record_id: row.record_id ?? null,
        field_name: row.field_name ?? null,
        field_value: row.field_value ?? null,
        note: row.note ?? null,
      })),
    });
    previousByOrdinal.set(ordinal, existing);
    if (finding.status === 'open') {
      existingOpenFindings.set(finding.check_key, { ...finding, id });
    }
    persistedFindings.push({ ...finding, id });
  }

  const effectivePersistedFindings = buildEffectivePersistedFindings({
    findings: persistedFindings,
    suppressedFindingIds: new Set<string>(),
    executionItemIdsBySourceKey: new Map<string, string>(),
  });
  const currentOpenCheckKeys = new Set(
    effectivePersistedFindings
      .filter((finding) => finding.status === 'open')
      .map((finding) => finding.check_key),
  );
  const coverage = ruleCoverageFromRulesApplied(params.result.rulesApplied, params.result.skippedRuleIds);
  const absent = partitionAbsentFindings({ priorOpen, currentOpenCheckKeys, coverage });
  if (absent.held.length > 0) {
    console.info('[persistValidationRun] unevaluated findings held open (skipped, failed or unmapped producers)', {
      projectId: params.projectId,
      runId: params.runId,
      held: absent.held.map((finding) => finding.check_key),
      failedPacks: [...coverage.failed],
    });
  }

  const resolveFindingIds = absent.resolvable.map((finding) => finding.id);
  const carriedIds = new Set(items.map((item) => item.existing_finding_id).filter((id): id is string => id != null));
  const resolveIds = new Set(resolveFindingIds);
  const heldFindingIds = priorOpen
    .map((finding) => finding.id)
    .filter((id) => !carriedIds.has(id) && !resolveIds.has(id));
  const heldIds = new Set(heldFindingIds);
  const effectiveResult = buildEffectiveValidatorResult({
    result: params.result,
    findings: [...effectivePersistedFindings, ...priorOpen.filter(({ id }) => heldIds.has(id))],
    triggerSource: params.triggerSource,
  });

  const activity = buildPublicationActivity({
    project: params.project,
    projectId: params.projectId,
    runId: params.runId,
    triggerSource: params.triggerSource,
    triggeredByUserId: params.triggeredByUserId,
    items,
    persistedFindings,
    previousByOrdinal,
    resolvable: absent.resolvable,
    effectiveResult,
    effectivePersistedFindings,
    previousFindings,
  });

  return {
    readPublicationRunId,
    items,
    persistedFindings,
    effectivePersistedFindings,
    effectiveResult,
    resolveFindingIds,
    heldFindingIds,
    activity,
  };
}

function localDecisionIdForSuppressedIssue(issueId: string): string {
  return `contract:intelligence:${issueId}`;
}

function decisionTypeForSuppressedIssue(issueId: string): string | null {
  const issueType = CONTRACT_ISSUE_TYPE_BY_SUPPRESSED_ISSUE_ID[issueId];
  return issueType ? `${CONTRACT_INTELLIGENCE_DECISION_PREFIX}${issueType}` : null;
}

function suppressedContractIssuesFromResult(result: ValidatorResult): {
  documentId: string | null;
  suppressedIssues: SuppressedContractIssue[];
} {
  const context = asRecord(result.summary.contract_validation_context);
  const documentId = asString(context?.document_id);
  const analysis = asRecord(context?.analysis);
  const traceSummary = asRecord(analysis?.trace_summary);
  const suppressed = Array.isArray(traceSummary?.suppressed_issues)
    ? traceSummary.suppressed_issues
    : [];

  return {
    documentId,
    suppressedIssues: suppressed
      .map((issue): SuppressedContractIssue | null => {
        const row = asRecord(issue);
        const issueId = asString(row?.issue_id);
        const reason = asString(row?.reason);
        return issueId && reason ? { issue_id: issueId, reason } : null;
      })
      .filter((issue): issue is SuppressedContractIssue => issue != null),
  };
}

function contractDecisionMatchesSuppressedIssue(
  decision: ExistingContractDecisionRow,
  issue: SuppressedContractIssue,
): boolean {
  const expectedDecisionType = decisionTypeForSuppressedIssue(issue.issue_id);
  if (!expectedDecisionType) return false;

  const details = asRecord(decision.details);
  const normalizedDecision = asRecord(details?.normalized_decision);
  const normalizedDecisionId = asString(normalizedDecision?.id);
  const expectedLocalDecisionId = localDecisionIdForSuppressedIssue(issue.issue_id);
  if (normalizedDecisionId) {
    return normalizedDecisionId === expectedLocalDecisionId;
  }

  const detailsRuleId = asString(details?.rule_id);
  if (expectedDecisionType.endsWith(':missing_required_clause')) {
    return false;
  }

  return decision.decision_type === expectedDecisionType || detailsRuleId === expectedDecisionType;
}

async function closeSuppressedContractDecisions(params: {
  project: ProjectValidationActivityContext;
  projectId: string;
  result: ValidatorResult;
  preserveDecisionIds: ReadonlySet<string>;
  actorId?: string;
}): Promise<number> {
  const actorId = params.actorId;
  if (!actorId) return 0;

  const { documentId, suppressedIssues } = suppressedContractIssuesFromResult(params.result);
  if (!documentId || suppressedIssues.length === 0) return 0;

  const relevantIssues = suppressedIssues.filter((issue) =>
    decisionTypeForSuppressedIssue(issue.issue_id) != null,
  );
  if (relevantIssues.length === 0) return 0;

  const admin = requireAdminClient();
  const { data, error } = await admin
    .from('decisions')
    .select('id, organization_id, project_id, document_id, decision_type, status, severity, details')
    .eq('organization_id', params.project.organization_id)
    .eq('project_id', params.projectId)
    .eq('document_id', documentId)
    .in('status', [...ACTIVE_CONTRACT_DECISION_STATUSES]);

  if (error) {
    throw new Error(`Failed to load active contract intelligence decisions for ${documentId}: ${error.message}`);
  }

  const decisions = (data ?? []) as ExistingContractDecisionRow[];
  const closedDecisionIds = new Set<string>();
  let closed = 0;

  for (const issue of relevantIssues) {
    const decision = decisions.find((row) =>
      !closedDecisionIds.has(row.id) && !params.preserveDecisionIds.has(row.id)
      && contractDecisionMatchesSuppressedIssue(row, issue),
    );
    if (!decision) continue;

    try {
      await finalizeDecision({
        admin,
        decision: {
          id: decision.id,
          organization_id: decision.organization_id,
          project_id: decision.project_id,
          document_id: decision.document_id,
          status: decision.status,
          severity: decision.severity,
        },
        organizationId: params.project.organization_id,
        actorId,
        status: 'dismissed',
        operatorAction: issue.reason,
        writeLegacyFeedback: false,
      });
      closedDecisionIds.add(decision.id);
      closed += 1;
    } catch (err) {
      console.error('[closeSuppressedContractDecisions] failed to close decision', {
        decisionId: decision.id,
        issueId: issue.issue_id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return closed;
}

function validationRunCompletedActivity(params: {
  project: ProjectValidationActivityContext;
  runId: string;
  triggerSource: ValidationTriggerSource;
  triggeredByUserId?: string;
  result: ValidatorResult;
  findingSummary: ReturnType<typeof summarizeFindings>;
  findingDiff: ValidationFindingDiff;
}): ActivityInput {
  const actorType = params.triggerSource === 'manual' ? 'user' : 'system';
  return {
    organization_id: params.project.organization_id,
    project_id: params.project.id,
    entity_type: 'project_validation_run',
    entity_id: params.runId,
    event_type: 'validation_run_completed',
    changed_by: params.triggeredByUserId ?? null,
    new_value: {
      actor_type: actorType,
      status: params.result.status,
      critical_count: params.findingSummary.critical_count,
      warning_count: params.findingSummary.warning_count,
      info_count: params.findingSummary.info_count,
      new_findings: params.findingDiff.new_findings,
      resolved_findings: params.findingDiff.resolved_findings,
      rules_applied: params.result.rulesApplied,
      rule_version: RULE_VERSION,
    },
  };
}

function validationFindingGeneratedActivity(params: {
  project: ProjectValidationActivityContext;
  findingId: string;
  finding: PersistableValidationFinding;
  changedBy: string | undefined;
  runId: string;
}): ActivityInput {
  const normalized = normalizeValidationFinding(params.finding);
  return {
    organization_id: params.project.organization_id,
    project_id: params.project.id,
    entity_type: 'project_validation_finding',
    entity_id: params.findingId,
    event_type: 'validation_finding_generated',
    changed_by: params.changedBy ?? null,
    old_value: null,
    new_value: {
      check_key: params.finding.check_key,
      rule_id: params.finding.rule_id,
      severity: params.finding.severity,
      status: params.finding.status,
      problem: normalized.problem ?? null,
      impact: normalized.impact ?? null,
      required_action: normalized.required_action ?? null,
      run_id: params.runId,
    },
  };
}

/**
 * The activity a publication records: one validation_run_completed event, a
 * generated event per new open finding, a changed event per carried finding
 * whose severity or disposition changed, and a resolved event per finding
 * listed for system resolution. publish_validation_run writes them in the
 * publication transaction (durable audit), attributes them to the run's
 * triggering user, and keeps a resolved event only for a finding it actually
 * resolved (a person may have resolved it first).
 */
function buildPublicationActivity(params: {
  project: ProjectValidationActivityContext;
  projectId: string;
  runId: string;
  triggerSource: ValidationTriggerSource;
  triggeredByUserId?: string;
  items: readonly ValidationPublicationItem[];
  persistedFindings: readonly PersistableValidationFinding[];
  previousByOrdinal: ReadonlyMap<number, ExistingOpenFindingRow | undefined>;
  resolvable: readonly ExistingOpenFindingRow[];
  effectiveResult: ValidatorResult;
  effectivePersistedFindings: readonly PersistableValidationFinding[];
  previousFindings: readonly HistoricalFindingIdentityRow[];
}): ValidationPublicationActivity[] {
  const events: ActivityInput[] = [];
  for (const item of params.items) {
    const finding = params.persistedFindings[item.ordinal]!;
    if (finding.status !== 'open') continue;
    const previous = params.previousByOrdinal.get(item.ordinal);
    if (!previous) {
      events.push(validationFindingGeneratedActivity({
        project: params.project,
        findingId: finding.id,
        finding,
        changedBy: params.triggeredByUserId,
        runId: params.runId,
      }));
      continue;
    }
    const changed = buildValidationFindingLifecycleActivity({
      organizationId: params.project.organization_id,
      projectId: params.projectId,
      findingId: finding.id,
      changedBy: params.triggeredByUserId,
      runId: params.runId,
      previousFinding: previous,
      currentFinding: finding,
    });
    if (changed) events.push(changed);
  }

  for (const finding of params.resolvable) {
    const resolved = buildValidationFindingLifecycleActivity({
      organizationId: params.project.organization_id,
      projectId: params.projectId,
      findingId: finding.id,
      previousFinding: finding,
      currentFinding: { ...finding, status: 'resolved', resolved_by_user_id: null },
      runId: params.runId,
      triggerSource: params.triggerSource,
      closureKind: 'not_observed',
    });
    if (resolved) events.push(resolved);
  }

  events.push(validationRunCompletedActivity({
    project: params.project,
    runId: params.runId,
    triggerSource: params.triggerSource,
    triggeredByUserId: params.triggeredByUserId,
    result: params.effectiveResult,
    findingSummary: summarizeFindings(params.effectivePersistedFindings),
    findingDiff: diffFindings({
      currentFindings: params.effectiveResult.findings,
      previousFindings: params.previousFindings,
    }),
  }));

  return events.map(publicationActivity);
}

/**
 * Merges authority metadata into the persisted validation summary.
 *
 * Authority metadata rides in the existing structured summary field, so the
 * cutover needs no migration. The merge is additive under one reserved key:
 * every other summary field the validator produced survives untouched, and a
 * run without authority metadata writes the summary through unchanged rather
 * than stamping an empty authority record over it.
 */
export function buildPersistedValidationSummary(
  summary: ValidatorResult['summary'],
  authorityMetadata?: ProjectTruthAuthorityMetadata | null,
): ValidatorResult['summary'] & Record<string, unknown> {
  return authorityMetadata
    ? { ...summary, project_truth_authority: authorityMetadata }
    : summary;
}

function applyExecutionItemLinksToFindings(params: {
  findings: readonly PersistableValidationFinding[];
  executionItemIdsBySourceKey: ReadonlyMap<string, string>;
}): PersistableValidationFinding[] {
  return params.findings.map((finding) => ({
    ...finding,
    linked_action_id:
      params.executionItemIdsBySourceKey.get(finding.check_key)
      ?? finding.linked_action_id
      ?? null,
  }));
}

function buildEffectivePersistedFindings(params: {
  findings: readonly PersistableValidationFinding[];
  suppressedFindingIds: ReadonlySet<string>;
  executionItemIdsBySourceKey: ReadonlyMap<string, string>;
}): PersistableValidationFinding[] {
  return applyExecutionItemLinksToFindings({
    findings: params.findings,
    executionItemIdsBySourceKey: params.executionItemIdsBySourceKey,
  }).filter((finding) => !params.suppressedFindingIds.has(finding.id));
}

function buildEffectiveValidatorResult(params: {
  result: ValidatorResult;
  findings: readonly PersistableValidationFinding[];
  triggerSource: ValidationTriggerSource;
}): ValidatorResult {
  const status = deriveOperationalValidationStatus({
    baseStatus: params.result.status,
    findings: params.findings,
  });
  const summary = buildValidationSummary(params.findings, status, {
    contractInvoiceReconciliation:
      params.result.summary.contract_invoice_reconciliation
      ?? params.result.contract_invoice_reconciliation
      ?? null,
    invoiceTransactionReconciliation:
      params.result.summary.invoice_transaction_reconciliation
      ?? params.result.invoice_transaction_reconciliation
      ?? null,
    crossDocumentRateVerification:
      params.result.summary.cross_document_rate_verification
      ?? params.result.cross_document_rate_verification
      ?? null,
    reconciliation:
      params.result.summary.reconciliation
      ?? params.result.reconciliation
      ?? null,
    exposure:
      params.result.summary.exposure
      ?? params.result.exposure
      ?? null,
    nte_amount: params.result.summary.nte_amount ?? null,
    contract_ceiling_applicability: params.result.summary.contract_ceiling_applicability ?? null,
    total_billed:
      params.result.summary.total_billed
      ?? params.result.exposure?.total_billed_amount
      ?? null,
    contractDocumentId: params.result.summary.contract_document_id ?? null,
    contractValidationContext:
      (params.result.summary.contract_validation_context as never) ?? null,
    validationPhase: params.result.summary.validation_phase ?? null,
  });

  return {
    ...params.result,
    status,
    blocked_reasons: summary.blocked_reasons,
    findings: [...params.findings],
    summary: {
      ...params.result.summary,
      ...summary,
      last_run_at:
        params.result.summary.last_run_at
        ?? new Date().toISOString(),
      trigger_source: params.triggerSource,
    },
    validator_status: summary.validator_status,
    validator_open_items: summary.validator_open_items,
    validator_blockers: summary.validator_blockers,
  };
}

async function markRunFailed(runId: string): Promise<void> {
  const admin = requireAdminClient();
  // Only an unfinished run. A published run is never moved out of 'complete',
  // and a run the database refused (superseded, inputs changed, lease expired)
  // is already failed with its own terminal reason.
  const failed = { status: 'failed', completed_at: new Date().toISOString() };
  let { error } = await admin
    .from('project_validation_runs')
    .update({ ...failed, terminal_reason: 'worker_failed' })
    .eq('id', runId)
    .eq('status', 'running');
  if (error && (error as { code?: unknown }).code === 'PGRST204') {
    // terminal_reason is not in this database yet (migration ordering).
    ({ error } = await admin
      .from('project_validation_runs')
      .update(failed)
      .eq('id', runId)
      .eq('status', 'running'));
  }

  if (error) {
    console.error('[persistValidationRun] failed to mark run as failed', {
      runId,
      error: error.message,
    });
  }
}

function logValidationSideEffectFailure(
  sideEffect: string,
  context: {
    projectId: string;
    runId: string;
  },
  error: unknown,
) {
  console.error('[persistValidationRun] non-core side effect failed', {
    ...context,
    sideEffect,
    error,
  });
}

async function runValidationSideEffect(
  sideEffect: string,
  context: {
    projectId: string;
    runId: string;
  },
  action: () => Promise<void>,
) {
  try {
    await action();
  } catch (error) {
    logValidationSideEffectFailure(sideEffect, context, error);
  }
}

/**
 * Open findings this publication did not carry: findings whose producer did
 * not positively run (held), plus any a person reopened. Their execution items
 * and validator decisions are preserved by the downstream synchronization.
 */
async function loadHeldFindingLinks(projectId: string, runId: string): Promise<{
  executionItemIds: Set<string>;
  decisionIds: Set<string>;
}> {
  const admin = requireAdminClient();
  const executionItemIds = new Set<string>();
  const decisionIds = new Set<string>();
  for (let offset = 0; ; offset += FINDING_PAGE_SIZE) {
    const { data, error } = await admin
      .from('project_validation_findings')
      .select('id, linked_decision_id, linked_action_id')
      .eq('project_id', projectId)
      .eq('status', 'open')
      .neq('run_id', runId)
      .order('id', { ascending: true })
      .range(offset, offset + FINDING_PAGE_SIZE - 1);
    if (error) {
      throw new Error(`Failed to load held validation findings for ${projectId}: ${error.message}`);
    }
    const rows = (data ?? []) as Array<{ linked_decision_id: string | null; linked_action_id: string | null }>;
    for (const row of rows) {
      if (row.linked_action_id) executionItemIds.add(row.linked_action_id);
      if (row.linked_decision_id) decisionIds.add(row.linked_decision_id);
    }
    if (rows.length < FINDING_PAGE_SIZE) break;
  }
  return { executionItemIds, decisionIds };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** How long a publishing request waits for an older synchronization of the project to stop. */
export const VALIDATION_DOWNSTREAM_CLAIM_WAIT_MS = 10_000;
const CLAIM_RETRY_INTERVAL_MS = 500;

async function acquireDownstreamClaim(params: {
  runId: string;
  claimant: string;
  waitMs: number;
}): Promise<ValidationDownstreamClaim> {
  const admin = requireAdminClient();
  const deadline = Date.now() + params.waitMs;
  for (;;) {
    const claim = await claimValidationDownstream(admin, { runId: params.runId, claimant: params.claimant });
    if (claim.status !== 'busy' || Date.now() + CLAIM_RETRY_INTERVAL_MS > deadline) return claim;
    await new Promise((resolve) => setTimeout(resolve, CLAIM_RETRY_INTERVAL_MS));
  }
}

/**
 * Post-commit synchronization of a published validation run: suppressed
 * contract decision closure, execution items (and their finding links) and
 * validator decisions. Each is an existing reconciliation against the
 * published findings, so the same function serves the publishing request and
 * the recovery path (lib/validator/validationDownstreamRecovery.ts).
 *
 * Runs only after the publication committed, and only under the project's
 * downstream claim (claim_validation_downstream): two synchronizations of a
 * project never overlap, so they cannot duplicate decisions, execution items
 * or their activity, and an older synchronization cannot run a step once a
 * newer publication's synchronization has started. Before each step the claim
 * is confirmed; a newer publication (superseded) or a lost or expired claim
 * stops it. Its outcome is recorded on the publication ledger; a failure is
 * reported as failed, never as complete.
 */
export async function runValidationDownstream(params: {
  projectId: string;
  project: ProjectValidationActivityContext;
  runId: string;
  actorId?: string;
  effectiveResult: ValidatorResult;
  findings: readonly PersistableValidationFinding[];
  /** Who holds the claim (request or recovery), recorded on the ledger. */
  claimant: string;
  /** How long to wait for another synchronization of the project to finish. */
  claimWaitMs?: number;
}): Promise<ValidationDownstreamOutcome> {
  const admin = requireAdminClient();
  const context = { projectId: params.projectId, runId: params.runId };

  const claim = await acquireDownstreamClaim({
    runId: params.runId,
    claimant: params.claimant,
    waitMs: params.claimWaitMs ?? 0,
  });
  if (claim.status === 'busy') {
    return {
      status: 'pending',
      errors: [`claim: synchronization of run ${claim.heldByRunId ?? 'unknown'} holds the project until ${claim.claimedUntil ?? 'unknown'}`],
    };
  }
  if (claim.status !== 'claimed') {
    if (claim.status === 'complete') return { status: 'complete', errors: [] };
    if (claim.status === 'superseded') return { status: 'superseded', errors: [] };
    return { status: 'failed', errors: [`claim: run ${params.runId} has no published ledger row`] };
  }
  const claimToken = claim.claimToken;

  const errors: string[] = [];
  let stopped: 'superseded' | 'claim' | null = null;

  const step = async (name: string, action: () => Promise<void>): Promise<boolean> => {
    if (stopped) return false;
    try {
      const state = await checkValidationDownstreamClaim(admin, { runId: params.runId, claimToken });
      if (state === 'superseded') {
        stopped = 'superseded';
        return false;
      }
      if (state !== 'active') {
        stopped = 'claim';
        errors.push(`${name}: claim ${state}`);
        return false;
      }
      await action();
      return true;
    } catch (error) {
      logValidationSideEffectFailure(name, context, error);
      errors.push(`${name}: ${errorMessage(error)}`);
      return false;
    }
  };

  let held = { executionItemIds: new Set<string>(), decisionIds: new Set<string>() };
  const heldLoaded = await step('loadHeldFindingLinks', async () => {
    held = await loadHeldFindingLinks(params.projectId, params.runId);
  });

  // Without the held set the syncs could supersede or dismiss follow-ups of
  // findings this run did not evaluate: record the failure and stop.
  if (heldLoaded) {
    await step('closeSuppressedContractDecisions', async () => {
      await closeSuppressedContractDecisions({
        project: params.project,
        projectId: params.projectId,
        result: params.effectiveResult,
        preserveDecisionIds: held.decisionIds,
        actorId: params.actorId,
      });
    });

    await step('syncExecutionItems', async () => {
      const executionItemSync = await syncExecutionItems({
        admin: requireAdminClient(),
        projectId: params.projectId,
        organizationId: params.project.organization_id,
        runId: params.runId,
        actorId: params.actorId,
        findings: params.findings,
        preserveExecutionItemIds: held.executionItemIds,
      });

      if (executionItemSync.executionItemIdsBySourceKey.size === 0) return;

      const linkedFindings = applyExecutionItemLinksToFindings({
        findings: params.findings,
        executionItemIdsBySourceKey: executionItemSync.executionItemIdsBySourceKey,
      });

      for (const finding of linkedFindings) {
        if (!finding.id || !finding.linked_action_id) continue;

        const { error } = await requireAdminClient()
          .from('project_validation_findings')
          .update({ linked_action_id: finding.linked_action_id })
          .eq('id', finding.id);

        if (error) {
          throw new Error(`Failed to link execution item for finding ${finding.check_key}: ${error.message}`);
        }
      }
    });

    await step('syncValidatorDecisions', async () => {
      await syncValidatorDecisions({
        admin: requireAdminClient(),
        projectId: params.projectId,
        organizationId: params.project.organization_id,
        projectContext: {
          label: params.project.name ?? params.project.code ?? params.project.id,
          project_id: params.project.id,
          project_code: params.project.code ?? null,
        },
        runId: params.runId,
        result: params.effectiveResult,
        findings: [...params.findings],
        preserveDecisionIds: held.decisionIds,
      });
    });
  }

  if (stopped) {
    // Hand the project to the newer synchronization (or the next holder) now.
    try {
      await recordValidationDownstreamOutcome(admin, { runId: params.runId, claimToken, outcome: 'released' });
    } catch (error) {
      logValidationSideEffectFailure('releaseValidationDownstreamClaim', context, error);
    }
    return { status: stopped === 'superseded' ? 'superseded' : 'pending', errors };
  }

  const outcome = errors.length === 0 ? 'complete' : 'failed';
  try {
    const recorded = await recordValidationDownstreamOutcome(admin, {
      runId: params.runId,
      claimToken,
      outcome,
      error: errors.length > 0 ? errors.join('; ') : null,
    });
    if (recorded === 'superseded') return { status: 'superseded', errors };
    if (recorded === 'claim_lost') {
      return { status: 'pending', errors: [...errors, 'recordValidationDownstreamOutcome: claim lost'] };
    }
  } catch (error) {
    // The ledger still reads pending under this claim; recovery takes it once the lease expires.
    logValidationSideEffectFailure('recordValidationDownstreamOutcome', context, error);
    return { status: 'pending', errors: [...errors, `recordValidationDownstreamOutcome: ${errorMessage(error)}`] };
  }
  if (outcome === 'failed') {
    console.error('[persistValidationRun] downstream synchronization incomplete; recorded for recovery', {
      ...context,
      errors,
    });
  }
  return { status: outcome, errors };
}

/** Fails a started run whose execution ended before publication (terminal_reason worker_failed). */
export async function failStartedValidationRun(runId: string): Promise<void> {
  await markRunFailed(runId);
}

/** A created run whose inputs are bound: the worker holds its lease. */
export type StartedValidationRun = {
  runId: string;
  organizationId: string;
  binding: ValidationInputsBinding;
};

/**
 * Creates the run and binds its inputs (mark_validation_inputs_read) before
 * any input is read: database clock, the project's authority-input revision,
 * its latest publication, and this worker's lease. Publication is refused if
 * an input changes after this point. A binding failure fails the run.
 */
export async function startValidationRun(params: {
  projectId: string;
  triggerSource: ValidationTriggerSource;
  triggeredByUserId?: string;
  inputsSnapshotHash?: string | null;
}): Promise<StartedValidationRun> {
  const admin = requireAdminClient();
  const project = await loadProjectValidationActivityContext(params.projectId);
  const runId = await insertRunRow({
    projectId: params.projectId,
    triggerSource: params.triggerSource,
    triggeredByUserId: params.triggeredByUserId,
    // Written by the publication with the rules this execution applied.
    rulesApplied: [],
    inputsSnapshotHash: params.inputsSnapshotHash ?? null,
  });
  try {
    const binding = await markValidationInputsRead(admin, {
      organizationId: project.organization_id,
      projectId: params.projectId,
      runId,
    });
    return { runId, organizationId: project.organization_id, binding };
  } catch (error) {
    await markRunFailed(runId);
    throw error;
  }
}

export async function persistValidationRun(
  projectId: string,
  result: ValidatorResult,
  triggerSource: ValidationTriggerSource,
  triggeredByUserId?: string,
  inputsSnapshotHash?: string | null,
  triggerEntity?: ValidationTriggerEntity,
  /**
   * Authority metadata for this execution. Optional so legacy callers are
   * unaffected; when present it is persisted alongside the summary.
   */
  authorityMetadata?: ProjectTruthAuthorityMetadata | null,
  /**
   * The run this execution started (startValidationRun) before reading its
   * inputs; its binding orders and fences the publication. Without it the run
   * is created and bound here, after the inputs were read: such a binding
   * orders the attempt no earlier than its persistence and cannot see an
   * input change made before it. runValidationFlow always passes it.
   */
  publication: { started?: StartedValidationRun | null } = {},
): Promise<PersistValidationRunResult> {
  const findings = persistableFindingsForResult(result);
  let runId: string | null = publication.started?.runId ?? null;

  try {
    const admin = requireAdminClient();
    const project = await loadProjectValidationActivityContext(projectId);
    const started = publication.started ?? await startValidationRun({
      projectId,
      triggerSource,
      triggeredByUserId,
      inputsSnapshotHash,
    });
    runId = started.runId;
    const currentRunId = runId;
    const leaseToken = started.binding.leaseToken;

    // One atomic publication, its activity included. A stale read (another
    // publication committed after this attempt read the findings, a person
    // changed one it carries, or an open finding it did not read) is
    // re-planned from a fresh read, a bounded number of times.
    let plan: PublicationPlan | null = null;
    let outcome: ValidationPublicationOutcome | null = null;
    for (let attempt = 1; outcome === null; attempt += 1) {
      plan = await buildPublicationPlan({
        project,
        projectId,
        findings,
        result,
        triggerSource,
        triggeredByUserId,
        runId: currentRunId,
      });
      try {
        outcome = await publishValidationRun(admin, {
          organizationId: project.organization_id,
          projectId,
          runId: currentRunId,
          leaseToken,
          readPublicationRunId: plan.readPublicationRunId,
          rulesApplied: result.rulesApplied,
          validationStatus: plan.effectiveResult.status,
          validationSummary: buildPersistedValidationSummary(plan.effectiveResult.summary, authorityMetadata),
          counts: summarizeFindings(plan.effectivePersistedFindings),
          items: plan.items,
          resolveFindingIds: plan.resolveFindingIds,
          heldFindingIds: plan.heldFindingIds,
          activity: plan.activity,
        });
      } catch (error) {
        if (!isStaleReadError(error)) throw error;
        if (attempt >= VALIDATION_PUBLICATION_MAX_ATTEMPTS) {
          throw new ValidationPublicationRefusedError('stale_read_exhausted', currentRunId);
        }
      }
    }
    if (!plan) throw new Error('validation publication produced no plan');

    if (outcome.status === 'refused_superseded') {
      // The database already failed the run and recorded the newer one.
      throw new ValidationPublicationRefusedError('refused_superseded', currentRunId, outcome.supersededByRunId);
    }
    if (outcome.status === 'refused_inputs_changed') {
      // An input changed while this execution ran, or another publication
      // committed since its binding. Nothing was applied; the database failed
      // the run (terminal_reason inputs_changed) and recorded the refusal.
      throw new ValidationPublicationRefusedError(
        'refused_inputs_changed',
        currentRunId,
        outcome.supersededByRunId,
        outcome.inputsAuthorityRevision !== outcome.currentAuthorityRevision,
      );
    }
    if (outcome.status === 'refused_lease_expired') {
      // This worker outlived its lease; another may own the project's work now.
      throw new ValidationPublicationRefusedError('refused_lease_expired', currentRunId);
    }

    const effectivePersistedFindings = plan.effectivePersistedFindings;
    const effectiveResult = plan.effectiveResult;
    const sideEffectContext = { projectId, runId: currentRunId };
    const published = outcome.status === 'published';

    // The publication's activity was committed with it (an exact replay
    // records nothing again). Downstream synchronization runs after commit.
    const downstream = await runValidationDownstream({
      projectId,
      project,
      runId: currentRunId,
      actorId: triggeredByUserId,
      effectiveResult,
      findings: plan.persistedFindings,
      claimant: `request:${triggerSource}`,
      claimWaitMs: VALIDATION_DOWNSTREAM_CLAIM_WAIT_MS,
    });

    if (published) {
      // Approval snapshot and approval actions remain best-effort and outside
      // the publication and its ledger (approval authority fencing is a
      // deferred V1 dependency).
      // Persist approval snapshot for audit trail (Phase 6).
      // Approval truth is finding-derived; execution items remain workflow metadata.
      const rollup = buildValidationFindingOperationalRollup({
        projectId,
        validationStatus: effectiveResult.status,
        findings: effectiveResult.findings,
      });

      let approvalSnapshot: Awaited<ReturnType<typeof persistApprovalSnapshot>> | null = null;
      await runValidationSideEffect('persistApprovalSnapshot', sideEffectContext, async () => {
        approvalSnapshot = await persistApprovalSnapshot(
          projectId,
          (effectiveResult.summary as unknown as ProjectValidatorSummarySnapshot) || null,
          rollup,
          {
            runId: currentRunId,
            triggerEntity,
            createdBy: triggeredByUserId ?? null,
            findingIds: effectiveResult.findings
              .filter((finding) => finding.status === 'open')
              .map((finding) => finding.id),
          },
        );
      });

      // Phase 10: Execute operator graph actions from approval decision
      // Run after snapshot persists so executeApprovalActions can use the fresh snapshot.
      // Non-blocking: action execution failure must not fail the validation run.
      await runValidationSideEffect('executeApprovalActions', sideEffectContext, async () => {
        const actionResult = await executeApprovalActions({
          projectId,
          organizationId: project.organization_id,
          // Pass snapshot directly to avoid a redundant DB query
          snapshot: approvalSnapshot,
        });

        if (actionResult.errors.length > 0) {
          console.warn('[persistValidationRun] approval action engine completed with errors', {
            projectId,
            runId: currentRunId,
            errors: actionResult.errors,
          });
        } else {
          console.info('[persistValidationRun] approval actions executed', {
            projectId,
            runId: currentRunId,
            approval_status: actionResult.approval_status,
            tasks_created: actionResult.tasks_created,
            tasks_updated: actionResult.tasks_updated,
          });
        }
      });
    }

    return {
      runId: currentRunId,
      effectiveResult,
      persistedFindings: effectivePersistedFindings,
      publication: { status: outcome.status, downstream },
    };
  } catch (error) {
    if (runId) {
      await markRunFailed(runId);
    }

    console.error('[persistValidationRun] persistence failed', {
      projectId,
      runId,
      triggerSource,
      error,
    });

    throw error;
  }
}
