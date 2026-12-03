import { describe, expect, it } from 'vitest';
import { buildFactsByDocumentId } from './projectValidator';

// Governed Validator reader boundary (Gate 3): under guarded A2 serving the
// extraction blob must not re-enter as legacy_* facts. A key with no served
// fact there was withheld by A2, and the blob holds exactly that value.
describe('Validator legacy blob fact boundary', () => {
  const documentId = 'doc-contract';
  const documents = [{
    id: documentId, project_id: 'project-1', organization_id: 'org-1', title: 'Contract',
    name: 'contract.pdf', document_type: 'contract', created_at: '2026-11-16T00:00:00Z',
  }];
  const legacyRowsByDocumentId = new Map([[documentId, {
    id: 'blob-1', document_id: documentId, created_at: '2026-11-16T00:00:00Z',
    data: {
      fields: { typed_fields: { vendor_name: 'Withheld Co' } },
      extraction: { evidence_v1: {
        structured_fields: { nte_amount: 5000000 },
        section_signals: { rate_section_present: true },
      } },
    },
  }]]) as unknown as Parameters<typeof buildFactsByDocumentId>[0]['legacyRowsByDocumentId'];
  const build = (injectLegacyBlobFacts?: boolean) => buildFactsByDocumentId({
    documents: documents as unknown as Parameters<typeof buildFactsByDocumentId>[0]['documents'],
    factRows: [], legacyRowsByDocumentId, overrideRows: [], reviewRows: [],
    ...(injectLegacyBlobFacts === undefined ? {} : { injectLegacyBlobFacts }),
  }).allFacts.filter((fact) => String((fact as { source?: unknown }).source ?? '').startsWith('legacy_'));

  it('keeps the existing legacy injection by default (shadow / flag off)', () => {
    expect(build().length).toBe(3);
  });

  it('injects no blob value when guarded serving is on', () => {
    expect(build(false)).toEqual([]);
  });
});
