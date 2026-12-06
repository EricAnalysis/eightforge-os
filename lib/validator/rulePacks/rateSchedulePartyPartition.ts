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
  other_party: 'its contractor is a different party than the project contractor',
  party_unattributed: 'it names no contractor, and rate documents from more than one party exist',
  project_contractor_unknown: 'rate documents name more than one party and the project contractor is not established',
} as const;

const NEXT_STEP = {
  other_party: 'If this document belongs to the contract holder, correct its contractor_name fact.',
  party_unattributed: 'Set this document\'s contractor_name fact to the party that submitted it.',
  project_contractor_unknown: 'Set the contractor_name fact on the governing contract.',
} as const;

export function runRateSchedulePartyPartitionRules(input: ProjectValidatorInput): ValidatorFindingResult[] {
  return (input.rateSchedulePartyWithheld ?? []).map((entry) => {
    const contractDocumentId = input.governingDocumentIds.contract[0] ?? null;
    const target = entry.reason === 'project_contractor_unknown' && contractDocumentId ? contractDocumentId : entry.documentId;
    return makeFinding({
      projectId: input.project.id,
      ruleId: RULE_RATE_DOCUMENT_PARTY_WITHHELD,
      category: 'financial_integrity',
      severity: 'warning',
      subjectType: 'document',
      subjectId: entry.documentId,
      field: 'contractor_name',
      expected: entry.projectContractor ?? 'established project contractor',
      actual: entry.documentContractor ?? 'no contractor named',
      decisionEligible: true,
      actionEligible: true,
      evidence: [{
        evidence_type: 'rate_document_party_partition',
        source_document_id: target,
        record_id: entry.documentId,
        field_name: 'contractor_name',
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
