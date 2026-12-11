import { contractCeilingDay, type ContractCeilingDetermination } from '@/lib/contracts/contractCeilingApplicability';
import { classifyContractualAuthority, contractualAuthorityLabel } from '@/lib/contracts/instrumentAuthority';
import type { CeilingBilling } from '@/lib/validator/exposure';
import {
  isRuleEnabled, makeEvidenceInput, makeFinding, readRowNumber, readRowString, rowIdentifier,
  structuredRowEvidenceInput,
  type FindingEvidenceInput, type ProjectValidatorInput, type ValidatorFactRecord, type ValidatorFindingResult,
} from '@/lib/validator/shared';

const CATEGORY = 'financial_integrity';
const NTE_MISSING_RULE_ID = 'FINANCIAL_NTE_FACT_MISSING';
const NTE_EXCEEDED_RULE_ID = 'FINANCIAL_NTE_EXCEEDED';
const NTE_APPROACHING_RULE_ID = 'FINANCIAL_NTE_APPROACHING';
const TOTAL_KEYS = ['total_amount', 'invoice_total', 'billed_amount'] as const;
const DATE_KEYS = ['invoice_date', 'date'] as const;

type Determination = ContractCeilingDetermination<ValidatorFactRecord>;
type Selected = Extract<Determination, { status: 'selected' }>;
const cents = (value: number) => Math.round(value * 100);
const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

function documentEvidence(documentId: string, field: string, note: string, page?: number | null): FindingEvidenceInput {
  return makeEvidenceInput({
    evidence_type: 'document', source_document_id: documentId, source_page: page,
    record_id: documentId, field_name: field, note,
  });
}

function ceilingEvidence(ceiling: Selected): FindingEvidenceInput[] {
  const { instrument, role, retroactive } = ceiling.step;
  return [
    ...(instrument.fact?.evidence ?? []).map(makeEvidenceInput),
    documentEvidence(instrument.documentId, 'contract_ceiling',
      role === 'base' ? 'Original governing contract limit.'
        : retroactive ? 'Amendment ceiling applies from its stated retroactive effective date.'
          : 'Amendment states the governing revised ceiling.', instrument.basisPage),
  ];
}

export function runContractCeilingRules(input: ProjectValidatorInput, options: {
  rateBasedCeiling: boolean;
  ceilingBilling?: CeilingBilling;
}): ValidatorFindingResult[] {
  const ceiling = input.factLookups.contractCeiling;
  if (!ceiling) return [];

  const findings: ValidatorFindingResult[] = [];
  const enabled = (rule: string) => isRuleEnabled(input.ruleStateByRuleId, rule);
  const gap = (params: {
    subjectType: 'project' | 'document' | 'invoice'; subjectId: string; field: string;
    expected: string; actual?: string | null; note: string; evidence: FindingEvidenceInput[];
    info?: boolean;
    reviewRequired?: boolean;
  }) => {
    if (!enabled(NTE_MISSING_RULE_ID)) return;
    const { note, info, reviewRequired, ...details } = params;
    findings.push(makeFinding({
      ...details, projectId: input.project.id, ruleId: NTE_MISSING_RULE_ID, category: CATEGORY,
      // Subject remains routable. Include the field and scope in persistence
      // identity because one instrument can have multiple independent gaps.
      checkKeyQualifier: details.field === 'nte_amount' ? undefined : [details.subjectType, details.field].join(':'),
      severity: info ? 'info' : 'warning', blockedReason: note, actionEligible: true,
      ...(reviewRequired ? { approvalGateEffect: 'requires_operator_review' as const } : {}),
    }));
  };
  const recordById = new Map((input.precedenceFamilies ?? []).flatMap((family) => family.documents)
    .map((document) => [document.id, document] as const));
  for (const excluded of ceiling.excluded) {
    if (excluded.reason === 'not_yet_effective') continue;
    if (excluded.reason === 'correspondence' || excluded.reason === 'not_binding') {
      // A proposed change is not a change: the governing ceiling stands. The
      // operator is pointed at the instrument that would carry it.
      const record = recordById.get(excluded.documentId);
      const label = record ? contractualAuthorityLabel(classifyContractualAuthority(record)) : 'document';
      const note = `This ${label} states a ceiling change but does not establish contractual authority, so the governing ceiling is unchanged. `
        + 'Attach the executed amendment or change order and link it with Modifies Contract in Linked Documents, or record the decision on this finding.';
      gap({
        subjectType: 'document', subjectId: excluded.documentId, field: 'ceiling_change_authority',
        expected: 'Executed instrument linked to the governing contract',
        actual: excluded.amount == null ? 'Ceiling change stated without a revised total' : `Proposed amount ${money(excluded.amount)}`,
        note, evidence: [documentEvidence(excluded.documentId, 'ceiling_change_authority', note)], info: true,
      });
      continue;
    }
    const link = excluded.reason === 'not_linked';
    const field = link ? 'amendment_link' : 'ceiling_instrument_identity';
    const note = link
      ? 'Use Modifies Contract in Linked Documents to link this executed amendment to the agreement it changes.'
      : 'Verify the contractor and contract number in the cited source. Correct the source fact or remove the incorrect relationship.';
    gap({
      subjectType: 'document', subjectId: excluded.documentId, field,
      expected: link ? 'Executed amendment linked to the governing contract' : 'Evidence of the same contractor and contract',
      actual: excluded.detail ?? (excluded.amount == null ? null : 'Document amount ' + money(excluded.amount)),
      note, evidence: [documentEvidence(excluded.documentId, field, note)], info: link,
    });
  }

  // Consolidate historical and current gaps for the same field and subject.
  const authorityGaps = new Map<string, {
    field: string; documentId: string; documentIds: Set<string>; days: Set<string>; expected: string; note: string; page?: number | null;
  }>();
  const recordAuthorityGap = (result: Determination, day: string) => {
    if (result.status === 'selected' || result.status === 'unavailable'
      || (result.status === 'unverified' && result.field === 'ceiling_instrument_identity')) return;
    const docIds = result.status === 'estimate' ? [result.step.instrument.documentId] : result.documentIds;
    const field = result.status === 'undated' ? 'effective_date'
      : result.status === 'conflict' ? 'ceiling_in_effect'
        : result.status === 'unverified' ? result.field : 'ceiling_basis';
    const expected = field === 'effective_date' ? 'One verified effective date'
      : field === 'ceiling_in_effect' ? 'One governing ceiling with resolved precedence'
        : field === 'ceiling_amount_role' ? 'Explicit revised contractual ceiling total'
          : 'Evidence that the stated amount is a binding limit';
    const note = field === 'effective_date' ? 'Verify or correct the effective date on the cited instrument.'
      : field === 'ceiling_in_effect' ? 'Review the conflicting evidence and resolve Modifies Contract or document precedence in Linked Documents.'
        : field === 'ceiling_amount_role'
          ? 'Review the amount clause. A change by a stated amount does not supply the revised total. Cite the revised total in the executed instrument.'
          : result.status === 'estimate'
            ? 'The cited amount is an estimate. A review of the reading does not establish a binding limit. Cite the clause establishing the limit.'
            : 'Review the document and cite the clause establishing the binding limit.';
    for (const documentId of docIds) {
      const key = [documentId, field].join(':');
      const item = authorityGaps.get(key) ?? {
        field, documentId, documentIds: new Set(), days: new Set(), expected, note,
        page: result.status === 'estimate' ? result.step.instrument.basisPage : null,
      };
      for (const id of docIds) item.documentIds.add(id);
      item.days.add(day);
      authorityGaps.set(key, item);
    }
  };
  const today = input.factLookups.ceilingEvaluationDate ?? new Date().toISOString().slice(0, 10);
  recordAuthorityGap(ceiling, today);
  if (ceiling.status === 'unavailable' && !options.rateBasedCeiling) {
    gap({
      subjectType: 'project', subjectId: input.project.id, field: 'nte_amount',
      expected: 'Binding governing contract ceiling', actual: 'missing',
      note: ceiling.reason === 'not_yet_effective'
        ? 'No governing ceiling is in effect as of the evaluation date.'
        : 'Review the governing agreement and its ceiling evidence in Linked Documents.',
      evidence: input.familyDocumentIds.contract.map((id) =>
        documentEvidence(id, 'contract_ceiling', 'Contract family instrument.')), info: true,
    });
  }

  const entries = options.ceilingBilling?.entries ?? input.invoices.map((row) => ({
    row, amount: readRowNumber(row, TOTAL_KEYS), id: rowIdentifier(row, ['id', 'invoice_id', 'invoice_number'], 'invoice'),
  }));
  const invoiceEvidence = (entry: typeof entries[number], field: string, value: unknown, note: string) =>
    structuredRowEvidenceInput({ evidenceType: 'invoice', row: entry.row ?? {}, fieldName: field, fieldValue: value, note });
  const byDay = new Map<string, typeof entries[number][]>();
  let complete = !options.ceilingBilling?.conflictingInvoiceIds.size && entries.length > 0;
  for (const entry of entries) {
    const row = entry.row ?? {};
    const invoiceId = readRowString(row, ['id', 'invoice_id']) ?? entry.id;
    const day = contractCeilingDay(readRowString(row, DATE_KEYS));
    if (day == null || day > today || entry.amount == null) {
      complete = false;
      const field = day == null || day > today ? 'invoice_date' : 'billed_amount';
      gap({
        subjectType: 'invoice', subjectId: invoiceId, field,
        expected: field === 'invoice_date' ? 'Verified invoice date through the evaluation date' : 'Evidence-backed billed amount',
        note: 'Review the cited invoice. Until its billing date and amount are established, dated cumulative billing is incomplete.',
        reviewRequired: ceiling.status === 'selected',
        evidence: [structuredRowEvidenceInput({ evidenceType: 'invoice', row, fieldName: field, fieldValue: null,
          note: 'Invoice could not be included in dated cumulative billing.' })],
      });
      continue;
    }
    const dayEntries = byDay.get(day) ?? [];
    dayEntries.push(entry);
    byDay.set(day, dayEntries);
  }
  if (options.ceilingBilling?.conflictingInvoiceIds.size) {
    gap({
      subjectType: 'project', subjectId: input.project.id, field: 'ceiling_billing_identity',
      expected: 'One dated billed record per invoice', note: 'Resolve the conflicting invoice identities before comparing cumulative billing.',
      evidence: entries.flatMap((entry) => entry.row && options.ceilingBilling?.conflictingInvoiceIds.has(entry.id)
        ? [structuredRowEvidenceInput({ evidenceType: 'invoice', row: entry.row, fieldName: 'invoice_number',
          fieldValue: readRowString(entry.row, ['invoice_number']), note: 'Conflicting billing record.' })] : []),
    });
  }
  // Direct rule callers do not have the exposure ledger. Require complete
  // agreement with their billed input before making a dated assertion.
  if (!options.ceilingBilling && (input.projectTotals.billed_total == null
    || cents(input.projectTotals.billed_total) !== entries.reduce((sum, entry) => sum + cents(entry.amount ?? 0), 0))) {
    complete = false;
    gap({
      subjectType: 'project', subjectId: input.project.id, field: 'ceiling_billing_coverage',
      expected: 'Invoice dates and amounts that account for recorded billing',
      note: 'Reconcile the dated billing coverage before comparing billing against the contract ceiling.', evidence: [],
    });
  }

  let cumulative = 0;
  let exceeded = false;
  let last: Selected | null = null;
  for (const [day, dayEntries] of [...byDay].sort(([left], [right]) => left.localeCompare(right))) {
    const applicable = input.factLookups.ceilingAsOf?.(day);
    if (applicable) recordAuthorityGap(applicable, day);
    if (applicable?.status === 'unavailable' && (applicable.reason === 'not_yet_effective' || ceiling.status === 'selected')) {
      for (const entry of dayEntries) {
        const invoiceId = readRowString(entry.row ?? {}, ['id', 'invoice_id']) ?? entry.id;
        gap({
          subjectType: 'invoice', subjectId: invoiceId, field: 'ceiling_invoice_period',
          expected: 'Contractual ceiling authority for the billed date', actual: day,
          note: 'Verify the invoice date and governing instrument’s effective date. Ceiling coverage for this billing date requires review.',
          evidence: [invoiceEvidence(entry, 'invoice_date', day, 'No enforceable ceiling is established on this billing date.'),
            ...(ceiling.status === 'selected' ? ceilingEvidence(ceiling) : [])],
          reviewRequired: true,
        });
      }
    }
    if (!complete) continue;
    cumulative += dayEntries.reduce((sum, entry) => sum + cents(entry.amount!), 0);
    last = applicable?.status === 'selected' ? applicable : null;
    if (!last || cumulative <= cents(last.amount)) continue;
    exceeded = true;
    if (!enabled(NTE_EXCEEDED_RULE_ID)) continue;
    for (const entry of dayEntries) {
      const row = entry.row ?? {};
      findings.push(makeFinding({
        projectId: input.project.id, ruleId: NTE_EXCEEDED_RULE_ID, category: CATEGORY, severity: 'critical',
        subjectType: 'invoice', subjectId: readRowString(row, ['id', 'invoice_id']) ?? entry.id,
        field: 'billed_total', expected: last.amount, actual: cumulative / 100,
        variance: (cumulative - cents(last.amount)) / 100, varianceUnit: 'USD',
        blockedReason: 'Cumulative billing through ' + day + ' (' + money(cumulative / 100)
          + ') exceeds the ' + money(last.amount) + ' contractual ceiling in effect on that date.',
        evidence: [
          invoiceEvidence(entry, 'total_amount', entry.amount, 'Billed amount included in the date’s cumulative total.'),
          makeEvidenceInput({ evidence_type: 'summary', record_id: input.project.id, field_name: 'billed_total',
            field_value: cumulative / 100, note: 'Cumulative billed total through ' + day + ' across the dated ledger.' }),
          ...ceilingEvidence(last),
        ],
      }));
    }
  }

  for (const item of authorityGaps.values()) {
    gap({
      subjectType: 'document', subjectId: item.documentId, field: item.field,
      expected: item.expected, note: item.note,
      evidence: [...item.documentIds].sort().map((documentId) => documentEvidence(
        documentId, item.field, 'Determination affected on ' + item.days.size + ' evaluation or billing date(s).',
        documentId === item.documentId ? item.page : null,
      )),
    });
  }
  if (complete && !exceeded && last && ceiling.status === 'selected' && enabled(NTE_APPROACHING_RULE_ID)
    && last.step.instrument.documentId === ceiling.step.instrument.documentId
    && cumulative * 10 > cents(ceiling.amount) * 8) {
    findings.push(makeFinding({
      projectId: input.project.id, ruleId: NTE_APPROACHING_RULE_ID, category: CATEGORY, severity: 'info',
      subjectType: 'project', subjectId: input.project.id, field: 'billed_total',
      expected: ceiling.amount, actual: cumulative / 100,
      variance: (cents(ceiling.amount) - cumulative) / 100, varianceUnit: 'USD', evidence: ceilingEvidence(ceiling),
    }));
  }
  return findings;
}
