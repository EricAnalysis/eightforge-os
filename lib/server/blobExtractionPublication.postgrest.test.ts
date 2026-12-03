/**
 * R1: A1 publication -> A2 normalized-fact binding, end to end against a
 * DISPOSABLE Supabase PostgreSQL + PostgREST stack, through the production
 * supabase-js client and the real publication adapter. Skipped unless
 * A2_FACT_BINDING_URL and A2_FACT_BINDING_JWT_SECRET point at that stack,
 * seeded with scripts/sql/seed-a2-fact-binding-regression.sql.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';

import { runBlobAuthorityBackfill } from '@/lib/extraction/persistence/blobAuthorityBackfill';
import {
  BlobExtractionAuthorityConflict,
  NormalizationBindingFailure,
  publishNewBlobExtraction,
  publishUpdatedBlobExtraction,
} from '@/lib/server/blobExtractionPublication';

const url = process.env.A2_FACT_BINDING_URL;
const secret = process.env.A2_FACT_BINDING_JWT_SECRET;
const ORG = 'a2fb0000-0000-4000-8000-000000000101';
const PROJECT = 'a2fb0000-0000-4000-8000-000000000201';
const FRESH = 'a2fb0000-0000-4000-8000-000000000301';
const LEGACY = 'a2fb0000-0000-4000-8000-000000000302';
const SOURCE_ARTIFACT = 'a2fb0000-0000-4000-8000-000000000501';
const LEGACY_SOURCE_ARTIFACT = 'a2fb0000-0000-4000-8000-000000000502';
const publishVerified = (admin: SupabaseClient, params: {
  documentId: string; organizationId: string; data: Record<string, unknown>;
}) => publishNewBlobExtraction(admin, { ...params,
  verifiedSource: { sourceArtifactId: params.documentId === LEGACY ? LEGACY_SOURCE_ARTIFACT : SOURCE_ARTIFACT,
    sourceSha256: 'a'.repeat(64), storageObjectVersion: 'synthetic-version-1' },
  requestId: randomUUID() });

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signed = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    ...claims, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${signed}.${createHmac('sha256', secret!).update(signed).digest('base64url')}`;
}
let service: SupabaseClient;

const blob = (ceiling: string | null, text = 'Contract text') => ({
  extraction: { text_preview: ceiling === null ? '' : text },
  fields: ceiling === null ? { detected_document_type: 'contract' } : { typed_fields: { contract_ceiling: ceiling } },
});

type Fact = { id: string; field_key: string; field_value_number: number | null; status: string;
  source_generation_id: string | null; source_extraction_id: string | null;
  source_authority_version: number | null };
async function facts(documentId: string): Promise<Fact[]> {
  const { data, error } = await service.from('document_extractions')
    .select('id, field_key, field_value_number, status, source_generation_id, source_extraction_id, source_authority_version')
    .eq('document_id', documentId).not('field_key', 'is', null).order('created_at').order('id');
  if (error) throw new Error(error.message);
  return data as Fact[];
}
const active = async (documentId: string) => (await facts(documentId)).filter((f) => f.status === 'active');
async function boundary(documentId: string) {
  const { data, error } = await service.rpc('read_blob_source_output_generation', {
    p_organization_id: ORG, p_document_id: documentId, p_owner: 'normalization' });
  if (error) throw new Error(error.message);
  return (data as Array<Record<string, unknown>>)[0];
}
async function protectedEvidence() {
  const runs = await service.from('project_validation_runs').select('*').eq('project_id', PROJECT);
  if (runs.error) throw new Error(runs.error.message);
  return runs.data;
}

describe.skipIf(!url || !secret)('R1 A1 publication binds A2 normalized facts (disposable PostgREST)', () => {
  let evidence: unknown;
  let a: string; let b: string;

  beforeAll(async () => {
    service = createClient('http://disposable.invalid', jwt({ role: 'service_role' }), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: (input, init) => fetch(String(input instanceof Request ? input.url : input)
        .replace('http://disposable.invalid/rest/v1', url!.replace(/\/$/, '')), init) },
    });
    evidence = await protectedEvidence();
  });

  it('source A: blob, authority v1 and its generation-bound facts publish together', async () => {
    const published = await publishVerified(service, { documentId: FRESH, organizationId: ORG,
      data: blob('100') });
    a = published.extraction.id;
    expect(published).toMatchObject({ authorityVersion: '1', preferredExtractionId: a });
    expect(await active(FRESH)).toEqual([expect.objectContaining({ field_key: 'contract_ceiling',
      field_value_number: 100, source_extraction_id: a, source_authority_version: 1,
      source_generation_id: published.normalization!.generationId })]);
    expect(await boundary(FRESH)).toMatchObject({ publication_status: 'complete',
      generation_id: published.normalization!.generationId, generation_authority_version: 1 });
  });

  it('usable B supersedes A facts only by committing its own generation; A history stays', async () => {
    const published = await publishVerified(service, { documentId: FRESH, organizationId: ORG,
      data: blob('250') });
    b = published.extraction.id;
    const all = await facts(FRESH);
    expect(all.filter((f) => f.status === 'superseded')).toEqual([expect.objectContaining({
      field_value_number: 100, source_extraction_id: a, source_authority_version: 1 })]);
    expect(await active(FRESH)).toEqual([expect.objectContaining({ field_value_number: 250,
      source_extraction_id: b, source_authority_version: 2 })]);
  });

  it('unusable C keeps B preferred: B facts rebind at v3, C-derived facts never become active', async () => {
    const published = await publishVerified(service, { documentId: FRESH, organizationId: ORG,
      data: blob(null) });
    expect(published).toMatchObject({ authorityVersion: '3', preferredExtractionId: b });
    expect(await active(FRESH)).toEqual([expect.objectContaining({ field_key: 'contract_ceiling',
      field_value_number: 250, source_extraction_id: b, source_authority_version: 3 })]);
    expect((await facts(FRESH)).some((f) => f.field_key === 'document_type')).toBe(false);
  });

  it('a diagnostics update of B advances authority and rebinds identical facts', async () => {
    const { data } = await service.from('document_extractions').select('data').eq('id', b).single();
    const before = data!.data as Record<string, unknown>;
    await publishUpdatedBlobExtraction(service, { documentId: FRESH, organizationId: ORG, extractionId: b,
      expectedData: before, data: { ...before, extraction: { ...(before.extraction as object),
        diagnostics: { inspection_snapshot_shape: 'canonical_shadow_assembly_v1' } } } });
    expect(await active(FRESH)).toEqual([expect.objectContaining({ field_value_number: 250,
      source_extraction_id: b, source_authority_version: 4 })]);
    expect(await boundary(FRESH)).toMatchObject({ publication_status: 'complete', authority_version: 4 });
  });

  it('a stale binding (newer publication won the race) fails visibly and leaves the newer facts current', async () => {
    let raced = false;
    const racing = {
      from: (table: string) => service.from(table),
      rpc: (name: string, args: Record<string, unknown>) => {
        if (name === 'promote_source_bound_normalized_facts' && !raced) {
          raced = true;
          return { single: async () => {
            await publishVerified(service, { documentId: FRESH, organizationId: ORG, data: blob('999') });
            return service.rpc(name, args).single();
          } };
        }
        return service.rpc(name, args);
      },
    } as unknown as SupabaseClient;
    const failure = await publishVerified(racing, { documentId: FRESH, organizationId: ORG,
      data: blob('500') }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(NormalizationBindingFailure);
    expect(failure).toMatchObject({ code: '55000', authorityVersion: '5' });
    expect(await active(FRESH)).toEqual([expect.objectContaining({ field_value_number: 999,
      source_authority_version: 6 })]);
    expect(await boundary(FRESH)).toMatchObject({ publication_status: 'complete', authority_version: 6 });
  });

  it('the legacy direct fact writer pattern is refused for the service role', async () => {
    const insert = await service.from('document_extractions').insert({ document_id: FRESH,
      organization_id: ORG, field_key: 'contract_ceiling', field_type: 'number',
      field_value_number: 1, status: 'active' });
    const supersede = await service.from('document_extractions').update({ status: 'superseded' })
      .eq('document_id', FRESH).eq('status', 'active').not('field_key', 'is', null);
    expect(insert.error?.code).toBe('42501');
    expect(supersede.error?.code).toBe('42501');
    expect(await active(FRESH)).toEqual([expect.objectContaining({ field_value_number: 999 })]);
  });

  it('legacy document: refused before backfill, then legacy facts superseded but preserved', async () => {
    const legacyBefore = await facts(LEGACY);
    expect(await boundary(LEGACY)).toMatchObject({ publication_status: 'uninitialized' });
    await expect(publishVerified(service, { documentId: LEGACY, organizationId: ORG,
      data: blob('80') })).rejects.toBeInstanceOf(BlobExtractionAuthorityConflict);
    expect(await facts(LEGACY)).toEqual(legacyBefore);

    const report = await runBlobAuthorityBackfill({
      async listDocuments(afterId) {
        return afterId ? [] : [{ id: LEGACY, organizationId: ORG }];
      },
      async listCandidates(document, offset, limit) {
        const { data, error } = await service.from('document_extractions').select('id, created_at, data')
          .eq('document_id', document.id).eq('organization_id', document.organizationId)
          .is('field_key', null).order('created_at', { ascending: false }).order('id', { ascending: false })
          .range(offset, offset + limit - 1);
        if (error) throw new Error(error.message);
        return data as Array<{ id: string; created_at: string; data: Record<string, unknown> | null }>;
      },
      async publish({ document, orderedCandidateIds, preferredExtractionId }) {
        const { data, error } = await service.rpc('backfill_blob_extraction_authority', {
          p_document_id: document.id, p_organization_id: document.organizationId,
          p_expected_candidate_ids: orderedCandidateIds, p_preferred_extraction_id: preferredExtractionId });
        if (error) throw new Error(error.message);
        return { changed: (Array.isArray(data) ? data[0] : data).changed as boolean };
      },
    });
    expect(report).toMatchObject({ documents: 1, changed: 1 });
    // Backfill records authority only; legacy facts stay active and unverified until republication.
    expect(await facts(LEGACY)).toEqual(legacyBefore);
    expect(await boundary(LEGACY)).toMatchObject({ publication_status: 'legacy_unverified' });

    await publishVerified(service, { documentId: LEGACY, organizationId: ORG, data: blob('80') });
    const after = await facts(LEGACY);
    for (const legacy of legacyBefore) {
      expect(after.find((f) => f.id === legacy.id)).toEqual({ ...legacy, status: 'superseded' });
    }
    expect(await active(LEGACY)).toEqual([expect.objectContaining({ field_key: 'contract_ceiling',
      field_value_number: 80, source_authority_version: 2 })]);
  });

  it('validation evidence is untouched by fact publication', async () => {
    expect(await protectedEvidence()).toEqual(evidence);
  });
});
