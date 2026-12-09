import { describe, expect, it } from 'vitest';

import type { PdfFormField } from '@/lib/extraction/pdf/extractForms';
import type { PdfTable, PdfTableRow } from '@/lib/extraction/pdf/extractTables';
import {
  isPlausiblePartyName,
  isUnitOfMeasureToken,
  letterheadEntityLine,
} from '@/lib/invoices/invoiceFieldIdentity';
import { extractInvoiceTypedFields, resolveInvoiceLineCode } from '@/lib/invoices/invoiceParser';

// Invoice field extraction integrity. Recovered from the preserved Project
// Truth review (ENG-2 / ENG-7 invoice side, 06815e2) on synthetic invoices
// modeled on the Goodlettsville cover and haul-out ticket layouts, extended to
// the substitutions confirmed on main (form-label substring matches, the
// "Invoice To" + "Total" client, clause fragments as parties).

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

function field(id: string, label: string, value: string): PdfFormField {
  return { id, label, value, page_number: 1 } as unknown as PdfFormField;
}

function withTables(tables: PdfTable[]) {
  return { pdf: { tables: { tables } } } as never;
}

function withForms(fields: PdfFormField[]) {
  return { pdf: { forms: { fields } } } as never;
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
    expect(typed.client_name).toBe('City of Goodlettsville');
    expect(typed.invoice_number).toBe('GOD-H02');
    expect(typed.total_amount).toBe(1258605);
  });

  it('still reads a labeled vendor and requires the delimiter', () => {
    expect(extractInvoiceTypedFields({ text: 'INVOICE\nVendor: Acme Debris Removal, LLC\nTotal $10.00' }).vendor_name)
      .toBe('Acme Debris Removal, LLC');
    expect(extractInvoiceTypedFields({ text: 'INVOICE\nthe vendor Acme agrees\nTotal $10.00' }).vendor_name ?? null)
      .toBeNull();
  });

  it('reads the remit-to line when no role label exists', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nTotal $10.00\nMake all checks payable to Zed Hauling, LLC',
    });
    expect(typed.vendor_name).toBe('Zed Hauling, LLC');
  });

  it('does not read a "From Date" form field as the vendor', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nTotal $10.00',
      contentLayers: withForms([
        field('f1', 'From Date', '11/01/2026'),
        field('f2', 'Vendor', 'Acme Debris Removal, LLC'),
      ]),
    });
    expect(typed.vendor_name).toBe('Acme Debris Removal, LLC');
  });

  it('leaves the vendor null when only a "From Date" field exists', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nTotal $10.00',
      contentLayers: withForms([field('f1', 'From Date', '11/01/2026')]),
    });
    expect(typed.vendor_name).toBeNull();
  });

  it('does not take the billed party\'s own entity line as the letterhead vendor', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nBill To:\nAcme Holdings LLC\nVendor: Zed Hauling, LLC\nTotal $500.00',
    });
    expect(typed.client_name).toBe('Acme Holdings LLC');
    expect(typed.vendor_name).toBe('Zed Hauling, LLC');

    const noVendor = extractInvoiceTypedFields({
      text: 'INVOICE\nBill To\nAcme Holdings LLC\nTotal $500.00',
    });
    expect(noVendor.client_name).toBe('Acme Holdings LLC');
    expect(noVendor.vendor_name).toBeNull();
  });
});

describe('invoice billed party identity', () => {
  it('does not read "Invoice Total" as "Invoice To" + "tal"', () => {
    const typed = extractInvoiceTypedFields({ text: 'INVOICE\nInvoice Total $500.00\nTotal $500.00' });
    expect(typed.client_name).toBeNull();
    expect(typed.total_amount).toBe(500);
  });

  it('does not read a clause as the client', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nVendor: Acme LLC\nthe client requests payment within 30 days\nTotal $10.00',
    });
    expect(typed.client_name).toBeNull();
    expect(typed.vendor_name).toBe('Acme LLC');
  });

  it('reads a labeled Bill To and ignores neighbouring owner-style labels', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nTotal $10.00',
      contentLayers: withForms([
        field('f1', "Owner's Project No", '2026-114'),
        field('f2', 'Bill To', 'City of Goodlettsville'),
      ]),
    });
    expect(typed.client_name).toBe('City of Goodlettsville');
  });
});

describe('invoice number and date attribution', () => {
  it('does not read the Invoice Date as the invoice number', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nTotal $10.00',
      contentLayers: withForms([
        field('f1', 'Invoice Date', '11/01/2026'),
        field('f2', 'Invoice Number', 'INV-2026-044'),
        field('f3', 'Due Date', '12/01/2026'),
      ]),
    });
    expect(typed.invoice_number_raw).toBe('INV-2026-044');
    expect(typed.invoice_date).toBe('2026-11-01');
  });

  it('leaves the invoice number null when only an Invoice Date field exists', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nTotal $10.00',
      contentLayers: withForms([field('f1', 'Invoice Date', '11/01/2026')]),
    });
    expect(typed.invoice_number).toBeNull();
  });

  it('does not read a Due Date as the invoice date', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nTotal $10.00',
      contentLayers: withForms([
        field('f1', 'Due Date', '12/01/2026'),
        field('f2', 'Invoice Date', '11/01/2026'),
      ]),
    });
    expect(typed.invoice_date).toBe('2026-11-01');
  });

  it('does not read "Invoice Notes" as an invoice number', () => {
    const typed = extractInvoiceTypedFields({ text: 'INVOICE\nInvoice Notes: Payment due on receipt\nTotal $500.00' });
    expect(typed.invoice_number).toBeNull();
    expect(extractInvoiceTypedFields({ text: 'Invoice No. 12-044\nTotal $5.00' }).invoice_number_raw).toBe('12-044');
    expect(extractInvoiceTypedFields({ text: 'Invoice # 12-044\nTotal $5.00' }).invoice_number_raw).toBe('12-044');
  });
});

describe('invoice billing unit, route and line code', () => {
  it('reads U/M as the unit, keeps the route separate and never codes a unit (GOD-T01 class)', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nVendor: Phillips Heavy, Inc.\nTotal $107,989.00',
      contentLayers: withTables([
        table('t1', ['U/M', 'Origin/Destination', 'Qty', 'Unit Price', 'Amount'], [
          row('t1:r1', 1, ['CY', 'From DMS to FDS', '15,427', '7.00', '107,989.00']),
        ]),
      ]),
    });
    expect(typed.line_items).toHaveLength(1);
    const line = typed.line_items[0];
    expect(line?.unit).toBe('CY');
    expect(line?.route).toBe('From DMS to FDS');
    expect(line?.line_code).toBeNull();
    expect(line?.line_description).toBeNull();
    expect(line?.billing_rate_key).not.toBe('CY');
    expect(line?.quantity).toBe(15427);
    expect(line?.unit_price).toBe(7);
    expect(line?.line_total).toBe(107989);
  });

  it('moves route text out of a unit column', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nVendor: Phillips Heavy, Inc.\nTotal $70.00',
      contentLayers: withTables([
        table('t2', ['Code', 'Description', 'Qty', 'Unit', 'Unit Price', 'Amount'], [
          row('t2:r1', 1, ['1G', 'Haul out', '10', 'From DMS to FDS', '7.00', '70.00']),
        ]),
      ]),
    });
    const line = typed.line_items[0];
    expect(line?.line_code).toBe('1G');
    expect(line?.unit).toBeNull();
    expect(line?.route).toBe('From DMS to FDS');
    expect(line?.unit_price).toBe(7);
  });

  it('does not read a Unit Price column as the unit', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nVendor: Phillips Heavy, Inc.\nTotal $270.00',
      contentLayers: withTables([
        table('t3', ['Code', 'Description', 'Qty', 'Unit Price', 'Amount'], [
          row('t3:r1', 1, ['2A', 'Grinding', '10', '27.00', '270.00']),
        ]),
      ]),
    });
    expect(typed.line_items[0]?.unit).toBeNull();
    expect(typed.line_items[0]?.unit_price).toBe(27);
    expect(typed.line_items[0]?.quantity).toBe(10);
  });

  it('reads a Unit of Measure column and does not take the description as the line code', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nVendor: Phillips Heavy, Inc.\nTotal $70.00',
      contentLayers: withTables([
        table('t4', ['Description', 'Qty', 'Unit of Measure', 'Rate', 'Amount'], [
          row('t4:r1', 1, ['Haul out', '10', 'CY', '7.00', '70.00']),
        ]),
      ]),
    });
    const line = typed.line_items[0];
    expect(line?.unit).toBe('CY');
    expect(line?.line_code).toBeNull();
    expect(line?.line_description).toBe('Haul out');
  });

  it('keeps an explicit code column as the line code', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nVendor: Zed LLC\nTotal $70.00',
      contentLayers: withTables([
        table('t5', ['Rate Code', 'Description', 'Quantity', 'Unit', 'Rate', 'Amount'], [
          row('t5:r1', 1, ['1G', 'Haul out', '10', 'CY', '7.00', '70.00']),
        ]),
      ]),
    });
    const line = typed.line_items[0];
    expect(line?.line_code).toBe('1G');
    expect(line?.unit).toBe('CY');
    expect(line?.quantity).toBe(10);
    expect(line?.unit_price).toBe(7);
    expect(line?.line_total).toBe(70);
  });

  it('keeps a stated unit from a plural "Units" column and reads a numeric one as the quantity', () => {
    const textUnits = extractInvoiceTypedFields({
      text: 'INVOICE\nVendor: Zed LLC\nTotal $70.00',
      contentLayers: withTables([
        table('t6', ['Description', 'Units', 'Rate', 'Amount'], [
          row('t6:r1', 1, ['Tree removal', 'Cubic Yards', '7.00', '70.00']),
        ]),
      ]),
    });
    expect(textUnits.line_items[0]?.unit).toBe('Cubic Yards');
    expect(textUnits.line_items[0]?.unit_price).toBe(7);
    expect(textUnits.line_items[0]?.line_total).toBe(70);

    const numericUnits = extractInvoiceTypedFields({
      text: 'INVOICE\nVendor: Zed LLC\nTotal $70.00',
      contentLayers: withTables([
        table('t7', ['Description', 'Units', 'Rate', 'Amount'], [
          row('t7:r1', 1, ['Tree removal', '10', '7.00', '70.00']),
        ]),
      ]),
    });
    expect(numericUnits.line_items[0]?.quantity).toBe(10);
    expect(numericUnits.line_items[0]?.unit).toBeNull();
  });

  it('rejects a bare unit of measure as a structured line code', () => {
    expect(isUnitOfMeasureToken('CY')).toBe(true);
    expect(isUnitOfMeasureToken('1G')).toBe(false);
    const resolution = resolveInvoiceLineCode({ line_code: 'CY', quantity: 15427 });
    expect(resolution.value).toBeNull();
    expect(resolution.rejectedCandidates[0]?.reason).toBe('unit_of_measure');
    expect(resolveInvoiceLineCode({ line_code: '1A', quantity: 3 }).value).toBe('1A');
  });

  it.each([
    ['Units', 'Cubic Yards', 'unit'],
    ['Route', 'From DMS to FDS', 'route'],
  ])('does not treat a leading %s cell as a line code', (header, value, fieldName) => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nTotal $70.00',
      contentLayers: withTables([
        table('t8', [header, 'Description', 'Qty', 'Rate', 'Amount'], [
          row('t8:r1', 1, [value, 'Haul out', '10', '7.00', '70.00']),
        ]),
      ]),
    });
    expect(typed.line_items).toHaveLength(1);
    expect(typed.line_items[0]).toMatchObject({
      [fieldName]: value,
      line_code: null,
      line_description: 'Haul out',
      quantity: 10,
      unit_price: 7,
      line_total: 70,
    });
  });

  it('does not use a labeled description as the unit when the unit column is absent', () => {
    const typed = extractInvoiceTypedFields({
      text: 'INVOICE\nTotal $70.00',
      contentLayers: withTables([
        table('t9', ['Description', 'Qty', 'Rate', 'Amount'], [
          row('t9:r1', 1, ['Load', '10', '7.00', '70.00']),
        ]),
      ]),
    });
    expect(typed.line_items).toHaveLength(1);
    expect(typed.line_items[0]).toMatchObject({ line_description: 'Load', unit: null });
  });
});

describe('invoiceFieldIdentity gates', () => {
  it('rejects fragments and accepts real party names', () => {
    expect(isPlausiblePartyName('Phillips Heavy, Inc.')).toBe(true);
    expect(isPlausiblePartyName('City of Goodlettsville')).toBe(true);
    expect(isPlausiblePartyName('ROW to DMS 46,615.00 27.00 1,258,605.00')).toBe(false);
    expect(isPlausiblePartyName('Acme agrees')).toBe(false);
    expect(isPlausiblePartyName('123 Main Street Suite 4')).toBe(false);
    expect(isPlausiblePartyName(null)).toBe(false);
  });

  it('skips a letterhead that is the billed party or follows a bill-to label', () => {
    const text = 'INVOICE\nBill To:\nAcme Holdings LLC\nZed Hauling, LLC';
    expect(letterheadEntityLine(text)).toBe('Zed Hauling, LLC');
    expect(letterheadEntityLine('Zed Hauling, LLC\nAcme Holdings LLC', ['Acme Holdings LLC'])).toBe('Zed Hauling, LLC');
    expect(letterheadEntityLine('Acme Holdings LLC', ['acme holdings llc'])).toBeNull();
  });
});
