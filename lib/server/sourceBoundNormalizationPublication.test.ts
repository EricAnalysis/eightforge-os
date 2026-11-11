import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  NormalizationAuthorityConflict,
  publishSourceBoundNormalization,
} from '@/lib/server/sourceBoundNormalizationPublication';

const ORG = 'a2000000-0000-4000-8000-000000000001';
const DOC = 'a2000000-0000-4000-8000-000000000003';
const SOURCE = 'a2000000-0000-4000-8000-000000000004';

function client(result: { data?: unknown; error?: { code?: string; message: string } | null }) {
  const single = vi.fn(async () => ({ data: result.data ?? null, error: result.error ?? null }));
  const rpc = vi.fn((_name: string, _args: Record<string, unknown>) => ({ single }));
  return { admin: { rpc } as unknown as SupabaseClient, rpc };
}

describe('source-bound normalization publication adapter', () => {
  it('uses the existing fact-row serializer and stable source-version request identity', async () => {
    const { admin, rpc } = client({ data: {
      generation_id: 'a2000000-0000-4000-8000-000000000005', inserted: true,
      authority_version: 2, output_digest_sha256: 'a'.repeat(64),
    } });
    const params = {
      organizationId: ORG, documentId: DOC, sourceExtractionId: SOURCE,
      authorityVersion: '2',
      facts: [{ document_id: DOC, organization_id: ORG, field_key: 'rate',
        field_type: 'number' as const, value: 14.5, source: 'evidence_v1' }],
    };
    const first = await publishSourceBoundNormalization(admin, params);
    const second = await publishSourceBoundNormalization(admin, params);
    expect(first).toEqual(second);
    expect(first.authorityVersion).toBe('2');
    expect(rpc.mock.calls[0][0]).toBe('promote_source_bound_normalized_facts');
    const args = rpc.mock.calls[0][1] as Record<string, unknown>;
    expect(args).toMatchObject({
      p_organization_id: ORG, p_document_id: DOC,
      p_source_extraction_id: SOURCE, p_authority_version: '2',
      p_facts: [expect.objectContaining({ field_key: 'rate', field_value_number: 14.5,
        source: 'evidence_v1' })],
    });
    expect((rpc.mock.calls[1][1] as Record<string, unknown>).p_request_key)
      .toBe(args.p_request_key);
  });

  it('rejects a cross-document fact before reaching the database', async () => {
    const { admin, rpc } = client({});
    await expect(publishSourceBoundNormalization(admin, {
      organizationId: ORG, documentId: DOC, sourceExtractionId: SOURCE,
      authorityVersion: '1',
      facts: [{ document_id: 'another-document', field_key: 'rate',
        field_type: 'number', value: 14.5 }],
    })).rejects.toThrow(/target identity/);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('branches on provider SQLSTATE rather than HTTP status', async () => {
    const { admin } = client({ error: { code: '55000', message: 'source changed' } });
    await expect(publishSourceBoundNormalization(admin, {
      organizationId: ORG, documentId: DOC, sourceExtractionId: SOURCE,
      authorityVersion: '1', facts: [],
    })).rejects.toBeInstanceOf(NormalizationAuthorityConflict);
  });

  it('rejects invalid acknowledgement versions', async () => {
    const { admin } = client({ data: {
      generation_id: 'a2000000-0000-4000-8000-000000000005', inserted: true,
      authority_version: 3, output_digest_sha256: 'a'.repeat(64),
    } });
    await expect(publishSourceBoundNormalization(admin, {
      organizationId: ORG, documentId: DOC, sourceExtractionId: SOURCE,
      authorityVersion: '2', facts: [],
    })).rejects.toThrow(/acknowledgement differs/);
  });
});
