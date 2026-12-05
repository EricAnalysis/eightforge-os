import {
  ValidationInputsChangedError,
  completionRefusal,
} from '@/lib/validator/validationInputsFence';
import type { ProjectTruthAuthorityMetadata } from '@/lib/canonical/authority/canonicalExecutionContext';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { observeDeploymentIdentity } from '@/lib/server/deploymentIdentity';
import { validatorRuleCatalogueFingerprint } from '@/lib/validator/ruleCatalogueFingerprint';
import { logActivityEvent } from '@/lib/server/activity/logActivityEvent';
import { validationAttemptFailureRecord } from '@/lib/validator/latestValidationAttempt';
import {
  applySystemDisposition,
  clearSystemDisposition,
  systemDispositionOf,
} from '@/lib/server/decisionSystemDisposition';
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
import { buildValidationSummary } from '@/lib/validator/shared';
import { buildValidationFindingOperationalRollup } from '@/lib/validator/validationFindingOperationalRollup';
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

export const RULE_VERSION = '1.0.0';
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

export type PersistValidationRunResult = {
  readonly runId: string;
  readonly effectiveResult: ValidatorResult;
  readonly persistedFindings: readonly PersistedValidationFinding[];
};

type ExistingOpenFindingRow = ValidationFinding & { id: string };



type ProjectValidationActivityContext = {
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
  status: string;
  severity: string | null;
  details: Record<string, unknown> | null;
  assigned_to?: string | null;
  assigned_at?: string | null;
  due_at?: string | null;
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

async function insertFindingEvidence(
  findingId: string,
  evidence: readonly ValidationEvidence[],
): Promise<void> {
  if (evidence.length === 0) {
    return;
  }

  const admin = requireAdminClient();
  const { error } = await admin
    .from('project_validation_evidence')
    .insert(buildEvidenceInserts(findingId, evidence));

  if (error) {
    throw new Error(`Failed to persist validation evidence for finding ${findingId}: ${error.message}`);
  }
}

async function replaceFindingEvidence(
  findingId: string,
  evidence: readonly ValidationEvidence[],
): Promise<void> {
  const admin = requireAdminClient();

  const { error: deleteError } = await admin
    .from('project_validation_evidence')
    .delete()
    .eq('finding_id', findingId);

  if (deleteError) {
    throw new Error(`Failed to clear validation evidence for finding ${findingId}: ${deleteError.message}`);
  }

  await insertFindingEvidence(findingId, evidence);
}

async function persistFinding(params: {
  runId: string;
  projectId: string;
  finding: PersistableValidationFinding;
  existingOpenFindingId?: string;
}): Promise<string> {
  const admin = requireAdminClient();
  const now = new Date().toISOString();

  if (params.existingOpenFindingId) {
    const { error } = await admin
      .from('project_validation_findings')
      .update({
        run_id: params.runId,
        category: params.finding.category,
        severity: params.finding.severity,
        field: params.finding.field,
        expected: params.finding.expected,
        actual: params.finding.actual,
        variance: params.finding.variance,
        variance_unit: params.finding.variance_unit,
        blocked_reason: params.finding.blocked_reason,
        decision_eligible: params.finding.decision_eligible,
        action_eligible: params.finding.action_eligible,
        updated_at: now,
      })
      .eq('id', params.existingOpenFindingId);

    if (error) {
      throw new Error(`Failed to update validation finding ${params.existingOpenFindingId}: ${error.message}`);
    }

    await replaceFindingEvidence(
      params.existingOpenFindingId,
      params.finding.evidence ?? [],
    );

    return params.existingOpenFindingId;
  }

  const { data, error } = await admin
    .from('project_validation_findings')
    .insert({
      run_id: params.runId,
      project_id: params.projectId,
      rule_id: params.finding.rule_id,
      check_key: params.finding.check_key,
      category: params.finding.category,
      severity: params.finding.severity,
      status: params.finding.status,
      subject_type: params.finding.subject_type,
      subject_id: params.finding.subject_id,
      field: params.finding.field,
      expected: params.finding.expected,
      actual: params.finding.actual,
      variance: params.finding.variance,
      variance_unit: params.finding.variance_unit,
      blocked_reason: params.finding.blocked_reason,
      decision_eligible: params.finding.decision_eligible,
      action_eligible: params.finding.action_eligible,
      linked_decision_id: params.finding.linked_decision_id,
      linked_action_id: params.finding.linked_action_id,
      resolved_by_user_id: params.finding.resolved_by_user_id,
      resolved_at: params.finding.resolved_at,
    })
    .select('id')
    .single();

  if (error || !data?.id) {
    throw new Error(`Failed to insert validation finding ${params.finding.check_key}: ${error?.message ?? 'unknown error'}`);
  }

  await insertFindingEvidence(data.id, params.finding.evidence ?? []);

  return data.id;
}

async function markStaleOpenFindingsResolved(params: {
  project: ProjectValidationActivityContext;
  projectId: string;
  currentOpenCheckKeys: Set<string>;
  initiatedByUserId?: string;
  runId: string;
  triggerSource: ValidationTriggerSource;
}) {
  const admin = requireAdminClient();
  const existingOpenFindings = await loadAllExistingOpenFindings(params.projectId);
  const staleFindingIds = existingOpenFindings
    .filter((finding) => !params.currentOpenCheckKeys.has(finding.check_key))
    .map((finding) => finding.id);

  if (staleFindingIds.length === 0) return;

  const now = new Date().toISOString();
  const { data: transitionedRows, error } = await admin
    .from('project_validation_findings')
    .update({
      status: 'resolved',
      // Not observed in this run. No person resolved it, so no person is
      // recorded: absence is not operator clearance, and the finding reopens
      // if it is detected again.
      resolved_by_user_id: null,
      resolved_at: now,
      updated_at: now,
    })
    .in('id', staleFindingIds)
    .eq('status', 'open')
    .select('id');

  if (error) {
    throw new Error(`Failed to resolve stale validation findings for ${params.projectId}: ${error.message}`);
  }

  const transitionedIds = new Set(
    ((transitionedRows ?? []) as Array<{ id: string }>).map((row) => row.id),
  );
  for (const finding of existingOpenFindings.filter((row) => transitionedIds.has(row.id))) {
    const activityResult = await emitValidationFindingLifecycleActivity({
      organizationId: params.project.organization_id,
      projectId: params.projectId,
      findingId: finding.id,
      previousFinding: finding,
      currentFinding: {
        ...finding,
        status: 'resolved',
        resolved_by_user_id: null,
        resolved_at: now,
        updated_at: now,
      },
      runId: params.runId,
      triggerSource: params.triggerSource,
      closureKind: 'not_observed',
      initiatedByUserId: params.initiatedByUserId,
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

function emittedContractIssueIds(result: ValidatorResult): Set<string> {
  const context = asRecord(result.summary.contract_validation_context);
  const traceSummary = asRecord(asRecord(context?.analysis)?.trace_summary);
  const emitted = Array.isArray(traceSummary?.emitted_issue_ids) ? traceSummary.emitted_issue_ids : [];
  return new Set(emitted.map((id) => asString(id)).filter((id): id is string => id != null));
}

/**
 * Records what this run found about contract decisions whose issue the analysis
 * suppressed or raised again. A run never resolves or dismisses a decision and
 * never records a person as having done so (lib/server/decisionSystemDisposition).
 */
async function reconcileSuppressedContractDecisions(params: {
  project: ProjectValidationActivityContext;
  projectId: string;
  result: ValidatorResult;
  runId: string;
  initiatedByUserId?: string;
}): Promise<void> {
  const { documentId, suppressedIssues } = suppressedContractIssuesFromResult(params.result);
  if (!documentId) return;
  const emitted = emittedContractIssueIds(params.result);
  const relevantIssues = suppressedIssues.filter((issue) =>
    decisionTypeForSuppressedIssue(issue.issue_id) != null && !emitted.has(issue.issue_id),
  );
  if (relevantIssues.length === 0 && emitted.size === 0) return;

  const admin = requireAdminClient();
  const { data, error } = await admin
    .from('decisions')
    .select('id, organization_id, project_id, document_id, decision_type, status, severity, details, assigned_to, assigned_at, due_at')
    .eq('organization_id', params.project.organization_id)
    .eq('project_id', params.projectId)
    .eq('document_id', documentId)
    .in('status', [...ACTIVE_CONTRACT_DECISION_STATUSES, 'suppressed']);

  if (error) {
    throw new Error(`Failed to load contract intelligence decisions for ${documentId}: ${error.message}`);
  }

  const decisions = (data ?? []) as ExistingContractDecisionRow[];
  const context = { admin, runId: params.runId, initiatedByUserId: params.initiatedByUserId ?? null };
  const handled = new Set<string>();

  // Raised again: bring back what an earlier run suppressed or annotated.
  for (const decision of decisions) {
    if (systemDispositionOf(decision.details)?.kind !== 'issue_suppressed') continue;
    const issueId = [...emitted].find((id) => contractDecisionMatchesSuppressedIssue(decision, { issue_id: id, reason: '' }));
    if (!issueId) continue;
    handled.add(decision.id);
    try {
      await clearSystemDisposition({ ...context, decision });
    } catch (err) {
      console.error('[reconcileSuppressedContractDecisions] failed to reactivate decision', {
        decisionId: decision.id,
        issueId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  for (const issue of relevantIssues) {
    const decision = decisions.find((row) =>
      !handled.has(row.id)
      && row.status !== 'suppressed'
      && contractDecisionMatchesSuppressedIssue(row, issue),
    );
    if (!decision) continue;
    handled.add(decision.id);

    try {
      const { data: openFindings, error: findingError } = await admin
        .from('project_validation_findings')
        .select('id')
        .eq('project_id', params.projectId)
        .eq('linked_decision_id', decision.id)
        .eq('status', 'open');
      if (findingError) throw new Error(findingError.message);

      await applySystemDisposition({
        ...context,
        decision,
        kind: 'issue_suppressed',
        reason: issue.reason,
        awaitingHuman:
          decision.status !== 'open'
          || decision.assigned_to != null
          || decision.assigned_at != null
          || decision.due_at != null
          || (openFindings ?? []).length > 0,
      });
    } catch (err) {
      console.error('[reconcileSuppressedContractDecisions] failed to record suppression', {
        decisionId: decision.id,
        issueId: issue.issue_id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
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
  initiatedByUserId: string | undefined;
  runId: string;
}) {
  const normalized = normalizeValidationFinding(params.finding);
  const result = await logActivityEvent({
    organization_id: params.project.organization_id,
    project_id: params.project.id,
    entity_type: 'project_validation_finding',
    entity_id: params.findingId,
    event_type: 'validation_finding_generated',
    // Deterministic output: whoever started the run did not make it.
    changed_by: null,
    old_value: null,
    new_value: {
      ...(params.initiatedByUserId ? { initiated_by_user_id: params.initiatedByUserId } : {}),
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
    total_billed:
      params.result.summary.total_billed
      ?? params.result.exposure?.total_billed_amount
      ?? null,
    contractDocumentId: params.result.summary.contract_document_id ?? null,
    contractValidationContext:
      (params.result.summary.contract_validation_context as never) ?? null,
    validationPhase: params.result.summary.validation_phase ?? null,
    sourceIdentity: params.result.summary.source_identity ?? null,
    evidenceSet: params.result.summary.evidence_set ?? null,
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

/**
 * V1-R1: the worker of an admitted precedence run lost ownership (its lease
 * expired and admission retired the run, or another owner holds it). It must
 * stop without writing further results.
 */
export class ValidationOwnershipLostError extends Error {
  constructor(runId: string, phase: string) {
    super(`Validation run ${runId} is no longer owned by this worker (${phase})`);
    this.name = 'ValidationOwnershipLostError';
  }
}

/** The ownership of an admitted precedence run, as claimed by its worker. */
export type AdmittedValidationOwnership = { runId: string; leaseToken: string };

/** Renew the lease before a write phase; throws when ownership is gone. */
export async function renewAdmittedValidationLease(
  projectId: string,
  ownership: AdmittedValidationOwnership,
  phase: string,
): Promise<void> {
  const { data, error } = await requireAdminClient().rpc('renew_precedence_validation_lease', {
    p_project_id: projectId, p_run_id: ownership.runId, p_lease_token: ownership.leaseToken,
  });
  if (error) throw new Error(`Failed to renew validation ownership: ${error.message}`);
  if (data !== true) throw new ValidationOwnershipLostError(ownership.runId, phase);
}

/**
 * End the worker's own admitted attempt. With no token (the reservation was
 * never claimed) only a pending reservation is ended. A retired attempt and
 * another owner's run are left as recorded.
 */
export async function failAdmittedValidationRun(
  projectId: string,
  runId: string,
  leaseToken: string | null,
): Promise<void> {
  const { error } = await requireAdminClient().rpc('fail_precedence_validation_run', {
    p_project_id: projectId, p_run_id: runId, p_lease_token: leaseToken,
  });
  if (error) {
    console.error('[persistValidationRun] failed to end the admitted validation attempt', { runId, error: error.message });
  }
}

/** Returns true when this call moved the run to failed. */
export async function markValidationRunFailed(runId: string, admitted = false): Promise<boolean> {
  const admin = requireAdminClient();
  // Only an unfinished run is failed: a run the database already completed
  // (e.g. a completion whose response was lost) stays complete.
  const update = admin.from('project_validation_runs')
    .update({
      status: 'failed',
      completed_at: new Date().toISOString(),
    })
    .eq('id', runId)
    .in('status', ['pending', 'running']);
  const { data, error } = await (admitted
    ? update.eq('precedence_admitted', true)
    : update).select('id');

  if (error) {
    console.error('[persistValidationRun] failed to mark run as failed', {
      runId,
      error: error.message,
    });
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

/**
 * Record why a run stopped without completing, on the run's own audit trail:
 * an existing `status_changed` event with a deterministic reason code
 * (lib/validator/latestValidationAttempt). Never throws.
 */
async function recordValidationAttemptFailure(
  project: ProjectValidationActivityContext,
  runId: string,
  error: unknown,
  changedBy: string | undefined,
): Promise<void> {
  try {
    const result = await logActivityEvent({
      organization_id: project.organization_id,
      project_id: project.id,
      entity_type: 'project_validation_run',
      entity_id: runId,
      event_type: 'status_changed',
      changed_by: null,
      old_value: { status: 'running' },
      new_value: {
        status: 'failed',
        ...(changedBy ? { initiated_by_user_id: changedBy } : {}),
        ...validationAttemptFailureRecord(error),
      },
    });
    if (!result.ok) {
      console.error('[persistValidationRun] failed to record the validation attempt failure', { runId, error: result.error });
    }
  } catch (recordError) {
    console.error('[persistValidationRun] failed to record the validation attempt failure', { runId, error: recordError });
  }
}

/**
 * V1 R-3: call a completion function. A 55000 refusal of stale or unfenced
 * inputs becomes ValidationInputsChangedError. Any other failure is retried
 * once: completion is idempotent at the same revision, so a retry after a lost
 * response returns the committed result instead of completing twice.
 */
async function completeRunBound<T>(
  projectId: string,
  runId: string,
  call: () => PromiseLike<{ data: T; error: { code?: unknown; message?: unknown; details?: unknown } | null }>,
): Promise<T> {
  let lastError = 'unknown error';
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const { data, error } = await call();
    if (!error) return data;
    const refusal = completionRefusal(error, projectId);
    if (refusal) throw refusal;
    lastError = typeof error.message === 'string' ? error.message : String(error.message);
    if (error.code === '55000') break;
  }
  throw new Error(`Failed to complete validation run ${runId}: ${lastError}`);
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
  admittedRunId?: string,
  /** V1-R1: the lease token the worker received when it claimed the admitted run. */
  admittedLeaseToken?: string,
  /**
   * V1 R-3: the authority-input revision the run's inputs were read at. Recorded
   * on the completed run before any approval action executes; absent means the
   * run is unfenced and its approval is not current.
   */
  inputsAuthorityRevision?: number | null,
): Promise<PersistValidationRunResult> {
  // V1 R-3: a run completes only bound to the revision its inputs were read
  // at. Without one it cannot complete, so nothing is written for it.
  if (typeof inputsAuthorityRevision !== 'number') {
    throw new ValidationInputsChangedError('inputs_unfenced', projectId);
  }
  const boundRevision = inputsAuthorityRevision;
  const findings = persistableFindingsForResult(result);
  const persistedFindings: PersistableValidationFinding[] = [];
  let runId: string | null = null;
  let activityProject: ProjectValidationActivityContext | null = null;

  try {
    const project = await loadProjectValidationActivityContext(projectId);
    activityProject = project;
    const previousCompletedRun = await loadPreviousCompletedRun(projectId);
    const previousFindings = previousCompletedRun
      ? await loadRunFindingIdentities(previousCompletedRun.id)
      : [];

    if (admittedRunId && !admittedLeaseToken) {
      throw new ValidationOwnershipLostError(admittedRunId, 'no lease token');
    }
    const ownership: AdmittedValidationOwnership | null = admittedRunId && admittedLeaseToken
      ? { runId: admittedRunId, leaseToken: admittedLeaseToken }
      : null;
    if (admittedRunId && ownership) {
      await renewAdmittedValidationLease(projectId, ownership, 'attach');
      const { data, error } = await requireAdminClient().from('project_validation_runs')
        .update({ rules_applied: result.rulesApplied })
        .eq('id', admittedRunId)
        .eq('project_id', projectId)
        .eq('precedence_admitted', true)
        .eq('triggered_by', 'relationship_change')
        .eq('inputs_snapshot_hash', inputsSnapshotHash)
        .eq('status', 'running')
        .eq('lease_token', ownership.leaseToken)
        .select('id')
        .maybeSingle();
      if (error || !data) throw new Error('Failed to attach the admitted validation run');
      runId = admittedRunId;
    } else {
      runId = await insertRunRow({
        projectId,
        triggerSource,
        triggeredByUserId,
        rulesApplied: result.rulesApplied,
        inputsSnapshotHash: inputsSnapshotHash ?? null,
      });
    }

    const existingOpenFindings = await loadExistingOpenFindings(
      projectId,
      findings.map((finding) => finding.check_key),
    );
    const historicalResolvedFindings = await loadHistoricalResolvedFindings(
      projectId,
      findings.map((finding) => finding.check_key),
    );

    for (const finding of findings) {
      const matchingResolvedFinding = clearedRecurrenceOf({
        projectId,
        finding,
        history: historicalResolvedFindings,
      });
      if (matchingResolvedFinding) {
        continue;
      }

      const existingOpenFinding =
        finding.status === 'open'
          ? existingOpenFindings.get(finding.check_key)
          : undefined;
      const existingOpenFindingId = existingOpenFinding?.id;

      const persistedFindingId = await persistFinding({
        runId,
        projectId,
        finding,
        existingOpenFindingId,
      });

      if (finding.status === 'open') {
        existingOpenFindings.set(finding.check_key, {
          ...finding,
          id: persistedFindingId,
        });

        if (!existingOpenFindingId) {
          await createValidationFindingGeneratedActivityEvent({
            project,
            findingId: persistedFindingId,
            finding,
            initiatedByUserId: triggeredByUserId,
            runId,
          });
        }

        if (existingOpenFinding) {
          const activityResult = await emitValidationFindingLifecycleActivity({
            organizationId: project.organization_id,
            projectId,
            findingId: persistedFindingId,
            initiatedByUserId: triggeredByUserId,
            runId,
            previousFinding: existingOpenFinding,
            currentFinding: finding,
          });
          if (!activityResult.ok) {
            console.error('[persistValidationRun] failed to log validation finding lifecycle event', {
              projectId,
              findingId: persistedFindingId,
              error: activityResult.error,
            });
          }
        }
      }

      persistedFindings.push({
        ...finding,
        id: persistedFindingId,
      });
    }

    const effectivePersistedFindings = buildEffectivePersistedFindings({
      findings: persistedFindings,
      suppressedFindingIds: new Set<string>(),
      executionItemIdsBySourceKey: new Map<string, string>(),
    });
    const effectiveResult = buildEffectiveValidatorResult({
      result,
      findings: effectivePersistedFindings,
      triggerSource,
    });
    const currentOpenCheckKeys = new Set(
      effectivePersistedFindings
        .filter((finding) => finding.status === 'open')
        .map((finding) => finding.check_key),
    );
    const findingSummary = summarizeFindings(effectivePersistedFindings);
    const findingDiff = diffFindings({
      currentFindings: effectivePersistedFindings,
      previousFindings,
    });

    if (ownership) await renewAdmittedValidationLease(projectId, ownership, 'resolve stale findings');
    await markStaleOpenFindingsResolved({
      project,
      projectId,
      currentOpenCheckKeys,
      initiatedByUserId: triggeredByUserId,
      runId,
      triggerSource,
    });
    await reconcileSuppressedContractDecisions({
      project,
      projectId,
      result: effectiveResult,
      runId,
      initiatedByUserId: triggeredByUserId,
    });

    // V1 R-3: completion, the bound inputs revision and the project validation
    // state are one database transaction, under the project row lock the input
    // writers bump through. It refuses (55000) if the revision moved since the
    // inputs were read, and then nothing is published. V1-R1: for an admitted
    // run it is also fenced on ownership; a worker that lost ownership
    // publishes nothing, and nothing below (Decisions, Execution, approvals,
    // events) runs for it.
    const validationSummary = buildPersistedValidationSummary(effectiveResult.summary, authorityMetadata);
    if (ownership) {
      const data = await completeRunBound(projectId, runId, () => requireAdminClient().rpc('complete_precedence_validation_run', {
        p_project_id: projectId,
        p_run_id: ownership.runId,
        p_lease_token: ownership.leaseToken,
        p_validation_status: effectiveResult.status,
        p_validation_summary: validationSummary,
        p_counts: findingSummary,
        p_inputs_authority_revision: boundRevision,
      }));
      if (data !== true) throw new ValidationOwnershipLostError(ownership.runId, 'completion');
    } else {
      const completedRun = runId;
      await completeRunBound(projectId, completedRun, () => requireAdminClient().rpc('complete_validation_run_bound', {
        p_project_id: projectId,
        p_run_id: completedRun,
        p_inputs_authority_revision: boundRevision,
        p_validation_status: effectiveResult.status,
        p_validation_summary: validationSummary,
        p_counts: findingSummary,
      }));
    }

    const completedRunId = runId;
    const sideEffectContext = { projectId, runId: completedRunId };

    await runValidationSideEffect('syncExecutionItems', sideEffectContext, async () => {
      const executionItemSync = await syncExecutionItems({
        admin: requireAdminClient(),
        projectId,
        organizationId: project.organization_id,
        runId: completedRunId,
        actorId: triggeredByUserId,
        findings: persistedFindings,
      });

      if (executionItemSync.executionItemIdsBySourceKey.size === 0) return;

      const linkedFindings = applyExecutionItemLinksToFindings({
        findings: persistedFindings,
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

    await runValidationSideEffect('syncValidatorDecisions', sideEffectContext, async () => {
      await syncValidatorDecisions({
        admin: requireAdminClient(),
        projectId,
        organizationId: project.organization_id,
        projectContext: {
          label: project.name ?? project.code ?? project.id,
          project_id: project.id,
          project_code: project.code ?? null,
        },
        runId: completedRunId,
        result: effectiveResult,
        findings: effectivePersistedFindings,
      });
    });

    await runValidationSideEffect('createValidationRunActivityEvent', sideEffectContext, async () => {
      await createValidationRunActivityEvent({
        project,
        runId: completedRunId,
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
          runId: completedRunId,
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
          runId: completedRunId,
          errors: actionResult.errors,
        });
      } else {
        console.info('[persistValidationRun] approval actions executed', {
          projectId,
          runId: completedRunId,
          approval_status: actionResult.approval_status,
          tasks_created: actionResult.tasks_created,
          tasks_updated: actionResult.tasks_updated,
        });
      }
    });
      // Never throw — action execution is a side effect, not part of validation correctness
    return {
      runId,
      effectiveResult,
      persistedFindings: effectivePersistedFindings,
    };
  } catch (error) {
    // Founder decision 2026-12-01: the latest attempt drives the Validator, so
    // the reason a run stopped is recorded on the run's audit trail. An
    // ordinary run is recorded only when this call actually failed it (a run
    // the database already completed stays complete and gets no event). An
    // admitted run fails through its owner; only a database refusal, which is
    // definitive, is recorded for it here.
    const failedHere = runId && !admittedRunId ? await markValidationRunFailed(runId) : false;
    const refusedAdmitted = Boolean(runId && admittedRunId && error instanceof ValidationInputsChangedError);
    if (runId && activityProject && (failedHere || refusedAdmitted)) {
      await recordValidationAttemptFailure(activityProject, runId, error, triggeredByUserId);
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
