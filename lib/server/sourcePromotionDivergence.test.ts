import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import { hasUsableExtractionBlobData, pickPreferredExtractionBlob } from '@/lib/blobExtractionSelection';
import { bindNormalizationToPublishedAuthority } from '@/lib/server/sourceBoundNormalizationPublication';

// A1 recorded a divergence: the legacy normalizer let an unusable newer blob B
// replace the facts of the still-preferred blob A. A2 closes it: facts are bound
// only to A1's preferred blob, at the exact authority version A1 published.
function promotingAdmin() {
  const calls: Array<Record<string, unknown>> = [];
  const admin = { rpc: vi.fn((name: string, args: Record<string, unknown>) => {
    if (name !== 'promote_source_bound_normalized_facts') throw new Error(`unexpected rpc ${name}`);
    calls.push(args);
    return { single: async () => ({ data: { generation_id: `g-${String(args.p_authority_version)}`,
      inserted: true, authority_version: args.p_authority_version,
      output_digest_sha256: 'e'.repeat(64) }, error: null }) };
  }) } as unknown as SupabaseClient;
  return { admin, calls };
}

describe('existing extraction source promotion', () => {
  it('keeps A facts current when unusable B is published, because A remains preferred', async () => {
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
    const { admin, calls } = promotingAdmin();

    // A published (version 1): facts bound to A.
    await bindNormalizationToPublishedAuthority(admin, { organizationId: 'org-1', documentId: 'doc-1',
      authorityVersion: '1', preferred: pickPreferredExtractionBlob([a]) });
    // B published (version 2): A1 keeps A preferred, so A's facts are rebound, not B's.
    const preferred = pickPreferredExtractionBlob([b, a]);
    expect(preferred?.id).toBe(a.id);
    await bindNormalizationToPublishedAuthority(admin, { organizationId: 'org-1', documentId: 'doc-1',
      authorityVersion: '2', preferred });

    expect(calls.map((call) => [call.p_source_extraction_id, call.p_authority_version]))
      .toEqual([[a.id, '1'], [a.id, '2']]);
    const keys = (call: Record<string, unknown>) =>
      (call.p_facts as Array<{ field_key: string }>).map((fact) => fact.field_key);
    expect(keys(calls[1])).toContain('contract_ceiling');
    expect(keys(calls[1])).not.toContain('document_type');
    expect(calls[1].p_facts).toEqual(calls[0].p_facts);
  });
});
