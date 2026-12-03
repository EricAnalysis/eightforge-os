/**
 * V1 final authority acceptance (V1-A1, V1-A2) and the remaining stored-
 * evidence gaps (Codex corrected acceptance): a stored validation summary's
 * contract-derived values are current only while the evidence its run recorded
 * is current — winners, contributors, relationships, sources, the effective
 * authority revision (same-byte corrections, generation changes) and, under
 * guarded serving, generations — and only when the reader states its serving
 * mode. The Validator cases run the production writer
 * (deriveValidatorSourceSnapshot → buildValidatorInputFromSourceSnapshot →
 * executeProjectValidation) and the production consumers.
 */
import { describe, expect, it } from 'vitest';

import { FIXTURE_REVISION, summaryEvidenceOver } from '@/lib/__fixtures__/storedSummaryEvidence';
import { resolveDocumentPrecedence } from '@/lib/documentPrecedence';
import { canonicalSummaryEvidence, resolveCanonicalProjectTruthSections, resolveCanonicalProjectValidationSnapshot } from '@/lib/projectFacts';
import { buildProjectOverviewModel, projectOverviewTruthDocuments, resolveProjectValidatorSummary } from '@/lib/projectOverview';
import {
  buildValidatorInputFromSourceSnapshot,
  deriveValidatorSourceSnapshot,
  executeProjectValidation,
} from '@/lib/validator/projectValidator';
import { storedContractEvidenceState, validationSummaryEvidenceSet } from '@/lib/validationSummarySource';

const project = { id: 'project-ordinary', organization_id: 'org-ordinary', name: 'Concrete services', validation_phase: 'contract_setup' };
const base = { id: 'base', project_id: project.id, title: 'Base agreement', name: 'Base agreement.pdf', document_type: 'contract',
  created_at: '2026-01-01T00:00:00Z', authority_status: 'active', current_source_sha256: 'a'.repeat(64), authority_revision: 'legacy:base-r1' };
const amendment = { ...base, id: 'amendment', title: 'Approved Amendment', name: 'Approved Amendment.pdf', document_subtype: 'amendment',
  created_at: '2026-02-01T00:00:00Z', current_source_sha256: 'b'.repeat(64), authority_revision: 'legacy:amendment-r1' };
const amends = { id: 'amendment-edge', project_id: project.id, source_document_id: 'amendment', target_document_id: 'base',
  relationship_type: 'amends' };
const nteFact = (documentId: string, amount: number) => ({ id: `${documentId}-nte`, document_id: documentId, field_key: 'nte_amount',
  field_type: 'number', field_value_number: amount, status: 'active', source: 'normalized' });
type Row = Record<string, unknown> & { id: string };

function validate(documents: Row[], documentRelationships: Row[], factRows: object[], overrideRows: object[] = []) {
  const snapshot = deriveValidatorSourceSnapshot({
    project, documents, factRows, legacyRowsByDocumentId: new Map(), overrideRows, reviewRows: [], ruleStateByRuleId: new Map(),
    mobileTickets: [], loadTickets: [], transactionData: null, sourceArtifactSnapshotResult: { state: 'read', entries: [], digest: null },
    regionAssertionRows: [],
    precedenceFamilies: resolveDocumentPrecedence({ documents: documents as never, relationships: documentRelationships as never }),
    documentRelationships, contractUploadGuidance: null, invoiceLineRateLinkRows: [],
  } as never);
  return executeProjectValidation(buildValidatorInputFromSourceSnapshot(snapshot, { authorityMode: 'legacy' })).result.summary;
}
const contractRow = (key: string, documents: Row[], relationships: Row[], validationSummary: unknown,
  servingMode: 'legacy' | 'guarded' | 'unknown' = 'legacy', governedAuthority: unknown = undefined) =>
  resolveCanonicalProjectTruthSections({ documents, documentRelationships: relationships, validationSummary, servingMode,
    governedAuthority } as never)
    .find((section) => section.key === 'contract')!.rows.find((row) => row.key === key)!;
const storedNte = (documents: Row[], relationships: Row[], summary: unknown, servingMode: 'legacy' | 'guarded' | 'unknown') =>
  resolveCanonicalProjectValidationSnapshot({ validationSummary: summary, currentEvidence: canonicalSummaryEvidence({
    documents: documents as never, documentRelationships: relationships as never, servingMode }) }).facts.nte_amount;

describe('V1-A1: the Validator records the evidence its ceiling came from', () => {
  const prior = validate([base, amendment], [amends], [nteFact('base', 45250), nteFact('amendment', 58800)]);

  it('the writer records the contributor, the contract, the relationship and each dependent document’s revision', () => {
    expect(prior.nte_amount).toBe(58800);
    expect(prior.contract_document_id).toBe('base');
    expect(prior.evidence_set).toMatchObject({ version: 'validator_evidence_set_v2', authority_mode: 'legacy',
      governing: { contract: 'base' }, contributors: { nte_amount: 'amendment', contract_document_id: 'base' },
      revisions: { base: 'legacy:base-r1', amendment: 'legacy:amendment-r1' } });
    expect(prior.evidence_set?.relationships.map((edge) => edge.id)).toEqual(['amendment-edge']);
  });
  it('control: on the same evidence, read in legacy mode, the stored $58,800 is the current ceiling', () => {
    expect(contractRow('contract_ceiling', [base, amendment], [amends], prior)).toMatchObject({ value: '$58,800', state: 'resolved' });
  });
  it('the amendment replaced, detached, ineligible, or joined by another: held', () => {
    expect(contractRow('contract_ceiling', [base, { ...amendment, current_source_sha256: 'c'.repeat(64) }], [amends], prior).value)
      .not.toBe('$58,800');
    expect(contractRow('contract_ceiling', [base, amendment], [], prior).value).not.toBe('$58,800');
    for (const status of ['superseded', 'reference_only']) {
      expect(contractRow('contract_ceiling', [base, { ...amendment, authority_status: status }], [amends], prior).value)
        .not.toBe('$58,800');
    }
    const second = { ...amendment, id: 'amendment-2', name: 'Second Amendment.pdf', current_source_sha256: 'd'.repeat(64) };
    expect(contractRow('contract_ceiling', [base, amendment, second],
      [amends, { ...amends, id: 'amendment-2-edge', source_document_id: 'amendment-2' }], prior).value).not.toBe('$58,800');
  });
  it('a different contract now governs (an explicit selection): held, and not labelled Validator-backed', () => {
    const selected = { ...base, id: 'selected', name: 'Selected agreement.pdf', current_source_sha256: 'e'.repeat(64),
      operator_override_precedence: true, precedence_rank: 1 };
    expect(contractRow('contract_ceiling', [base, amendment, selected], [amends], prior).value).not.toBe('$58,800');
    expect(contractRow('governing_contract', [base, amendment, selected], [amends], prior).source_label)
      .not.toBe('Validator-backed project facts');
  });
  it('fresh revalidation on the replacement records the new evidence and serves $61,700', () => {
    const replaced = { ...amendment, current_source_sha256: 'c'.repeat(64), authority_revision: 'legacy:amendment-r2' };
    const fresh = validate([base, replaced], [amends], [nteFact('base', 45250), nteFact('amendment', 61700)]);
    expect(contractRow('contract_ceiling', [base, replaced], [amends], fresh)).toMatchObject({ value: '$61,700', state: 'resolved' });
  });
});

// Codex corrected acceptance: a same-byte, source-bound correction changes the
// effective value while both runs record identical sources and contributors.
describe('stored values bind to the effective evidence revision', () => {
  const prior = validate([base, amendment], [amends], [nteFact('base', 45250), nteFact('amendment', 58800)]);
  const correction = { id: 'operator-revision-2', organization_id: project.organization_id, document_id: 'amendment',
    field_key: 'nte_amount', value_json: 61700, raw_value: '61700', action_type: 'correct', reason: 'Same-source correction',
    created_by: 'operator', created_at: '2026-11-01T00:00:00Z', is_active: true, supersedes_override_id: null,
    reviewed_source_sha256: amendment.current_source_sha256 };
  // The committed correction changes public.authority_revision for the amendment (same bytes).
  const correctedAmendment = { ...amendment, authority_revision: 'legacy:amendment-r2' };

  it('the real Validator applies the same-byte correction ($61,700) and records the new revision', () => {
    const corrected = validate([base, correctedAmendment], [amends], [nteFact('base', 45250), nteFact('amendment', 58800)],
      [correction]);
    expect(corrected.nte_amount).toBe(61700);
    expect(corrected.evidence_set?.revisions.amendment).toBe('legacy:amendment-r2');
    expect(contractRow('contract_ceiling', [base, correctedAmendment], [amends], corrected).value).toBe('$61,700');
  });
  it('the old summary holds immediately once the correction commits, before any revalidation', () => {
    expect(storedContractEvidenceState(prior, canonicalSummaryEvidence({ documents: [base, correctedAmendment] as never,
      documentRelationships: [amends] as never, servingMode: 'legacy' }))).toEqual({ state: 'historical', reason: 'revision_changed' });
    expect(contractRow('contract_ceiling', [base, correctedAmendment], [amends], prior).value).not.toBe('$58,800');
  });
  it('a separate contract_rate_rows generation change on a pricing document (same bytes) holds the summary', () => {
    const schedule = { ...base, id: 'schedule', name: 'Rate schedule.pdf', document_type: 'rate_sheet',
      current_source_sha256: 'f'.repeat(64), authority_revision: 'legacy:schedule-r1' };
    const attached = { id: 'schedule-edge', project_id: project.id, source_document_id: 'schedule', target_document_id: 'base',
      relationship_type: 'attached_to' };
    const summary = validate([base, schedule], [attached], [nteFact('base', 45250)]);
    expect(summary.evidence_set?.revisions.schedule).toBe('legacy:schedule-r1');
    expect(storedNte([base, schedule], [attached], summary, 'legacy')).toBe(45250);
    expect(storedNte([base, { ...schedule, authority_revision: 'legacy:schedule-r2' }], [attached], summary, 'legacy')).toBeNull();
  });
  it('a reader that cannot state the revision holds', () => {
    const { authority_revision: _drop, ...noRevision } = amendment;
    expect(storedNte([base, noRevision as Row], [amends], prior, 'legacy')).toBeNull();
  });
  it('a populated value without an explicit contributor is held (Project Truth)', () => {
    const noContributor = structuredClone(prior);
    (noContributor.evidence_set!.contributors as Record<string, unknown>).nte_amount = null;
    expect(storedNte([base, amendment], [amends], noContributor, 'legacy')).toBeNull();
    const wrongContract = structuredClone(prior);
    (wrongContract.evidence_set!.contributors as Record<string, unknown>).contract_document_id = 'amendment';
    expect(storedNte([base, amendment], [amends], wrongContract, 'legacy')).toBeNull();
  });
});

describe('serving mode is explicit; a missing authority read never reads as legacy', () => {
  const guarded = validationSummaryEvidenceSet({
    precedenceFamilies: resolveDocumentPrecedence({ documents: [base] as never, relationships: [] }), relationships: [],
    contributors: { nte_amount: 'base', contract_ceiling_type: null, contract_document_id: 'base' },
    generations: new Map([['base', { publicationId: 'pub-1', generationId: 'gen-1' }]]), documents: [base] });
  const guardedRun = { nte_amount: 58800, contract_document_id: 'base',
    source_identity: { version: 'validator_source_identity_v1', documents: { base: base.current_source_sha256 } }, evidence_set: guarded };
  const legacyRun = { ...guardedRun, evidence_set: summaryEvidenceOver([base], 'base') };
  const generations = (status: string) => new Map([['base', { status, publicationId: 'pub-1', generationId: 'gen-1' }]]);
  const state = (summary: unknown, servingMode: 'legacy' | 'guarded' | 'unknown', status: string | null) =>
    storedContractEvidenceState(summary, { documents: [base] as never, relationships: [], servingMode,
      generations: status ? generations(status) : null });

  it('control: the same complete generation, read guarded, is current', () => {
    expect(state(guardedRun, 'guarded', 'complete').state).toBe('current');
  });
  it('revoked (stale), incomplete or unavailable generations hold', () => {
    expect(state(guardedRun, 'guarded', 'stale')).toEqual({ state: 'historical', reason: 'generation_changed' });
    expect(state(guardedRun, 'guarded', 'evidence_qualified_partial').state).toBe('historical');
    expect(state(guardedRun, 'guarded', null)).toEqual({ state: 'historical', reason: 'generation_unbound' });
  });
  it('a guarded-written summary read in legacy mode cannot regain current status by losing its generation context', () => {
    expect(state(guardedRun, 'legacy', null)).toEqual({ state: 'historical', reason: 'generation_unbound' });
    expect(state(guardedRun, 'legacy', 'stale').state).toBe('historical');
  });
  it('an unknown serving mode holds; a legacy-written summary serves only when the reader states legacy', () => {
    expect(state(legacyRun, 'unknown', null)).toEqual({ state: 'historical', reason: 'serving_mode_unknown' });
    expect(state(legacyRun, 'legacy', null).state).toBe('current');
    expect(state(legacyRun, 'guarded', 'complete')).toEqual({ state: 'historical', reason: 'generation_unbound' });
  });
  it('Project Overview (guarded serving, no governed read): the summary and NTE utilization hold', () => {
    const projectRow = { ...project, code: 'P', status: 'active', created_at: '2026-01-01T00:00:00Z', validation_status: 'VALIDATED',
      validation_summary_json: { ...guardedRun, total_billed: 29400 } };
    const pending = { servingMode: 'guarded' as const, governedAuthority: { rateAuthority: {}, completeness: {} } as never };
    const summary = resolveProjectValidatorSummary(projectRow as never, [base] as never, [], [], [], pending);
    expect(summary.nte_amount).toBeNull();
    const model = buildProjectOverviewModel({ project: projectRow as never, documents: [base] as never, decisions: [], tasks: [],
      activityEvents: [], members: [], documentRelationships: [], serving: pending });
    expect(model.exposure.percent).toBeNull();
    const displayOnly = { ...pending, governedAuthority: {
      ...pending.governedAuthority as { rateAuthority: object; completeness: object },
      ceilingPresentation: {
        kind: 'authorization_conditional', statedAmount: 69750.25, condition: 'Subject to appropriation',
        documentId: base.id, documentName: base.title, amountPage: 2, publicationId: 'pub-1', generationId: 'gen-1',
      },
    } as never };
    expect(buildProjectOverviewModel({ project: projectRow as never, documents: [base] as never, decisions: [], tasks: [],
      activityEvents: [], members: [], documentRelationships: [], serving: displayOnly }).exposure.percent).toBeNull();
    // With the governed read's complete generation it serves.
    const served = { servingMode: 'guarded' as const, governedAuthority: { rateAuthority: {}, completeness: {},
      documents: [{ documentId: 'base', status: 'complete', publicationId: 'pub-1', generationId: 'gen-1' }] } as never };
    expect(resolveProjectValidatorSummary(projectRow as never, [base] as never, [], [], [], served).nte_amount).toBe(58800);
    expect(buildProjectOverviewModel({ project: projectRow as never, documents: [base] as never, decisions: [], tasks: [],
      activityEvents: [], members: [], documentRelationships: [], serving: served }).exposure.percent).toBe(50);
  });
  it('the decision projection and the operations queue hold without an explicit mode', () => {
    expect(storedNte([base], [], legacyRun, 'unknown')).toBeNull();
    const projectRow = { ...project, code: 'P', status: 'active', created_at: '2026-01-01T00:00:00Z', validation_summary_json: legacyRun };
    expect(resolveProjectValidatorSummary(projectRow as never, [base] as never, [], [], []).nte_amount).toBeNull();
    expect(resolveProjectValidatorSummary(projectRow as never, [base] as never, [], [], [], { servingMode: 'legacy' }).nte_amount)
      .toBe(58800);
  });
});

// V1-A2 and the trace fence: the stored analysis and the document trace are
// readings of a source; neither supplies current contract truth once the
// source changed.
describe('V1-A2: stale contract analysis and traces are not current display truth', () => {
  const contract = { id: 'contract', project_id: 'p', title: 'Reviewed agreement', name: 'Reviewed agreement.pdf',
    document_type: 'contract', created_at: '2026-01-01T00:00:00Z', authority_status: 'active', current_source_sha256: 'a'.repeat(64),
    authority_revision: FIXTURE_REVISION };
  const oldAnalysis = {
    pricing_model: { contract_ceiling_type: { value: 'rate_based', state: 'explicit' }, rate_schedule_present: { value: true, state: 'explicit' } },
    contract_identity: { effective_date: { value: '2025-02-01', state: 'explicit' } },
    term_model: { expiration_date: { value: '2025-08-31', state: 'explicit' } },
  };
  const analysisRun = (documents: Row[], analysis: Record<string, unknown>) => ({
    contract_document_id: 'contract', nte_amount: 151250,
    source_identity: { version: 'validator_source_identity_v1',
      documents: Object.fromEntries(documents.map((row) => [row.id, row.current_source_sha256 ?? null])) },
    evidence_set: summaryEvidenceOver(documents, 'contract', [], { ceilingTypeContributor: 'contract' }),
    contract_validation_context: { document_id: 'contract', analysis },
  });
  const rows = (documents: Row[], summary: unknown) => Object.fromEntries(
    resolveCanonicalProjectTruthSections({ documents, validationSummary: summary, servingMode: 'legacy' } as never)
      .find((section) => section.key === 'contract')!.rows.map((row) => [row.key, row]));
  const period = (documents: Row[], summary: unknown) => String(rows(documents, summary).contract_period?.value ?? '');
  const prior = analysisRun([contract], oldAnalysis);
  const stamped = (sha: string) => ({ classification: { family: 'contract' }, contract_analysis: oldAnalysis,
    source_identity: { version: 'trace_source_identity_v2', source_sha256: sha } });

  it('control: on the same evidence the stored period and classification are shown', () => {
    expect(period([contract], prior)).toMatch(/2025/);
    expect(rows([contract], prior).contract_ceiling?.value).toBe('$151,250');
  });
  it('after replacement bytes the stored period, rate-schedule and no-ceiling classification are history', () => {
    const replaced = { ...contract, current_source_sha256: 'b'.repeat(64) };
    expect(period([replaced], prior)).not.toMatch(/2025/);
    expect(rows([replaced], prior).contract_ceiling?.value).not.toBe('Rate-based pricing / no fixed ceiling');
    expect(rows([replaced], prior).rate_schedule?.state).not.toBe('resolved');
  });
  it('an old document trace does not keep supplying dates or the rate indicator after replacement', () => {
    const replacedWithOldTrace = { ...contract, current_source_sha256: 'b'.repeat(64), intelligence_trace: stamped('a'.repeat(64)) };
    expect(period([replacedWithOldTrace], prior)).not.toMatch(/2025/);
    expect(rows([replacedWithOldTrace], prior).rate_schedule?.state).not.toBe('resolved');
    const unstamped = { ...replacedWithOldTrace, intelligence_trace: { classification: { family: 'contract' }, contract_analysis: oldAnalysis } };
    expect(period([unstamped], prior)).not.toMatch(/2025/);
  });
  it('a fresh trace stamped with the current source supplies its values', () => {
    const fresh = { ...contract, current_source_sha256: 'b'.repeat(64), intelligence_trace: stamped('b'.repeat(64)) };
    expect(period([fresh], prior)).toMatch(/2025/);
    expect(rows([fresh], prior).rate_schedule?.state).toBe('resolved');
  });
  it('after an explicit change of governor the former contract’s period is history', () => {
    const selected = { ...contract, id: 'selected', name: 'Selected agreement.pdf', current_source_sha256: 'c'.repeat(64),
      operator_override_precedence: true, precedence_rank: 1 };
    expect(period([contract, selected], prior)).not.toMatch(/2025/);
  });
  it('a summary without an evidence record does not serve its analysis', () => {
    const { evidence_set: _drop, ...unrecorded } = prior;
    expect(period([contract], unrecorded)).not.toMatch(/2025/);
  });
});

describe('Project Overview passes the required identity through to its resolver', () => {
  const row = { ...base, domain: null, processing_status: 'processed', processing_error: null, processed_at: null,
    document_subtype: 'base_contract' };
  const summary = { contract_document_id: 'base', nte_amount: 45250,
    source_identity: { version: 'validator_source_identity_v1', documents: { base: base.current_source_sha256 } },
    evidence_set: summaryEvidenceOver([row], 'base') };

  it('the truth documents carry each document’s current source, subtype and effective revision', () => {
    expect(projectOverviewTruthDocuments([row as never])[0]).toMatchObject({
      current_source_sha256: base.current_source_sha256, document_subtype: 'base_contract', authority_revision: 'legacy:base-r1' });
  });
  it('with them a current stored ceiling resolves; dropping the source or the revision holds it', () => {
    const resolve = (documents: unknown[]) => resolveCanonicalProjectTruthSections({ documents, validationSummary: summary,
      servingMode: 'legacy' } as never).find((section) => section.key === 'contract')!.rows.find((entry) => entry.key === 'contract_ceiling')!;
    const truthDocuments = projectOverviewTruthDocuments([row as never]);
    expect(resolve(truthDocuments)).toMatchObject({ value: '$45,250', state: 'resolved' });
    expect(resolve(truthDocuments.map(({ current_source_sha256: _sha, ...rest }) => rest)).value).not.toBe('$45,250');
    expect(resolve(truthDocuments.map(({ authority_revision: _rev, ...rest }) => rest)).value).not.toBe('$45,250');
  });
});

it('keeps A2-backed normalized rows out of a fresh legacy ceiling after the generation changes', () => {
  const a2Amendment = { ...amendment, authority_revision: 'a2:revoked' };
  const fresh = validate([base, a2Amendment], [amends], [
    nteFact('base', 45250),
    { ...nteFact('amendment', 58800), source_generation_id: 'revoked-generation' },
  ]);
  expect(fresh.nte_amount).not.toBe(58800);
  expect(storedNte([base, a2Amendment], [amends], fresh, 'legacy')).toBeNull();
  const legacy = validate([base, amendment], [amends], [nteFact('amendment', 58800)]);
  expect(storedNte([base, amendment], [amends], legacy, 'legacy')).toBe(58800);
});

describe('shared ceiling precedence across Validation and stored Project Truth', () => {
  const competitor = { ...amendment, id: 'competitive-amendment', current_source_sha256: 'c'.repeat(64) };
  const competitorLink = { ...amends, id: 'competing-amendment-edge', source_document_id: competitor.id };
  const normalized = [nteFact(base.id, 348560.75), nteFact(amendment.id, 446321.50), nteFact(competitor.id, 690357.13)];

  it('drops a detached or supplemental amendment from new and stored summaries', () => {
    const attached = validate([base, amendment], [amends], normalized.slice(0, 2));
    expect(attached.nte_amount).toBe(446321.50);
    for (const relationships of [[], [{ ...amends, relationship_type: 'supplements' }]]) {
      expect(storedNte([base, amendment], relationships, attached, 'legacy')).toBeNull();
      const current = validate([base, amendment], relationships, normalized.slice(0, 2));
      expect(current.nte_amount).toBe(348560.75);
      expect(current.evidence_set?.contributors.nte_amount).toBe(base.id);
      expect(storedNte([base, amendment], relationships, current, 'legacy')).toBe(348560.75);
    }
  });

  it('holds equal-rank ceiling candidates in both edge orders and invalidates a prior rank winner', () => {
    const documents = [base, amendment, competitor];
    const ranked = [base, { ...amendment, operator_override_precedence: true, precedence_rank: 1 }, competitor];
    const relationships = [amends, competitorLink];
    const prior = validate(ranked, relationships, normalized);
    expect(prior.nte_amount).toBe(446321.50);
    expect(prior.evidence_set?.ceiling_candidates).toEqual([amendment.id, competitor.id, base.id]);
    expect(storedNte(documents, relationships, prior, 'legacy')).toBeNull();
    for (const ordered of [relationships, [...relationships].reverse()]) {
      const current = validate(documents, ordered, normalized);
      expect(current.nte_amount).toBeNull();
      expect(current.evidence_set?.contributors.nte_amount).toBeNull();
      expect(contractRow('contract_ceiling', documents, ordered, current).state).toBe('conflicted');
    }
  });
});
