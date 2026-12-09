import { describe, expect, it } from 'vitest';
import {
  findContractDateRoles,
  findContractTermObservations,
  resolveContractDateFields,
  writtenDateToIso,
} from './contractDateRoles';

// Synthetic sentences modeled on the project truth review findings
// (2026-12-04). No hosted document text; each case names the defect class.

describe('contract date roles', () => {
  it('keeps letting, award, execution, notice to proceed and contract time apart (MDOT class)', () => {
    const text = 'Bids will be received until April 17, 2026. Date of award: April 28, 2026. '
      + 'This contract was executed on May 5, 2026. Notice to Proceed issued May 5, 2026. '
      + 'Contract time shall begin May 5, 2026. All work shall be completed no later than August 5, 2026, subject to an approved extension under 108.06.';
    const roles = findContractDateRoles(text).map((h) => [h.role, h.iso, h.qualifier]);
    expect(roles).toEqual([
      ['letting', '2026-04-17', null],
      ['award', '2026-04-28', null],
      ['executed', '2026-05-05', null],
      ['notice_to_proceed', '2026-05-05', null],
      ['contract_time_start', '2026-05-05', null],
      ['scheduled_completion', '2026-08-05', 'subject_to_extension'],
    ]);
    const fields = resolveContractDateFields(text);
    expect(fields.contract_date?.iso).toBe('2026-05-05');
    // Neither the letting date nor the start of contract time is an effective date.
    expect(fields.effective_date).toBeNull();
    // A scheduled completion is not an expiration date.
    expect(fields.expiration_date).toBeNull();
  });

  it('never reads a statute citation as a date (TDOT "12-3-309" class)', () => {
    expect(writtenDateToIso('12-3-309')).toBeNull();
    const text = 'Procured under T.C.A. 12-3-309. The effective date of this contract is February 9, 2026.';
    const fields = resolveContractDateFields(text);
    expect(fields.effective_date?.iso).toBe('2026-02-09');
    expect(findContractDateRoles(text).map((h) => h.value)).toEqual(['February 9, 2026']);
  });

  it('drops dates in reference sentences (Bentonville executive order class)', () => {
    const text = 'Pursuant to Executive Order 11246 dated September 24, 1965, the contractor shall comply. '
      + 'This agreement shall become effective on June 11, 2024.';
    const fields = resolveContractDateFields(text);
    expect(fields.effective_date?.iso).toBe('2024-06-11');
    expect(findContractDateRoles(text).some((h) => h.iso === '1965-09-24')).toBe(false);
  });

  it('labels a document-control date as an amendment, never execution (MVSU footer class)', () => {
    const text = 'Exhibit A Pricing. Last modified 03/14/2025.';
    const fields = resolveContractDateFields(text);
    expect(fields.contract_date).toBeNull();
    expect(fields.effective_date).toBeNull();
    expect(findContractDateRoles(text)[0]).toMatchObject({ role: 'amendment', iso: '2025-03-14' });
  });

  it('does not serve an approval-conditioned effective date as plain effective', () => {
    const text = 'This contract shall become effective on August 3, 2026, upon all necessary approvals.';
    const fields = resolveContractDateFields(text);
    expect(fields.effective_date).toBeNull();
    expect(fields.roles[0]).toMatchObject({ role: 'effective', qualifier: 'conditional_on_approval' });
  });

  it('records duration and renewal as written, without deriving an end date', () => {
    const text = 'The term of this contract shall be twelve (12) months from the effective date. '
      + 'The State may renew this contract for one additional term of twelve (12) months.';
    const terms = findContractTermObservations(text);
    expect(terms.map((t) => [t.kind, t.amount, t.unit, t.anchor])).toEqual([
      ['duration', 12, 'month', 'effective_date'],
      ['renewal', 12, 'month', null],
    ]);
  });

  it('keeps an initial term and renewal option separate within one sentence', () => {
    const terms = findContractTermObservations('The term shall be twelve months from the effective date, with an option to renew for six months.');
    expect(terms.map(({ kind, amount }) => [kind, amount])).toEqual([['duration', 12], ['renewal', 6]]);
  });

  it('withholds a labeled expiration that disagrees with an explicit term range', () => {
    const dates = resolveContractDateFields('The term of this contract shall be from June 1, 2026 through May 31, 2027. Expiration date: June 30, 2027.');
    expect(dates.expiration_date).toBeNull();
    expect(dates.roles).toContainEqual(expect.objectContaining({ role: 'expiration', iso: '2027-06-30' }));
  });

  it('keeps an explicitly dated signature and agreement form separate from incidental dates', () => {
    const dates = resolveContractDateFields([
      'Agreement dated 04/15/2026.',
      'CONTRACTOR SIGNATURE',
      'Jo Example, President | Date: 04/16/2026',
      'Notary acknowledgment dated this 17th day of April, 2026.',
      'Expiration date: 02/30/2027.',
    ].join('\n'));
    expect(dates.contract_date?.iso).toBe('2026-04-16');
    expect(dates.expiration_date).toBeNull();
    expect(dates.roles.map(({ role, iso }) => [role, iso])).toEqual([
      ['agreement', '2026-04-15'], ['executed', '2026-04-16'], ['expiration', null],
    ]);
  });

  it('treats an unlabeled date as unknown', () => {
    const fields = resolveContractDateFields('Meeting minutes, May 5, 2026.');
    expect(fields.contract_date).toBeNull();
    expect(fields.effective_date).toBeNull();
    expect(fields.expiration_date).toBeNull();
  });
});
