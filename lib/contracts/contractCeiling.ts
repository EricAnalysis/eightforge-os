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
export type ContractCeilingAmountBasis = 'binding' | 'estimate' | 'stated';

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
const MONEY_TOKEN_RE = /\$?\s*\(?\s*\$?\s*(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d{4,}(?:\.\d{1,2})?)/g;
/** How far a label may sit before the amount it names (one short clause). */
const LABEL_WINDOW_BEFORE = 64;
/** "$1,000,000 not to exceed": a binding label may follow closely. */
const LABEL_WINDOW_AFTER = 24;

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
  let estimate: ContractCeilingAmountBasisResult | null = null;
  for (const { page, text } of params.pages) {
    for (const match of text.matchAll(MONEY_TOKEN_RE)) {
      const value = Number((match[1] ?? '').replace(/,/g, ''));
      if (!Number.isFinite(value) || amountCents(value) !== wanted) continue;
      const start = match.index ?? 0;
      const end = start + match[0].length;
      // The clause before the amount: stop at a sentence end so a label from a
      // previous sentence never names this amount.
      const rawBefore = text.slice(Math.max(0, start - LABEL_WINDOW_BEFORE), start);
      const sentenceBreak = Math.max(rawBefore.lastIndexOf('. '), rawBefore.lastIndexOf('\n'));
      const before = sentenceBreak >= 0 ? rawBefore.slice(sentenceBreak + 1) : rawBefore;
      const rawAfter = text.slice(end, end + LABEL_WINDOW_AFTER);
      const after = rawAfter.split(/\.\s|\n/)[0] ?? '';
      const binding = lastLabel(before, BINDING_CEILING_LABEL_RE) ?? lastLabel(after, BINDING_CEILING_LABEL_RE);
      if (binding) return { basis: 'binding', page, label: binding.trim() };
      const estimated = lastLabel(before, ESTIMATE_CEILING_LABEL_RE);
      if (estimated && !estimate) estimate = { basis: 'estimate', page, label: estimated.trim() };
    }
  }
  return estimate ?? { basis: 'stated', page: null, label: null };
}
