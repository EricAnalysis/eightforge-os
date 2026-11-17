import { describe, expect, it } from 'vitest';
import type { ContractRateScheduleRow } from '@/lib/contracts/types';
import { buildContractRateRowCandidates } from './contractRateRowPublication';

const DOC = 'doc-1';
const ART = 'art-1';

function ref(id: string, text: string) {
  return { observation_id: id, text, x_min: 0, x_max: 1, y_min: 0, y_max: 1, source: 'pdfjs' };
}

function payload(record: Record<string, unknown> | null) {
  return { extraction: {
    ...(record ? { diagnostics: { contract_pricing_scope_v1: record } } : {}),
    content_layers_v1: { pdf: {
      layout_observations_v1: { source_document_id: DOC, source_artifact_id: ART, observations: [] },
      priced_schedule_reconstruction_v1: { parser_version: 'priced_schedule_reconstruction_v6', pages: [
        { physical_page_number: 3, semantic_status: 'resolved', columns: [], rows: [
          { row_index: 0, raw_text: 'Vegetative debris $12.50', cells: [
            { role: 'description', raw_text: 'Vegetative debris', source_refs: [ref('o1', 'Vegetative'), ref('o2', 'debris')], x_min: 0, x_max: 1, y_min: 0, y_max: 1 },
            { role: 'rate', raw_text: '$12.50', source_refs: [ref('o4', '$12.50')], x_min: 0, x_max: 1, y_min: 0, y_max: 1 },
          ] },
          { row_index: 1, raw_text: 'Stumps $40.00', cells: [
            { role: 'description', raw_text: 'Stumps', source_refs: [ref('o6', 'Stumps')], x_min: 0, x_max: 1, y_min: 0, y_max: 1 },
            { role: 'rate', raw_text: '$40.00', source_refs: [ref('o7', '$40.00')], x_min: 0, x_max: 1, y_min: 0, y_max: 1 },
          ] },
        ] },
      ] },
    } },
  } } as Record<string, unknown>;
}

const priced = {
  row_id: 'page_priced_schedule:p3:r0', source_kind: 'page_priced_schedule', page: 3,
  description: 'Vegetative debris', unit: null, rate: 12.5, category: null, source_anchor_ids: ['o1'],
  rate_raw: '$12.50', material_type: null, unit_type: null, rate_amount: 12.5,
  rate_authority: { status: 'read', basis: 'native_text' },
  pricing_cell_evidence: [
    { source_cell_role: 'description', source_observation_ids: ['o1', 'o2'], authored_raw_text: 'Vegetative debris' },
    { source_cell_role: 'rate', source_observation_ids: ['o4'], authored_raw_text: '$12.50' },
  ],
} as unknown as ContractRateScheduleRow;
const ocrStructural = {
  row_id: 'structural_table:pdf:table:p2:t3:r1', source_kind: 'structural_table', page: 2,
  description: 'Loading and Hauling Vegetative Debris', unit: 'Cubic Yard (CY)', rate: null, category: null,
  source_anchor_ids: ['pdf:table:p2:t3:r1'], rate_raw: '$27.00', material_type: null, unit_type: null, rate_amount: null,
  rate_authority: { status: 'review_required', basis: 'scanned_source', candidate_rate: 27, candidate_rate_raw: '$27.00' },
} as unknown as ContractRateScheduleRow;

function record(rows: ContractRateScheduleRow[], family: string, pricedPages: number[]) {
  return { version: 2, source_family: family, priced_pages: pricedPages,
    rows: rows.map((row) => ({ row_id: row.row_id, source_kind: row.source_kind })) };
}

describe('contract rate-row candidates from the bound pricing scope record', () => {
  it('covers every required priced row in scope and keeps declined ones with a reason', () => {
    const candidates = buildContractRateRowCandidates({
      payload: payload(record([priced], 'page_priced_schedule', [3])), consumerRows: [priced],
    });
    expect(candidates.map((c) => [c.source_path.slice(5).join('/'), c.fact.status])).toEqual([
      ['0/rows/0', 'priced'], ['0/rows/1', 'not_priced'],
    ]);
    expect(candidates[0].fact).toMatchObject({ rate: 12.5, rate_text: '$12.50', rate_observation_ids: ['o4'], rate_status: 'read' });
    // Not established by the observation proof: diagnostic only, never top-level.
    expect(candidates[0].fact).not.toHaveProperty('canonical_category');
    expect(candidates[0].fact).toHaveProperty('diagnostic');
    expect(candidates[1].fact.withholding_reason).toBe('rate_row_not_priced_by_extractor');
  });

  it('keeps a scanned structural row visible with its candidate rate, never as a rate', () => {
    const candidates = buildContractRateRowCandidates({
      payload: payload(record([ocrStructural], 'structural_table', [])), consumerRows: [ocrStructural],
    });
    expect(candidates).toEqual([{
      source_path: ['extraction', 'diagnostics', 'contract_pricing_scope_v1', 'rows', '0'],
      fact: expect.objectContaining({ status: 'unbound', source_kind: 'structural_table', rate: null,
        rate_status: 'review_required', candidate_rate: 27, description: 'Loading and Hauling Vegetative Debris' }),
    }]);
  });

  it('binds a native structural row to its published table row; other money rows are placeholders', () => {
    const tableRow = (id: string, texts: string[], ids: string[][]) => ({ id, page_number: 2,
      cells: texts.map((text, i) => ({ column_index: i, text, source_observation_ids: ids[i] })) });
    const withTables = (rec: Record<string, unknown>) => {
      const p = payload(rec) as { extraction: { content_layers_v1: { pdf: Record<string, unknown> } } };
      p.extraction.content_layers_v1.pdf.tables = { tables: [{ id: 'pdf:table:p2:t1', page_number: 2,
        headers: ['Description', 'Unit', 'Destination', 'Rate'], rows: [
          tableRow('pdf:table:p2:t1:r1', ['Hauling', 'CY', 'N/A', '$12.50'], [['a'], ['b'], ['c'], ['d']]),
          tableRow('pdf:table:p2:t1:r2', ['Hangers $90.00'], [['e']])] }] };
      return p as unknown as Record<string, unknown>;
    };
    const native = { row_id: 'structural_table:pdf:table:p2:t1:r1', source_kind: 'structural_table', page: 2,
      description: 'Hauling', unit: 'CY', origin_destination: 'N/A', rate: 12.5, category: null,
      source_anchor_ids: [], rate_raw: '$12.50', rate_authority: { status: 'read', basis: 'native_text' },
      table_cell_evidence: { table_id: 'pdf:table:p2:t1', table_row_id: 'pdf:table:p2:t1:r1',
        description_rule: 'structural_table.semantic_roles@2/clean_text@1', unit_basis: 'unit_column',
        cells: ([['description', 0, 'Hauling', 'a'], ['rate', 3, '$12.50', 'd'], ['unit', 1, 'CY', 'b'],
          ['origin_destination', 2, 'N/A', 'c']] as const).map(([role, column_index, text, id]) => ({ role, column_index,
          authored_raw_text: text, source_observation_ids: [id] })) },
    } as unknown as ContractRateScheduleRow;
    const candidates = buildContractRateRowCandidates({
      payload: withTables(record([native], 'structural_table', [])), consumerRows: [native] });
    expect(candidates.map((c) => [c.source_path.slice(3).join('/'), c.fact.status])).toEqual([
      ['tables/tables/0/rows/0', 'table_priced'], ['tables/tables/0/rows/1', 'not_priced']]);
    expect(candidates[0].fact).toMatchObject({ description_basis: 'derived', rate: 12.5, rate_text: '$12.50',
      description_rule: 'structural_table.semantic_roles@2/clean_text@1', unit_basis: 'unit_column',
      cells: [expect.objectContaining({ role: 'description' }), expect.objectContaining({ role: 'rate', observation_ids: ['d'] }),
        expect.objectContaining({ role: 'unit', observation_ids: ['b'] }), expect.objectContaining({ role: 'origin_destination' })] });

    // The retired positional rule never binds: it stays an unbound row.
    const positional = { ...native, table_cell_evidence: { ...native.table_cell_evidence!,
      description_rule: 'structural_table.description@1/clean_text@1/column_roles@1', unit_basis: undefined } } as unknown as ContractRateScheduleRow;
    expect(buildContractRateRowCandidates({ payload: withTables(record([positional], 'structural_table', [])),
      consumerRows: [positional] }).map((c) => c.fact.status)).toEqual(['unbound']);

    // A scanned row stays on the review path, candidate rate visible.
    const scanned = { ...native, rate: null, rate_authority: { status: 'review_required', basis: 'scanned_source', candidate_rate: 12.5 } } as unknown as ContractRateScheduleRow;
    const review = buildContractRateRowCandidates({ payload: withTables(record([scanned], 'structural_table', [])), consumerRows: [scanned] });
    expect(review.map((c) => [c.fact.status, c.fact.candidate_rate])).toEqual([['unbound', 12.5]]);
  });

  it('refuses consumer rows that differ from the bound record, or no record', () => {
    expect(() => buildContractRateRowCandidates({ payload: payload(record([priced], 'page_priced_schedule', [3])),
      consumerRows: [ocrStructural] })).toThrow('differ from the bound pricing scope record');
    expect(() => buildContractRateRowCandidates({ payload: payload(null), consumerRows: [] })).toThrow('No bound contract pricing scope record');
  });
});
