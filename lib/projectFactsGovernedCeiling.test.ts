import { describe, expect, it } from 'vitest';
import { assessProjectCompleteness, type GovernedDocument, type GovernedFact, type HumanCorrection, type ProjectCompleteness } from '@/lib/canonical/governedFacts';
import { summaryEvidenceOver, withCurrentTraces } from '@/lib/__fixtures__/storedSummaryEvidence';
import { canonicalSummaryEvidence, resolveCanonicalProjectOverviewBriefing, resolveCanonicalProjectTruthSections,
  resolveCanonicalProjectValidationSnapshot, resolveCanonicalProjectValidatorWorkspace, type CanonicalProjectGovernedAuthorityInput } from '@/lib/projectFacts';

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
function ceiling(governedAuthority?: CanonicalProjectGovernedAuthorityInput | null, validationSummary: unknown = summaryWithPersistedNte,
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

describe('contract ceiling presentation', () => {
  const conditionalNote = {
    kind: 'authorization_conditional' as const,
    documentId: CONTRACT, documentName: 'Governing Contract', amountPage: 2,
    publicationId: 'p1', generationId: 'g1', statedAmount: 69750.25,
    condition: 'The contractor may bill up to the stated ceiling only after the Board approves the agreement.',
  };
  const futureNote = {
    kind: 'future_increase' as const,
    documentId: CONTRACT, documentName: 'Governing Contract', amountPage: 2,
    publicationId: 'p1', generationId: 'g1',
    condition: 'Any increase in the stated ceiling requires a written amendment.',
  };
  const held = {
    ...governedDoc('pending_evidence_review', []),
    withheld: [{ documentId: CONTRACT, fieldKey: 'nte_amount', candidateOrdinal: 1,
      verdict: 'pending' as const, reason: 'claim_authorization_conditional' }],
  };

  it('shows the same Case B note in Project Truth, Overview and Validator while the current limit stays unavailable', () => {
    const input = withCurrentTraces({
      documents: [contractDocument],
      validationSummary: summaryWithPersistedNte,
      servingMode: 'guarded' as const,
      governedAuthority: { ...authority([held]), ceilingPresentation: conditionalNote },
    });
    const row = resolveCanonicalProjectTruthSections(input)
      .find((section) => section.key === 'contract')!.rows.find((r) => r.key === 'contract_ceiling')!;
    expect(row).toMatchObject({ value: 'Unavailable', state: 'missing', ceilingPresentation: conditionalNote });
    expect(resolveCanonicalProjectOverviewBriefing(input).snapshot_sections[0].rows).toContainEqual(row);
    expect(resolveCanonicalProjectValidatorWorkspace(input).ceilingPresentation).toEqual(conditionalNote);
    expect(resolveCanonicalProjectValidationSnapshot({
      ...input, currentEvidence: canonicalSummaryEvidence(input),
    }).facts.nte_amount).toBeNull();
    expect(assessProjectCompleteness({ projectId: 'p', status: 'read', documents: [held] }).counts.verifiedFacts).toBe(0);
  });

  it('shows an unresolved-applicability note only for an unresolved withholding, with the limit unavailable', () => {
    const unresolvedNote = { ...conditionalNote, kind: 'applicability_unresolved' as const, statedAmount: 833640,
      condition: 'Increasing this estimated NTE requires Board approval.' };
    const unresolved = { ...held, withheld: [{ ...held.withheld[0], reason: 'claim_applicability_unresolved' }] };
    const input = withCurrentTraces({
      documents: [contractDocument],
      validationSummary: summaryWithPersistedNte,
      servingMode: 'guarded' as const,
      governedAuthority: { ...authority([unresolved]), ceilingPresentation: unresolvedNote },
    });
    const row = resolveCanonicalProjectTruthSections(input)
      .find((section) => section.key === 'contract')!.rows.find((r) => r.key === 'contract_ceiling')!;
    expect(row).toMatchObject({ value: 'Unavailable', state: 'missing', ceilingPresentation: unresolvedNote });
    expect(resolveCanonicalProjectOverviewBriefing(input).snapshot_sections[0].rows).toContainEqual(row);
    expect(resolveCanonicalProjectValidatorWorkspace(input).ceilingPresentation).toEqual(unresolvedNote);
    expect(resolveCanonicalProjectValidationSnapshot({
      ...input, currentEvidence: canonicalSummaryEvidence(input),
    }).facts.nte_amount).toBeNull();
    // The unresolved note is bound to its own reason: a conditional withholding does not carry it.
    const mismatched = withCurrentTraces({ ...input, governedAuthority: { ...authority([held]), ceilingPresentation: unresolvedNote } });
    const plain = resolveCanonicalProjectTruthSections(mismatched)
      .find((section) => section.key === 'contract')!.rows.find((r) => r.key === 'contract_ceiling')!;
    expect(plain.ceilingPresentation).toBeUndefined();
  });

  it('adds the Case A note without replacing the verified ceiling', () => {
    const input = { ...authority([governedDoc('complete', [fact(182500)])]), ceilingPresentation: futureNote };
    expect(ceiling(input)).toMatchObject({ value: '$182,500', state: 'resolved', ceilingPresentation: futureNote });
  });

  it('holds notes bound to old, revoked, duplicate or unresolved evidence', () => {
    for (const document of [
      { ...held, publicationId: 'p2', generationId: 'g2' },
      { ...held, status: 'stale', withheld: [] },
      { ...held, duplicateOfDocumentId: 'primary' },
      { ...held, withheld: [{ ...held.withheld[0], reason: 'claim_value_incomplete' }] },
    ]) {
      expect(ceiling({ ...authority([document]), ceilingPresentation: conditionalNote }).ceilingPresentation).toBeUndefined();
    }
  });

  it('serves a verified linked amendment and drops the base note, while a proposal leaves the base and note current', () => {
    const amendmentId = 'amendment-1';
    const documents = [contractDocument, { ...contractDocument, id: amendmentId,
      title: 'Amendment 1', document_subtype: 'amendment' }];
    const documentRelationships = [{ id: 'rel-1', relationship_type: 'amends',
      source_document_id: amendmentId, target_document_id: CONTRACT }];
    const base = governedDoc('complete', [fact(182500)]);
    const amended = { ...governedDoc('complete', [{ ...fact(225000), documentId: amendmentId }]), documentId: amendmentId };
    const resolve = (amendment: GovernedDocument) => resolveCanonicalProjectTruthSections(withCurrentTraces({
      documents, documentRelationships,
      governedAuthority: { ...authority([base, amendment]), ceilingPresentation: futureNote },
    })).find((section) => section.key === 'contract')!.rows.find((row) => row.key === 'contract_ceiling')!;
    expect(resolve(amended)).toMatchObject({ value: '$225,000', state: 'resolved' });
    expect(resolve(amended).ceilingPresentation).toBeUndefined();
    expect(resolve({ ...amended, status: 'pending_evidence_review', facts: [] }))
      .toMatchObject({ value: '$182,500', ceilingPresentation: futureNote });
  });

  it('holds a previous contract’s note when a replacement governs', () => {
    const documents = [contractDocument, { ...contractDocument, id: 'replacement', title: 'Replacement Contract' }];
    const result = resolveCanonicalProjectTruthSections(withCurrentTraces({
      documents, governedAuthority: { ...authority([held]), ceilingPresentation: conditionalNote },
      documentRelationships: [{ id: 'r-1', relationship_type: 'supersedes',
        source_document_id: 'replacement', target_document_id: CONTRACT }],
    })).find((section) => section.key === 'contract')!.rows.find((row) => row.key === 'contract_ceiling')!;
    expect(result.ceilingPresentation).toBeUndefined();
  });
});
