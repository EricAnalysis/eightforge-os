import { beforeEach, describe, expect, it, vi } from 'vitest';

import { hasUsableExtractionBlobData, pickPreferredExtractionBlob } from '@/lib/blobExtractionSelection';
import { normalizeExtraction } from '@/lib/server/extractionNormalizer';

type FactRow = {
  document_id: string;
  field_key: string;
  field_value_text: string | null;
  status: string;
};

const state = vi.hoisted(() => ({ rows: [] as FactRow[], mutations: [] as string[] }));

vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      if (table !== 'document_extractions') throw new Error(`Unexpected table: ${table}`);
      return {
        update: (patch: { status: string }) => {
          const chain = {
            eq: () => chain,
            not: () => {
              state.mutations.push('deactivate-active-facts');
              for (const row of state.rows) {
                if (row.document_id === 'doc-1' && row.field_key && row.status === 'active') {
                  row.status = patch.status;
                }
              }
              return Promise.resolve({ error: null });
            },
          };
          return chain;
        },
        insert: (rows: FactRow[]) => {
          state.mutations.push('insert-replacement-facts');
          state.rows.push(...rows);
          return Promise.resolve({ error: null });
        },
      };
    },
  }),
}));

describe('existing extraction source promotion', () => {
  beforeEach(() => {
    state.rows.length = 0;
    state.mutations.length = 0;
  });

  it('lets unusable B replace A facts even though A remains the preferred blob', async () => {
    const a = {
      id: '00000000-0000-4000-8000-000000000001',
      created_at: '2026-11-08T12:00:00Z',
      data: { extraction: { text_preview: 'Usable contract evidence', detected_document_type: null }, fields: { typed_fields: { contract_ceiling: '100' } } },
    };
    const b = {
      id: '00000000-0000-4000-8000-000000000002',
      created_at: '2026-11-08T12:01:00Z',
      data: { extraction: { text_preview: '', detected_document_type: null }, fields: { detected_document_type: 'contract' } },
    };

    expect(hasUsableExtractionBlobData(a.data)).toBe(true);
    expect(hasUsableExtractionBlobData(b.data)).toBe(false);
    await normalizeExtraction({ documentId: 'doc-1', organizationId: 'org-1', payload: a.data });
    expect(state.rows.filter((row) => row.status === 'active').map((row) => row.field_key)).toContain('contract_ceiling');

    expect(pickPreferredExtractionBlob([b, a])?.id).toBe(a.id);
    await normalizeExtraction({ documentId: 'doc-1', organizationId: 'org-1', payload: b.data });

    expect(state.mutations).toEqual([
      'deactivate-active-facts', 'insert-replacement-facts',
      'deactivate-active-facts', 'insert-replacement-facts',
    ]);
    expect(state.rows.filter((row) => row.status === 'active').map((row) => row.field_key)).toEqual(['document_type']);
    expect(state.rows.find((row) => row.field_key === 'contract_ceiling')?.status).toBe('superseded');
    expect(pickPreferredExtractionBlob([b, a])?.id).toBe(a.id);
  });
});
