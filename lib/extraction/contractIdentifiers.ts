// Contract identifiers and conflicting identifiers inside one document
// (project truth review item 8, 2026-12-04; corrected after the 76ae6ce
// independent audit, 2026-12-05).
//
// Every identifier occurrence is typed by the scheme its own label declares:
// a Statewide Contract (SWC) number, an Edison contract number, an agreement,
// memorandum, amendment or purchase order number, or an unqualified contract
// number. A qualified label is never re-read as a generic contract number, so
// "Statewide Contract #820" and "Edison Contract #85444" are two different
// schemes, never one conflicting value set. Plural headings ("Edison Contracts
// #85445") and listed values ("Edison Contracts #85444 and #85445") are read
// in the declared scheme.
//
// A conflict exists only when the document states two or more different
// values for the same base-contract scheme (Edison or SWC) and no occurrence
// declares that the document covers several of them. The document disagrees
// with itself, so no value is chosen: every occurrence is kept with its
// context and, when page text is available, its physical page, and the
// conflict is routed to an authorized human decision backed by issuer
// documentation. Nothing here selects, ranks or links a contract.
//
// Pure and deterministic; observations are stored as object arrays on the
// typed contract fields (never flattened into A2 fact candidates).

export type ContractIdentifierKind =
  | 'edison'
  | 'swc'
  | 'agreement'
  | 'memorandum'
  | 'amendment'
  | 'purchase_order'
  | 'contract_number';

export type ContractIdentifierOccurrence = Readonly<{
  value: string;
  /** Whitespace-collapsed text around the occurrence, as written. */
  context: string;
  /** Character offset in the collapsed text (document order). */
  offset: number;
  /** The label exactly as written, e.g. "Edison Contracts #". */
  label_text?: string;
  /** Physical page (1-based) when per-page source text was available. */
  page?: number | null;
  /** The occurrence lists several values of its scheme (a plural heading or list). */
  listed?: boolean;
  /** The source lists additional values beyond the retained evidence. */
  list_truncated?: boolean;
}>;

export type ContractIdentifierObservation = Readonly<{
  kind: ContractIdentifierKind;
  label: string;
  value: string;
  occurrences: readonly ContractIdentifierOccurrence[];
}>;

export type ContractIdentifierConflict = Readonly<{
  kind: ContractIdentifierKind;
  label: string;
  values: readonly string[];
  occurrences: readonly ContractIdentifierOccurrence[];
}>;

export type ContractIdentifierPageText = Readonly<{ page_number: number; text: string }>;

type Pattern = Readonly<{ kind: ContractIdentifierKind; label: string; re: RegExp; list?: boolean }>;

const NUMBER_MARK = String.raw`(?:#|No\.?|Nos\.?|Number|Numbers|ID)?\s*[:#]?\s*`;
const LIST_TAIL = String.raw`((?:\s*(?:,|&|and)\s*(?:#\s*)?\d{4,8}\b)*)`;

// Qualified schemes first; each claims its span so a later, less specific
// pattern cannot reinterpret it.
const PATTERNS: readonly Pattern[] = [
  {
    kind: 'edison',
    label: 'Edison contract number',
    re: new RegExp(String.raw`\bEdison\s*(?:Contracts?\s*)?${NUMBER_MARK}(\d{4,8})\b${LIST_TAIL}`, 'gi'),
    list: true,
  },
  {
    kind: 'swc',
    label: 'Statewide contract (SWC) number',
    re: new RegExp(String.raw`\b(?:Statewide\s+Contracts?|SWC)\s*${NUMBER_MARK}(\d{2,6})\b`, 'gi'),
  },
  {
    kind: 'purchase_order',
    label: 'Purchase order number',
    re: /\b(?:Purchase\s+Order|P\.\s?O\.|PO)\s*(?:#|No\.?|Number)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{2,24})\b/gi,
  },
  {
    kind: 'amendment',
    label: 'Amendment number',
    re: /\bAmendment\s*(?:#|No\.?|Number)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{0,12})\b/gi,
  },
  {
    kind: 'memorandum',
    label: 'Memorandum number',
    re: /\b(?:Memorandum\s+of\s+(?:Understanding|Agreement)|MOU|MOA)\s*(?:#|No\.?|Number)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{0,12})\b/gi,
  },
  {
    kind: 'agreement',
    label: 'Agreement number',
    re: /\bAgreement\s*(?:#|No\.?|Number)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{2,24})\b/gi,
  },
  {
    kind: 'contract_number',
    label: 'Contract number',
    re: /\bContract\s*(?:#|No\.|Number)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{2,24})\b/g,
  },
];

/** Schemes a document states about its own base contract: two values disagree. */
const CONFLICT_KINDS: ReadonlySet<ContractIdentifierKind> = new Set(['edison', 'swc']);

// A generic "Contract #" immediately qualified by a scheme word belongs to that
// scheme even if its own pattern missed it (never read it as generic).
const QUALIFIER_BEFORE = /\b(?:Edison|Statewide|SWC|State\s+wide)\s*$/i;

const CONTEXT_RADIUS = 80;
const MAX_OCCURRENCES_PER_KIND = 20;
const MAX_VALUES_PER_LIST = 8;

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ');
}

function locatePage(
  matchText: string,
  context: string,
  pages: readonly { page_number: number; flat: string }[],
): number | null {
  if (pages.length === 0) return null;
  const hits = pages.filter((page) => page.flat.includes(matchText));
  if (hits.length === 1) return hits[0]!.page_number;
  if (hits.length > 1) {
    // The same label text on several pages: prefer the page carrying the context.
    const probe = context.slice(0, 60);
    const withContext = hits.filter((page) => page.flat.includes(probe));
    return withContext.length === 1 ? withContext[0]!.page_number : null;
  }
  return null;
}

/** Every typed identifier occurrence in document order, one scheme per occurrence. */
export function findContractIdentifiers(
  text: string,
  pages: readonly ContractIdentifierPageText[] = [],
): ContractIdentifierObservation[] {
  if (!text) return [];
  const flat = collapse(text);
  const flatPages = pages
    .filter((page) => typeof page?.text === 'string' && page.text.length > 0)
    .map((page) => ({ page_number: page.page_number, flat: collapse(page.text) }));
  let claimed: Array<[number, number]> = [];
  const byKey = new Map<string, { kind: ContractIdentifierKind; label: string; value: string; occurrences: ContractIdentifierOccurrence[] }>();
  const perKind = new Map<ContractIdentifierKind, number>();

  for (const { kind, label, re, list } of PATTERNS) {
    const matched: Array<[number, number]> = [];
    let claimedIndex = 0;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(flat)) !== null) {
      const start = m.index;
      const end = m.index + m[0].length;
      while (claimedIndex < claimed.length && claimed[claimedIndex]![1] <= start) claimedIndex++;
      if (claimedIndex < claimed.length && claimed[claimedIndex]![0] < end) continue;
      if (kind === 'contract_number' && QUALIFIER_BEFORE.test(flat.slice(Math.max(0, start - 24), start))) continue;
      matched.push([start, end]);
      const used = perKind.get(kind) ?? 0;
      if (used >= MAX_OCCURRENCES_PER_KIND) continue;

      const first = m[1]!;
      const firstOffset = start + m[0].indexOf(first);
      const values = new Map([[first.toUpperCase(), firstOffset]]);
      const listLimit = Math.min(MAX_VALUES_PER_LIST, MAX_OCCURRENCES_PER_KIND - used);
      let listTruncated = false;
      if (list && m[2]) {
        const tailOffset = end - m[2].length;
        for (const extra of m[2].matchAll(/\d{4,8}/g)) {
          if (values.has(extra[0])) continue;
          if (values.size >= listLimit) {
            listTruncated = true;
            break;
          }
          values.set(extra[0], tailOffset + extra.index!);
        }
      }
      perKind.set(kind, used + values.size);
      const listed = values.size > 1 || listTruncated;
      const labelText = flat.slice(start, firstOffset).trim();
      for (const [value, valueOffset] of values) {
        const offset = valueOffset === firstOffset ? start : valueOffset;
        const valueEnd = valueOffset + value.length;
        const context = flat.slice(Math.max(0, offset - CONTEXT_RADIUS), valueEnd + CONTEXT_RADIUS).trim();
        const pageProbe = valueOffset === firstOffset
          ? flat.slice(start, valueEnd)
          : flat.slice(Math.max(start, offset - 12), valueEnd + 12).trim();
        const page = locatePage(pageProbe, context, flatPages);
        const key = `${kind}:${value}`;
        const entry = byKey.get(key) ?? { kind, label, value, occurrences: [] };
        entry.occurrences.push({
          value,
          context,
          offset,
          label_text: labelText,
          ...(flatPages.length > 0 ? { page } : {}),
          ...(listed ? { listed: true } : {}),
          ...(listTruncated ? { list_truncated: true } : {}),
        });
        byKey.set(key, entry);
      }
    }
    // Both input streams have non-overlapping spans. Sorting their union once
    // per scheme allows a forward scan for the next scheme.
    claimed = claimed.concat(matched).sort(([left], [right]) => left - right);
  }

  return [...byKey.values()].sort((a, b) => a.occurrences[0]!.offset - b.occurrences[0]!.offset);
}

/**
 * Base-contract schemes (Edison, SWC) the document states with two or more
 * different values. A scheme an occurrence explicitly lists several values of
 * is a multi-contract document, not a conflict, unless another occurrence
 * names a value outside that declared list.
 */
export function findContractIdentifierConflicts(
  text: string,
  pages: readonly ContractIdentifierPageText[] = [],
): ContractIdentifierConflict[] {
  return contractIdentifierConflictsFrom(findContractIdentifiers(text, pages));
}

export function contractIdentifierConflictsFrom(
  observations: readonly ContractIdentifierObservation[],
): ContractIdentifierConflict[] {
  const byKind = new Map<ContractIdentifierKind, ContractIdentifierObservation[]>();
  for (const observation of observations) {
    if (!CONFLICT_KINDS.has(observation.kind)) continue;
    const entries = byKind.get(observation.kind) ?? [];
    entries.push(observation);
    byKind.set(observation.kind, entries);
  }
  const conflicts: ContractIdentifierConflict[] = [];
  for (const [kind, entries] of byKind) {
    if (entries.length < 2) continue;
    if (entries.some((entry) => entry.occurrences.some((occurrence) => occurrence.list_truncated))) continue;
    const declared = new Set(
      entries.filter((entry) => entry.occurrences.some((o) => o.listed)).map((entry) => entry.value),
    );
    const outside = entries.filter((entry) => !declared.has(entry.value));
    if (declared.size > 0 && outside.length === 0) continue;
    const occurrences = entries
      .flatMap((entry) => entry.occurrences)
      .sort((a, b) => a.offset - b.offset);
    // One listed occurrence contributes one entry per value; keep it once.
    const seen = new Set<string>();
    const unique = occurrences.filter((o) => {
      const key = `${o.offset}:${o.value}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    conflicts.push({
      kind,
      label: entries[0]!.label,
      values: [...new Set(unique.map((o) => o.value))],
      occurrences: unique,
    });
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
    conflictingInformation: conflict.occurrences.map((o) =>
      `${o.value}${o.page != null ? ` (p. ${o.page})` : ''}: "…${o.context}…"`),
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

/**
 * The one decision content shared by every consumer (the persisted contract
 * skill decision and the workspace generator): a stable field key, the
 * operator prompt and reason, and the source anchors of each occurrence.
 */
export function identifierConflictDecisionContent(conflict: ContractIdentifierConflict, documentTitle: string): {
  field: string;
  title: string;
  prompt: string;
  reason: string;
  answerType: string;
  anchors: Array<{ value: string; page: number | null; snippet: string; offset: number }>;
} {
  const guidance = identifierConflictGuidance(conflict, documentTitle);
  return {
    field: `contract_identifier:${conflict.kind}`,
    title: `Conflicting ${conflict.label.toLowerCase()} in one document`,
    prompt: `${guidance.issue} Obtain issuer documentation and record an authorized decision with that evidence.`,
    reason: [
      `Conflicting identifiers within one document: ${guidance.conflictingInformation.join(' | ')}`,
      `Recommended documentation: ${guidance.recommendedDocumentation.join(' ')}`,
      `Decision requirements: ${guidance.decisionRequirements.join(' ')}`,
    ].join(' '),
    answerType: 'authorized decision with evidence (no automatic selection)',
    anchors: conflict.occurrences.map((o) => ({
      value: o.value,
      page: o.page ?? null,
      snippet: o.context,
      offset: o.offset,
    })),
  };
}

/** Validated conflicts from a stored typed_fields.identifier_conflicts value. */
export function identifierConflictsFromTypedFields(typed: unknown): ContractIdentifierConflict[] {
  const value = (typed as { identifier_conflicts?: unknown } | null | undefined)?.identifier_conflicts;
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is ContractIdentifierConflict =>
    entry != null && typeof entry === 'object'
    && CONFLICT_KINDS.has((entry as ContractIdentifierConflict).kind)
    && Array.isArray((entry as ContractIdentifierConflict).values)
    && (entry as ContractIdentifierConflict).values.length > 1
    && Array.isArray((entry as ContractIdentifierConflict).occurrences));
}
