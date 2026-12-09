import { describe, expect, it } from 'vitest';
import { boundedProvisionRange, findBoundedProvision, isWageContext } from './contractProvisions';
import { isPlausiblePartyName } from '@/lib/invoices/invoiceFieldIdentity';

describe('bounded provisions', () => {
  it('starts at the sentence and stops at the next section heading', () => {
    const text = 'Section 7 Insurance. The Contractor shall maintain general liability insurance of $1,000,000 per occurrence and $2,000,000 aggregate. '
      + 'Section 8 Termination. Either party may terminate on 30 days notice.';
    const hit = findBoundedProvision(text, ['insurance requirements', 'liability insurance', 'insurance']);
    expect(hit).not.toBeNull();
    const excerpt = text.slice(hit!.start, hit!.end);
    expect(excerpt).toBe('The Contractor shall maintain general liability insurance of $1,000,000 per occurrence and $2,000,000 aggregate.');
  });

  it('caps a long provision at a sentence end, never mid-sentence', () => {
    const sentence = 'The Contractor shall indemnify the County for all claims arising from the work. ';
    const text = `Termination. ${sentence.repeat(40)}`;
    const range = boundedProvisionRange(text, text.indexOf('Termination'));
    expect(range).not.toBeNull();
    expect(text.slice(range![0], range![1]).endsWith('work.')).toBe(true);
    expect(range![1] - range![0]).toBeLessThanOrEqual(1500);
  });

  it('marks labor-wage figures as wage context, not prices (DN class)', () => {
    const text = 'Under Executive Order 14026 the minimum wage is $17.75 per hour; tipped employees $13.30 per hour.';
    const at = text.indexOf('$17.75');
    expect(isWageContext(text, at, at + 6)).toBe(true);
    const price = 'Item 3 Vegetative debris removal $14.45 per CY.';
    const p = price.indexOf('$14.45');
    expect(isWageContext(price, p, p + 6)).toBe(false);
  });

  it('keeps a price in the next sentence and an overtime price row as prices', () => {
    const next = 'Under Executive Order 14026 the minimum wage is $17.75 per hour. Bid item 1 Vegetative debris removal $14.45 per CY.';
    const p = next.indexOf('$14.45');
    expect(isWageContext(next, p, p + 6)).toBe(false);
    const w = next.indexOf('$17.75');
    expect(isWageContext(next, w, w + 6)).toBe(true);

    const overtime = 'Laborer, overtime $45.00 per hour\nLaborer, regular $30.00 per hour';
    const o = overtime.indexOf('$45.00');
    expect(isWageContext(overtime, o, o + 6)).toBe(false);
  });
});

describe('party name plausibility', () => {
  it.each([
    'CTC Disaster Response, Inc.',
    'Mississippi Transportation Commission',
    'PHILLIPS HEAVY, INC.',
    'State of Tennessee',
    'Acme Debris Removal, LLC',
  ])('accepts %s', (name) => {
    expect(isPlausiblePartyName(name)).toBe(true);
  });

  it.each([
    ['clause fragment', 'acting by and through its Department'],
    ['sentence fragment', 'to add lines that are needed'],
    ['capitalized clause', 'The Contractor shall provide'],
    ['place fragment', 'Through Neenah, Wisconsin'],
    ['route and quantity row', 'ROW to DMS 46,615.00 27.00 1,258,605.00'],
    ['street address', '1234 Main Street, Suite 5'],
    ['county option list', 'Houston County, Stewart County'],
  ])('rejects a %s', (_label, name) => {
    expect(isPlausiblePartyName(name)).toBe(false);
  });
});
