/**
 * V1 final closure, Codex final re-audit M-02 (TS side of
 * 20261117290000_v1_semantic_final_closure). The ceiling reader takes the
 * complete token or nothing: a digit continuing the token after a space, a
 * sign separated from the marker or trailing the amount, and an ISO 4217 code
 * on either side withhold. The database replay
 * (scripts/sql/verify-gate3-semantic-final.sql) remains the authority; these
 * vectors pin the producer so it does not propose what the database refuses.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import { readMonetaryExpressionAt } from '@/lib/extraction/money/monetaryExpression';

const strict = { strictCeiling: true, withholdQualified: true, withholdUnitRate: true };
const TC = 'Total compensation under this Agreement shall not exceed';

function read(text: string, options: Record<string, unknown> = strict) {
  const m = /\$\s*(\d[\d,]*(?:\.\d{1,2})?)/.exec(text);
  assert.ok(m, `fixture has an amount: ${text}`);
  const start = m.index + m[0].length - m[1]!.length;
  return readMonetaryExpressionAt(text, start, start + m[1]!.length, options);
}

describe('final closure M-02: the complete token, or nothing', () => {
  for (const [label, text] of [
    ['four-position group after a space', `${TC} $50 0000.`],
    ['cents-like group after a space', `${TC} $500,000 00.`],
    ['sign separated from the marker', `${TC} − $500,000.`],
    ['hyphen separated from the marker', `${TC} - $500,000.`],
    ['sign trailing the amount', `${TC} $500,000− per the schedule.`],
    ['ISO code after the amount', `${TC} $500,000 AED.`],
    ['ISO code in parentheses after', `${TC} $500,000 (BHD).`],
    ['ISO code before the marker', `${TC} NGN $500,000.`],
  ] as const) {
    it(`${label} withholds`, () => assert.equal(read(text).status, 'withheld'));
  }

  for (const [label, text] of [
    ['a plain ceiling', `${TC} $500,000.`],
    ['an all-caps word after the amount (ALL is not read as a code)', `${TC} $500,000 FOR ALL WORK.`],
    ['an all-caps clause after the amount', `${TC} $500,000 INCLUDING ALL EXPENSES.`],
    ['a decimal amount followed by a number in the next clause', `${TC} $500,000.00 2 payments.`],
  ] as const) {
    it(`${label} still reads`, () => assert.equal(read(text).status, 'exact'));
  }

  it('a dash leading into a second amount stays a range, not a sign', () => {
    assert.equal(read(`${TC} $10,000-$20,000.`).reason, 'amount_range');
  });

  it.each([' ± $8,000', ' +/- $8,000', ' plus or minus $8,000'])(
    'withholds the tolerance %s rather than using the nominal amount',
    (tolerance) => {
      assert.equal(read(`${TC} $410,000${tolerance}.`).reason, 'qualified_amount');
    },
  );

  it('the spaced-token rules apply to ceilings only', () => {
    assert.notEqual(read('Rate $50 0000 units', {}).reason, 'malformed_grouping');
  });
});
