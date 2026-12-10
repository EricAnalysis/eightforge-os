import { describe, expect, it } from 'vitest';
import {
  invoiceTotalIsSourceStated,
  ledgerAmount,
  reconcileInvoiceLedger,
  reviewedInvoiceAdjustment,
  toCents,
} from '@/lib/invoices/invoiceReconciliation';
import { invoiceSkill } from '@/lib/skills/invoiceSkill';
import type { NormalizedNodeDocument } from '@/lib/pipeline/types';

// Pinned synthetic fixtures. The six parity cases are Codex's FRI acceptance
// reproductions (2026-12-06, V1-04/V1-05) recovered with 2b0db6a; the Validator
// half runs the same cases in contractInvoiceReconciliation.test.ts.

type ParityCase = {
  name: string;
  total: number;
  lines: Array<number | null>;
  retainage?: number | null;
  expected: { status: string; decision: string; validator: string };
};

export const INVOICE_LEDGER_PARITY_CASES: ParityCase[] = [
  { name: 'closed gross', total: 100, lines: [60, 40],
    expected: { status: 'reconciled', decision: 'invoice:amount_confirmed', validator: 'MATCH' } },
  { name: 'supported retainage closes net', total: 90, lines: [100], retainage: 10,
    expected: { status: 'reconciled', decision: 'invoice:amount_confirmed', validator: 'MATCH' } },
  { name: 'unsupported deduction stays unreconciled', total: 90, lines: [100],
    expected: { status: 'unreconciled', decision: 'invoice:amount_unreconciled', validator: 'MISMATCH' } },
  { name: 'sub-dollar difference is a difference', total: 99.5, lines: [100],
    expected: { status: 'unreconciled', decision: 'invoice:amount_unreconciled', validator: 'MISMATCH' } },
  { name: 'a missing line amount is incomplete, never confirmed', total: 90, lines: [90, null],
    expected: { status: 'incomplete', decision: 'invoice:amount_lines_incomplete', validator: 'MISSING' } },
  { name: 'zero parsed lines do not confirm the cover amount', total: 1316717.29, lines: [],
    expected: { status: 'incomplete', decision: 'invoice:amount_lines_incomplete', validator: 'MISSING' } },
];

const fact = (value: unknown) => ({ value, evidence_refs: [] });

// The billed amount cites its printed totals line, so the decision reaches the
// ledger (an uncited amount is invoice:amount_missing before any arithmetic).
const TOTAL_EVIDENCE = {
  id: 'ev-total', kind: 'text', source_type: 'pdf', source_document_id: 'invoice-1',
  description: 'Invoice Total', text: 'Invoice Total', location: { page: 1, label: 'Invoice Total' },
  confidence: 0.9, weak: false,
};

function runInvoiceSkill(factMap: Record<string, unknown>) {
  const cited = (entry: unknown) => ({
    ...(entry as Record<string, unknown>), evidence_refs: ['ev-total'], source_document_id: 'invoice-1',
  });
  const output = invoiceSkill.run({
    primaryDocument: {
      id: 'invoice-1', family: 'invoice', title: 'Invoice', evidence: [TOTAL_EVIDENCE],
      fact_map: {
        invoice_number: fact('IN-17'),
        ...factMap,
        ...(factMap.billed_amount ? { billed_amount: cited(factMap.billed_amount) } : {}),
      },
    } as unknown as NormalizedNodeDocument,
    relatedDocuments: [],
    allEvidenceById: new Map([['ev-total', TOTAL_EVIDENCE]]),
  } as never);
  return output.decisions.find((decision) => decision.id.startsWith('invoice:amount_'));
}

const lines = (...amounts: Array<number | null>) => amounts.map((amount) => ({ line_total: amount }));

describe('shared invoice ledger: parity with the document decision', () => {
  it.each(INVOICE_LEDGER_PARITY_CASES)('$name', (testCase) => {
    const ledger = reconcileInvoiceLedger({
      total: testCase.total,
      retainage: testCase.retainage ?? null,
      lines: lines(...testCase.lines),
    });
    expect(ledger.status).toBe(testCase.expected.status);
    const decision = runInvoiceSkill({
      billed_amount: fact(testCase.total),
      line_items: fact(lines(...testCase.lines)),
      ...(testCase.retainage != null ? { retainage_amount: fact(testCase.retainage) } : {}),
    });
    expect(decision?.id).toBe(testCase.expected.decision);
  });

  it('a billed amount taken from the lines or the subtotal is not a stated total', () => {
    for (const basis of ['line_sum', 'subtotal'] as const) {
      const decision = runInvoiceSkill({
        billed_amount: fact(100),
        billed_amount_basis: fact(basis),
        line_items: fact(lines(100)),
      });
      expect(decision?.id).toBe('invoice:amount_lines_incomplete');
      expect(decision?.title).toBe('Invoice total not stated');
      expect(decision?.detail).toContain(basis === 'line_sum' ? 'sum of the parsed lines' : 'stated subtotal');
    }
  });

  it('a G702 Current Payment Due with no lines read keeps its value and is not confirmed', () => {
    const decision = runInvoiceSkill({ billed_amount: fact(1250), line_items: fact([]) });
    expect(decision?.id).toBe('invoice:amount_lines_incomplete');
    expect(decision?.title).toBe('Billed amount stated; lines not reconciled');
    expect(decision?.detail).toContain('$1,250.00');
  });

  it('the confirmed decision names lines whose arithmetic it could not check', () => {
    const decision = runInvoiceSkill({
      billed_amount: fact(1000),
      line_items: fact([{ quantity: 10, line_total: 1000 }]),
    });
    expect(decision?.id).toBe('invoice:amount_confirmed');
    expect(decision?.detail).toContain('1 line(s) state no unit price');
  });
});

describe('shared invoice ledger: amounts kept apart', () => {
  it('stated, calculated, reconciled and eligible amounts on a closed ledger', () => {
    expect(reconcileInvoiceLedger({ total: 100, lines: lines(60, 40) })).toMatchObject({
      status: 'reconciled', reason: 'closed_gross',
      stated_total: 100, line_sum: 100, calculated_total: 100, reconciled_total: 100, eligible_amount: 100, variance: 0,
    });
  });

  it('conflicting header and calculated totals: the stated total is kept, nothing is eligible', () => {
    expect(reconcileInvoiceLedger({ total: 1250, lines: lines(1000, 200) })).toMatchObject({
      status: 'unreconciled', reason: 'total_mismatch',
      stated_total: 1250, calculated_total: 1200, reconciled_total: null, eligible_amount: null, variance: -50,
    });
  });

  it('a total the invoice does not state is never reconciled, even when the lines are complete', () => {
    expect(reconcileInvoiceLedger({ total: null, lines: lines(100) })).toMatchObject({
      status: 'incomplete', reason: 'total_not_stated', stated_total: null, line_sum: 100, calculated_total: 100,
      reconciled_total: null, eligible_amount: null,
    });
  });
});

describe('shared invoice ledger: arithmetic to the cent', () => {
  it('exact quantity × unit price = extension', () => {
    expect(reconcileInvoiceLedger({
      total: 302868.6, lines: [{ quantity: 43894, unit_price: 6.9, line_total: 302868.6 }],
    })).toMatchObject({ status: 'reconciled', reason: 'closed_gross', lines_arithmetic_inconsistent: [] });
    expect(reconcileInvoiceLedger({
      total: 1000, lines: [{ quantity: 10, unit_price: 90, line_total: 1000 }],
    })).toMatchObject({ status: 'unreconciled', reason: 'line_arithmetic_inconsistent', lines_arithmetic_inconsistent: [0] });
  });

  it('fractional quantities and rates round half away from zero to the cent', () => {
    // 12.5 × 3.333 = 41.6625 -> 41.66; 1.5 × 2.335 = 3.5025 -> 3.50; 0.75 × 18.27 = 13.7025 -> 13.70
    expect(reconcileInvoiceLedger({
      total: 58.86,
      lines: [
        { quantity: 12.5, unit_price: 3.333, line_total: 41.66 },
        { quantity: 1.5, unit_price: 2.335, line_total: 3.5 },
        { quantity: 0.75, unit_price: 18.27, line_total: 13.7 },
      ],
    })).toMatchObject({ status: 'reconciled', line_sum: 58.86 });
    // 3 × 33.335 = 100.005 -> 100.01 (half away from zero), not 100.00
    expect(reconcileInvoiceLedger({ total: 100, lines: [{ quantity: 3, unit_price: 33.335, line_total: 100 }] }))
      .toMatchObject({ status: 'unreconciled', reason: 'line_arithmetic_inconsistent' });
    expect(reconcileInvoiceLedger({ total: 100.01, lines: [{ quantity: 3, unit_price: 33.335, line_total: 100.01 }] }))
      .toMatchObject({ status: 'reconciled' });
  });

  it('binary float error never moves a cent', () => {
    expect(toCents(1.005)).toBe(101);
    expect(toCents(-1.005)).toBe(-101);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(43894 * 6.9)).toBe(30286860);
    // 0.1 + 0.2 summed as floats is 0.30000000000000004; cents close exactly.
    expect(reconcileInvoiceLedger({ total: 0.3, lines: lines(0.1, 0.2) })).toMatchObject({ status: 'reconciled' });
    // 1,000 lines of $0.10: a float sum is 99.9999999999986; the cent sum is 100.00.
    expect(reconcileInvoiceLedger({ total: 100, lines: Array.from({ length: 1000 }, () => ({ line_total: 0.1 })) }))
      .toMatchObject({ status: 'reconciled', line_sum: 100 });
  });

  it('a one-cent difference is a difference (no dollar tolerance)', () => {
    expect(reconcileInvoiceLedger({ total: 100.01, lines: lines(100) }))
      .toMatchObject({ status: 'unreconciled', reason: 'total_mismatch', variance: -0.01 });
  });

  it('a line with a quantity but no unit price is unverified, not inconsistent', () => {
    expect(reconcileInvoiceLedger({ total: 1000, lines: [{ quantity: 10, line_total: 1000 }, { line_total: 0 }] }))
      .toMatchObject({ status: 'reconciled', lines_arithmetic_unverified: [0], lines_arithmetic_inconsistent: [] });
  });

  it('a stated unit price the parser withheld still has to agree with the extension', () => {
    // 10 × $90 = $900, printed $1,000: the parser withholds $90 from unit_price
    // and keeps it as rejected_unit_price; the line is inconsistent, not unchecked.
    expect(reconcileInvoiceLedger({
      total: 1000, lines: [{ quantity: 10, unit_price: null, rejected_unit_price: 90, line_total: 1000 }],
    })).toMatchObject({
      status: 'unreconciled', reason: 'line_arithmetic_inconsistent',
      lines_arithmetic_inconsistent: [0], lines_arithmetic_unverified: [], eligible_amount: null,
    });
    // A resolved unit_price takes precedence over a withheld one.
    expect(reconcileInvoiceLedger({
      total: 1000, lines: [{ quantity: 10, unit_price: 100, rejected_unit_price: 90, line_total: 1000 }],
    })).toMatchObject({ status: 'reconciled', lines_arithmetic_inconsistent: [] });
  });
});

describe('shared invoice ledger: subtotal, tax, retainage, credits and adjustments', () => {
  it('lines must equal a stated subtotal', () => {
    expect(reconcileInvoiceLedger({ total: 950, subtotal: 1000, retainage: 50, lines: lines(990) }))
      .toMatchObject({ status: 'unreconciled', reason: 'subtotal_mismatch', variance: -10 });
    expect(reconcileInvoiceLedger({ total: 950, subtotal: 1000, retainage: 50, lines: lines(1000) }))
      .toMatchObject({ status: 'reconciled', reason: 'closed_net_of_retainage', calculated_total: 950 });
  });

  it('a stated tax is added to the lines and must be in the total', () => {
    expect(reconcileInvoiceLedger({ total: 1082.5, subtotal: 1000, tax: 82.5, lines: lines(600, 400) }))
      .toMatchObject({ status: 'reconciled', reason: 'closed_gross', calculated_total: 1082.5 });
    // The total leaves the stated tax out: the difference is unexplained.
    expect(reconcileInvoiceLedger({ total: 1000, tax: 82.5, lines: lines(1000) }))
      .toMatchObject({ status: 'unreconciled', reason: 'total_mismatch', calculated_total: 1082.5 });
  });

  it('tax and retainage together', () => {
    // 1000 + 70 tax - 107 retainage (10%) = 963
    expect(reconcileInvoiceLedger({ total: 963, tax: 70, retainage: 107, lines: lines(1000) }))
      .toMatchObject({ status: 'reconciled', reason: 'closed_net_of_retainage', calculated_total: 963 });
  });

  it('retainage printed negative or in accounting parentheses is the same deduction', () => {
    for (const retainage of [-10, '(10.00)', '-$10.00'] as const) {
      expect(reconcileInvoiceLedger({ total: 90, retainage: ledgerAmount(retainage), lines: lines(100) }))
        .toMatchObject({ status: 'reconciled', reason: 'closed_net_of_retainage' });
    }
  });

  it('negative credit lines keep their sign', () => {
    expect(reconcileInvoiceLedger({ total: 875, lines: [{ line_total: 1000 }, { line_total: '(125.00)' }] }))
      .toMatchObject({ status: 'reconciled', line_sum: 875 });
    // A credit memo: negative total, negative lines.
    expect(reconcileInvoiceLedger({ total: -250, lines: [{ quantity: -10, unit_price: 25, line_total: -250 }] }))
      .toMatchObject({ status: 'reconciled', reason: 'closed_gross', eligible_amount: -250 });
    // A credit read as positive does not close.
    expect(reconcileInvoiceLedger({ total: 875, lines: lines(1000, 125) }))
      .toMatchObject({ status: 'unreconciled', reason: 'total_mismatch' });
  });

  it('a reviewed adjustment closes a supported deduction; anything else stays unreconciled', () => {
    expect(reconcileInvoiceLedger({ total: 920, reviewedAdjustment: 80, lines: lines(1000) }))
      .toMatchObject({ status: 'reconciled', reason: 'closed_with_reviewed_adjustment' });
    expect(reconcileInvoiceLedger({ total: 870, retainage: 50, reviewedAdjustment: 80, lines: lines(1000) }))
      .toMatchObject({ status: 'reconciled', reason: 'closed_with_reviewed_adjustment' });
    expect(reconcileInvoiceLedger({ total: 900, reviewedAdjustment: 80, lines: lines(1000) }))
      .toMatchObject({ status: 'unreconciled', reason: 'total_mismatch' });
  });

  it('only a human record supplies a signed adjustment', () => {
    expect(reviewedInvoiceAdjustment([{ source: 'normalized_row', value: 80 }])).toBeNull();
    expect(reviewedInvoiceAdjustment([{ source: 'ai_enrichment', value: 80 }])).toBeNull();
    expect(reviewedInvoiceAdjustment([{ source: 'human_override', value: -80 }])).toBe(-80);
    expect(reviewedInvoiceAdjustment([{ source: 'human_override', value: 'n/a' }])).toBeNull();
    expect(reviewedInvoiceAdjustment([{ source: 'human_override', value: 80 }])).toBe(80);
    expect(reviewedInvoiceAdjustment([{ source: 'human_assertion', value: '$80.00' }])).toBe(80);
  });
});

describe('shared invoice ledger: completeness, zeros and line identity', () => {
  it('missing and incomplete line information is incomplete, never reconciled', () => {
    expect(reconcileInvoiceLedger({ total: 100, lines: [] }))
      .toMatchObject({ status: 'incomplete', reason: 'no_lines', line_count: 0, eligible_amount: null });
    expect(reconcileInvoiceLedger({ total: 100, lines: null }))
      .toMatchObject({ status: 'incomplete', reason: 'no_lines' });
    expect(reconcileInvoiceLedger({ total: 100, lines: [{ line_total: 100 }, { quantity: 5, unit_price: 10 }, { line_total: '' }] }))
      .toMatchObject({ status: 'incomplete', reason: 'line_amount_missing', lines_without_amount: [1, 2], line_sum: null });
  });

  it('valid zero amounts are amounts, not missing', () => {
    expect(reconcileInvoiceLedger({ total: 100, lines: lines(100, 0) }))
      .toMatchObject({ status: 'reconciled', lines_without_amount: [] });
    expect(reconcileInvoiceLedger({ total: 0, lines: [{ quantity: 0, unit_price: 125, line_total: 0 }] }))
      .toMatchObject({ status: 'reconciled', stated_total: 0, eligible_amount: 0 });
    expect(reconcileInvoiceLedger({ total: 100, tax: 0, retainage: 0, lines: lines(100) }))
      .toMatchObject({ status: 'reconciled', reason: 'closed_gross', tax: 0, retainage: 0 });
    expect(reconcileInvoiceLedger({ total: 0, lines: [] }))
      .toMatchObject({ status: 'incomplete', reason: 'no_lines', stated_total: 0 });
  });

  it('a line repeated under one id with the same values counts once', () => {
    expect(reconcileInvoiceLedger({
      total: 300,
      lines: [
        { line_id: 'L1', quantity: 2, unit_price: 50, line_total: 100 },
        { line_id: 'L2', line_total: 200 },
        { line_id: 'L1', quantity: 2, unit_price: 50, line_total: 100 },
      ],
    })).toMatchObject({ status: 'reconciled', line_count: 2, line_sum: 300, duplicate_line_indexes: [2] });
  });

  it('a line repeated under one id with other values fails loudly', () => {
    expect(reconcileInvoiceLedger({
      total: 300,
      lines: [{ line_id: 'L1', line_total: 100 }, { line_id: 'L2', line_total: 200 }, { line_id: 'L1', line_total: 150 }],
    })).toMatchObject({ status: 'unreconciled', reason: 'duplicate_line_conflict', conflicting_line_indexes: [2], eligible_amount: null });
  });

  it('identical lines without an id are separate lines on the invoice', () => {
    expect(reconcileInvoiceLedger({ total: 200, lines: lines(100, 100) }))
      .toMatchObject({ status: 'reconciled', line_count: 2, duplicate_line_indexes: [] });
  });

  it('reads printed money strings and rejects what is not money', () => {
    expect(ledgerAmount('$1,234.56')).toBe(1234.56);
    expect(ledgerAmount('(1,234.56)')).toBe(-1234.56);
    expect(ledgerAmount('−1,234.56')).toBe(-1234.56);
    expect(ledgerAmount('0.00')).toBe(0);
    expect(ledgerAmount('')).toBeNull();
    expect(ledgerAmount('N/A')).toBeNull();
    expect(ledgerAmount('12 CY')).toBeNull();
    expect(ledgerAmount('(-5)')).toBeNull();
    expect(ledgerAmount(Number.NaN)).toBeNull();
    expect(ledgerAmount(Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe('shared invoice ledger: is the billed total source-stated', () => {
  const totalKeys = ['billed_amount', 'total_amount'];
  const stated = (records: Array<{ key: string; source: string; value?: unknown }>, row?: Record<string, unknown>) =>
    invoiceTotalIsSourceStated({ records: records.map((record) => ({ ...record, value: record.value })), totalKeys, row });
  it('a derived-basis marker withholds the total until an operator enters it', () => {
    expect(stated([{ key: 'billed_amount', source: 'normalized_row' }])).toBe(true);
    expect(stated([
      { key: 'billed_amount', source: 'normalized_row' },
      { key: 'billed_amount_basis', source: 'normalized_row' },
    ])).toBe(false);
    expect(stated([
      { key: 'billed_amount', source: 'human_override', value: 123 },
      { key: 'billed_amount_basis', source: 'normalized_row' },
    ])).toBe(true);
  });

  it('a canonical row whose total is the parser subtotal copy is not a stated total', () => {
    expect(stated([], { total_amount: 100, raw_sections: { total_amount_basis: 'subtotal_fallback' } })).toBe(false);
    expect(stated([], { total_amount: 100, raw_sections: { total_amount_basis: 'stated_total' } })).toBe(true);
    expect(stated([], { total_amount: 100, raw_sections: { total_amount_basis: 'current_due' } })).toBe(true);
    expect(stated([], { total_amount: 100 })).toBe(true);
    expect(stated([{ key: 'total_amount', source: 'human_assertion', value: 100 }],
      { total_amount: 100, raw_sections: { total_amount_basis: 'subtotal_fallback' } })).toBe(true);
  });
});
