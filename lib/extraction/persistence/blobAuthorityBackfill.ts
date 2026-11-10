import { pickPreferredExtractionBlob } from '@/lib/blobExtractionSelection';

export type BlobAuthorityBackfillDocument = Readonly<{
  id: string;
  organizationId: string;
}>;

export type BlobAuthorityBackfillCandidate = Readonly<{
  id: string;
  created_at: string;
  data: Record<string, unknown> | null;
}>;

/**
 * The adapter must return each page in database order: created_at DESC, id DESC.
 * The RPC rechecks the complete ordered ID set while holding the document lock.
 */
export type BlobAuthorityBackfillStore = Readonly<{
  listDocuments(afterId: string | null, limit: number): Promise<BlobAuthorityBackfillDocument[]>;
  listCandidates(document: BlobAuthorityBackfillDocument, offset: number, limit: number): Promise<BlobAuthorityBackfillCandidate[]>;
  publish(input: {
    document: BlobAuthorityBackfillDocument;
    orderedCandidateIds: string[];
    preferredExtractionId: string | null;
  }): Promise<{ changed: boolean }>;
}>;

export async function runBlobAuthorityBackfill(
  store: BlobAuthorityBackfillStore,
  pageSize = 500,
): Promise<{ documents: number; changed: number; unchanged: number }> {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) {
    throw new Error('Backfill page size must be between 1 and 500.');
  }
  let afterId: string | null = null;
  let documents = 0;
  let changed = 0;
  let unchanged = 0;

  while (true) {
    const page = await store.listDocuments(afterId, pageSize);
    if (page.length > pageSize) throw new Error('Document page exceeded its bound.');
    if (page.length === 0) break;
    for (const document of page) {
      if (afterId !== null && document.id <= afterId) {
        throw new Error('Document page is not strictly ordered.');
      }
      const candidates: BlobAuthorityBackfillCandidate[] = [];
      while (true) {
        const candidatePage = await store.listCandidates(document, candidates.length, pageSize);
        if (candidatePage.length > pageSize) throw new Error('Candidate page exceeded its bound.');
        candidates.push(...candidatePage);
        if (candidatePage.length === 0) break;
      }
      const ids = candidates.map(candidate => candidate.id);
      if (new Set(ids).size !== ids.length) {
        throw new Error('Candidate read contains duplicate IDs.');
      }
      const preferred = pickPreferredExtractionBlob(candidates);
      const result = await store.publish({
        document,
        orderedCandidateIds: ids,
        preferredExtractionId: preferred?.id ?? null,
      });
      documents += 1;
      if (result.changed) changed += 1;
      else unchanged += 1;
      afterId = document.id;
    }
  }
  return { documents, changed, unchanged };
}
