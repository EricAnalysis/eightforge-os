import { describe, expect, it } from 'vitest';
import type { GovernedDocument, GovernedFact, HumanCorrection } from '@/lib/canonical/governedFacts';
import { resolveGovernedContractCeiling } from '@/lib/projectFacts';
import { currentCeilingFact } from '@/lib/validator/projectValidator';
import type { ValidatorFactRecord } from '@/lib/validator/shared';

// V1 operator authority integrity S1: one effective ceiling-correction rule.
// The document page saves the contract ceiling under `contract_ceiling`, the
// API and the extractor use `nte_amount`. Project Truth/Ask/presentation and
// the Validator/strict finance must select the same correction, and two
// current corrections on one document are ambiguous: neither side may pick one
// (in particular not by alphabetical key order).
const BASE = 'base-doc';
const precedence = {
  families: [{ family: 'contract', governing_document_id: BASE, documents: [{ id: BASE, project_id: 'p', resolved_subtype: 'base_contract',
    authority_status: 'active', family: 'contract' }] }],
  relationships: [],
} as never;

const fact = (valueNumber: number): GovernedFact => ({
  id: 'f1', documentId: BASE, scope: 'governing', publicationId: 'p1', generationId: 'g1', candidateOrdinal: null, fieldKey: 'nte_amount',
  fieldType: 'number', valueText: null, valueNumber, valueDate: null, valueBoolean: null, source: 'evidence_v1',
} as GovernedFact);
const doc = (facts: GovernedFact[]): GovernedDocument => ({
  documentId: BASE, status: 'complete', coverage: 'complete', inventory: { state: 'complete', candidateCount: 1, eligibleCount: facts.length },
  publicationId: 'p1', generationId: 'g1', sourceSha256: 'a'.repeat(64), duplicateOfDocumentId: null, coverageSource: 'a2_normalization',
  facts, withheld: [],
} as unknown as GovernedDocument);
const correction = (fieldKey: string, value: unknown, overrideId = fieldKey): HumanCorrection => ({
  documentId: BASE, fieldKey, overrideId, value, displaySource: 'human_corrected', machine: 'governing', sourceBinding: 'current',
} as HumanCorrection);

const truth = (corrections: HumanCorrection[]) => {
  const resolved = resolveGovernedContractCeiling(precedence, { documents: [doc([fact(833640)])], corrections });
  return resolved.status === 'selected' ? { value: resolved.value.value, origin: resolved.value.origin } : { status: resolved.status };
};

const record = (key: string, value: unknown, source: ValidatorFactRecord['source']): ValidatorFactRecord => ({
  id: `${source}:${key}`, document_id: BASE, key, value, source, field_type: null, evidence: [],
});
const validator = (records: ValidatorFactRecord[]) => {
  const selected = currentCeilingFact(new Map([[BASE, records]]), BASE);
  return selected ? { value: Number(selected.value), source: selected.source } : null;
};
const machine = record('nte_amount', 833640, 'normalized_row');

describe('one effective ceiling correction across Truth and the Validator (S1)', () => {
  it('a document-page correction saved as contract_ceiling governs Truth exactly as it governs the Validator', () => {
    expect(truth([correction('contract_ceiling', 900000)])).toEqual({ value: 900000, origin: 'human_correction' });
    expect(validator([machine, record('contract_ceiling', 900000, 'human_override')])).toEqual({ value: 900000, source: 'human_override' });
  });

  it('an nte_amount correction is unchanged on both sides', () => {
    expect(truth([correction('nte_amount', 840000)])).toEqual({ value: 840000, origin: 'human_correction' });
    expect(validator([machine, record('nte_amount', 840000, 'human_override')])).toEqual({ value: 840000, source: 'human_override' });
  });

  it('two current ceiling corrections on one document fail closed on both sides, whatever the key order', () => {
    const both = [correction('nte_amount', 833640), correction('contract_ceiling', 900000)];
    expect(truth(both)).toEqual({ status: 'unavailable' });
    expect(truth([...both].reverse())).toEqual({ status: 'unavailable' });
    const overrides = [record('nte_amount', 833640, 'human_override'), record('contract_ceiling', 900000, 'human_override')];
    expect(validator([machine, ...overrides])).toBeNull();
    expect(validator([machine, ...[...overrides].reverse()])).toBeNull();
  });

  it('two current corrections with the same value are still ambiguous records and fail closed', () => {
    expect(truth([correction('nte_amount', 900000), correction('contract_ceiling', 900000)])).toEqual({ status: 'unavailable' });
    expect(validator([machine, record('nte_amount', 900000, 'human_override'), record('contract_ceiling', 900000, 'human_override')])).toBeNull();
  });

  it('a held (source-changed) correction does not serve, and the machine value still does', () => {
    const held = { ...correction('contract_ceiling', 900000), sourceBinding: 'source_changed' } as HumanCorrection;
    expect(truth([held])).toEqual({ value: 833640, origin: 'governing' });
    expect(validator([machine])).toEqual({ value: 833640, source: 'normalized_row' });
  });

  it('a held correction beside a current one is not a conflict: the current one serves', () => {
    const held = { ...correction('nte_amount', 700000, 'old'), sourceBinding: 'source_changed' } as HumanCorrection;
    expect(truth([held, correction('contract_ceiling', 900000)])).toEqual({ value: 900000, origin: 'human_correction' });
  });

  it('no correction: both sides serve the governed machine value', () => {
    expect(truth([])).toEqual({ value: 833640, origin: 'governing' });
    expect(validator([machine])).toEqual({ value: 833640, source: 'normalized_row' });
  });

  it('an unrelated field correction never affects the ceiling', () => {
    expect(truth([correction('effective_date', '2026-01-01')])).toEqual({ value: 833640, origin: 'governing' });
    expect(validator([machine, record('effective_date', '2026-01-01', 'human_override')])).toEqual({ value: 833640, source: 'normalized_row' });
  });
});
