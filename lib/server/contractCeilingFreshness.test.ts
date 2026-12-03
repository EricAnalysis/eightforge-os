import { describe, expect, it } from 'vitest';
import { resolveDocumentPrecedence } from '@/lib/documentPrecedence';
import { sameContractCeilingAuthority } from '@/lib/documentPrecedence';
import type { ProjectDocumentPrecedenceSnapshot } from '@/lib/server/documentPrecedence';

// The final freshness contract shared by Ask and the ceiling presentation.
describe('sameContractCeilingAuthority', () => {
  const base = { id: 'base', project_id: 'p', title: 'Base', name: 'base.pdf', document_type: 'contract', document_subtype: 'base_contract',
    created_at: '2026-01-01', authority_status: 'active', authority_revision: 'r1' };
  const amendment = { ...base, id: 'amend', document_subtype: 'amendment', created_at: '2026-02-01', effective_date: '2026-02-01' };
  const detached = { ...amendment, id: 'detached', created_at: '2026-03-01', effective_date: '2026-03-01' };
  const edge = { id: 'e', project_id: 'p', source_document_id: 'amend', target_document_id: 'base', relationship_type: 'amends' };
  const snapshot = (overrides: Partial<ProjectDocumentPrecedenceSnapshot> = {}): ProjectDocumentPrecedenceSnapshot => {
    const documents = (overrides.documents ?? [base, amendment]) as never;
    const relationships = (overrides.relationships ?? [edge]) as never;
    return { families: resolveDocumentPrecedence({ documents, relationships }), ceilingQualifications: [], ...overrides,
      documents, relationships };
  };
  const ids = ['amend', 'base'];
  const qualification = { documentId: 'amend', publicationId: 'ap', generationId: 'ag', pageNumber: 1,
    sentence: 'The base agreement ceiling is provisional.' };

  it('accepts an unchanged successful recheck', () => {
    expect(sameContractCeilingAuthority(snapshot(), snapshot(), ids)).toBe(true);
  });
  it('rejects a failed final statement read even when everything else matches', () => {
    expect(sameContractCeilingAuthority(snapshot({ ceilingQualificationsUnavailable: true }), snapshot(), ids)).toBe(false);
  });
  it('rejects a changed statement set, a newly unavailable source, a revision or a relationship', () => {
    expect(sameContractCeilingAuthority(snapshot({ ceilingQualifications: [qualification] }), snapshot(), ids)).toBe(false);
    expect(sameContractCeilingAuthority(snapshot({ ceilingQualifications: [{ ...qualification, sentence: '', availability: 'unavailable' }] }),
      snapshot(), ids)).toBe(false);
    expect(sameContractCeilingAuthority(snapshot({ documents: [base, { ...amendment, authority_revision: 'r2' }] as never }), snapshot(), ids))
      .toBe(false);
    expect(sameContractCeilingAuthority(snapshot({ relationships: [] }), snapshot(), ids)).toBe(false);
  });

  it('keeps an unchanged ceiling current when a detached document changes its unavailable status', () => {
    const initial = snapshot({
      documents: [base, amendment, detached] as never,
      ceilingQualifications: [{ documentId: detached.id, publicationId: null, generationId: null,
        pageNumber: null, sentence: '', availability: 'unavailable', generationStatus: 'evidence_qualified_partial' }],
    });
    const current = snapshot({
      documents: [base, amendment, { ...detached, authority_revision: 'r2' }] as never,
      ceilingQualifications: [{ documentId: detached.id, publicationId: null, generationId: null,
        pageNumber: null, sentence: '', availability: 'unavailable', generationStatus: 'failed' }],
    });
    expect(sameContractCeilingAuthority(current, initial, ids)).toBe(true);
  });

  it('holds when the formerly detached amendment becomes applicable to the base', () => {
    const initial = snapshot({ documents: [base, amendment, detached] as never });
    const current = snapshot({ documents: [base, amendment, detached] as never,
      relationships: [edge, { ...edge, id: 'detached-edge', source_document_id: detached.id }] as never });
    expect(sameContractCeilingAuthority(current, initial, ids)).toBe(false);
  });
});
