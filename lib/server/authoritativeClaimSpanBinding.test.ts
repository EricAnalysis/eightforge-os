import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { bindNormalizationToPublishedAuthority } from '@/lib/server/sourceBoundNormalizationPublication';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';

// Regression: the authoritative post-publication binding must send the same
// evidence references as shadow diagnostics. It previously sent only exact
// form-field references, so no located-span claim proof could ever reach
// authoritative promotion.
describe('authoritative A2 binding carries located-span claim proofs', () => {
  it('sends the claim-span reference for a proven evidence_v1 value', async () => {
    const evidence = buildEvidenceV1({
      pageText: [{ page_number: 1, source_method: 'pdf_text', text: 'The total shall not to exceed $5,000,000.00 for all work.' }],
      documentTypeHint: 'contract',
    });
    const span = evidence.claim_spans?.find((s) => s.source_path[3] === 'nte_amount');
    expect(span).toBeDefined();
    const single = vi.fn(async () => ({ data: {
      generation_id: 'g1', inserted: true, authority_version: '1', output_digest_sha256: 'f'.repeat(64),
      generation_status: 'complete',
    }, error: null }));
    const rpc = vi.fn((_name: string, _args: Record<string, unknown>) => ({ single }));
    await bindNormalizationToPublishedAuthority({ rpc } as unknown as SupabaseClient, {
      organizationId: 'org', documentId: 'doc', authorityVersion: '1', publicationId: 'pub',
      sourceArtifactId: 'artifact', preferred: { id: 'blob', data: { extraction: { evidence_v1: evidence } } },
    });
    const call = rpc.mock.calls.find(([name]) => name === 'promote_evidence_qualified_normalization');
    const candidates = (call?.[1] as { p_candidates: Array<{ source_path: string[]; evidence_ref: string | null }> }).p_candidates;
    expect(candidates.find((c) => c.source_path[3] === 'nte_amount')?.evidence_ref).toBe(span!.id);
  });
});
