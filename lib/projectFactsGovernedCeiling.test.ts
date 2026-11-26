import { describe, expect, it } from 'vitest';
import type { GovernedDocument, GovernedFact, HumanCorrection, ProjectCompleteness } from '@/lib/canonical/governedFacts';
import { summaryEvidenceOver, withCurrentTraces } from '@/lib/__fixtures__/storedSummaryEvidence';
import { resolveCanonicalProjectTruthSections } from '@/lib/projectFacts';

// V1 authority remediation, Codex audit A-01: under governed serving the
// contract ceiling must come only from the contract's current governed fact or
// an authorized human correction. The extractor trace, the analysis blob and the
// Validator's persisted project facts carry unproven values and must never
// resolve the ceiling while the governed authority withholds it.
const CONTRACT = 'contract-doc-1';
const contractDocument = {
  current_source_sha256: '5'.repeat(64),
  id: CONTRACT, title: 'Governing Contract', name: 'contract.pdf', created_at: '2026-02-09T10:00:00Z', document_type: 'contract',
  intelligence_trace: { classification: { family: 'contract' }, facts: { nte_amount: 10000, contract_ceiling: 10000 } },
};
// V1 final closure (Codex G-01/G-02): the summary was computed on the contract's
// current source, which its run recorded.
const SOURCE = '5'.repeat(64);
const summaryWithPersistedNte = { nte_amount: 999999, contract_document_id: CONTRACT,
  source_identity: { version: 'validator_source_identity_v1', documents: { [CONTRACT]: SOURCE } },
  // V1 final authority acceptance: and the evidence set that run recorded.
  evidence_set: summaryEvidenceOver([contractDocument], CONTRACT) };
const completeness = (state: ProjectCompleteness['state']): ProjectCompleteness => ({
  state, reasons: [], counts: { documents: 1, contributing: 1, complete: 0, partial: 0, unproven: 0, nonserving: 0,
    duplicates: 0, verifiedFacts: 0, withheldFacts: 0 },
});
const fact = (valueNumber: number, scope: GovernedFact['scope'] = 'governing'): GovernedFact => ({
  id: 'f1', documentId: CONTRACT, scope, publicationId: 'p1', generationId: 'g1', candidateOrdinal: null, fieldKey: 'nte_amount',
  fieldType: 'number', valueText: null, valueNumber, valueDate: null, valueBoolean: null, source: 'evidence_v1',
} as GovernedFact);
const governedDoc = (status: string, facts: GovernedFact[], duplicateOfDocumentId: string | null = null): GovernedDocument => ({
  documentId: CONTRACT, status, coverage: status === 'complete' ? 'complete' : 'nonserving', inventory: { state: 'complete', candidateCount: 1, eligibleCount: facts.length },
  publicationId: 'p1', generationId: 'g1', sourceSha256: 'a'.repeat(64), duplicateOfDocumentId, coverageSource: 'a2_normalization', facts,
} as unknown as GovernedDocument);
const correction = (value: unknown): HumanCorrection => ({ documentId: CONTRACT, fieldKey: 'nte_amount', overrideId: 'o1', value,
  displaySource: 'human_corrected', machine: 'withheld', sourceBinding: 'current' } as HumanCorrection);
const authority = (docs: GovernedDocument[], corrections: HumanCorrection[] = []) => ({
  rateAuthority: { state: 'none' as const, governingRows: 0, verifiedScopedRows: 0, reviewRequiredRows: 0, incompleteDocumentIds: [] },
  completeness: completeness('incomplete'), documents: docs, corrections,
});
function ceiling(governedAuthority?: ReturnType<typeof authority> | null, validationSummary: unknown = summaryWithPersistedNte,
  documents: readonly object[] = [contractDocument]) {
  return resolveCanonicalProjectTruthSections(withCurrentTraces({ documents: documents as never, validationSummary, governedAuthority }))
    .find((s) => s.key === 'contract')!.rows.find((r) => r.key === 'contract_ceiling')!;
}

describe('contract ceiling under governed serving (A-01)', () => {
  it('legacy (no governed authority) is unchanged: the persisted fact resolves', () => {
    expect(ceiling(null)).toMatchObject({ value: '$999,999', state: 'resolved' });
  });

  it('a withheld ceiling is unavailable, never the trace or the persisted Validator value', () => {
    expect(ceiling(authority([governedDoc('evidence_qualified_partial', [])]))).toMatchObject({ value: 'Unavailable', state: 'missing' });
    expect(ceiling(authority([governedDoc('evidence_qualified_partial', [])]), null)).toMatchObject({ value: 'Unavailable' });
  });

  it('a stale or revoked generation serves nothing', () => {
    expect(ceiling(authority([governedDoc('stale', [])]))).toMatchObject({ value: 'Unavailable' });
  });

  it('a duplicate-source contract does not supply the ceiling', () => {
    expect(ceiling(authority([governedDoc('complete', [fact(150000)], 'other-doc')]))).toMatchObject({ value: 'Unavailable' });
  });

  it('conflicting served ceilings are unavailable', () => {
    expect(ceiling(authority([governedDoc('complete', [fact(150000), { ...fact(200000), id: 'f2' }])]))).toMatchObject({ value: 'Unavailable' });
  });

  it('a verified governed ceiling resolves; a scoped one is derived', () => {
    expect(ceiling(authority([governedDoc('complete', [fact(150000)])]))).toMatchObject({ value: '$150,000', state: 'resolved',
      source_label: 'Governed evidence authority' });
    expect(ceiling(authority([governedDoc('evidence_qualified_partial', [fact(150000, 'verified_scoped')])]))).toMatchObject({
      value: '$150,000', state: 'derived' });
  });

  it('an authorized numeric human correction wins; a non-numeric correction is ignored', () => {
    expect(ceiling(authority([governedDoc('stale', [])], [correction(1500000)]))).toMatchObject({ value: '$1,500,000',
      source_label: 'Human correction' });
    expect(ceiling(authority([governedDoc('stale', [])], [correction('about a million')]))).toMatchObject({ value: 'Unavailable' });
  });

  it('with no contract document the ceiling is unavailable', () => {
    expect(ceiling(authority([]), summaryWithPersistedNte, [])).toMatchObject({ value: 'Unavailable' });
  });
});

describe('governing contract selection follows current precedence (A-02)', () => {
  const doc = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id, name: `${id}.pdf`, project_id: 'p',
    document_type: 'contract', created_at: '2026-01-01T00:00:00Z', ...extra });
  const governing = (documents: object[], summary: unknown, relationships: object[] = []) =>
    resolveCanonicalProjectTruthSections(withCurrentTraces({ documents: documents as never, validationSummary: summary, documentRelationships: relationships as never }))
      .find((s) => s.key === 'contract')!.rows.find((r) => r.key === 'governing_contract')!;

  it('a stored id naming a reference-only document never displaces the eligible signed contract', () => {
    const row = governing([doc('signed'), doc('email-ref', { authority_status: 'reference_only', created_at: '2026-08-28T00:00:00Z' })],
      { contract_document_id: 'email-ref' });
    expect(row).toMatchObject({ value: 'signed', state: 'derived' });
  });

  it('a stale stored id loses to the current precedence decision (supersession)', () => {
    const row = governing([doc('original'), doc('replacement', { created_at: '2026-06-01T00:00:00Z' })],
      { contract_document_id: 'original' },
      [{ id: 'r1', project_id: 'p', source_document_id: 'replacement', target_document_id: 'original', relationship_type: 'supersedes' }]);
    expect(row.value).toBe('replacement');
  });

  it('a stored id that agrees with precedence keeps its Validator-backed label', () => {
    expect(governing([doc('signed', { current_source_sha256: '5'.repeat(64) })], { contract_document_id: 'signed',
      source_identity: { version: 'validator_source_identity_v1', documents: { signed: '5'.repeat(64) } },
      evidence_set: summaryEvidenceOver([doc('signed', { current_source_sha256: '5'.repeat(64) })], 'signed') }))
      .toMatchObject({ value: 'signed', state: 'resolved',
      source_label: 'Validator-backed project facts' });
  });

  it('a lone stored reference-only document is not the governing contract', () => {
    expect(governing([doc('email-ref', { authority_status: 'reference_only' })], { contract_document_id: 'email-ref' }).value)
      .toBe('Unavailable');
  });
});
