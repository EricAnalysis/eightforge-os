import { makeFinding, type ProjectValidatorInput, type ValidatorFindingResult } from '@/lib/validator/shared';

/**
 * V1-11 / R-25: a rate document withheld from pricing because it belongs to a
 * party other than the project's contractor, or names no party where competing
 * bidders exist. Each finding names the document and the contractor value that
 * decided it; the action is a contractor_name fact correction on that document
 * (or on the contract when the project contractor is unknown).
 */

export const PACK_RATE_SCHEDULE_PARTY_PARTITION = 'rate_schedule_party_partition';
export const RULE_RATE_DOCUMENT_PARTY_WITHHELD = 'RATE_DOCUMENT_WITHHELD_FOR_PARTY';

const REASON_TEXT = {
  contract_applicability_unproven: 'its relationship to the governing contract is unproven',
  other_party: 'its contractor is a different party than the project contractor',
  party_unattributed: 'it names no contractor, and rate documents from more than one party exist',
  project_contractor_unknown: 'rate documents name more than one party and the project contractor is not established',
} as const;

const NEXT_STEP = {
  contract_applicability_unproven: 'Verify the governing contract and its incorporated schedule in Linked Documents.',
  other_party: 'If this document belongs to the contract holder, correct its contractor_name fact.',
  party_unattributed: 'Set this document\'s contractor_name fact to the party that submitted it.',
  project_contractor_unknown: 'Set the contractor_name fact on the governing contract.',
} as const;

export function runRateSchedulePartyPartitionRules(input: ProjectValidatorInput): ValidatorFindingResult[] {
  return (input.rateSchedulePartyWithheld ?? []).map((entry) => {
    const contractDocumentId = input.governingDocumentIds.contract[0] ?? null;
    const target = entry.reason === 'project_contractor_unknown' && contractDocumentId ? contractDocumentId : entry.documentId;
    const applicabilityUnknown = entry.reason === 'contract_applicability_unproven';
    return makeFinding({
      projectId: input.project.id,
      ruleId: RULE_RATE_DOCUMENT_PARTY_WITHHELD,
      category: 'financial_integrity',
      severity: 'warning',
      subjectType: 'document',
      subjectId: entry.documentId,
      field: applicabilityUnknown ? 'contract_applicability' : 'contractor_name',
      expected: applicabilityUnknown ? 'Incorporation into the current governing contract'
        : entry.projectContractor ?? 'established project contractor',
      actual: applicabilityUnknown ? 'Contract applicability unproven'
        : entry.documentContractor ?? 'no contractor named',
      decisionEligible: true,
      actionEligible: !applicabilityUnknown,
      evidence: [{
        evidence_type: 'rate_document_party_partition',
        source_document_id: target,
        record_id: entry.documentId,
        field_name: applicabilityUnknown ? 'contract_applicability' : 'contractor_name',
        field_value: {
          reason: entry.reason,
          document_contractor: entry.documentContractor,
          project_contractor: entry.projectContractor,
          withheld_row_ids: entry.withheldRowIds,
        },
        note: `${entry.withheldRowIds.length} rate row(s) withheld from pricing: ${REASON_TEXT[entry.reason]}. `
          + NEXT_STEP[entry.reason],
      }],
    });
  });
}

export const RULE_MANUAL_RATE_LINK_HELD = 'MANUAL_RATE_LINK_HELD';

const HELD_LINK_TEXT = {
  duplicate_active_links: 'more than one active manual link exists for this invoice line',
  rate_row_not_current: 'the linked rate row is no longer among the governing, party-consistent rates (it was withheld, superseded or reprocessed away)',
  rate_row_other_document: 'the linked row id now belongs to a different document',
  rate_row_unpriced: 'the linked rate row has no proven rate',
  rate_row_changed: 'the linked description, unit or price changed or is incomplete',
  invoice_line_not_current: 'the invoice line is unavailable, ambiguous or belongs to a different document',
  rate_row_inapplicable: 'the linked row conflicts with the current invoice dimensions',
  source_identity_unavailable: 'the current source version or processing timestamp is unavailable',
  source_changed: 'the invoice or contract source was updated after the link was made',
} as const;

/**
 * FRI acceptance (V1-11): a manual rate link is a choice among current
 * authoritative rows. One that no longer resolves is held, not priced from
 * the link's snapshot, and the operator re-links against current rows.
 */
export function runManualRateLinkHeldRules(input: ProjectValidatorInput): ValidatorFindingResult[] {
  return (input.manualRateLinksHeld ?? []).map((entry) => makeFinding({
    projectId: input.project.id,
    ruleId: RULE_MANUAL_RATE_LINK_HELD,
    category: 'financial_integrity',
    severity: 'warning',
    subjectType: 'invoice_line',
    subjectId: entry.invoiceLineSubjectId,
    field: 'manual_rate_link',
    expected: 'A manual link to a current governing rate row',
    actual: entry.reason,
    decisionEligible: true,
    actionEligible: true,
    evidence: [{
      evidence_type: 'manual_rate_link',
      source_document_id: entry.contractDocumentId,
      record_id: entry.contractRateRowId,
      field_name: 'contract_rate_row_id',
      field_value: { link_id: entry.linkId, reason: entry.reason },
      note: `Manual rate link held: ${HELD_LINK_TEXT[entry.reason]}. Choose the rate again from the current rows.`,
    }],
  }));
}
