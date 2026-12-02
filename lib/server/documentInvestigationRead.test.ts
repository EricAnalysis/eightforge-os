import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readDocumentInvestigationSource } from './documentInvestigationRead';

vi.mock('@/lib/server/currentSourceIdentity', () => ({
  loadCurrentSourceIdentityByDocumentId: vi.fn(async () => new Map([['doc', {
    sha256: 'a'.repeat(64), artifactId: 'artifact-current',
  }]])),
}));
vi.mock('@/lib/server/reviewedTruthRead', () => ({
  readProjectReviewedTruth: vi.fn(async () => ({ status: 'ok', effective: [], held: [] })),
}));

function client(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const data: Record<string, unknown> = {
    projects: { id: 'project', organization_id: 'org' },
    documents: { id: 'doc', project_id: 'project', organization_id: 'org' },
    document_extractions: [
      { id: 'extraction', document_id: 'doc', created_at: '2026-01-01T00:00:00Z', data: {
        extraction: {
          physical_page_provenance_v1: { capture_state: 'captured', source_artifact_id: 'artifact-current', total_physical_pages: 2 },
          evidence_v1: { claim_withholdings: [{ source_path: ['structured_fields', 'contract_effective_date'], reason: 'not_supported_by_source' }], page_text: [
            { page_number: 1, text: 'Effective Date: March 1, 2026', source_method: 'pdf_text' },
            { page_number: 2, text: 'Other contract terms', source_method: 'ocr' },
          ] },
        }, fields: { typed_fields: { contract_effective_date: null } },
      } },
    ],
    document_fact_overrides: [],
    ...overrides,
  };
  const from = vi.fn((table: string) => {
    calls.push(table);
    const rowData = data[table];
    const query = {
      select: () => query, eq: () => query, is: () => query, in: () => query,
      order: () => query, limit: () => query,
      maybeSingle: async () => ({ data: rowData ?? null, error: null }),
      then: (resolve: (value: unknown) => unknown) => resolve({ data: rowData ?? null, error: null }),
    };
    return query;
  });
  return { admin: { from } as never, calls };
}

const scope = { organizationId: 'org', projectId: 'project', documentId: 'doc', fieldKey: 'contract_effective_date' };

describe('selected document investigation source', () => {
  beforeEach(() => vi.clearAllMocks());

  it('refuses unsupported field keys before reading records', async () => {
    const { admin, calls } = client();
    expect(await readDocumentInvestigationSource(admin, { ...scope, fieldKey: 'arbitrary_fact' }))
      .toMatchObject({ status: 'unsupported_field' });
    expect(calls).toEqual([]);
  });

  it('refuses an unauthorized project without reading documents or evidence', async () => {
    const { admin, calls } = client({ projects: null });
    expect(await readDocumentInvestigationSource(admin, scope)).toMatchObject({ status: 'not_found' });
    expect(calls).toEqual(['projects']);
  });

  it('refuses a document outside the authorized project', async () => {
    const { admin, calls } = client({ documents: null });
    expect(await readDocumentInvestigationSource(admin, scope)).toMatchObject({ status: 'not_found' });
    expect(calls).toEqual(['projects', 'documents']);
  });

  it('reads current source page text independently of missing structured fields', async () => {
    const { admin } = client();
    const read = await readDocumentInvestigationSource(admin, scope);
    expect(read.status).toBe('ok');
    if (read.status !== 'ok') return;
    expect(read.source).toMatchObject({
      sourceArtifactId: 'artifact-current', machineValue: null,
      diagnostics: ['not_supported_by_source'],
      coverage: { suppliedPages: [1, 2], totalPages: 2, limited: false },
    });
    expect(read.source.pages[0].text).toContain('March 1, 2026');
  });

  it('refuses page evidence from a historical source artifact', async () => {
    const { admin } = client({ document_extractions: [{
      id: 'old', document_id: 'doc', created_at: '2026-01-01T00:00:00Z', data: {
        extraction: { physical_page_provenance_v1: { capture_state: 'captured', source_artifact_id: 'old-artifact' },
          evidence_v1: { page_text: [{ page_number: 1, text: 'Old Date', source_method: 'pdf_text' }] } },
        fields: { typed_fields: { contract_effective_date: null } },
      },
    }] });
    expect(await readDocumentInvestigationSource(admin, scope)).toMatchObject({ status: 'unavailable' });
  });
});
