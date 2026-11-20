import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import {
  monetaryValue,
  readMonetaryExpressionAt,
  readMonetaryText,
  scanFirstMonetaryAmount,
} from './monetaryExpression';

const NTE = /not[-\s]+to[-\s]+exceed[^$]{0,40}\$\s*([\d,]+(?:\.\d{1,2})?)/i;
const NTE_BARE = /not[-\s]+to[-\s]+exceed[^0-9]{0,24}([\d,]+(?:\.\d{1,2})?)/i;

function read(text: string, options = { withholdQualified: true, withholdUnitRate: true }) {
  return scanFirstMonetaryAmount(text, [NTE], options);
}

describe('monetary expression reader (F-3) — positive controls', () => {
  it('"$1,500,000" is exact', () => {
    const r = read('shall not to exceed $1,500,000 for all work.');
    assert.equal(r?.status, 'exact');
    assert.equal(r?.value, 1500000);
    assert.equal(r?.expression, '$1,500,000');
  });

  it('"$1.5 million" is 1,500,000 with the full expression', () => {
    const r = read('The not-to-exceed amount is $1.5 million.');
    assert.equal(r?.status, 'scaled');
    assert.equal(r?.value, 1500000);
    assert.equal(r?.magnitude, 'million');
    assert.equal(r?.expression, '$1.5 million');
  });

  it('"$750 thousand" is 750,000', () => {
    assert.equal(monetaryValue(read('not to exceed $750 thousand')), 750000);
  });

  it('"$2.25M" is 2,250,000', () => {
    const r = read('not to exceed $2.25M in total');
    assert.equal(r?.value, 2250000);
    assert.equal(r?.expression, '$2.25M');
  });

  it('keeps decimal precision exactly (no floating-point drift)', () => {
    assert.equal(monetaryValue(read('not to exceed $1.1 million')), 1100000);
    assert.equal(monetaryValue(read('not to exceed $0.3 million')), 300000);
    const long = '$1.2345678 million';
    assert.equal(readMonetaryExpressionAt(long, 1, 10).value, 1234567.8);
    // Through a two-decimal extractor capture the same text is truncated, never 1.23 million.
    assert.equal(read(`not to exceed ${long}`)?.reason, 'truncated_number');
    assert.equal(monetaryValue(read('not to exceed $1,500,000.25')), 1500000.25);
  });

  it('accepts US$ and a following USD', () => {
    assert.equal(monetaryValue(read('not to exceed US$1,500,000')), 1500000);
    assert.equal(monetaryValue(read('not to exceed $1,500,000 USD')), 1500000);
  });

  it('preserves a change statement without withholding', () => {
    const r = read('the City will increase the not-to-exceed amount to $1.5 million in Section 3.1');
    assert.equal(r?.value, 1500000);
    assert.deepEqual(r?.qualifiers, ['change_statement']);
  });

  it('an "M/WBE" label after an amount is not a magnitude', () => {
    assert.equal(monetaryValue(read('not to exceed $1,500,000 M/WBE participation')), 1500000);
  });
});

describe('monetary expression reader (F-3) — negative controls', () => {
  it('"$1.5 million" never becomes 1.5', () => {
    assert.notEqual(monetaryValue(read('not to exceed $1.5 million')), 1.5);
  });

  it('withholds truncated numbers', () => {
    // The extractor regex captures at most two decimals: "1,500,000.12" of "...123".
    assert.equal(read('not to exceed $1,500,000.123')?.reason, 'truncated_number');
    assert.equal(read('not to exceed $1.505 million')?.reason, 'truncated_number');
  });

  it('withholds malformed digit grouping', () => {
    assert.equal(read('not to exceed $1,50 total')?.reason, 'malformed_grouping');
  });

  it('withholds unsupported or ambiguous magnitudes', () => {
    for (const text of ['not to exceed $1.5 mil', 'not to exceed $1.5MM', 'not to exceed $2.25m',
      'not to exceed $1.5 bn', 'not to exceed $750k', 'not to exceed $1.5 trillion']) {
      assert.equal(read(text)?.reason, 'unsupported_magnitude', text);
    }
  });

  it('withholds ambiguous currencies', () => {
    for (const text of ['not to exceed CA$1,500,000', 'not to exceed C$1.5 million',
      'not to exceed $1,500,000 CAD', 'not to exceed NZ$1,500,000']) {
      assert.equal(read(text)?.reason, 'ambiguous_currency', text);
    }
  });

  it('withholds proposed and estimated amounts', () => {
    assert.equal(read('the proposed not-to-exceed amount of $1.5 million')?.reason, 'qualified_amount');
    assert.equal(read('an estimated not to exceed $1,200,000')?.reason, 'qualified_amount');
    assert.equal(read('not to exceed approximately $1,200,000')?.reason, 'qualified_amount');
    // The qualifier is preserved even when the caller does not withhold it.
    const kept = scanFirstMonetaryAmount('the proposed not-to-exceed amount of $1.5 million', [NTE]);
    assert.deepEqual(kept?.qualifiers, ['proposed']);
    assert.equal(kept?.value, 1500000);
  });

  it('withholds per-unit rates as ceilings', () => {
    assert.equal(read('rates not to exceed $25.00 per hour')?.reason, 'unit_rate');
    assert.equal(read('not to exceed $4.50/ton')?.reason, 'unit_rate');
  });

  it('skips section numbers and durations that a bare-number pattern captures', () => {
    const bare = { withholdQualified: true, withholdUnitRate: true };
    assert.equal(scanFirstMonetaryAmount('the not-to-exceed amount in Section 3.1 to $1.5 million',
      [NTE_BARE], bare), null);
    assert.equal(scanFirstMonetaryAmount('a term not to exceed 90 calendar days', [NTE_BARE], bare), null);
    // The $-anchored pattern still reads the real amount in the same sentence.
    assert.equal(monetaryValue(scanFirstMonetaryAmount('the not-to-exceed amount in Section 3.1 to $1.5 million',
      [NTE_BARE, NTE], bare)), 1500000);
  });

  it('reads a typed field string as one complete expression', () => {
    assert.equal(monetaryValue(readMonetaryText('$1.5 million')), 1500000);
    assert.equal(monetaryValue(readMonetaryText('1,500,000')), 1500000);
    assert.equal(monetaryValue(readMonetaryText('$1.5 mil')), null);
    assert.equal(monetaryValue(readMonetaryText('1,500,000 per year')), null);
  });

  it('is deterministic on offsets', () => {
    const text = 'xx not to exceed $1.5 million.';
    const start = text.indexOf('1.5');
    const r = readMonetaryExpressionAt(text, start, start + 3);
    assert.equal(text.slice(r.start, r.end), '$1.5 million');
  });
});
