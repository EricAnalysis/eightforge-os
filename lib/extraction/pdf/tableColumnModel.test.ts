import { describe, expect, it } from 'vitest';
import type { PdfLayoutLine, PdfToken } from '@/lib/extraction/pdf/extractText';
import { buildPdfTableColumnModel } from './tableColumnModel';

type T = readonly [id: string, text: string, x0: number, x1: number, source?: 'pdfjs' | 'ocr_fallback'];

function line(y: number, tokens: readonly T[]): PdfLayoutLine {
  return {
    id: `l${y}`, page_number: 2, y, x_min: 0, x_max: 600, kind: 'text',
    text: tokens.map((t) => t[1]).join(' '),
    tokens: tokens.map(([id, text, x0, x1, source]) => ({
      text, x: x0, width: x1 - x0, y, height: 10, source: source ?? 'pdfjs', observation_id: id,
    }) as unknown as PdfToken),
  };
}

/** The Post Disaster staffing layout: a three-line header and a centred two-line description. */
function staffing(centredY = 316) {
  const lines = [
    line(372, [['h1', 'Positions', 148, 189], ['h2', 'Hourly', 269, 299], ['h3', 'Est.', 316, 333], ['h4', 'Est. Total', 456, 498]]),
    line(359, [['h2b', 'Rate', 273, 294], ['h3b', 'Staff', 314, 335]]),
    line(345, [['h2c', '($)', 278, 290]]),
    line(331, [['a1', 'Debris Monitors (Bucket Trucks)', 82, 225], ['a2', '$36.26', 269, 299], ['a3', '20', 319, 330], ['a4', '$377,104.00', 456, 512]]),
    line(centredY, [['c1', 'Debris Monitors (Bucket Trucks) Parks', 82, 252]]),
    line(309, [['b2', '$36.26', 269, 299], ['b3', '10', 319, 330], ['b4', '$188,552.00', 456, 512]]),
    line(302, [['c2', 'and Trails', 82, 125]]),
    line(288, [['d1', 'Data Manager', 82, 146], ['d2', '$69.00', 269, 299], ['d3', '2', 322, 327], ['d4', '$99,360.00', 462, 512]]),
  ];
  // The existing detector merged rate and staff into one cell and attached the
  // centred line to the row above; the model must not depend on either.
  const rows = [
    { anchorLineIndex: 3, tokens: [...lines[3].tokens, ...lines[4].tokens], cellObservationIds: [['a1'], ['a2', 'a3'], ['a4'], ['c1']] },
    { anchorLineIndex: 5, tokens: [...lines[5].tokens, ...lines[6].tokens], cellObservationIds: [['b2', 'b3'], ['b4'], ['c2']] },
    { anchorLineIndex: 7, tokens: lines[7].tokens, cellObservationIds: [['d1'], ['d2', 'd3'], ['d4']] },
  ];
  return { lines, rows };
}

describe('native table column model (pdf_table_column_model_v1)', () => {
  it('reads a multirow header and associates a centred description to its row', () => {
    const { lines, rows } = staffing();
    const result = buildPdfTableColumnModel({ pageLines: lines, firstDataLineIndex: 3, rows });
    expect(result.column_model?.columns.map((c) => [c.label, c.source_observation_ids])).toEqual([
      ['Positions', ['h1']], ['Hourly Rate ($)', ['h2', 'h2b', 'h2c']], ['Est. Staff', ['h3', 'h3b']], ['Est. Total', ['h4']],
    ]);
    expect(result.rows.map((r) => r.aligned_cells?.map((c) => c.text))).toEqual([
      ['Debris Monitors (Bucket Trucks)', '$36.26', '20', '$377,104.00'],
      ['Debris Monitors (Bucket Trucks) Parks and Trails', '$36.26', '10', '$188,552.00'],
      ['Data Manager', '$69.00', '2', '$99,360.00'],
    ]);
    expect(result.rows[1].aligned_cells?.[0].source_observation_ids).toEqual(['c1', 'c2']);
    expect(result.rows.map((r) => r.anchor_observation_ids)).toEqual([['a1', 'a2', 'a3', 'a4'], ['b2', 'b3', 'b4'], ['d1', 'd2', 'd3', 'd4']]);
  });

  it('withholds a description line equidistant from two rows (both rows)', () => {
    // Midway between the two anchors' centres (336 and 314).
    const { lines, rows } = staffing(320);
    const result = buildPdfTableColumnModel({ pageLines: lines, firstDataLineIndex: 3, rows });
    expect(result.rows.map((r) => r.alignment_issue ?? null)).toEqual(['association_ambiguous', 'association_ambiguous', null]);
  });

  it('withholds a row whose token spans two columns (a merged semantic cell)', () => {
    const { lines, rows } = staffing();
    lines[7] = line(288, [['d1', 'Data Manager', 82, 146], ['d2', '$69.00 2', 269, 327], ['d4', '$99,360.00', 462, 512]]);
    rows[2] = { anchorLineIndex: 7, tokens: lines[7].tokens, cellObservationIds: [['d1'], ['d2'], ['d4']] };
    const result = buildPdfTableColumnModel({ pageLines: lines, firstDataLineIndex: 3, rows });
    expect(result.rows[2]).toMatchObject({ alignment_issue: 'token_unaligned' });
    expect(result.rows[2].aligned_cells).toBeUndefined();
  });

  it('has no model without a digit-free header block, with reused or scanned header tokens, or a distant header', () => {
    const { lines, rows } = staffing();
    expect(buildPdfTableColumnModel({ pageLines: lines.slice(3), firstDataLineIndex: 0,
      rows: rows.map((r) => ({ ...r, anchorLineIndex: r.anchorLineIndex - 3 })) }).model_issue).toBe('header_missing');
    expect(buildPdfTableColumnModel({ pageLines: lines, firstDataLineIndex: 3, rows,
      excludedObservationIds: new Set(['h4']) }).model_issue).toBe('header_observation_reused');
    const scanned = [...lines];
    scanned[0] = line(372, [['h1', 'Positions', 148, 189, 'ocr_fallback'], ['h2', 'Hourly', 269, 299]]);
    expect(buildPdfTableColumnModel({ pageLines: scanned, firstDataLineIndex: 3, rows }).model_issue).toBe('header_observation_missing');
    const numeric = [...lines];
    numeric[2] = line(345, [['h2c', '(2025)', 278, 290]]);
    expect(buildPdfTableColumnModel({ pageLines: numeric, firstDataLineIndex: 3, rows }).model_issue).toBe('header_missing');
  });

  it('marks every row when a published cell has no observations', () => {
    const { lines, rows } = staffing();
    rows[0] = { ...rows[0], cellObservationIds: [['a1'], undefined as unknown as string[], ['a4'], ['c1']] };
    const result = buildPdfTableColumnModel({ pageLines: lines, firstDataLineIndex: 3, rows });
    expect(result.rows.every((r) => r.alignment_issue === 'observation_missing')).toBe(true);
  });
});
