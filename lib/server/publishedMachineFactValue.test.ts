import { describe, expect, it } from 'vitest';
import { readPublishedMachineFactValue } from '@/lib/server/publishedMachineFactValue';
import { buildDocumentOverrideActivityInput } from '@/lib/documentFactActivity';

// F-1 (2026-12-01): the correction journal's original machine value under
// authoritative extraction comes from the current publication's A2 candidates.
type Tables = Record<string, Array<Record<string, unknown>>>;
function fakeAdmin(tables: Tables, failOn?: string) {
  return {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      const rows = () => (tables[table] ?? []).filter((row) => filters.every(([k, v]) => row[k] === v));
      const query = {
        select: () => query,
        eq: (k: string, v: unknown) => { filters.push([k, v]); return query; },
        order: () => query,
        maybeSingle: async () => (failOn === table ? { data: null, error: { message: 'boom' } } : { data: rows()[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve(failOn === table ? { data: null, error: { message: 'boom' } } : { data: rows(), error: null }),
      };
      return query;
    },
  } as never;
}
const DOC = 'doc-1';
const base = (candidates: Array<Record<string, unknown>>): Tables => ({
  document_extraction_authority: [{ document_id: DOC, current_publication_id: 'pub-2' }],
  source_output_generations: [
    { id: 'gen-old', document_id: DOC, owner: 'normalization', publication_id: 'pub-1' },
    { id: 'gen-2', document_id: DOC, owner: 'normalization', publication_id: 'pub-2' },
  ],
  source_output_generation_candidates: candidates,
});
const candidate = (field_key: string, value: unknown, verdict = 'pending', reason: string | null = 'claim_role_unproven', generation_id = 'gen-2') => ({
  generation_id, candidate_ordinal: 0, evidence_verdict: verdict, withholding_reason: reason,
  fact: { field_key, field_value_text: value, field_value_number: null, field_value_date: null, field_value_boolean: null, confidence: 0.7 },
});

describe('readPublishedMachineFactValue (F-1)', () => {
  it("returns the current publication's reading with its proof state", async () => {
    const snapshot = await readPublishedMachineFactValue(fakeAdmin(base([
      candidate('effective_date', 'February 28, 2027'),
      candidate('effective_date', 'stale reading', 'verified', null, 'gen-old'),
      candidate('expiration_date', 'n/a'),
    ])), { documentId: DOC, fieldKeys: ['effective_date'] });
    expect(snapshot).toEqual({ value: 'February 28, 2027', confidence: 0.7, source_label: 'a2_normalization', field_key: 'effective_date',
      evidence_verdict: 'pending', withholding_reason: 'claim_role_unproven', publication_id: 'pub-2' });
  });
  it('matches any alias key of the field', async () => {
    const snapshot = await readPublishedMachineFactValue(fakeAdmin(base([candidate('contract_ceiling', '900000', 'verified', null)])),
      { documentId: DOC, fieldKeys: ['nte_amount', 'contract_ceiling'] });
    expect(snapshot).toMatchObject({ value: '900000', evidence_verdict: 'verified', field_key: 'contract_ceiling' });
  });
  it('reports no single reading when candidates disagree', async () => {
    expect(await readPublishedMachineFactValue(fakeAdmin(base([candidate('effective_date', 'A'), candidate('effective_date', 'B')])),
      { documentId: DOC, fieldKeys: ['effective_date'] })).toBeNull();
  });
  it('reports the weakest verdict among equal readings', async () => {
    const snapshot = await readPublishedMachineFactValue(fakeAdmin(base([
      candidate('effective_date', 'X', 'verified', null), candidate('effective_date', 'X', 'unsupported', 'claim_span_invalid'),
    ])), { documentId: DOC, fieldKeys: ['effective_date'] });
    expect(snapshot).toMatchObject({ evidence_verdict: 'unsupported', withholding_reason: 'claim_span_invalid' });
  });
  it('is null without a publication, a generation, a candidate, or on a read failure', async () => {
    const keys = { documentId: DOC, fieldKeys: ['effective_date'] };
    expect(await readPublishedMachineFactValue(fakeAdmin({ ...base([]), document_extraction_authority: [] }), keys)).toBeNull();
    expect(await readPublishedMachineFactValue(fakeAdmin({ ...base([candidate('effective_date', 'x')]), source_output_generations: [] }), keys)).toBeNull();
    expect(await readPublishedMachineFactValue(fakeAdmin(base([candidate('other', 'x')])), keys)).toBeNull();
    expect(await readPublishedMachineFactValue(fakeAdmin(base([candidate('effective_date', 'x')]), 'source_output_generation_candidates'), keys)).toBeNull();
  });
});

describe('correction journal provenance (F-1)', () => {
  const input = (originalMachineValue: Parameters<typeof buildDocumentOverrideActivityInput>[0]['originalMachineValue']) =>
    buildDocumentOverrideActivityInput({
      organizationId: 'org', actorId: 'actor', projectId: 'project', document: { id: DOC, title: 'MSA' }, previousOverride: null,
      insertedOverride: { id: 'ov', field_key: 'effective_date', value_json: '2026-03-01', raw_value: null, action_type: 'correct',
        reason: 'page 1', supersedes_override_id: null },
      originalMachineValue,
    }).new_value as Record<string, unknown>;
  it('records the published reading, its verdict, withholding reason and publication', () => {
    const value = input({ value: 'February 28, 2027', confidence: 0.7, source_label: 'a2_normalization', field_key: 'effective_date',
      evidence_verdict: 'pending', withholding_reason: 'claim_role_unproven', publication_id: 'pub-2', page: null });
    expect(value).toMatchObject({ original_machine_value: 'February 28, 2027', original_machine_confidence: 0.7,
      original_machine_evidence_verdict: 'pending', original_machine_withholding_reason: 'claim_role_unproven',
      original_machine_publication_id: 'pub-2' });
    expect(value.evidence).toMatchObject({ source_label: 'a2_normalization', field_key: 'effective_date' });
  });
  it('keeps the legacy shape for a fact-row reading', () => {
    const value = input({ value: 'Aftermath', confidence: 0.71, source_label: 'document_extractions', field_key: 'effective_date' });
    expect(value.original_machine_value).toBe('Aftermath');
    expect(value).not.toHaveProperty('original_machine_evidence_verdict');
  });
});
