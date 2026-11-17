import { describe, expect, it } from 'vitest';
import type { PdfTable } from '@/lib/extraction/pdf/extractTables';
import { extractCleanStructuralRateRows, STRUCTURAL_DESCRIPTION_RULE } from './exhibitARateTableRows';

type Row = PdfTable['rows'][number];

function cell(column_index: number, text: string, id: string, source: 'pdfjs' | 'ocr_fallback' = 'pdfjs') {
  return { column_index, text, source, source_observation_ids: [id] };
}

/** A native staffing table: Positions | Hourly Rate ($) | Est. Staff | Est. Total. */
function staffingTable(overrides: { labels?: string[]; rows?: Row[] } = {}): PdfTable {
  const labels = overrides.labels ?? ['Positions', 'Hourly Rate ($)', 'Est. Staff', 'Est. Total'];
  const row = (n: number, values: string[], aligned?: Row['aligned_cells'], issue?: string): Row => ({
    id: `pdf:table:p2:t1:r${n}`, page_number: 2, row_index: n, raw_text: values.join(' '),
    // The legacy cells, as the gap splitter produced them (rate and staff merged).
    cells: [cell(0, values[0], `r${n}d`), cell(1, `${values[1]} ${values[2]}`, `r${n}r`), cell(2, '13', `r${n}h`), cell(3, values[3], `r${n}t`)],
    anchor_observation_ids: [`r${n}d`],
    ...(aligned ? { aligned_cells: aligned } : {}),
    ...(issue ? { alignment_issue: issue } : {}),
  });
  const aligned = (n: number, values: string[]) => values.map((text, column_index) =>
    ({ column_index, text, source_observation_ids: [`r${n}c${column_index}`] }));
  return {
    id: 'pdf:table:p2:t1', page_number: 2, confidence: 0.75, headers: [], header_context: ['Rate Staff Hours Days'],
    column_model: { version: 'pdf_table_column_model_v1', header_line_count: 2,
      columns: labels.map((label, column_index) => ({ column_index, label, x_min: column_index * 100, x_max: column_index * 100 + 50,
        source_observation_ids: [`h${column_index}`] })) },
    rows: overrides.rows ?? [
      row(1, ['Operations Manager', '$125.00', '1', '$11,375.00'], aligned(1, ['Operations Manager', '$125.00', '1', '$11,375.00'])),
      row(2, ['Operations Manager (Mobilization/Demobilization)', '$125.00', '1', '$2,000.00'],
        aligned(2, ['Operations Manager (Mobilization/Demobilization)', '$125.00', '1', '$2,000.00'])),
      row(3, ['Data Manager', '$110.00', '1', '$11,880.00'], undefined, 'association_ambiguous'),
    ],
  } as PdfTable;
}

describe('structural rate rows by source-established semantic roles', () => {
  it('reads the hourly rate from the rate column with the header basis; the estimated total is never the rate', () => {
    const rows = extractCleanStructuralRateRows([staffingTable()]);
    expect(rows.map((r) => [r.description, r.unit, r.rate, r.rate_authority?.status])).toEqual([
      ['Operations Manager', 'Hour', 125, 'read'],
      ['Operations Manager (Mobilization/Demobilization)', 'Hour', 125, 'read'],
    ]);
    expect(rows[1].table_cell_evidence).toEqual({
      table_id: 'pdf:table:p2:t1', table_row_id: 'pdf:table:p2:t1:r2', description_rule: STRUCTURAL_DESCRIPTION_RULE,
      unit_basis: 'rate_header',
      cells: [
        { role: 'description', column_index: 0, authored_raw_text: 'Operations Manager (Mobilization/Demobilization)', source_observation_ids: ['r2c0'] },
        { role: 'rate', column_index: 1, authored_raw_text: '$125.00', source_observation_ids: ['r2c1'] },
      ],
    });
    // The ambiguous row has no identifiable rate: left to the money-row inventory.
    expect(rows.some((r) => r.row_id.endsWith(':r3'))).toBe(false);
  });

  it('keeps a row whose unit is a number as a review candidate, never a rate', () => {
    const table = staffingTable({ labels: ['Positions', 'Rate', 'Unit', 'Est. Total'] });
    const rows = extractCleanStructuralRateRows([table]);
    expect(rows.map((r) => [r.rate, r.unit, r.rate_authority])).toEqual([
      [null, null, { status: 'review_required', basis: 'column_roles_unverified', candidate_rate: 125, candidate_rate_raw: '$125.00' }],
      [null, null, { status: 'review_required', basis: 'column_roles_unverified', candidate_rate: 125, candidate_rate_raw: '$125.00' }],
    ]);
    expect(rows.every((r) => r.table_cell_evidence === undefined)).toBe(true);
  });

  it('never prices positionally: a native table without a source-established role map is review-only', () => {
    // "Cost" is not a recognised role: the header establishes no unit-rate column.
    const noModel = { ...staffingTable({ labels: ['Positions', 'Cost', 'Est. Staff', 'Total Amount'] }) };
    const legacy = { ...noModel, column_model: undefined, headers: ['Description', 'Unit', 'Destination', 'Rate'],
      rows: noModel.rows.map((row) => ({ ...row, cells: [cell(0, 'Hauling', 'a'), cell(1, 'CY', 'b'), cell(2, 'N/A', 'c'), cell(3, '$12.50', 'd')] })) };
    for (const table of [noModel, legacy] as PdfTable[]) {
      const rows = extractCleanStructuralRateRows([table]);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.rate === null && r.rate_authority?.status === 'review_required'
        && (r.rate_authority.basis === 'column_roles_unverified') && !r.table_cell_evidence)).toBe(true);
    }
  });

  it('leaves scanned tables on their existing scanned-source review path', () => {
    const scanned = { ...staffingTable(), column_model: undefined, rows: staffingTable().rows.map((row) => ({ ...row,
      cells: [cell(0, 'Hauling', 'a', 'ocr_fallback'), cell(1, 'CY', 'b', 'ocr_fallback'), cell(2, 'N/A', 'c', 'ocr_fallback'),
        cell(3, '$27.00', 'd', 'ocr_fallback')] })) } as PdfTable;
    const rows = extractCleanStructuralRateRows([scanned]);
    expect(rows.map((r) => r.rate_authority)).toEqual([
      { status: 'review_required', basis: 'scanned_source', candidate_rate: 27, candidate_rate_raw: '$27.00' }]);
  });
});
