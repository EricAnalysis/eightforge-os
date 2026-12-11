import { describe, expect, it } from 'vitest';

import { buildContractRateScheduleRows } from '@/lib/contracts/contractRateScheduleRows';
import { readAuthoredAmount } from '@/lib/contracts/rateAuthority';
import { containsWholeValue } from '@/lib/extraction/evidenceValueMatch';

const build = (text: string, page = 2) => buildContractRateScheduleRows({
  rateTable: null,
  rateSchedulePages: [page],
  sourceEntries: [{ id: 'pdf:text:p2:b1', page, text }],
});

describe('unproven producers never publish a rate', () => {
  it('keeps a text-derived amount only as a review candidate', () => {
    const [row] = build('Sidewalk removal and replacement $3.00 per ton');
    expect(row?.rate).toBeNull();
    expect(row?.rate_authority).toMatchObject({
      status: 'review_required', basis: 'column_roles_unverified', candidate_rate: 3,
    });
  });

  it('offers nothing from a wage bulletin page', () => {
    expect(build('City Living Wage Ordinance bulletin\nLaborer $16.20 per hour')).toEqual([]);
  });

  it('offers nothing from a liquidated damages clause', () => {
    expect(build('Liquidated damages of $1,000.00 per load')).toEqual([]);
  });

  it('gives a typed entry no borrowed anchor', () => {
    const [row] = buildContractRateScheduleRows({
      rateTable: [{ unit: 'per ton', rate_amount: 12.5, rate_raw: 'not in any source' }],
      rateSchedulePages: [2],
      sourceEntries: [{ id: 'pdf:text:p2:b1', page: 2, text: 'Unrelated passage' }],
    });
    expect(row?.rate).toBeNull();
    expect(row?.source_anchor_ids).toEqual([]);
  });
});

describe('authored amounts with a unit suffix', () => {
  it('reads the amount and still rejects damaged or doubled amounts', () => {
    expect(readAuthoredAmount('$165/Hr')).toBe(165);
    expect(readAuthoredAmount('$148.50/ Hr')).toBe(148.5);
    expect(readAuthoredAmount('$95,00/Hr')).toBeNull();
    expect(readAuthoredAmount('$12 / $15')).toBeNull();
    expect(readAuthoredAmount('$12/pallet')).toBeNull();
  });
});

describe('evidence value matching', () => {
  it('requires the value to stand as its own token', () => {
    expect(containsWholeValue('Effective 2025-01-01', '25')).toBe(false);
    expect(containsWholeValue('Total $250.00', '25')).toBe(false);
    expect(containsWholeValue('Item 1250', '25')).toBe(false);
    expect(containsWholeValue('Quantity 25,000', '25')).toBe(false);
    expect(containsWholeValue('Rate $25.00 each', '25')).toBe(true);
    expect(containsWholeValue('within 25 days.', '25')).toBe(true);
    expect(containsWholeValue('August 28th, 2025', 'August 28')).toBe(true);
  });
});
