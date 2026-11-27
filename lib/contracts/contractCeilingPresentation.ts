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
  | { kind: 'future_increase' }
);


const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function contractCeilingNoteTitle(note: ContractCeilingPresentation): string {
  return note.kind === 'authorization_conditional'
    ? "Authorization conditional · Stated NTE " + currency.format(note.statedAmount)
    : 'Additional authorization required for an increase';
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
