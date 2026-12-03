import { describe, expect, it } from 'vitest';
import { applyClaimSpanTransform, claimSpanEvidenceRef } from './claimSpans';
import { invoiceTypedFieldClaimSpans } from './invoiceClaimSpans';
import { cleanInvoicePartyName, normalizeCanonicalInvoiceNumber } from './invoiceNames';

// Shared with INV3 in scripts/sql/verify-gate3-invoice-claim-proofs.sql.
const NUMBER_VECTORS: ReadonlyArray<readonly [string, string | null]> = [
  ['INV-1047', 'INV-1047'], ['inv 0047', 'INV-47'], ['2026-7', '2026-007'], ['20260007', '2026-007'],
  ['2026-1234', '2026-1234'], ['A/B 12', 'A-B-12'], ['  ', null], ['1047', '1047'], ['INV000', 'INV-0'],
];
const PARTY_VECTORS: ReadonlyArray<readonly [string, string | null]> = [
  ['Acme Debris Services LLC', 'Acme Debris Services LLC'], ['ACME DEBRIS SERVICES, INC', 'Acme Debris Services, Inc.'],
  ['Vendor: City of Springfield', 'City of Springfield'], ['Acme Co Invoice No 12', 'Acme Co'],
  ['Acme 555-123-4567 Co', 'Acme Co'], ['AB', null], ['$1,000.00', null], ['ROADWAYS LLC', 'Roadways LLC'],
];

const page = (text: string, page_number = 1) => ({ page_number, text });

describe('invoice claim proofs', () => {
  it('normalizers match the SQL mirror vectors', () => {
    for (const [input, expected] of NUMBER_VECTORS) expect([input, normalizeCanonicalInvoiceNumber(input)]).toEqual([input, expected]);
    for (const [input, expected] of PARTY_VECTORS) expect([input, cleanInvoicePartyName(input)]).toEqual([input, expected]);
  });

  it('proves each amount only by its own label family', () => {
    const text = 'Subtotal: $10,000.00\nSales Tax: $500.00\nRetainage Total 1,000.00\nPayments Total 2,000.00\n'
      + 'Invoice Total: $10,500.00\nAmount Due: $7,500.00';
    const proof = invoiceTypedFieldClaimSpans({ subtotal_amount: 10000, total_amount: 10500, current_amount_due: 7500,
      raw_sections: { current_amount_due_basis: 'explicit_due' } }, [page(text)]);
    expect(proof.withholdings).toEqual([]);
    expect(proof.spans.map((s) => [s.source_path[2], s.quote, s.transform])).toEqual([
      ['subtotal_amount', 'Subtotal: $10,000.00', 'labeled_amount'],
      ['total_amount', 'Total: $10,500.00', 'labeled_amount'],
      ['current_amount_due', 'Amount Due: $7,500.00', 'labeled_amount'],
    ]);
  });

  it('never proves a copied amount due, and withholds conflicts and unlabelled values precisely', () => {
    expect(invoiceTypedFieldClaimSpans({ total_amount: 500, current_amount_due: 500,
      raw_sections: { current_amount_due_basis: 'total_fallback' } }, [page('Invoice Total: $500.00')]).spans
      .map((s) => s.source_path[2])).toEqual(['total_amount']);
    const conflict = invoiceTypedFieldClaimSpans({ total_amount: 500 },
      [page('Invoice Total: $500.00'), page('Grand Total: $600.00', 2)]);
    expect(conflict).toEqual({ spans: [], withholdings: [{ source_path: ['fields', 'typed_fields', 'total_amount'], reason: 'claim_label_conflict' }] });
    expect(invoiceTypedFieldClaimSpans({ total_amount: 500, line_item_count: 2 }, [page('Due on receipt')]).withholdings
      .map((w) => w.reason)).toEqual(['claim_label_not_found', 'claim_derived_value_unsupported']);
  });

  it('binds a lossless numeric invoice number, never a lossy one', () => {
    const payload = (raw: string) => {
      const pages = [page(`Invoice # ${raw}\n`)];
      const proof = invoiceTypedFieldClaimSpans({ invoice_number_raw: raw }, pages);
      return { extraction: { evidence_v1: { page_text: pages, claim_spans: proof.spans } } };
    };
    const ref = (raw: string, value: number) => claimSpanEvidenceRef({ payload: payload(raw),
      sourcePath: ['fields', 'typed_fields', 'invoice_number_raw'], fieldType: 'number', value });
    expect(ref('1047', 1047)).not.toBeNull();
    expect(ref('01047', 1047)).toBeNull();
    expect(applyClaimSpanTransform('invoice_status', 'Unpaid')).toBe('UNPAID');
  });
});
