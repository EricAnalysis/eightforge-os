import { likelySourceDocument } from '@/lib/missingExtractionGuidance';
import { makeFinding, type ProjectValidatorInput, type ValidatorFindingResult } from '@/lib/validator/shared';

export const PACK_OPERATOR_CONFIRMED_MISSING = 'operator_confirmed_missing';
export const RULE_OPERATOR_CONFIRMED_MISSING = 'SOURCES_OPERATOR_CONFIRMED_MISSING';

/**
 * F-3 (founder decision, 2026-12-02). A required document was admitted to this
 * run because the operator finished reviewing it, confirming some withheld
 * fields as missing from the source. Confirmation completes review; it is not
 * evidence. No value exists for these fields, so:
 *  - checks that need the value keep their own semantics (they see it missing);
 *  - each field is reported here as an open finding, so the project is never
 *    reported as fully cleared while that governing evidence is unavailable;
 *  - the finding names the document, the field, the review and its source, and
 *    where the value is usually stated (the same guidance Document Review shows).
 */
export function runOperatorConfirmedMissingRules(input: ProjectValidatorInput): ValidatorFindingResult[] {
  return (input.operatorConfirmedMissing ?? []).map((entry) => {
    const label = entry.fieldKey.replace(/_/g, ' ');
    const where = likelySourceDocument(entry.fieldKey);
    return makeFinding({
      projectId: input.project.id,
      ruleId: RULE_OPERATOR_CONFIRMED_MISSING,
      category: 'required_sources',
      severity: 'warning',
      subjectType: 'document_field',
      subjectId: `${entry.documentId}:${entry.fieldKey}`,
      field: entry.fieldKey,
      expected: `${label} stated by a governing source document`,
      actual: 'confirmed missing by operator review; no value',
      decisionEligible: true,
      actionEligible: true,
      evidence: [{
        evidence_type: 'operator_confirmed_missing',
        source_document_id: entry.documentId,
        record_id: entry.reviewId,
        field_name: entry.fieldKey,
        field_value: {
          review_id: entry.reviewId, reviewed_by: entry.reviewedBy, reviewed_at: entry.reviewedAt,
          reviewed_source_sha256: entry.reviewedSourceSha256,
          publication_id: entry.publicationId, generation_id: entry.generationId,
        },
        note: `An operator confirmed ${label} is missing from this document, so it was admitted to this run without a value. `
          + `Checks that need ${label} stay unresolved. It is usually stated in ${where}: upload or link that document, `
          + 'or correct the value on this document if it is there.',
      }],
    });
  });
}
