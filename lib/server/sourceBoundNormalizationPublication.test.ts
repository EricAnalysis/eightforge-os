import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  NormalizationAuthorityConflict,
  publishSourceBoundNormalization,
  bindNormalizationToPublishedAuthority,
} from '@/lib/server/sourceBoundNormalizationPublication';

const ORG = 'a2000000-0000-4000-8000-000000000001';
const DOC = 'a2000000-0000-4000-8000-000000000003';
const SOURCE = 'a2000000-0000-4000-8000-000000000004';
const PUBLICATION = 'a2000000-0000-4000-8000-000000000006';

function client(result: { data?: unknown; error?: { code?: string; message: string } | null }) {
  const single = vi.fn(async () => ({ data: result.data ?? null, error: result.error ?? null }));
  const rpc = vi.fn((_name: string, _args: Record<string, unknown>) => ({ single }));
  return { admin: { rpc } as unknown as SupabaseClient, rpc };
}

const params = {
  organizationId: ORG, documentId: DOC, sourceExtractionId: SOURCE,
  authorityVersion: '2', publicationId: PUBLICATION,
  candidates: [{
    fact: { document_id: DOC, organization_id: ORG, field_key: 'rate',
      field_type: 'number' as const, value: 14.5, source: 'evidence_v1' },
    sourcePath: ['fields', 'typed_fields', 'rate'], evidenceRef: null,
  }],
};

describe('evidence-qualified normalization publication adapter', () => {
  it('preserves the complete candidate and stable publication request identity', async () => {
    const { admin, rpc } = client({ data: {
      generation_id: 'a2000000-0000-4000-8000-000000000005', inserted: true,
      authority_version: 2, output_digest_sha256: 'a'.repeat(64),
      generation_status: 'pending_evidence_review',
    } });
    const first = await publishSourceBoundNormalization(admin, params);
    const second = await publishSourceBoundNormalization(admin, params);
    expect(first).toEqual(second);
    expect(first.status).toBe('pending_evidence_review');
    expect(rpc.mock.calls[0][0]).toBe('promote_evidence_qualified_normalization');
    const args = rpc.mock.calls[0][1] as Record<string, unknown>;
    expect(args).toMatchObject({ p_organization_id: ORG, p_document_id: DOC,
      p_publication_id: PUBLICATION,
      p_candidates: [{ source_path: ['fields', 'typed_fields', 'rate'], evidence_ref: null,
        fact: expect.objectContaining({ field_key: 'rate', field_value_number: 14.5 }) }] });
    expect((rpc.mock.calls[1][1] as Record<string, unknown>).p_request_key)
      .toBe(args.p_request_key);
  });

  it('rejects a cross-document candidate before reaching the database', async () => {
    const { admin, rpc } = client({});
    await expect(publishSourceBoundNormalization(admin, { ...params,
      candidates: [{ ...params.candidates[0], fact: { ...params.candidates[0].fact,
        document_id: 'another-document' } }],
    })).rejects.toThrow(/target identity/);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('maps stale A1 refusal and rejects a false complete acknowledgement', async () => {
    const { admin } = client({ error: { code: '55000', message: 'source changed' } });
    await expect(publishSourceBoundNormalization(admin, params))
      .rejects.toBeInstanceOf(NormalizationAuthorityConflict);
    const bad = client({ data: { generation_id: 'g', inserted: true,
      authority_version: 2, output_digest_sha256: 'a'.repeat(64), generation_status: 'unknown' } });
    await expect(publishSourceBoundNormalization(bad.admin, params))
      .rejects.toThrow(/invalid acknowledgement/);
  });

  it('links an exact located form observation from the bound source artifact', async () => {
    const { admin, rpc } = client({ data: {
      generation_id: 'a2000000-0000-4000-8000-000000000005', inserted: true,
      authority_version: 2, output_digest_sha256: 'a'.repeat(64),
      generation_status: 'complete',
    } });
    await bindNormalizationToPublishedAuthority(admin, {
      organizationId: ORG, documentId: DOC, authorityVersion: '2',
      publicationId: PUBLICATION, sourceArtifactId: 'artifact-1',
      preferred: { id: SOURCE, data: {
        fields: { typed_fields: { contract_number: 'ABC123' } },
        extraction: { content_layers_v1: { pdf: { evidence: [{
          id: 'observation-1', kind: 'form_field', source_artifact_id: 'artifact-1',
          source_document_id: DOC, weak: false, value: 'ABC123',
          location: { page: 1, label: 'Contract Number' },
        }] } } },
      } },
    });
    const candidates = (rpc.mock.calls[0][1] as { p_candidates: Array<{ evidence_ref: string | null }> }).p_candidates;
    expect(candidates).toHaveLength(1);
    expect(candidates[0].evidence_ref).toBe('observation-1');
  });
});
