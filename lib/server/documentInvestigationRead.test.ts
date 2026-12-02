import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readDocumentInvestigationSource } from './documentInvestigationRead';
import { readPublishedMachineFactValue } from '@/lib/server/publishedMachineFactValue';

vi.mock('@/lib/server/currentSourceIdentity', () => ({
  loadCurrentSourceIdentityByDocumentId: vi.fn(async () => new Map([['doc', {
    sha256: 'a'.repeat(64), artifactId: 'artifact-current',
  }]])),
}));
vi.mock('@/lib/server/reviewedTruthRead', () => ({
  readProjectReviewedTruth: vi.fn(async () => ({ status: 'ok', effective: [], held: [] })),
}));
vi.mock('@/lib/server/publishedMachineFactValue', () => ({
  readPublishedMachineFactValue: vi.fn(async () => null),
}));

function coordinate(page: number, sourceLayer: 'pdf_native_text' | 'ocr', artifact = 'artifact-current') {
  return { sourceDocumentId: 'doc', sourceArtifactId: artifact,
    physicalPageNumber: page, totalPhysicalPages: 2, sourceLayer,
    artifactLocalIndex: page - 1, mappingState: 'resolved_physical_page',
    mappingBasis: 'extractor_iterated_physical_page', legacyPageValue: null };
}

function client(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const data: Record<string, unknown> = {
    projects: { id: 'project', organization_id: 'org' },
    documents: { id: 'doc', project_id: 'project', organization_id: 'org' },
    document_extractions: [
      { id: 'extraction', document_id: 'doc', created_at: '2026-01-01T00:00:00Z', data: {
        extraction: {
          physical_page_provenance_v1: { capture_state: 'captured', source_artifact_id: 'artifact-current', total_physical_pages: 2,
            pages: [coordinate(1, 'pdf_native_text'), coordinate(2, 'ocr')] },
          evidence_v1: { claim_withholdings: [{ source_path: ['structured_fields', 'contract_effective_date'], reason: 'not_supported_by_source' }], page_text: [
            { page_number: 1, text: 'Effective Date: March 1, 2026', source_method: 'pdf_text', physical_page_coordinate: coordinate(1, 'pdf_native_text') },
            { page_number: 2, text: 'Other contract terms', source_method: 'ocr', physical_page_coordinate: coordinate(2, 'ocr') },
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

  it('uses the integrated F-1 current publication reading with its proof state', async () => {
    vi.mocked(readPublishedMachineFactValue).mockResolvedValueOnce({
      value: '2026-03-01', confidence: 0.8, source_label: 'a2_normalization',
      field_key: 'contract_effective_date', evidence_verdict: 'pending',
      withholding_reason: 'claim_role_unproven', publication_id: 'publication',
    });
    const read = await readDocumentInvestigationSource(client().admin, scope);
    expect(read.status).toBe('ok');
    if (read.status !== 'ok') return;
    expect(read.source).toMatchObject({ machineValue: '2026-03-01',
      machineEvidenceVerdict: 'pending', machineWithholdingReason: 'claim_role_unproven' });
  });

  it('excludes an unresolved physical page from citable source text', async () => {
    const bad = coordinate(1, 'pdf_native_text');
    const { admin } = client({ document_extractions: [{ id: 'extraction', document_id: 'doc',
      created_at: '2026-01-01T00:00:00Z', data: { extraction: {
        physical_page_provenance_v1: { capture_state: 'captured', source_artifact_id: 'artifact-current',
          total_physical_pages: 2, pages: [bad] },
        evidence_v1: { page_text: [{ page_number: 1, text: 'Wrong page', source_method: 'pdf_text',
          physical_page_coordinate: { ...bad, mappingState: 'unresolved_physical_page' } }] },
      }, fields: { typed_fields: { contract_effective_date: null } } },
    }] });
    expect(await readDocumentInvestigationSource(admin, scope)).toMatchObject({ status: 'unavailable' });
  });

  it('excludes a page coordinate absent from the captured provenance inventory', async () => {
    const { admin } = client({ document_extractions: [{ id: 'extraction', document_id: 'doc',
      created_at: '2026-01-01T00:00:00Z', data: { extraction: {
        physical_page_provenance_v1: { capture_state: 'captured', source_artifact_id: 'artifact-current',
          total_physical_pages: 2, pages: [coordinate(1, 'pdf_native_text')] },
        evidence_v1: { page_text: [{ page_number: 1, text: 'Unmatched proof', source_method: 'pdf_text',
          physical_page_coordinate: { ...coordinate(1, 'pdf_native_text'), artifactLocalIndex: 1 } }] },
      } } }] });
    expect(await readDocumentInvestigationSource(admin, scope)).toMatchObject({ status: 'unavailable' });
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
