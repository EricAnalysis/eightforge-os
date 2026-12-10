import { describe, expect, it } from 'vitest';

import {
  resolveContractCeilingChain,
  resolveDocumentPrecedence,
  type DocumentPrecedenceRecord,
  type DocumentRelationshipRecord,
} from '@/lib/documentPrecedence';
import { classifyContractCeilingAmountBasis } from '@/lib/contracts/contractCeiling';
import {
  determineContractCeiling,
  type ContractCeilingInstrument,
} from '@/lib/contracts/contractCeilingApplicability';

// Pinned synthetic equivalents of the FRI acceptance fixtures (V1-06,
// historical 4902fc9 / cd62a5a): one governing agreement, change orders that
// raise or lower its ceiling, and controls for dates, identity and authority.

const PROJECT = 'project-ceiling';

const doc = (
  id: string,
  title: string,
  created: string,
  overrides: Partial<DocumentPrecedenceRecord> = {},
): DocumentPrecedenceRecord => ({
  id,
  project_id: PROJECT,
  title,
  name: `${id}.pdf`,
  document_type: 'contract',
  created_at: created,
  ...overrides,
});
const amends = (from: string, to: string, project = PROJECT): DocumentRelationshipRecord => ({
  project_id: project, source_document_id: from, target_document_id: to, relationship_type: 'amends',
});

const base = doc('base', 'Signed Agreement', '2026-01-01T00:00:00Z');
const co1 = doc('co1', 'Change Order #1', '2026-03-02T00:00:00Z');
const co2 = doc('co2', 'Change Order #2', '2026-04-02T00:00:00Z');

function instrument(
  documentId: string,
  amount: number | null,
  overrides: Partial<ContractCeilingInstrument<string>> = {},
): ContractCeilingInstrument<string> {
  return {
    documentId,
    amount,
    basis: 'binding',
    effectiveDate: null,
    executedDate: null,
    partyName: 'Acme Debris Removal, LLC',
    contractNumber: 'C-100',
    operatorOverride: false,
    fact: `fact:${documentId}`,
    ...overrides,
  };
}

function resolve(params: {
  documents: DocumentPrecedenceRecord[];
  relationships?: DocumentRelationshipRecord[];
  instruments: ContractCeilingInstrument<string>[];
  asOfDate?: string | null;
}) {
  const relationships = params.relationships ?? [];
  const families = resolveDocumentPrecedence({ documents: params.documents, relationships });
  const chain = resolveContractCeilingChain({ families, relationships });
  return determineContractCeiling({
    chain,
    instruments: new Map(params.instruments.map((entry) => [entry.documentId, entry])),
    asOfDate: params.asOfDate,
    evaluationDate: '2026-12-10',
  });
}

const raised = [
  instrument('base', 1_500_000, { effectiveDate: '2026-01-01' }),
  instrument('co1', 5_780_250, { effectiveDate: '2026-03-01', executedDate: '2026-03-01' }),
];

describe('contract ceiling applicability', () => {
  it('the governing contract supplies the original ceiling before any amendment takes effect', () => {
    const result = resolve({ documents: [base, co1], relationships: [amends('co1', 'base')], instruments: raised, asOfDate: '2026-02-10' });
    expect(result).toMatchObject({ status: 'selected', amount: 1_500_000, step: { role: 'base', direction: 'original' } });
    expect(result.excluded).toContainEqual(expect.objectContaining({ documentId: 'co1', reason: 'not_yet_effective' }));
  });

  it('an authorized amendment governs from its effective date, recorded as an increase over the original', () => {
    const result = resolve({ documents: [base, co1], relationships: [amends('co1', 'base')], instruments: raised, asOfDate: '2026-03-15' });
    expect(result).toMatchObject({
      status: 'selected', amount: 5_780_250,
      step: { role: 'amendment', direction: 'increase', priorAmount: 1_500_000, retroactive: false, instrument: { documentId: 'co1', fact: 'fact:co1' } },
    });
  });

  it('a decrease is recorded as a decrease and governs only from its own effective date', () => {
    const lowered = [instrument('base', 5_780_250), instrument('co1', 1_500_000, { effectiveDate: '2026-03-01' })];
    expect(resolve({ documents: [base, co1], relationships: [amends('co1', 'base')], instruments: lowered, asOfDate: '2026-02-01' }))
      .toMatchObject({ status: 'selected', amount: 5_780_250 });
    expect(resolve({ documents: [base, co1], relationships: [amends('co1', 'base')], instruments: lowered }))
      .toMatchObject({ status: 'selected', amount: 1_500_000, step: { direction: 'decrease' } });
  });

  it('a later amendment governs over an earlier one by effective date, never by upload order', () => {
    // co2 was uploaded last but takes effect first; co1 is the later instrument in force.
    const lateUploadEarlyEffect = doc('co2', 'Change Order #2', '2026-06-01T00:00:00Z');
    const instruments = [
      instrument('base', 1_500_000),
      instrument('co1', 5_780_250, { effectiveDate: '2026-03-01' }),
      instrument('co2', 4_000_000, { effectiveDate: '2026-02-01' }),
    ];
    const relationships = [amends('co1', 'base'), amends('co2', 'base')];
    expect(resolve({ documents: [base, co1, lateUploadEarlyEffect], relationships, instruments }))
      .toMatchObject({ status: 'selected', amount: 5_780_250, step: { instrument: { documentId: 'co1' } } });
    expect(resolve({ documents: [base, co1, lateUploadEarlyEffect], relationships, instruments, asOfDate: '2026-02-15' }))
      .toMatchObject({ status: 'selected', amount: 4_000_000 });
  });

  it('a child amendment has no effective path to the base through a parent that takes effect later', () => {
    const instruments = [
      instrument('base', 1_500_000),
      instrument('co1', 5_780_250, { effectiveDate: '2026-03-01' }),
      instrument('co2', 6_000_000, { effectiveDate: '2026-02-01' }),
    ];
    const relationships = [amends('co1', 'base'), amends('co2', 'co1')];
    expect(resolve({ documents: [base, co1, co2], relationships, instruments, asOfDate: '2026-02-10' }))
      .toMatchObject({ status: 'selected', amount: 1_500_000, step: { role: 'base' } });
    // Once the parent is in effect the chain applies, and the child outranks what it amends.
    expect(resolve({ documents: [base, co1, co2], relationships, instruments, asOfDate: '2026-03-15' }))
      .toMatchObject({ status: 'selected', amount: 6_000_000, step: { instrument: { documentId: 'co2' } } });
  });

  it('applies an amendment retroactively only from its own stated effective date', () => {
    const instruments = [
      instrument('base', 1_500_000),
      instrument('co1', 5_780_250, { effectiveDate: '2026-01-15', executedDate: '2026-04-01' }),
    ];
    expect(resolve({ documents: [base, co1], relationships: [amends('co1', 'base')], instruments, asOfDate: '2026-02-01' }))
      .toMatchObject({ status: 'selected', amount: 5_780_250, step: { retroactive: true } });
    expect(resolve({ documents: [base, co1], relationships: [amends('co1', 'base')], instruments, asOfDate: '2026-01-10' }))
      .toMatchObject({ status: 'selected', amount: 1_500_000 });
  });

  it('never assumes an executed-but-undated amendment is effective on execution or retroactive', () => {
    const instruments = [instrument('base', 1_500_000), instrument('co1', 5_780_250, { executedDate: '2026-01-15' })];
    expect(resolve({ documents: [base, co1], relationships: [amends('co1', 'base')], instruments, asOfDate: '2026-02-01' }))
      .toEqual({ status: 'undated', documentIds: ['co1'], excluded: [] });
    // An undated amendment that states no ceiling changes nothing and holds nothing.
    expect(resolve({
      documents: [base, co1], relationships: [amends('co1', 'base')],
      instruments: [instrument('base', 1_500_000), instrument('co1', null)], asOfDate: '2026-02-01',
    })).toMatchObject({ status: 'selected', amount: 1_500_000 });
  });

  it('keeps conflicting instruments in force together as a conflict, and agreeing ones as one ceiling', () => {
    const relationships = [amends('co1', 'base'), amends('co2', 'base')];
    const conflicting = [
      instrument('base', 1_500_000),
      instrument('co1', 5_780_250, { effectiveDate: '2026-03-01' }),
      instrument('co2', 6_000_000, { effectiveDate: '2026-03-01' }),
    ];
    expect(resolve({ documents: [base, co1, co2], relationships, instruments: conflicting }))
      .toEqual({ status: 'conflict', documentIds: ['co1', 'co2'], excluded: [] });
    const agreeing = [...conflicting.slice(0, 2), instrument('co2', 5_780_250, { effectiveDate: '2026-03-01' })];
    expect(resolve({ documents: [base, co1, co2], relationships, instruments: agreeing }))
      .toMatchObject({ status: 'selected', amount: 5_780_250 });
    // The operator's precedence decision is the existing resolution pathway.
    const ranked = [conflicting[0]!, conflicting[1]!, instrument('co2', 6_000_000, { effectiveDate: '2026-03-01', operatorOverride: true })];
    expect(resolve({ documents: [base, co1, co2], relationships, instruments: ranked }))
      .toMatchObject({ status: 'selected', amount: 6_000_000 });
  });

  it('withholds a current determination for an undated amendment beside a dated one', () => {
    const instruments = [
      instrument('base', 1_500_000),
      instrument('co1', 5_780_250, { effectiveDate: '2026-03-01' }),
      instrument('co2', 6_000_000),
    ];
    expect(resolve({ documents: [base, co1, co2], relationships: [amends('co1', 'base'), amends('co2', 'base')], instruments }))
      .toEqual({ status: 'undated', documentIds: ['co2'], excluded: [] });
  });

  it('an amendment of another contractor or contract never applies, nor anything linked through it', () => {
    const relationships = [amends('co1', 'base'), amends('co2', 'co1')];
    const otherParty = [
      instrument('base', 1_500_000),
      instrument('co1', 9_000_000, { effectiveDate: '2026-03-01', partyName: 'Bayou Hauling Inc.' }),
      instrument('co2', 9_500_000, { effectiveDate: '2026-04-01', partyName: 'Bayou Hauling Inc.' }),
    ];
    const result = resolve({ documents: [base, co1, co2], relationships, instruments: otherParty });
    expect(result).toMatchObject({ status: 'selected', amount: 1_500_000, step: { role: 'base' } });
    expect(result.excluded).toEqual([
      { documentId: 'co1', reason: 'party_mismatch', amount: 9_000_000, detail: 'Bayou Hauling Inc. (governing contract: Acme Debris Removal, LLC)' },
      { documentId: 'co2', reason: 'party_mismatch', amount: 9_500_000, detail: 'Bayou Hauling Inc. (governing contract: Acme Debris Removal, LLC)' },
    ]);

    const otherContract = [instrument('base', 1_500_000), instrument('co1', 9_000_000, { effectiveDate: '2026-03-01', contractNumber: 'C-200' })];
    const contractResult = resolve({ documents: [base, co1], relationships: [amends('co1', 'base')], instruments: otherContract });
    expect(contractResult).toMatchObject({ status: 'selected', amount: 1_500_000 });
    expect(contractResult.excluded).toEqual([expect.objectContaining({ documentId: 'co1', reason: 'contract_number_mismatch' })]);

    // A suffix difference is the same contractor (the shared party comparison).
    const sameParty = [instrument('base', 1_500_000), instrument('co1', 5_780_250, { partyName: 'ACME DEBRIS REMOVAL', effectiveDate: '2026-03-01' })];
    expect(resolve({ documents: [base, co1], relationships: [amends('co1', 'base')], instruments: sameParty }))
      .toMatchObject({ status: 'selected', amount: 5_780_250 });
  });

  it('the newest uploaded amendment does not govern without an amends link, and another project never reaches the chain', () => {
    const newest = doc('co9', 'Amendment No. 9', '2026-11-30T00:00:00Z');
    const foreign = doc('foreign', 'Amendment No. 1', '2026-12-01T00:00:00Z', { project_id: 'other-project' });
    const instruments = [instrument('base', 1_500_000), instrument('co9', 9_000_000, { effectiveDate: '2026-03-01' }), instrument('foreign', 7_000_000)];
    const result = resolve({
      documents: [base, newest, foreign],
      relationships: [amends('foreign', 'base', 'other-project')],
      instruments,
    });
    expect(result).toMatchObject({ status: 'selected', amount: 1_500_000, step: { role: 'base' } });
    expect(result.excluded).toEqual([{ documentId: 'co9', reason: 'not_linked', detail: null, amount: 9_000_000 }]);
  });

  it('correspondence proposing an amendment is never a ceiling instrument, even when linked', () => {
    const email = doc('email', 'RE: Amendment 2 - increase NTE', '2026-05-01T00:00:00Z', { name: 'amendment-2-proposal.eml', document_type: null });
    const result = resolve({
      documents: [base, email],
      relationships: [amends('email', 'base')],
      instruments: [instrument('base', 1_500_000), instrument('email', 3_000_000, { effectiveDate: '2026-05-01' })],
    });
    expect(result).toMatchObject({ status: 'selected', amount: 1_500_000 });
    expect(result.excluded).toEqual([{ documentId: 'email', reason: 'correspondence', detail: null, amount: 3_000_000 }]);
  });

  it('a governing amount stated only as an estimate is not an enforceable ceiling', () => {
    expect(resolve({ documents: [base], instruments: [instrument('base', 100_000_000, { basis: 'estimate' })] }))
      .toMatchObject({ status: 'estimate', amount: 100_000_000 });
    // A binding amendment replaces an estimated original.
    expect(resolve({
      documents: [base, co1], relationships: [amends('co1', 'base')],
      instruments: [instrument('base', 100_000_000, { basis: 'estimate' }), instrument('co1', 2_000_000, { effectiveDate: '2026-03-01' })],
    })).toMatchObject({ status: 'selected', amount: 2_000_000 });
  });

  it('holds a ceiling change behind a contradictory or impossible parent date', () => {
    for (const parent of [
      instrument('co1', null, { effectiveDate: '2026-02-30' }),
      instrument('co1', null, { effectiveDate: '2026-02-20', effectiveDateConflict: true }),
    ]) {
      expect(resolve({
        documents: [base, co1, co2], relationships: [amends('co1', 'base'), amends('co2', 'co1')],
        instruments: [raised[0]!, parent, instrument('co2', 900_000, { effectiveDate: '2026-03-01' })],
      })).toMatchObject({ status: 'undated', documentIds: ['co1'] });
    }
  });

  it('withholds an unfinished change and preserves a conflict between base instruments', () => {
    expect(resolve({
      documents: [base, co1], relationships: [amends('co1', 'base')],
      instruments: [raised[0]!, instrument('co1', 100_000, { basis: 'decrease_by', effectiveDate: '2026-03-01' })],
    })).toMatchObject({ status: 'unverified', field: 'ceiling_amount_role' });
    const other = doc('other', 'Executed Agreement', '2026-02-01T00:00:00Z');
    expect(resolve({ documents: [base, other], instruments: [raised[0]!, instrument('other', 900_000)] }))
      .toMatchObject({ status: 'conflict', documentIds: ['base', 'other'] });
    expect(resolve({ documents: [{ ...base, operator_override_precedence: true }, other],
      instruments: [raised[0]!, instrument('other', 900_000)] }))
      .toMatchObject({ status: 'selected', amount: 1_500_000 });
  });

  it('reports no governing contract, no stated ceiling and an invalid date without guessing', () => {
    expect(resolve({ documents: [co1], instruments: [instrument('co1', 5_780_250)] }))
      .toEqual({ status: 'unavailable', reason: 'no_governing_contract', excluded: [] });
    expect(resolve({ documents: [base], instruments: [instrument('base', null)] }))
      .toEqual({ status: 'unavailable', reason: 'no_ceiling_stated', excluded: [] });
    expect(resolve({ documents: [base], instruments: [instrument('base', 1)], asOfDate: 'not a date' }))
      .toEqual({ status: 'unavailable', reason: 'invalid_date', excluded: [] });
  });
});

describe('contract ceiling amount basis', () => {
  const pages = (...texts: string[]) => texts.map((text, index) => ({ page: index + 1, text }));

  it('reads an estimated liability as an estimate (TDOT SWC fixture wording)', () => {
    expect(classifyContractCeilingAmountBasis({
      amount: 100_000_000,
      pages: pages('Estimated Liability ($100,000,000.00). Compensation shall be based on the attached price schedule.'),
    })).toEqual({ basis: 'estimate', page: 1, label: 'Estimated Liability' });
  });

  it('reads a not-to-exceed statement as binding, before or after the amount, on any page', () => {
    expect(classifyContractCeilingAmountBasis({ amount: 5_780_250, pages: pages('The not to exceed amount is $5,780,250.00.') }).basis)
      .toBe('binding');
    expect(classifyContractCeilingAmountBasis({ amount: 1_000_000, pages: pages('Compensation of $1,000,000 not to exceed') }).basis)
      .toBe('binding');
    expect(classifyContractCeilingAmountBasis({
      amount: 2_500_000,
      pages: pages('Estimated contract value $2,500,000.', 'Total payments shall not exceed $2,500,000.00.'),
    })).toEqual({ basis: 'binding', page: 2, label: 'shall not exceed' });
  });

  it('distinguishes incremental amounts and rejects qualified authority', () => {
    expect(classifyContractCeilingAmountBasis({ amount: 100, pages: pages('The NTE amount is increased by $100.00.') }).basis)
      .toBe('increase_by');
    expect(classifyContractCeilingAmountBasis({ amount: 100, pages: pages('The NTE amount is reduced by $100.00.') }).basis)
      .toBe('decrease_by');
    expect(classifyContractCeilingAmountBasis({ amount: 100, pages: pages('Proposed NTE amount: $100.00.') }).basis)
      .toBe('stated');
  });

  it('does not borrow a label from the previous sentence and matches the amount to the cent', () => {
    expect(classifyContractCeilingAmountBasis({
      amount: 750_000,
      pages: pages('Estimated liability is described in Section 4. The award amount is $750,000.00.'),
    }).basis).toBe('stated');
    expect(classifyContractCeilingAmountBasis({ amount: 750_000.5, pages: pages('Estimated cost $750,000.00') }).basis)
      .toBe('stated');
  });
});
