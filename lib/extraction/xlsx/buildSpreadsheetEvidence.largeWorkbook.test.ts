import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { utils, write } from 'xlsx';

import { parseWorkbook } from '@/lib/extraction/xlsx/parseWorkbook';
import { detectSheets } from '@/lib/extraction/xlsx/detectSheets';
import { normalizeTransactionData } from '@/lib/extraction/xlsx/normalizeTransactionData';
import { buildSpreadsheetEvidence } from '@/lib/extraction/xlsx/buildSpreadsheetEvidence';

// V1 final qualification: the complete Golden export (5,233 rows x 89 columns)
// crashed production extraction with "RangeError: Maximum call stack size
// exceeded": the per-cell evidence array was appended with push(...spread),
// which passes every element as a call argument. A synthetic export of the
// same shape and size reproduces it without the real corpus.
const HEADERS = ['Ticket ID', 'Ticket No', 'Ticket Type', 'Load Date', 'Truck', 'Truck Capacity', 'Material', 'Service Item',
  'Diameter', 'Disposal Site', 'Disposal Site Type', 'CYD', 'Mileage', 'Net Tonnage', 'Invoice Date', 'Invoice Status',
  'Rate Code', 'Rate Description', 'Invoice #', 'Transaction #', 'Transaction Rate', 'Transaction Quantity', 'Extended Cost',
  'Net Quantity', 'Ticket Notes', 'Eligibility', 'Eligibility Internal Comments', 'Eligibility External Comments',
  'Load Latitude', 'Load Longitude', 'Disposal Latitude', 'Disposal Longitude'];
const ROWS = 8000;

function largeExport(): ArrayBuffer {
  const rows: unknown[][] = [HEADERS];
  for (let i = 0; i < ROWS; i += 1) {
    rows.push([`ID-${i}`, `T-${Math.floor(i / 2)}`, 'Mobile', '2026-03-01', `TRK-${i % 40}`, 60, 'Vegetation', '', 0,
      'TDSRS 1', 'TDSRS', 40, 5.2, 0, '2026-03-10', 'Finalized', i % 2 ? '2A' : '1A', 'CLIN rate', 'INV-1', i % 2 ? 23 : 1,
      7.95, 40, 318, 40, '', 'Eligible', '', '', 36.1, -86.8, 36.2, -86.7]);
  }
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, utils.aoa_to_sheet(rows), 'Ticket Query Results');
  const buffer = write(workbook, { type: 'buffer', bookType: 'xlsx' });
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

describe('buildSpreadsheetEvidence on a complete-population export', () => {
  it('keeps every transaction cell as evidence without overflowing the call stack', { timeout: 180000 }, async () => {
    const workbook = await parseWorkbook(largeExport());
    const detectedSheets = detectSheets(workbook);
    const transactionData = normalizeTransactionData({ workbook, detectedSheets });
    assert.equal(transactionData.records.length, ROWS);
    const expectedCells = new Set(transactionData.records.flatMap((record) => Object.values(record.field_evidence_ids)));
    assert.ok(expectedCells.size > 150_000, `fixture too small to reproduce: ${expectedCells.size} cells`);

    const result = buildSpreadsheetEvidence({ sourceDocumentId: 'golden-shape', workbook, detectedSheets, transactionData });
    const cells = result.evidence.filter((entry) => entry.kind === 'sheet_cell');
    assert.equal(cells.length, expectedCells.size, 'every mapped cell has exactly one evidence object');
    const last = transactionData.records[ROWS - 1]!;
    assert.ok(result.evidence.some((entry) => entry.kind === 'sheet_cell' && entry.location?.row === last.source_row_number));
  });
});
