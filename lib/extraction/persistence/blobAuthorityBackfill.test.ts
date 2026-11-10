import { describe, expect, it } from 'vitest';

import {
  runBlobAuthorityBackfill,
  type BlobAuthorityBackfillCandidate,
  type BlobAuthorityBackfillDocument,
  type BlobAuthorityBackfillStore,
} from './blobAuthorityBackfill';

const document = (id: string): BlobAuthorityBackfillDocument => ({ id, organizationId: 'org' });
const candidate = (id: string, usable: boolean): BlobAuthorityBackfillCandidate => ({
  id,
  created_at: '2026-11-08T00:00:00Z',
  data: usable ? { extraction: { text_preview: id } } : { fields: { detected_document_type: 'contract' } },
});

function fixture(rows: Map<string, BlobAuthorityBackfillCandidate[]>) {
  const published = new Map<string, string | null>();
  const seen: Array<{ documentId: string; ids: string[]; preferred: string | null }> = [];
  const docs = [...rows.keys()].sort().map(document);
  const store: BlobAuthorityBackfillStore = {
    async listDocuments(afterId, limit) {
      return docs.filter(item => afterId === null || item.id > afterId).slice(0, limit);
    },
    async listCandidates(item, offset, limit) {
      return (rows.get(item.id) ?? []).slice(offset, offset + limit);
    },
    async publish({ document: item, orderedCandidateIds, preferredExtractionId }) {
      const currentIds = (rows.get(item.id) ?? []).map(row => row.id);
      if (JSON.stringify(currentIds) !== JSON.stringify(orderedCandidateIds)) {
        throw new Error('stale candidate set');
      }
      seen.push({ documentId: item.id, ids: orderedCandidateIds, preferred: preferredExtractionId });
      if (published.has(item.id)) {
        if (published.get(item.id) !== preferredExtractionId) throw new Error('existing authority conflict');
        return { changed: false };
      }
      published.set(item.id, preferredExtractionId);
      return { changed: true };
    },
  };
  return { store, published, seen };
}

describe('blob authority backfill', () => {
  it('uses the full ordered candidate set, the usable preference, and the null fallback', async () => {
    const f = fixture(new Map([
      ['a', [candidate('b-new-unusable', false), candidate('a-usable', true)]],
      ['b', [candidate('only-unusable', false)]],
      ['c', []],
    ]));
    expect(await runBlobAuthorityBackfill(f.store, 2)).toEqual({ documents: 3, changed: 3, unchanged: 0 });
    expect(f.seen).toEqual([
      { documentId: 'a', ids: ['b-new-unusable', 'a-usable'], preferred: 'a-usable' },
      { documentId: 'b', ids: ['only-unusable'], preferred: 'only-unusable' },
      { documentId: 'c', ids: [], preferred: null },
    ]);
    expect(await runBlobAuthorityBackfill(f.store, 2)).toEqual({ documents: 3, changed: 0, unchanged: 3 });
  });

  it('fails closed if extraction changes during candidate pagination', async () => {
    const fRows = new Map([['a', [candidate('b', false), candidate('a', true)]]]);
    const racing = fixture(fRows);
    const raceStore: BlobAuthorityBackfillStore = {
      ...racing.store,
      async publish(input) {
        fRows.set(input.document.id, [candidate('c', true), ...fRows.get(input.document.id)!]);
        return racing.store.publish(input);
      },
    };
    await expect(runBlobAuthorityBackfill(raceStore, 1)).rejects.toThrow('stale candidate set');
    expect(racing.published.size).toBe(0);
  });

  it('reads all pages when the Data API caps results below the requested page size', async () => {
    const f = fixture(new Map([
      ['a', [candidate('new-unusable', false), candidate('old-usable', true)]],
      ['b', []],
    ]));
    const capped: BlobAuthorityBackfillStore = {
      ...f.store,
      listDocuments: (afterId) => f.store.listDocuments(afterId, 1),
      listCandidates: (item, offset) => f.store.listCandidates(item, offset, 1),
    };
    expect(await runBlobAuthorityBackfill(capped, 2)).toEqual({ documents: 2, changed: 2, unchanged: 0 });
    expect(f.seen[0]).toEqual({ documentId: 'a', ids: ['new-unusable', 'old-usable'], preferred: 'old-usable' });
  });
});
