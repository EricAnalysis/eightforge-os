/** Source-backed display only. This is deliberately separate from fact and summary values. */
export type ContractCeilingPresentation = {
  documentId: string;
  documentName: string;
  publicationId: string;
  generationId: string;
  amountPage: number;
  condition: string;
} & (
  | { kind: 'authorization_conditional'; statedAmount: number }
  // The source both fixes the ceiling and describes it as estimated or
  // provisional; the stated amount is held from governing authority.
  | {
    kind: 'applicability_unresolved';
    statedAmount: number;
    /**
     * Set when a governing amendment qualifies another document's ceiling: the
     * note's document, publication, generation, page and condition are the
     * amendment's sentence; the stated amount is in this document.
     */
    statedDocumentId?: string;
    statedDocumentName?: string;
    /** Set when the stated amount is an operator correction, not the document's own statement. */
    statedOrigin?: 'human_correction';
  }
  | { kind: 'future_increase' }
);

/** A notice for a stated amount that does not govern (held from authority). */
export function isHeldCeilingNote(note: ContractCeilingPresentation | null | undefined):
  note is Extract<ContractCeilingPresentation, { statedAmount: number }> {
  return note?.kind === 'authorization_conditional' || note?.kind === 'applicability_unresolved';
}

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function contractCeilingNoteTitle(note: ContractCeilingPresentation): string {
  if (note.kind === 'authorization_conditional') {
    return "Authorization conditional · Stated NTE " + currency.format(note.statedAmount);
  }
  if (note.kind === 'applicability_unresolved') {
    return "Contractual applicability unresolved · " + (note.statedOrigin === 'human_correction' ? 'Operator-corrected NTE ' : 'Stated NTE ')
      + currency.format(note.statedAmount);
  }
  return 'Additional authorization required for an increase';
}

export function contractCeilingNoteSource(note: ContractCeilingPresentation): string {
  if (note.kind === 'applicability_unresolved' && note.statedDocumentId) {
    return note.documentName + ' · Qualification on page ' + note.amountPage
      + (note.statedDocumentName ? ' · Ceiling stated in ' + note.statedDocumentName : '');
  }
  return note.documentName + ' · Ceiling on page ' + note.amountPage;
}

/** V1 operational continuity (C-1): why a governing source holds the ceiling, in operator words. */
export function ceilingHoldReasonText(reason: string): string {
  switch (reason) {
    case 'stale': return 'its verified evidence was revoked or is out of date';
    case 'failed': return 'its processing failed';
    case 'uninitialized': return 'it has not been processed';
    case 'pending_evidence_review':
    case 'evidence_qualified_partial': return 'its ceiling evidence is not fully verified';
    case 'qualification_read_failed': return 'its amendment conditions could not be read';
    case 'conflict': return 'it states a ceiling that conflicts with another governing amendment';
    case 'applicability_unresolved': return 'it qualifies the stated ceiling, so its applicability is unresolved';
    default: return 'its current evidence is unavailable';
  }
}

/** The existing operator action that can resolve the hold. */
export function ceilingHoldActionText(reason: string): string {
  switch (reason) {
    case 'stale':
    case 'failed':
    case 'uninitialized': return 'Reprocess the document, or, if it does not govern this project, mark it superseded in Document precedence or remove it from the project.';
    case 'pending_evidence_review':
    case 'evidence_qualified_partial': return 'Review the source; if you can confirm the ceiling, use Correct value (or Add value) on its contract ceiling fact to record a source-bound correction.';
    case 'qualification_read_failed': return 'Revalidate the project; if this persists, review the document.';
    case 'conflict': return 'Set precedence or supersede one amendment in Document precedence.';
    case 'applicability_unresolved': return 'Review this amendment; if you can confirm the applicable ceiling, use Correct value (or Add value) on its contract ceiling fact to record a source-bound correction.';
    default: return 'Review the document.';
  }
}

export type CeilingHoldExplanation = Readonly<{ kind: 'unavailable' | 'conflict' | 'unresolved';
  sources: readonly Readonly<{ documentId: string; documentName: string | null; reason: string }>[] }>;

/** One line per responsible document: name, reason and the supported action. */
export function formatCeilingHold(hold: CeilingHoldExplanation): string[] {
  return hold.sources.map((source) => `${source.documentName ?? 'A governing document'}: `
    + `${ceilingHoldReasonText(source.reason)}. ${ceilingHoldActionText(source.reason)}`);
}

export function isContractCeilingQuestion(question: string): boolean {
  return /\b(?:ceiling|n\.?\s*t\.?\s*e|not[\s\p{Pd}]+to[\s\p{Pd}]+exceed|contract(?:ual)?\s+(?:cap|limit)|maximum\s+(?:amount\s+)?payable)\b/iu.test(question);
}

export function formatContractCeilingNote(note: ContractCeilingPresentation): string {
  return [contractCeilingNoteTitle(note), '“' + note.condition + '”', contractCeilingNoteSource(note)].join('\n');
}
