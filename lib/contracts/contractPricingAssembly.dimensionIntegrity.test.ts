import { describe, expect, it } from 'vitest';

import { assembleContractPricingRowsWithCandidates } from '@/lib/contracts/contractPricingAssembly';
import { buildContractRateScheduleRows } from '@/lib/contracts/contractRateScheduleRows';
import type { ContractRateScheduleRow } from '@/lib/contracts/types';
import {
  indexRateScheduleItemsByCanonicalKeys,
  matchRateScheduleItemForInvoiceLine,
  readInvoiceLineMatchDimensions,
} from '@/lib/validator/billingKeys';
import { buildRateScheduleItemsWithHumanReview } from '@/lib/validator/projectValidator';

// Pinned synthetic equivalent of the TDOT Appendix B debris pricing schedule
// (FRI V1-09): one service priced per origin/destination and per haul-distance
// band, and tree work priced per diameter band. Every variant is a distinct
// contractual row even where the rate, unit or description repeats.
const SCOPE = { documentId: 'tdot-appendix-b', sourceVersionIdentity: null } as const;

function stitched(index: number, params: {
  description: string;
  unit: string;
  rate: number;
  route?: string | null;
  distance?: string | null;
  category?: string;
}): ContractRateScheduleRow {
  const { description, unit, rate, route = null, distance = null, category = 'Vegetative Collect, Remove & Haul' } = params;
  return {
    row_id: `tdot_appendix_b_stitched:p12:r${index}`,
    source_kind: 'tdot_appendix_b_stitched_table',
    description, unit, unit_type: unit, rate, rate_amount: rate,
    origin_destination: route, page: 12,
    category, source_category: category,
    source_anchor_ids: [`pdf:layout-token:v1:appendix-b-${index}`],
    raw_text: [description, route, distance, unit, `$${rate.toFixed(2)}`].filter(Boolean).join(' | '),
  } as ContractRateScheduleRow;
}

const selected = (rows: ContractRateScheduleRow[]) =>
  assembleContractPricingRowsWithCandidates(rows, SCOPE).selectedRows;

describe('TDOT Appendix B route and distance variants survive assembly', () => {
  const haul = 'Vegetative Debris Removal, Loading and Hauling';
  const rows = [
    stitched(1, { description: haul, unit: 'Cubic Yard', rate: 7.5, route: 'ROW to DMS', distance: '0-15 Miles' }),
    stitched(2, { description: haul, unit: 'Cubic Yard', rate: 7.5, route: 'ROW to DMS', distance: '16-30 Miles' }),
    stitched(3, { description: haul, unit: 'Cubic Yard', rate: 7.5, route: 'DMS to FDS', distance: '0-15 Miles' }),
    stitched(4, { description: haul, unit: 'Cubic Yard', rate: 9.25, route: 'DMS to FDS', distance: '16-30 Miles' }),
  ];

  it('keeps one contractual row per route and distance band, even at an equal rate', () => {
    const out = selected(rows);
    expect(out).toHaveLength(4);
    expect(new Set(out.map((row) => `${row.route}|${row.distanceBand}`)).size).toBe(4);
    expect(new Set(out.map((row) => row.route))).toEqual(new Set(['ROW to DMS', 'DMS to FDS']));
  });

  it('a unit variant of the same route and band is its own row', () => {
    const perTon = stitched(5, { description: haul, unit: 'Ton', rate: 7.5, route: 'ROW to DMS', distance: '0-15 Miles' });
    const out = selected([...rows, perTon]);
    expect(out).toHaveLength(5);
    expect(new Set(out.map((row) => row.unit?.toLowerCase()))).toEqual(new Set(['cubic yard', 'ton']));
  });

  // The stitched appendix reader is row-grain: each physical source row stays
  // visible (true duplicates of page-priced rows merge; see routeVariants test).
  // A repeated physical row keeps the same dimensions, so it never adds a
  // differently priced candidate.
  it('keeps a repeated physical row visible with identical dimensions', () => {
    const duplicate = { ...rows[0]!, row_id: 'tdot_appendix_b_stitched:p12:r99' };
    const out = selected([...rows, duplicate]);
    const nearRowToDms = out.filter((row) => row.route === 'ROW to DMS' && row.distanceBand === out[0]!.distanceBand);
    expect(nearRowToDms.map((row) => row.id)).toEqual(['tdot_appendix_b_stitched:p12:r1', 'tdot_appendix_b_stitched:p12:r99']);
    expect(new Set(nearRowToDms.map((row) => row.rate))).toEqual(new Set([7.5]));
  });
});

describe('diameter-band variants survive assembly (6529bc5)', () => {
  const tree = (index: number, band: string) => ({
    row_id: `page_priced_schedule:p14:r${index}`,
    description: 'Hazardous Tree Removal', unit: 'Each', unit_type: 'Each', rate: 95, rate_amount: 95,
    page: 14, category: 'Tree Operations', source_category: 'Tree Operations',
    source_anchor_ids: [`pdf:layout-token:v1:tree-${index}`],
    raw_text: `Hazardous Tree Removal ${band} | Each | $95.00`,
  }) as ContractRateScheduleRow;

  it('keeps rows priced for different diameter bands apart', () => {
    const out = selected([tree(1, '6" - 12"'), tree(2, '13" - 24"'), tree(3, '25" and greater')]);
    expect(out).toHaveLength(3);
  });

  it('preserves an explicit size cell through long raw context and holds unreadable source dimensions', () => {
    const rawText = 'Long source note '.repeat(500);
    const sized = { ...tree(1, '6" - 12"'), size_band: '6" - 12"', raw_text: rawText };
    const unreadable = { ...tree(2, '13" - 24"'), raw_text: rawText + '13" - 24"' };
    const rows = selected([sized, unreadable]);
    expect(rows.find((row) => row.id === sized.row_id)?.rate).toBe(95);
    expect(rows.find((row) => row.id === unreadable.row_id)).toMatchObject({
      rate: null, rateAuthority: { status: 'review_required', basis: 'dimensions_unverified' },
    });
    const items = buildRateScheduleItemsWithHumanReview({
      factsByDocumentId: new Map(), rateDocumentIds: [SCOPE.documentId],
      contractValidationContext: null, assembledContractPricingRows: rows,
    }).items;
    expect(matchRateScheduleItemForInvoiceLine({
      rate_code: null, description: 'Hazardous Tree Removal', unit_type: 'EA', size_band: '18 inches',
    }, indexRateScheduleItemsByCanonicalKeys(items)).match).toBeNull();
  });

  it('selects the stated size through assembly and withholds differently priced sizes without a size', () => {
    const larger = { ...tree(2, '13" - 24"'), rate: 175, rate_amount: 175 };
    const items = buildRateScheduleItemsWithHumanReview({
      factsByDocumentId: new Map(),
      rateDocumentIds: [SCOPE.documentId],
      contractValidationContext: null,
      assembledContractPricingRows: selected([tree(1, '6" - 12"'), larger]),
    }).items;
    const index = indexRateScheduleItemsByCanonicalKeys(items);
    const line = { rate_code: null, description: 'Hazardous Tree Removal', unit_type: 'EA', unit_price: 95 };
    expect(matchRateScheduleItemForInvoiceLine(line, index)).toMatchObject({ match: null, ambiguous: true });
    expect(matchRateScheduleItemForInvoiceLine({ ...line, size_band: '18 inches' }, index).match?.rate_amount).toBe(175);
    expect(matchRateScheduleItemForInvoiceLine({ ...line, unit_type: 'TON' }, index).match).toBeNull();
  });
});

describe('incidental contractual amounts never become governing service rates', () => {
  const build = (text: string) => buildContractRateScheduleRows({
    rateTable: null,
    rateSchedulePages: [3],
    sourceEntries: [{ id: 'pdf:text:p3:b1', page: 3, text }],
  });

  it.each([
    ['bidder qualification', 'The Bidder shall have completed at least three projects of $500,000.00 or more per project.'],
    ['bid security', 'Bid bond in the amount of $25,000.00 per bid submitted.'],
    ['insurance minimum', 'Contractor shall carry general liability insurance of $1,000,000.00 per occurrence.'],
    ['table header with a sample amount', 'Item | Description | Unit | Unit Price ($0.00) | Extended Price'],
  ])('%s: any amount read is a withheld review candidate, never a rate', (_label, text) => {
    for (const row of build(text)) {
      expect(row.rate).toBeNull();
      expect(row.rate_amount).toBeNull();
      expect(row.rate_authority?.status).toBe('review_required');
    }
  });

  it('withheld candidates keep their raw text and amount for the operator', () => {
    const [row] = build('Sidewalk removal and replacement $3.00 per ton');
    expect(row?.rate).toBeNull();
    expect(row?.rate_raw).toContain('$3.00');
    expect(row?.rate_authority).toMatchObject({ status: 'review_required', candidate_rate: 3 });
  });
});

describe('assembled route and distance reach the Validator matcher', () => {
  const haul = 'Vegetative Debris Removal, Loading and Hauling';
  const assembled = selected([
    stitched(1, { description: haul, unit: 'Cubic Yard', rate: 7.5, route: 'ROW to DMS', distance: '0-15 Miles' }),
    stitched(2, { description: haul, unit: 'Cubic Yard', rate: 8.75, route: 'ROW to DMS', distance: '16-30 Miles' }),
    stitched(3, { description: haul, unit: 'Cubic Yard', rate: 9.25, route: 'DMS to FDS', distance: '16-30 Miles' }),
  ]);
  const items = buildRateScheduleItemsWithHumanReview({
    factsByDocumentId: new Map(),
    rateDocumentIds: [SCOPE.documentId],
    contractValidationContext: null,
    assembledContractPricingRows: assembled,
  }).items;
  const index = indexRateScheduleItemsByCanonicalKeys(items);
  const priceFor = (row: Record<string, unknown>) => matchRateScheduleItemForInvoiceLine({
    rate_code: null,
    description: String(row.description),
    ...readInvoiceLineMatchDimensions(row),
    unit_price: Number(row.unit_price),
  }, index);

  it('the projection carries each row’s route and distance band', () => {
    expect(items.map((item) => [item.route, item.distance_band])).toEqual(
      assembled.map((row) => [row.route, row.distanceBand]),
    );
    expect(items.every((item) => item.route && item.distance_band)).toBe(true);
  });

  it('an invoice line stating route and distance prices against its own row, not the billed rate', () => {
    const result = priceFor({ description: `${haul} 16-30 Miles`, route: 'ROW to DMS', unit: 'Cubic Yard', unit_price: 7.5 });
    expect(result.match?.rate_amount).toBe(8.75);
  });

  it('a line with no route or distance is not given an arbitrary row', () => {
    const result = priceFor({ description: haul, unit: 'Cubic Yard', unit_price: 9.25 });
    expect(result.match).toBeNull();
    expect(result.ambiguous).toBe(true);
  });
});
