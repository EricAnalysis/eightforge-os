import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  resolveContractCeilingSource, resolveDocumentPrecedence,
  type DocumentPrecedenceRecord, type DocumentRelationshipRecord,
} from '@/lib/documentPrecedence';

// V1 governing source availability: an applicable governing amendment whose
// authority evidence is stale, failed or unreadable is not absent.
describe('governing amendment availability (stale, failed or unreadable authority)', () => {
  const base: DocumentPrecedenceRecord = {
    id: 'base', project_id: 'contracts', title: 'Executed Agreement', name: 'base.pdf',
    document_type: 'contract', document_subtype: 'base_contract', created_at: '2026-01-01', authority_status: 'active',
  };
  const amendment: DocumentPrecedenceRecord = {
    ...base, id: 'amendment', title: 'Executed Amendment', document_subtype: 'amendment', created_at: '2026-02-01', effective_date: '2026-02-01',
  };
  const later: DocumentPrecedenceRecord = { ...amendment, id: 'later', created_at: '2026-03-01', effective_date: '2026-03-01' };
  const sibling: DocumentPrecedenceRecord = { ...amendment, id: 'sibling' };
  const edge = (source: string, target = 'base', type = 'amends'): DocumentRelationshipRecord => ({
    id: source + '-' + target, project_id: 'contracts', source_document_id: source, target_document_id: target, relationship_type: type,
  });
  const unavailable = (documentId: string, generationStatus = 'stale') => ({
    documentId, publicationId: documentId + '-pub', generationId: documentId + '-gen', pageNumber: null, sentence: '',
    availability: 'unavailable' as const, generationStatus,
  });
  const qualifier = (documentId: string) => ({
    documentId, publicationId: documentId + '-pub', generationId: documentId + '-gen', pageNumber: 1,
    sentence: 'The base agreement ceiling is provisional.',
  });
  const scope = (documents: DocumentPrecedenceRecord[], relationships: DocumentRelationshipRecord[], marks: string[] = ['amendment']) => ({
    families: resolveDocumentPrecedence({ documents, relationships }), relationships,
    ceilingQualifications: marks.map((id) => unavailable(id)),
  });
  const read = (amounts: Record<string, number>) => (id: string) => amounts[id] ?? null;

  it('does not fall back to the base when a governing amendment cannot be read', () => {
    for (const status of ['stale', 'failed', 'uninitialized']) {
      const precedence = { ...scope([base, amendment], [edge('amendment')], []), ceilingQualifications: [unavailable('amendment', status)] };
      assert.deepEqual(resolveContractCeilingSource(precedence, read({ base: 833640 })), { status: 'unavailable' }, status);
    }
  });

  it('keeps the base when the unreadable document does not govern it', () => {
    const baseOnly = { status: 'selected', documentId: 'base', value: 833640 };
    for (const [documents, relationships] of [
      [[base, amendment], []],
      [[base, amendment], [edge('amendment', 'base', 'supplements')]],
      [[base, amendment], [edge('base', 'amendment')]],
      [[base, { ...amendment, authority_status: 'archived' }], [edge('amendment')]],
      [[base, { ...amendment, authority_status: 'superseded' }], [edge('amendment')]],
      [[base, { ...amendment, authority_status: 'reference_only' }], [edge('amendment')]],
      [[base, { ...amendment, authority_status: 'draft' }], [edge('amendment')]],
    ] as Array<[DocumentPrecedenceRecord[], DocumentRelationshipRecord[]]>) {
      assert.deepEqual(resolveContractCeilingSource(scope(documents, relationships), read({ base: 833640 })), baseOnly,
        JSON.stringify(relationships) + JSON.stringify(documents.map((d) => d.authority_status)));
    }
    // The base's own read decides the base; a marker on it is not an amendment's.
    assert.deepEqual(resolveContractCeilingSource(scope([base], [], ['base']), read({ base: 833640 })), baseOnly);
  });

  it('lets a valid higher replacement govern over an unreadable lower amendment, never the reverse', () => {
    assert.deepEqual(resolveContractCeilingSource(scope([base, amendment, later], [edge('amendment'), edge('later', 'amendment')]),
      read({ base: 833640, later: 905000 })), { status: 'selected', documentId: 'later', value: 905000 });
    assert.deepEqual(resolveContractCeilingSource(scope([base, amendment, later], [edge('amendment'), edge('later', 'amendment')], ['later']),
      read({ base: 833640, amendment: 918200 })), { status: 'unavailable' });
  });

  it('holds the stated amount when an amendment below a qualifier cannot be read', () => {
    const precedence = scope([base, amendment, later], [edge('amendment'), edge('later', 'amendment')], ['amendment']);
    const qualified = { ...precedence, ceilingQualifications: [...precedence.ceilingQualifications, qualifier('later')] };
    assert.deepEqual(resolveContractCeilingSource(qualified, read({ base: 833640 })), { status: 'unavailable' });
  });

  it('keeps a readable qualifier unresolved and a readable replacement selected', () => {
    const qualified = { ...scope([base, amendment], [edge('amendment')], []), ceilingQualifications: [qualifier('amendment')] };
    assert.equal(resolveContractCeilingSource(qualified, read({ base: 833640 })).status, 'unresolved');
    assert.deepEqual(resolveContractCeilingSource(scope([base, amendment], [edge('amendment')], []), read({ base: 833640, amendment: 918200 })),
      { status: 'selected', documentId: 'amendment', value: 918200 });
  });

  it('reports equal-rank disagreement as a conflict in either insertion order', () => {
    for (const relationships of [[edge('amendment'), edge('sibling')], [edge('sibling'), edge('amendment')]]) {
      for (const documents of [[base, amendment, sibling], [sibling, amendment, base]]) {
        assert.deepEqual(resolveContractCeilingSource(scope(documents, relationships), read({ base: 833640, sibling: 910000 })),
          { status: 'conflict', documentIds: ['amendment', 'sibling'] });
      }
    }
  });
});
