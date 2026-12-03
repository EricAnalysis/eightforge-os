/**
 * lib/server/truthEngine.ts
 *
 * Query-to-truth engine.
 * Takes a typed query (invoice, rate_code, project, contract) and returns validated truth
 * instead of raw rows. Reuses validator findings, decision context, and approval
 * snapshots as the authoritative source of record.
 */

import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { guardedA2ServingEnabled } from '@/lib/server/guardedA2FactRead';
import { readScopedProjectFacts } from '@/lib/server/governedScopedFactRead';
import { resolveActiveExtractionFacts, type ActiveExtractionFactRow } from '@/lib/extraction/activeFactConflicts';
import { resolveCanonicalProjectFacts } from '@/lib/projectFacts';
import {
  operatorApprovalLabel,
  approvalGateImpact,
  approvalNextAction,
  findingApprovalLabel,
  findingGateImpact,
  findingNextAction,
  type TruthValidationState,
  type OperatorApprovalLabel,
} from '@/lib/truthToAction';
import type { InvoiceApprovalSnapshot, ProjectApprovalSnapshot } from '@/lib/server/approvalSnapshots';
import { isHumanReviewedEvidenceNote } from '@/lib/validator/humanReviewedEvidence';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type TruthQueryType = 'invoice' | 'rate_code' | 'project' | 'contract';

/** A single piece of secondary evidence. IDs and raw keys are omitted. */
export type TruthEvidence = {
  kind: 'finding' | 'decision' | 'snapshot';
  label: string;
  detail: string;
};

/** The validated truth result for any query. */
export type TruthResult = {
  queryType: TruthQueryType;
  /** The human-readable form of the queried value (e.g. "Invoice 2026-003"). */
  queryLabel: string;
  /** The primary fact: what the system knows (e.g. "$42,500 billed"). */
  value: string;
  validationState: TruthValidationState;
  /** Operator-friendly approval label (Requires Verification, Needs Review, …). */
  approvalLabel: OperatorApprovalLabel;
  /** What this means for the approval gate. */
  gateImpact: string;
  /** What the operator should do next. */
  nextAction: string;
  /** Secondary evidence. Raw row values surfaced here only. */
  evidence: TruthEvidence[];
  /** Deep link to the validator surface for this project. */
  sourceHref: string | null;
};

// ---------------------------------------------------------------------------
// Internal DB row types
// ---------------------------------------------------------------------------

type FindingRow = {
  id: string;
  rule_id: string;
  severity: string;
  status: string;
  subject_type: string;
  subject_id: string;
  field: string | null;
  expected: string | null;
  actual: string | null;
  blocked_reason: string | null;
  decision_eligible: boolean;
  action_eligible: boolean;
  linked_decision_id: string | null;
  linked_action_id: string | null;
};

type ProjectValidationRow = {
  validation_status: string | null;
  validation_summary_json: unknown;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fmtCurrency(amount: number | null | undefined): string {
  if (amount == null || !Number.isFinite(amount)) return '—';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: Math.abs(amount) >= 1000 ? 0 : 2,
  }).format(amount);
}

function truthFromApprovalLabel(
  label: OperatorApprovalLabel,
): TruthValidationState {
  switch (label) {
    case 'Approved':
      return 'Verified';
    case 'Approved with Notes':
    case 'Needs Review':
      return 'Needs Review';
    case 'Requires Verification':
      return 'Requires Verification';
    case 'Not Evaluated':
      return 'Missing';
    default:
      return 'Unknown';
  }
}

function snapshotStatusToTruth(
  status: string,
): TruthValidationState {
  switch (status) {
    case 'blocked': return 'Requires Verification';
    case 'needs_review': return 'Needs Review';
    case 'approved': return 'Verified';
    case 'approved_with_exceptions': return 'Needs Review';
    case 'not_evaluated': return 'Unknown';
    default: return 'Unknown';
  }
}

function findingToTruth(
  finding: FindingRow,
): TruthValidationState {
  // The full row: semantic normalization humanizes rule_id and subject_type.
  const label = findingApprovalLabel({
    ...finding,
    status: finding.status as 'open' | 'resolved' | 'dismissed' | 'muted',
    severity: finding.severity as 'critical' | 'warning' | 'info',
  });
  switch (label) {
    case 'Requires Verification': return 'Requires Verification';
    case 'Needs Review': return 'Needs Review';
    case 'Approved with Notes': return 'Needs Review';
    case 'Approved': return 'Verified';
    default: return 'Unknown';
  }
}

function findingEvidenceDetail(finding: FindingRow): string {
  const parts: string[] = [];
  if (finding.field) parts.push(`Field: ${finding.field}`);
  if (finding.expected != null && finding.actual != null) {
    parts.push(`Expected ${finding.expected}, found ${finding.actual}`);
  } else if (finding.blocked_reason) {
    parts.push(finding.blocked_reason);
  }
  return parts.join(' · ') || 'Finding detail not available.';
}

function decisionEvidenceDetail(decision: {
  title: string;
  summary: string | null;
  status: string;
}): string {
  const base = decision.summary?.trim() || decision.title;
  return `${base} (${decision.status.replace(/_/g, ' ')})`;
}

const CONTRACT_FINDING_FIELDS = new Set([
  'activation_trigger_type',
  'contract_ceiling',
  'nte_amount',
  'pricing_applicability',
  'rate_row_count',
  'rate_schedule_pages',
  'rate_schedule_present',
  'rate_units_detected',
]);

function isContractFinding(finding: FindingRow): boolean {
  const ruleId = finding.rule_id.toUpperCase();
  const field = finding.field?.toLowerCase() ?? '';

  return (
    finding.subject_type === 'contract'
    || CONTRACT_FINDING_FIELDS.has(field)
    || ruleId.includes('CONTRACT_CEILING')
    || ruleId.includes('RATE_BASED')
    || ruleId.includes('_NTE_')
    || ruleId === 'SOURCES_NO_CONTRACT'
    || ruleId === 'SOURCES_NO_RATE_SCHEDULE'
    || ruleId === 'SOURCES_NO_INVOICE_DATA'
  );
}

function isRateBasedContractFinding(finding: FindingRow): boolean {
  const ruleId = finding.rule_id.toUpperCase();
  return (
    ruleId.includes('RATE_BASED')
    || ruleId === 'SOURCES_NO_RATE_SCHEDULE'
    || finding.field === 'rate_schedule_present'
    || finding.field === 'rate_row_count'
    || finding.field === 'rate_schedule_pages'
  );
}

function formatRemainingCapacity(
  contractCeiling: number | null,
  billedToDate: number | null,
  hasRateBasedSignal: boolean,
): string {
  if (hasRateBasedSignal && contractCeiling == null) {
    return 'Depends on verified rate schedule';
  }

  if (contractCeiling == null) return 'Awaiting contract ceiling';
  if (billedToDate == null) return 'Awaiting billed-to-date total';

  const remaining = contractCeiling - billedToDate;
  if (remaining < 0) {
    return `Over by ${fmtCurrency(Math.abs(remaining))}`;
  }

  return fmtCurrency(remaining);
}

function contractGateImpact(params: {
  approvalLabel: OperatorApprovalLabel;
  contractCeiling: number | null;
  billedToDate: number | null;
  hasRateBasedSignal: boolean;
}): string {
  const {
    approvalLabel,
    contractCeiling,
    billedToDate,
    hasRateBasedSignal,
  } = params;

  if (hasRateBasedSignal && contractCeiling == null) {
    return approvalLabel === 'Approved'
      ? 'Uses the verified rate schedule as the approval basis'
      : 'Holds approval until the rate schedule is verified';
  }

  if (contractCeiling == null) {
    return 'Approval limit is not established';
  }

  if (billedToDate == null) {
    return 'Remaining capacity is not established';
  }

  const remaining = contractCeiling - billedToDate;
  if (remaining < 0) return 'Blocks approval until capacity is restored';
  if (remaining === 0) return 'No remaining contract capacity';
  if (approvalLabel !== 'Approved') return approvalGateImpact(approvalLabel);
  return 'Shows remaining contract capacity';
}

function contractNextAction(params: {
  approvalLabel: OperatorApprovalLabel;
  contractCeiling: number | null;
  billedToDate: number | null;
  hasRateBasedSignal: boolean;
  worstFinding: FindingRow | null;
}): string {
  const {
    approvalLabel,
    contractCeiling,
    billedToDate,
    hasRateBasedSignal,
    worstFinding,
  } = params;

  if (worstFinding) {
    if (isRateBasedContractFinding(worstFinding)) {
      return 'Verify rate schedule.';
    }

    const ruleId = worstFinding.rule_id.toUpperCase();
    if (ruleId === 'SOURCES_NO_CONTRACT') {
      return 'Attach the governing contract before continuing.';
    }
    if (ruleId === 'SOURCES_NO_INVOICE_DATA') {
      return 'Attach or extract the invoice data required for this validation phase.';
    }
    if (ruleId.includes('CONTRACT_CEILING') || ruleId.includes('_NTE_')) {
      return 'Confirm the governing contract ceiling.';
    }

    return findingNextAction({
      status: worstFinding.status as 'open' | 'resolved' | 'dismissed' | 'muted',
      severity: worstFinding.severity as 'critical' | 'warning' | 'info',
      blocked_reason: worstFinding.blocked_reason,
      decision_eligible: worstFinding.decision_eligible,
      action_eligible: worstFinding.action_eligible,
    });
  }

  if (hasRateBasedSignal && contractCeiling == null) {
    return approvalLabel === 'Approved'
      ? 'Use the verified rate schedule when approving contract-backed spend.'
      : 'Verify rate schedule.';
  }

  if (contractCeiling == null) {
    return 'Confirm the governing contract ceiling.';
  }

  if (billedToDate == null) {
    return 'Publish billed-to-date totals to calculate remaining capacity.';
  }

  return contractCeiling - billedToDate < 0
    ? 'Resolve the over-ceiling exposure before approving additional spend.'
    : 'Use the remaining capacity when making the approval decision.';
}

function contractQueryLabel(queryValue: string): string {
  switch (queryValue.trim().toLowerCase()) {
    case 'ceiling':
      return 'Contract ceiling';
    case 'remaining':
      return 'Contract remaining capacity';
    case 'status':
      return 'Contract status';
    default:
      return 'Contract';
  }
}

async function loadScopedContractFactRows(
  admin: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  projectId: string,
  documentIds: readonly string[],
  fieldKey: string,
): Promise<ActiveExtractionFactRow[]> {
  const { data: project } = await admin.from('projects').select('organization_id').eq('id', projectId).maybeSingle();
  const organizationId = (project as { organization_id?: string } | null)?.organization_id;
  if (!organizationId) return [];
  const read = await readScopedProjectFacts(admin, organizationId, projectId);
  if (read.status !== 'read') return [];
  const wanted = new Set(documentIds);
  return read.documents
    .filter((document) => wanted.has(document.documentId) && document.duplicateOfDocumentId === null)
    .flatMap((document) => document.facts.filter((fact) => fact.fieldKey === fieldKey).map((fact) => ({
      id: fact.id, document_id: document.documentId, status: 'active', source: fact.source, field_key: fact.fieldKey,
      field_type: fact.fieldType, field_value_text: fact.valueText, field_value_number: fact.valueNumber,
      field_value_date: fact.valueDate, field_value_boolean: fact.valueBoolean,
    })));
}

async function loadContractFactHints(projectId: string): Promise<{
  contractCeilingType: string | null;
}> {
  const admin = getSupabaseAdmin();
  if (!admin) {
    return { contractCeilingType: null };
  }

  const { data: documentRows } = await admin
    .from('documents')
    .select('id, document_type')
    .eq('project_id', projectId)
    .in('document_type', ['contract', 'rate_sheet']);

  const documentIds = ((documentRows ?? []) as Array<{ id: string }>).map((row) => row.id);
  if (documentIds.length === 0) {
    return { contractCeilingType: null };
  }

  // Guarded serving (P-C): individually verified facts of the contract
  // documents, scoped or governing, from one project snapshot. An unreadable
  // project leaves the hint unknown instead of failing the whole query; a
  // repeated upload contributes nothing.
  const factRows = guardedA2ServingEnabled()
    ? await loadScopedContractFactRows(admin, projectId, documentIds, 'contract_ceiling_type')
    : (await admin
      .from('document_extractions')
      .select('document_id, field_key, field_value_text')
      .in('document_id', documentIds)
      .eq('status', 'active')
      .in('field_key', ['contract_ceiling_type'])).data;

  const rows = (factRows ?? []) as ActiveExtractionFactRow[];
  const resolution = resolveActiveExtractionFacts(rows);
  const values = new Set(rows.map(row => row.field_value_text?.trim().toLowerCase()).filter(Boolean));
  const contractCeilingType = resolution.conflicts.length === 0 && values.size === 1
    ? [...values][0] ?? null : null;

  return { contractCeilingType };
}

// ---------------------------------------------------------------------------
// Invoice truth
// ---------------------------------------------------------------------------

async function resolveInvoiceTruth(
  projectId: string,
  invoiceNumber: string,
): Promise<TruthResult | null> {
  const admin = getSupabaseAdmin();
  if (!admin) return null;

  // 1. Latest invoice snapshot
  const { data: snapshotRows } = await admin
    .from('invoice_approval_snapshots')
    .select('invoice_number, approval_status, billed_amount, supported_amount, at_risk_amount, blocking_reasons, reconciliation_status')
    .eq('project_id', projectId)
    .ilike('invoice_number', invoiceNumber)
    .order('created_at', { ascending: false })
    .limit(1);

  const snap = ((snapshotRows ?? []) as InvoiceApprovalSnapshot[])[0] ?? null;

  // 2. Open findings for this invoice
  const { data: findingRows } = await admin
    .from('project_validation_findings')
    .select('id, rule_id, severity, status, subject_type, subject_id, field, expected, actual, blocked_reason, decision_eligible, action_eligible, linked_decision_id, linked_action_id')
    .eq('project_id', projectId)
    .eq('status', 'open')
    .or(`subject_id.ilike.${invoiceNumber},field.ilike.%${invoiceNumber}%`);

  const findings = (findingRows ?? []) as FindingRow[];

  // 3. Linked decisions
  const decisionIds = findings
    .map((f) => f.linked_decision_id)
    .filter((id): id is string => id != null);

  const { data: decisionRows } = decisionIds.length > 0
    ? await admin
        .from('decisions')
        .select('id, title, summary, status')
        .in('id', decisionIds)
    : { data: [] };

  // 4. Determine truth
  const approvalStatus = snap?.approval_status ?? (findings.length > 0 ? 'needs_review' : 'not_evaluated');
  const approvalLabel = operatorApprovalLabel(approvalStatus);
  const validationState = snapshotStatusToTruth(approvalStatus);

  const billed = snap?.billed_amount ?? null;
  const atRisk = snap?.at_risk_amount ?? null;

  const valueParts: string[] = [];
  if (billed != null) valueParts.push(`${fmtCurrency(billed)} billed`);
  if (atRisk != null && atRisk > 0) valueParts.push(`${fmtCurrency(atRisk)} at risk`);
  if (valueParts.length === 0) valueParts.push('No billed amount on record');

  // Custom next action from blocking reasons if available
  const blockingReasons = snap?.blocking_reasons ?? [];
  const derivedNextAction = blockingReasons.length > 0
    ? `Review: ${blockingReasons[0]}`
    : approvalNextAction(approvalLabel);

  // 5. Build evidence (raw rows as secondary)
  const evidence: TruthEvidence[] = [];

  for (const finding of findings.slice(0, 3)) {
    evidence.push({
      kind: 'finding',
      label: `${finding.severity.charAt(0).toUpperCase() + finding.severity.slice(1)} finding`,
      detail: findingEvidenceDetail(finding),
    });
  }

  for (const decision of ((decisionRows ?? []) as { id: string; title: string; summary: string | null; status: string }[]).slice(0, 2)) {
    evidence.push({
      kind: 'decision',
      label: 'Related decision',
      detail: decisionEvidenceDetail(decision),
    });
  }

  return {
    queryType: 'invoice',
    queryLabel: `Invoice ${invoiceNumber}`,
    value: valueParts.join(', '),
    validationState,
    approvalLabel,
    gateImpact: approvalGateImpact(approvalLabel),
    nextAction: derivedNextAction,
    evidence,
    sourceHref: `/platform/projects/${projectId}#project-validator`,
  };
}

// ---------------------------------------------------------------------------
// Rate code truth
// ---------------------------------------------------------------------------

/**
 * Finding ids whose evidence rests on a human-reviewed value (B3.1). A truth
 * answer built from such a finding must say so; the value alone does not.
 */
export function humanReviewedFindingIds(
  evidenceRows: readonly { finding_id?: unknown; note?: unknown }[],
): Set<string> {
  return new Set(evidenceRows.flatMap((row) =>
    typeof row.finding_id === 'string' && isHumanReviewedEvidenceNote(typeof row.note === 'string' ? row.note : null)
      ? [row.finding_id] : []));
}

async function resolveRateCodeTruth(
  projectId: string,
  rateCode: string,
): Promise<TruthResult | null> {
  const admin = getSupabaseAdmin();
  if (!admin) return null;

  // Search findings that reference this rate code in subject_id, field, expected, actual
  const pattern = `%${rateCode}%`;
  const { data: findingRows } = await admin
    .from('project_validation_findings')
    .select('id, rule_id, severity, status, subject_type, subject_id, field, expected, actual, blocked_reason, decision_eligible, action_eligible, linked_decision_id, linked_action_id')
    .eq('project_id', projectId)
    .eq('status', 'open')
    .or(
      `subject_id.ilike.${pattern},field.ilike.${pattern},expected.ilike.${pattern},actual.ilike.${pattern}`,
    );

  const findings = (findingRows ?? []) as FindingRow[];
  const { data: evidenceRows } = findings.length > 0
    ? await admin
      .from('project_validation_evidence')
      .select('finding_id, note')
      .in('finding_id', findings.map((finding) => finding.id))
    : { data: [] };
  const humanReviewed = humanReviewedFindingIds((evidenceRows ?? []) as { finding_id?: unknown; note?: unknown }[]);

  if (findings.length === 0) {
    // No active findings for this rate code — clear
    return {
      queryType: 'rate_code',
      queryLabel: `Rate ${rateCode}`,
      value: `Rate ${rateCode} — no active findings`,
      validationState: 'Verified',
      approvalLabel: 'Approved',
      gateImpact: approvalGateImpact('Approved'),
      nextAction: approvalNextAction('Approved'),
      evidence: [],
      sourceHref: `/platform/projects/${projectId}#project-validator`,
    };
  }

  // Pick the worst finding to drive the truth output
  const severityOrder: Record<string, number> = { critical: 0, warning: 1, info: 2 };
  const worst = [...findings].sort(
    (a, b) => (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9),
  )[0];

  // The full finding row: semantic normalization humanizes rule_id and
  // subject_type, so a partial descriptor made this query fail for any match.
  const worstDescriptor = {
    ...worst,
    status: worst.status as 'open' | 'resolved' | 'dismissed' | 'muted',
    severity: worst.severity as 'critical' | 'warning' | 'info',
  };
  const findingLabel = findingApprovalLabel(worstDescriptor);

  const validationState = findingToTruth(worst);

  // Value: what the rate code resolves to
  const valueParts: string[] = [`Rate ${rateCode}`];
  if (worst.actual != null && worst.expected != null) {
    valueParts.push(`${worst.actual} (expected ${worst.expected}${humanReviewed.has(worst.id) ? ', human-reviewed' : ''})`);
  } else if (worst.actual != null) {
    valueParts.push(worst.actual);
  }

  const evidence: TruthEvidence[] = findings.slice(0, 4).map((finding) => ({
    kind: 'finding' as const,
    label: `${finding.severity.charAt(0).toUpperCase() + finding.severity.slice(1)} finding`
      + (humanReviewed.has(finding.id) ? ' · human-reviewed value' : ''),
    detail: findingEvidenceDetail(finding),
  }));

  return {
    queryType: 'rate_code',
    queryLabel: `Rate ${rateCode}`,
    value: valueParts.join(' — '),
    validationState,
    approvalLabel: findingLabel,
    gateImpact: findingGateImpact(worstDescriptor),
    nextAction: findingNextAction(worstDescriptor),
    evidence,
    sourceHref: `/platform/projects/${projectId}#project-validator`,
  };
}

// ---------------------------------------------------------------------------
// Project truth
// ---------------------------------------------------------------------------

async function resolveProjectTruth(projectId: string): Promise<TruthResult | null> {
  const admin = getSupabaseAdmin();
  if (!admin) return null;

  // 1. Latest project snapshot
  const { data: snapData } = await admin
    .from('project_approval_snapshots')
    .select('approval_status, total_billed, blocked_amount, at_risk_amount, invoice_count, blocked_invoice_count, needs_review_invoice_count')
    .eq('project_id', projectId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const snap = snapData as ProjectApprovalSnapshot | null;

  // 2. Critical open findings
  const { data: criticalRows } = await admin
    .from('project_validation_findings')
    .select('id, rule_id, severity, status, subject_type, subject_id, field, expected, actual, blocked_reason, decision_eligible, action_eligible, linked_decision_id, linked_action_id')
    .eq('project_id', projectId)
    .eq('status', 'open')
    .in('severity', ['critical', 'warning'])
    .order('severity', { ascending: true }) // critical first
    .limit(5);

  const findings = (criticalRows ?? []) as FindingRow[];

  const approvalStatus = snap?.approval_status ?? 'not_evaluated';
  const approvalLabel = operatorApprovalLabel(approvalStatus);
  const validationState = snapshotStatusToTruth(approvalStatus);

  // Value: total billed + invoice breakdown
  const valueParts: string[] = [];
  if (snap?.total_billed != null) valueParts.push(`${fmtCurrency(snap.total_billed)} total billed`);
  if (snap != null) valueParts.push(`${snap.invoice_count} invoice${snap.invoice_count === 1 ? '' : 's'}`);
  if (snap?.blocked_invoice_count && snap.blocked_invoice_count > 0) {
    valueParts.push(`${snap.blocked_invoice_count} blocked`);
  }
  if (valueParts.length === 0) valueParts.push('No financial data on record');

  const evidence: TruthEvidence[] = [];

  if (snap != null) {
    const snapDetail: string[] = [];
    if (snap.blocked_amount != null && snap.blocked_amount > 0) {
      snapDetail.push(`${fmtCurrency(snap.blocked_amount)} blocked`);
    }
    if (snap.at_risk_amount != null && snap.at_risk_amount > 0) {
      snapDetail.push(`${fmtCurrency(snap.at_risk_amount)} at risk`);
    }
    if (snap.needs_review_invoice_count > 0) {
      snapDetail.push(`${snap.needs_review_invoice_count} invoice${snap.needs_review_invoice_count === 1 ? '' : 's'} need review`);
    }
    if (snapDetail.length > 0) {
      evidence.push({ kind: 'snapshot', label: 'Approval snapshot', detail: snapDetail.join(' · ') });
    }
  }

  for (const finding of findings.slice(0, 3)) {
    evidence.push({
      kind: 'finding',
      label: `${finding.severity.charAt(0).toUpperCase() + finding.severity.slice(1)} finding`,
      detail: findingEvidenceDetail(finding),
    });
  }

  return {
    queryType: 'project',
    queryLabel: `Project ${projectId.slice(0, 8)}`,
    value: valueParts.join(', '),
    validationState,
    approvalLabel,
    gateImpact: approvalGateImpact(approvalLabel),
    nextAction: approvalNextAction(approvalLabel),
    evidence,
    sourceHref: `/platform/projects/${projectId}#project-validator`,
  };
}

// ---------------------------------------------------------------------------
// Contract truth
// ---------------------------------------------------------------------------

async function resolveContractTruth(
  projectId: string,
  queryValue: string,
): Promise<TruthResult | null> {
  const admin = getSupabaseAdmin();
  if (!admin) return null;

  const [{ data: projectData }, { data: findingRows }, factHints] = await Promise.all([
    admin
      .from('projects')
      .select('validation_status, validation_summary_json')
      .eq('id', projectId)
      .maybeSingle(),
    admin
      .from('project_validation_findings')
      .select('id, rule_id, severity, status, subject_type, subject_id, field, expected, actual, blocked_reason, decision_eligible, action_eligible, linked_decision_id, linked_action_id')
      .eq('project_id', projectId)
      .eq('status', 'open')
      .limit(50),
    loadContractFactHints(projectId),
  ]);

  const project = (projectData ?? null) as ProjectValidationRow | null;
  if (!project) return null;

  const projectFacts = resolveCanonicalProjectFacts({
    validationStatus: project.validation_status,
    validationSummary: project.validation_summary_json,
  });
  const findings = ((findingRows ?? []) as FindingRow[]).filter(isContractFinding);

  const severityOrder: Record<string, number> = { critical: 0, warning: 1, info: 2 };
  const worstFinding = findings.length > 0
    ? [...findings].sort(
        (left, right) => (severityOrder[left.severity] ?? 9) - (severityOrder[right.severity] ?? 9),
      )[0] ?? null
    : null;

  const validatorRaw = projectFacts.validator_status ?? projectFacts.status ?? null;
  const contractCeiling = projectFacts.nte_amount;
  const billedToDate = projectFacts.total_billed ?? projectFacts.exposure_total_billed;

  const hasRateBasedSignal =
    factHints.contractCeilingType === 'rate_based'
    || findings.some(isRateBasedContractFinding);

  const fallbackApprovalLabel =
    validatorRaw != null ? operatorApprovalLabel(validatorRaw) : 'Not Evaluated';
  const approvalLabel = worstFinding
    ? findingApprovalLabel({
        status: worstFinding.status as 'open' | 'resolved' | 'dismissed' | 'muted',
        severity: worstFinding.severity as 'critical' | 'warning' | 'info',
        blocked_reason: worstFinding.blocked_reason,
        decision_eligible: worstFinding.decision_eligible,
        action_eligible: worstFinding.action_eligible,
      })
    : hasRateBasedSignal || contractCeiling != null
      ? 'Approved'
      : fallbackApprovalLabel === 'Unknown'
        ? 'Not Evaluated'
        : fallbackApprovalLabel;

  const validationState = worstFinding
    ? findingToTruth(worstFinding)
    : hasRateBasedSignal || contractCeiling != null
      ? 'Verified'
      : truthFromApprovalLabel(approvalLabel);

  const contractCeilingValue = contractCeiling != null
    ? fmtCurrency(contractCeiling)
    : hasRateBasedSignal
      ? 'Rate-based schedule'
      : 'Awaiting contract ceiling';
  const remainingCapacityValue = formatRemainingCapacity(
    contractCeiling,
    billedToDate,
    hasRateBasedSignal,
  );

  const evidence: TruthEvidence[] = [
    {
      kind: 'snapshot',
      label: 'Contract ceiling',
      detail: contractCeilingValue,
    },
    {
      kind: 'snapshot',
      label: 'Billed to date',
      detail: billedToDate != null ? fmtCurrency(billedToDate) : 'Not established',
    },
    {
      kind: 'snapshot',
      label: 'Validator status',
      detail:
        fallbackApprovalLabel === 'Unknown'
          ? (validatorRaw ?? 'Not Evaluated')
          : fallbackApprovalLabel,
    },
  ];

  for (const finding of findings.slice(0, 2)) {
    evidence.push({
      kind: 'finding',
      label: `${finding.severity.charAt(0).toUpperCase() + finding.severity.slice(1)} finding`,
      detail: findingEvidenceDetail(finding),
    });
  }

  return {
    queryType: 'contract',
    queryLabel: contractQueryLabel(queryValue),
    value: `Contract ceiling ${contractCeilingValue}, Remaining capacity ${remainingCapacityValue}`,
    validationState,
    approvalLabel,
    gateImpact: contractGateImpact({
      approvalLabel,
      contractCeiling,
      billedToDate,
      hasRateBasedSignal,
    }),
    nextAction: contractNextAction({
      approvalLabel,
      contractCeiling,
      billedToDate,
      hasRateBasedSignal,
      worstFinding,
    }),
    evidence,
    sourceHref: `/platform/projects/${projectId}#project-validator`,
  };
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export async function resolveTruth(
  projectId: string,
  queryType: TruthQueryType,
  queryValue: string,
): Promise<TruthResult | null> {
  switch (queryType) {
    case 'invoice':  return resolveInvoiceTruth(projectId, queryValue);
    case 'rate_code': return resolveRateCodeTruth(projectId, queryValue);
    case 'project':  return resolveProjectTruth(projectId);
    case 'contract': return resolveContractTruth(projectId, queryValue);
  }
}
