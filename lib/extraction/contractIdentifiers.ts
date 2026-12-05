// Conflicting contract identifiers inside one document (project truth review
// item 8, 2026-12-04). Example class: an MOU heading names Edison #85445 while
// its purpose sentence names #85444. The document itself disagrees, so no
// value is chosen: every occurrence is kept with its context, and the
// conflict is routed to an authorized human decision backed by issuer
// documentation. Nothing here selects, ranks or links a contract.
//
// Pure and deterministic; observations are stored as an object array on the
// typed contract fields (never flattened into A2 fact candidates).

export type ContractIdentifierKind = 'edison' | 'swc' | 'contract_number';

export type ContractIdentifierOccurrence = Readonly<{
  value: string;
  /** Whitespace-collapsed text around the occurrence, as written. */
  context: string;
  /** Character offset in the collapsed text (document order). */
  offset: number;
}>;

export type ContractIdentifierConflict = Readonly<{
  kind: ContractIdentifierKind;
  label: string;
  values: readonly string[];
  occurrences: readonly ContractIdentifierOccurrence[];
}>;

const IDENTIFIER_PATTERNS: ReadonlyArray<{ kind: ContractIdentifierKind; label: string; re: RegExp }> = [
  { kind: 'edison', label: 'Edison contract number', re: /\bEdison\s*(?:Contract\s*)?(?:#|No\.?|Number|ID)?\s*[:#]?\s*(\d{4,8})\b/gi },
  { kind: 'swc', label: 'Statewide contract (SWC) number', re: /\bSWC\s*(?:#|No\.?|Number)?\s*[:#]?\s*(\d{2,6})\b/gi },
  { kind: 'contract_number', label: 'Contract number', re: /\bContract\s*(?:#|No\.|Number)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{2,24})\b/g },
];

const CONTEXT_RADIUS = 80;

/** Identifier kinds that appear with two or more distinct values in the text. */
export function findContractIdentifierConflicts(text: string): ContractIdentifierConflict[] {
  if (!text) return [];
  const flat = text.replace(/\s+/g, ' ');
  const conflicts: ContractIdentifierConflict[] = [];
  for (const { kind, label, re } of IDENTIFIER_PATTERNS) {
    re.lastIndex = 0;
    const occurrences: ContractIdentifierOccurrence[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(flat)) !== null && occurrences.length < 20) {
      const value = m[1]!.toUpperCase();
      occurrences.push({
        value,
        context: flat.slice(Math.max(0, m.index - CONTEXT_RADIUS), Math.min(flat.length, m.index + m[0].length + CONTEXT_RADIUS)).trim(),
        offset: m.index,
      });
    }
    const values = [...new Set(occurrences.map((o) => o.value))];
    if (values.length > 1) conflicts.push({ kind, label, values, occurrences });
  }
  return conflicts;
}

/**
 * Operator guidance for one conflict: what is wrong, where, what documentation
 * settles it, and what the decision must record. The guidance recommends; it
 * never picks a value, and an AI proposal is not an approval.
 */
export function identifierConflictGuidance(conflict: ContractIdentifierConflict, documentTitle: string): {
  issue: string;
  conflictingInformation: string[];
  recommendedDocumentation: string[];
  decisionRequirements: string[];
} {
  return {
    issue: `${documentTitle} states ${conflict.values.length} different ${conflict.label.toLowerCase()} values `
      + `(${conflict.values.join(' vs ')}). The document disagrees with itself, so EightForge does not choose one.`,
    conflictingInformation: conflict.occurrences.map((o) => `${o.value}: "…${o.context}…"`),
    recommendedDocumentation: [
      'A corrected or reissued copy of this document from the issuing office that states one identifier.',
      'Written confirmation from the contracting authority of the governing base contract and its identifier.',
      'The signed base contract whose identifier this document amends or supplements.',
    ],
    decisionRequirements: [
      'Recorded by an authorized person, not by automation or an AI proposal.',
      'Cites the documentation relied on (attach or anchor it).',
      'Until recorded, both identifiers stay as written and no relationship or precedence is inferred from either.',
    ],
  };
}
