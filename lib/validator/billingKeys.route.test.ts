import { describe, expect, it } from 'vitest';

import {
  indexRateScheduleItemsByCanonicalKeys,
  matchRateScheduleItemForInvoiceLine,
  normalizeUnitEquivalenceClass,
  statedRouteKey,
} from '@/lib/validator/billingKeys';
import { buildInvoiceLineToRateMap } from '@/lib/validator/projectValidator';
import { readPricingSizeRanges } from '@/lib/contracts/pricingDimensions';

// FRI independent acceptance (2026-12-06), V1-09/V1-10: Codex relational controls.
const exact = { rate_code: 'D01', unit_type: 'CY', description: 'Loading and Hauling Vegetative Debris', material_type: null };
const a = { ...exact, record_id: 'a', rate_amount: 27, route: 'ROW to DMS' };
const b = { ...exact, record_id: 'b', rate_amount: 29, route: 'DMS to FDS' };
const match = (items: Array<typeof a>, line: Record<string, unknown>) => {
  const result = matchRateScheduleItemForInvoiceLine(
    { rate_code: 'D01', description: exact.description, unit_type: 'CY', ...line } as never,
    indexRateScheduleItemsByCanonicalKeys(items),
  );
  return { id: result.match?.record_id ?? null, price: result.match?.rate_amount ?? null, ambiguous: result.ambiguous };
};

describe('rate matcher route discrimination', () => {
  it('normalizes stated routes strictly', () => {
    expect(statedRouteKey('ROW to DMS')).toBe('row>dms');
    expect(statedRouteKey('Right-of-Way to TDSR')).toBe('row>dms');
    expect(statedRouteKey('DMS to Final Disposal Site')).toBe('dms>fds');
    expect(statedRouteKey('Vegetative debris')).toBeNull();
  });

  it('one applicable row does not let the billed rate pick its own price', () => {
    expect(match([a], { route: 'ROW to DMS', unit_price: 80 })).toEqual({ id: 'a', price: 27, ambiguous: false });
  });

  it('unseparated two prices remain ambiguous even when billed equals one', () => {
    expect(match([a, b], { route: null, unit_price: 29 })).toEqual({ id: null, price: null, ambiguous: true });
  });

  it('an explicit route discriminates differently priced variants', () => {
    expect(match([a, b], { route: 'ROW to DMS', unit_price: 29 })).toEqual({ id: 'a', price: 27, ambiguous: false });
  });

  it('an exact code cannot authorize a contradicted route', () => {
    expect(match([a], { route: 'ROW to FDS', unit_price: 29 })).toEqual({ id: null, price: null, ambiguous: false });
  });

  it('a route stated only in the line description discriminates too', () => {
    expect(match([a, b], { description: `${exact.description} DMS to FDS` })).toMatchObject({ id: 'b', price: 29 });
  });
});

describe('rate matcher dimensions beyond the code', () => {
  it('the operational fallback never prices a line with a row stating a different route', () => {
    const noCode = { ...a, rate_code: null, description: 'Vegetative debris hauling' };
    const result = matchRateScheduleItemForInvoiceLine(
      { rate_code: null, description: 'Vegetative debris hauling', unit_type: 'CY', route: 'DMS to FDS', unit_price: 27 } as never,
      indexRateScheduleItemsByCanonicalKeys([{ ...noCode, description: 'Hauling of vegetative debris material' }]),
    );
    expect(result.match).toBeNull();
  });

  it('holds an unreadable stated unit instead of treating it as missing', () => {
    const unreadable = `per ${' '.repeat(140)}TON`;
    expect(match([a], { route: 'ROW to DMS', unit_type: unreadable }).id).toBeNull();
    expect(match([{ ...a, unit_type: unreadable }], { route: 'ROW to DMS', unit_type: 'CY' }).id).toBeNull();
  });

  it('the stated unit separates rows of one code and rejects incompatible rows', () => {
    const perTon = { ...a, record_id: 'ton', unit_type: 'TON', rate_amount: 40 };
    expect(match([a, perTon], { route: 'ROW to DMS', unit_type: 'TON', unit_price: 27 }))
      .toEqual({ id: 'ton', price: 40, ambiguous: false });
    // A unit spelling no row shares leaves the exact code governing.
    expect(match([a], { route: 'ROW to DMS', unit_type: 'Tons', unit_price: 27 })).toMatchObject({ id: null });
  });

  it('accepts per-prefixed units against canonical contract units without merging unknown units', () => {
    expect(normalizeUnitEquivalenceClass('per cubic yard')).toBe('cy');
    expect(normalizeUnitEquivalenceClass('Per CY')).toBe('cy');
    expect(normalizeUnitEquivalenceClass('/CY')).toBe('cy');
    expect(normalizeUnitEquivalenceClass('per ton')).toBe('ton');
    expect(normalizeUnitEquivalenceClass('per hour')).toBe('hour');
    expect(normalizeUnitEquivalenceClass('per each')).toBe('ea');
    expect(normalizeUnitEquivalenceClass('percent')).toBe('percent');
    expect(normalizeUnitEquivalenceClass('per')).toBe('per');
    expect(normalizeUnitEquivalenceClass('per   !!!')).toBe('per');
    expect(normalizeUnitEquivalenceClass('x'.repeat(200))).toBeNull();
    expect(match([a], { route: 'ROW to DMS', unit_type: 'per cubic yard', unit_price: 27 }))
      .toEqual({ id: 'a', price: 27, ambiguous: false });
  });

  it('matches greater-than diameter thresholds against larger work and rejects boundary-excluded sizes', () => {
    const hangingLimbs = {
      ...a,
      record_id: 'limbs-gt-2',
      rate_code: 'HL1',
      unit_type: 'Tree',
      description: 'Hazardous Hanging Limbs >2"',
      rate_amount: 85,
      route: null,
      size_ranges: readPricingSizeRanges('>2"'),
    };
    const index = indexRateScheduleItemsByCanonicalKeys([hangingLimbs]);
    expect(matchRateScheduleItemForInvoiceLine({
      rate_code: 'HL1',
      description: 'Hazardous Hanging Limbs 4"',
      unit_type: 'per tree',
      unit_price: 85,
    } as never, index).match?.record_id).toBe('limbs-gt-2');
    expect(matchRateScheduleItemForInvoiceLine({
      rate_code: 'HL1',
      description: 'Hazardous Hanging Limbs 2"',
      unit_type: 'per tree',
      unit_price: 85,
    } as never, index).match).toBeNull();
  });
});

describe('rate matcher distance bands (FRI V1-09)', () => {
  const near = { ...a, record_id: 'near', distance_band: '0 to 15 Miles', rate_amount: 7.5 };
  const far = { ...a, record_id: 'far', distance_band: '16 to 30 Miles', rate_amount: 9.25 };

  it('a stated distance selects the band that contains it', () => {
    expect(match([near, far], { route: 'ROW to DMS', description: `${exact.description} 16-30 miles`, unit_price: 7.5 }))
      .toEqual({ id: 'far', price: 9.25, ambiguous: false });
    expect(match([near, far], { route: 'ROW to DMS', description: `${exact.description} 12 miles`, unit_price: 9.25 }))
      .toEqual({ id: 'near', price: 7.5, ambiguous: false });
  });

  it('no stated distance leaves differently priced bands ambiguous', () => {
    expect(match([near, far], { route: 'ROW to DMS', unit_price: 9.25 })).toEqual({ id: null, price: null, ambiguous: true });
  });

  it('a distance outside every band selects nothing', () => {
    expect(match([near, far], { route: 'ROW to DMS', description: `${exact.description} 31-60 miles`, unit_price: 9.25 }))
      .toEqual({ id: null, price: null, ambiguous: false });
  });

  it('a stated decimal distance selects the containing band instead of truncating at the decimal point', () => {
    expect(match([near, far], { route: 'ROW to DMS', description: `${exact.description} 20.5 miles`, unit_price: 7.5 }))
      .toEqual({ id: 'far', price: 9.25, ambiguous: false });
  });

  it('a tree size is never read as miles against an unbanded row', () => {
    expect(match([a], { route: 'ROW to DMS', description: `${exact.description} 25+`, unit_price: 27 })).toMatchObject({ id: 'a' });
  });

  it('a manual rate link to a withheld row stays unpriced instead of falling through to automated matching', () => {
    const pricedItem = { source_document_id: 'contract-1', ...a, raw_value: null };
    const withheldManual = { ...pricedItem, record_id: 'withheld-row', rate_amount: null };
    const map = buildInvoiceLineToRateMap(
      [{ id: 'line-1', rate_code: 'D01', description: exact.description, route: 'ROW to DMS', unit_type: 'CY', unit_price: 27 }],
      [pricedItem],
      new Map([['line-1', withheldManual]]),
    );
    expect(map.get('line-1')).toBeNull();
  });
});
