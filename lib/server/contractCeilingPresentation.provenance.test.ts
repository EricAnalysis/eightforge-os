import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GovernedDocument, HumanCorrection } from '@/lib/canonical/governedFacts';
import { resolveDocumentPrecedence, type DocumentPrecedenceRecord, type DocumentRelationshipRecord } from '@/lib/documentPrecedence';

// V1 operator authority integrity S3: a correction on a base document that an
// applicable governing amendment qualifies is a fact about the base only. It
// does not settle the ceiling (D-1), and it must not suppress the amendment's
// unresolved-applicability explanation either.
const { loadPrecedence } = vi.hoisted(() => ({ loadPrecedence: vi.fn() }));
vi.mock('@/lib/server/documentPrecedence', () => ({ loadContractCeilingPrecedence: loadPrecedence }));
vi.mock('@/lib/server/governedScopedFactRead', () => ({ readScopedProjectFacts: vi.fn(), readScopedProjectCorrections: vi.fn() }));

import { readContractCeilingPresentation } from '@/lib/server/contractCeilingPresentation';

const base: DocumentPrecedenceRecord = {
  id: 'base', title: 'Agreement', name: 'agreement.pdf', document_type: 'contract', project_id: 'p',
  created_at: '2026-01-01T00:00:00Z', authority_status: 'active', document_subtype: 'base_contract',
};
const amendment: DocumentPrecedenceRecord = { ...base, id: 'a2', title: 'Amendment 2', name: 'a2.pdf', document_subtype: 'amendment',
  created_at: '2026-02-01T00:00:00Z', effective_date: '2026-02-01' } as DocumentPrecedenceRecord;
const relationships: DocumentRelationshipRecord[] = [{ id: 'e', project_id: 'p', source_document_id: 'a2', target_document_id: 'base',
  relationship_type: 'amends' }];
const QUAL = 'The base agreement ceiling of $833,640 is provisional; final compensation will be set in a later signed schedule.';
const precedence = {
  documents: [base, amendment], relationships, families: resolveDocumentPrecedence({ documents: [base, amendment], relationships }),
  ceilingQualifications: [{ documentId: 'a2', publicationId: 'pa', generationId: 'ga', pageNumber: 1, sentence: QUAL,
    availability: 'current' as const, generationStatus: 'complete' }],
};
const observed = (documentId: string, amount: number | null, publicationId: string, generationId: string): GovernedDocument => ({
  documentId, status: 'complete', coverage: 'complete', inventory: { state: 'complete', candidateCount: 1, eligibleCount: amount == null ? 0 : 1 },
  publicationId, generationId, sourceSha256: 'a'.repeat(64), duplicateOfDocumentId: null, coverageSource: 'a2_normalization', withheld: [],
  facts: amount == null ? [] : [{ id: 'f-' + documentId, documentId, scope: 'governing', publicationId, generationId, candidateOrdinal: null,
    fieldKey: 'nte_amount', fieldType: 'number', valueNumber: amount, valueText: null, valueDate: null, valueBoolean: null, source: 'evidence_v1' }],
} as unknown as GovernedDocument);
const facts = { projectId: 'p', status: 'read' as const, documents: [observed('base', 833640, 'pb', 'gb'), observed('a2', null, 'pa', 'ga')] };
const baseCorrection: HumanCorrection = { documentId: 'base', fieldKey: 'nte_amount', overrideId: 'o1', value: 833640,
  displaySource: 'human_corrected', machine: 'governing', sourceBinding: 'current' } as HumanCorrection;

const present = (corrections: HumanCorrection[]) => readContractCeilingPresentation({} as never, { organizationId: 'org', projectId: 'p' },
  precedence as never, { facts: facts as never, corrections });

describe('contract ceiling presentation keeps the unresolved explanation (S3)', () => {
  beforeEach(() => { loadPrecedence.mockResolvedValue(precedence); });

  it('without a correction: the amendment qualifies the base ceiling', async () => {
    expect(await present([])).toMatchObject({ kind: 'applicability_unresolved', documentId: 'a2', statedDocumentId: 'base',
      statedAmount: 833640, condition: QUAL });
  });

  it('a correction on the base does not suppress the amendment\'s explanation, and says the stated amount is operator-corrected', async () => {
    expect(await present([baseCorrection])).toMatchObject({ kind: 'applicability_unresolved', documentId: 'a2', statedDocumentId: 'base',
      statedAmount: 833640, statedOrigin: 'human_correction', condition: QUAL });
  });

  it('a correction on the deciding amendment settles the ceiling: no unresolved notice', async () => {
    expect(await present([{ ...baseCorrection, documentId: 'a2', overrideId: 'o2', machine: 'absent' }])).toBeNull();
  });
});
