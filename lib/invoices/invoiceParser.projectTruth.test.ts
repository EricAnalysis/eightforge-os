import { describe, expect, it } from 'vitest';

import type { PdfTable, PdfTableRow } from '@/lib/extraction/pdf/extractTables';
import { invoiceTypedFieldClaimSpans } from '@/lib/extraction/claimEvidence/invoiceClaimSpans';
import {
  extractInvoiceTypedFields,
  isUnitOfMeasureToken,
  resolveInvoiceLineCode,
} from '@/lib/invoices/invoiceParser';

// Project truth review ENG-2 / ENG-7 (2026-12-04) on synthetic invoices
// modeled on the Goodlettsville cover and haul-out ticket layouts.

function row(id: string, index: number, cells: string[]): PdfTableRow {
  return {
    id,
    page_number: 1,
    row_index: index,
    cells: cells.map((text, column_index) => ({ column_index, text })),
    raw_text: cells.join(' '),
  };
}

function table(id: string, headers: string[], rows: PdfTableRow[]): PdfTable {
  return { id, page_number: 1, headers, header_context: [], rows, confidence: 0.94 };
}

const coverText = [
  'PHILLIPS HEAVY, INC.',
  'INVOICE',
  'Invoice Number: GOD-H02',
  'Bill To: City of Goodlettsville',
  'Vegetative loading and hauling, from',
  'ROW to DMS 46,615.00 27.00 1,258,605.00',
  'Total $1,258,605.00',
].join('\n');

describe('invoice vendor identity', () => {
  it('never takes a line-item fragment as the vendor; uses the letterhead entity', () => {
    const typed = extractInvoiceTypedFields({ text: coverText });
    expect(typed.vendor_name).toBe('Phillips Heavy, Inc.');
  });

  it('withholds the letterhead vendor claim (no role label proves it)', () => {
    const typed = extractInvoiceTypedFields({ text: coverText });
    const proof = invoiceTypedFieldClaimSpans(typed as unknown as Record<string, unknown>, [
      { page_number: 1, source_method: 'pdf_text', text: coverText },
    ] as never);
    expect(proof.spans.some((s) => s.source_path.includes('vendor_name'))).toBe(false);
    expect(proof.withholdings.some((w) => w.source_path[2] === 'vendor_name')).toBe(true);
  });

  it('still reads a labeled vendor and requires the delimiter', () => {
    expect(extractInvoiceTypedFields({ text: 'INVOICE\nVendor: Acme Debris Removal, LLC\nTotal $10.00' }).vendor_name)
      .toBe('Acme Debris Removal, LLC');
    expect(extractInvoiceTypedFields({ text: 'INVOICE\nthe vendor Acme agrees\nTotal $10.00' }).vendor_name ?? null)
      .toBeNull();
  });
});

describe('invoice billing unit and route', () => {
  it('reads U/M as the unit, keeps the route separate and never codes a unit (GOD-T01 class)', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nVendor: Phillips Heavy, Inc.\nTotal $107,989.00',
      contentLayers: {
        pdf: {
          tables: {
            tables: [table('t1', ['U/M', 'Origin/Destination', 'Qty', 'Unit Price', 'Amount'], [
              row('t1:r1', 1, ['CY', 'From DMS to FDS', '15,427', '7.00', '107,989.00']),
            ])],
          },
        },
      },
    } as never);
    const line = typed.line_items[0];
    expect(line?.unit).toBe('CY');
    expect(line?.route).toBe('From DMS to FDS');
    expect(line?.line_code).toBeNull();
    expect(line?.billing_rate_key).not.toBe('CY');
  });

  it('moves route text out of a unit column', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nVendor: Phillips Heavy, Inc.\nTotal $70.00',
      contentLayers: {
        pdf: {
          tables: {
            tables: [table('t2', ['Code', 'Description', 'Qty', 'Unit', 'Unit Price', 'Amount'], [
              row('t2:r1', 1, ['1G', 'Haul out', '10', 'From DMS to FDS', '7.00', '70.00']),
            ])],
          },
        },
      },
    } as never);
    const line = typed.line_items[0];
    expect(line?.line_code).toBe('1G');
    expect(line?.unit).toBeNull();
    expect(line?.route).toBe('From DMS to FDS');
  });

  it('does not read a Unit Price column as the unit', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nVendor: Phillips Heavy, Inc.\nTotal $270.00',
      contentLayers: {
        pdf: {
          tables: {
            tables: [table('t3', ['Code', 'Description', 'Qty', 'Unit Price', 'Amount'], [
              row('t3:r1', 1, ['2A', 'Grinding', '10', '27.00', '270.00']),
            ])],
          },
        },
      },
    } as never);
    expect(typed.line_items[0]?.unit).toBeNull();
    expect(typed.line_items[0]?.unit_price).toBe(27);
  });

  it('rejects a bare unit of measure as a structured line code', () => {
    expect(isUnitOfMeasureToken('CY')).toBe(true);
    expect(isUnitOfMeasureToken('1G')).toBe(false);
    const resolution = resolveInvoiceLineCode({ line_code: 'CY', quantity: 15427 });
    expect(resolution.value).toBeNull();
    expect(resolution.rejectedCandidates[0]?.reason).toBe('unit_of_measure');
    expect(resolveInvoiceLineCode({ line_code: '1A', quantity: 3 }).value).toBe('1A');
  });
});
