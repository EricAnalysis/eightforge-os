import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  NormalizationAuthorityConflict,
  NormalizationFailedGeneration,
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
    const { admin, rpc } = client({ error: { code: '55000', message: 'source changed' } });
    await expect(publishSourceBoundNormalization(admin, params))
      .rejects.toBeInstanceOf(NormalizationAuthorityConflict);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      'promote_evidence_qualified_normalization',
      'record_failed_evidence_qualified_normalization',
    ]);
    const bad = client({ data: { generation_id: 'g', inserted: true,
      authority_version: 2, output_digest_sha256: 'a'.repeat(64), generation_status: 'unknown' } });
    await expect(publishSourceBoundNormalization(bad.admin, params))
      .rejects.toThrow(/invalid acknowledgement/);
  });

  it('does not turn a changed replay conflict into a new failed attempt', async () => {
    const { admin, rpc } = client({ error: { code: '23505', message: 'changed A2 replay' } });
    await expect(publishSourceBoundNormalization(admin, params))
      .rejects.toThrow(/changed A2 replay/);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      'promote_evidence_qualified_normalization',
    ]);
  });

  it('uses a distinct, stable request for corrected candidates and an explicit retry', async () => {
    const { admin, rpc } = client({ data: {
      generation_id: 'a2000000-0000-4000-8000-000000000007', inserted: true,
      authority_version: 2, output_digest_sha256: 'a'.repeat(64),
      generation_status: 'complete',
    } });
    await publishSourceBoundNormalization(admin, params);
    await publishSourceBoundNormalization(admin, { ...params,
      candidates: [{ ...params.candidates[0], fact: { ...params.candidates[0].fact, value: 15 } }],
      retryOfGenerationId: 'a2000000-0000-4000-8000-000000000005',
    });
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      'promote_evidence_qualified_normalization', 'retry_evidence_qualified_normalization',
    ]);
    const first = rpc.mock.calls[0][1] as Record<string, unknown>;
    const retry = rpc.mock.calls[1][1] as Record<string, unknown>;
    expect(retry.p_request_key).not.toBe(first.p_request_key);
    expect(retry.p_previous_generation_id).toBe('a2000000-0000-4000-8000-000000000005');
  });

  it('records a failed attempt without replacing the original promotion error', async () => {
    const rpc = vi.fn((name: string) => ({ single: async () => name === 'promote_evidence_qualified_normalization'
      ? { data: null, error: { code: '22023', message: 'invalid candidate' } }
      : { data: null, error: { code: '55000', message: 'diagnostic refused' } },
    }));
    const admin = { rpc } as unknown as SupabaseClient;
    await expect(publishSourceBoundNormalization(admin, params))
      .rejects.toThrow('Normalized fact publication failed (22023): invalid candidate');
    expect(rpc).toHaveBeenCalledWith('record_failed_evidence_qualified_normalization',
      expect.objectContaining({ p_publication_id: PUBLICATION,
        p_failure_code: '22023', p_failure_reason: 'invalid candidate' }));
  });

  it('does not report a retained failed generation as publication success', async () => {
    const { admin } = client({ data: {
      generation_id: 'a2000000-0000-4000-8000-000000000005', inserted: false,
      authority_version: 2, output_digest_sha256: 'a'.repeat(64),
      generation_status: 'failed',
    } });
    await expect(publishSourceBoundNormalization(admin, params))
      .rejects.toMatchObject({ name: 'NormalizationFailedGeneration',
        generationId: 'a2000000-0000-4000-8000-000000000005',
      } satisfies Partial<NormalizationFailedGeneration>);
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

  it('binds a form observation only to the typed-field claim it names (P-2)', async () => {
    const { admin, rpc } = client({ data: {
      generation_id: 'a2000000-0000-4000-8000-000000000005', inserted: true,
      authority_version: 2, output_digest_sha256: 'a'.repeat(64),
      generation_status: 'pending_evidence_review',
    } });
    const observation = (id: string, label: string, value: string) => ({
      id, kind: 'form_field', source_artifact_id: 'artifact-1', source_document_id: DOC,
      weak: false, value, location: { page: 1, label } });
    await bindNormalizationToPublishedAuthority(admin, {
      organizationId: ORG, documentId: DOC, authorityVersion: '2',
      publicationId: PUBLICATION, sourceArtifactId: 'artifact-1',
      preferred: { id: SOURCE, data: {
        fields: { typed_fields: { expiration_date: '2025-12-31' }, detected_document_type: 'contract' },
        extraction: {
          evidence_v1: { structured_fields: { expiration_date: '2025-12-31', contractor_name: 'Acme' } },
          content_layers_v1: { pdf: { evidence: [
            observation('ob-exp', 'Expiration Date', '2025-12-31'),
            observation('ob-con', 'Contractor Name', 'Acme'),
            observation('ob-type', 'Document Type', 'contract'),
          ] } },
        },
      } },
    });
    const candidates = (rpc.mock.calls[0][1] as { p_candidates: Array<{
      source_path: string[]; evidence_ref: string | null }> }).p_candidates;
    const refs = Object.fromEntries(candidates.map((c) => [c.source_path.join('.'), c.evidence_ref]));
    expect(refs).toEqual({
      'fields.typed_fields.expiration_date': 'ob-exp',
      'extraction.evidence_v1.structured_fields.expiration_date': null,
      'extraction.evidence_v1.structured_fields.contractor_name': null,
    });
    // P-D: the classified document type is diagnostic, never an A2 candidate.
    expect(candidates.some((c) => c.source_path.join('.') === 'fields.detected_document_type')).toBe(false);
  });
});

describe('D1: form observations never mask a contract field claim span (20261117210000)', () => {
  const page = 'AGREEMENT. Effective Date: January 24, 2026. Contract Number: ABC123.';
  const quote = 'Effective Date: January 24, 2026';
  const start = page.indexOf(quote);
  const observation = (id: string, label: string, value: string) => ({
    id, kind: 'form_field', source_artifact_id: 'artifact-1', source_document_id: DOC,
    weak: false, value, location: { page: 1, label } });
  async function refsFor(withSpan: boolean, schemaType: string | undefined) {
    const { admin, rpc } = client({ data: {
      generation_id: 'a2000000-0000-4000-8000-000000000005', inserted: true,
      authority_version: 2, output_digest_sha256: 'a'.repeat(64), generation_status: 'pending_evidence_review',
    } });
    await bindNormalizationToPublishedAuthority(admin, {
      organizationId: ORG, documentId: DOC, authorityVersion: '2',
      publicationId: PUBLICATION, sourceArtifactId: 'artifact-1',
      preferred: { id: SOURCE, data: {
        fields: { typed_fields: { ...(schemaType ? { schema_type: schemaType } : {}),
          effective_date: 'January 24, 2026', contract_number: 'ABC123' } },
        extraction: {
          evidence_v1: {
            page_text: [{ page_number: 1, text: page, source_method: 'pdf_text' }],
            claim_spans: withSpan ? [{
              id: 'span-effective', source_path: ['fields', 'typed_fields', 'effective_date'],
              rule: 'd1.test@1', transform: 'verbatim', layer: 'evidence_v1.page_text', page: 1,
              start, end: start + quote.length, quote,
              capture_start: 'Effective Date: '.length, capture_end: quote.length,
            }] : [],
          },
          content_layers_v1: { pdf: { evidence: [
            observation('ob-effective', 'Effective Date', 'January 24, 2026'),
            observation('ob-number', 'Contract Number', 'ABC123'),
          ] } },
        },
      } },
    });
    const candidates = (rpc.mock.calls[0][1] as { p_candidates: Array<{
      source_path: string[]; evidence_ref: string | null }> }).p_candidates;
    return Object.fromEntries(candidates.map((c) => [c.source_path.join('.'), c.evidence_ref]));
  }

  it('a contract D1 field prefers its located claim span over a form observation', async () => {
    const refs = await refsFor(true, 'contract');
    expect(refs['fields.typed_fields.effective_date']).toBe('span-effective');
    // A non-D1 field keeps the form observation (unchanged behaviour).
    expect(refs['fields.typed_fields.contract_number']).toBe('ob-number');
  });

  it('without a span the form reference is kept, and the database withholds it', async () => {
    const refs = await refsFor(false, 'contract');
    expect(refs['fields.typed_fields.effective_date']).toBe('ob-effective');
  });

  it('outside a contract (no schema_type) the form preference is unchanged', async () => {
    const refs = await refsFor(true, undefined);
    expect(refs['fields.typed_fields.effective_date']).toBe('ob-effective');
  });
});
