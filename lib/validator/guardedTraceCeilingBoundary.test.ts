import { describe, expect, it } from 'vitest';
import { buildFactsByDocumentId, currentCeilingFact } from './projectValidator';

// V1 operational continuity, Phase A: under guarded A2 serving the persisted
// processing trace (`intelligence_trace.facts`, source
// `canonical_contract_intelligence`) is not verified authority. It must never
// supply the contract ceiling: it ranks above a normalized row in fact
// priority, so it would replace the verified value (disposable qualification
// a1: Truth $833,640, Validator $999,999), and it would supply a ceiling A2
// withheld. Operator corrections keep precedence; legacy serving is unchanged.
const DOC = 'doc-contract';
const documents = [{
  id: DOC, project_id: 'project-1', organization_id: 'org-1', title: 'Agreement', name: 'agreement.pdf',
  document_type: 'contract', created_at: '2026-11-28T00:00:00Z',
  intelligence_trace: { classification: { family: 'contract' }, facts: { nte_amount: 999999, contract_ceiling: 999999, project_code: 'P-1' } },
}] as unknown as Parameters<typeof buildFactsByDocumentId>[0]['documents'];
const verified = [{
  id: 'fact-nte', document_id: DOC, field_key: 'nte_amount', field_type: 'number', field_value_number: 833640,
  field_value_text: null, field_value_date: null, field_value_boolean: null, status: 'active', source: 'evidence_v1',
  created_at: '2026-11-28T00:00:00Z', confidence: 0.9,
}] as unknown as Parameters<typeof buildFactsByDocumentId>[0]['factRows'];
const override = (value: number) => [{
  id: 'o1', organization_id: 'org-1', document_id: DOC, field_key: 'nte_amount', value_json: value, raw_value: null,
  action_type: 'correct', reason: 'operator', created_by: 'u', created_at: '2026-11-28T01:00:00Z', is_active: true,
  supersedes_override_id: null, reviewed_source_sha256: 'a'.repeat(64),
}] as unknown as Parameters<typeof buildFactsByDocumentId>[0]['overrideRows'];

function ceiling(params: { guarded: boolean; factRows?: typeof verified; overrideRows?: ReturnType<typeof override> }) {
  const { factsByDocumentId } = buildFactsByDocumentId({
    documents, factRows: params.factRows ?? verified, legacyRowsByDocumentId: new Map(),
    overrideRows: params.overrideRows ?? [], reviewRows: [], injectLegacyBlobFacts: !params.guarded,
  });
  const fact = currentCeilingFact(factsByDocumentId, DOC);
  const traceCeiling = (factsByDocumentId.get(DOC) ?? [])
    .filter((record) => record.source === 'canonical_contract_intelligence' && ['nte_amount', 'contract_ceiling'].includes(record.key));
  return { value: fact ? Number(fact.value) : null, source: fact?.source ?? null, traceCeilingFacts: traceCeiling.length };
}

describe('guarded Validator: the processing trace never supplies the contract ceiling (Phase A)', () => {
  it('a verified governed ceiling is not replaced by an unverified trace value', () => {
    expect(ceiling({ guarded: true })).toEqual({ value: 833640, source: 'normalized_row', traceCeilingFacts: 0 });
  });

  it('a ceiling A2 withheld (no served fact) is not supplied by the trace', () => {
    expect(ceiling({ guarded: true, factRows: [] as unknown as typeof verified })).toEqual({ value: null, source: null, traceCeilingFacts: 0 });
  });

  it('a current operator correction still governs', () => {
    expect(ceiling({ guarded: true, overrideRows: override(840000) })).toMatchObject({ value: 840000, source: 'human_override' });
  });

  it('other trace facts still enter (only the ceiling keys are fenced)', () => {
    const { factsByDocumentId } = buildFactsByDocumentId({
      documents, factRows: verified, legacyRowsByDocumentId: new Map(), overrideRows: [], reviewRows: [], injectLegacyBlobFacts: false,
    });
    expect((factsByDocumentId.get(DOC) ?? []).some((record) => record.source === 'canonical_contract_intelligence' && record.key === 'project_code')).toBe(true);
  });

  it('legacy serving keeps its existing trace behavior', () => {
    expect(ceiling({ guarded: false }).traceCeilingFacts).toBe(2);
  });
});
