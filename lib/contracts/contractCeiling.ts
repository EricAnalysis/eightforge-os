import type { ContractCeilingType } from '@/lib/contracts/types';

export const RATE_BASED_CEILING_EVIDENCE_REGEXES: readonly RegExp[] = [
  /\ball\s+rates?\s+in\s+exhibit\s+[a-z]\b[\s\S]{0,160}\bnot[-\s]+to[-\s]+exceed(?:\s+rates?)?\b/i,
  /\b(?:unit prices?|rates?|pricing table|price schedule|schedule(?:\s+of\s+rates)?|line items?)\b[\s\S]{0,120}\b(?:shall\s+be|are|is|will\s+be|deemed|considered)\b[\s\S]{0,80}\bnot[-\s]+to[-\s]+exceed\b/i,
  /\b(?:not[-\s]+to[-\s]+exceed|nte)\b[\s\S]{0,120}\b(?:unit prices?|rates?|pricing table|price schedule|schedule(?:\s+of\s+rates)?|line items?|exhibit\s+[a-z])\b/i,
  /\b(?:not[-\s]+to[-\s]+exceed|nte)\s+rates?\b/i,
];

function normalizeSearchText(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

export function isRatePriceNoCeilingMachineClassification(
  value: string | null | undefined,
): boolean {
  return value === 'rate_price_no_ceiling';
}

export function hasRateBasedCeilingLanguage(text: string | null | undefined): boolean {
  const haystack = normalizeSearchText(text);
  if (!haystack) return false;
  return RATE_BASED_CEILING_EVIDENCE_REGEXES.some((regex) => regex.test(haystack));
}

export function classifyContractCeiling(params: {
  totalCeilingAmount?: number | null;
  machineClassification?: string | null;
  text?: string | null;
  rateSchedulePresent?: boolean;
}): ContractCeilingType {
  if (
    typeof params.totalCeilingAmount === 'number'
    && Number.isFinite(params.totalCeilingAmount)
  ) {
    return 'total';
  }

  if (isRatePriceNoCeilingMachineClassification(params.machineClassification)) {
    return 'rate_based';
  }

  const rateBasedLanguageDetected = hasRateBasedCeilingLanguage(params.text);
  if (rateBasedLanguageDetected && params.rateSchedulePresent !== false) {
    return 'rate_based';
  }

  return 'none';
}

export function contractCeilingDisplay(type: ContractCeilingType): string {
  switch (type) {
    case 'total':
      return 'Total contract ceiling stated';
    case 'rate_based':
      return 'Rate based ceiling per schedule';
    default:
      return 'No explicit ceiling';
  }
}

export function contractCeilingSummary(type: ContractCeilingType): string {
  switch (type) {
    case 'total':
      return 'Total contract ceiling stated';
    case 'rate_based':
      return 'No total ceiling stated; Exhibit A rates are not to exceed';
    default:
      return 'No explicit ceiling';
  }
}

/**
 * How the source states a ceiling amount:
 * - `binding`: as a not-to-exceed, maximum, cap or ceiling;
 * - `estimate`: only as an estimated (anticipated, projected) liability, value
 *   or cost, which is not an enforceable limit without supporting authority;
 * - `stated`: the amount was not found with either label (unchanged behavior).
 */
export type ContractCeilingAmountBasis = 'binding' | 'estimate' | 'stated' | 'increase_by' | 'decrease_by';

export type ContractCeilingAmountBasisResult = Readonly<{
  basis: ContractCeilingAmountBasis;
  /** The page whose label decided the basis; null for `stated`. */
  page: number | null;
  /** The label text as written, for the citation note. */
  label: string | null;
}>;

const BINDING_CEILING_LABEL_RE =
  /\b(?:not[\s-]+to[\s-]+exceed|nte|shall\s+not\s+exceed|(?:maximum|max\.?)\s+(?:contract\s+)?(?:amount|sum|price|value|payable|liability|compensation)|maximum\s+amount\s+payable|contract\s+(?:ceiling|limit|cap)|ceiling\s+(?:amount|for\s+this\s+contract)|aggregate\s+cap|contractual\s+limit)\b/gi;
const ESTIMATE_CEILING_LABEL_RE =
  /\b(?:estimated\s+(?:total\s+)?(?:contract\s+)?(?:liability|value|amount|cost|price|total|sum|expenditure)|(?:engineer'?s|cost)\s+estimate|(?:anticipated|projected|approximate)\s+(?:total\s+)?(?:contract\s+)?(?:liability|value|amount|cost))\b/gi;
// Consume each numeric run once. Starting at a digit avoids rescanning whitespace
// for every possible prefix. Clause matching below operates on bounded slices.
const MONEY_TOKEN_RE = /\d+(?:,\d+)*(?:\.\d+)?/g;
const INCREASE_BY_RE = /\b(?:increase[ds]?|increasing|raise[ds]?|raising|add(?:ition(?:al)?|ed|s)?)\b[^.;\n\d$]{0,42}\b(?:by|of)\b[\s:($]*$/i;
const DECREASE_BY_RE = /\b(?:decrease[ds]?|decreasing|reduc(?:e[ds]?|ing|tion)|deduct(?:ed|ion)?)\b[^.;\n\d$]{0,42}\b(?:by|of)\b[\s:($]*$/i;
const DELTA_AFTER_RE = /^\s+((?:increase|decrease|reduction|addition|deduction))\s+(?:in|to|from)\b/i;
const CEILING_CHANGE_WITHOUT_TOTAL_RE = /\b(?:not[-\s]+to[-\s]+exceed|nte|ceiling|maximum\s+(?:liability|amount))\b[^\n.;]{0,64}\b(?:increas(?:e[ds]?|ing)|decreas(?:e[ds]?|ing)|reduc(?:e[ds]?|ing|tion)|chang(?:e[ds]?|ing)|amended)\b/i;
const LABEL_WINDOW_BEFORE = 100;
const LABEL_WINDOW_AFTER = 48;

export function namesUnresolvedCeilingChange(text: string): boolean {
  return CEILING_CHANGE_WITHOUT_TOTAL_RE.test(text);
}

function amountCents(value: number): number {
  return Math.round(value * 100);
}

function lastLabel(text: string, pattern: RegExp): string | null {
  let found: string | null = null;
  for (const match of text.matchAll(pattern)) found = match[0];
  return found;
}

/**
 * Classify how the source states a ceiling amount from its own page text. Each
 * occurrence of the exact amount (to the cent) is read with the label in the
 * same clause just before it (or a not-to-exceed right after it). A binding
 * statement anywhere wins; an amount stated only as an estimate is an
 * estimate. Deterministic and text-only: nothing is inferred from position or
 * size.
 */
export function classifyContractCeilingAmountBasis(params: {
  amount: number;
  pages: readonly Readonly<{ page: number; text: string }>[];
}): ContractCeilingAmountBasisResult {
  if (!Number.isFinite(params.amount)) return { basis: 'stated', page: null, label: null };
  const wanted = amountCents(params.amount);
  const results = new Map<ContractCeilingAmountBasis, ContractCeilingAmountBasisResult>();
  for (const { page, text } of params.pages) {
    for (const match of text.matchAll(MONEY_TOKEN_RE)) {
      if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(match[0])) continue;
      const value = Number(match[0].replace(/,/g, ''));
      if (!Number.isFinite(value) || amountCents(value) !== wanted) continue;
      const start = match.index;
      const end = start + match[0].length;
      if (/[\w.-]/.test(text[start - 1] ?? '') || /[\w%]/.test(text[end] ?? '')) continue;
      const rawBefore = text.slice(Math.max(0, start - LABEL_WINDOW_BEFORE), start);
      // Do not take a label from another sentence or another monetary amount.
      const before = rawBefore.split(/;\s*|\.\s|\n|(?:\$\s*\d[\d,.]*)/).at(-1) ?? '';
      const after = text.slice(end, end + LABEL_WINDOW_AFTER).split(/[;\n]|\.\s/)[0] ?? '';
      const estimate = lastLabel(before, ESTIMATE_CEILING_LABEL_RE);
      const tail = DELTA_AFTER_RE.exec(after)?.[1]?.toLowerCase();
      const increase = INCREASE_BY_RE.exec(before)?.[0] ?? (/^(?:increase|addition)$/.test(tail ?? '') ? tail : null);
      const decrease = DECREASE_BY_RE.exec(before)?.[0] ?? (/^(?:decrease|reduction|deduction)$/.test(tail ?? '') ? tail : null);
      const qualified = /\b(?:propos(?:e[ds]?|al)|draft|subject to|conditional|if approved|if executed|non.binding|not (?:a|the) |per (?:unit|hour|ton|load))\b/i
        .test(before + ' ' + after);
      const binding = qualified ? null : lastLabel(before, BINDING_CEILING_LABEL_RE) ?? lastLabel(after, BINDING_CEILING_LABEL_RE);
      const basis = increase ? 'increase_by' : decrease ? 'decrease_by' : estimate ? 'estimate' : binding ? 'binding' : 'stated';
      const label = increase ?? decrease ?? estimate ?? binding;
      if (basis !== 'stated' && label && !results.has(basis)) results.set(basis, { basis, page, label: label.trim() });
    }
  }
  // A matching delta and total are ambiguous unless independently located by
  // the caller on the fact's supporting page.
  const delta = results.get('increase_by') ?? results.get('decrease_by');
  if (delta) return delta;
  return results.get('binding') ?? results.get('estimate') ?? { basis: 'stated', page: null, label: null };
}
