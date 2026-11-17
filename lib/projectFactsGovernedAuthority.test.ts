import { describe, expect, it } from 'vitest';
import type { GovernedRateAuthoritySummary, ProjectCompleteness } from '@/lib/canonical/governedFacts';
import { resolveCanonicalProjectTruthSections } from '@/lib/projectFacts';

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
  const sections = resolveCanonicalProjectTruthSections({ documents, governedAuthority });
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
