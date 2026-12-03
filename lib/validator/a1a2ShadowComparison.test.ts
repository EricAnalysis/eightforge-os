import { describe, expect, it } from 'vitest';
import { compareA1A2ValidatorSnapshots, type ShadowSnapshot } from './a1a2ShadowComparison';

const row = (key: string, value: unknown, sourceEvidence: string[] = []) => ({ key, value, sourceEvidence });
const snapshot: ShadowSnapshot = { projectId: 'golden', inputDigest: 'frozen', generationIds: ['g1'],
  normalizedInputs: [row('contract', { b: 2, a: 1 })], materialFindings: [],
  quantities: [row('ticket-1', 3, ['source:row:1'])], rates: [], operatorDecisionIds: ['decision-1'] };

describe('A1/A2 Validator shadow comparison', () => {
  it('is repeatable over frozen inputs and records material differences with evidence', () => {
    const a2: ShadowSnapshot = { ...snapshot, normalizedInputs: [row('contract', { a: 1, b: 2 })],
      quantities: [row('ticket-1', 4, ['source:row:1'])], rates: [row('rate-1', 12)] };
    const first = compareA1A2ValidatorSnapshots(snapshot, a2);
    expect(compareA1A2ValidatorSnapshots(snapshot, a2)).toEqual(first);
    expect(first.differences).toEqual([
      expect.objectContaining({ boundary: 'quantities', kind: 'changed', sourceEvidence: ['source:row:1'], classification: 'requires_review' }),
      expect.objectContaining({ boundary: 'rates', kind: 'additional', classification: 'unexplained' }),
    ]);
  });

  it('refuses torn inputs and exposes duplicate records', () => {
    expect(() => compareA1A2ValidatorSnapshots(snapshot, { ...snapshot, inputDigest: 'changed' })).toThrow();
    expect(() => compareA1A2ValidatorSnapshots(snapshot, { ...snapshot, operatorDecisionIds: [] })).toThrow();
    const compared = compareA1A2ValidatorSnapshots(snapshot,
      { ...snapshot, quantities: [row('ticket-1', 3), row('ticket-1', 3)] });
    expect(compared.differences).toContainEqual(expect.objectContaining({ kind: 'duplicate', key: 'ticket-1' }));
  });
});
