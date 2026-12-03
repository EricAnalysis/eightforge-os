import { isContractCeilingFieldKey } from '@/lib/documentFactOverrides';

const RETIRE = 'If it does not govern this project, mark it superseded in Document precedence or remove it from the project.';

/** The operator-facing name of a correctable field (shared with the Validator's field links). */
export function correctableFieldLabel(fieldKey: string): string {
  return isContractCeilingFieldKey(fieldKey) ? 'contract ceiling (NTE)' : fieldKey.replaceAll('_', ' ');
}

/**
 * V1 D-4: the operator action for a validation run paused by a required
 * document's unavailable evidence. `correctableFieldKeys` comes from the refusal:
 * non-null only when the document's evidence is awaiting review and current
 * source-bound corrections can admit it; then it names the fields still to
 * correct. Otherwise a correction cannot release the run. Presentation only.
 *
 * R-7 / R-9 / C-1 (2026-12-01): since R-9 the document page's source-bound
 * correction (facts/override, the one admission counts) is the "Correct value"
 * button, or "Add value" when nothing was extracted. "Override authority" is a
 * different control: it opens Document precedence. So the action names the
 * correction buttons, never "Override".
 */
export function pausedValidationActionText(correctableFieldKeys: readonly string[] | null): string {
  if (correctableFieldKeys === null) {
    return `Reprocess the document. ${RETIRE} Then revalidate. A correction alone does not release this document.`;
  }
  const record = correctableFieldKeys.length === 0
    ? 'On this document, use Correct value (or Add value) on a missing contract ceiling or contract date you can verify from the source'
    : `On this document, use Correct value (or Add value) on each of these facts: ${correctableFieldKeys.map(correctableFieldLabel).join(', ')}`;
  return `${record}, then revalidate. ${RETIRE}`;
}
