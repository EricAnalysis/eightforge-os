import { randomUUID } from 'node:crypto';

import type { ProjectTruthAuthorityMetadata } from '@/lib/canonical/authority/canonicalExecutionContext';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { observeDeploymentIdentity } from '@/lib/server/deploymentIdentity';
import { validatorRuleCatalogueFingerprint } from '@/lib/validator/ruleCatalogueFingerprint';
import { logActivityEvent } from '@/lib/server/activity/logActivityEvent';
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
import { emitValidationFindingLifecycleActivity } from '@/lib/validator/validationFindingActivity';
import type { ValidationTriggerEntity } from '@/lib/validator/validationTriggerAttribution';
import type { ProjectValidatorSummarySnapshot } from '@/lib/projectOverview';
import { syncValidatorDecisions } from '@/lib/validator/validatorDecisionSync';
import { partitionAbsentFindings, ruleCoverageFromRulesApplied } from '@/lib/validator/ruleCoverage';
import { buildValidationSummary } from '@/lib/validator/shared';
import { buildValidationFindingOperationalRollup } from '@/lib/validator/validationFindingOperationalRollup';
import {
  VALIDATION_PUBLICATION_MAX_ATTEMPTS,
  ValidationPublicationRefusedError,
  isStaleReadError,
  loadLatestPublishedRunId,
  loadValidationDownstreamStatus,
  markValidationInputsRead,
  publishValidationRun,
  recordValidationDownstreamOutcome,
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
const EXISTING_FINDING_CHECK_KEY_BATCH_SIZE = 25;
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
   */
  readonly status: 'complete' | 'failed' | 'superseded';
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
  const { data, error } = await admin
    .from('project_validation_findings')
    .select('check_key, rule_id, subject_id, status')
    .eq('run_id', runId);

  if (error) {
    throw new Error(`Failed to load validation findings for run ${runId}: ${error.message}`);
  }

  return (data ?? []) as HistoricalFindingIdentityRow[];
}

async function loadExistingOpenFindings(
  projectId: string,
  checkKeys: readonly string[],
): Promise<Map<string, ExistingOpenFindingRow>> {
  if (checkKeys.length === 0) {
    return new Map<string, ExistingOpenFindingRow>();
  }

  const admin = requireAdminClient();
  const findingsByCheckKey = new Map<string, ExistingOpenFindingRow>();
  const uniqueCheckKeys = Array.from(new Set(checkKeys));

  for (let index = 0; index < uniqueCheckKeys.length; index += EXISTING_FINDING_CHECK_KEY_BATCH_SIZE) {
    const batch = uniqueCheckKeys.slice(index, index + EXISTING_FINDING_CHECK_KEY_BATCH_SIZE);
    const { data, error } = await admin
      .from('project_validation_findings')
      .select('*')
      .eq('project_id', projectId)
      .eq('status', 'open')
      .in('check_key', batch)
      .order('updated_at', { ascending: false });

    if (error) {
      throw new Error(`Failed to load existing validation findings: ${error.message}`);
    }

    for (const row of (data ?? []) as ExistingOpenFindingRow[]) {
      if (!findingsByCheckKey.has(row.check_key)) {
        findingsByCheckKey.set(row.check_key, row);
      }
    }
  }

  return findingsByCheckKey;
}


async function loadAllExistingOpenFindings(
  projectId: string,
): Promise<ExistingOpenFindingRow[]> {
  const admin = requireAdminClient();
  const { data, error } = await admin
    .from('project_validation_findings')
    .select('*')
    .eq('project_id', projectId)
    .eq('status', 'open');

  if (error) {
    throw new Error(`Failed to load open validation findings for ${projectId}: ${error.message}`);
  }

  return (data ?? []) as ExistingOpenFindingRow[];
}

type PublicationPlan = {
  readPublicationRunId: string | null;
  items: ValidationPublicationItem[];
  /** Aligned with items, by index. */
  persistedFindings: PersistableValidationFinding[];
  /** The open finding each item carries (read from the database or earlier in this run). */
  previousByOrdinal: Map<number, ExistingOpenFindingRow | undefined>;
  priorOpenById: Map<string, ExistingOpenFindingRow>;
  effectivePersistedFindings: PersistableValidationFinding[];
  effectiveResult: ValidatorResult;
  resolveFindingIds: string[];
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
  projectId: string;
  findings: readonly PersistableValidationFinding[];
  result: ValidatorResult;
  triggerSource: ValidationTriggerSource;
  runId: string;
}): Promise<PublicationPlan> {
  const admin = requireAdminClient();
  const readPublicationRunId = await loadLatestPublishedRunId(admin, params.projectId);
  const checkKeys = params.findings.map((finding) => finding.check_key);
  const existingOpenFindings = await loadExistingOpenFindings(params.projectId, checkKeys);
  const historicalResolvedFindings = await loadHistoricalResolvedFindings(params.projectId, checkKeys);
  const priorOpen = await loadAllExistingOpenFindings(params.projectId);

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
  const effectiveResult = buildEffectiveValidatorResult({
    result: params.result,
    findings: effectivePersistedFindings,
    triggerSource: params.triggerSource,
  });
  const currentOpenCheckKeys = new Set(
    effectivePersistedFindings
      .filter((finding) => finding.status === 'open')
      .map((finding) => finding.check_key),
  );
  const coverage = ruleCoverageFromRulesApplied(params.result.rulesApplied);
  const absent = partitionAbsentFindings({ priorOpen, currentOpenCheckKeys, coverage });
  if (absent.held.length > 0) {
    console.info('[persistValidationRun] unevaluated findings held open (skipped, failed or unmapped producers)', {
      projectId: params.projectId,
      runId: params.runId,
      held: absent.held.map((finding) => finding.check_key),
      failedPacks: [...coverage.failed],
    });
  }

  return {
    readPublicationRunId,
    items,
    persistedFindings,
    previousByOrdinal,
    priorOpenById: new Map(priorOpen.map((finding) => [finding.id, finding])),
    effectivePersistedFindings,
    effectiveResult,
    resolveFindingIds: absent.resolvable.map((finding) => finding.id),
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
      !closedDecisionIds.has(row.id) && contractDecisionMatchesSuppressedIssue(row, issue),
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

async function createValidationRunActivityEvent(params: {
  project: ProjectValidationActivityContext;
  runId: string;
  triggerSource: ValidationTriggerSource;
  triggeredByUserId?: string;
  result: ValidatorResult;
  findingSummary: ReturnType<typeof summarizeFindings>;
  findingDiff: ValidationFindingDiff;
}): Promise<void> {
  const actorType = params.triggerSource === 'manual' ? 'user' : 'system';
  const activityResult = await logActivityEvent({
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
  });

  if (!activityResult.ok) {
    throw new Error(`Failed to create validation activity event: ${activityResult.error}`);
  }
}

async function createValidationFindingGeneratedActivityEvent(params: {
  project: ProjectValidationActivityContext;
  findingId: string;
  finding: PersistableValidationFinding;
  changedBy: string | undefined;
  runId: string;
}) {
  const normalized = normalizeValidationFinding(params.finding);
  const result = await logActivityEvent({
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
  });

  if (!result.ok) {
    console.error('[persistValidationRun] failed to log validation finding event', {
      projectId: params.project.id,
      findingId: params.findingId,
      error: result.error,
    });
  }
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
  // and a run the database refused as superseded is already failed.
  const { error } = await admin
    .from('project_validation_runs')
    .update({
      status: 'failed',
      completed_at: new Date().toISOString(),
    })
    .eq('id', runId)
    .eq('status', 'running');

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

const HELD_FINDING_PAGE_SIZE = 1000;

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
  for (let offset = 0; ; offset += HELD_FINDING_PAGE_SIZE) {
    const { data, error } = await admin
      .from('project_validation_findings')
      .select('id, linked_decision_id, linked_action_id')
      .eq('project_id', projectId)
      .eq('status', 'open')
      .neq('run_id', runId)
      .order('id', { ascending: true })
      .range(offset, offset + HELD_FINDING_PAGE_SIZE - 1);
    if (error) {
      throw new Error(`Failed to load held validation findings for ${projectId}: ${error.message}`);
    }
    const rows = (data ?? []) as Array<{ linked_decision_id: string | null; linked_action_id: string | null }>;
    for (const row of rows) {
      if (row.linked_action_id) executionItemIds.add(row.linked_action_id);
      if (row.linked_decision_id) decisionIds.add(row.linked_decision_id);
    }
    if (rows.length < HELD_FINDING_PAGE_SIZE) break;
  }
  return { executionItemIds, decisionIds };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Post-commit synchronization of a published validation run: suppressed
 * contract decision closure, execution items (and their finding links) and
 * validator decisions. Each is an existing idempotent reconciliation against
 * the published findings, so the same function serves the publishing request
 * and the recovery path (lib/validator/validationDownstreamRecovery.ts).
 *
 * Runs only after the publication committed. Its outcome is recorded on the
 * publication ledger; a failure is reported as failed, never as complete.
 * It stops when a newer publication has superseded this one.
 */
export async function runValidationDownstream(params: {
  projectId: string;
  project: ProjectValidationActivityContext;
  runId: string;
  actorId?: string;
  effectiveResult: ValidatorResult;
  findings: readonly PersistableValidationFinding[];
}): Promise<ValidationDownstreamOutcome> {
  const admin = requireAdminClient();
  const context = { projectId: params.projectId, runId: params.runId };
  const errors: string[] = [];
  let superseded = false;

  const step = async (name: string, action: () => Promise<void>): Promise<boolean> => {
    if (superseded) return false;
    try {
      if ((await loadValidationDownstreamStatus(admin, params.runId)) === 'superseded') {
        superseded = true;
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

  if (superseded) return { status: 'superseded', errors };

  const outcome = errors.length === 0 ? 'complete' : 'failed';
  try {
    const recorded = await recordValidationDownstreamOutcome(admin, {
      runId: params.runId,
      outcome,
      error: errors.length > 0 ? errors.join('; ') : null,
    });
    if (recorded === 'superseded') return { status: 'superseded', errors };
  } catch (error) {
    // The ledger still reads 'pending', which recovery treats as unfinished.
    logValidationSideEffectFailure('recordValidationDownstreamOutcome', context, error);
    return { status: 'failed', errors: [...errors, `recordValidationDownstreamOutcome: ${errorMessage(error)}`] };
  }
  if (outcome === 'failed') {
    console.error('[persistValidationRun] downstream synchronization incomplete; recorded for recovery', {
      ...context,
      errors,
    });
  }
  return { status: outcome, errors };
}

async function emitPublicationActivity(params: {
  project: ProjectValidationActivityContext;
  projectId: string;
  runId: string;
  triggerSource: ValidationTriggerSource;
  triggeredByUserId?: string;
  plan: PublicationPlan;
  outcome: Extract<ValidationPublicationOutcome, { status: 'published' }>;
}): Promise<void> {
  const { plan } = params;
  for (const item of plan.items) {
    const finding = plan.persistedFindings[item.ordinal]!;
    if (finding.status !== 'open') continue;
    const previous = plan.previousByOrdinal.get(item.ordinal);
    if (!previous) {
      await createValidationFindingGeneratedActivityEvent({
        project: params.project,
        findingId: finding.id,
        finding,
        changedBy: params.triggeredByUserId,
        runId: params.runId,
      });
      continue;
    }
    const activityResult = await emitValidationFindingLifecycleActivity({
      organizationId: params.project.organization_id,
      projectId: params.projectId,
      findingId: finding.id,
      changedBy: params.triggeredByUserId,
      runId: params.runId,
      previousFinding: previous,
      currentFinding: finding,
    });
    if (!activityResult.ok) {
      console.error('[persistValidationRun] failed to log validation finding lifecycle event', {
        projectId: params.projectId,
        findingId: finding.id,
        error: activityResult.error,
      });
    }
  }

  // Exactly the findings the publication resolved: none a person resolved
  // meanwhile, none already resolved, none the run carried.
  const resolvedAt = params.outcome.decidedAt || new Date().toISOString();
  for (const findingId of params.outcome.resolved) {
    const finding = plan.priorOpenById.get(findingId);
    if (!finding) continue;
    const activityResult = await emitValidationFindingLifecycleActivity({
      organizationId: params.project.organization_id,
      projectId: params.projectId,
      findingId: finding.id,
      previousFinding: finding,
      currentFinding: {
        ...finding,
        status: 'resolved',
        resolved_by_user_id: null,
        resolved_at: resolvedAt,
        updated_at: resolvedAt,
      },
      runId: params.runId,
      triggerSource: params.triggerSource,
      closureKind: 'not_observed',
    });
    if (!activityResult.ok) {
      console.error('[persistValidationRun] failed to log validation finding lifecycle event', {
        projectId: params.projectId,
        findingId: finding.id,
        error: activityResult.error,
      });
    }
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
   * When the attempt began reading its inputs (database clock, from
   * markValidationInputsRead before the inputs were loaded). It orders
   * publications: an attempt that read before an already published one is
   * refused as superseded. Without it the read is marked here, which orders
   * the attempt no earlier than its persistence.
   */
  publication: { inputsReadAt?: string | null } = {},
): Promise<PersistValidationRunResult> {
  const findings = persistableFindingsForResult(result);
  let runId: string | null = null;

  try {
    const admin = requireAdminClient();
    const project = await loadProjectValidationActivityContext(projectId);
    const inputsReadAt = publication.inputsReadAt
      ?? await markValidationInputsRead(admin, { organizationId: project.organization_id, projectId });
    const previousCompletedRun = await loadPreviousCompletedRun(projectId);
    const previousFindings = previousCompletedRun
      ? await loadRunFindingIdentities(previousCompletedRun.id)
      : [];

    runId = await insertRunRow({
      projectId,
      triggerSource,
      triggeredByUserId,
      rulesApplied: result.rulesApplied,
      inputsSnapshotHash: inputsSnapshotHash ?? null,
    });
    const currentRunId = runId;

    // One atomic publication. A stale read (another publication committed
    // after this attempt read the findings, or a person changed one it
    // carries) is re-planned from a fresh read, a bounded number of times.
    let plan: PublicationPlan | null = null;
    let outcome: ValidationPublicationOutcome | null = null;
    for (let attempt = 1; outcome === null; attempt += 1) {
      plan = await buildPublicationPlan({ projectId, findings, result, triggerSource, runId: currentRunId });
      try {
        outcome = await publishValidationRun(admin, {
          organizationId: project.organization_id,
          projectId,
          runId: currentRunId,
          inputsReadAt,
          readPublicationRunId: plan.readPublicationRunId,
          rulesApplied: result.rulesApplied,
          validationStatus: plan.effectiveResult.status,
          validationSummary: buildPersistedValidationSummary(plan.effectiveResult.summary, authorityMetadata),
          counts: summarizeFindings(plan.effectivePersistedFindings),
          items: plan.items,
          resolveFindingIds: plan.resolveFindingIds,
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

    const effectivePersistedFindings = plan.effectivePersistedFindings;
    const effectiveResult = plan.effectiveResult;
    const sideEffectContext = { projectId, runId: currentRunId };
    const published = outcome.status === 'published';

    // Activity describes what this publication changed. An exact replay
    // changed nothing, so it records nothing again.
    if (outcome.status === 'published') {
      const publishedOutcome = outcome;
      const publishedPlan = plan;
      await runValidationSideEffect('publicationActivity', sideEffectContext, async () => {
        await emitPublicationActivity({
          project,
          projectId,
          runId: currentRunId,
          triggerSource,
          triggeredByUserId,
          plan: publishedPlan,
          outcome: publishedOutcome,
        });
      });
    }

    const downstream = await runValidationDownstream({
      projectId,
      project,
      runId: currentRunId,
      actorId: triggeredByUserId,
      effectiveResult,
      findings: plan.persistedFindings,
    });

    if (published) {
      const findingSummary = summarizeFindings(effectivePersistedFindings);
      const findingDiff = diffFindings({
        currentFindings: effectivePersistedFindings,
        previousFindings,
      });
      await runValidationSideEffect('createValidationRunActivityEvent', sideEffectContext, async () => {
        await createValidationRunActivityEvent({
          project,
          runId: currentRunId,
          triggerSource,
          triggeredByUserId,
          result: effectiveResult,
          findingSummary,
          findingDiff,
        });
      });

      // Persist approval snapshot for audit trail (Phase 6).
      // Approval truth is finding-derived; execution items remain workflow metadata.
      const rollup = buildValidationFindingOperationalRollup({
        projectId,
        validationStatus: effectiveResult.status,
        findings: effectivePersistedFindings,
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
            findingIds: effectivePersistedFindings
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
