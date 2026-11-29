import { describe, expect, it } from 'vitest';
import type { DocumentRelationshipRecord, ResolvedDocumentPrecedenceFamily } from '@/lib/documentPrecedence';
import { governContractAnalysisD1 } from '@/lib/canonical/d1ContractFields';
import type { ContractAnalysisResult } from '@/lib/contracts/types';
import { buildContractPricingExecution, buildDocumentIdsByFamily, buildFactsByDocumentId } from '@/lib/validator/projectValidator';
import type { ValidatorDocumentRow, ValidatorFactRecord, ValidatorLegacyExtractionRow } from '@/lib/validator/shared';

// Gate 3 D1 (20261117210000): under guarded A2 serving the Validator takes D1
// contract fields (dates, parties) only from the governed inventory or an
// authorized human correction - never from the persisted contract analysis or
// the trace facts, which carry the extractor's unproven values (Golden: the
// emergency-declaration date as effective AND expiration; TDOT: "Billing
// Address" as owner).
const CONTRACT_ID = 'contract-doc';
const field = (fieldId: string, value: string) => ({ field_id: fieldId, label: fieldId, object_family: 'contract_identity',
  value_type: 'text', value, state: 'explicit', criticality: 'high', confidence: 0.7, evidence_anchors: [],
  source_fact_ids: [fieldId], pattern_ids: [], notes: [] });
const staleAnalysis = {
  rate_schedule_rows: [],
  contract_identity: {
    effective_date: field('effective_date', '2026-01-24'),
    owner_name: field('owner_name', 'Billing Address'),
    contractor_name: field('contractor_name', 'PHILLIPS HEAVY INC'),
    contract_number: field('contract_number', 'SWC 820'),
  },
  term_model: { expiration_date: field('expiration_date', '2026-01-24') },
};

function contract(): ValidatorDocumentRow {
  return { id: CONTRACT_ID, project_id: 'project-1', title: 'Base contract', name: 'contract.pdf', document_type: 'contract',
    created_at: '2026-05-01T00:00:00.000Z',
    intelligence_trace: { classification: { family: 'contract' }, contract_analysis: staleAnalysis,
      facts: { effective_date: '2026-01-24', expiration_date: '2026-01-24', owner_name: 'Billing Address', rate_row_count: 0 } },
  } as unknown as ValidatorDocumentRow;
}
const families = [{ family: 'contract', label: 'Contract', governing_document_id: CONTRACT_ID, governing_reason: null,
  governing_reason_detail: null, has_operator_override: false, considered_document_ids: [CONTRACT_ID],
  documents: [{ id: CONTRACT_ID, resolved_subtype: 'base_contract', document_type: 'contract', authority_status: null, effective_date: null }],
}] as unknown as ResolvedDocumentPrecedenceFamily[];

const fact = (key: string, value: string, source: ValidatorFactRecord['source']): ValidatorFactRecord =>
  ({ id: `${CONTRACT_ID}:${source}:${key}`, document_id: CONTRACT_ID, key, value, source, field_type: 'text', evidence: [] }) as unknown as ValidatorFactRecord;

function execute(guarded: boolean, facts: ValidatorFactRecord[] = []) {
  const documents = [contract()];
  const relationships: DocumentRelationshipRecord[] = [];
  const { truthCategoryDocumentIds } = buildDocumentIdsByFamily(documents, families, relationships);
  return buildContractPricingExecution({
    documents, factsByDocumentId: new Map([[CONTRACT_ID, facts]]),
    legacyRowsByDocumentId: new Map<string, ValidatorLegacyExtractionRow>(), truthCategoryDocumentIds,
    precedenceFamilies: families, documentRelationships: relationships, excludedValidationDocumentIds: new Set<string>(),
    sourceIdentityStoreState: 'read', sourceIdentityReadError: null,
    guardedContractRateRows: guarded ? new Map() : null,
  }).contractValidationContext?.analysis;
}

describe('Gate 3 D1: Validator contract analysis under guarded serving', () => {
  it('legacy (guarded off) keeps the persisted analysis unchanged', () => {
    const analysis = execute(false);
    expect(analysis?.contract_identity.effective_date?.value).toBe('2026-01-24');
    expect(analysis?.contract_identity.owner_name?.value).toBe('Billing Address');
  });

  it('admitted but absent from the governed inventory: the stale trace value is removed, not kept or asserted absent', () => {
    const analysis = execute(true);
    expect(analysis?.contract_identity.effective_date).toBeUndefined();
    expect(analysis?.contract_identity.owner_name).toBeUndefined();
    expect(analysis?.contract_identity.contractor_name).toBeUndefined();
    expect(analysis?.term_model.expiration_date).toBeUndefined();
    // A non-D1 field is untouched.
    expect(analysis?.contract_identity.contract_number?.value).toBe('SWC 820');
  });

  it('a governed date replaces the analysis value; trace and blob facts never qualify', () => {
    const analysis = execute(true, [
      fact('effective_date', '2026-02-09', 'normalized_row'),
      fact('expiration_date', '2026-01-24', 'canonical_contract_intelligence'),
      fact('owner_name', 'Billing Address', 'legacy_structured_field'),
    ]);
    expect(analysis?.contract_identity.effective_date?.value).toBe('2026-02-09');
    expect(analysis?.term_model.expiration_date).toBeUndefined();
    expect(analysis?.contract_identity.owner_name).toBeUndefined();
  });

  it('an authorized human correction wins over the governed row', () => {
    const analysis = execute(true, [
      fact('expiration_date', '2026-04-24', 'normalized_row'),
      fact('expiration_date', '2026-05-10', 'human_override'),
      fact('contractor_name', 'Phillips Heavy, Inc.', 'human_override'),
    ]);
    expect(analysis?.term_model.expiration_date?.value).toBe('2026-05-10');
    expect(analysis?.contract_identity.contractor_name?.value).toBe('Phillips Heavy, Inc.');
  });

  // V1 R-10: a review is not a correction. The Validator no longer emits review
  // facts at all; even one injected directly does not rank over the governed row.
  it('R-10: a review fact never ranks as a D1 correction', () => {
    const analysis = execute(true, [
      fact('expiration_date', '2026-04-24', 'normalized_row'),
      fact('expiration_date', '2026-05-10', 'human_review'),
    ]);
    expect(analysis?.term_model.expiration_date?.value).toBe('2026-04-24');
  });

  it('governContractAnalysisD1 never adds a field the analysis did not carry', () => {
    const governed = governContractAnalysisD1({ contract_identity: {}, term_model: {} } as unknown as ContractAnalysisResult,
      new Map([['effective_date', { value: '2026-02-09', origin: 'governed' as const }]]));
    expect(governed.contract_identity).toEqual({});
  });
});

describe('Gate 3 D1: trace facts under guarded serving', () => {
  const build = (injectLegacyBlobFacts?: boolean) => buildFactsByDocumentId({
    documents: [contract()] as unknown as Parameters<typeof buildFactsByDocumentId>[0]['documents'],
    factRows: [], legacyRowsByDocumentId: new Map(), overrideRows: [], reviewRows: [],
    ...(injectLegacyBlobFacts === undefined ? {} : { injectLegacyBlobFacts }),
  }).allFacts.filter((f) => (f as { source?: string }).source === 'canonical_contract_intelligence').map((f) => f.key).sort();

  it('keeps every trace fact in legacy mode', () => {
    expect(build()).toEqual(['effective_date', 'expiration_date', 'owner_name', 'rate_row_count']);
  });

  it('drops D1 trace facts and keeps the rest under guarded serving', () => {
    expect(build(false)).toEqual(['rate_row_count']);
  });
});
