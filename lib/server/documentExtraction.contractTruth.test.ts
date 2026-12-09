import { describe, expect, it } from 'vitest';
import { extractContractFields } from './documentExtraction';

// Project truth review (2026-12-04) generalized defect classes, on synthetic
// text. No hosted document text and no project-specific rule.

describe('typed contract fields: source-backed project truth', () => {
  it('separates letting, execution, contract time and completion (MDOT class)', () => {
    const fields = extractContractFields([
      'PROPOSAL AND CONTRACT. Bids will be received until April 17, 2026.',
      'This contract was executed on May 5, 2026.',
      'Notice to Proceed issued May 5, 2026.',
      'All work shall be completed no later than August 5, 2026, subject to an approved extension under 108.06.',
    ].join('\n'));
    expect(fields.contract_date).toBe('May 5, 2026');
    expect(fields.effective_date).toBeNull();
    expect(fields.expiration_date).toBeNull();
    expect(fields.date_roles?.map((r) => [r.role, r.iso, r.qualifier])).toEqual([
      ['letting', '2026-04-17', null],
      ['executed', '2026-05-05', null],
      ['notice_to_proceed', '2026-05-05', null],
      ['scheduled_completion', '2026-08-05', 'subject_to_extension'],
    ]);
  });

  it('keeps labor wage minimums out of the rate table (DN class)', () => {
    const fields = extractContractFields([
      'Executive Order 14026: the minimum wage for workers is $17.75 per hour and $13.30 per hour for tipped employees.',
      'Bid item 1 Vegetative debris removal $14.45 per CY.',
    ].join('\n'));
    const amounts = (fields.rate_table ?? []).map((r) => r.rate_amount);
    expect(amounts).not.toContain(17.75);
    expect(amounts).not.toContain(13.3);
    // The price in the next sentence is still a contract price.
    expect(amounts).toContain(14.45);
  });

  it('never stores a sentence fragment as the vendor (TDOT class)', () => {
    const fields = extractContractFields([
      'Contractor may be asked to add lines that are needed for a declared event.',
      'This contract is entered into by and between the State of Tennessee and Phillips Heavy, Inc. (hereinafter "Contractor").',
    ].join('\n'));
    expect(fields.vendor_name).toBe('Phillips Heavy, Inc.');
  });

  it('leaves the vendor unknown when only fragments are present', () => {
    const fields = extractContractFields('The contractor shall add lines that are needed. Vendor: through Neenah, Wisconsin.');
    expect(fields.vendor_name ?? null).toBeNull();
  });

  it('records the effective date, term and renewal as written (TDOT #89633 class)', () => {
    const fields = extractContractFields([
      'Procured under T.C.A. 12-3-309.',
      'The effective date of this contract is February 9, 2026.',
      'The term of this contract shall be twelve (12) months from the effective date.',
      'The State may renew this contract for one additional term of twelve (12) months.',
    ].join(' '));
    expect(fields.effective_date).toBe('February 9, 2026');
    expect(fields.expiration_date).toBeNull();
    expect(fields.term_observations?.map((t) => t.kind)).toEqual(['duration', 'renewal']);
  });
});
