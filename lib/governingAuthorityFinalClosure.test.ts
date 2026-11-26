/**
 * V1 authority final closure — Phase B regressions. These are the independent
 * re-audit's governing probes (re-audit-probe.cjs, 9c937e7), run through the
 * production builders with the outcome the invariant requires:
 *
 *   An ineligible source (reference-only, superseded, archived) reaches no
 *   current authoritative consumer by any path: a linked amendment, an attached
 *   schedule, a stored Validator summary, an invoice fallback. A stored
 *   document id names the governing contract only if it is a current, eligible
 *   CONTRACT. Conflicting eligible schedules are not a governing schedule.
 *
 * Ineligible sources stay readable as evidence (family membership and
 * considered ids); only their current authority is removed.
 */
import assert from 'node:assert/strict';
import { describe, expect, it } from 'vitest';

import { rateDocumentsSetAsideByOperatorSelection, resolveDocumentPrecedence, resolveDocumentTruthCategoryIds } from '@/lib/documentPrecedence';
import { resolveCanonicalProjectTruthSections } from '@/lib/projectFacts';
import { deriveValidatorSourceSnapshot } from '@/lib/validator/projectValidator';
import { interpretScopedRateRows, summarizeGovernedRateAuthority } from '@/lib/canonical/governedFacts';
import { validationSummaryEvidenceSet } from '@/lib/validationSummarySource';
import { FIXTURE_REVISION, withCurrentTraces } from '@/lib/__fixtures__/storedSummaryEvidence';

const P = 'test-project';
const INELIGIBLE = ['reference_only', 'superseded', 'archived'] as const;
type Doc = Record<string, unknown> & { id: string };
const doc = (id: string, extras: Record<string, unknown> = {}): Doc => ({ id, project_id: P, title: id, name: `${id}.pdf`,
  document_type: 'contract', created_at: '2026-01-01T00:00:00Z', ...extras });
const edge = (id: string, type: string, target = 'base') => ({ id: `${id}:${type}`, project_id: P, source_document_id: id,
  target_document_id: target, relationship_type: type });
const base = doc('base', { intelligence_trace: { classification: { family: 'contract' }, facts: { nte_amount: 10000 } } });
const nte = (id: string, n: number) => ({ id: `${id}-nte`, document_id: id, field_key: 'nte_amount', field_type: 'number',
  field_value_number: n, status: 'active', source: 'normalized' });

function truth(key: string, inputs: Record<string, unknown>) {
  return resolveCanonicalProjectTruthSections(withCurrentTraces(inputs as never))
    .find((section) => section.key === 'contract')!.rows.find((row) => row.key === key)!;
}

function snapshot(documents: Doc[], documentRelationships: ReturnType<typeof edge>[], extras: Record<string, unknown> = {}) {
  return deriveValidatorSourceSnapshot({
    project: { id: P, organization_id: 'org', name: 'P', validation_phase: 'contract_setup' },
    documents, factRows: [], legacyRowsByDocumentId: new Map(), overrideRows: [], reviewRows: [], ruleStateByRuleId: new Map(),
    mobileTickets: [], loadTickets: [], transactionData: null, sourceArtifactSnapshotResult: { state: 'read', entries: [], digest: null },
    regionAssertionRows: [], precedenceFamilies: resolveDocumentPrecedence({ documents: documents as never, relationships: documentRelationships }),
    documentRelationships, contractUploadGuidance: null, invoiceLineRateLinkRows: [], ...extras,
  } as never);
}

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const identityOf = (documents: Record<string, string | null>) => ({ version: 'validator_source_identity_v1', documents });
// V1 final authority acceptance: the evidence set a run over these documents records
// (the contract both supplied the ceiling and is the contract identity).
const evidenceFor = (documents: Doc[], relationships: ReturnType<typeof edge>[] = [], contributor = 'base') =>
  validationSummaryEvidenceSet({
    precedenceFamilies: resolveDocumentPrecedence({ documents: documents as never, relationships }),
    relationships,
    contributors: { nte_amount: contributor, contract_ceiling_type: contributor, contract_document_id: contributor },
    documents: documents.map((document) => ({ ...document, authority_revision: FIXTURE_REVISION })),
  });

describe('A-02: a stored id names the governing contract only if it is a current eligible contract', () => {
  it('a lone invoice in the stored contract slot is never the governing contract', () => {
    const row = truth('governing_contract', { documents: [doc('invoice', { document_type: 'invoice' })],
      validationSummary: { contract_document_id: 'invoice' } });
    assert.notEqual(row.value, 'invoice');
  });

  it('a stored summary about another document does not supply the current contract ceiling (legacy lane)', () => {
    const row = truth('contract_ceiling', { documents: [base, doc('reference', { authority_status: 'reference_only' })],
      validationSummary: { contract_document_id: 'reference', nte_amount: 55555 } });
    assert.notEqual(row.value, '$55,555');
  });

  it('control: a stored summary about the selected contract, on its current source, supplies its ceiling', () => {
    const row = truth('contract_ceiling', { documents: [{ ...base, current_source_sha256: SHA_A }],
      validationSummary: { contract_document_id: 'base', nte_amount: 55555, source_identity: identityOf({ base: SHA_A }),
        evidence_set: evidenceFor([base]) } });
    expect(row).toMatchObject({ value: '$55,555', state: 'resolved' });
  });
});

describe('A-04/OD-1: linked documents never restore an ineligible source', () => {
  for (const status of INELIGIBLE) {
    it(`a linked ${status} amendment is not an amendment source and never supplies the NTE`, () => {
      const amend = doc('amend', { document_subtype: 'amendment', authority_status: status });
      const snap = snapshot([base, amend], [edge('amend', 'amends')], { factRows: [nte('base', 10000), nte('amend', 77777)] });
      assert.equal(snap.truthCategoryDocumentIds.amendments.includes('amend'), false);
      assert.equal(snap.baseFactLookups.nteFact?.document_id, 'base');
      const categories = resolveDocumentTruthCategoryIds({ families: resolveDocumentPrecedence({ documents: [base, amend] as never,
        relationships: [edge('amend', 'amends')] }), relationships: [edge('amend', 'amends')] });
      assert.equal(categories.amendments.includes('amend'), false);
    });

    it(`a linked ${status} amendment never supplies the NTE when the eligible base has none`, () => {
      const older = doc('old-terms', { document_subtype: 'amendment', authority_status: status });
      const snap = snapshot([doc('base'), older], [edge('old-terms', 'amends')], { factRows: [nte('old-terms', 73125)] });
      assert.equal(snap.baseFactLookups.nteFact ?? null, null);
    });

    it(`an attached ${status} price sheet supplies no priceable rate and no rate-present state`, () => {
      const sheet = doc('sheet', { document_type: 'price_sheet', authority_status: status });
      const snap = snapshot([base, sheet], [edge('sheet', 'attached_to')], { legacyRowsByDocumentId: new Map([['sheet', { document_id: 'sheet',
        data: { fields: { typed_fields: { rate_table: [{ rate_code: 'F01', description: 'Loading', unit_type: 'hour', rate_amount: 250 }],
          rate_schedule_present: true } } } }]]) });
      assert.equal(snap.truthCategoryDocumentIds.pricing.includes('sheet'), false);
      assert.deepEqual(snap.baseFactLookups.rateScheduleItems.map((item) => item.source_document_id), []);
      assert.notEqual(snap.baseFactLookups.rateSchedulePresent, true);
    });
  }

  it('control: a linked ACTIVE amendment and attached ACTIVE sheet still contribute', () => {
    const amend = doc('amend', { document_subtype: 'amendment' });
    const snap = snapshot([doc('base'), amend], [edge('amend', 'amends')], { factRows: [nte('amend', 73125)] });
    assert.equal(snap.truthCategoryDocumentIds.amendments.includes('amend'), true);
    assert.equal(snap.baseFactLookups.nteFact?.document_id, 'amend');
  });
});

describe('OD-1: a stored Validator summary is history, not current pricing', () => {
  const rateRow = { row_id: 'structural_table:pdf:table:p2:t3:r1', description: 'Vegetative Collect, Remove & Haul ROW to DMS 0 to 15 Miles',
    unit: 'Cubic Yard', rate: 27, category: 'Vegetative Collect, Remove & Haul', source_category: 'Vegetative Collect, Remove & Haul',
    canonical_category: 'vegetative', category_confidence: 0.92, page: 2, source_anchor_ids: ['anchor:p2:t3:r1'],
    rate_raw: 'Vegetative Collect, Remove & Haul | ROW to DMS 0 to 15 Miles | Cubic Yard | $27.00',
    material_type: 'Vegetative Collect, Remove & Haul', unit_type: 'Cubic Yard', rate_amount: 27 };
  const summaryFor = (documentId: string) => ({ contract_validation_context: { document_id: documentId,
    analysis: { rate_schedule_rows: [rateRow], pricing_model: { contract_ceiling_type: { value: 'rate_based' }, rate_schedule_present: { value: true } } } } });
  for (const status of INELIGIBLE) {
    it(`a stored summary about a ${status} contract supplies no context, rows or rate-present state`, () => {
      const snap = snapshot([doc('old', { authority_status: status })], [], {
        project: { id: P, organization_id: 'org', name: 'P', validation_phase: 'contract_setup', validation_summary_json: summaryFor('old') } });
      assert.equal(snap.contractValidationContext ?? null, null);
      assert.deepEqual(snap.assembledContractPricingRows, []);
      assert.deepEqual(snap.baseFactLookups.rateScheduleItems, []);
      assert.notEqual(snap.baseFactLookups.rateSchedulePresent, true);
    });
  }
});

describe('Invoice family: an ineligible invoice is not a billed invoice', () => {
  for (const status of INELIGIBLE) {
    it(`a ${status} invoice produces no Validator invoice`, () => {
      const snap = snapshot([doc('inv', { authority_status: status, document_type: 'invoice' })], [], {
        legacyRowsByDocumentId: new Map([['inv', { document_id: 'inv', data: { fields: { typed_fields: {
          invoice_number: 'INV-35', invoice_date: '2025-02-12', invoice_total: 500.25 } } } }]]) });
      assert.deepEqual(snap.invoices, []);
    });
  }
  it('control: an active invoice still produces a Validator invoice', () => {
    const snap = snapshot([doc('inv', { document_type: 'invoice' })], [], {
      legacyRowsByDocumentId: new Map([['inv', { document_id: 'inv', data: { fields: { typed_fields: {
        invoice_number: 'INV-35', invoice_date: '2025-02-12', invoice_total: 500.25 } } } }]]) });
    assert.equal(snap.invoices.length, 1);
  });
});

describe('Conflicting eligible schedules are not a governing schedule (P-C)', () => {
  const schedule = (id: string, rate: number, code = 'F01') => interpretScopedRateRows(id, [{
    publication_status: 'complete', publication_id: `${id}-pub`, generation_id: `${id}-gen`, schedule_authority: 'complete',
    candidate_count: 1, eligible_count: 1, candidate_ordinal: 1, row_scope: 'governing', evidence_verdict: 'verified',
    withholding_reason: null, row_fact: { rate_code: code, unit_type: 'hour', rate } }]);

  it('two complete schedules with conflicting F01 rates withhold a governing conclusion and keep both as evidence', () => {
    const summary = summarizeGovernedRateAuthority([schedule('sheet-1', 50), schedule('sheet-2', 100)]);
    assert.equal(summary.state, 'conflicting');
    assert.equal(summary.governingRows, 2);
    assert.deepEqual(summary.conflictingDocumentIds, ['sheet-1', 'sheet-2']);
  });

  it('control: compatible rows from two schedules still govern', () => {
    assert.equal(summarizeGovernedRateAuthority([schedule('sheet-1', 50), schedule('sheet-2', 50)]).state, 'governing');
    assert.equal(summarizeGovernedRateAuthority([schedule('sheet-1', 50), schedule('sheet-2', 75, 'F02')]).state, 'governing');
  });

  it('Project Truth shows the conflict as nonserving, never a governing schedule', () => {
    const rateAuthority = summarizeGovernedRateAuthority([schedule('sheet-1', 50), schedule('sheet-2', 100)]);
    const row = resolveCanonicalProjectTruthSections({ documents: [base] as never, governedAuthority: {
      rateAuthority, completeness: { state: 'complete', reasons: [], counts: { documents: 1, contributing: 1, complete: 1, partial: 0,
        unproven: 0, nonserving: 0, duplicates: 0, verifiedFacts: 0, withheldFacts: 0 } }, documents: [], corrections: [] } as never })
      .flatMap((section) => section.rows).find((candidate) => candidate.key === 'rate_schedule')!;
    expect(row.state).toBe('conflicted');
    expect(String(row.value)).not.toMatch(/^Governing rate schedule verified/);
  });
});

describe('Audit B: the legacy Validator applies a human correction only while bound to the current source', () => {
  const sha = (c: string) => c.repeat(64);
  const override = (reviewed: string | null) => ({ id: 'o1', organization_id: 'org', document_id: 'base', field_key: 'nte_amount',
    value_json: 250000, raw_value: null, action_type: 'correct', reason: 'qa', created_by: 'u', created_at: '2026-11-01T00:00:00Z',
    is_active: true, supersedes_override_id: null, reviewed_source_sha256: reviewed });
  const artifact = (s: string) => ({ state: 'read', digest: null, entries: [{ documentId: 'base', documentType: 'contract', documentRole: null,
    storagePath: null, sourceArtifactId: 'art', sourceSha256: s, logicalSourceIdentity: null, storageObjectVersion: 'v1', storageBucket: null,
    storageObjectPath: null, identityOrigin: null, mediaTypeSniffed: null, byteLength: null, artifactCreatedAt: null, exactSourceIdentity: null }] });
  // The current source is the document's own current_source_sha256: the
  // identity the write RPCs bind to, maintained by the database publication
  // first (document_current_source). The artifact snapshot is not consulted.
  const nteOf = (reviewed: string | null, current: string | null, latestArtifact = current ?? sha('f')) =>
    snapshot([doc('base', current ? { current_source_sha256: current } : {})], [], {
      factRows: [nte('base', 10000)], overrideRows: [override(reviewed)], sourceArtifactSnapshotResult: artifact(latestArtifact) })
      .baseFactLookups.nteFact?.value;

  it('bound to the current source: the correction applies', () => {
    expect(nteOf(sha('a'), sha('a'))).toBe(250000);
  });
  it('source replaced since review: held, the machine value stands', () => {
    expect(nteOf(sha('a'), sha('b'))).toBe(10000);
  });
  it('unbound: held until re-approved', () => {
    expect(nteOf(null, sha('a'))).toBe(10000);
  });
  it('the current source is the document\'s published identity, not a newer unpublished artifact', () => {
    expect(nteOf(sha('c'), sha('c'), sha('a'))).toBe(250000);
    expect(nteOf(sha('a'), sha('c'), sha('a'))).toBe(10000);
  });
  it('a document whose current source is unknown holds every correction (fail closed)', () => {
    expect(nteOf(sha('a'), null, sha('a'))).toBe(10000);
  });
});

// ── V1 final closure (Codex G-01 / G-02): a stored summary describes the
// source its run read. After a same-document source replacement its contract
// facts are history; they never become current ceiling or priceable rows.
describe('G-02: a stored summary after a same-document source replacement', () => {
  const rateRow = { row_id: 'structural_table:pdf:table:p2:t3:r1', description: 'Vegetative Collect, Remove & Haul ROW to DMS 0 to 15 Miles',
    unit: 'Cubic Yard', rate: 27, category: 'Vegetative Collect, Remove & Haul', source_category: 'Vegetative Collect, Remove & Haul',
    canonical_category: 'vegetative', category_confidence: 0.92, page: 2, source_anchor_ids: ['anchor:p2:t3:r1'],
    rate_raw: 'Vegetative Collect, Remove & Haul | ROW to DMS 0 to 15 Miles | Cubic Yard | $27.00',
    material_type: 'Vegetative Collect, Remove & Haul', unit_type: 'Cubic Yard', rate_amount: 27 };
  const summary = (identity: Record<string, string | null> | null) => ({
    contract_document_id: 'base', nte_amount: 55555,
    ...(identity ? { source_identity: identityOf(identity), evidence_set: evidenceFor([base]) } : {}),
    contract_validation_context: { document_id: 'base', analysis: { rate_schedule_rows: [rateRow],
      pricing_model: { contract_ceiling_type: { value: 'rate_based' }, rate_schedule_present: { value: true } } } } });
  const validatorRows = (identity: Record<string, string | null> | null, current: string | null) => {
    const snap = snapshot([doc('base', { authority_status: 'active', authority_revision: FIXTURE_REVISION,
      ...(current ? { current_source_sha256: current } : {}) })], [], {
      project: { id: P, organization_id: 'org', name: 'P', validation_phase: 'contract_setup', validation_summary_json: summary(identity) } });
    return { assembled: snap.assembledContractPricingRows.map((row) => row.rate),
      priceable: snap.baseFactLookups.rateScheduleItems.map((row) => row.rate_amount) };
  };
  const ceiling = (identity: Record<string, string | null> | null, current: string | null) => truth('contract_ceiling', {
    documents: [{ ...base, ...(current ? { current_source_sha256: current } : {}) }], validationSummary: summary(identity) });

  it('Validator: the old $27 row is not priceable after the contract was republished on a different SHA', () => {
    expect(validatorRows({ base: SHA_A }, SHA_B)).toEqual({ assembled: [], priceable: [] });
  });
  it('Validator: a summary that predates source recording supplies no rows', () => {
    expect(validatorRows(null, SHA_B)).toEqual({ assembled: [], priceable: [] });
  });
  it('Validator control: the stored row still serves while the contract is on the recorded source', () => {
    expect(validatorRows({ base: SHA_A }, SHA_A).assembled).toEqual([27]);
  });
  it('Project Truth (flag-off): the stored $55,555 is not the current ceiling after replacement or without a record', () => {
    expect(ceiling({ base: SHA_A }, SHA_B).value).not.toBe('$55,555');
    expect(ceiling(null, SHA_A).value).not.toBe('$55,555');
    expect(ceiling({ base: SHA_A }, null).value).not.toBe('$55,555');
  });
  it('Project Truth control: on the recorded source the stored ceiling is the current ceiling', () => {
    expect(ceiling({ base: SHA_A }, SHA_A)).toMatchObject({ value: '$55,555', state: 'resolved' });
  });
});

// ── V1 final closure (Codex G-03): rate overlap is judged at billing grain ──
describe('G-03: rate conflicts use the shared billing grain and the project decision', () => {
  // Codex's fixture: one served row per document.
  const pc = (id: string, unit: string, rate: number, route: string | null = null, category: string | null = null) =>
    interpretScopedRateRows(id, [{ publication_status: 'complete', publication_id: `${id}-pub`, generation_id: `${id}-gen`,
      schedule_authority: 'complete', candidate_count: 1, eligible_count: 1, candidate_ordinal: 1, row_scope: 'governing',
      evidence_verdict: 'verified', withholding_reason: null,
      row_fact: { description: 'Truck with operator', unit, rate, origin_destination: route, category } }] as never);
  const state = (...schedules: ReturnType<typeof pc>[]) => summarizeGovernedRateAuthority(schedules as never);

  it('Hour $50 and HR $100 for the same item are one contractual unit: conflicting, not governing', () => {
    expect(state(pc('doc-A', 'Hour', 50), pc('doc-B', 'HR', 100))).toMatchObject({ state: 'conflicting',
      conflictingDocumentIds: ['doc-A', 'doc-B'] });
  });
  it('distinct route bands with the same label and unit are distinct items: no conflict', () => {
    expect(state(pc('doc-A', 'Hour', 50, '0–15 miles'), pc('doc-B', 'Hour', 100, '16–30 miles')).state).toBe('governing');
  });
  it('a band known on one side only cannot prove the rows distinct: the differing rates withhold', () => {
    expect(state(pc('doc-A', 'Hour', 50, '0–15 miles'), pc('doc-B', 'Hour', 100)).state).toBe('conflicting');
  });
  it('the same price under unit aliases agrees', () => {
    expect(state(pc('doc-A', 'Hour', 50), pc('doc-B', 'HRS', 50)).state).toBe('governing');
  });
  it('different unit classes (Hour, Each) are different items, not a conflict', () => {
    expect(state(pc('doc-A', 'Hour', 50), pc('doc-B', 'Each', 100)).state).toBe('governing');
  });
  it('different categories are different items', () => {
    expect(state(pc('doc-A', 'Hour', 50, null, 'vegetative'), pc('doc-B', 'Hour', 100, null, 'c&d')).state).toBe('governing');
  });

  const family = (reason: string, governing: string | null) => ({ family: 'rate_sheet' as const, governing_document_id: governing,
    governing_reason: reason as never, documents: [{ id: 'sheet-1' }, { id: 'sheet-2' }] as never });
  it('an explicit operator selection sets the family\'s other sheets aside as rate sources (as the Validator does)', () => {
    expect(rateDocumentsSetAsideByOperatorSelection([family('operator_override', 'sheet-1')])).toEqual(['sheet-2']);
  });
  it('an automatic ordering sets nothing aside: recency never settles a rate conflict', () => {
    expect(rateDocumentsSetAsideByOperatorSelection([family('upload_recency_fallback', 'sheet-1')])).toEqual([]);
    expect(rateDocumentsSetAsideByOperatorSelection([{ ...family('operator_override', 'c1'), family: 'contract' as never }])).toEqual([]);
  });
});
