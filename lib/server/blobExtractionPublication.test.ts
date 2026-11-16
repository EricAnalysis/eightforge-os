import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { BlobExtractionAuthorityConflict, NormalizationBindingFailure, publishNewBlobExtraction, publishProcessedBlobExtraction, publishUpdatedBlobExtraction, replaceShadowLegacyFacts } from './blobExtractionPublication';

type Row = { id: string; created_at: string | null; data: Record<string, unknown> };

function setup(rows: Row[], reservation: Record<string, unknown>, publication?: Record<string, unknown>, publicationError?: { code: string; message: string }, responseCap?: number) {
  const range = vi.fn(async (from: number, to: number) => ({
    data: rows.slice(from, Math.min(to + 1, from + (responseCap ?? rows.length + 1))), error: null,
  }));
  const query = {
    select: vi.fn(), eq: vi.fn(), is: vi.fn(), order: vi.fn(), range,
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.is.mockReturnValue(query);
  query.order.mockReturnValue(query);
  // These adapter tests exercise the authoritative path under its explicit mode.
  const rpc = vi.fn((name: string, args?: Record<string, unknown>) => name === 'read_canonical_authority_mode'
    ? Object.assign(Promise.resolve({ data: 'authoritative', error: null }), { single: undefined, maybeSingle: undefined })
    : ({
    maybeSingle: async () => ({ data: null as Record<string, unknown> | null, error: null }),
    single: async () => name === 'promote_evidence_qualified_normalization'
      ? { data: { generation_id: `generation-${BigInt(String(reservation.authority_version)) + BigInt(1)}`, inserted: true,
        authority_version: String(BigInt(String(reservation.authority_version)) + BigInt(1)),
        output_digest_sha256: 'f'.repeat(64), generation_status: 'pending_evidence_review' }, error: null }
      : name === 'reserve_blob_extraction_publication'
      ? { data: reservation, error: null }
      : publicationError ? { data: null, error: publicationError } : { data: {
        extraction_id: reservation.candidate_id,
        preferred_extraction_id: reservation.candidate_id,
        authority_version: Number(reservation.authority_version) + 1,
        created_at: reservation.candidate_created_at,
        ...publication,
        publication_id: 'publication-1', source_artifact_id: 'artifact-1', replayed: false,
        preferred_payload_snapshot: publication?.preferred_payload_snapshot
          ?? rows.find(row => row.id === (publication?.preferred_extraction_id ?? reservation.candidate_id))?.data
          ?? bData,
        extraction_payload_snapshot: bData,
      }, error: null },
  }));
  const admin = { from: vi.fn(() => query), rpc } as unknown as SupabaseClient;
  return { admin, rpc, range, query };
}

const a: Row = {
  id: 'a', created_at: '2026-11-08T12:00:00Z',
  data: { extraction: { text_preview: 'Contract text' } },
};
const bData = { fields: { detected_document_type: 'contract' }, extraction: { text_preview: '' } };
const verifiedSource = { sourceArtifactId: 'artifact-1', sourceSha256: 'a'.repeat(64),
  storageObjectVersion: 'storage-version-1' };
let requestSequence = 0;
function publishVerified(admin: SupabaseClient, params: { documentId: string; organizationId: string;
  data: Record<string, unknown> }) {
  return publishNewBlobExtraction(admin, { ...params, verifiedSource,
    requestId: `test-request-${++requestSequence}` });
}

describe('blob extraction publication adapter', () => {
  it('refuses a missing verified source before reserving authority', async () => {
    const rpc = vi.fn();
    const admin = { rpc } as unknown as SupabaseClient;
    await expect(publishNewBlobExtraction(admin, {
      documentId: 'doc', organizationId: 'org', data: bData,
      verifiedSource: undefined as unknown as typeof verifiedSource,
      requestId: 'request-1',
    })).rejects.toThrow(/Verified source/);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('sends complete ordered identities while selecting older usable evidence', async () => {
    const reserved = {
      reservation_id: 'reservation', candidate_id: 'b',
      candidate_created_at: '2026-11-08T12:01:00Z',
      authority_version: '4', candidate_rank: 0,
    };
    const { admin, rpc, query } = setup([a], reserved, {
      extraction_id: 'b', preferred_extraction_id: 'a', authority_version: 5,
      created_at: reserved.candidate_created_at,
    });
    const result = await publishVerified(admin, {
      documentId: 'doc', organizationId: 'org', data: bData,
    });
    expect(result).toMatchObject({ preferredExtractionId: 'a', authorityVersion: '5' });
    expect(query.order).toHaveBeenNthCalledWith(1, 'created_at', { ascending: false, nullsFirst: true });
    expect(query.order).toHaveBeenNthCalledWith(2, 'id', { ascending: false });
    expect(rpc).toHaveBeenCalledWith('publish_verified_blob_extraction_reservation', expect.objectContaining({
      p_reservation_id: 'reservation', p_expected_version: '4',
      p_candidate_ids: ['b', 'a'], p_preferred_extraction_id: 'a',
    }));
  });

  it('publishes the newest unusable blob as the only available candidate', async () => {
    const reserved = {
      reservation_id: 'reservation', candidate_id: 'b',
      candidate_created_at: '2026-11-08T12:01:00Z',
      authority_version: 0, candidate_rank: 0,
    };
    const { admin, rpc } = setup([], reserved);
    await publishVerified(admin, { documentId: 'doc', organizationId: 'org', data: bData });
    expect(rpc).toHaveBeenCalledWith('publish_verified_blob_extraction_reservation',
      expect.objectContaining({ p_candidate_ids: ['b'], p_preferred_extraction_id: 'b' }));
  });

  it('reads every candidate when the Data API caps each page below the requested range', async () => {
    const prior = [
      a,
      { id: 'c', created_at: '2026-11-08T11:00:00Z', data: bData },
      { id: 'd', created_at: '2026-11-08T10:00:00Z', data: bData },
    ];
    const reserved = {
      reservation_id: 'reservation', candidate_id: 'b',
      candidate_created_at: '2026-11-08T12:01:00Z',
      authority_version: 3, candidate_rank: 0,
    };
    const { admin, rpc, range } = setup(prior, reserved, {
      extraction_id: 'b', preferred_extraction_id: 'a', authority_version: 4,
      created_at: reserved.candidate_created_at,
    }, undefined, 1);
    await publishVerified(admin, { documentId: 'doc', organizationId: 'org', data: bData });
    expect(range).toHaveBeenCalledTimes(4);
    expect(rpc).toHaveBeenCalledWith('publish_verified_blob_extraction_reservation',
      expect.objectContaining({ p_candidate_ids: ['b', 'a', 'c', 'd'] }));
  });

  it('passes the exact old JSON for update CAS and does not retry a conflict', async () => {
    const reserved = {
      reservation_id: 'reservation', candidate_id: 'a',
      candidate_created_at: a.created_at, authority_version: 2, candidate_rank: 0,
    };
    const { admin, rpc } = setup([a], reserved, undefined, { code: '55000', message: 'stale extraction JSON' });
    const next = { extraction: { text_preview: 'Contract text', diagnostics: { checked: true } } };
    await expect(publishUpdatedBlobExtraction(admin, {
      documentId: 'doc', organizationId: 'org', extractionId: 'a',
      expectedData: a.data, data: next,
    })).rejects.toThrow('stale extraction JSON');
    expect(rpc).toHaveBeenCalledWith('reserve_blob_extraction_publication',
      expect.objectContaining({ p_target_extraction_id: 'a', p_expected_target_data: a.data }));
    expect(rpc.mock.calls.filter(([name]) => name !== 'read_canonical_authority_mode')).toHaveLength(3);
  });

  it('replays a committed diagnostic update without reserving against stale base JSON', async () => {
    const reserved = { reservation_id: 'r', candidate_id: 'a', candidate_created_at: a.created_at,
      authority_version: 2, candidate_rank: 0 };
    const { admin, rpc } = setup([a], reserved);
    const base = rpc.getMockImplementation()!;
    rpc.mockImplementation((name: string, args?: Record<string, unknown>) =>
      name === 'read_verified_blob_publication_replay'
        ? { single: async () => ({ data: {} as Record<string, unknown>, error: null }), maybeSingle: async () => ({ data: {
          extraction_id: 'a', preferred_extraction_id: 'a', authority_version: 3,
          created_at: a.created_at, publication_id: 'publication-1', source_artifact_id: 'artifact-1',
          preferred_payload_snapshot: a.data, extraction_payload_snapshot: a.data,
        }, error: null }) }
        : base(name, args));
    await expect(publishUpdatedBlobExtraction(admin, {
      documentId: 'doc', organizationId: 'org', extractionId: 'a',
      expectedData: a.data, data: a.data, requestId: 'same-request',
    })).resolves.toBeUndefined();
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      'read_canonical_authority_mode',
      'read_verified_blob_publication_replay', 'promote_evidence_qualified_normalization',
    ]);
  });

  it('exposes deliberate authority refusal without retrying the publication', async () => {
    const reserved = {
      reservation_id: 'reservation', candidate_id: 'b',
      candidate_created_at: '2026-11-08T12:01:00Z', authority_version: 1, candidate_rank: 0,
    };
    const { admin, rpc } = setup([], reserved, undefined,
      { code: '55000', message: 'stale blob authority version' });
    await expect(publishVerified(admin, {
      documentId: 'doc', organizationId: 'org', data: bData,
    })).rejects.toMatchObject({
      name: 'BlobExtractionAuthorityConflict', code: '55000', stage: 'publish',
    } satisfies Partial<BlobExtractionAuthorityConflict>);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('exposes a reserve-stage authority refusal without reading or retrying', async () => {
    const rpc = vi.fn(() => ({
      single: async () => ({ data: null, error: { code: '55000', message: 'blob update base is stale' } }),
    }));
    const from = vi.fn();
    const admin = { rpc, from } as unknown as SupabaseClient;
    await expect(publishVerified(admin, {
      documentId: 'doc', organizationId: 'org', data: bData,
    })).rejects.toMatchObject({
      name: 'BlobExtractionAuthorityConflict', code: '55000', stage: 'reserve',
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(from).not.toHaveBeenCalled();
  });

  it('does not misclassify a genuine serialization failure as an authority refusal', async () => {
    const reserved = {
      reservation_id: 'reservation', candidate_id: 'b',
      candidate_created_at: '2026-11-08T12:01:00Z', authority_version: 1, candidate_rank: 0,
    };
    const { admin, rpc } = setup([], reserved, undefined,
      { code: '40001', message: 'could not serialize access' });
    await expect(publishVerified(admin, {
      documentId: 'doc', organizationId: 'org', data: bData,
    })).rejects.not.toBeInstanceOf(BlobExtractionAuthorityConflict);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('preserves large authority versions and nullable historical timestamps', async () => {
    const historical = { ...a, created_at: null };
    const reserved = {
      reservation_id: 'reservation', candidate_id: 'a',
      candidate_created_at: null,
      authority_version: '9007199254740993', candidate_rank: 0,
    };
    const { admin, rpc } = setup([historical], reserved, {
      extraction_id: 'a', preferred_extraction_id: 'a',
      authority_version: '9007199254740994', created_at: null,
    });
    await expect(publishUpdatedBlobExtraction(admin, {
      documentId: 'doc', organizationId: 'org', extractionId: 'a',
      expectedData: a.data, data: a.data,
    })).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith('publish_verified_blob_extraction_reservation',
      expect.objectContaining({ p_expected_version: '9007199254740993', p_candidate_ids: ['a'] }));
  });
});

describe('A2 normalization binding at every A1 publication', () => {
  const usable: Row = { id: 'a', created_at: '2026-11-08T12:00:00Z',
    data: { extraction: { text_preview: 'Contract text' }, fields: { typed_fields: { contract_ceiling: '100' } } } };
  const promoteCall = (rpc: ReturnType<typeof setup>['rpc']) =>
    rpc.mock.calls.find(([name]) => name === 'promote_evidence_qualified_normalization')?.[1] as
      Record<string, unknown> | undefined;

  it('binds facts derived from the published preferred blob at exactly the published version', async () => {
    const reserved = { reservation_id: 'r', candidate_id: 'c', candidate_created_at: '2026-11-08T12:02:00Z',
      authority_version: '6', candidate_rank: 0 };
    const cData = { extraction: { text_preview: 'Newer contract text' }, fields: { typed_fields: { contract_ceiling: '250' } } };
    const { admin, rpc } = setup([usable], reserved, { preferred_payload_snapshot: cData });
    const result = await publishVerified(admin, { documentId: 'doc', organizationId: 'org', data: cData });
    expect(result.normalization).toMatchObject({ generationId: 'generation-7', authorityVersion: '7' });
    const args = promoteCall(rpc)!;
    expect(args).toMatchObject({ p_organization_id: 'org', p_document_id: 'doc',
      p_publication_id: 'publication-1' });
    expect(args.p_candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ fact: expect.objectContaining({
        field_key: 'contract_ceiling', field_value_number: 250,
      }) })]));
    const publishOrder = rpc.mock.calls.findIndex(([name]) => name === 'publish_verified_blob_extraction_reservation');
    const promoteOrder = rpc.mock.calls.findIndex(([name]) => name === 'promote_evidence_qualified_normalization');
    expect(promoteOrder).toBeGreaterThan(publishOrder);
  });

  it('rebinds the still-preferred blob facts when a newer unusable blob is published', async () => {
    const reserved = { reservation_id: 'r', candidate_id: 'b', candidate_created_at: '2026-11-08T12:01:00Z',
      authority_version: '4', candidate_rank: 0 };
    const { admin, rpc } = setup([usable], reserved, { extraction_id: 'b', preferred_extraction_id: 'a',
      authority_version: 5, created_at: reserved.candidate_created_at });
    await publishVerified(admin, { documentId: 'doc', organizationId: 'org', data: bData });
    const args = promoteCall(rpc)!;
    expect(args).toMatchObject({ p_publication_id: 'publication-1' });
    expect((args.p_candidates as Array<{ fact: { field_key: string } }>).map((f) => f.fact.field_key)).toContain('contract_ceiling');
    expect((args.p_candidates as Array<{ fact: { field_key: string } }>).map((f) => f.fact.field_key)).not.toContain('document_type');
  });

  it('binds to A1 fallback preferred blob when the only candidate is unusable', async () => {
    const reserved = { reservation_id: 'r', candidate_id: 'b', candidate_created_at: null,
      authority_version: '0', candidate_rank: 0 };
    const { admin, rpc } = setup([], reserved, { extraction_id: 'b', preferred_extraction_id: 'b',
      authority_version: 1, created_at: null });
    const result = await publishVerified(admin, { documentId: 'doc', organizationId: 'org', data: bData });
    expect(result.normalization).toMatchObject({ authorityVersion: '1' });
    expect(promoteCall(rpc)).toMatchObject({ p_publication_id: 'publication-1' });
  });

  it('reports a committed publication whose facts did not bind as a typed failure, never success', async () => {
    const reserved = { reservation_id: 'r', candidate_id: 'a', candidate_created_at: usable.created_at,
      authority_version: '2', candidate_rank: 0 };
    const { admin, rpc } = setup([], reserved);
    const base = rpc.getMockImplementation()!;
    rpc.mockImplementation((name: string, args?: Record<string, unknown>) => name === 'promote_evidence_qualified_normalization'
      ? { maybeSingle: async () => ({ data: null, error: null }),
        single: async () => ({ data: null, error: { code: '55000', message: 'stale normalized fact source authority' } }) }
      : base(name, args));
    const failure = await publishVerified(admin, { documentId: 'doc', organizationId: 'org',
      data: usable.data }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(NormalizationBindingFailure);
    expect(failure).toMatchObject({ code: '55000', extractionId: 'a', authorityVersion: '3' });
    expect(rpc.mock.calls.filter(([name]) => name === 'promote_evidence_qualified_normalization')).toHaveLength(1);
  });
});

describe('FLAG-OFF shadow routing', () => {
  function shadowAdmin(mode: unknown, ack: Record<string, unknown> = {}) {
    const rpc = vi.fn((name: string, _args?: Record<string, unknown>) => {
      if (name === 'read_canonical_authority_mode') return Promise.resolve({ data: mode, error: null });
      if (name === 'replace_shadow_legacy_facts') return Promise.resolve({ data: 3, error: null });
      if (name === 'update_shadow_blob_extraction') return Promise.resolve({ data: null, error: null });
      return { single: async () => ({ data: { extraction_id: 'blob-1', created_at: '2026-11-16T00:00:00Z',
        replayed: false, facts_replaced: 2, shadow_generation_id: 'shadow-gen',
        shadow_status: 'pending_evidence_review', ...ack }, error: null }) };
    });
    const from = vi.fn();
    return { admin: { rpc, from } as unknown as SupabaseClient, rpc, from };
  }
  const stored = { fields: { typed_fields: { vendor_name: 'Acme' } } };
  const full = { fields: { typed_fields: { vendor_name: 'Acme', contract_number: 'C-1' } } };

  it('writes the existing production blob and facts and never reaches A1 in shadow mode', async () => {
    const { admin, rpc, from } = shadowAdmin('shadow');
    const result = await publishProcessedBlobExtraction(admin, {
      documentId: 'doc', organizationId: 'org', requestId: 'job-1', data: stored,
      legacyFactPayload: full, verifiedSource: null,
      unverifiedSource: { code: 'storage_version_unavailable', safeMessage: 'no version' },
    });
    expect(result).toMatchObject({ mode: 'shadow', extraction: { id: 'blob-1' }, factsReplaced: 2 });
    expect(rpc.mock.calls.map(([name]) => name))
      .toEqual(['read_canonical_authority_mode', 'publish_shadow_blob_extraction']);
    expect(from).not.toHaveBeenCalled();
    const args = rpc.mock.calls[1][1] as Record<string, unknown>;
    // Legacy facts come from the payload the existing writer normalized; the
    // diagnostic candidates come from the stored payload.
    expect((args.p_legacy_facts as Array<{ field_key: string }>).map((f) => f.field_key).sort())
      .toEqual(['contract_number', 'vendor_name']);
    expect((args.p_candidates as Array<{ source_path: string[] }>).map((c) => c.source_path.join('.')))
      .toEqual(['fields.typed_fields.vendor_name']);
    expect(args).toMatchObject({ p_replace_facts: true, p_source_artifact_id: null, p_request_id: 'job-1' });
  });

  it('writes a blob only for the job route shape', async () => {
    const { admin, rpc } = shadowAdmin('shadow', { facts_replaced: 0 });
    await publishProcessedBlobExtraction(admin, {
      documentId: 'doc', organizationId: 'org', requestId: 'job-2', data: stored,
      legacyFactPayload: null, verifiedSource,
    });
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_replace_facts: false, p_legacy_facts: [],
      p_source_artifact_id: 'artifact-1' });
  });

  it('fails closed when the database mode is missing or unknown', async () => {
    for (const mode of [null, 'active', undefined]) {
      const { admin, rpc } = shadowAdmin(mode);
      await expect(publishProcessedBlobExtraction(admin, {
        documentId: 'doc', organizationId: 'org', requestId: 'job-3', data: stored,
        legacyFactPayload: full, verifiedSource,
      })).rejects.toThrow(/mode is unavailable/);
      expect(rpc).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps the authoritative refusal of an unverified source', async () => {
    const { admin, rpc } = shadowAdmin('authoritative');
    rpc.mockImplementation(((name: string) => name === 'read_canonical_authority_mode'
      ? Promise.resolve({ data: 'authoritative', error: null })
      : Promise.resolve({ data: 'candidate-1', error: null })) as never);
    await expect(publishProcessedBlobExtraction(admin, {
      documentId: 'doc', organizationId: 'org', requestId: 'job-4', data: stored,
      legacyFactPayload: full, verifiedSource: null,
      unverifiedSource: { code: 'storage_version_unavailable', safeMessage: 'no version' },
    })).rejects.toThrow(/source identity is unavailable/);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['read_canonical_authority_mode',
      'preserve_unbound_extraction_candidate']);
  });

  it('routes diagnostics updates and facts-only replacement to the shadow writers', async () => {
    const { admin, rpc } = shadowAdmin('shadow');
    await publishUpdatedBlobExtraction(admin, { documentId: 'doc', organizationId: 'org',
      extractionId: 'blob-1', expectedData: stored, data: full });
    expect(rpc.mock.calls[1][0]).toBe('update_shadow_blob_extraction');
    await expect(replaceShadowLegacyFacts(admin, { documentId: 'doc', organizationId: 'org',
      legacyFactPayload: full })).resolves.toBe(3);
    const { admin: authoritative } = shadowAdmin('authoritative');
    await expect(replaceShadowLegacyFacts(authoritative, { documentId: 'doc', organizationId: 'org',
      legacyFactPayload: full })).resolves.toBeNull();
  });
});
