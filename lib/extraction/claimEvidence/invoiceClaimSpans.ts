import {
  DATE_CAPTURE as INVOICE_DATE_CAPTURE,
  DATE_RANGE_RE,
  INVOICE_NUMBER_RE,
  THROUGH_ONLY_RE,
} from '@/lib/invoices/invoiceParser';
import { anyDateToIso } from './dateTransforms';
import { cleanInvoicePartyName, invoiceStatusTransform, normalizeCanonicalInvoiceNumber } from './invoiceNames';
import { claimSpanId, type ClaimSpan, type ClaimSpanPage, type ClaimSpanTransform } from './claimSpans';

/**
 * Invoice typed-field claim proofs (Gate 3, ADR-CLAIM-PROOF). Each proof is a
 * located span of `evidence_v1.page_text` that contains the field's LABEL and
 * its value; the database (extraction_authority_private.a2_claim_span_proves)
 * replays the label, the boundary context, the value transform and, for
 * amounts and invoice numbers, agreement across every page. The typed invoice
 * extractor (lib/invoices/invoiceParser.ts) is unchanged: these rules prove a
 * stored value, they never produce one, and a value they cannot prove stays
 * unproven with a precise withholding reason.
 *
 * Amount label families are disjoint: a subtotal, total or amount due is never
 * proven by a tax, retainage, adjustment, credit, prior/previous payment or
 * line/page/unit figure (those label words are other quantities and are
 * excluded from the family). `current_amount_due` is proven only from an
 * explicit amount-due line (raw_sections.current_amount_due_basis =
 * 'explicit_due', founder decision 2026-11-17); the legacy copy of the total
 * is never proof.
 */

export type ClaimWithholdingReason =
  | 'claim_label_not_found'
  | 'claim_label_conflict'
  | 'claim_value_differs_from_label'
  | 'claim_page_unlocated'
  | 'claim_value_incomplete'
  | 'claim_derived_value_unsupported'
  // A true section signal with no single-page whole-word occurrence (sectionSignalClaims.ts).
  | 'claim_signal_span_unlocated';

export type ClaimWithholding = Readonly<{ source_path: readonly string[]; reason: ClaimWithholdingReason }>;

export const INVOICE_AMOUNT_LABELS = {
  subtotal_amount: [['sub', 'total']],
  total_amount: [['invoice', 'total'], ['total', 'this', 'invoice'], ['grand', 'total'], ['total', 'amount'],
    ['billed', 'total'], ['total', 'billed'], ['total']],
  current_amount_due: [['current', 'amount', 'due'], ['current', 'payment', 'due'], ['total', 'amount', 'due'],
    ['amount', 'due'], ['total', 'due'], ['balance', 'due']],
} as const;

export type InvoiceAmountField = keyof typeof INVOICE_AMOUNT_LABELS;

/** A word directly before a family label that makes it a different quantity. */
export const INVOICE_AMOUNT_EXCLUDED_PREFIXES: ReadonlySet<string> = new Set([
  'line', 'page', 'extended', 'unit', 'qty', 'quantity', 'sub', 'previous', 'prior', 'past', 'cumulative', 'contract',
  'original', 'tax', 'taxes', 'retainage', 'retention', 'adjustment', 'adjustments', 'credit', 'credits', 'discount',
  'payment', 'payments', 'paid',
]);

const AMOUNT = '([0-9]+(?:,[0-9]{3})*(?:\\.[0-9]{1,2})?)';

/** The family scan, mirrored by extraction_authority_private.a2_invoice_amount_scan_re. */
export function invoiceAmountScanRe(field: InvoiceAmountField): RegExp {
  const labels = INVOICE_AMOUNT_LABELS[field].map((words) => words.join('[ \\t]*')).join('|');
  return new RegExp(`(?<![A-Za-z0-9])(?:([A-Za-z]+)[ \\t]+)?(${labels})[ \\t]*[:=-]?[ \\t]*\\$?[ \\t]*${AMOUNT}(?![0-9]|[.,][0-9])`, 'gid');
}

type Indexed = RegExpExecArray & { indices: Array<[number, number] | undefined> };

function located(page: ClaimSpanPage): boolean {
  return typeof page.text === 'string' && page.physical_page_mapping_origin !== 'synthetic_unlocated';
}

/** A span from the match start to the end of its (whitespace-trimmed) capture. */
function spanAt(page: ClaimSpanPage, matchStart: number, capStart: number, capEnd: number,
  key: string, rule: string, transform: ClaimSpanTransform): ClaimSpan | null {
  const raw = page.text.slice(capStart, capEnd);
  const lead = raw.length - raw.trimStart().length;
  const trail = raw.length - raw.trimEnd().length;
  const cs = capStart + lead;
  const ce = capEnd - trail;
  if (!(matchStart <= cs && cs < ce)) return null;
  const base = {
    source_path: ['fields', 'typed_fields', key], rule, transform, layer: 'evidence_v1.page_text' as const,
    page: page.page_number, start: matchStart, end: ce, quote: page.text.slice(matchStart, ce),
    capture_start: cs - matchStart, capture_end: ce - matchStart,
  };
  return { id: claimSpanId(base), ...base };
}

function amountOf(text: string): number {
  return Number(text.replace(/,/g, ''));
}

type Proof = { spans: ClaimSpan[]; withholdings: ClaimWithholding[] };

function withhold(out: Proof, key: string, reason: ClaimWithholdingReason): void {
  out.withholdings.push({ source_path: ['fields', 'typed_fields', key], reason });
}

function proveAmount(out: Proof, typed: Record<string, unknown>, pages: readonly ClaimSpanPage[], key: InvoiceAmountField): void {
  const value = typed[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) return;
  const counted: Array<{ page: ClaimSpanPage; m: Indexed }> = [];
  for (const page of pages) {
    if (typeof page.text !== 'string') continue;
    const re = invoiceAmountScanRe(key);
    let m: Indexed | null;
    while ((m = re.exec(page.text) as Indexed | null) !== null) {
      if (m[1] && INVOICE_AMOUNT_EXCLUDED_PREFIXES.has(m[1].toLowerCase())) continue;
      counted.push({ page, m });
    }
  }
  if (counted.length === 0) return withhold(out, key, 'claim_label_not_found');
  const amounts = new Set(counted.map(({ m }) => amountOf(m[3])));
  if (amounts.size > 1) return withhold(out, key, 'claim_label_conflict');
  if (!amounts.has(value)) return withhold(out, key, 'claim_value_differs_from_label');
  const first = counted.find(({ page }) => located(page));
  if (!first) return withhold(out, key, 'claim_page_unlocated');
  const span = spanAt(first.page, first.m.indices[2]![0], first.m.indices[3]![0], first.m.indices[3]![1],
    key, `typed.invoice.${key}.labeled_amount@1`, 'labeled_amount');
  if (span) out.spans.push(span);
}

/** The first match of `re` in page order, with its group indices. */
function firstMatch(pages: readonly ClaimSpanPage[], re: RegExp): { page: ClaimSpanPage; m: Indexed } | null {
  for (const page of pages) {
    if (typeof page.text !== 'string') continue;
    const m = new RegExp(re.source, re.flags.replace('g', '').includes('d') ? re.flags.replace('g', '') : `${re.flags.replace('g', '')}d`)
      .exec(page.text) as Indexed | null;
    if (m) return { page, m };
  }
  return null;
}

function allMatches(pages: readonly ClaimSpanPage[], re: RegExp): Array<{ page: ClaimSpanPage; m: Indexed }> {
  const out: Array<{ page: ClaimSpanPage; m: Indexed }> = [];
  for (const page of pages) {
    if (typeof page.text !== 'string') continue;
    const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
    const scan = new RegExp(re.source, flags.includes('d') ? flags : `${flags}d`);
    let m: Indexed | null;
    while ((m = scan.exec(page.text) as Indexed | null) !== null) out.push({ page, m });
  }
  return out;
}

/** An identifier carries a digit; "Invoice Number Date" is not an invoice number. */
const IDENTIFIER_DIGIT = /[0-9]/;

function proveInvoiceNumber(out: Proof, typed: Record<string, unknown>, pages: readonly ClaimSpanPage[]): void {
  const keys = ['invoice_number_raw', 'invoice_number', 'invoice_number_normalized'].filter((k) => typeof typed[k] === 'string');
  if (keys.length === 0) return;
  const hits = allMatches(pages, INVOICE_NUMBER_RE).filter(({ m }) => IDENTIFIER_DIGIT.test(m[1] ?? ''));
  if (hits.length === 0) { keys.forEach((k) => withhold(out, k, 'claim_label_not_found')); return; }
  if (new Set(hits.map(({ m }) => normalizeCanonicalInvoiceNumber(m[1]))).size > 1) {
    keys.forEach((k) => withhold(out, k, 'claim_label_conflict')); return;
  }
  const first = hits.find(({ page }) => located(page));
  if (!first) { keys.forEach((k) => withhold(out, k, 'claim_page_unlocated')); return; }
  const capture = first.m[1];
  for (const key of keys) {
    const raw = key === 'invoice_number_raw';
    const replay = raw ? capture : normalizeCanonicalInvoiceNumber(capture);
    if (replay !== typed[key]) { withhold(out, key, 'claim_value_differs_from_label'); continue; }
    const span = spanAt(first.page, first.m.index, first.m.indices[1]![0], first.m.indices[1]![1], key,
      `typed.invoice.${key}.labeled@1`, raw ? 'identifier' : 'invoice_number');
    if (span) out.spans.push(span);
  }
}

const INVOICE_DATE_RE = new RegExp(`(?<![A-Za-z])invoice[ \\t]+date[^0-9A-Za-z\\n]{0,16}(${INVOICE_DATE_CAPTURE})`, 'i');
const STATUS_RE = /(?<![A-Za-z])(?:invoice[ \t]+)?status[ \t]*[:-]?[ \t]*(paid|open|pending|draft|void|unpaid|final)(?![A-Za-z])/i;
const VENDOR_RE = /(?<![A-Za-z])(?:vendor|contractor|seller|payee)\s*[:-]?\s*([A-Z][A-Za-z0-9 &.,'()/-]{2,180})/i;
const CHECKS_PAYABLE_RE = /(?<![A-Za-z])make all checks payable to\s+([A-Z][A-Za-z0-9 &.,'()/-]{2,180})/i;
const CLIENT_RE = /(?<![A-Za-z])(?:bill\s+to|client|customer|owner|invoice\s+to)\s*[:-]?\s*([A-Z][A-Za-z0-9 &.,'()/-]{2,180})/i;

/** The first labelled match (in page order) proves the stored value or nothing. */
function proveFirst(out: Proof, typed: Record<string, unknown>, pages: readonly ClaimSpanPage[], key: string,
  attempts: readonly RegExp[], transform: ClaimSpanTransform, replay: (capture: string) => string | null): void {
  if (typeof typed[key] !== 'string') return;
  let hit: { page: ClaimSpanPage; m: Indexed } | null = null;
  let ordinal = 0;
  for (const [i, re] of attempts.entries()) { hit = firstMatch(pages, re); ordinal = i + 1; if (hit) break; }
  if (!hit) return withhold(out, key, 'claim_label_not_found');
  if (replay(hit.m[1]) !== typed[key]) return withhold(out, key, 'claim_value_differs_from_label');
  if (!located(hit.page)) return withhold(out, key, 'claim_page_unlocated');
  // A party name runs to the end of its line: a capture cut short by the
  // character class ("... Office Contract #: 89633") may carry a fragment of
  // the next field and is never proof.
  if (transform === 'invoice_party_name'
    && !/^[ \t]*(?:\r?\n|$)/.test(hit.page.text.slice(hit.m.indices[1]![1]))) {
    return withhold(out, key, 'claim_value_incomplete');
  }
  const span = spanAt(hit.page, hit.m.index, hit.m.indices[1]![0], hit.m.indices[1]![1], key,
    `typed.invoice.${key}.labeled_${ordinal}@1`, transform);
  if (span) out.spans.push(span);
}

function provePeriod(out: Proof, typed: Record<string, unknown>, pages: readonly ClaimSpanPage[]): void {
  const starts = ['period_start', 'service_period_start'].filter((k) => typeof typed[k] === 'string');
  const ends = ['period_end', 'service_period_end', 'period_through'].filter((k) => typeof typed[k] === 'string');
  if (starts.length + ends.length === 0) return;
  const range = firstMatch(pages, DATE_RANGE_RE);
  const through = range ? null : firstMatch(pages, THROUGH_ONLY_RE);
  const prove = (key: string, hit: { page: ClaimSpanPage; m: Indexed } | null, group: number, rule: string) => {
    if (!hit) return withhold(out, key, 'claim_label_not_found');
    if (anyDateToIso(hit.m[group]) !== typed[key]) return withhold(out, key, 'claim_value_differs_from_label');
    if (!located(hit.page)) return withhold(out, key, 'claim_page_unlocated');
    // A start proof ends at its own capture; an end proof spans the range.
    const span = spanAt(hit.page, hit.m.index, hit.m.indices[group]![0], hit.m.indices[group]![1], key, rule, 'labeled_date');
    if (span) out.spans.push(span);
  };
  for (const key of starts) prove(key, range, 1, `typed.invoice.${key}.period_range_start@1`);
  for (const key of ends) {
    if (range) prove(key, range, 2, `typed.invoice.${key}.period_range_end@1`);
    else prove(key, through, 1, `typed.invoice.${key}.period_through@1`);
  }
}

/**
 * Located-span proofs and withholdings for an invoice's typed fields.
 * `pages` is evidence_v1.page_text. Derived values (line_item_count, a total
 * copied as the amount due) are withheld, never proven.
 */
export function invoiceTypedFieldClaimSpans(typed: Record<string, unknown>, pages: readonly ClaimSpanPage[]): Proof {
  const out: Proof = { spans: [], withholdings: [] };
  proveAmount(out, typed, pages, 'subtotal_amount');
  proveAmount(out, typed, pages, 'total_amount');
  const basis = (typed.raw_sections as Record<string, unknown> | null | undefined)?.current_amount_due_basis;
  // A total copied into current_amount_due is withheld by the database itself
  // (amount_due_not_explicit); only an explicit amount-due line is proven.
  if (basis === 'explicit_due') proveAmount(out, typed, pages, 'current_amount_due');
  proveInvoiceNumber(out, typed, pages);
  proveFirst(out, typed, pages, 'invoice_date', [INVOICE_DATE_RE], 'labeled_date', anyDateToIso);
  provePeriod(out, typed, pages);
  proveFirst(out, typed, pages, 'invoice_status', [STATUS_RE], 'invoice_status', invoiceStatusTransform);
  proveFirst(out, typed, pages, 'vendor_name', [VENDOR_RE, CHECKS_PAYABLE_RE], 'invoice_party_name', cleanInvoicePartyName);
  proveFirst(out, typed, pages, 'client_name', [CLIENT_RE], 'invoice_party_name', cleanInvoicePartyName);
  if (typeof typed.line_item_count === 'number') withhold(out, 'line_item_count', 'claim_derived_value_unsupported');
  return out;
}
