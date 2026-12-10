import type {
  ContractCeilingDetermination,
  ContractCeilingExclusion,
} from '@/lib/contracts/contractCeilingApplicability';
import {
  isRuleEnabled,
  makeEvidenceInput,
  makeFinding,
  readRowNumber,
  readRowString,
  rowIdentifier,
  structuredRowEvidenceInput,
  toNumber,
  type FindingEvidenceInput,
  type ProjectValidatorInput,
  type ValidatorFactRecord,
  type ValidatorFindingResult,
} from '@/lib/validator/shared';

/**
 * Contract ceiling findings: the project's billing against the contractual
 * ceiling that applies to it, and every reason that ceiling cannot be settled.
 *
 * The ceiling itself is decided once, in the Validator's fact lookups
 * (`contractCeiling` / `ceilingAsOf`); this pack only reads it. Invoice totals
 * are summed in integer cents. Each check_key (rule:subject) is emitted at most
 * once: persistence keeps one open finding per check_key, so the project-level
 * outcomes are mutually exclusive and instrument and invoice gaps sit on their
 * own document or invoice subject.
 */

const CATEGORY = 'financial_integrity';
const INVOICE_TOTAL_KEYS = ['total_amount', 'invoice_total', 'billed_amount'] as const;
const INVOICE_DATE_KEYS = ['invoice_date', 'date'] as const;
const INVOICE_LINE_VALIDATION_TOTAL_KEYS = ['line_total', 'extended_amount', 'total_amount', 'amount'] as const;

type Determination = ContractCeilingDetermination<ValidatorFactRecord>;

const cents = (value: number) => Math.round(value * 100);
const dollars = (value: number) => Number((value / 100).toFixed(2));
const money = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

function documentEvidence(documentId: string, note: string, fieldName: string | null = null): FindingEvidenceInput {
  return makeEvidenceInput({
    evidence_type: 'document',
    source_document_id: documentId,
    record_id: documentId,
    field_name: fieldName,
    note,
  });
}

function billedEvidence(input: ProjectValidatorInput): FindingEvidenceInput[] {
  if (input.invoiceLines.length > 0) {
    return input.invoiceLines.slice(0, 5).map((row) => structuredRowEvidenceInput({
      evidenceType: 'invoice_line',
      row,
      fieldName: 'line_total',
      fieldValue: readRowNumber(row, INVOICE_LINE_VALIDATION_TOTAL_KEYS),
      note: 'Invoice line contributes to the billed total considered by the validator.',
    }));
  }
  return input.invoices.slice(0, 5).map((row) => structuredRowEvidenceInput({
    evidenceType: 'invoice',
    row,
    fieldName: 'total_amount',
    fieldValue: readRowNumber(row, INVOICE_TOTAL_KEYS),
    note: 'Invoice total contributes to the billed total fallback used by the validator.',
  }));
}

/** The governing instrument's ceiling citation: its fact evidence, else the document. */
function ceilingEvidence(input: ProjectValidatorInput, ceiling: Determination | null): FindingEvidenceInput[] {
  if (ceiling && (ceiling.status === 'selected' || ceiling.status === 'estimate')) {
    const { instrument, role, direction, priorAmount } = ceiling.step;
    const facts = (instrument.fact?.evidence ?? []).map((evidence) => makeEvidenceInput(evidence));
    const note = role === 'base'
      ? 'Governing contract states the original ceiling.'
      : `Amendment in the contract's amends chain sets the ceiling (${direction}`
        + `${priorAmount != null ? ` from the original ${money(priorAmount)}` : ''}).`;
    return [...facts, documentEvidence(instrument.documentId, note, 'contract_ceiling')];
  }
  return (input.factLookups.nteFact?.evidence ?? []).map((evidence) => makeEvidenceInput(evidence));
}

const EXCLUSION_COPY: Record<ContractCeilingExclusion['reason'], string> = {
  party_mismatch: 'names a different contractor than the governing contract',
  contract_number_mismatch: 'names a different contract number than the governing contract',
  not_linked: 'is not linked to the governing contract as Modifies Contract',
  correspondence: 'is correspondence (a proposal), not an executed contract instrument',
  not_yet_effective: 'takes effect later',
};

function exclusionFindings(input: ProjectValidatorInput, ceiling: Determination): ValidatorFindingResult[] {
  const governingAmount = ceiling.status === 'selected' || ceiling.status === 'estimate' ? ceiling.amount : null;
  const seen = new Set<string>();
  const findings: ValidatorFindingResult[] = [];
  for (const exclusion of ceiling.excluded) {
    if (exclusion.reason === 'not_yet_effective' || seen.has(exclusion.documentId)) continue;
    // An unlinked instrument stating the same ceiling changes nothing.
    if ((exclusion.reason === 'not_linked' || exclusion.reason === 'correspondence')
      && (exclusion.amount == null || (governingAmount != null && cents(exclusion.amount) === cents(governingAmount)))) continue;
    seen.add(exclusion.documentId);
    const identity = exclusion.reason === 'party_mismatch' || exclusion.reason === 'contract_number_mismatch';
    findings.push(makeFinding({
      projectId: input.project.id,
      ruleId: 'FINANCIAL_NTE_FACT_MISSING',
      category: CATEGORY,
      severity: identity ? 'warning' : 'info',
      subjectType: 'document',
      subjectId: exclusion.documentId,
      field: identity ? 'ceiling_instrument_identity' : 'amendment_link',
      expected: identity
        ? 'Amendment of the same contractor and contract as the governing contract'
        : 'Executed amendment linked to the governing contract',
      actual: exclusion.detail ?? (exclusion.amount != null ? `states ${money(exclusion.amount)}` : null),
      blockedReason: `This document ${EXCLUSION_COPY[exclusion.reason]}, so its ceiling`
        + `${exclusion.amount != null ? ` of ${money(exclusion.amount)}` : ''} does not change the contract ceiling. `
        + (identity
          ? 'Remove the Modifies Contract link or correct the contractor or contract number on the cited document.'
          : 'If it is an executed amendment of this contract, link it to the governing contract as Modifies Contract.'),
      actionEligible: true,
      evidence: [documentEvidence(exclusion.documentId, `Excluded from the contract ceiling: ${EXCLUSION_COPY[exclusion.reason]}.`)],
    }));
  }
  return findings;
}

type DatedCeilingCoverage = {
  findings: ValidatorFindingResult[];
  /** Every invoice is dated, has a total, the totals account for the billed total, and each date has an enforceable ceiling. */
  complete: boolean;
  /** Some invoice's cumulative billing exceeded the ceiling in effect on its own date. */
  anyExceeded: boolean;
};

/**
 * V1-06: each invoice is held to the ceiling in effect on its own date, with
 * cumulative billing through that invoice. A later increase does not cover an
 * invoice billed past the ceiling it was billed under (reported on the invoice
 * when that ceiling is below the current one); a later decrease is not applied
 * to earlier billing. An amendment with no effective date leaves the dated
 * ceiling undetermined and is named; an invoice with no date against a ceiling
 * that changed over time is a coverage gap; an estimate is never enforced.
 */
function datedCeilingCoverage(
  input: ProjectValidatorInput,
  currentCeiling: number | null,
  billedTotal: number | null,
): DatedCeilingCoverage {
  const ceilingAsOf = input.factLookups.ceilingAsOf;
  const empty: DatedCeilingCoverage = { findings: [], complete: false, anyExceeded: false };
  if (!ceilingAsOf) return empty;

  // One entry per invoice: a repeated row counts once; conflicting totals fail closed.
  const byInvoice = new Map<string, { row: ProjectValidatorInput['invoices'][number]; date: string | null; totalCents: number | null }>();
  let complete = true;
  for (const row of input.invoices) {
    const key = rowIdentifier(row, ['id', 'invoice_id', 'invoice_number'], 'invoice');
    const amount = readRowNumber(row, INVOICE_TOTAL_KEYS);
    const date = readRowString(row, [...INVOICE_DATE_KEYS]);
    const entry = { row, date: date != null && Number.isFinite(Date.parse(date)) ? date : null,
      totalCents: amount == null ? null : cents(amount) };
    const existing = byInvoice.get(key);
    if (existing && (existing.totalCents !== entry.totalCents || existing.date !== entry.date)) complete = false;
    if (!existing) byInvoice.set(key, entry);
  }
  const entries = [...byInvoice.entries()];
  if (entries.some(([, entry]) => entry.totalCents == null)) complete = false;
  const ledgerCents = entries.reduce((sum, [, entry]) => sum + (entry.totalCents ?? 0), 0);
  if (billedTotal == null || ledgerCents !== cents(billedTotal)) complete = false;

  const exceededEnabled = isRuleEnabled(input.ruleStateByRuleId, 'FINANCIAL_NTE_EXCEEDED');
  const missingEnabled = isRuleEnabled(input.ruleStateByRuleId, 'FINANCIAL_NTE_FACT_MISSING');
  const findings: ValidatorFindingResult[] = [];
  const undatedAmendments = new Map<string, string[]>();
  const conflicts = new Map<string, { documentIds: readonly string[]; dates: string[] }>();
  let anyExceeded = false;
  let cumulative = 0;
  const dated = entries
    .filter(([, entry]) => entry.date != null && entry.totalCents != null)
    .sort(([leftKey, left], [rightKey, right]) =>
      Date.parse(left.date!) - Date.parse(right.date!) || leftKey.localeCompare(rightKey));
  for (const [invoiceId, entry] of dated) {
    cumulative += entry.totalCents!;
    const ceiling = ceilingAsOf(entry.date!);
    if (ceiling.status === 'undated') {
      for (const documentId of ceiling.documentIds) {
        undatedAmendments.set(documentId, [...(undatedAmendments.get(documentId) ?? []), entry.date!]);
      }
      complete = false;
      continue;
    }
    if (ceiling.status === 'conflict') {
      const key = [...ceiling.documentIds].sort().join('|');
      const existing = conflicts.get(key) ?? { documentIds: [...ceiling.documentIds].sort(), dates: [] };
      existing.dates.push(entry.date!);
      conflicts.set(key, existing);
      complete = false;
      continue;
    }
    if (ceiling.status !== 'selected') { complete = false; continue; }
    const ceilingCents = cents(ceiling.amount);
    if (cumulative <= ceilingCents) continue;
    anyExceeded = true;
    if (!exceededEnabled || (currentCeiling != null && ceilingCents >= cents(currentCeiling))) continue;
    const { instrument, retroactive } = ceiling.step;
    findings.push(makeFinding({
      projectId: input.project.id,
      ruleId: 'FINANCIAL_NTE_EXCEEDED',
      category: CATEGORY,
      severity: 'critical',
      subjectType: 'invoice',
      subjectId: invoiceId,
      field: 'billed_total',
      expected: ceiling.amount,
      actual: dollars(cumulative),
      variance: dollars(cumulative - ceilingCents),
      varianceUnit: 'USD',
      blockedReason: `Billing through ${entry.date} (${money(dollars(cumulative))}) exceeds the ${money(ceiling.amount)} ceiling `
        + `in effect on that date. A ceiling raised later does not apply to it retroactively.`,
      evidence: [
        structuredRowEvidenceInput({
          evidenceType: 'invoice',
          row: entry.row,
          fieldName: 'total_amount',
          fieldValue: dollars(entry.totalCents!),
          note: `Invoice dated ${entry.date}; cumulative billed through it ${money(dollars(cumulative))}.`,
        }),
        ...(instrument.fact?.evidence ?? []).map((evidence) => makeEvidenceInput(evidence)),
        documentEvidence(instrument.documentId,
          `Sets the ceiling in effect on ${entry.date}${retroactive ? ' (retroactively, by its stated effective date)' : ''}.`,
          'contract_ceiling'),
      ],
    }));
  }

  if (missingEnabled) {
    for (const [documentId, dates] of [...undatedAmendments.entries()].sort(([left], [right]) => left.localeCompare(right))) {
      findings.push(makeFinding({
        projectId: input.project.id,
        ruleId: 'FINANCIAL_NTE_FACT_MISSING',
        category: CATEGORY,
        severity: 'warning',
        subjectType: 'document',
        subjectId: documentId,
        field: 'effective_date',
        expected: 'Stated effective date of an amendment that changes the ceiling',
        actual: 'not stated',
        blockedReason: `The ceiling in effect on ${plural(dates.length, 'invoice date')} cannot be determined: this amendment `
          + 'changes the ceiling but states no effective date. It is not assumed effective on execution or retroactive. '
          + 'Correct its effective date through a document fact correction.',
        actionEligible: true,
        evidence: [documentEvidence(documentId, `Amendment with no effective date; invoice dates affected: ${dates.join(', ')}.`, 'effective_date')],
      }));
    }
    for (const conflict of conflicts.values()) {
      findings.push(makeFinding({
        projectId: input.project.id,
        ruleId: 'FINANCIAL_NTE_FACT_MISSING',
        category: CATEGORY,
        severity: 'warning',
        subjectType: 'document',
        subjectId: conflict.documentIds[0]!,
        field: 'ceiling_in_effect',
        expected: 'One governing ceiling in effect on each invoice date',
        actual: `conflicting: ${plural(conflict.documentIds.length, 'instrument')}`,
        blockedReason: `Instruments in effect on ${plural(conflict.dates.length, 'invoice date')} state different ceilings and `
          + 'nothing ranks one above the others. Set the document precedence or link the later amendment as Modifies Contract to the one it changes.',
        actionEligible: true,
        evidence: conflict.documentIds.map((documentId) =>
          documentEvidence(documentId, `States a ceiling in effect on ${conflict.dates.join(', ')}.`, 'contract_ceiling')),
      }));
    }
    // An undated invoice is a coverage gap only where the ceiling changed over time.
    const earliest = ceilingAsOf('1900-01-01');
    const varies = earliest.status !== 'selected' || currentCeiling == null || cents(earliest.amount) !== cents(currentCeiling);
    for (const [invoiceId, entry] of entries) {
      if (entry.date != null || entry.totalCents == null) continue;
      complete = false;
      if (!varies) continue;
      findings.push(makeFinding({
        projectId: input.project.id,
        ruleId: 'FINANCIAL_NTE_FACT_MISSING',
        category: CATEGORY,
        severity: 'warning',
        subjectType: 'invoice',
        subjectId: invoiceId,
        field: 'invoice_date',
        expected: 'Invoice date, to place the invoice against a ceiling that changed over time',
        actual: 'not stated',
        blockedReason: 'The ceiling in effect when this invoice was billed cannot be determined because it has no invoice date. '
          + 'It still counts toward cumulative billing. Correct the invoice date on the cited invoice.',
        actionEligible: true,
        evidence: [structuredRowEvidenceInput({
          evidenceType: 'invoice',
          row: entry.row,
          fieldName: 'invoice_date',
          fieldValue: null,
          note: 'Invoice with no usable invoice date.',
        })],
      }));
    }
  } else if (entries.some(([, entry]) => entry.date == null)) {
    complete = false;
  }
  return { findings, complete, anyExceeded };
}

/**
 * Billing against the contractual ceiling. `rateBasedCeiling`: the contract
 * prices by schedule with no total ceiling, so a missing amount is expected.
 */
export function runContractCeilingRules(
  input: ProjectValidatorInput,
  options: { rateBasedCeiling: boolean },
): ValidatorFindingResult[] {
  const findings: ValidatorFindingResult[] = [];
  const ceiling = input.factLookups.contractCeiling ?? null;
  const billedTotal = input.projectTotals.billed_total;
  const missingEnabled = isRuleEnabled(input.ruleStateByRuleId, 'FINANCIAL_NTE_FACT_MISSING');
  const nte = ceiling
    ? (ceiling.status === 'selected' ? ceiling.amount : null)
    : toNumber(input.factLookups.nteFact?.value ?? null);

  if (ceiling && missingEnabled) findings.push(...exclusionFindings(input, ceiling));

  if (ceiling?.status === 'conflict') {
    if (missingEnabled) {
      findings.push(makeFinding({
        projectId: input.project.id,
        ruleId: 'FINANCIAL_NTE_FACT_MISSING',
        category: CATEGORY,
        severity: 'warning',
        subjectType: 'project',
        subjectId: input.project.id,
        field: 'contract_ceiling',
        expected: 'One governing contract ceiling',
        actual: `conflicting: ${plural(ceiling.documentIds.length, 'instrument')}`,
        blockedReason: 'Amendments in the contract chain state different ceilings and nothing ranks one above the others, '
          + 'so no ceiling is enforced. Set the document precedence or link the later amendment as Modifies Contract to the one it changes.',
        actionEligible: true,
        evidence: ceiling.documentIds.map((documentId) =>
          documentEvidence(documentId, 'States a competing contract ceiling.', 'contract_ceiling')),
      }));
    }
  } else if (ceiling?.status === 'estimate') {
    if (missingEnabled) {
      const over = billedTotal != null && cents(billedTotal) > cents(ceiling.amount);
      findings.push(makeFinding({
        projectId: input.project.id,
        ruleId: 'FINANCIAL_NTE_FACT_MISSING',
        category: CATEGORY,
        severity: 'warning',
        subjectType: 'project',
        subjectId: input.project.id,
        field: 'ceiling_basis',
        expected: 'Binding not-to-exceed amount',
        actual: `estimate: ${money(ceiling.amount)}`,
        blockedReason: `The contract states ${money(ceiling.amount)} as an estimate, not as a not-to-exceed amount, so it is not `
          + `enforced as the ceiling${over && billedTotal != null ? ` (billed ${money(billedTotal)} is above the estimate)` : ''}. `
          + 'Confirm the binding ceiling, or confirm this amount as the ceiling, through a contract fact review.',
        actionEligible: true,
        evidence: [...billedEvidence(input), ...ceilingEvidence(input, ceiling)],
      }));
    }
  } else if (nte == null && !options.rateBasedCeiling && missingEnabled) {
    findings.push(makeFinding({
      projectId: input.project.id,
      ruleId: 'FINANCIAL_NTE_FACT_MISSING',
      category: CATEGORY,
      severity: 'info',
      subjectType: 'project',
      subjectId: input.project.id,
      field: 'nte_amount',
      expected: 'extracted NTE fact',
      actual: 'missing',
      blockedReason: 'NTE not extracted - contract may need review',
      actionEligible: true,
      evidence: input.familyDocumentIds.contract.map((documentId) =>
        documentEvidence(documentId, 'Contract document linked for NTE extraction.')),
    }));
  }

  const coverage = datedCeilingCoverage(input, nte, billedTotal);
  findings.push(...coverage.findings);

  if (nte == null || billedTotal == null) return findings;

  // A ceiling lowered later is not applied to earlier billing: when every
  // invoice is dated, accounts for the billed total and stayed within the
  // ceiling in effect on its own date, the current (lower) ceiling raises no overrun.
  const historicallyWithinDatedCeilings = coverage.complete && !coverage.anyExceeded;
  const evidence = [...billedEvidence(input), ...ceilingEvidence(input, ceiling)];
  if (cents(billedTotal) > cents(nte)) {
    if (!historicallyWithinDatedCeilings && isRuleEnabled(input.ruleStateByRuleId, 'FINANCIAL_NTE_EXCEEDED')) {
      findings.push(makeFinding({
        projectId: input.project.id,
        ruleId: 'FINANCIAL_NTE_EXCEEDED',
        category: CATEGORY,
        severity: 'critical',
        subjectType: 'project',
        subjectId: input.project.id,
        field: 'billed_total',
        expected: nte,
        actual: billedTotal,
        variance: dollars(cents(billedTotal) - cents(nte)),
        varianceUnit: 'USD',
        evidence,
      }));
    }
  } else if (cents(billedTotal) * 10 > cents(nte) * 8
    && isRuleEnabled(input.ruleStateByRuleId, 'FINANCIAL_NTE_APPROACHING')) {
    findings.push(makeFinding({
      projectId: input.project.id,
      ruleId: 'FINANCIAL_NTE_APPROACHING',
      category: CATEGORY,
      severity: 'info',
      subjectType: 'project',
      subjectId: input.project.id,
      field: 'billed_total',
      expected: nte,
      actual: billedTotal,
      variance: dollars(cents(nte) - cents(billedTotal)),
      varianceUnit: 'USD',
      evidence,
    }));
  }
  return findings;
}
