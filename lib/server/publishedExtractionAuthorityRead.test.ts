import { describe, expect, it, vi } from 'vitest';
import {
  readPublishedExtractionAuthority,
  type PublishedExtractionAuthorityReadClient,
} from './publishedExtractionAuthorityRead';

const organizationId = 'org-a';
const documentId = 'doc-a';
const query = { organizationId, documentId };
const document = { id: documentId, organization_id: organizationId };

function client(input: { document?: unknown; authority?: unknown; fail?: string }) {
  const filters: Array<[string, string, string]> = [];
  const from = vi.fn((table: string) => {
    const chain = {
      select: vi.fn(() => chain),
      eq: vi.fn((column: string, value: string) => {
        filters.push([table, column, value]);
        return chain;
      }),
      maybeSingle: vi.fn(async () => ({
        data: table === 'documents' ? input.document ?? null : input.authority ?? null,
        error: table === input.fail ? { message: 'unavailable' } : null,
      })),
    };
    return chain;
  });
  return { admin: { from } as unknown as PublishedExtractionAuthorityReadClient, from, filters };
}

describe('published extraction authority read', () => {
  it('distinguishes an owned but uninitialized document from a published null preference', async () => {
    const unpublished = client({ document });
    expect(await readPublishedExtractionAuthority(query, unpublished.admin)).toEqual({ status: 'uninitialized' });

    const noBlob = client({ document, authority: {
      document_id: documentId, organization_id: organizationId,
      preferred_extraction_id: null, authority_version: 0,
    } });
    expect(await readPublishedExtractionAuthority(query, noBlob.admin)).toEqual({
      status: 'published', documentId, preferredExtractionId: null, authorityVersion: '0',
    });
  });

  it('returns a published identity and a lossless bigint version with tenant filters', async () => {
    const mock = client({ document, authority: {
      document_id: documentId, organization_id: organizationId,
      preferred_extraction_id: 'extraction-a', authority_version: '9007199254740993',
    } });
    expect(await readPublishedExtractionAuthority(query, mock.admin)).toEqual({
      status: 'published', documentId, preferredExtractionId: 'extraction-a',
      authorityVersion: '9007199254740993',
    });
    expect(mock.filters).toEqual([
      ['documents', 'id', documentId], ['documents', 'organization_id', organizationId],
      ['document_extraction_authority', 'document_id', documentId],
      ['document_extraction_authority', 'organization_id', organizationId],
    ]);
  });

  it('does not expose another organization or a missing document', async () => {
    const missing = client({});
    expect(await readPublishedExtractionAuthority(query, missing.admin)).toEqual({ status: 'not_found' });
    expect(missing.from).toHaveBeenCalledTimes(1);

    const wrongTenant = client({ document: { id: documentId, organization_id: 'org-b' } });
    expect(await readPublishedExtractionAuthority(query, wrongTenant.admin)).toEqual({ status: 'not_found' });
    expect(wrongTenant.from).toHaveBeenCalledTimes(1);
  });

  it('fails closed on read errors, inconsistent rows, and unsafe version decoding', async () => {
    for (const fail of ['documents', 'document_extraction_authority']) {
      const mock = client({ document, fail });
      expect(await readPublishedExtractionAuthority(query, mock.admin)).toEqual({ status: 'read_failed' });
    }
    for (const authority of [
      { document_id: 'doc-b', organization_id: organizationId, preferred_extraction_id: null, authority_version: 0 },
      { document_id: documentId, organization_id: organizationId, preferred_extraction_id: '', authority_version: 0 },
      { document_id: documentId, organization_id: organizationId, preferred_extraction_id: null, authority_version: Number.MAX_SAFE_INTEGER + 1 },
      { document_id: documentId, organization_id: organizationId, preferred_extraction_id: null, authority_version: '-1' },
    ]) {
      const mock = client({ document, authority });
      expect(await readPublishedExtractionAuthority(query, mock.admin)).toEqual({ status: 'read_failed' });
    }
  });

  it('reports an unconfigured server separately', async () => {
    expect(await readPublishedExtractionAuthority(query, null)).toEqual({ status: 'not_configured' });
  });
});
