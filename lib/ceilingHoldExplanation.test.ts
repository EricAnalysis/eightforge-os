import { describe, expect, it } from 'vitest';
import type { GovernedDocument } from '@/lib/canonical/governedFacts';
import { resolveDocumentPrecedence, unavailableCeilingSources, type DocumentPrecedenceRecord, type DocumentRelationshipRecord } from '@/lib/documentPrecedence';
import { formatCeilingHold } from '@/lib/contracts/contractCeilingPresentation';
import { governedCeilingHold } from '@/lib/projectFacts';

// V1 operational continuity C-1: an unavailable or conflicting ceiling names the
// governing documents responsible, from the same scope and markers the resolver
// used. Detached and ineligible documents never appear.
const base: DocumentPrecedenceRecord = { id: 'base', title: 'Agreement', name: 'agreement.pdf', document_type: 'contract',
  project_id: 'p', created_at: '2026-01-01T00:00:00Z', authority_status: 'active', document_subtype: 'base_contract' };
const amendment = (id: string, title: string, extra: Partial<DocumentPrecedenceRecord> = {}): DocumentPrecedenceRecord => ({
  ...base, id, title, name: id + '.pdf', document_subtype: 'amendment', created_at: '2026-02-01T00:00:00Z', effective_date: '2026-02-01', ...extra,
} as DocumentPrecedenceRecord);
const amends = (source: string): DocumentRelationshipRecord => ({ id: 'e-' + source, project_id: 'p', source_document_id: source,
  target_document_id: 'base', relationship_type: 'amends' });
const precedence = (documents: DocumentPrecedenceRecord[], relationships: DocumentRelationshipRecord[], markers: string[] = [], readFailed = false) => ({
  documents, relationships, families: resolveDocumentPrecedence({ documents, relationships }),
  ceilingQualifications: markers.map((documentId) => ({ documentId, publicationId: null, generationId: null, pageNumber: null, sentence: '',
    availability: 'unavailable' as const, generationStatus: 'stale' })),
  ceilingQualificationsUnavailable: readFailed,
});
const governed = (documentId: string, amount: number | null, withheld = false): GovernedDocument => ({
  documentId, status: withheld ? 'evidence_qualified_partial' : 'complete', coverage: 'complete',
  inventory: { state: 'complete', candidateCount: 1, eligibleCount: amount == null ? 0 : 1 }, publicationId: 'p-' + documentId,
  generationId: 'g-' + documentId, sourceSha256: 'a'.repeat(64), duplicateOfDocumentId: null, coverageSource: 'a2_normalization',
  withheld: withheld ? [{ fieldKey: 'nte_amount' }] : [],
  facts: amount == null ? [] : [{ id: 'f-' + documentId, documentId, scope: 'governing', publicationId: 'p-' + documentId, generationId: 'g-' + documentId,
    candidateOrdinal: null, fieldKey: 'nte_amount', fieldType: 'number', valueNumber: amount, valueText: null, valueDate: null, valueBoolean: null, source: 'evidence_v1' }],
} as unknown as GovernedDocument);

describe('responsible documents for a held contract ceiling (C-1)', () => {
  it('names a stale governing amendment, with its title and reason', () => {
    const a2 = amendment('a2', 'Amendment 2');
    expect(unavailableCeilingSources(precedence([base, a2], [amends('a2')], ['a2'])))
      .toEqual([{ documentId: 'a2', documentName: 'Amendment 2', reason: 'stale' }]);
  });
  it('never names a detached document, even when its authority is unavailable', () => {
    const a2 = amendment('a2', 'Amendment 2');
    expect(unavailableCeilingSources(precedence([base, a2], [], ['a2']))).toEqual([]);
  });
  it('never names an archived amendment', () => {
    const a2 = amendment('a2', 'Amendment 2', { authority_status: 'archived' });
    expect(unavailableCeilingSources(precedence([base, a2], [amends('a2')], ['a2']))).toEqual([]);
  });
  it('names the governing contract when the conditions could not be read at all', () => {
    expect(unavailableCeilingSources(precedence([base], [], [], true)))
      .toEqual([{ documentId: 'base', documentName: 'Agreement', reason: 'qualification_read_failed' }]);
  });
  it('an applicable amendment whose own ceiling claim is held is named, and the base value is not served', () => {
    const a3 = amendment('a3', 'Amendment 3');
    const hold = governedCeilingHold(precedence([base, a3], [amends('a3')]),
      { documents: [governed('base', 833640), governed('a3', null, true)], corrections: [] }, [base, a3]);
    expect(hold).toEqual({ kind: 'unavailable', sources: [{ documentId: 'a3', documentName: 'Amendment 3', reason: 'evidence_qualified_partial' }] });
  });
  it('conflicting governing amendments are both named', () => {
    const a2 = amendment('a2', 'Amendment 2'); const a3 = amendment('a3', 'Amendment 3');
    const hold = governedCeilingHold(precedence([base, a2, a3], [amends('a2'), amends('a3')]),
      { documents: [governed('base', 833640), governed('a2', 900000), governed('a3', 918200)], corrections: [] }, [base, a2, a3]);
    expect(hold?.kind).toBe('conflict');
    expect(hold?.sources.map((source) => source.documentName).sort()).toEqual(['Amendment 2', 'Amendment 3']);
  });
  it('a resolved ceiling has no hold', () => {
    expect(governedCeilingHold(precedence([base], []), { documents: [governed('base', 833640)], corrections: [] }, [base])).toBeNull();
  });
  it('the explanation states the reason and a supported action, never a value', () => {
    const [line] = formatCeilingHold({ kind: 'unavailable', sources: [{ documentId: 'a2', documentName: 'Amendment 2', reason: 'stale' }] });
    expect(line).toBe('Amendment 2: its verified evidence was revoked or is out of date. Reprocess the document, or, if it does not govern this project, mark it superseded in Document precedence or remove it from the project.');
    expect(line).not.toMatch(/\$|\d{3}/);
  });
});
