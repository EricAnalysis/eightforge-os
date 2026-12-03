/**
 * V1 authority remediation, Codex audit A-04: a reference-only pricing
 * document is evidence, never governing pricing. It must not become the
 * Validator's governing schedule through the rate_sheet family, by being the
 * only eligible source, or as an "amendment" that supplies the NTE first.
 * (A-03 closure: the former override-plus-rank-1 exception is withdrawn; no
 * existing record makes that selection an authorized decision.) Families here
 * come from the real precedence resolver.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import { buildContractPricingExecution, buildDocumentIdsByFamily } from '@/lib/validator/projectValidator';
import { resolveDocumentPrecedence, resolveDocumentTruthCategoryIds, type DocumentPrecedenceRecord } from '@/lib/documentPrecedence';
import type { ValidatorDocumentRow, ValidatorFactRecord, ValidatorLegacyExtractionRow } from '@/lib/validator/shared';

const PROJECT = 'project-1';
const rateRow = () => ({
  row_id: 'structural_table:pdf:table:p2:t3:r1', description: 'Vegetative Collect, Remove & Haul ROW to DMS 0 to 15 Miles',
  unit: 'Cubic Yard', rate: 27, category: 'Vegetative Collect, Remove & Haul', source_category: 'Vegetative Collect, Remove & Haul',
  canonical_category: 'vegetative', category_confidence: 0.92, page: 2, source_anchor_ids: ['anchor:p2:t3:r1'],
  rate_raw: 'Vegetative Collect, Remove & Haul | ROW to DMS 0 to 15 Miles | Cubic Yard | $27.00',
  material_type: 'Vegetative Collect, Remove & Haul', unit_type: 'Cubic Yard', rate_amount: 27,
});
const contract = (extra: Record<string, unknown> = {}) => ({ id: 'contract', project_id: PROJECT, title: 'Base contract', name: 'contract.pdf',
  document_type: 'contract', created_at: '2026-05-01T00:00:00.000Z',
  intelligence_trace: { classification: { family: 'contract' }, contract_analysis: { rate_schedule_rows: [] } }, ...extra });
const sheet = (id: string, extra: Record<string, unknown> = {}) => ({ id, project_id: PROJECT, title: `${id} price sheet`, name: `${id}.pdf`,
  document_type: 'price_sheet', created_at: '2026-06-16T00:00:00.000Z',
  intelligence_trace: { classification: { family: 'pricing' }, contract_analysis: { rate_schedule_rows: [rateRow()] } }, ...extra });

function governance(documents: Array<Record<string, unknown>>) {
  const families = resolveDocumentPrecedence({ documents: documents as unknown as DocumentPrecedenceRecord[] });
  const { truthCategoryDocumentIds } = buildDocumentIdsByFamily(documents as unknown as ValidatorDocumentRow[], families, []);
  return buildContractPricingExecution({
    documents: documents as unknown as ValidatorDocumentRow[], factsByDocumentId: new Map<string, ValidatorFactRecord[]>(),
    legacyRowsByDocumentId: new Map<string, ValidatorLegacyExtractionRow>(), truthCategoryDocumentIds, precedenceFamilies: families,
    documentRelationships: [], excludedValidationDocumentIds: new Set<string>(), sourceIdentityStoreState: 'read', sourceIdentityReadError: null,
  }).scheduleGovernance;
}

describe('reference-only pricing never governs the Validator schedule (A-04)', () => {
  it('a lone reference-only rate sheet is not the governing schedule', () => {
    assert.equal(governance([sheet('ref', { authority_status: 'reference_only' })]), null);
  });

  it('two reference-only sheets: neither governs by recency', () => {
    assert.equal(governance([sheet('ref-a', { authority_status: 'reference_only' }),
      sheet('ref-b', { authority_status: 'reference_only', created_at: '2026-09-01T00:00:00.000Z' })]), null);
  });

  it('a governing rate sheet keeps governing beside a newer reference-only sheet', () => {
    const g = governance([sheet('signed'), sheet('ref', { authority_status: 'reference_only', created_at: '2026-09-01T00:00:00.000Z' })]);
    assert.equal(g?.documentId, 'signed');
  });

  // [V1 authority closure A-03] Formerly "an explicit operator selection
  // (override, rank 1) of the reference-only sheet governs". Rank 1 is not an
  // authorized, audited decision (generic reorder assigns it), so the flag and
  // rank no longer give a reference-only document authority.
  it('rank 1 with the override flag does not make a reference-only sheet govern (A-03)', () => {
    const g = governance([sheet('ref', { authority_status: 'reference_only', operator_override_precedence: true, precedence_rank: 1 })]);
    assert.equal(g, null);
  });

  it('a side-effect override flag (rank 2) does not authorize it', () => {
    assert.equal(governance([sheet('ref', { authority_status: 'reference_only', operator_override_precedence: true, precedence_rank: 2 })]), null);
  });

  it('superseded and archived rate sheets never govern alone', () => {
    assert.equal(governance([sheet('old', { authority_status: 'superseded' })]), null);
    assert.equal(governance([sheet('old', { authority_status: 'archived' })]), null);
  });

  it('with no pricing document there is no governing schedule', () => {
    assert.equal(governance([]), null);
  });

  it('control: an eligible contract still governs its own pricing beside a reference-only sheet', () => {
    assert.equal(governance([contract(), sheet('ref', { authority_status: 'reference_only' })])?.documentId, 'contract');
  });
});

describe('reference-only amendments never supply contract terms first (A-04)', () => {
  it('a reference-only amendment is not an amendment source; an active one is', () => {
    const docs = [
      { id: 'base', project_id: PROJECT, title: 'Contract', name: 'c.pdf', document_type: 'contract', created_at: '2026-01-01T00:00:00Z' },
      { id: 'email', project_id: PROJECT, title: 'Contract Amendment 1 (email)', name: 'a.pdf', document_type: 'contract',
        document_subtype: 'amendment', authority_status: 'reference_only', created_at: '2026-08-28T00:00:00Z' },
      { id: 'amend', project_id: PROJECT, title: 'Contract Amendment 2', name: 'b.pdf', document_type: 'contract',
        document_subtype: 'amendment', created_at: '2026-09-01T00:00:00Z' },
    ];
    const ids = resolveDocumentTruthCategoryIds({ families: resolveDocumentPrecedence({ documents: docs as unknown as DocumentPrecedenceRecord[] }) });
    assert.equal(ids.amendments.includes('email'), false, 'reference-only correspondence is never an amendment source');
    assert.equal(ids.amendments.includes('amend'), true, 'an active amendment still is');
  });
});

describe('governed rate authority eligibility (A-04, governed-facts route)', () => {
  it('only active, non-reference documents (or an explicit selection) count toward the governing rate authority', async () => {
    const { isRateAuthorityEligibleDocument } = await import('@/lib/documentPrecedence');
    assert.equal(isRateAuthorityEligibleDocument({ authority_status: null }), true);
    assert.equal(isRateAuthorityEligibleDocument({ authority_status: 'active' }), true);
    assert.equal(isRateAuthorityEligibleDocument({ authority_status: 'reference_only' }), false);
    assert.equal(isRateAuthorityEligibleDocument({ authority_status: 'reference_only', operator_override_precedence: true, precedence_rank: 2 }), false);
    // [A-03] formerly true: rank 1 is not an authorized decision.
    assert.equal(isRateAuthorityEligibleDocument({ authority_status: 'reference_only', operator_override_precedence: true, precedence_rank: 1 }), false);
    assert.equal(isRateAuthorityEligibleDocument({ authority_status: 'superseded' }), false);
    assert.equal(isRateAuthorityEligibleDocument({ authority_status: 'archived' }), false);
  });
});
