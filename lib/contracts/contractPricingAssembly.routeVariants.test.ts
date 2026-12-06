import { describe, expect, it } from 'vitest';

import { assembleContractPricingRowsWithCandidates } from '@/lib/contracts/contractPricingAssembly';
import type { ContractRateScheduleRow } from '@/lib/contracts/types';

// FRI independent acceptance (2026-12-06), V1-09: TDOT #89633 p. 46 states
// White Goods, HHW and Electronic Waste once per origin/destination at the same
// unit price. Those are distinct contractual variants; the guarded reader
// collapsed them. Rows the taxonomy cannot place (Sweeping, Tires) vanished.
const SCOPE = { documentId: 'tdot-89633', sourceVersionIdentity: null } as const;

function priced(
  index: number,
  description: string,
  unit: string,
  rate: number,
  route: string | null,
): ContractRateScheduleRow {
  return {
    row_id: `page_priced_schedule:p46:r${index}`,
    description, unit, unit_type: unit, rate, rate_amount: rate,
    origin_destination: route, page: 46,
    category: 'Specialty Removal', source_category: 'Specialty Removal',
    source_anchor_ids: [`pdf:layout-token:v1:anchor-${index}`],
    raw_text: [description, unit, route, `USD ${rate.toFixed(2)}`].filter(Boolean).join(' | '),
  } as ContractRateScheduleRow;
}

describe('page-priced route variants (V1-09)', () => {
  const rows = [
    priced(12, 'White Goods Hauling, evacuation of Freon/Refrigerants', 'Each', 1, 'ROW to DMS'),
    priced(13, 'White Goods Hauling, evacuation of Freon/Refrigerants', 'Each', 1, 'DMS to FDS'),
    priced(14, 'White Goods Hauling, evacuation of Freon/Refrigerants', 'Each', 1, 'ROW to FDS'),
    priced(17, 'Electronic Waste', 'Per Pound', 1, 'ROW to DMS'),
    priced(18, 'Electronic Waste', 'Per Pound', 1, 'DMS to FDS'),
  ];

  it('keeps one row per stated origin/destination', () => {
    const selected = assembleContractPricingRowsWithCandidates(rows, SCOPE).selectedRows;
    const ids = selected.map((row) => row.id);
    for (const row of rows) expect(ids).toContain(row.row_id);
    const whiteGoods = selected.filter((row) => /White Goods/.test(row.sourceDescription ?? ''));
    expect(new Set(whiteGoods.map((row) => row.route))).toEqual(new Set(['ROW to DMS', 'DMS to FDS', 'ROW to FDS']));
  });

  it('still merges true duplicates of the same variant', () => {
    const duplicate = priced(99, 'Electronic Waste', 'Per Pound', 1, 'ROW to DMS');
    const selected = assembleContractPricingRowsWithCandidates([...rows, duplicate], SCOPE).selectedRows;
    expect(selected.filter((row) => /Electronic Waste/.test(row.sourceDescription ?? '') && row.route === 'ROW to DMS'))
      .toHaveLength(1);
  });

  // A row the taxonomy cannot place leaves pricing and reaches the existing
  // category_review resolution case (lib/contracts/categoryReview.ts,
  // categoryReview.test.ts); route variants do not change that path.
  it('a route on one variant does not merge it into an unrouted row of the same text', () => {
    const unrouted = priced(40, 'Electronic Waste', 'Per Pound', 1, null);
    const selected = assembleContractPricingRowsWithCandidates([...rows, unrouted], SCOPE).selectedRows;
    expect(selected.filter((row) => /Electronic Waste/.test(row.sourceDescription ?? ''))).toHaveLength(3);
  });
});
