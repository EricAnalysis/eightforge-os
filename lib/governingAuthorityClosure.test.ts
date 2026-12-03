/**
 * V1 final authority closure — A-03 (governing authority decision), OD-1
 * (inactive-document fallback) and the pricing-authority controls.
 *
 * Invariants under test, all through the one shared predicate
 * `isCurrentGoverningEligibleDocument` in lib/documentPrecedence.ts:
 *   - A reference-only document never governs any family. Rank 1 and the
 *     override flag are not an authorized, audited decision (A-03).
 *   - A superseded or archived document never becomes the current governing
 *     source because no active document exists (OD-1); it stays evidence.
 *   - Precedence, Project Truth (legacy and governed) and the Validator agree.
 *   - Verified rate rows never confer governing-document authority.
 *
 * Families come from the real precedence resolver; Project Truth and the
 * Validator are the production builders. Nothing here is mocked.
 */
import assert from 'node:assert/strict';
import { describe, expect, it } from 'vitest';

import {
  isCurrentGoverningEligibleDocument,
  isRateAuthorityEligibleDocument,
  resolveDocumentPrecedence,
  resolveDocumentTruthCategoryIds,
  type DocumentPrecedenceRecord,
  type DocumentRelationshipRecord,
} from '@/lib/documentPrecedence';
import { resolveCanonicalProjectTruthSections } from '@/lib/projectFacts';
import { buildContractPricingExecution, buildDocumentIdsByFamily } from '@/lib/validator/projectValidator';
import type { ValidatorDocumentRow, ValidatorFactRecord, ValidatorLegacyExtractionRow } from '@/lib/validator/shared';
import {
  interpretScopedRateRows,
  summarizeGovernedRateAuthority,
  type GovernedDocument,
  type GovernedFact,
  type ScopedRateRowReadRow,
} from '@/lib/canonical/governedFacts';

const PROJECT = 'project-a';

type Doc = DocumentPrecedenceRecord & Record<string, unknown>;

const contractDoc = (id: string, extra: Partial<Doc> = {}): Doc => ({
  id, project_id: PROJECT, title: id, name: `${id}.pdf`, document_type: 'contract',
  created_at: '2026-01-01T00:00:00.000Z',
  intelligence_trace: { classification: { family: 'contract' }, contract_analysis: { rate_schedule_rows: [] } },
  ...extra,
});
const rateRow = () => ({
  row_id: 'structural_table:pdf:table:p2:t3:r1', description: 'Vegetative Collect, Remove & Haul ROW to DMS 0 to 15 Miles',
  unit: 'Cubic Yard', rate: 27, category: 'Vegetative Collect, Remove & Haul', source_category: 'Vegetative Collect, Remove & Haul',
  canonical_category: 'vegetative', category_confidence: 0.92, page: 2, source_anchor_ids: ['anchor:p2:t3:r1'],
  rate_raw: 'Vegetative Collect, Remove & Haul | ROW to DMS 0 to 15 Miles | Cubic Yard | $27.00',
  material_type: 'Vegetative Collect, Remove & Haul', unit_type: 'Cubic Yard', rate_amount: 27,
});
const sheetDoc = (id: string, extra: Partial<Doc> = {}): Doc => ({
  id, project_id: PROJECT, title: `${id} price sheet`, name: `${id}.pdf`, document_type: 'price_sheet',
  created_at: '2026-06-16T00:00:00.000Z',
  intelligence_trace: { classification: { family: 'pricing' }, contract_analysis: { rate_schedule_rows: [rateRow()] } },
  ...extra,
});
const rel = (source: string, target: string, type: string, projectId: string | null = PROJECT): DocumentRelationshipRecord => ({
  id: `${source}:${type}:${target}`, project_id: projectId, source_document_id: source, target_document_id: target,
  relationship_type: type,
});

function families(documents: Doc[], relationships: DocumentRelationshipRecord[] = []) {
  return resolveDocumentPrecedence({ documents, relationships });
}
function governingId(documents: Doc[], family: string, relationships: DocumentRelationshipRecord[] = []) {
  return families(documents, relationships).find((f) => f.family === family)?.governing_document_id ?? null;
}
/** The Validator's governing pricing schedule (production builder). */
function validatorSchedule(documents: Doc[], relationships: DocumentRelationshipRecord[] = []) {
  const precedence = families(documents, relationships);
  const rows = documents as unknown as ValidatorDocumentRow[];
  const { truthCategoryDocumentIds } = buildDocumentIdsByFamily(rows, precedence, relationships);
  return buildContractPricingExecution({
    documents: rows, factsByDocumentId: new Map<string, ValidatorFactRecord[]>(),
    legacyRowsByDocumentId: new Map<string, ValidatorLegacyExtractionRow>(), truthCategoryDocumentIds,
    precedenceFamilies: precedence, documentRelationships: relationships, excludedValidationDocumentIds: new Set<string>(),
    sourceIdentityStoreState: 'read', sourceIdentityReadError: null,
  }).scheduleGovernance?.documentId ?? null;
}
/** The Validator's contract identity (the document it reads contract terms from). */
function validatorContract(documents: Doc[], relationships: DocumentRelationshipRecord[] = []) {
  const precedence = families(documents, relationships);
  const ids = buildDocumentIdsByFamily(documents as unknown as ValidatorDocumentRow[], precedence, relationships);
  return { contract: ids.truthCategoryDocumentIds.contract_identity[0] ?? null, familyContract: ids.familyDocumentIds.contract };
}
function truthRow(documents: Doc[], key: string, extra: Record<string, unknown> = {}) {
  return resolveCanonicalProjectTruthSections({ documents: documents as never, ...extra })
    .flatMap((section) => section.rows).find((row) => row.key === key) ?? null;
}

describe('A-03: rank 1 is not an authorized governing decision', () => {
  it('rank 1 without authority: a reference-only document with override + rank 1 governs no family', () => {
    const selected = { authority_status: 'reference_only', operator_override_precedence: true, precedence_rank: 1 } as const;
    assert.equal(governingId([contractDoc('signed'), contractDoc('ref', selected)], 'contract'), 'signed');
    assert.equal(governingId([contractDoc('ref', selected)], 'contract'), null);
    assert.equal(governingId([sheetDoc('ref', selected)], 'rate_sheet'), null);
    assert.equal(governingId([contractDoc('p', { ...selected, document_type: 'permit' })], 'permit'), null);
    assert.equal(isCurrentGoverningEligibleDocument(selected), false);
  });

  it('authorized governing selection: an explicit operator selection between active documents still governs', () => {
    const docs = [
      contractDoc('older', { operator_override_precedence: true, precedence_rank: 1, created_at: '2026-01-01T00:00:00.000Z' }),
      contractDoc('newer', { operator_override_precedence: true, precedence_rank: 2, created_at: '2026-05-01T00:00:00.000Z' }),
    ];
    const contract = families(docs).find((f) => f.family === 'contract');
    assert.equal(contract?.governing_document_id, 'older');
    assert.equal(contract?.governing_reason, 'operator_override');
    assert.equal(validatorContract(docs).contract, 'older');
  });

  it('revoked decision: clearing the selection returns the family to ordinary precedence', () => {
    const docs = [
      contractDoc('older', { operator_override_precedence: false, precedence_rank: null, created_at: '2026-01-01T00:00:00.000Z' }),
      contractDoc('newer', { operator_override_precedence: false, precedence_rank: null, created_at: '2026-05-01T00:00:00.000Z' }),
    ];
    const contract = families(docs).find((f) => f.family === 'contract');
    assert.equal(contract?.governing_document_id, 'newer');
    assert.notEqual(contract?.governing_reason, 'operator_override');
  });

  it('a reclassification to reference-only retiring a stale rank 1 cannot keep authority', () => {
    // The precedence route used to keep the old override/rank on reclassification.
    const docs = [
      contractDoc('was-chosen', { authority_status: 'reference_only', operator_override_precedence: true, precedence_rank: 1 }),
      contractDoc('signed', { operator_override_precedence: true, precedence_rank: 2 }),
    ];
    assert.equal(governingId(docs, 'contract'), 'signed');
    assert.equal(validatorContract(docs).contract, 'signed');
    assert.equal(truthRow(docs, 'governing_contract')?.value, 'signed');
  });

  it('conflicting governing selections resolve deterministically and never to a reference-only document', () => {
    const a = contractDoc('a', { operator_override_precedence: true, precedence_rank: 1, created_at: '2026-01-01T00:00:00.000Z' });
    const b = contractDoc('b', { operator_override_precedence: true, precedence_rank: 1, created_at: '2026-03-01T00:00:00.000Z' });
    const ref = contractDoc('ref', { authority_status: 'reference_only', operator_override_precedence: true, precedence_rank: 1,
      created_at: '2026-09-01T00:00:00.000Z' });
    const forward = governingId([a, b, ref], 'contract');
    const reverse = governingId([ref, b, a], 'contract');
    assert.equal(forward, reverse, 'input order never changes the decision');
    assert.notEqual(forward, 'ref');
    assert.ok(forward === 'a' || forward === 'b');
  });

  it('stale source generation: a precedence selection never makes a stale governed generation serve', () => {
    const fact = { id: 'f1', documentId: 'signed', scope: 'governing', publicationId: 'p1', generationId: 'g1',
      candidateOrdinal: null, fieldKey: 'nte_amount', fieldType: 'number', valueText: null, valueNumber: 150000,
      valueDate: null, valueBoolean: null, source: 'evidence_v1' } as unknown as GovernedFact;
    const governed = (status: string, facts: GovernedFact[]) => ({
      rateAuthority: { state: 'none' as const, governingRows: 0, verifiedScopedRows: 0, reviewRequiredRows: 0, incompleteDocumentIds: [] },
      completeness: { state: 'incomplete', reasons: [], counts: { documents: 1, contributing: 1, complete: 0, partial: 0, unproven: 0,
        nonserving: 0, duplicates: 0, verifiedFacts: 0, withheldFacts: 0 } },
      documents: [{ documentId: 'signed', status, coverage: status === 'complete' ? 'complete' : 'nonserving',
        inventory: { state: 'complete', candidateCount: 1, eligibleCount: facts.length }, publicationId: 'p1', generationId: 'g1',
        sourceSha256: 'a'.repeat(64), duplicateOfDocumentId: null, coverageSource: 'a2_normalization', facts } as unknown as GovernedDocument],
      corrections: [],
    });
    const docs = [contractDoc('signed', { operator_override_precedence: true, precedence_rank: 1 })];
    expect(truthRow(docs, 'contract_ceiling', { governedAuthority: governed('stale', []) })).toMatchObject({ value: 'Unavailable' });
    expect(truthRow(docs, 'contract_ceiling', { governedAuthority: governed('complete', [fact]) })).toMatchObject({ value: '$150,000' });
  });

  it('cross-project: relationships and stored ids from another project never elevate a document', () => {
    const docs = [contractDoc('signed'), contractDoc('ref', { authority_status: 'reference_only' })];
    assert.equal(governingId(docs, 'contract', [rel('ref', 'signed', 'supersedes', 'project-b')]), 'signed');
    // A stored contract id naming a document outside this project's document set is not found, never trusted.
    expect(truthRow([contractDoc('ref', { authority_status: 'reference_only' })], 'governing_contract',
      { validationSummary: { contract_document_id: 'doc-in-project-b' } })?.value).not.toBe('doc-in-project-b');
  });
});

describe('OD-1: superseded and archived documents are history, not current authority', () => {
  for (const status of ['superseded', 'archived'] as const) {
    it(`only a ${status} contract exists: no current governing contract anywhere`, () => {
      const docs = [contractDoc('lone', { authority_status: status, operator_override_precedence: true, precedence_rank: 1 })];
      assert.equal(governingId(docs, 'contract'), null);
      assert.equal(validatorContract(docs).contract, null);
      assert.deepEqual(validatorContract(docs).familyContract, []);
      const row = truthRow(docs, 'governing_contract', { validationSummary: { contract_document_id: 'lone' } });
      assert.notEqual(row?.value, 'lone');
    });
  }

  it('an active replacement exists: it governs; the superseded original stays considered evidence', () => {
    const docs = [
      contractDoc('original', { authority_status: 'superseded', created_at: '2026-01-01T00:00:00.000Z' }),
      contractDoc('replacement', { document_subtype: 'replacement_contract', created_at: '2026-04-01T00:00:00.000Z' }),
    ];
    const relationships = [rel('replacement', 'original', 'supersedes')];
    const contract = families(docs, relationships).find((f) => f.family === 'contract');
    assert.equal(contract?.governing_document_id, 'replacement');
    assert.deepEqual(contract?.considered_document_ids.slice().sort(), ['original', 'replacement']);
    assert.equal(validatorContract(docs, relationships).contract, 'replacement');
  });

  it('a reference-only document plus an archived contract: neither governs', () => {
    const docs = [
      contractDoc('archived', { authority_status: 'archived' }),
      contractDoc('ref', { authority_status: 'reference_only' }),
    ];
    assert.equal(governingId(docs, 'contract'), null);
    assert.equal(validatorContract(docs).contract, null);
    const row = truthRow(docs, 'governing_contract');
    assert.ok(row?.value !== 'archived' && row?.value !== 'ref');
  });

  it('historical source lookup: inactive records keep their identity, status and order in the family', () => {
    const docs = [
      contractDoc('archived', { authority_status: 'archived', created_at: '2025-01-01T00:00:00.000Z' }),
      contractDoc('superseded', { authority_status: 'superseded', created_at: '2025-06-01T00:00:00.000Z' }),
    ];
    const contract = families(docs).find((f) => f.family === 'contract');
    assert.equal(contract?.governing_document_id, null);
    assert.deepEqual(contract?.documents.map((d) => [d.id, d.authority_status]), [
      ['superseded', 'superseded'], ['archived', 'archived'],
    ]);
  });

  it('Validator pricing: a lone superseded or archived rate sheet never prices; an active one does', () => {
    assert.equal(validatorSchedule([sheetDoc('old', { authority_status: 'superseded' })]), null);
    assert.equal(validatorSchedule([sheetDoc('old', { authority_status: 'archived' })]), null);
    assert.equal(validatorSchedule([sheetDoc('current')]), 'current');
  });

  it('inactive amendments supply no current amended terms', () => {
    const docs = [
      contractDoc('base'),
      contractDoc('amend-old', { document_subtype: 'amendment', authority_status: 'superseded' }),
    ];
    const ids = resolveDocumentTruthCategoryIds({ families: families(docs) });
    assert.equal(ids.amendments.includes('amend-old'), false);
    assert.equal(ids.amendments.includes('base'), true);
  });
});

describe('Pricing authority: Validator and Project Truth agree on the governing source', () => {
  function agree(documents: Doc[], relationships: DocumentRelationshipRecord[] = []) {
    const validator = validatorSchedule(documents, relationships);
    const eligible = documents.filter((d) => isRateAuthorityEligibleDocument(d)).map((d) => d.id);
    return { validator, eligible };
  }

  it('reference-only schedule without approval: neither consumer treats it as pricing authority', () => {
    const docs = [sheetDoc('ref', { authority_status: 'reference_only' })];
    const { validator, eligible } = agree(docs);
    assert.equal(validator, null);
    assert.deepEqual(eligible, []);
    // Legacy Project Truth pricing context no longer reports a schedule from it.
    const contractWithAttachment = [contractDoc('signed'), ...docs];
    const row = truthRow(contractWithAttachment, 'pricing_context',
      { documentRelationships: [rel('ref', 'signed', 'attached_to')] });
    expect(row?.value ?? '').not.toContain('ref price sheet');
  });

  it('explicitly authorized rate schedule: an active sheet selected by the operator governs for both', () => {
    const docs = [
      sheetDoc('chosen', { operator_override_precedence: true, precedence_rank: 1, created_at: '2026-01-01T00:00:00.000Z' }),
      sheetDoc('other', { operator_override_precedence: true, precedence_rank: 2, created_at: '2026-09-01T00:00:00.000Z' }),
    ];
    assert.equal(validatorSchedule(docs), 'chosen');
    assert.equal(governingId(docs, 'rate_sheet'), 'chosen');
  });

  it('superseded and archived schedules: excluded by both', () => {
    for (const status of ['superseded', 'archived']) {
      const docs = [sheetDoc('old', { authority_status: status }), sheetDoc('current', { created_at: '2026-01-01T00:00:00.000Z' })];
      const { validator, eligible } = agree(docs);
      assert.equal(validator, 'current', status);
      assert.deepEqual(eligible, ['current'], status);
    }
  });

  it('cross-project and cross-tenant references: an attachment edge from another project grants nothing', () => {
    const docs = [contractDoc('signed'), sheetDoc('ref', { authority_status: 'reference_only' })];
    assert.equal(validatorSchedule(docs, [rel('ref', 'signed', 'attached_to', 'project-b')]), 'signed');
    assert.equal(validatorSchedule(docs, [rel('ref', 'signed', 'attached_to', null)]), 'signed');
  });

  it('conflicting active rate schedules: upload recency never settles which one governs pricing', () => {
    const a = sheetDoc('sheet-a', { created_at: '2026-01-01T00:00:00.000Z' });
    const b = sheetDoc('sheet-b', { created_at: '2026-02-01T00:00:00.000Z' });
    assert.equal(families([a, b]).find((f) => f.family === 'rate_sheet')?.governing_reason, 'upload_recency_fallback');
    assert.equal(validatorSchedule([a, b]), null);
    assert.equal(validatorSchedule([b, a]), null);
    // A real discriminator (effective date) still resolves it, order-independently.
    const dated = sheetDoc('sheet-a', { created_at: '2026-01-01T00:00:00.000Z', effective_date: '2026-05-01' });
    assert.equal(validatorSchedule([dated, b]), 'sheet-a');
    assert.equal(validatorSchedule([b, dated]), 'sheet-a');
  });

  it('missing governing schedule: no pricing document means no schedule for either consumer', () => {
    assert.equal(validatorSchedule([contractDoc('signed', { authority_status: 'archived' })]), null);
    assert.equal(summarizeGovernedRateAuthority([]).state, 'none');
  });

  it('partial verified rate facts are not a governing schedule, and verified rows never confer document authority', () => {
    const row = (ordinal: number, scope: string, verdict: string | null, rate: number | null): ScopedRateRowReadRow => ({
      publication_status: 'evidence_qualified_partial', publication_id: 'p1', generation_id: 'g1', schedule_authority: 'incomplete',
      candidate_count: 2, eligible_count: 1, candidate_ordinal: ordinal, row_scope: scope, evidence_verdict: verdict,
      withholding_reason: scope === 'review_required' ? 'claim_value_incomplete' : null, row_fact: { rate },
    });
    const schedule = interpretScopedRateRows('sheet', [row(1, 'verified_scoped', 'verified', 27), row(2, 'review_required', null, null)]);
    assert.equal(schedule.scheduleAuthority, 'incomplete');
    assert.equal(summarizeGovernedRateAuthority([schedule]).state, 'incomplete');
    // Fully verified rows on a reference-only document still do not make it eligible.
    assert.equal(isRateAuthorityEligibleDocument({ authority_status: 'reference_only', operator_override_precedence: true, precedence_rank: 1 }), false);
  });
});
