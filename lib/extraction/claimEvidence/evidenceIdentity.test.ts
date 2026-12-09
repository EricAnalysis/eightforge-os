import { describe, expect, it } from 'vitest';

import {
  buildDocumentQualifiedEvidenceIndex,
  checkEvidenceRefIdentity,
  evidenceForDocumentRefs,
  qualifiedEvidenceKey,
} from './evidenceIdentity';
import type { EvidenceObject } from '@/lib/extraction/types';

function ev(id: string, doc: string, text: string): EvidenceObject {
  return {
    id, kind: 'text', source_type: 'pdf', source_document_id: doc, description: text, text,
    location: { page: 1 }, confidence: 0.9, weak: false,
  };
}

// Parsers mint the same id in every document (pdf:text:p1:b1).
const contract = ev('pdf:text:p1:b1', 'contract', 'Contractor: Acme Debris LLC');
const invoice = ev('pdf:text:p1:b1', 'invoice', 'Bill To: City of Springfield');
const ticket = ev('pdf:text:p1:b1', 'ticket', 'Ticket 1001');

describe('document-qualified evidence identity', () => {
  it('keeps colliding ids of different documents apart', () => {
    const index = buildDocumentQualifiedEvidenceIndex([contract, invoice], 'contract');
    expect(index.get(qualifiedEvidenceKey('contract', 'pdf:text:p1:b1'))).toBe(contract);
    expect(index.get(qualifiedEvidenceKey('invoice', 'pdf:text:p1:b1'))).toBe(invoice);
    // A bare id names the primary document's evidence, not whichever document came last.
    expect(index.get('pdf:text:p1:b1')).toBe(contract);
  });

  it('leaves a bare id two related documents share unresolved', () => {
    const index = buildDocumentQualifiedEvidenceIndex([invoice, ticket], 'contract');
    expect(index.has('pdf:text:p1:b1')).toBe(false);
    expect(evidenceForDocumentRefs(['pdf:text:p1:b1'], 'ticket', index)).toEqual([ticket]);
  });

  it('drops an id a document defines twice with different content', () => {
    const conflicting = ev('pdf:text:p1:b1', 'contract', 'Owner: County');
    const index = buildDocumentQualifiedEvidenceIndex([contract, conflicting], 'contract');
    expect(index.has(qualifiedEvidenceKey('contract', 'pdf:text:p1:b1'))).toBe(false);
    expect(index.has('pdf:text:p1:b1')).toBe(false);
  });

  it('keeps an exact repeat of the same evidence', () => {
    const index = buildDocumentQualifiedEvidenceIndex([contract, { ...contract }], 'contract');
    expect(index.get('pdf:text:p1:b1')).toBe(contract);
  });

  it('flags refs that resolve only to another document', () => {
    const check = checkEvidenceRefIdentity(['pdf:text:p1:b1', 'anchor:totals'], 'contract', [invoice]);
    expect(check).toEqual({ bound: ['anchor:totals'], mismatched: ['pdf:text:p1:b1'] });
    expect(checkEvidenceRefIdentity(['pdf:text:p1:b1'], 'contract', [contract, invoice]).bound)
      .toEqual(['pdf:text:p1:b1']);
  });
});
