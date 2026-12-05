import { describe, expect, it } from 'vitest';
import { buildComparisonSourceSnapshot } from '@/lib/canonical/comparison/__fixtures__/authorityComparisonFixtures';
import { resolveDocumentPrecedence } from '@/lib/documentPrecedence';
import type { DocumentFactReviewRow } from '@/lib/documentFactReviews';
import { A2AuthorityUnavailable } from '@/lib/server/guardedA2FactRead';
import {
  buildValidatorInputFromSourceSnapshot,
  currentConfirmedMissingReviews,
  deriveValidatorSourceSnapshot,
  executeProjectValidation,
  operatorAdmissionGap,
  operatorAdmitsUnavailableDocument,
  operatorConfirmedMissingAdmissionKeys,
  type GuardedWithheldState,
  type ValidatorSourceSnapshot,
} from '@/lib/validator/projectValidator';
import { RULE_OPERATOR_CONFIRMED_MISSING } from '@/lib/validator/rulePacks/operatorConfirmedMissing';
import type { ValidatorFindingResult } from '@/lib/validator/shared';

// F-3 (founder decision, 2026-12-02): "Confirm missing" counts toward review
// completion and admission, but it is never a value. Checks that need the field
// keep their semantics, unrelated checks proceed, and the run is never clean.
const pinned = { publicationId: 'pub-1', generationId: 'gen-1' };
const refusal = new A2AuthorityUnavailable('doc-1', 'pending_evidence_review', pinned);
const withheld = (keys: string[]): GuardedWithheldState => ({
  status: 'pending_evidence_review', publicationId: 'pub-1', generationId: 'gen-1', withheldFieldKeys: keys,
});
const MSA = ['contract_date', 'contractor_name_source', 'effective_date', 'executed_date', 'expiration_date',
  'insurance_requirements', 'vendor_name'];
const params = (keys: string[], corrections: string[], confirmed: string[] = []) => ({
  refusal, withheld: withheld(keys), currentCorrectionFieldKeys: corrections, confirmedMissingFieldKeys: confirmed,
});

describe('F-3: Confirm missing completes review of a withheld field', () => {
  const allButExecuted = ['contract_date', 'contractor_name', 'effective_date', 'expiration_date', 'insurance_requirements'];

  it('the MSA is admitted when the field its source does not state is confirmed missing', () => {
    const p = params(MSA, allButExecuted, ['executed_date']);
    expect(operatorAdmissionGap(p)).toEqual([]);
    expect(operatorAdmitsUnavailableDocument(p)).toBe(true);
    expect(operatorConfirmedMissingAdmissionKeys(p)).toEqual(['executed_date']);
  });

  it('without the confirmation the same field still holds the run (D-1 unchanged)', () => {
    const p = params(MSA, allButExecuted);
    expect(operatorAdmissionGap(p)).toEqual(['executed_date']);
    expect(operatorAdmitsUnavailableDocument(p)).toBe(false);
  });

  it('a confirmation covers only its own field', () => {
    expect(operatorAdmissionGap(params(MSA, allButExecuted, ['expiration_date']))).toEqual(['executed_date']);
  });

  it('a field the operator both corrected and confirmed missing is a correction, not missing', () => {
    expect(operatorConfirmedMissingAdmissionKeys(params(['executed_date'], ['executed_date'], ['executed_date']))).toEqual([]);
  });

  it('an empty withheld inventory is never released by a confirmation alone', () => {
    expect(operatorAdmitsUnavailableDocument(params([], [], ['executed_date']))).toBe(false);
    expect(operatorAdmitsUnavailableDocument(params([], [], ['nte_amount']))).toBe(false);
  });

  it('a ceiling confirmed missing closes the ceiling gap only when no correction is in conflict', () => {
    expect(operatorAdmitsUnavailableDocument(params(['nte_amount'], [], ['contract_ceiling']))).toBe(true);
    expect(operatorConfirmedMissingAdmissionKeys(params(['nte_amount'], [], ['nte_amount']))).toEqual(['nte_amount']);
    expect(operatorAdmissionGap(params(['nte_amount'], ['nte_amount', 'contract_ceiling'], ['nte_amount']))).toEqual(['nte_amount']);
  });

  it('still binds to the refused publication and generation', () => {
    const stale = { ...params(['executed_date'], [], ['executed_date']), withheld: { ...withheld(['executed_date']), generationId: 'gen-2' } };
    expect(operatorAdmissionGap(stale)).toBeNull();
    expect(operatorAdmitsUnavailableDocument(stale)).toBe(false);
  });
});

let seq = 0;
const review = (fieldKey: string, status: DocumentFactReviewRow['review_status'], at: string): DocumentFactReviewRow => ({
  id: `review-${++seq}`, organization_id: 'org', document_id: 'doc-1', field_key: fieldKey, review_status: status,
  reviewed_value_json: null, reviewed_by: 'operator-1', reviewed_at: at, notes: null, reviewed_source_sha256: 'a'.repeat(64),
});

describe('F-3: which confirmation is current', () => {
  it('the latest review of the field decides', () => {
    const later = currentConfirmedMissingReviews([
      review('executed_date', 'missing_confirmed', '2026-12-01T10:00:00Z'),
      review('executed_date', 'needs_followup', '2026-12-01T11:00:00Z'),
    ], []);
    expect(later).toEqual([]);
    const reconfirmed = currentConfirmedMissingReviews([
      review('executed_date', 'needs_followup', '2026-12-01T10:00:00Z'),
      review('executed_date', 'missing_confirmed', '2026-12-01T11:00:00Z'),
    ], []);
    expect(reconfirmed.map((row) => row.field_key)).toEqual(['executed_date']);
  });

  it('a value confirmation is never a missing confirmation', () => {
    expect(currentConfirmedMissingReviews([review('executed_date', 'confirmed', '2026-12-01T10:00:00Z')], [])).toEqual([]);
  });

  it('a current correction on the field (or its alias) governs instead', () => {
    expect(currentConfirmedMissingReviews([review('vendor_name', 'missing_confirmed', '2026-12-01T10:00:00Z')],
      ['contractor_name'])).toEqual([]);
    expect(currentConfirmedMissingReviews([review('nte_amount', 'missing_confirmed', '2026-12-01T10:00:00Z')],
      ['contract_ceiling'])).toEqual([]);
  });
});

/** A complete Validator source snapshot whose contract has no ceiling fact. */
function snapshot(confirmedMissing: boolean): ValidatorSourceSnapshot {
  const base = buildComparisonSourceSnapshot({ projectId: 'fixture-f3', legacyRateScheduleItems: [], assembledContractPricingRows: [] });
  return {
    ...base,
    baseFactLookups: { ...base.baseFactLookups, contractCeilingType: null, nteFact: null },
    ...(confirmedMissing ? { operatorConfirmedMissing: [{
      documentId: 'fixture-contract', fieldKey: 'nte_amount', reviewId: 'review-f3', reviewedBy: 'operator-1',
      reviewedAt: '2026-12-02T09:00:00Z', reviewedSourceSha256: 'b'.repeat(64), publicationId: 'pub-1', generationId: 'gen-1',
    }] } : {}),
  };
}
function run(snap: ValidatorSourceSnapshot) {
  const executed = executeProjectValidation(buildValidatorInputFromSourceSnapshot(snap, { authorityMode: 'legacy' })).result;
  return { ...executed, findings: executed.findings as unknown as ValidatorFindingResult[] };
}
const signature = (finding: ValidatorFindingResult) =>
  `${finding.rule_id}|${finding.subject_id}|${finding.field}|${finding.severity}|${JSON.stringify(finding.actual)}`;

describe('F-3: a confirmed-missing field through the Validator (public snapshot boundary)', () => {
  const control = run(snapshot(false));
  const confirmed = run(snapshot(true));

  it('records one open finding with the field, the document, the review provenance and where to find the value', () => {
    const findings = confirmed.findings.filter((finding) => finding.rule_id === RULE_OPERATOR_CONFIRMED_MISSING);
    expect(findings).toHaveLength(1);
    const [finding] = findings;
    expect(finding).toMatchObject({ severity: 'warning', status: 'open', field: 'nte_amount',
      subject_id: 'fixture-contract:nte_amount', actual: 'confirmed missing by operator review; no value' });
    const evidence = JSON.stringify(finding);
    for (const fragment of ['review-f3', 'operator-1', 'b'.repeat(64), 'pub-1', 'gen-1', 'amendment or change order']) {
      expect(evidence).toContain(fragment);
    }
    expect(control.findings.some((finding) => finding.rule_id === RULE_OPERATOR_CONFIRMED_MISSING)).toBe(false);
  });

  it('a check that needs the value stays unresolved: the ceiling is still reported missing, never satisfied', () => {
    expect(confirmed.findings.some((finding) => finding.rule_id === 'FINANCIAL_NTE_FACT_MISSING')).toBe(true);
    expect(confirmed.findings.some((finding) => ['FINANCIAL_NTE_EXCEEDED', 'FINANCIAL_NTE_APPROACHING'].includes(finding.rule_id))).toBe(false);
  });

  it('every other check runs exactly as without the confirmation: it qualifies nothing and suppresses nothing', () => {
    const others = (findings: ValidatorFindingResult[]) => findings
      .filter((finding) => finding.rule_id !== RULE_OPERATOR_CONFIRMED_MISSING).map(signature).sort();
    expect(others(confirmed.findings)).toEqual(others(control.findings));
    expect(others(confirmed.findings).length).toBeGreaterThan(0);
  });

  it('the run is never reported as fully validated while the field is unavailable', () => {
    expect(confirmed.status).not.toBe('VALIDATED');
  });
});

// The production snapshot derivation (deriveValidatorSourceSnapshot): a held
// governing contract, its withheld fields, and the operator's current
// source-bound corrections and reviews.
const SHA = 'a'.repeat(64);
const OTHER_SHA = 'c'.repeat(64);
const P = 'f3-project';
const contract = { id: 'base', project_id: P, title: 'MSA', name: 'msa.pdf', document_type: 'contract',
  created_at: '2026-01-01T00:00:00Z', current_source_sha256: SHA,
  intelligence_trace: { classification: { family: 'contract' } } };
const correction = (fieldKey: string, value: unknown) => ({ id: `override-${fieldKey}`, organization_id: 'org',
  document_id: 'base', field_key: fieldKey, value_json: value, raw_value: null, action_type: 'correct', reason: 'read from source',
  created_by: 'operator-1', created_at: '2026-12-02T08:00:00Z', is_active: true, supersedes_override_id: null,
  reviewed_source_sha256: SHA });
function derive(reviewRows: DocumentFactReviewRow[]) {
  return deriveValidatorSourceSnapshot({
    project: { id: P, organization_id: 'org', name: 'P', validation_phase: 'contract_setup' },
    documents: [contract], factRows: [], legacyRowsByDocumentId: new Map(),
    overrideRows: [correction('nte_amount', 25000)], reviewRows, ruleStateByRuleId: new Map(),
    mobileTickets: [], loadTickets: [], transactionData: null, sourceArtifactSnapshotResult: { state: 'read', entries: [], digest: null },
    regionAssertionRows: [], precedenceFamilies: resolveDocumentPrecedence({ documents: [contract] as never, relationships: [] }),
    documentRelationships: [], contractUploadGuidance: null, invoiceLineRateLinkRows: [],
    a2Unavailable: new Map([['base', new A2AuthorityUnavailable('base', 'pending_evidence_review', pinned)]]),
    a2Withheld: new Map([['base', withheld(['executed_date', 'nte_amount'])]]),
  } as never);
}
/** The fields a held run names; fails the test if the run was not held as an admission gap. */
function heldFields(fn: () => unknown): readonly string[] | null {
  try { fn(); } catch (error) {
    if (error instanceof A2AuthorityUnavailable) return error.correctableFieldKeys;
    throw error;
  }
  throw new Error('expected the run to be held');
}
const confirmation = (sha: string) => ({ ...review('executed_date', 'missing_confirmed', '2026-12-02T09:00:00Z'),
  document_id: 'base', reviewed_source_sha256: sha });

describe('F-3 in the production snapshot derivation', () => {
  it('a current confirmation admits the held contract and records the field it leaves without a value', () => {
    const confirmed = confirmation(SHA);
    const snap = derive([confirmed]);
    expect(snap.operatorConfirmedMissing).toEqual([{ documentId: 'base', fieldKey: 'executed_date', reviewId: confirmed.id,
      reviewedBy: 'operator-1', reviewedAt: '2026-12-02T09:00:00Z', reviewedSourceSha256: SHA, publicationId: 'pub-1',
      generationId: 'gen-1' }]);
  });

  it('without the confirmation the run is held and names the field to resolve', () => {
    expect(heldFields(() => derive([]))).toEqual(['executed_date']);
  });

  it('a confirmation made against an earlier source does not count', () => {
    expect(heldFields(() => derive([confirmation(OTHER_SHA)]))).toEqual(['executed_date']);
  });
});
