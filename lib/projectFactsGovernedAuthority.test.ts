import { describe, expect, it } from 'vitest';
import type { GovernedRateAuthoritySummary, ProjectCompleteness } from '@/lib/canonical/governedFacts';
import { resolveCanonicalProjectTruthSections } from '@/lib/projectFacts';
import { withCurrentTraces } from '@/lib/__fixtures__/storedSummaryEvidence';

// A contract whose ANALYSIS BLOB claims a rate schedule with 40 rows. Under
// governed serving that claim must not decide the project truth.
const documents = [{
  id: 'contract-doc-1',
  title: 'Governing Contract',
  name: 'contract.pdf',
  created_at: '2026-02-09T10:00:00Z',
  document_type: 'contract',
  intelligence_trace: {
    classification: { family: 'contract' },
    facts: { rate_row_count: 40 },
    contract_analysis: {
      rate_schedule_rows: Array.from({ length: 40 }, (_, i) => ({ row_id: `r${i}` })),
      pricing_model: {
        rate_schedule_present: { value: true, state: 'explicit', source_fact_ids: ['rate_schedule_present'] },
      },
    },
  },
}];

const completeness = (state: ProjectCompleteness['state'], counts: Partial<ProjectCompleteness['counts']> = {}): ProjectCompleteness => ({
  state, reasons: state === 'complete' ? [] : ['document_partial:contract-doc-1'],
  counts: { documents: 1, contributing: 1, complete: 0, partial: 0, unproven: 0, nonserving: 0, duplicates: 0,
    verifiedFacts: 0, withheldFacts: 0, ...counts },
});
const rate = (summary: Partial<GovernedRateAuthoritySummary>): GovernedRateAuthoritySummary => ({
  state: 'none', governingRows: 0, verifiedScopedRows: 0, reviewRequiredRows: 0, incompleteDocumentIds: [], ...summary,
});

function rows(governedAuthority?: Parameters<typeof resolveCanonicalProjectTruthSections>[0]['governedAuthority']) {
  const sections = resolveCanonicalProjectTruthSections(withCurrentTraces({ documents, governedAuthority }));
  const find = (section: string, key: string) => sections.find((s) => s.key === section)?.rows.find((row) => row.key === key);
  return { rateSchedule: find('contract', 'rate_schedule'), coverage: find('validation', 'evidence_coverage') };
}

describe('project truth under governed authority (Gate 3 P-C)', () => {
  it('legacy behaviour is unchanged when no governed authority is supplied', () => {
    const { rateSchedule, coverage } = rows();
    expect(rateSchedule?.value).toMatch(/^Rate schedule present\./);
    expect(coverage).toBeUndefined();
  });

  it('a partial schedule shows its verified rows and is never presented as governing (Post Disaster)', () => {
    const { rateSchedule, coverage } = rows({
      rateAuthority: rate({ state: 'incomplete', verifiedScopedRows: 13, reviewRequiredRows: 2, incompleteDocumentIds: ['contract-doc-1'] }),
      completeness: completeness('incomplete', { partial: 1, verifiedFacts: 13 }),
    });
    expect(rateSchedule).toMatchObject({ state: 'requires_review', source_label: 'Governed rate authority',
      value: 'Rate schedule incomplete: 13 of 15 rows individually verified, 2 require review. Not a governing schedule.' });
    expect(coverage).toMatchObject({ state: 'requires_review',
      value: 'Evidence incomplete: 0 of 1 document fully verified; 1 partially verified.' });
  });

  it('OCR-only candidates are review-required, not a schedule (Goodlettsville)', () => {
    const { rateSchedule } = rows({ rateAuthority: rate({ state: 'incomplete', reviewRequiredRows: 5 }),
      completeness: completeness('incomplete', { unproven: 1 }) });
    expect(rateSchedule?.value).toBe('Rate schedule incomplete: 0 of 5 rows individually verified, 5 require review. Not a governing schedule.');
  });

  it('absent verified rows are not reported as a missing schedule (P-A)', () => {
    const { rateSchedule } = rows({ rateAuthority: rate({ state: 'none' }), completeness: completeness('incomplete') });
    expect(rateSchedule).toMatchObject({ value: 'No verified rate schedule.', state: 'unresolved' });
  });

  it('only a complete governing schedule and full coverage resolve', () => {
    const { rateSchedule, coverage } = rows({ rateAuthority: rate({ state: 'governing', governingRows: 3 }),
      completeness: completeness('complete', { complete: 1 }) });
    expect(rateSchedule).toMatchObject({ value: 'Governing rate schedule verified (3 rows).', state: 'resolved' });
    expect(coverage).toMatchObject({ value: 'All 1 document fully verified.', state: 'resolved' });
  });

  it('unreadable authority is unavailable, never the blob claim', () => {
    const { rateSchedule, coverage } = rows({ rateAuthority: rate({ state: 'nonserving' }), completeness: completeness('nonserving') });
    expect(rateSchedule).toMatchObject({ value: 'Rate authority unavailable.', state: 'unresolved' });
    expect(coverage).toMatchObject({ value: 'Governed evidence unavailable.', state: 'unresolved' });
  });
});

describe('Gate 3 D1: contract dates under governed authority (20261117210000)', () => {
  // The analysis blob carries the extractor's positional dates (Golden:
  // the emergency-declaration date as effective AND expiration).
  const field = (value: string) => ({ field_id: 'x', label: 'x', object_family: 'contract_identity', value_type: 'date',
    value, state: 'explicit', criticality: 'high', confidence: 0.7, evidence_anchors: [], source_fact_ids: [], pattern_ids: [], notes: [] });
  const contract = [{
    id: 'contract-doc-1', title: 'Governing Contract', name: 'contract.pdf', created_at: '2026-02-09T10:00:00Z',
    document_type: 'contract',
    intelligence_trace: { classification: { family: 'contract' }, contract_analysis: {
      contract_identity: { effective_date: field('2026-01-24') },
      term_model: { expiration_date: field('2026-01-24') },
    } },
  }];
  const governedDoc = (facts: Array<{ fieldKey: string; scope: 'governing' | 'verified_scoped'; valueDate: string }>,
    duplicateOf: string | null = null) => ({
    documentId: 'contract-doc-1', status: 'evidence_qualified_partial', coverage: 'partial' as const,
    inventory: { state: 'incomplete' as const, candidateCount: 10, eligibleCount: facts.length },
    publicationId: 'p1', generationId: 'g1', sourceSha256: null, duplicateOfDocumentId: duplicateOf,
    coverageSource: 'a2_normalization' as const,
    facts: facts.map((f, i) => ({ id: `c${i}`, documentId: 'contract-doc-1', scope: f.scope, publicationId: 'p1',
      generationId: 'g1', candidateOrdinal: i, fieldKey: f.fieldKey, fieldType: 'date', valueText: null,
      valueNumber: null, valueDate: f.valueDate, valueBoolean: null, source: 'evidence_v1', confidence: 0.85, data: null })),
    withheld: [],
  });
  const base = { rateAuthority: rate({ state: 'none' }), completeness: completeness('incomplete', { partial: 1 }) };
  function dates(governedAuthority?: Parameters<typeof resolveCanonicalProjectTruthSections>[0]['governedAuthority']) {
    const sections = resolveCanonicalProjectTruthSections(withCurrentTraces({ documents: contract, governedAuthority }));
    const find = (key: string) => sections.find((s) => s.key === 'contract')?.rows.find((row) => row.key === key);
    return { period: find('contract_period'), expiration: find('expiration_status') };
  }

  it('legacy (no governed authority) still shows the analysis dates, unchanged', () => {
    expect(dates().period?.value).toMatch(/2026/);
  });

  it('withheld or missing governed dates are unavailable, never the stale analysis value', () => {
    for (const authority of [{ ...base }, { ...base, documents: [governedDoc([])], corrections: [] }]) {
      const { period, expiration } = dates(authority);
      expect(period).toMatchObject({ value: 'Unavailable', state: 'missing' });
      expect(expiration).toMatchObject({ value: 'Unavailable', state: 'missing' });
      expect(String(period?.value)).not.toMatch(/2026/);
    }
  });

  it('a governed date pair is shown from the governed inventory', () => {
    const { period, expiration } = dates({ ...base, corrections: [], documents: [governedDoc([
      { fieldKey: 'effective_date', scope: 'verified_scoped', valueDate: '2026-02-09' },
      { fieldKey: 'expiration_date', scope: 'verified_scoped', valueDate: '2030-05-09' }])] });
    expect(period).toMatchObject({ source_label: 'Governed evidence authority', state: 'derived' });
    expect(String(period?.value)).toMatch(/2030/);
    expect(expiration).toMatchObject({ source_label: 'Governed evidence authority' });
    expect(String(expiration?.value)).toMatch(/^Active through/);
  });

  it('an authorized human correction is shown through the existing overlay', () => {
    const { period } = dates({ ...base, documents: [governedDoc([])], corrections: [
      { documentId: 'contract-doc-1', fieldKey: 'effective_date', overrideId: 'o1', value: '2026-02-09',
        displaySource: 'human_corrected', machine: 'withheld', sourceBinding: 'current' },
      { documentId: 'contract-doc-1', fieldKey: 'expiration_date', overrideId: 'o2', value: '2026-05-10',
        displaySource: 'human_corrected', machine: 'withheld', sourceBinding: 'current' }] });
    expect(period).toMatchObject({ source_label: 'Human correction', state: 'resolved' });
  });

  it('a duplicate-source contract contributes no governed dates', () => {
    const { period } = dates({ ...base, corrections: [], documents: [governedDoc([
      { fieldKey: 'effective_date', scope: 'verified_scoped', valueDate: '2026-02-09' },
      { fieldKey: 'expiration_date', scope: 'verified_scoped', valueDate: '2030-05-09' }], 'contract-doc-0')] });
    expect(period).toMatchObject({ value: 'Unavailable', state: 'missing' });
  });
});
