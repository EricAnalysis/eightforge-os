/**
 * One cent-exact invoice reconciliation, shared by the document invoice
 * decision (lib/skills/invoiceSkill.ts) and the Validator
 * (FINANCIAL_INVOICE_TOTAL_RECONCILES_TO_LINE_ITEMS). No other module adds up
 * invoice lines against an invoice total.
 *
 * Recovered from the preserved Field and Relational Intelligence branch
 * (2b0db6a, FRI independent acceptance 2026-12-06, V1-04/V1-05), where Codex
 * reproduced the two readers disagreeing: a missing line amount was summed as
 * if absent and confirmed; a $0.50 difference passed a $1 tolerance in one
 * reader and failed in the other; an invoice with zero parsed lines confirmed
 * its cover amount. Extended here for a stated tax, float-safe cent rounding,
 * signed credit lines and repeated line identity.
 *
 * The ledger keeps four amounts apart:
 *  - stated_total: the total the source document states (the caller passes
 *    null when the invoice states none, e.g. a billed amount taken from the
 *    lines or the subtotal);
 *  - calculated_total: what the lines independently add up to, with the
 *    stated tax, retainage and reviewed adjustment applied on the closure basis;
 *  - reconciled_total: the stated total, only when the calculation closes to it;
 *  - eligible_amount: the amount eligible for downstream authoritative use.
 *    It is the reconciled total and nothing else; a stated total that does not
 *    reconcile stays available as stated_total on its own evidence.
 *
 * And separate claims:
 *  - line completeness: at least one line was read and every line states an
 *    amount;
 *  - line arithmetic: quantity x unit price = extension, to the cent, where
 *    all three are stated;
 *  - subtotal: lines sum to a stated subtotal;
 *  - closure: lines + tax = total, or lines + tax - retainage = total, or (with
 *    an operator's source-bound adjustment) less that adjustment.
 * Only a complete, arithmetically consistent, closed ledger is "reconciled". A
 * line-less or partially read invoice, or one without a stated total, is
 * "incomplete". Unexplained differences stay "unreconciled".
 */

/**
 * normalizeNode writes this fact only when the invoice states no total and the
 * billed amount was taken from its lines or its subtotal. Its presence means
 * the billed amount is not a source-stated total and cannot reconcile itself.
 */
export const INVOICE_BILLED_AMOUNT_BASIS_FACT_KEY = 'billed_amount_basis';
export type InvoiceBilledAmountBasis = 'line_sum' | 'subtotal';

const HUMAN_FACT_SOURCES = new Set(['human_override', 'human_assertion', 'human_review']);

export function findHumanInvoiceAmount<T extends { source: string; value: unknown }>(records: readonly T[]): T | undefined {
  return records.find((record) => HUMAN_FACT_SOURCES.has(record.source) && ledgerAmount(record.value) != null);
}

/**
 * Whether an invoice's billed total is one the source states. It is not when
 * normalizeNode recorded a derived basis (pipeline facts), or when the
 * canonical invoice row's total is the parser's subtotal copy
 * (raw_sections.total_amount_basis = 'subtotal_fallback'; persisted fact rows
 * do not carry raw_sections, the row does). An operator's value for any of
 * `totalKeys` is a source-bound human record and outranks both markers.
 */
export function invoiceTotalIsSourceStated(params: {
  records: ReadonlyArray<{ key: string; source: string; value: unknown }>;
  totalKeys: readonly string[];
  row?: Record<string, unknown> | null;
}): boolean {
  const keys = new Set(params.totalKeys);
  if (findHumanInvoiceAmount(params.records.filter((record) => keys.has(record.key)))) return true;
  if (params.records.some((record) => record.key === INVOICE_BILLED_AMOUNT_BASIS_FACT_KEY)) return false;
  const rawSections = params.row?.raw_sections;
  if (rawSections == null || typeof rawSections !== 'object' || Array.isArray(rawSections)) return true;
  const { total_amount_basis: basis, invoice_totals_text: totalsText } = rawSections as Record<string, unknown>;
  if (basis != null) return basis !== 'subtotal_fallback';
  // Older parser snapshots retained the winning label but did not tag its role.
  if (typeof totalsText !== 'string') return true;
  const firstLabel = /\b(?:sub\s*total|(?:grand\s+|invoice\s+)?total|(?:current\s+)?(?:amount|payment)\s+due)\b/i.exec(totalsText)?.[0];
  return firstLabel == null || !/^sub\s*total$/i.test(firstLabel);
}

/**
 * A deduction printed on the invoice with no extracted role (not tax or
 * retainage). Only an operator records it, through the existing document fact
 * override path, as a signed deduction; extraction never writes it.
 * Readers accept it from a human source only (reviewedInvoiceAdjustment).
 */
export const INVOICE_ADJUSTMENT_FACT_KEY = 'invoice_adjustment_amount';

/** Positive deductions and negative reversals use the same signed convention. */
export function reviewedInvoiceAdjustment(
  records: ReadonlyArray<{ source: string; value: unknown }>,
): number | null {
  for (const record of records) {
    if (record.source !== 'human_override' && record.source !== 'human_assertion') continue;
    const amount = ledgerAmount(record.value);
    if (amount != null) return amount;
  }
  return null;
}

export type InvoiceLedgerLine = {
  /** Stable line identity (row id). Lines sharing one id are one physical line. */
  line_id?: unknown;
  invoice_line_id?: unknown;
  id?: unknown;
  line_total?: unknown;
  total?: unknown;
  quantity?: unknown;
  unit_price?: unknown;
  /** A stated unit price the parser withheld because it contradicts the extension. */
  rejected_unit_price?: unknown;
};

export type InvoiceLedgerInput = {
  /** The total the invoice states. Null when it states none (never a derived sum). */
  total: number | null;
  subtotal?: number | null;
  /** A stated tax added to the lines. */
  tax?: number | null;
  /** A stated retainage withheld from the lines (sign as printed is ignored). */
  retainage?: number | null;
  /**
   * A deduction an operator recorded as a source-bound correction
   * (INVOICE_ADJUSTMENT_FACT_KEY). Callers pass only a human record; an
   * extracted value is never an adjustment.
   */
  reviewedAdjustment?: number | null;
  lines: readonly InvoiceLedgerLine[] | null | undefined;
};

export type InvoiceReconciliationStatus = 'reconciled' | 'unreconciled' | 'incomplete';

export type InvoiceReconciliationReason =
  | 'closed_gross'
  | 'closed_net_of_retainage'
  | 'closed_with_reviewed_adjustment'
  | 'total_not_stated'
  | 'no_lines'
  | 'line_amount_missing'
  | 'duplicate_line_conflict'
  | 'line_arithmetic_inconsistent'
  | 'subtotal_mismatch'
  | 'total_mismatch';

export type InvoiceReconciliation = {
  status: InvoiceReconciliationStatus;
  reason: InvoiceReconciliationReason;
  /** Distinct lines (a line repeated under one id counts once). */
  line_count: number;
  lines_without_amount: number[];
  /** Indexes whose quantity x unit price differs from the stated extension. */
  lines_arithmetic_inconsistent: number[];
  /** Indexes that state a quantity and an extension but no unit price, so their arithmetic is not checked. */
  lines_arithmetic_unverified: number[];
  /** Indexes repeating an earlier line's id with the same values (counted once). */
  duplicate_line_indexes: number[];
  /** Indexes repeating an earlier line's id with different values. */
  conflicting_line_indexes: number[];
  /** Sum of the line amounts; null unless every line states one. */
  line_sum: number | null;
  stated_total: number | null;
  calculated_total: number | null;
  reconciled_total: number | null;
  eligible_amount: number | null;
  subtotal: number | null;
  tax: number | null;
  retainage: number | null;
  reviewed_adjustment: number | null;
  /** calculated_total - stated_total (or line_sum - subtotal for a subtotal mismatch); null when not computable. */
  variance: number | null;
};

/** A finite amount, or null. Accounting parentheses and a leading minus are negative. */
export function ledgerAmount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  let text = value.trim().replace(/−/g, '-');
  if (text === '') return null;
  let negative = false;
  const parenthesized = /^\((.*)\)$/.exec(text);
  if (parenthesized) {
    negative = true;
    text = parenthesized[1]!.trim();
  }
  if (text.startsWith('$')) text = text.slice(1).trimStart();
  if (text.startsWith('-')) {
    if (negative) return null;
    negative = true;
    text = text.slice(1).trimStart();
    if (text.startsWith('$')) text = text.slice(1).trimStart();
  }
  if (!/^(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?|\.\d+)$/.test(text)) return null;
  const parsed = Number(text.replaceAll(',', ''));
  if (!Number.isFinite(parsed)) return null;
  return negative ? -parsed : parsed;
}

function decimalParts(value: number): { coefficient: bigint; exponent: number } {
  const [mantissa, exponent = '0'] = value.toString().split('e');
  const [integer, fraction = ''] = mantissa!.split('.');
  return { coefficient: BigInt(integer + fraction), exponent: Number(exponent) - fraction.length };
}

const ZERO = BigInt(0);
const TWO = BigInt(2);
const TEN = BigInt(10);

function minorUnits(coefficient: bigint, exponent: number): bigint {
  const scale = exponent + 2;
  if (scale >= 0) return coefficient * TEN ** BigInt(scale);
  const divisor = TEN ** BigInt(-scale);
  return (coefficient + (coefficient < ZERO ? -divisor : divisor) / TWO) / divisor;
}

function amountCents(value: number): bigint {
  const { coefficient, exponent } = decimalParts(value);
  return minorUnits(coefficient, exponent);
}

export function toCents(value: number): number {
  return Number(amountCents(value));
}

function extensionCents(quantity: number, unitPrice: number): bigint {
  const left = decimalParts(quantity);
  const right = decimalParts(unitPrice);
  return minorUnits(left.coefficient * right.coefficient, left.exponent + right.exponent);
}

function fromCents(cents: bigint): number {
  return Number(cents) / 100;
}

function lineIdentity(value: unknown): string | null {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

export function invoiceLedgerLineIdentity(row: InvoiceLedgerLine | null | undefined): string | null {
  return lineIdentity(row?.line_id) ?? lineIdentity(row?.invoice_line_id) ?? lineIdentity(row?.id);
}

type ReadLine = { amount: number | null; quantity: number | null; unitPrice: number | null };

function readLine(line: InvoiceLedgerLine | null | undefined): ReadLine {
  const record = (line ?? {}) as InvoiceLedgerLine;
  return {
    amount: ledgerAmount(record.line_total) ?? ledgerAmount(record.total),
    quantity: ledgerAmount(record.quantity),
    // A withheld stated price still has to agree with the extension: it makes
    // the line inconsistent, never merely unchecked.
    unitPrice: ledgerAmount(record.unit_price) ?? ledgerAmount(record.rejected_unit_price),
  };
}

function sameLine(left: ReadLine, right: ReadLine): boolean {
  const cents = (value: number | null) => (value == null ? null : amountCents(value));
  return cents(left.amount) === cents(right.amount)
    && left.quantity === right.quantity
    && left.unitPrice === right.unitPrice;
}

export function reconcileInvoiceLedger(input: InvoiceLedgerInput): InvoiceReconciliation {
  const lines = Array.isArray(input.lines) ? input.lines : [];
  const total = ledgerAmount(input.total);
  const subtotal = ledgerAmount(input.subtotal ?? null);
  const tax = ledgerAmount(input.tax ?? null);
  const retainage = ledgerAmount(input.retainage ?? null);
  const reviewedAdjustment = ledgerAmount(input.reviewedAdjustment ?? null);

  const linesWithoutAmount: number[] = [];
  const arithmeticInconsistent: number[] = [];
  const arithmeticUnverified: number[] = [];
  const duplicateIndexes: number[] = [];
  const conflictingIndexes: number[] = [];
  const firstById = new Map<string, ReadLine>();
  let distinctLines = 0;
  let sumCents = ZERO;

  lines.forEach((line, index) => {
    const read = readLine(line);
    const id = invoiceLedgerLineIdentity(line);
    if (id != null) {
      const first = firstById.get(id);
      if (first) {
        // Never count one physical line twice; a repeated id with other values
        // is a conflict the ledger will not resolve by choosing one.
        (sameLine(first, read) ? duplicateIndexes : conflictingIndexes).push(index);
        return;
      }
      firstById.set(id, read);
    }
    distinctLines += 1;
    if (read.amount == null) {
      linesWithoutAmount.push(index);
      return;
    }
    sumCents += amountCents(read.amount);
    if (read.quantity != null && read.unitPrice != null) {
      if (extensionCents(read.quantity, read.unitPrice) !== amountCents(read.amount)) arithmeticInconsistent.push(index);
    } else if (read.quantity != null) {
      arithmeticUnverified.push(index);
    }
  });

  const lineSumCents = distinctLines > 0 && linesWithoutAmount.length === 0 && conflictingIndexes.length === 0 ? sumCents : null;
  const taxCents = tax != null ? amountCents(tax) : ZERO;
  const retainageCents = retainage != null ? amountCents(Math.abs(retainage)) : ZERO;
  const adjustmentCents = reviewedAdjustment != null ? amountCents(reviewedAdjustment) : ZERO;
  const calculatedCents = lineSumCents != null ? lineSumCents + taxCents - retainageCents - adjustmentCents : null;

  const base = {
    line_count: distinctLines,
    lines_without_amount: linesWithoutAmount,
    lines_arithmetic_inconsistent: arithmeticInconsistent,
    lines_arithmetic_unverified: arithmeticUnverified,
    duplicate_line_indexes: duplicateIndexes,
    conflicting_line_indexes: conflictingIndexes,
    line_sum: lineSumCents != null ? fromCents(lineSumCents) : null,
    stated_total: total,
    subtotal,
    tax,
    retainage,
    reviewed_adjustment: reviewedAdjustment,
  };
  const open = (
    status: Exclude<InvoiceReconciliationStatus, 'reconciled'>,
    reason: InvoiceReconciliationReason,
    variance: number | null,
  ): InvoiceReconciliation => ({
    ...base,
    status,
    reason,
    calculated_total: calculatedCents != null ? fromCents(calculatedCents) : null,
    reconciled_total: null,
    eligible_amount: null,
    variance,
  });

  if (conflictingIndexes.length > 0) return open('unreconciled', 'duplicate_line_conflict', null);
  if (total == null) return open('incomplete', 'total_not_stated', null);
  if (distinctLines === 0) return open('incomplete', 'no_lines', null);
  if (lineSumCents == null || calculatedCents == null) return open('incomplete', 'line_amount_missing', null);

  const totalCents = amountCents(total);
  if (arithmeticInconsistent.length > 0) {
    return open('unreconciled', 'line_arithmetic_inconsistent', fromCents(calculatedCents - totalCents));
  }
  if (subtotal != null && amountCents(subtotal) !== lineSumCents) {
    return open('unreconciled', 'subtotal_mismatch', fromCents(lineSumCents - amountCents(subtotal)));
  }

  const closes = (reason: InvoiceReconciliationReason): InvoiceReconciliation => ({
    ...base,
    status: 'reconciled',
    reason,
    calculated_total: fromCents(calculatedCents),
    reconciled_total: fromCents(totalCents),
    eligible_amount: fromCents(totalCents),
    variance: 0,
  });
  if (calculatedCents === totalCents) {
    if (adjustmentCents !== ZERO) return closes('closed_with_reviewed_adjustment');
    if (retainageCents !== ZERO) return closes('closed_net_of_retainage');
    return closes('closed_gross');
  }
  return open('unreconciled', 'total_mismatch', fromCents(calculatedCents - totalCents));
}

/** Plain-language account of a ledger outcome, for decisions and findings. */
export function describeInvoiceReconciliation(result: InvoiceReconciliation, formatMoney: (value: number) => string): string {
  const taxNote = result.tax != null ? ` plus tax of ${formatMoney(result.tax)}` : '';
  switch (result.reason) {
    case 'closed_gross':
      return `The ${result.line_count} line amount(s)${taxNote} add up to the stated total ${formatMoney(result.stated_total ?? 0)}.`;
    case 'closed_net_of_retainage':
      return `The lines total ${formatMoney(result.line_sum ?? 0)}${taxNote}; less retainage of ${formatMoney(Math.abs(result.retainage ?? 0))} they equal the stated total ${formatMoney(result.stated_total ?? 0)}.`;
    case 'closed_with_reviewed_adjustment':
      return `The lines total ${formatMoney(result.line_sum ?? 0)}${taxNote}. After ${result.retainage ? `retainage of ${formatMoney(Math.abs(result.retainage))} and ` : ''}the signed reviewed deduction of ${formatMoney(result.reviewed_adjustment ?? 0)}, the result equals the stated total ${formatMoney(result.stated_total ?? 0)}.`;
    case 'total_not_stated':
      return 'The invoice does not state a total the lines can be reconciled to.';
    case 'no_lines':
      return `The invoice states ${formatMoney(result.stated_total ?? 0)}, but no line items were read, so the total is not reconciled to its lines.`;
    case 'line_amount_missing':
      return `${result.lines_without_amount.length} of ${result.line_count} line(s) have no amount, so the lines cannot be added up to the stated total ${formatMoney(result.stated_total ?? 0)}.`;
    case 'duplicate_line_conflict':
      return `${result.conflicting_line_indexes.length} line row(s) repeat another line's id with different values, so the lines cannot be added up without choosing one.`;
    case 'line_arithmetic_inconsistent':
      return `${result.lines_arithmetic_inconsistent.length} line(s) state an extension that is not quantity × unit price.`;
    case 'subtotal_mismatch':
      return `The lines total ${formatMoney(result.line_sum ?? 0)}, but the stated subtotal is ${formatMoney(result.subtotal ?? 0)}.`;
    case 'total_mismatch':
      return `The lines total ${formatMoney(result.line_sum ?? 0)}${taxNote}. After applying any supported deductions, the calculated total is ${formatMoney(result.calculated_total ?? 0)} and the stated total is ${formatMoney(result.stated_total ?? 0)}. The ${formatMoney(Math.abs(result.variance ?? 0))} difference is unexplained.`;
    default: {
      const exhaustive: never = result.reason;
      return exhaustive;
    }
  }
}
