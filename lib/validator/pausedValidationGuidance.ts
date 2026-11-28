import { isContractCeilingFieldKey } from '@/lib/documentFactOverrides';

const RETIRE = 'If it does not govern this project, mark it superseded in Document precedence or remove it from the project.';

function fieldLabel(fieldKey: string): string {
  return isContractCeilingFieldKey(fieldKey) ? 'contract ceiling (NTE)' : fieldKey.replaceAll('_', ' ');
}

/**
 * V1 D-4: the operator action for a validation run paused by a required
 * document's unavailable evidence. `correctableFieldKeys` comes from the refusal:
 * non-null only when the document's evidence is awaiting review and current
 * source-bound corrections can admit it; then it names the fields still to
 * correct. Otherwise a correction cannot release the run. Presentation only.
 */
export function pausedValidationActionText(correctableFieldKeys: readonly string[] | null): string {
  if (correctableFieldKeys === null) {
    return `Reprocess the document. ${RETIRE} Then revalidate. A correction alone does not release this document.`;
  }
  const record = correctableFieldKeys.length === 0
    ? 'Record a source-bound correction on this document for a missing contract ceiling or contract date you can verify from the source'
    : `Record a source-bound correction on this document for: ${correctableFieldKeys.map(fieldLabel).join(', ')}`;
  return `${record}, then revalidate. ${RETIRE}`;
}
