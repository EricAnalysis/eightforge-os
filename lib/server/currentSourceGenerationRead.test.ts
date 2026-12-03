import { describe, expect, it } from 'vitest';
import {
  readObservedBlobSourceGeneration,
  readObservedNonBlobSourceGeneration,
  type ObservedSourceGenerationClient,
} from './currentSourceGenerationRead';

const organizationId = 'org-a';
const documentId = 'doc-a';
const owner = 'normalization';
const authority = {
  document_id: documentId, organization_id: organizationId,
  preferred_extraction_id: 'extraction-a', authority_version: '9007199254740993',
};
const completed = {
  id: 'generation-a', organization_id: organizationId, document_id: documentId,
  source_family: 'blob_extraction', source_identity: 'extraction-a',
  source_extraction_id: 'extraction-a', authority_version: '9007199254740993',
  owner, status: 'complete', output_digest_sha256: 'a'.repeat(64),
  created_at: '2026-11-10T00:00:00Z',
};

function client(input: {
  authority?: unknown;
  generations?: unknown;
  fail?: string;
  document?: unknown;
}) {
  const filters: Array<[string, string, string]> = [];
  const tables: string[] = [];
  const admin = {
    from(table: string) {
      tables.push(table);
      const chain = {
        select: () => chain,
        eq: (column: string, value: string) => {
          filters.push([table, column, value]);
          return chain;
        },
        order: () => chain,
        maybeSingle: async () => ({
          data: table === 'documents'
            ? input.document ?? { id: documentId, organization_id: organizationId }
            : input.authority ?? authority,
          error: table === input.fail ? { message: 'read failed' } : null,
        }),
        limit: async () => ({
          data: input.generations ?? [],
          error: table === input.fail ? { message: 'read failed' } : null,
        }),
      };
      return chain;
    },
  } as ObservedSourceGenerationClient;
  return { admin, filters, tables };
}

describe('observed source output generation read', () => {
  it('classifies a complete generation only at the exact A1 extraction and version', async () => {
    const mock = client({ generations: [completed] });
    const result = await readObservedBlobSourceGeneration({ organizationId, documentId, owner }, mock.admin);
    expect(result.status).toBe('complete');
    if (result.status !== 'complete') throw new Error('expected complete');
    expect(result.generation?.generationId).toBe('generation-a');
    expect(result.currentSource.authorityVersion).toBe('9007199254740993');
    expect(mock.filters).toContainEqual(['source_output_generations', 'organization_id', organizationId]);
    expect(mock.filters).toContainEqual(['source_output_generations', 'document_id', documentId]);
    expect(mock.filters).toContainEqual(['source_output_generations', 'owner', owner]);
  });

  it('marks earlier source or version stale and latest current failure failed', async () => {
    const changed = client({ authority: { ...authority, authority_version: '9007199254740994' }, generations: [completed] });
    expect((await readObservedBlobSourceGeneration({ organizationId, documentId, owner }, changed.admin)).status).toBe('stale');

    const failed = client({ generations: [
      completed,
      { ...completed, id: 'generation-b', status: 'failed', created_at: '2026-11-10T01:00:00Z' },
    ] });
    expect((await readObservedBlobSourceGeneration({ organizationId, documentId, owner }, failed.admin)).status).toBe('failed');
  });

  it('distinguishes pending from unverified legacy output without manufacturing completion', async () => {
    const mock = client({});
    expect((await readObservedBlobSourceGeneration({ organizationId, documentId, owner }, mock.admin)).status)
      .toBe('legacy_unverified');
    expect((await readObservedBlobSourceGeneration({ organizationId, documentId, owner, legacyOutputPresent: false }, mock.admin)).status)
      .toBe('pending');
  });

  it('fails closed on missing authority, malformed rows, read errors, and an incomplete page', async () => {
    const noSource = client({ authority: { ...authority, preferred_extraction_id: null } });
    expect((await readObservedBlobSourceGeneration({ organizationId, documentId, owner }, noSource.admin)).status)
      .toBe('no_source');
    expect(noSource.tables).not.toContain('source_output_generations');
    for (const fail of ['documents', 'document_extraction_authority', 'source_output_generations']) {
      const mock = client({ fail });
      expect((await readObservedBlobSourceGeneration({ organizationId, documentId, owner }, mock.admin)).status)
        .toBe('read_failed');
    }
    const malformed = client({ generations: [{ ...completed, organization_id: 'org-b' }] });
    expect((await readObservedBlobSourceGeneration({ organizationId, documentId, owner }, malformed.admin)).status)
      .toBe('read_failed');
    const truncated = client({ generations: Array.from({ length: 101 }, (_, index) => ({ ...completed, id: `g-${index}` })) });
    expect((await readObservedBlobSourceGeneration({ organizationId, documentId, owner }, truncated.admin)).status)
      .toBe('read_failed');
  });

  it('uses an explicitly supplied non-blob source identity without reading A1', async () => {
    const source = {
      organizationId, documentId, sourceFamily: 'spreadsheet', sourceIdentity: 'artifact-1:revision-2',
      sourceExtractionId: null, authorityVersion: null,
    };
    const mock = client({ generations: [{
      ...completed, source_family: 'spreadsheet', source_identity: 'artifact-1:revision-2',
      source_extraction_id: null, authority_version: null,
    }] });
    expect((await readObservedNonBlobSourceGeneration({ currentSource: source, owner }, mock.admin)).status).toBe('complete');
    expect(mock.tables).toEqual(['source_output_generations']);
    expect((await readObservedNonBlobSourceGeneration({ currentSource: { ...source, authorityVersion: '1' }, owner }, mock.admin)).status)
      .toBe('read_failed');
  });
});
