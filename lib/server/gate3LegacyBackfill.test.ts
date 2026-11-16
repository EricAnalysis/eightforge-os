import { describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '@/lib/extraction/domain/hash';
import {
  assessLegacyDocuments,
  bootstrapLegacyDocument,
  readCurrentSourceIdentity,
  type LegacyBackfillOutcome,
  type LegacyBackfillStore,
  type LegacySourceArtifact,
} from './gate3LegacyBackfill';

const artifact: LegacySourceArtifact = { id: 'artifact-1', storageBucket: 'documents', storagePath: 'org/doc.pdf' };
const bytes = new TextEncoder().encode('source bytes').buffer;

function memoryStore(overrides: Partial<LegacyBackfillStore> = {}) {
  const ledger: { documentId: string; runId: string; outcome: LegacyBackfillOutcome }[] = [];
  const documents = ['a', 'b', 'c', 'd'];
  const recordAssessment = vi.fn(async (input: Parameters<LegacyBackfillStore['recordAssessment']>[0]) => {
    const outcome: LegacyBackfillOutcome = input.documentId === 'c' ? 'failed'
      : input.current ? 'evidence_complete' : input.preferredExtractionId ? 'source_unbound' : 'no_extraction';
    ledger.push({ documentId: input.documentId, runId: input.runId, outcome });
    return { assessmentId: `assessment-${input.documentId}`, outcome };
  });
  const store: LegacyBackfillStore = {
    async listPending({ runId, afterDocumentId, limit }) {
      return documents
        .filter((id) => afterDocumentId === null || id > afterDocumentId)
        .filter((id) => !ledger.some((row) => row.runId === runId && row.documentId === id && row.outcome !== 'failed'))
        .map((id) => ({ documentId: id,
          failedAttempts: ledger.filter((row) => row.runId === runId && row.documentId === id && row.outcome === 'failed').length }))
        .slice(0, limit);
    },
    async listBlobs(documentId) {
      return documentId === 'd' ? [] : [
        { id: `${documentId}-new`, created_at: '2026-11-16T00:00:00Z', data: { fields: { typed_fields: { vendor_name: 'New Co' } } } },
        { id: `${documentId}-old`, created_at: '2026-10-01T00:00:00Z', data: { fields: { typed_fields: { vendor_name: 'Old Co' } } } },
      ];
    },
    async boundSourceArtifact(documentId) { return documentId === 'a' ? artifact : null; },
    async readStorageVersion() { return 'v1'; },
    async downloadSourceBytes(input) {
      if (input.id !== artifact.id) throw new Error('unexpected artifact');
      return bytes;
    },
    recordAssessment,
    async recordFailure({ documentId, runId }) { ledger.push({ documentId, runId, outcome: 'failed' }); },
    async readAssessment() { return { sourceArtifact: artifact }; },
    bootstrap: vi.fn(async () => ({ publicationId: 'p', generationId: 'g', authorityVersion: '1', replayed: false })),
    ...overrides,
  };
  return { store, ledger, recordAssessment };
}

describe('Gate 3 legacy backfill runner', () => {
  it('assesses every document with the complete blob set, existing preference and current bytes', async () => {
    const { store, recordAssessment } = memoryStore();
    const summary = await assessLegacyDocuments(store, { organizationId: 'org', runId: 'run-1', pageSize: 2 });
    expect(summary).toEqual({ assessed: 3, failed: 1, skippedAfterMaxFailures: 0,
      outcomes: { evidence_complete: 1, source_unbound: 1, failed: 1, no_extraction: 1 } });
    const a = recordAssessment.mock.calls[0][0];
    expect(a.candidateIds).toEqual(['a-new', 'a-old']);
    expect(a.preferredExtractionId).toBe('a-new');
    expect(a.current).toEqual({ sha256: sha256Hex(bytes), storageObjectVersion: 'v1' });
    expect(a.candidates.map((row) => row.source_path)).toEqual([['fields', 'typed_fields', 'vendor_name']]);
    const b = recordAssessment.mock.calls[1][0];
    expect(b.current).toBeNull();
    expect(recordAssessment.mock.calls[3][0]).toMatchObject({ candidateIds: [], preferredExtractionId: null, candidates: [] });
  });

  it('resumes from the database ledger and stops retrying a document after the failure limit', async () => {
    const { store, recordAssessment } = memoryStore();
    await assessLegacyDocuments(store, { organizationId: 'org', runId: 'run-1', maxFailedAttempts: 2 });
    expect(recordAssessment).toHaveBeenCalledTimes(4);
    // Terminal outcomes are not re-assessed; the failed document is retried once more.
    const second = await assessLegacyDocuments(store, { organizationId: 'org', runId: 'run-1', maxFailedAttempts: 2 });
    expect(second).toMatchObject({ assessed: 0, failed: 1, skippedAfterMaxFailures: 0 });
    const third = await assessLegacyDocuments(store, { organizationId: 'org', runId: 'run-1', maxFailedAttempts: 2 });
    expect(third).toMatchObject({ assessed: 0, failed: 0, skippedAfterMaxFailures: 1 });
    expect(recordAssessment).toHaveBeenCalledTimes(5);
  });

  it('records a thrown failure durably and continues with the next document', async () => {
    const { store, ledger } = memoryStore({
      async boundSourceArtifact(documentId) {
        if (documentId === 'b') throw new Error('storage unavailable');
        return null;
      },
    });
    const summary = await assessLegacyDocuments(store, { organizationId: 'org', runId: 'run-1' });
    expect(summary.failed).toBe(2);
    expect(ledger.filter((row) => row.documentId === 'b')).toEqual([{ documentId: 'b', runId: 'run-1', outcome: 'failed' }]);
    expect(ledger.some((row) => row.documentId === 'd')).toBe(true);
  });

  it('never manufactures an identity when the storage version moves during the download', async () => {
    let version = 0;
    const store = { readStorageVersion: async () => `v${++version}`, downloadSourceBytes: async () => bytes };
    expect(await readCurrentSourceIdentity(store, artifact)).toBeNull();
  });

  it('re-reads the bytes immediately before bootstrap and refuses an unstable version', async () => {
    const { store } = memoryStore();
    const params = { organizationId: 'org', documentId: 'a', assessmentId: 'assessment-a', requestId: 'r1' };
    await bootstrapLegacyDocument(store, params);
    expect(store.bootstrap).toHaveBeenCalledWith({ ...params,
      current: { sha256: sha256Hex(bytes), storageObjectVersion: 'v1' } });

    let version = 0;
    const moving = memoryStore({ readStorageVersion: async () => `v${++version}` });
    await expect(bootstrapLegacyDocument(moving.store, params)).rejects.toThrow('storage version changed');
    expect(moving.store.bootstrap).not.toHaveBeenCalled();
    const unbound = memoryStore({ readAssessment: async () => ({ sourceArtifact: null }) });
    await expect(bootstrapLegacyDocument(unbound.store, params)).rejects.toThrow('no bound source artifact');
  });

  it('rejects out-of-order pages and invalid bounds', async () => {
    const { store } = memoryStore({ listPending: async () => [{ documentId: 'b', failedAttempts: 0 }, { documentId: 'a', failedAttempts: 0 }] });
    await expect(assessLegacyDocuments(store, { organizationId: 'org', runId: 'run-1' })).rejects.toThrow('strict ID order');
    await expect(assessLegacyDocuments(store, { organizationId: 'org', runId: 'run-1', pageSize: 501 })).rejects.toThrow('page size');
  });
});
