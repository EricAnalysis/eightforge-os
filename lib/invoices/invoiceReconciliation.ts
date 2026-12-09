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

/**
 * Whether an invoice's billed total is one the source states. It is not when
 * normalizeNode recorded a derived basis (pipeline facts), or when the
 * canonical invoice row's total is the parser's subtotal copy
 * (raw_sections.total_amount_basis = 'subtotal_fallback'; persisted fact rows
 * do not carry raw_sections, the row does). An operator's value for any of
 * `totalKeys` is a source-bound human record and outranks both markers.
 */
export function invoiceTotalIsSourceStated(params: {
  records: ReadonlyArray<{ key: string; source: string }>;
  totalKeys: readonly string[];
  row?: Record<string, unknown> | null;
}): boolean {
  const keys = new Set(params.totalKeys);
  if (params.records.some((record) => keys.has(record.key) && HUMAN_FACT_SOURCES.has(record.source))) return true;
  if (params.records.some((record) => record.key === INVOICE_BILLED_AMOUNT_BASIS_FACT_KEY)) return false;
  const rawSections = params.row?.raw_sections;
  const rowBasis = rawSections != null && typeof rawSections === 'object' && !Array.isArray(rawSections)
    ? (rawSections as Record<string, unknown>).total_amount_basis
    : null;
  return rowBasis !== 'subtotal_fallback';
}

/**
 * A deduction printed on the invoice with no extracted role (not tax or
 * retainage). Only an operator records it, through the existing document fact
 * override path, as the positive amount deducted; extraction never writes it.
 * Readers accept it from a human source only (reviewedInvoiceAdjustment).
 */
export const INVOICE_ADJUSTMENT_FACT_KEY = 'invoice_adjustment_amount';

/** The operator's adjustment, or null: human-sourced, finite and positive only. */
export function reviewedInvoiceAdjustment(
  records: ReadonlyArray<{ source: string; value: unknown }>,
): number | null {
  for (const record of records) {
    if (record.source !== 'human_override' && record.source !== 'human_assertion') continue;
    const amount = ledgerAmount(record.value);
    if (amount != null && amount > 0) return amount;
  }
  return null;
}

export type InvoiceLedgerLine = {
  /** Stable line identity (row id). Lines sharing one id are one physical line. */
  line_id?: unknown;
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
  text = text.replace(/[$,\s]/g, '');
  if (text.startsWith('-')) {
    if (negative) return null;
    negative = true;
    text = text.slice(1);
  }
  if (!/^\d+(?:\.\d+)?$|^\.\d+$/.test(text)) return null;
  const parsed = Number(text);
  if (!Number.isFinite(parsed)) return null;
  return negative ? -parsed : parsed;
}

/**
 * Whole cents, rounded half away from zero. The binary product is first cut
 * to 15 significant digits so 1.005 -> 101 cents and 43894 x 6.9 -> 30286860.
 */
export function toCents(value: number): number {
  const scaled = Number((Math.abs(value) * 100).toPrecision(15));
  const cents = Math.round(scaled);
  return value < 0 ? -cents : cents;
}

function fromCents(cents: number): number {
  return cents / 100;
}

function lineIdentity(value: unknown): string | null {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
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
  const cents = (value: number | null) => (value == null ? null : toCents(value));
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
  let sumCents = 0;

  lines.forEach((line, index) => {
    const read = readLine(line);
    const id = lineIdentity((line ?? {}).line_id);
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
    sumCents += toCents(read.amount);
    if (read.quantity != null && read.unitPrice != null) {
      if (toCents(read.quantity * read.unitPrice) !== toCents(read.amount)) arithmeticInconsistent.push(index);
    } else if (read.quantity != null) {
      arithmeticUnverified.push(index);
    }
  });

  const lineSumCents = distinctLines > 0 && linesWithoutAmount.length === 0 ? sumCents : null;
  const taxCents = tax != null ? toCents(tax) : 0;
  const retainageCents = retainage != null ? toCents(Math.abs(retainage)) : null;
  const adjustmentCents = reviewedAdjustment != null ? toCents(Math.abs(reviewedAdjustment)) : null;
  const grossCents = lineSumCents != null ? lineSumCents + taxCents : null;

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
    calculated_total: grossCents != null ? fromCents(grossCents) : null,
    reconciled_total: null,
    eligible_amount: null,
    variance,
  });

  if (conflictingIndexes.length > 0) return open('unreconciled', 'duplicate_line_conflict', null);
  if (total == null) return open('incomplete', 'total_not_stated', null);
  if (distinctLines === 0) return open('incomplete', 'no_lines', null);
  if (lineSumCents == null || grossCents == null) return open('incomplete', 'line_amount_missing', null);

  const totalCents = toCents(total);
  if (arithmeticInconsistent.length > 0) {
    return open('unreconciled', 'line_arithmetic_inconsistent', fromCents(grossCents - totalCents));
  }
  if (subtotal != null && toCents(subtotal) !== lineSumCents) {
    return open('unreconciled', 'subtotal_mismatch', fromCents(lineSumCents - toCents(subtotal)));
  }

  const closes = (reason: InvoiceReconciliationReason, calculatedCents: number): InvoiceReconciliation => ({
    ...base,
    status: 'reconciled',
    reason,
    calculated_total: fromCents(calculatedCents),
    reconciled_total: total,
    eligible_amount: total,
    variance: 0,
  });
  if (grossCents === totalCents) return closes('closed_gross', grossCents);
  if (retainageCents != null && grossCents - retainageCents === totalCents) {
    return closes('closed_net_of_retainage', grossCents - retainageCents);
  }
  if (adjustmentCents != null) {
    if (grossCents - adjustmentCents === totalCents) {
      return closes('closed_with_reviewed_adjustment', grossCents - adjustmentCents);
    }
    if (retainageCents != null && grossCents - retainageCents - adjustmentCents === totalCents) {
      return closes('closed_with_reviewed_adjustment', grossCents - retainageCents - adjustmentCents);
    }
  }
  return open('unreconciled', 'total_mismatch', fromCents(grossCents - totalCents));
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
      return `The lines total ${formatMoney(result.line_sum ?? 0)}${taxNote}; with ${result.retainage != null ? `retainage of ${formatMoney(Math.abs(result.retainage))} and ` : ''}the reviewed adjustment of ${formatMoney(Math.abs(result.reviewed_adjustment ?? 0))} they equal the stated total ${formatMoney(result.stated_total ?? 0)}.`;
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
      return `The lines total ${formatMoney(result.line_sum ?? 0)}${taxNote}, but the stated total is ${formatMoney(result.stated_total ?? 0)}${result.retainage != null ? ` (retainage ${formatMoney(Math.abs(result.retainage))} does not close the difference)` : ''}; the ${formatMoney(Math.abs(result.variance ?? 0))} difference is unexplained.`;
    default: {
      const exhaustive: never = result.reason;
      return exhaustive;
    }
  }
}
