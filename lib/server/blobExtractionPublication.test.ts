import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { BlobExtractionAuthorityConflict, publishNewBlobExtraction, publishUpdatedBlobExtraction } from './blobExtractionPublication';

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
  const rpc = vi.fn((name: string) => ({
    single: async () => name === 'reserve_blob_extraction_publication'
      ? { data: reservation, error: null }
      : publicationError ? { data: null, error: publicationError } : { data: publication ?? {
        extraction_id: reservation.candidate_id,
        preferred_extraction_id: reservation.candidate_id,
        authority_version: Number(reservation.authority_version) + 1,
        created_at: reservation.candidate_created_at,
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

describe('blob extraction publication adapter', () => {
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
    const result = await publishNewBlobExtraction(admin, {
      documentId: 'doc', organizationId: 'org', data: bData,
    });
    expect(result).toMatchObject({ preferredExtractionId: 'a', authorityVersion: '5' });
    expect(query.order).toHaveBeenNthCalledWith(1, 'created_at', { ascending: false, nullsFirst: true });
    expect(query.order).toHaveBeenNthCalledWith(2, 'id', { ascending: false });
    expect(rpc).toHaveBeenCalledWith('publish_blob_extraction_reservation', {
      p_reservation_id: 'reservation', p_expected_version: '4',
      p_candidate_ids: ['b', 'a'], p_preferred_extraction_id: 'a',
    });
  });

  it('publishes the newest unusable blob as the only available candidate', async () => {
    const reserved = {
      reservation_id: 'reservation', candidate_id: 'b',
      candidate_created_at: '2026-11-08T12:01:00Z',
      authority_version: 0, candidate_rank: 0,
    };
    const { admin, rpc } = setup([], reserved);
    await publishNewBlobExtraction(admin, { documentId: 'doc', organizationId: 'org', data: bData });
    expect(rpc).toHaveBeenCalledWith('publish_blob_extraction_reservation',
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
    await publishNewBlobExtraction(admin, { documentId: 'doc', organizationId: 'org', data: bData });
    expect(range).toHaveBeenCalledTimes(4);
    expect(rpc).toHaveBeenCalledWith('publish_blob_extraction_reservation',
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
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('exposes deliberate authority refusal without retrying the publication', async () => {
    const reserved = {
      reservation_id: 'reservation', candidate_id: 'b',
      candidate_created_at: '2026-11-08T12:01:00Z', authority_version: 1, candidate_rank: 0,
    };
    const { admin, rpc } = setup([], reserved, undefined,
      { code: '55000', message: 'stale blob authority version' });
    await expect(publishNewBlobExtraction(admin, {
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
    await expect(publishNewBlobExtraction(admin, {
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
    await expect(publishNewBlobExtraction(admin, {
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
    expect(rpc).toHaveBeenCalledWith('publish_blob_extraction_reservation',
      expect.objectContaining({ p_expected_version: '9007199254740993', p_candidate_ids: ['a'] }));
  });
});
