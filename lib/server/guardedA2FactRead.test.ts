import { afterEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
const single = vi.fn(async () => ({ data: { id: 'doc-1', organization_id: 'org-1' }, error: null }));
vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: () => ({
    from: () => ({ select: () => ({ eq: () => ({ single }) }) }),
    rpc,
  }),
}));

import { A2AuthorityUnavailable, readGuardedA2DocumentFacts } from './guardedA2FactRead';

describe('guarded A2 fact read', () => {
  afterEach(() => { rpc.mockReset(); single.mockClear(); });

  it('returns only facts pinned to one complete publication and generation', async () => {
    rpc.mockResolvedValue({ data: [{
      publication_status: 'complete', publication_id: 'pub-1', generation_id: 'gen-1',
      fact_id: 'fact-1', fact_created_at: '2026-11-15T00:00:00Z', field_key: 'contract_type',
      field_type: 'text', field_value_text: 'fixed', field_value_number: null,
      field_value_date: null, field_value_boolean: null, source: 'pdf_observation',
      confidence: 1, data: null, created_by: null,
    }], error: null });
    await expect(readGuardedA2DocumentFacts('doc-1')).resolves.toMatchObject([
      { id: 'fact-1', field_key: 'contract_type', status: 'active' },
    ]);
    expect(rpc).toHaveBeenCalledWith('read_a2_current_document_facts', {
      p_organization_id: 'org-1', p_document_id: 'doc-1',
    });
  });

  it.each(['pending_evidence_review', 'evidence_qualified_partial', 'stale', 'failed'])(
    'refuses %s as a nonserving state', async (status) => {
      rpc.mockResolvedValue({ data: [{
        publication_status: status, publication_id: 'pub-1', generation_id: null,
        fact_id: null,
      }], error: null });
      await expect(readGuardedA2DocumentFacts('doc-1'))
        .rejects.toBeInstanceOf(A2AuthorityUnavailable);
    },
  );

  it('refuses mismatched generation rows', async () => {
    rpc.mockResolvedValue({ data: [
      { publication_status: 'complete', publication_id: 'pub-1', generation_id: 'gen-1', fact_id: null },
      { publication_status: 'complete', publication_id: 'pub-1', generation_id: 'gen-2', fact_id: null },
    ], error: null });
    await expect(readGuardedA2DocumentFacts('doc-1'))
      .rejects.toBeInstanceOf(A2AuthorityUnavailable);
  });
});
