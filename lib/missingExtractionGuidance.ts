import { isContractCeilingFieldKey } from '@/lib/documentFactOverrides';

/**
 * Missing-extraction guidance (Phase 4, 2026-12-01). Deterministic: it uses
 * only the reasons the extraction pipeline already recorded for the field
 * (`missing_source_context`) and the field's key. It never says the value is
 * absent from the document: a missing extraction means EightForge found no
 * supported value, not that none exists.
 */
export type MissingExtractionGuidance = Readonly<{
  headline: string;
  /** What happened, without claiming absence. */
  statement: string;
  /** The pipeline's recorded reasons, or an explicit "none recorded". */
  reasons: readonly string[];
  /** What was and was not inspected. */
  inspected: string;
  /** Ordered next steps, using the existing controls. */
  nextSteps: readonly string[];
}>;

/** Where a field's value is usually stated (also used by the Validator's confirmed-missing finding). */
export function likelySourceDocument(fieldKey: string): string {
  const key = fieldKey.toLowerCase();
  if (isContractCeilingFieldKey(fieldKey) || /ceiling|nte|not_to_exceed/.test(key)) {
    return 'the contract, or an amendment or change order that states the ceiling';
  }
  if (/rate|price|unit_cost/.test(key)) return 'the rate schedule or price sheet';
  if (/date|term|expir/.test(key)) return 'the executed contract or the amendment that sets this date';
  if (/invoice/.test(key)) return 'the invoice';
  return 'the document that states this value';
}

export function missingExtractionGuidance(input: Readonly<{
  fieldKey: string;
  fieldLabel: string;
  missingSourceContext: readonly string[];
  anchorCount: number;
}>): MissingExtractionGuidance {
  const reasons = input.missingSourceContext.filter((reason) => reason.trim().length > 0);
  return {
    headline: `Why ${input.fieldLabel} is missing`,
    statement: `EightForge did not extract a supported value for ${input.fieldLabel} from this document. That does not mean the value is absent: it can be on a page or in a layout the extraction could not read.`,
    reasons: reasons.length > 0 ? reasons : ['The extraction recorded no specific reason for this field.'],
    inspected: input.anchorCount > 0
      ? 'The extraction captured source locations for this field but no usable value; check them in the viewer.'
      : 'The extraction read this document\'s text but captured no source location for this field. Pages it could not read are listed under Failure diagnostics on this page.',
    nextSteps: [
      'Check the source pages in the viewer (and the page text) for the value.',
      'If it is on this document, use Add value; you can select its text or mark its region so the correction carries its location.',
      `If it is stated elsewhere, it is usually in ${likelySourceDocument(input.fieldKey)}: open that document in the project, or upload it if the project does not have it.`,
      'If this field does not apply to this document, use Confirm missing.',
    ],
  };
}
