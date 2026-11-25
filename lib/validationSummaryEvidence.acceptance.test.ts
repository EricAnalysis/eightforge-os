/**
 * V1 final authority acceptance (V1-A1, V1-A2): a stored validation summary's
 * contract-derived values are current only while the evidence its run recorded
 * is current. The Validator cases run the production writer
 * (deriveValidatorSourceSnapshot → buildValidatorInputFromSourceSnapshot →
 * executeProjectValidation, the acceptance audit's Validator-to-projection
 * fixture) and the production Project Truth resolver.
 */
import { describe, expect, it } from 'vitest';

import { summaryEvidenceOver } from '@/lib/__fixtures__/storedSummaryEvidence';
import { resolveDocumentPrecedence } from '@/lib/documentPrecedence';
import { resolveCanonicalProjectTruthSections } from '@/lib/projectFacts';
import { buildProjectOverviewModel, projectOverviewTruthDocuments } from '@/lib/projectOverview';
import {
  buildValidatorInputFromSourceSnapshot,
  deriveValidatorSourceSnapshot,
  executeProjectValidation,
} from '@/lib/validator/projectValidator';
import { storedContractEvidenceState, validationSummaryEvidenceSet } from '@/lib/validationSummarySource';

const project = { id: 'project-ordinary', organization_id: 'org-ordinary', name: 'Concrete services', validation_phase: 'contract_setup' };
const base = { id: 'base', project_id: project.id, title: 'Base agreement', name: 'Base agreement.pdf', document_type: 'contract',
  created_at: '2026-01-01T00:00:00Z', authority_status: 'active', current_source_sha256: 'a'.repeat(64) };
const amendment = { ...base, id: 'amendment', title: 'Approved Amendment', name: 'Approved Amendment.pdf', document_subtype: 'amendment',
  created_at: '2026-02-01T00:00:00Z', current_source_sha256: 'b'.repeat(64) };
const amends = { id: 'amendment-edge', project_id: project.id, source_document_id: 'amendment', target_document_id: 'base',
  relationship_type: 'amends' };
const nteFact = (documentId: string, amount: number) => ({ id: `${documentId}-nte`, document_id: documentId, field_key: 'nte_amount',
  field_type: 'number', field_value_number: amount, status: 'active', source: 'normalized' });
type Row = Record<string, unknown> & { id: string };

function validate(documents: Row[], documentRelationships: Row[], factRows: object[]) {
  const snapshot = deriveValidatorSourceSnapshot({
    project, documents, factRows, legacyRowsByDocumentId: new Map(), overrideRows: [], reviewRows: [], ruleStateByRuleId: new Map(),
    mobileTickets: [], loadTickets: [], transactionData: null, sourceArtifactSnapshotResult: { state: 'read', entries: [], digest: null },
    regionAssertionRows: [],
    precedenceFamilies: resolveDocumentPrecedence({ documents: documents as never, relationships: documentRelationships as never }),
    documentRelationships, contractUploadGuidance: null, invoiceLineRateLinkRows: [],
  } as never);
  return executeProjectValidation(buildValidatorInputFromSourceSnapshot(snapshot, { authorityMode: 'legacy' })).result.summary;
}
const contractRow = (key: string, documents: Row[], relationships: Row[], validationSummary: unknown) =>
  resolveCanonicalProjectTruthSections({ documents, documentRelationships: relationships, validationSummary } as never)
    .find((section) => section.key === 'contract')!.rows.find((row) => row.key === key)!;

describe('V1-A1: the Validator records the evidence its ceiling came from', () => {
  const prior = validate([base, amendment], [amends], [nteFact('base', 45250), nteFact('amendment', 58800)]);

  it('the writer records the amendment as the ceiling’s contributor and the base as the contract', () => {
    expect(prior.nte_amount).toBe(58800);
    expect(prior.contract_document_id).toBe('base');
    expect(prior.evidence_set).toMatchObject({ version: 'validator_evidence_set_v1', authority_mode: 'legacy',
      governing: { contract: 'base' }, contributors: { nte_amount: 'amendment', contract_document_id: 'base' } });
    expect(prior.evidence_set?.relationships.map((edge) => edge.id)).toEqual(['amendment-edge']);
  });
  it('control: on the same evidence the stored $58,800 is the current ceiling', () => {
    expect(contractRow('contract_ceiling', [base, amendment], [amends], prior)).toMatchObject({ value: '$58,800', state: 'resolved' });
  });
  it('the amendment replaced (new bytes) while the base is unchanged: held', () => {
    const replaced = { ...amendment, current_source_sha256: 'c'.repeat(64) };
    expect(contractRow('contract_ceiling', [base, replaced], [amends], prior).value).not.toBe('$58,800');
  });
  it('the amendment detached: held', () => {
    expect(contractRow('contract_ceiling', [base, amendment], [], prior).value).not.toBe('$58,800');
  });
  it('the amendment no longer eligible (superseded or reference-only): held', () => {
    for (const status of ['superseded', 'reference_only']) {
      expect(contractRow('contract_ceiling', [base, { ...amendment, authority_status: status }], [amends], prior).value)
        .not.toBe('$58,800');
    }
  });
  it('a further amendment linked after the run: held', () => {
    const second = { ...amendment, id: 'amendment-2', name: 'Second Amendment.pdf', current_source_sha256: 'd'.repeat(64) };
    const edge2 = { ...amends, id: 'amendment-2-edge', source_document_id: 'amendment-2' };
    expect(contractRow('contract_ceiling', [base, amendment, second], [amends, edge2], prior).value).not.toBe('$58,800');
  });
  it('a different contract now governs (an explicit selection): held, and not labelled Validator-backed', () => {
    const selected = { ...base, id: 'selected', name: 'Selected agreement.pdf', current_source_sha256: 'e'.repeat(64),
      operator_override_precedence: true, precedence_rank: 1 };
    expect(contractRow('contract_ceiling', [base, amendment, selected], [amends], prior).value).not.toBe('$58,800');
    expect(contractRow('governing_contract', [base, amendment, selected], [amends], prior).source_label)
      .not.toBe('Validator-backed project facts');
  });
  it('fresh revalidation on the replacement records the new evidence and serves $61,700', () => {
    const replaced = { ...amendment, current_source_sha256: 'c'.repeat(64) };
    const fresh = validate([base, replaced], [amends], [nteFact('base', 45250), nteFact('amendment', 61700)]);
    expect(contractRow('contract_ceiling', [base, replaced], [amends], fresh)).toMatchObject({ value: '$61,700', state: 'resolved' });
  });
});

describe('V1-A1: a rank retirement that changes the winner', () => {
  const older = { ...base, id: 'older', name: 'Older agreement.pdf', created_at: '2025-06-01T00:00:00Z',
    current_source_sha256: 'f'.repeat(64) };
  it('the ranked contract’s stored ceiling is held once retirement hands the family to another contract', () => {
    const ranked = { ...older, operator_override_precedence: true, precedence_rank: 1 };
    const summary = validate([base, ranked], [], [nteFact('base', 45250), nteFact('older', 39000)]);
    expect(summary.evidence_set?.governing.contract).toBe('older');
    expect(contractRow('contract_ceiling', [base, ranked], [], summary)).toMatchObject({ value: '$39,000', state: 'resolved' });
    expect(contractRow('contract_ceiling', [base, older], [], summary).value).not.toBe('$39,000');
  });
});

// V1-A2: the stored analysis (contract period, rate schedule, ceiling
// classification) — the acceptance audit's projection fixture.
describe('V1-A2: stale contract analysis is not current display truth', () => {
  const contract = { id: 'contract', project_id: 'p', title: 'Reviewed agreement', name: 'Reviewed agreement.pdf',
    document_type: 'contract', created_at: '2026-01-01T00:00:00Z', authority_status: 'active', current_source_sha256: 'a'.repeat(64) };
  const analysisRun = (documents: Row[], analysis: Record<string, unknown>) => ({
    contract_document_id: 'contract', nte_amount: 151250,
    source_identity: { version: 'validator_source_identity_v1',
      documents: Object.fromEntries(documents.map((row) => [row.id, row.current_source_sha256 ?? null])) },
    evidence_set: summaryEvidenceOver(documents, 'contract'),
    contract_validation_context: { document_id: 'contract', analysis },
  });
  const oldAnalysis = {
    pricing_model: { contract_ceiling_type: { value: 'rate_based', state: 'explicit' }, rate_schedule_present: { value: true, state: 'explicit' } },
    contract_identity: { effective_date: { value: '2025-02-01', state: 'explicit' } },
    term_model: { expiration_date: { value: '2025-08-31', state: 'explicit' } },
  };
  const rows = (documents: Row[], summary: unknown) => Object.fromEntries(
    resolveCanonicalProjectTruthSections({ documents, validationSummary: summary } as never)
      .find((section) => section.key === 'contract')!.rows.map((row) => [row.key, row]));
  const prior = analysisRun([contract], oldAnalysis);
  const period = (documents: Row[], summary: unknown) => String(rows(documents, summary).contract_period?.value ?? '');

  it('control: on the same evidence the stored period and classification are shown', () => {
    expect(period([contract], prior)).toMatch(/2025/);
    expect(rows([contract], prior).contract_ceiling?.value).toBe('$151,250');
  });
  it('after replacement bytes the stored period, rate-schedule and no-ceiling classification are history', () => {
    const replaced = { ...contract, current_source_sha256: 'b'.repeat(64) };
    const current = rows([replaced], prior);
    expect(period([replaced], prior)).not.toMatch(/2025/);
    expect(current.contract_ceiling?.value).not.toBe('Rate-based pricing / no fixed ceiling');
    expect(current.rate_schedule?.state).not.toBe('resolved');
  });
  it('after an explicit change of governor the former contract’s period is history', () => {
    const selected = { ...contract, id: 'selected', name: 'Selected agreement.pdf', current_source_sha256: 'c'.repeat(64),
      operator_override_precedence: true, precedence_rank: 1 };
    expect(period([contract, selected], prior)).not.toMatch(/2025/);
  });
  it('a summary written before evidence sets (no record) does not serve its analysis', () => {
    const { evidence_set: _drop, ...unrecorded } = prior;
    expect(period([contract], unrecorded)).not.toMatch(/2025/);
    const { source_identity: _also, ...noIdentity } = unrecorded;
    expect(period([contract], noIdentity)).not.toMatch(/2025/);
  });
  it('a fresh summary on the replacement shows its own period', () => {
    const replaced = { ...contract, current_source_sha256: 'b'.repeat(64) };
    const fresh = analysisRun([replaced], { ...oldAnalysis,
      contract_identity: { effective_date: { value: '2026-03-02', state: 'explicit' } },
      term_model: { expiration_date: { value: '2026-12-01', state: 'explicit' } } });
    expect(period([replaced], fresh)).toMatch(/2026/);
  });
});

// Under guarded serving the A2 generation is the serving authority: a stored
// value is current only on the same complete generation it was read on.
describe('V1-A1: guarded serving binds the stored summary to its generation', () => {
  const documents = [base];
  const families = resolveDocumentPrecedence({ documents: documents as never, relationships: [] });
  const sources = { version: 'validator_source_identity_v1', documents: { base: base.current_source_sha256 } };
  const guardedRun = { source_identity: sources, evidence_set: validationSummaryEvidenceSet({
    precedenceFamilies: families, relationships: [],
    contributors: { nte_amount: 'base', contract_ceiling_type: null, contract_document_id: 'base' },
    generations: new Map([['base', { publicationId: 'pub-1', generationId: 'gen-1' }]]) }) };
  const legacyRun = { source_identity: sources, evidence_set: validationSummaryEvidenceSet({
    precedenceFamilies: families, relationships: [],
    contributors: { nte_amount: 'base', contract_ceiling_type: null, contract_document_id: 'base' } }) };
  const now = (status: string, publicationId = 'pub-1', generationId = 'gen-1') => ({
    documents: documents as never, relationships: [], guardedServing: true,
    generations: new Map([['base', { status, publicationId, generationId }]]) });

  it('control: the same complete generation is current', () => {
    expect(storedContractEvidenceState(guardedRun, now('complete')).state).toBe('current');
  });
  it('a same-byte revocation (the same generation, now stale) is history', () => {
    expect(storedContractEvidenceState(guardedRun, now('stale'))).toEqual({ state: 'historical', reason: 'generation_changed' });
  });
  it('an incomplete current publication (pending, partial) is history', () => {
    expect(storedContractEvidenceState(guardedRun, now('pending')).state).toBe('historical');
    expect(storedContractEvidenceState(guardedRun, now('evidence_qualified_partial')).state).toBe('historical');
  });
  it('a republication (new publication or generation on the same bytes) is history', () => {
    expect(storedContractEvidenceState(guardedRun, now('complete', 'pub-2', 'gen-2')).state).toBe('historical');
  });
  it('a summary written outside guarded serving is not certified for guarded serving', () => {
    expect(storedContractEvidenceState(legacyRun, now('complete'))).toEqual({ state: 'historical', reason: 'generation_unbound' });
  });
  it('a guarded reader with no current generation state holds (fail closed)', () => {
    expect(storedContractEvidenceState(guardedRun, { documents: documents as never, relationships: [], guardedServing: true,
      generations: null }).state).toBe('historical');
  });
});

describe('Project Overview passes the required identity through to its resolver', () => {
  const row = { ...base, domain: null, processing_status: 'processed', processing_error: null, processed_at: null,
    document_subtype: 'base_contract' };
  const summary = { contract_document_id: 'base', nte_amount: 45250,
    source_identity: { version: 'validator_source_identity_v1', documents: { base: base.current_source_sha256 } },
    evidence_set: summaryEvidenceOver([row], 'base') };

  it('the truth documents carry each document’s current source and subtype', () => {
    expect(projectOverviewTruthDocuments([row as never])[0]).toMatchObject({
      current_source_sha256: base.current_source_sha256, document_subtype: 'base_contract' });
  });
  it('with them a current stored ceiling resolves; dropping the source identity holds it', () => {
    const resolve = (documents: unknown[]) => resolveCanonicalProjectTruthSections({ documents, validationSummary: summary } as never)
      .find((section) => section.key === 'contract')!.rows.find((entry) => entry.key === 'contract_ceiling')!;
    const truthDocuments = projectOverviewTruthDocuments([row as never]);
    expect(resolve(truthDocuments)).toMatchObject({ value: '$45,250', state: 'resolved' });
    expect(resolve(truthDocuments.map(({ current_source_sha256: _sha, ...rest }) => rest)).value).not.toBe('$45,250');
  });
  it('the overview model holds the stored ceiling unless it is given the project’s relationships', () => {
    const model = (documentRelationships?: unknown[]) => buildProjectOverviewModel({
      project: { id: 'project-ordinary', name: 'P', code: 'P', status: 'active', created_at: '2026-01-01T00:00:00Z',
        validation_status: 'VALIDATED', validation_summary_json: summary } as never,
      documents: [row as never], decisions: [], tasks: [], activityEvents: [], members: [],
      documentRelationships: documentRelationships as never });
    expect(model([]).validator_summary.nte_amount).toBe(45250);
    expect(model(undefined).validator_summary.nte_amount).toBeNull();
  });
});
