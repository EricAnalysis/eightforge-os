'use client';

import Link from 'next/link';
import { Eye, FileText, GitBranch, Upload } from 'lucide-react';
import { EvidenceInspector } from '@/components/evidence/EvidenceInspector';
import {
  buildValidatorEvidenceInspectorModel,
  humanizeEvidenceFieldLabel,
} from '@/components/evidence/evidenceInspectorModel';
import { ForgeSectionCard } from '@/components/forge/ForgeSectionCard';
import { ValidatorForgeWingGuidance } from '@/components/validator/ValidatorForgeWingGuidance';
import { executionItemProjectHref } from '@/lib/executionItems';
import { getIssueDisplayLabel } from '@/lib/issueDisplayFormatter';
import type {
  CanonicalProjectDocumentRelationshipInput,
  CanonicalProjectTruthDocumentInput,
} from '@/lib/projectFacts';
import {
  findingApprovalLabel,
  findingGateImpact,
  findingNextAction,
  findingProblem,
  humanizeTruthToken,
} from '@/lib/truthToAction';
import {
  buildEvidenceTarget,
  type EvidenceReviewAction,
  type ValidationEvidenceTarget,
} from '@/lib/validator/evidenceNavigation';
import { normalizeValidationFinding } from '@/lib/validator/findingSemantics';
import { resolveValidatorRuleActions } from '@/lib/validator/ruleActions';
import { validatorRuleExplanation } from '@/lib/validator/ruleExplanations';
import { isHumanReviewedEvidenceNote } from '@/lib/validator/humanReviewedEvidence';
import type {
  ValidationEvidence,
  ValidationFinding,
  ValidationSeverity,
} from '@/types/validator';

type ValidatorEvidenceDrawerProps = {
  finding: ValidationFinding | null;
  evidence: ValidationEvidence[];
  documents?: readonly CanonicalProjectTruthDocumentInput[];
  documentRelationships?: readonly CanonicalProjectDocumentRelationshipInput[];
  executionItemId?: string | null;
  decisionId?: string | null;
  isDiagnosticFromAttempt?: boolean;
  /**
   * Prior-decision context from a similar finding on this project, surfaced for
   * operator awareness only. Never applied automatically to the current finding.
   */
  odpNote?: string | null;
  loading: boolean;
  onInspectDocument?: (document: CanonicalProjectTruthDocumentInput) => void;
  onOpenUpload?: (defaultDocType?: string | null) => void;
};

type EvidenceEntry = {
  item: ValidationEvidence;
  target: ValidationEvidenceTarget;
};

type EvidenceGroup = {
  key: string;
  evidenceType: string;
  entries: EvidenceEntry[];
};

const NOT_CAPTURED = 'Not retained with this finding';

const SUMMARY_FIELDS: Record<string, readonly string[]> = {
  invoice: ['invoice_number', 'contractor_name', 'client_name', 'service_period', 'line_total'],
  invoice_line: ['invoice_number', 'description', 'quantity', 'unit_price', 'line_total', 'rate_code'],
  rate_schedule: ['rate_code', 'description', 'rate_amount', 'unit', 'canonical_category'],
  contract: ['rate_code', 'description', 'rate_amount', 'unit', 'canonical_category'],
  transaction_row: ['transaction_number', 'material', 'quantity', 'unit', 'disposal_site'],
  mobile_ticket: ['ticket_id', 'material', 'quantity', 'unit', 'disposal_site'],
  load_ticket: ['ticket_id', 'material', 'quantity', 'unit', 'disposal_site'],
};

const SEVERITY_LABELS: Record<ValidationSeverity, string> = {
  critical: 'Critical',
  warning: 'Warning',
  info: 'Info',
};

function severityTextClassName(severity: ValidationSeverity): string {
  switch (severity) {
    case 'critical':
      return 'text-[var(--ef-critical)]';
    case 'warning':
      return 'text-[var(--ef-warning)]';
    case 'info':
    default:
      return 'text-[var(--ef-text-secondary)]';
  }
}

function isDocumentEvidence(item: ValidationEvidence): boolean {
  if (item.source_document_id) {
    return true;
  }

  return (
    item.evidence_type === 'document'
    || item.evidence_type === 'fact'
    || item.evidence_type === 'rate_schedule'
  );
}

function formatSubject(finding: ValidationFinding): string {
  return `${finding.subject_type}:${finding.subject_id}`;
}

function formatVariance(finding: ValidationFinding): string | null {
  if (finding.variance == null) {
    return null;
  }

  return finding.variance_unit
    ? `${finding.variance} ${finding.variance_unit}`
    : String(finding.variance);
}

function issueCategoryLabel(finding: ValidationFinding): string {
  const subject = finding.subject_type.toLowerCase();
  const sourceFamily = finding.source_family?.toLowerCase() ?? '';

  if (sourceFamily === 'contract' || subject.includes('contract') || finding.rule_id.includes('CONTRACT')) {
    return 'Contract';
  }
  if (sourceFamily === 'invoice' || subject.includes('invoice')) {
    return 'Invoice';
  }
  if (
    sourceFamily === 'transaction'
    || subject.includes('ticket')
    || subject.includes('transaction')
    || subject.includes('work')
  ) {
    return 'Transaction';
  }
  if (sourceFamily === 'support' || finding.category === 'required_sources') {
    return 'Support';
  }
  if (finding.category === 'financial_integrity') {
    return 'Financial';
  }

  return humanizeTruthToken(finding.category);
}

function evidenceFieldValue(
  evidence: readonly ValidationEvidence[],
  fieldNames: readonly string[],
): string | null {
  for (const fieldName of fieldNames) {
    const match = evidence.find((entry) => entry.field_name === fieldName);
    if (typeof match?.field_value === 'string' && match.field_value.trim().length > 0) {
      return match.field_value.trim();
    }
  }
  return null;
}

function formatEvidenceValue(value: string): string {
  const numeric = Number(value);
  return value.trim() !== '' && Number.isFinite(numeric)
    ? new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 }).format(numeric)
    : value;
}

function evidenceGroupFieldValue(group: EvidenceGroup | null, fieldNames: readonly string[]): string | null {
  if (!group) return null;
  return evidenceFieldValue(group.entries.map((entry) => entry.item), fieldNames);
}

function groupEvidenceEntries(entries: readonly EvidenceEntry[]): EvidenceGroup[] {
  const groups = new Map<string, EvidenceGroup>();

  for (const entry of entries) {
    const item = entry.item;
    const documentKey = item.source_document_id ?? 'no-document';
    const key = item.record_id
      ? JSON.stringify([item.evidence_type, documentKey, item.record_id])
      : JSON.stringify([
          item.evidence_type,
          documentKey,
          item.field_name ?? 'no-field',
          item.id,
        ]);
    const existing = groups.get(key);
    if (existing) {
      existing.entries.push(entry);
    } else {
      groups.set(key, {
        key,
        evidenceType: item.evidence_type,
        entries: [entry],
      });
    }
  }

  return [...groups.values()];
}

function populatedPriorityFieldCount(group: EvidenceGroup): number {
  const priorityFields = SUMMARY_FIELDS[group.evidenceType] ?? [];
  return priorityFields.reduce(
    (count, fieldName) => count + (evidenceGroupFieldValue(group, [fieldName]) ? 1 : 0),
    0,
  );
}

function primaryEvidenceType(subjectType: string): string | null {
  switch (subjectType) {
    case 'invoice_line':
      return 'invoice_line';
    case 'invoice':
      return 'invoice';
    case 'invoice_rate_group':
      return 'invoice_line';
    case 'transaction_row':
    case 'transaction_group':
      return 'transaction_row';
    case 'mobile_ticket':
    case 'load_ticket':
      return subjectType;
    default:
      return SUMMARY_FIELDS[subjectType] ? subjectType : null;
  }
}

function findPrimaryEvidenceGroup(
  finding: ValidationFinding,
  groups: readonly EvidenceGroup[],
): EvidenceGroup | null {
  const evidenceType = primaryEvidenceType(finding.subject_type);
  if (!evidenceType) return null;

  return groups
    .filter((group) => group.evidenceType === evidenceType)
    .sort((left, right) => populatedPriorityFieldCount(right) - populatedPriorityFieldCount(left))[0]
    ?? null;
}

function documentDisplayName(
  documentId: string | null,
  documents: readonly CanonicalProjectTruthDocumentInput[],
): string | null {
  if (!documentId) return null;
  const document = documents.find((candidate) => candidate.id === documentId);
  const name = document?.title?.trim() || document?.name?.trim();
  return name || `Unnamed document (${documentId.slice(0, 8)})`;
}

function subjectLabel(subjectType: string): string {
  return humanizeTruthToken(subjectType);
}

function sourceTraceLabel(finding: ValidationFinding, evidence: readonly ValidationEvidence[]): string {
  const invoiceNumber = evidenceFieldValue(evidence, ['invoice_number', 'invoice_no', 'number']);
  const rateCode = evidenceFieldValue(evidence, ['rate_code', 'line_code', 'item_code']);
  if (
    finding.subject_type === 'invoice_line'
    && (
      finding.rule_id === 'CROSS_DOCUMENT_CONTRACT_RATE_EXISTS'
      || finding.rule_id === 'FINANCIAL_INVOICE_LINE_CODE_EXISTS_IN_CONTRACT'
    )
  ) {
    return [
      invoiceNumber ? `Invoice ${invoiceNumber}` : 'Invoice line',
      rateCode ? `Line ${rateCode}` : null,
      'Contract rate match',
    ].filter(Boolean).join(' · ');
  }

  if (finding.source_family) {
    return humanizeTruthToken(finding.source_family);
  }

  return issueCategoryLabel(finding);
}

function buildEvidenceHref(params: {
  finding: ValidationFinding;
  item: ValidationEvidence;
  action: EvidenceReviewAction;
}): string | null {
  return buildEvidenceTarget({
    projectId: params.finding.project_id,
    evidence: params.item,
    action: params.action,
    decisionId: params.finding.linked_decision_id,
    findingId: params.finding.id,
  }).href;
}

function resolveFixSteps(finding: ValidationFinding): string[] {
  const subject = finding.subject_type.toLowerCase();
  const field = finding.field?.toLowerCase() ?? '';
  const nextAction = findingNextAction(finding);

  if (finding.rule_id === 'FINANCIAL_RATE_CODE_MISSING') {
    return finding.severity === 'info' && finding.decision_eligible === false
      ? [
        "Confirm the invoice line's billing code. If the contract schedule has no explicit code, confirm the matched schedule row or approved description-based billing key. Reject the proposed match if it points to the wrong rate item.",
      ]
      : [nextAction];
  }

  if (finding.rule_id === 'FINANCIAL_UNIT_TYPE_MISMATCH') {
    return [nextAction];
  }

  if (finding.rule_id === 'SOURCES_REFERENCED_AMENDMENT_MISSING') {
    return [
      'Open each cited page and confirm it names the amendment number.',
      nextAction,
    ];
  }

  // FRI V1-12: a proposal path, not missing invoice support.
  if (finding.rule_id === 'SOURCES_CITED_INSTRUMENT_UNLINKED') {
    return [
      'Open the instrument page and the cited document page, and confirm both state the same identifier.',
      'Check the contractor and the instrument\'s effective date.',
      nextAction,
    ];
  }

  if (
    finding.category === 'required_sources'
    || subject.includes('support')
  ) {
    return [
      'Open the invoice line and identify the missing supporting document or row.',
      'Review the linked workbook, ticket, or support evidence for the expected match.',
      'Attach or correct the missing support and confirm the mapping.',
      nextAction,
    ];
  }

  if (
    finding.category === 'ticket_integrity'
    || subject.includes('ticket')
    || subject.includes('transaction')
    || subject.includes('work')
  ) {
    return [
      'Open the transaction or support record tied to this mismatch.',
      'Locate the referenced row, quantity, or billing key.',
      'Compare it against the invoice expectation and correct the source truth if needed.',
      nextAction,
    ];
  }

  if (
    finding.category === 'financial_integrity'
    || field.includes('rate')
    || field.includes('amount')
    || field.includes('total')
  ) {
    return [
      'Open the governing contract or rate schedule tied to this billing check.',
      'Locate the expected rate, amount, or threshold in the source record.',
      'Compare it against the invoice value and correct the canonical fact or document mapping.',
      nextAction,
    ];
  }

  if (
    finding.category === 'identity_consistency'
    || subject.includes('contract')
    || subject.includes('invoice')
  ) {
    return [
      'Open the governing contract and confirm the expected project truth.',
      'Compare the contract field against the invoice or project record value.',
      'Correct the mismatched field or review the linked evidence for the right source of truth.',
      nextAction,
    ];
  }

  return [
    'Open the linked source record for this validator issue.',
    'Compare the expected and actual values shown below.',
    'Correct or override the source that should govern approval.',
    nextAction,
  ];
}

function classifyDocumentEvidence(entry: EvidenceEntry, finding: ValidationFinding): string {
  const haystack = [
    entry.item.note,
    entry.item.field_name,
    entry.item.field_value,
    entry.item.record_id,
    entry.target.label,
    entry.target.detail,
    finding.subject_type,
    finding.rule_id,
  ]
    .filter((value): value is string => Boolean(value))
    .join(' ')
    .toLowerCase();

  if (
    entry.item.evidence_type === 'rate_schedule'
    || entry.target.rateRowId
    || haystack.includes('contract')
    || haystack.includes('rate schedule')
  ) {
    return 'Contract Evidence';
  }

  if (
    haystack.includes('invoice')
    || finding.subject_type.toLowerCase().includes('invoice')
  ) {
    return 'Invoice Evidence';
  }

  return 'Supporting Evidence';
}

function rankAuthorityDocuments(
  documents: readonly CanonicalProjectTruthDocumentInput[],
  finding: ValidationFinding,
  evidence: readonly ValidationEvidence[],
): CanonicalProjectTruthDocumentInput[] {
  const evidenceDocIds = new Set(
    evidence.map((item) => item.source_document_id).filter((id): id is string => Boolean(id)),
  );
  const category = issueCategoryLabel(finding).toLowerCase();

  return [...documents]
    .sort((left, right) => {
      const leftInEvidence = evidenceDocIds.has(left.id) ? 0 : 1;
      const rightInEvidence = evidenceDocIds.has(right.id) ? 0 : 1;
      if (leftInEvidence !== rightInEvidence) return leftInEvidence - rightInEvidence;

      const leftGoverning =
        left.document_role === 'governing_contract' || left.document_type === 'contract' ? 0 : 1;
      const rightGoverning =
        right.document_role === 'governing_contract' || right.document_type === 'contract' ? 0 : 1;
      if (leftGoverning !== rightGoverning) return leftGoverning - rightGoverning;

      const leftMatchesCategory = (left.document_type ?? '').toLowerCase().includes(category) ? 0 : 1;
      const rightMatchesCategory = (right.document_type ?? '').toLowerCase().includes(category) ? 0 : 1;
      if (leftMatchesCategory !== rightMatchesCategory) return leftMatchesCategory - rightMatchesCategory;

      return (left.precedence_rank ?? 99) - (right.precedence_rank ?? 99);
    })
    .slice(0, 4);
}

/** Flat key-value datum without heavy card borders (Stripe/Linear style). */
function FlatMetricCell(props: {
  label: string;
  value: string | null;
  tone?: 'default' | 'critical';
}) {
  const { label, value, tone = 'default' } = props;

  return (
    <div className="min-w-0">
      <p className="text-[11px] font-medium text-[var(--ef-text-muted)]">{label}</p>
      <p
        className={`mt-0.5 break-words text-[13px] leading-snug ${
          tone === 'critical'
            ? 'font-semibold text-[var(--ef-critical)]'
            : value && value.trim().length > 0
              ? 'font-medium text-[var(--ef-text-primary)]'
              : 'text-[var(--ef-text-muted)]'
        }`}
      >
        {value && value.trim().length > 0 ? value : NOT_CAPTURED}
      </p>
    </div>
  );
}

/**
 * Human-reviewed authority is shown explicitly, never inferred from the value.
 */
function HumanReviewedAuthorityNotice(props: { entries: readonly EvidenceEntry[] }) {
  const notes = [...new Set(props.entries
    .map((entry) => entry.item.note)
    .filter((note): note is string => isHumanReviewedEvidenceNote(note)))];
  if (notes.length === 0) return null;
  return (
    <div className="mb-2 border-l-2 border-[var(--ef-success)] pl-3">
      <p
        data-testid="human-reviewed-authority"
        className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-success)]"
      >
        Human reviewed
      </p>
      {notes.map((note) => (
        <p key={note} className="mt-1 break-words text-[13px] leading-relaxed text-[var(--ef-text-primary)]">{note}</p>
      ))}
    </div>
  );
}

function StructuredEvidenceRow(props: {
  entry: EvidenceEntry;
  categoryLabel: string;
}) {
  const { entry, categoryLabel } = props;

  return (
    <div className="grid gap-3 py-2.5 sm:grid-cols-3">
      <FlatMetricCell
        label="Field"
        value={humanizeEvidenceFieldLabel(entry.item.field_name ?? entry.target.fieldKey ?? 'field')}
      />
      <FlatMetricCell label="Category" value={categoryLabel} />
      <FlatMetricCell label="Values" value={entry.item.field_value ?? entry.item.note} />
    </div>
  );
}

function BusinessRecordBlock(props: {
  group: EvidenceGroup;
  categoryLabel: string;
}) {
  const fieldEntries = props.group.entries.filter(
    (entry) => entry.item.field_name && entry.item.field_value?.trim(),
  );

  return (
    <div className="space-y-2 py-2.5">
      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">
        {humanizeTruthToken(props.group.evidenceType)}
      </p>
      <div className="grid gap-x-5 gap-y-2.5 sm:grid-cols-3">
        {fieldEntries.map((entry) => (
          <FlatMetricCell
            key={entry.item.id}
            label={humanizeEvidenceFieldLabel(entry.item.field_name ?? 'field')}
            value={entry.item.field_value}
          />
        ))}
        <FlatMetricCell label="Category" value={props.categoryLabel} />
      </div>
    </div>
  );
}

function SubjectIdentitySummary(props: {
  finding: ValidationFinding;
  primaryGroup: EvidenceGroup | null;
  documents: readonly CanonicalProjectTruthDocumentInput[];
}) {
  const { finding, primaryGroup, documents } = props;
  const isAggregate = finding.subject_type === 'project' || finding.subject_type === 'contract';

  if (isAggregate) {
    const matchingDocument = finding.subject_type === 'contract'
      ? documentDisplayName(finding.subject_id, documents)
      : null;
    const varianceText = formatVariance(finding);
    const hasAnyAggregateMetric = Boolean(
      finding.expected?.trim() || finding.actual?.trim() || varianceText,
    );

    return (
      <div className="space-y-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h4 className="text-[13.5px] font-semibold text-[var(--ef-text-primary)]">
            {matchingDocument ?? subjectLabel(finding.subject_type)}
          </h4>
          {finding.field ? (
            <span className="text-[12px] text-[var(--ef-text-muted)]">
              · {humanizeEvidenceFieldLabel(finding.field)}
            </span>
          ) : null}
        </div>
        {hasAnyAggregateMetric ? (
          <div className="grid gap-4 rounded-lg bg-[var(--ef-background-inset)] px-3.5 py-2.5 sm:grid-cols-3">
            {finding.expected?.trim() ? <FlatMetricCell label="Expected" value={finding.expected} /> : null}
            {finding.actual?.trim() ? <FlatMetricCell label="Actual" value={finding.actual} tone="critical" /> : null}
            {varianceText ? <FlatMetricCell label="Variance" value={varianceText} /> : null}
          </div>
        ) : null}
      </div>
    );
  }

  const evidenceType = primaryGroup?.evidenceType ?? primaryEvidenceType(finding.subject_type);
  const invoiceNumber = evidenceGroupFieldValue(primaryGroup, ['invoice_number']);
  const description = evidenceGroupFieldValue(primaryGroup, ['description', 'item_description']);
  const quantity = evidenceGroupFieldValue(primaryGroup, ['quantity']);
  const unit = evidenceGroupFieldValue(primaryGroup, ['unit', 'unit_type', 'billed_unit']);
  const unitPrice = evidenceGroupFieldValue(primaryGroup, ['unit_price']);
  const lineTotal = evidenceGroupFieldValue(primaryGroup, ['line_total']);
  const rateCode = evidenceGroupFieldValue(primaryGroup, ['rate_code']);
  const contractor = evidenceGroupFieldValue(primaryGroup, ['contractor_name']);
  const client = evidenceGroupFieldValue(primaryGroup, ['client_name']);
  const servicePeriod = evidenceGroupFieldValue(primaryGroup, ['service_period']);
  const transactionNumber = evidenceGroupFieldValue(primaryGroup, ['transaction_number']);
  const ticketId = evidenceGroupFieldValue(primaryGroup, ['ticket_id']);
  const material = evidenceGroupFieldValue(primaryGroup, ['material']);
  const disposalSite = evidenceGroupFieldValue(primaryGroup, ['disposal_site']);
  const rateAmount = evidenceGroupFieldValue(primaryGroup, ['rate_amount']);
  const category = evidenceGroupFieldValue(primaryGroup, ['canonical_category']);
  const governingDocumentName = documentDisplayName(
    primaryGroup?.entries[0]?.item.source_document_id ?? null,
    documents,
  );
  const isInvoiceLine = evidenceType === 'invoice_line';
  const isInvoice = evidenceType === 'invoice';
  const isRate = evidenceType === 'rate_schedule' || evidenceType === 'contract';
  const isTicket = evidenceType === 'mobile_ticket' || evidenceType === 'load_ticket';
  const isTransaction = evidenceType === 'transaction_row';

  let heading = subjectLabel(finding.subject_type);
  if ((isInvoiceLine || isInvoice) && invoiceNumber) heading = `Invoice ${invoiceNumber}`;
  if (isRate) heading = governingDocumentName ?? (rateCode ? `Contract rate ${rateCode}` : 'Contract rate');
  if (isTransaction && transactionNumber) heading = `Transaction ${transactionNumber}`;
  if (isTicket && ticketId) heading = `Ticket ${ticketId}`;

  const summaryFields: Array<{ label: string; value: string | null }> = [];
  if (isInvoiceLine) {
    if (!invoiceNumber) summaryFields.push({ label: 'Invoice number', value: null });
    summaryFields.push(
      { label: 'Description', value: description },
      {
        label: 'Quantity',
        value: quantity
          ? `${formatEvidenceValue(quantity)}${unit ? ` ${unit}` : ''}`
          : null,
      },
      { label: 'Unit price', value: unitPrice ? formatEvidenceValue(unitPrice) : null },
      { label: 'Line total', value: lineTotal ? formatEvidenceValue(lineTotal) : null },
      { label: 'Rate code', value: rateCode },
    );
  } else if (isInvoice) {
    if (!invoiceNumber) summaryFields.push({ label: 'Invoice number', value: null });
    summaryFields.push(
      { label: 'Contractor', value: contractor },
      { label: 'Client', value: client },
      { label: 'Service period', value: servicePeriod },
      { label: 'Line total', value: lineTotal ? formatEvidenceValue(lineTotal) : null },
    );
  } else if (isRate) {
    summaryFields.push(
      { label: 'Description', value: description },
      {
        label: 'Rate',
        value: rateAmount
          ? `${formatEvidenceValue(rateAmount)}${unit ? `/${unit}` : ''}`
          : null,
      },
      { label: 'Category', value: category },
    );
  } else if (isTransaction || isTicket) {
    if (!(transactionNumber || ticketId)) {
      summaryFields.push({
        label: isTicket ? 'Ticket' : 'Transaction',
        value: null,
      });
    }
    summaryFields.push(
      { label: 'Material', value: material },
      {
        label: 'Quantity',
        value: quantity
          ? `${formatEvidenceValue(quantity)}${unit ? ` ${unit}` : ''}`
          : null,
      },
    );
    if (finding.field?.toLowerCase().includes('disposal')) {
      summaryFields.push({ label: 'Disposal site', value: disposalSite });
    }
  } else {
    return (
      <div className="flex flex-wrap items-baseline gap-2">
        <h4 className="text-[13px] font-semibold text-[var(--ef-text-primary)]">{heading}</h4>
        <span className="text-[12px] text-[var(--ef-text-muted)]">
          {finding.subject_type === 'decision'
            ? '· Linked project decision'
            : finding.field
              ? `· ${humanizeEvidenceFieldLabel(finding.field)}`
              : ''}
        </span>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <h4 className="text-[13.5px] font-semibold text-[var(--ef-text-primary)]">{heading}</h4>
      <div className="grid gap-x-5 gap-y-2.5 rounded-lg bg-[var(--ef-background-inset)] px-3.5 py-3 sm:grid-cols-3">
        {summaryFields.map((field) => (
          <FlatMetricCell key={field.label} label={field.label} value={field.value} />
        ))}
      </div>
    </div>
  );
}

/**
 * Clean, frameless Investigation & Evidence workspace organized around
 * the 5 operator questions: What is wrong, Why it matters, What evidence
 * supports it, What is missing, and What to do next.
 */
export function ValidatorEvidenceDrawer({
  finding,
  evidence,
  documents = [],
  documentRelationships = [],
  executionItemId = null,
  decisionId = null,
  isDiagnosticFromAttempt = false,
  odpNote = null,
  loading,
  onInspectDocument,
  onOpenUpload,
}: ValidatorEvidenceDrawerProps) {
  if (!finding) {
    return (
      <div className="px-6 py-10">
        <p className="text-[12px] font-medium text-[var(--ef-text-muted)]">Investigation</p>
        <h3 className="ef-display mt-1.5 text-[18px] font-semibold text-[var(--ef-text-primary)]">
          Select a finding from the queue
        </h3>
        <p className="mt-1.5 max-w-md text-[13px] leading-relaxed text-[var(--ef-text-muted)]">
          Choose any item on the left to review what failed, compare expected and actual values, inspect contractual authority, and take authorized action.
        </p>
      </div>
    );
  }

  const activeFinding = finding;
  const normalizedFinding = normalizeValidationFinding(activeFinding);
  const expectedValue = normalizedFinding.expected?.trim() || null;
  const actualValue = normalizedFinding.actual?.trim() || null;
  const varianceValue = formatVariance(activeFinding);
  const hasConflict = Boolean(expectedValue && actualValue && expectedValue !== actualValue);
  const hasAnyStructuredComparison = Boolean(expectedValue || actualValue || varianceValue);

  const evidenceEntries = evidence.map((item) => ({
    item,
    target: buildEvidenceTarget({
      projectId: activeFinding.project_id,
      evidence: item,
      action: item.fact_id || item.field_name ? 'review' : 'inspect',
      decisionId: activeFinding.linked_decision_id,
      findingId: activeFinding.id,
    }),
  }));
  const evidenceGroups = groupEvidenceEntries(evidenceEntries);
  const primaryEvidenceGroup = findPrimaryEvidenceGroup(activeFinding, evidenceGroups);
  const documentEvidence = evidenceEntries.filter((entry) => isDocumentEvidence(entry.item));
  const primaryEvidence =
    evidenceEntries.find((entry) => entry.target.exactTarget && entry.target.href)
    ?? evidenceEntries.find((entry) => entry.target.href)
    ?? null;
  const primaryReviewHref = primaryEvidence?.target.href ?? null;
  const executionHref = executionItemProjectHref(activeFinding.project_id, executionItemId);
  const approvalLabel = findingApprovalLabel(activeFinding);
  const problemText = activeFinding.blocked_reason?.trim() || findingProblem(activeFinding);
  const gateImpact = findingGateImpact(activeFinding);
  const showDistinctGateImpact =
    Boolean(gateImpact?.trim())
    && gateImpact.trim().toLowerCase() !== problemText.trim().toLowerCase();
  const fixSteps = resolveFixSteps(activeFinding);
  const ruleExplanation = validatorRuleExplanation(activeFinding.rule_id);
  const sourceDocumentActions = resolveValidatorRuleActions({
    ruleId: activeFinding.rule_id,
    projectId: activeFinding.project_id,
    findingId: activeFinding.id,
    subjectId: activeFinding.subject_id,
    field: activeFinding.field,
    evidence: evidence.map((item) => ({ documentId: item.source_document_id, page: item.source_page })),
  }).flatMap((action) => (
    action.kind === 'open_linked_documents' || action.kind === 'upload_document' ? [action] : []
  ));
  const requiresSourceUpload = sourceDocumentActions.some((action) => action.kind === 'upload_document');
  const askAboutFindingHref = `/platform/projects/${activeFinding.project_id}?askFinding=${encodeURIComponent(activeFinding.id)}#project-ask`;
  const documentEvidenceGroups = documentEvidence.reduce<Record<string, EvidenceEntry[]>>((groups, entry) => {
    const key = classifyDocumentEvidence(entry, activeFinding);
    groups[key] = [...(groups[key] ?? []), entry];
    return groups;
  }, {});

  const displayLabel = getIssueDisplayLabel(activeFinding.rule_id, ruleExplanation?.title ?? null);
  const authorityDocuments = rankAuthorityDocuments(documents, activeFinding, evidence);

  const missingStructuredItems: string[] = [];
  if (!expectedValue) missingStructuredItems.push('expected value');
  if (!actualValue) missingStructuredItems.push('actual value');
  if (!varianceValue) missingStructuredItems.push('variance');
  if (documentEvidence.length === 0 && !loading) {
    missingStructuredItems.push('document/page anchor');
  }

  return (
    <div className="space-y-6 px-5 py-5 sm:px-6">
      {/* 1. What is wrong & Why does it matter? */}
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-[var(--ef-text-muted)]">
          <span className={`font-semibold ${severityTextClassName(activeFinding.severity)}`}>
            {SEVERITY_LABELS[activeFinding.severity]}
          </span>
          <span>·</span>
          <span>{issueCategoryLabel(activeFinding)}</span>
          <span>·</span>
          <span>{approvalLabel}</span>
          <span>·</span>
          <span>{sourceTraceLabel(activeFinding, evidence)}</span>
        </div>

        <h3 className="ef-display text-[20px] font-semibold tracking-tight text-[var(--ef-text-primary)]">
          {displayLabel.title}
        </h3>

        <div className="border-l-2 border-[var(--ef-critical)] pl-3.5">
          <p className="text-[13.5px] leading-relaxed text-[var(--ef-text-primary)]">
            {problemText}
          </p>
          {showDistinctGateImpact ? (
            <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--ef-text-secondary)]">
              {gateImpact}
            </p>
          ) : null}
        </div>
      </header>

      {/* Subject Identity & Structured Comparison */}
      <section className="space-y-3 border-t border-[var(--ef-border-subtle-a80)] pt-4" data-testid="subject-identity-summary">
        <SubjectIdentitySummary
          finding={activeFinding}
          primaryGroup={primaryEvidenceGroup}
          documents={documents}
        />
      </section>

      {hasAnyStructuredComparison ? (
        <section className="space-y-2 border-t border-[var(--ef-border-subtle-a80)] pt-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">
            {hasConflict ? 'Expected vs Actual · Conflict' : 'Expected vs Actual'}
          </p>
          <div className="grid gap-4 rounded-lg bg-[var(--ef-background-inset)] px-4 py-3 sm:grid-cols-3">
            {expectedValue ? <FlatMetricCell label="Expected (governing)" value={expectedValue} /> : null}
            {actualValue ? <FlatMetricCell label="Actual (observed)" value={actualValue} tone="critical" /> : null}
            {varianceValue ? <FlatMetricCell label="Variance" value={varianceValue} /> : null}
          </div>
          {hasConflict ? (
            <p className="text-[11.5px] text-[var(--ef-text-muted)]">
              Both values are retained until resolved.
            </p>
          ) : null}
        </section>
      ) : null}

      {/* 2. What evidence supports it & What is missing? */}
      {authorityDocuments.length > 0 ? (
        <section className="space-y-2 border-t border-[var(--ef-border-subtle-a80)] pt-4" data-testid="validator-contractual-authority">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">
              Contractual Authority &amp; Source Documents
            </p>
            <span className="ef-tabular text-[11px] text-[var(--ef-text-muted)]">
              {documents.length} in project
            </span>
          </div>
          <div className="divide-y divide-[var(--ef-border-subtle-a80)] border-y border-[var(--ef-border-subtle-a80)]">
            {authorityDocuments.map((doc) => {
              const docTitle = doc.title?.trim() || doc.name;
              const relatedEdges = documentRelationships.filter(
                (rel) => rel.source_document_id === doc.id || rel.target_document_id === doc.id,
              );
              const isGoverning =
                doc.document_role === 'governing_contract' || doc.document_type === 'contract';

              return (
                <div
                  key={doc.id}
                  className="flex items-center justify-between gap-3 py-2.5 transition hover:bg-[var(--ef-surface-hover)]/40"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--ef-text-muted)]" />
                      <p className="truncate text-[13px] font-medium text-[var(--ef-text-primary)]">
                        {docTitle}
                      </p>
                      {isGoverning ? (
                        <span className="shrink-0 text-[10.5px] font-semibold text-[var(--ef-purple-accent)]">
                          Governing
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 pl-5 text-[11.5px] text-[var(--ef-text-muted)]">
                      <span>{humanizeTruthToken(doc.document_type ?? doc.document_role ?? 'document')}</span>
                      {doc.authority_status ? (
                        <span>· {humanizeTruthToken(doc.authority_status)}</span>
                      ) : null}
                      {relatedEdges.length > 0 ? (
                        <span className="inline-flex items-center gap-1">
                          <GitBranch className="h-2.5 w-2.5" />
                          {relatedEdges.length} link{relatedEdges.length === 1 ? '' : 's'}
                        </span>
                      ) : null}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-3 text-[12px]">
                    {onInspectDocument ? (
                      <button
                        type="button"
                        onClick={() => onInspectDocument(doc)}
                        className="inline-flex items-center gap-1 font-medium text-[var(--ef-purple-accent)] transition hover:text-[var(--ef-text-primary)]"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        <span>Peek</span>
                      </button>
                    ) : null}
                    <Link
                      href={`/platform/documents/${doc.id}?projectId=${encodeURIComponent(activeFinding.project_id)}`}
                      className="font-medium text-[var(--ef-text-secondary)] transition hover:text-[var(--ef-text-primary)]"
                    >
                      Open
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* Attached Structured Evidence & Anchored Document Evidence */}
      {evidenceGroups.length > 0 ? (
        <section className="space-y-1 border-t border-[var(--ef-border-subtle-a80)] pt-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">
            Structured Evidence ({evidenceGroups.length})
          </p>
          <div className="divide-y divide-[var(--ef-border-subtle-a80)]" data-testid="assembled-evidence-blocks">
            {evidenceGroups.map((group) => {
              const populatedFields = group.entries.filter(
                (entry) => entry.item.field_name && entry.item.field_value?.trim(),
              );
              const distinctFieldNames = new Set(
                populatedFields.map((entry) => entry.item.field_name),
              );
              return (
                <div key={group.key} data-testid="evidence-record-block">
                  <HumanReviewedAuthorityNotice entries={group.entries} />
                  {populatedFields.length >= 2 && distinctFieldNames.size >= 2 ? (
                    <BusinessRecordBlock
                      group={group}
                      categoryLabel={issueCategoryLabel(activeFinding)}
                    />
                  ) : group.entries.map((entry) => (
                    <StructuredEvidenceRow
                      key={entry.item.id}
                      entry={entry}
                      categoryLabel={issueCategoryLabel(activeFinding)}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {loading || documentEvidence.length > 0 ? (
        <section className="space-y-2 border-t border-[var(--ef-border-subtle-a80)] pt-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">
            Anchored Document Evidence
          </p>
          {loading ? (
            <p className="text-[12.5px] text-[var(--ef-text-muted)]">Loading evidence...</p>
          ) : (
            <div className="space-y-3">
              {Object.entries(documentEvidenceGroups).map(([groupLabel, entries]) => (
                <div key={groupLabel} className="space-y-2">
                  <p className="text-[11px] font-medium text-[var(--ef-text-muted)]">{groupLabel}</p>
                  {entries.map((entry) => (
                    <EvidenceInspector
                      key={entry.item.id}
                      compact
                      model={buildValidatorEvidenceInspectorModel({
                        finding: activeFinding,
                        evidence: entry.item,
                        target: entry.target,
                        sourceType: groupLabel,
                        documentName: documentDisplayName(entry.item.source_document_id, documents),
                        executionHref,
                        evidenceHref: entry.target.href,
                        overrideHref: buildEvidenceHref({
                          finding: activeFinding,
                          item: entry.item,
                          action: 'manual_override',
                        }),
                      })}
                    />
                  ))}
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {/* Quiet Inline Missing Evidence Note (replaces heavy cards) */}
      {missingStructuredItems.length > 0 && !loading ? (
        <p
          data-testid="validator-evidence-availability"
          className="text-[12px] leading-relaxed text-[var(--ef-text-muted)]"
        >
          <span className="font-medium text-[var(--ef-text-secondary)]">Missing structured fields: </span>
          {missingStructuredItems.join(', ')} not retained with this finding record. Values are never inferred from prose.
        </p>
      ) : null}

      {/* 3. Contextual ForgeWing Guidance */}
      <div className="border-t border-[var(--ef-border-subtle-a80)] pt-4">
        <ValidatorForgeWingGuidance
          projectId={activeFinding.project_id}
          finding={activeFinding}
          evidence={evidence}
          documents={documents}
          hasExecutionItem={Boolean(executionItemId)}
          hasLinkedDecision={Boolean(decisionId)}
          isDiagnosticFromAttempt={isDiagnosticFromAttempt}
          requiresSourceUpload={requiresSourceUpload}
          askHref={askAboutFindingHref}
        />
      </div>

      {/* Prior Decision Context (only when a comparable resolved decision exists) */}
      {odpNote ? (
        <div className="border-t border-[var(--ef-border-subtle-a80)] pt-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">
            Prior Comparable Decision
          </p>
          <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--ef-text-secondary)]">
            {odpNote}
          </p>
        </div>
      ) : null}

      {/* Source Navigation Links (only when relevant actions exist) */}
      {(primaryReviewHref || sourceDocumentActions.length > 0 || executionItemId) ? (
        <div className="flex flex-wrap items-center gap-3 border-t border-[var(--ef-border-subtle-a80)] pt-4 text-[12px]">
          {primaryReviewHref ? (
            <Link
              href={primaryReviewHref}
              className="font-semibold text-[var(--ef-purple-accent)] transition hover:text-[var(--ef-text-primary)]"
            >
              {primaryEvidence?.target.exactTarget ? 'Inspect Evidence →' : 'Open Source Document →'}
            </Link>
          ) : null}
          {sourceDocumentActions.map((action) => (
            <Link
              key={action.kind}
              href={action.href}
              className="font-medium text-[var(--ef-text-secondary)] underline underline-offset-2 transition hover:text-[var(--ef-text-primary)]"
            >
              {action.kind === 'upload_document' ? 'Upload Document' : 'Open Linked Documents'}
            </Link>
          ))}
          {requiresSourceUpload && onOpenUpload ? (
            <button
              type="button"
              onClick={() => onOpenUpload(null)}
              className="inline-flex items-center gap-1 font-medium text-[var(--ef-purple-accent)] transition hover:text-[var(--ef-text-primary)]"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Attach file inline</span>
            </button>
          ) : null}
          {executionItemId ? (
            <Link
              href={executionHref}
              className="font-medium text-[var(--ef-text-muted)] transition hover:text-[var(--ef-text-primary)]"
            >
              Execution History
            </Link>
          ) : null}
        </div>
      ) : null}

      {/* Progressive Disclosure: Rule Details & Recommended Steps */}
      <div className="space-y-2 border-t border-[var(--ef-border-subtle-a80)] pt-4">
        {ruleExplanation ? (
          <details className="group">
            <summary className="cursor-pointer select-none text-[12px] font-medium text-[var(--ef-text-secondary)] transition hover:text-[var(--ef-text-primary)]">
              Rule overview &amp; resolution steps
            </summary>
            <div className="mt-2.5 space-y-3 pl-3 text-[12.5px] leading-relaxed text-[var(--ef-text-secondary)]">
              <section data-testid="rule-explanation">
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">
                  What This Checks
                </p>
                <p className="mt-1 font-medium text-[var(--ef-text-primary)]">{ruleExplanation.title}</p>
                <p className="mt-0.5">{ruleExplanation.explanation}</p>
              </section>
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">
                  Recommended Steps
                </p>
                <ol className="mt-1 list-decimal space-y-1 pl-4">
                  {fixSteps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
              </div>
            </div>
          </details>
        ) : (
          <details className="group">
            <summary className="cursor-pointer select-none text-[12px] font-medium text-[var(--ef-text-secondary)] transition hover:text-[var(--ef-text-primary)]">
              Recommended steps
            </summary>
            <ol className="mt-2 list-decimal space-y-1 pl-7 text-[12.5px] leading-relaxed text-[var(--ef-text-secondary)]">
              {fixSteps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </details>
        )}

        <details className="group">
          <summary className="cursor-pointer select-none text-[12px] font-medium text-[var(--ef-text-muted)] transition hover:text-[var(--ef-text-primary)]">
            Technical Details
          </summary>
          <ForgeSectionCard as="div" surface="primary" radius="sm" padding="sm" className="mt-2">
            <div className="grid gap-3 sm:grid-cols-2">
              <FlatMetricCell label="Subject" value={formatSubject(activeFinding)} />
              <FlatMetricCell label="Rule" value={activeFinding.rule_id} />
              <FlatMetricCell label="Check key" value={activeFinding.check_key} />
              {evidence.map((item) => (
                <FlatMetricCell
                  key={`technical:${item.id}`}
                  label="Evidence record ID"
                  value={item.record_id}
                />
              ))}
            </div>
          </ForgeSectionCard>
        </details>
      </div>
    </div>
  );
}
