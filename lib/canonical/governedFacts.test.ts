import { describe, expect, it } from 'vitest';
import {
  assessProjectCompleteness,
  GovernedReadInconsistent,
  interpretScopedProjectRead,
  interpretScopedRateRows,
  overlayHumanCorrections,
  summarizeGovernedRateAuthority,
  type ScopedProjectReadRow,
  type ScopedRateRowReadRow,
} from '@/lib/canonical/governedFacts';
import type { DocumentFactOverrideRow } from '@/lib/documentFactOverrides';

const P = 'project-1';
const COVERAGE: Record<string, string> = {
  complete: 'complete', evidence_qualified_partial: 'partial', pending_evidence_review: 'unproven',
};

function state(doc: string, status: string, extra: Partial<ScopedProjectReadRow> = {}): ScopedProjectReadRow {
  return {
    project_status: 'read', document_id: doc, source_sha256: `sha-${doc}`, duplicate_of_document_id: null,
    publication_status: status, publication_id: `pub-${doc}`, generation_id: `gen-${doc}`,
    document_coverage: COVERAGE[status] ?? 'nonserving',
    inventory_state: status === 'complete' ? 'complete' : COVERAGE[status] ? 'incomplete' : 'unknown',
    candidate_count: 2, eligible_count: 1, candidate_ordinal: null, candidate_id: null, field_key: null,
    fact_scope: null, evidence_verdict: null, withholding_reason: null, fact_id: null, field_type: null,
    field_value_text: null, field_value_number: null, field_value_date: null, field_value_boolean: null,
    source: null, confidence: null, data: null, created_by: null, fact_created_at: null, ...extra,
  };
}
const fact = (base: ScopedProjectReadRow, key: string, scope: string, ordinal: number | null, value = 5): ScopedProjectReadRow => ({
  ...base, field_key: key, fact_scope: scope, evidence_verdict: 'verified', candidate_ordinal: ordinal,
  candidate_id: ordinal === null ? null : `c${ordinal}`, fact_id: scope === 'governing' ? `fact-${key}` : null,
  field_type: 'number', field_value_number: value, source: 'evidence_v1', confidence: '0.85',
});
const withheld = (base: ScopedProjectReadRow, key: string, ordinal: number, reason = 'claim_evidence_missing'): ScopedProjectReadRow => ({
  ...base, field_key: key, fact_scope: 'withheld', evidence_verdict: 'pending', withholding_reason: reason,
  candidate_ordinal: ordinal, candidate_id: `c${ordinal}`,
});

describe('interpretScopedProjectRead', () => {
  it('serves a partial generation\'s verified fact as scoped and lists the withheld one without a value', () => {
    const base = state('d1', 'evidence_qualified_partial');
    const read = interpretScopedProjectRead(P, [base, fact(base, 'nte_amount', 'verified_scoped', 0), withheld(base, 'contract_number', 1)]);
    expect(read.status).toBe('read');
    const [document] = read.documents;
    expect(document!.coverage).toBe('partial');
    expect(document!.inventory).toEqual({ state: 'incomplete', candidateCount: 2, eligibleCount: 1 });
    expect(document!.facts).toEqual([expect.objectContaining({ id: 'a2c:gen-d1:0', scope: 'verified_scoped',
      fieldKey: 'nte_amount', valueNumber: 5, confidence: 0.85 })]);
    expect(document!.withheld).toEqual([{ documentId: 'd1', fieldKey: 'contract_number', candidateOrdinal: 1,
      verdict: 'pending', reason: 'claim_evidence_missing' }]);
  });

  it('serves a complete generation\'s facts as governing with their activated ids', () => {
    const base = state('d1', 'complete');
    const read = interpretScopedProjectRead(P, [base, fact(base, 'nte_amount', 'governing', null)]);
    expect(read.documents[0]!.facts[0]).toMatchObject({ id: 'fact-nte_amount', scope: 'governing' });
  });

  it('a duplicate source contributes nothing', () => {
    const base = state('d2', 'evidence_qualified_partial', { duplicate_of_document_id: 'd1' });
    const read = interpretScopedProjectRead(P, [base, { ...fact(base, 'nte_amount', 'verified_scoped', 0), fact_scope: 'duplicate_source' }]);
    expect(read.documents[0]!.facts).toEqual([]);
    expect(read.documents[0]!.duplicateOfDocumentId).toBe('d1');
  });

  it.each([
    ['a withheld row carrying a value', (b: ScopedProjectReadRow) => [b, { ...withheld(b, 'x', 1), field_value_text: 'leak' }]],
    ['two served facts for one field', (b: ScopedProjectReadRow) => [b, fact(b, 'x', 'verified_scoped', 0), fact(b, 'x', 'verified_scoped', 1)]],
    ['a governing fact under a partial generation', (b: ScopedProjectReadRow) => [b, fact(b, 'x', 'governing', null)]],
    ['rows that disagree on the generation', (b: ScopedProjectReadRow) => [b, { ...fact(b, 'x', 'verified_scoped', 0), generation_id: 'other' }]],
    ['a missing state row', (b: ScopedProjectReadRow) => [fact(b, 'x', 'verified_scoped', 0)]],
    ['a duplicate document serving a fact', (b: ScopedProjectReadRow) => {
      const d = { ...b, duplicate_of_document_id: 'd0' };
      return [d, fact(d, 'x', 'verified_scoped', 0)];
    }],
  ])('fails loudly on %s', (_label, build) => {
    expect(() => interpretScopedProjectRead(P, build(state('d1', 'evidence_qualified_partial')))).toThrow(GovernedReadInconsistent);
  });

  it('an empty result is a read failure, never an empty clean project', () => {
    expect(interpretScopedProjectRead(P, []).status).toBe('read_failed');
  });

  it('reports not_found and no_documents explicitly', () => {
    const empty = { ...state('x', 'complete'), document_id: null };
    expect(interpretScopedProjectRead(P, [{ ...empty, project_status: 'not_found' }]).status).toBe('not_found');
    expect(interpretScopedProjectRead(P, [{ ...empty, project_status: 'no_documents' }]).status).toBe('no_documents');
  });
});

describe('assessProjectCompleteness', () => {
  const complete = state('a', 'complete');
  const partial = state('b', 'evidence_qualified_partial');
  const empty = state('c', 'pending_evidence_review', { inventory_state: 'empty', candidate_count: 0, eligible_count: 0 });
  const failed = state('d', 'failed');

  it('is complete only when every contributing document is complete', () => {
    const read = interpretScopedProjectRead(P, [complete, fact(complete, 'nte_amount', 'governing', null)]);
    expect(assessProjectCompleteness(read)).toMatchObject({ state: 'complete', reasons: [] });
  });

  it('a verified scoped fact never makes a project complete', () => {
    const read = interpretScopedProjectRead(P, [complete, partial, fact(partial, 'nte_amount', 'verified_scoped', 0)]);
    const result = assessProjectCompleteness(read);
    expect(result.state).toBe('incomplete');
    expect(result.reasons).toEqual(['document_partial:b']);
    expect(result.counts).toMatchObject({ complete: 1, partial: 1, verifiedFacts: 1 });
  });

  it('an empty inventory and a failed generation are named, not treated as coverage', () => {
    const result = assessProjectCompleteness(interpretScopedProjectRead(P, [complete, empty, failed]));
    expect(result.reasons).toEqual(['document_nonserving:d:failed', 'document_unproven:c:empty_inventory']);
  });

  it('duplicate sources are excluded from both coverage and counts', () => {
    const dup = state('e', 'evidence_qualified_partial', { duplicate_of_document_id: 'a' });
    const result = assessProjectCompleteness(interpretScopedProjectRead(P, [complete, dup]));
    expect(result).toMatchObject({ state: 'complete', counts: { duplicates: 1, contributing: 1 } });
  });

  it('a missing required source keeps the project incomplete', () => {
    const read = interpretScopedProjectRead(P, [complete]);
    expect(assessProjectCompleteness(read, { requiredSources: [{ family: 'contract', documentIds: ['a'] },
      { family: 'invoice', documentIds: [] }] })).toMatchObject({ state: 'incomplete', reasons: ['required_source_missing:invoice'] });
  });

  it('a project with no documents is incomplete; an unreadable or shadow project is nonserving', () => {
    expect(assessProjectCompleteness({ projectId: P, status: 'no_documents', documents: [] }).state).toBe('incomplete');
    expect(assessProjectCompleteness({ projectId: P, status: 'read_failed', documents: [] }).state).toBe('nonserving');
    expect(assessProjectCompleteness({ projectId: P, status: 'not_found', documents: [] }).state).toBe('nonserving');
    expect(assessProjectCompleteness(interpretScopedProjectRead(P, [state('s', 'shadow')])).state).toBe('nonserving');
  });
});

describe('overlayHumanCorrections (P-B)', () => {
  const partial = state('b', 'evidence_qualified_partial');
  const read = interpretScopedProjectRead(P, [partial, fact(partial, 'nte_amount', 'verified_scoped', 0), withheld(partial, 'contract_number', 1)]);
  const override = (id: string, key: string, active: boolean, createdAt: string, doc = 'b'): DocumentFactOverrideRow => ({
    id, organization_id: 'o', document_id: doc, field_key: key, value_json: `${id}-value`, raw_value: null,
    action_type: 'correct', reason: null, created_by: 'u', created_at: createdAt, is_active: active, supersedes_override_id: null,
  });

  it('the newest active correction takes precedence over a scoped fact and a withheld one', () => {
    const corrections = overlayHumanCorrections(read, [
      override('old', 'nte_amount', true, '2026-01-01'), override('new', 'nte_amount', true, '2026-02-01'),
      override('off', 'contract_number', false, '2026-03-01'), override('fix', 'contract_number', true, '2026-01-15'),
      override('stranger', 'nte_amount', true, '2026-01-01', 'unknown-document'),
    ]);
    expect(corrections).toEqual([
      expect.objectContaining({ fieldKey: 'contract_number', overrideId: 'fix', machine: 'withheld', displaySource: 'human_corrected' }),
      expect.objectContaining({ fieldKey: 'nte_amount', overrideId: 'new', machine: 'verified_scoped', value: 'new-value' }),
    ]);
  });

  it('a correction does not change coverage', () => {
    overlayHumanCorrections(read, [override('fix', 'contract_number', true, '2026-01-15')]);
    expect(assessProjectCompleteness(read).state).toBe('incomplete');
  });
});

function rateRow(status: string, authority: string, extra: Partial<ScopedRateRowReadRow> = {}): ScopedRateRowReadRow {
  return { publication_status: status, publication_id: 'pub', generation_id: 'gen', schedule_authority: authority,
    candidate_count: 15, eligible_count: 13, candidate_ordinal: null, row_scope: null, evidence_verdict: null,
    withholding_reason: null, row_fact: null, ...extra };
}

describe('scoped rate rows', () => {
  it('a partial schedule shows its verified rows but is never a governing schedule (Post Disaster shape)', () => {
    const verified = Array.from({ length: 13 }, (_, i) => rateRow('evidence_qualified_partial', 'incomplete', {
      candidate_ordinal: i, row_scope: 'verified_scoped', evidence_verdict: 'verified', row_fact: { rate: 36.26 } }));
    const subtotals = [13, 14].map((i) => rateRow('evidence_qualified_partial', 'incomplete', {
      candidate_ordinal: i, row_scope: 'review_required', evidence_verdict: 'unsupported',
      withholding_reason: 'table_cell_unresolved', row_fact: { rate: null } }));
    const schedule = interpretScopedRateRows('pd', [...verified, ...subtotals]);
    expect(schedule.scheduleAuthority).toBe('incomplete');
    expect(schedule.rows.filter((row) => row.scope === 'verified_scoped')).toHaveLength(13);
    expect(summarizeGovernedRateAuthority([schedule])).toEqual({ state: 'incomplete', governingRows: 0,
      verifiedScopedRows: 13, reviewRequiredRows: 2, incompleteDocumentIds: ['pd'], conflictingDocumentIds: [] });
  });

  it('OCR candidates stay review-required with no rate (Goodlettsville shape)', () => {
    const rows = [0, 1, 2, 3, 4].map((i) => rateRow('pending_evidence_review', 'incomplete', {
      candidate_ordinal: i, row_scope: 'review_required', evidence_verdict: 'pending', withholding_reason: 'ocr_rate_unverified',
      row_fact: { rate: null, description: `row ${i}` } }));
    const summary = summarizeGovernedRateAuthority([interpretScopedRateRows('gv', rows)]);
    expect(summary).toMatchObject({ state: 'incomplete', verifiedScopedRows: 0, reviewRequiredRows: 5, governingRows: 0 });
  });

  it('refuses a review-required row that carries a rate, or a scoped row outside a partial generation', () => {
    expect(interpretScopedRateRows('x', [rateRow('pending_evidence_review', 'incomplete', {
      candidate_ordinal: 0, row_scope: 'review_required', row_fact: { rate: 9 } })]).status).toBe('inconsistent');
    expect(interpretScopedRateRows('x', [rateRow('complete', 'complete', {
      candidate_ordinal: 0, row_scope: 'verified_scoped', evidence_verdict: 'verified', row_fact: { rate: 9 } })]).status).toBe('inconsistent');
  });

  it('only all-complete schedules govern; one incomplete or unreadable pricing document keeps it incomplete', () => {
    const complete = interpretScopedRateRows('a', [rateRow('complete', 'complete', {
      candidate_ordinal: 0, row_scope: 'governing', evidence_verdict: 'verified', row_fact: { rate: 125 } })]);
    expect(summarizeGovernedRateAuthority([complete]).state).toBe('governing');
    expect(summarizeGovernedRateAuthority([complete, interpretScopedRateRows('b', [])]).state).toBe('incomplete');
    expect(summarizeGovernedRateAuthority([interpretScopedRateRows('b', [])]).state).toBe('nonserving');
    expect(summarizeGovernedRateAuthority([]).state).toBe('none');
  });
});

describe('A2-S2 spreadsheet coverage in the governed project read', () => {
  const sheet = (doc: string, status: string, coverage: string, extra: Partial<ScopedProjectReadRow> = {}): ScopedProjectReadRow => ({
    ...state(doc, 'complete'), publication_status: status, publication_id: null, source_sha256: null,
    generation_id: `sheet-gen-${doc}`, document_coverage: coverage, inventory_state: coverage === 'complete' ? 'complete' : 'incomplete',
    candidate_count: null, eligible_count: null, coverage_source: 'a2_s2_spreadsheet', ...extra,
  });

  it('takes coverage from A2-S2 and serves no spreadsheet fact', () => {
    const read = interpretScopedProjectRead(P, [sheet('s1', 'complete', 'partial'), sheet('s2', 'legacy_unverified', 'unproven')]);
    expect(read.documents.map((d) => [d.documentId, d.coverageSource, d.coverage, d.facts.length, d.publicationId]))
      .toEqual([['s1', 'a2_s2_spreadsheet', 'partial', 0, null], ['s2', 'a2_s2_spreadsheet', 'unproven', 0, null]]);
  });

  it('a spreadsheet keeps the project incomplete until A2-S2 makes it serving-eligible', () => {
    const contract = state('c', 'complete');
    expect(assessProjectCompleteness(interpretScopedProjectRead(P, [contract, sheet('s1', 'complete', 'partial')])))
      .toMatchObject({ state: 'incomplete', reasons: ['document_partial:s1'] });
    expect(assessProjectCompleteness(interpretScopedProjectRead(P, [contract, sheet('s1', 'complete', 'complete')])).state)
      .toBe('complete');
  });

  it.each([
    ['a coverage A2-S2 cannot produce for its state', (s: typeof sheet) => [s('s1', 'pending', 'complete')]],
    ['a spreadsheet row carrying a fact', (s: typeof sheet) => [s('s1', 'complete', 'partial'),
      { ...s('s1', 'complete', 'partial'), field_key: 'x', fact_scope: 'governing' }]],
    ['a spreadsheet with an A1 publication', (s: typeof sheet) => [s('s1', 'complete', 'partial', { publication_id: 'pub' })]],
    ['an unknown coverage source', (s: typeof sheet) => [s('s1', 'complete', 'partial', { coverage_source: 'guess' })]],
  ])('fails loudly on %s', (_label, build) => {
    expect(() => interpretScopedProjectRead(P, build(sheet))).toThrow(GovernedReadInconsistent);
  });
});
