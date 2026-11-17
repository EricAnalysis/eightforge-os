import { makeFinding, type ProjectValidatorInput, type ValidatorFindingResult } from '@/lib/validator/shared';

export const PACK_AUTHORED_RATE_ROW_QUARANTINE = 'authored_rate_row_quarantine';
export const RULE_AUTHORED_RATE_ROW_UNVERIFIED = 'FINANCIAL_AUTHORED_RATE_ROW_UNVERIFIED';

export function runAuthoredRateRowQuarantineRules(
  input: ProjectValidatorInput,
): ValidatorFindingResult[] {
  return [...authoredQuarantineFindings(input), ...guardedRateRowFindings(input)];
}

/**
 * Guarded serving (Gate 3): a machine rate row its document's current
 * contract_rate_rows generation did not verify is withheld from pricing. Same
 * rule as an authored-unverified row: not source-verified, so quarantined
 * and surfaced, never counted, and never a clean result (P-C).
 */
function guardedRateRowFindings(input: ProjectValidatorInput): ValidatorFindingResult[] {
  return (input.guardedRateRowWithheld ?? []).map((row) => makeFinding({
    projectId: input.project.id,
    ruleId: RULE_AUTHORED_RATE_ROW_UNVERIFIED,
    category: 'financial_integrity',
    severity: 'critical',
    subjectType: 'contract_rate_row',
    subjectId: `${row.documentId}:${row.rowId}`,
    field: 'rate_row_evidence',
    expected: 'rate row verified by the current rate-row generation',
    actual: `withheld: ${row.reason}`,
    blockedReason: `guarded_rate_row_withheld: ${row.reason}`,
    decisionEligible: true,
    actionEligible: true,
    evidence: [{
      evidence_type: 'guarded_rate_row_withheld',
      source_document_id: row.documentId,
      source_page: row.page,
      record_id: row.rowId,
      field_name: 'rate',
      field_value: { reason: row.reason, status: row.status, description: row.description,
        candidate_rate: row.candidateRate, publication_id: row.publicationId, generation_id: row.generationId,
        alias_document_ids: row.aliasDocumentIds ?? [] },
      note: `Rate row withheld from pricing: ${row.reason} (rate-row authority ${row.status}). `
        + 'A candidate rate is shown for review only; it is not used. Record a reviewed value or re-extract the source.',
    }],
  }));
}

function authoredQuarantineFindings(input: ProjectValidatorInput): ValidatorFindingResult[] {
  return input.factLookups.rateScheduleItems.flatMap((item) => {
    const quarantine = item.authored_quarantine;
    if (!item.authored_unverified || !quarantine) return [];

    const subjectId = `${item.source_document_id}:${item.record_id}`;
    return [
      makeFinding({
        projectId: input.project.id,
        ruleId: RULE_AUTHORED_RATE_ROW_UNVERIFIED,
        category: 'financial_integrity',
        severity: 'critical',
        subjectType: 'contract_rate_row',
        subjectId,
        field: 'authored_unverified',
        expected: 'source-verified rate row',
        actual: `${quarantine.finding}: authored-unverified`,
        blockedReason: `${quarantine.finding}: ${quarantine.reason}`,
        decisionEligible: true,
        actionEligible: true,
        evidence: [
          {
            evidence_type: 'authored_rate_row_quarantine',
            source_document_id: item.source_document_id,
            record_id: item.record_id,
            field_name: 'authored_unverified',
            field_value: true,
            note: `${quarantine.finding}: ${quarantine.reason} ${quarantine.evidence}`,
          },
        ],
      }),
    ];
  });
}
