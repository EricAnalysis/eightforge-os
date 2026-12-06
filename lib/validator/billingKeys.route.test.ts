import { describe, expect, it } from 'vitest';

import {
  indexRateScheduleItemsByCanonicalKeys,
  matchRateScheduleItemForInvoiceLine,
  statedRouteKey,
} from '@/lib/validator/billingKeys';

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
