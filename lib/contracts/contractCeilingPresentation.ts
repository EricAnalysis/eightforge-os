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
  | { kind: 'applicability_unresolved'; statedAmount: number }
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
    return "Contractual applicability unresolved · Stated NTE " + currency.format(note.statedAmount);
  }
  return 'Additional authorization required for an increase';
}

export function contractCeilingNoteSource(note: ContractCeilingPresentation): string {
  return note.documentName + ' · Ceiling on page ' + note.amountPage;
}

export function isContractCeilingQuestion(question: string): boolean {
  return /\b(?:ceiling|n\.?\s*t\.?\s*e|not[\s\p{Pd}]+to[\s\p{Pd}]+exceed|contract(?:ual)?\s+(?:cap|limit)|maximum\s+(?:amount\s+)?payable)\b/iu.test(question);
}

export function formatContractCeilingNote(note: ContractCeilingPresentation): string {
  return [contractCeilingNoteTitle(note), '“' + note.condition + '”', contractCeilingNoteSource(note)].join('\n');
}
