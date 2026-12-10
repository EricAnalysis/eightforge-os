import { describe, expect, it } from 'vitest';

import { proofBearingRateRowCounts } from '@/lib/pipeline/documentPipeline';
import { contractSkill } from '@/lib/skills/contractSkill';
import type { NormalizedNodeDocument } from '@/lib/pipeline/types';

// FRI independent acceptance (2026-12-06), V1-02/V1-08: TDOT MOU #4 publishes
// three review-only candidates with null rates; the proven count is zero and
// the schedule is not confirmed.
describe('proof-bearing rate rows', () => {
  it('counts only rows with a published, non-withheld rate', () => {
    expect(proofBearingRateRowCounts([
      { rate: null }, { rate: null }, { rate: null },
    ])).toEqual({ proven: 0, review: 3 });
    expect(proofBearingRateRowCounts([
      { rate: 27 },
      { rate: 29, rate_authority: { status: 'review_required', basis: 'column_roles_unverified',
        candidate_rate: 29, candidate_rate_raw: '$29.00' } },
      { rate_amount: 96 },
    ])).toEqual({ proven: 2, review: 1 });
  });

  it('a cited schedule with zero proven rows is not confirmed', () => {
    const fact = (value: unknown, extra: Record<string, unknown> = {}) => ({
      value, evidence_refs: ['ev-1'], missing_source_context: [], confidence: 0.9, ...extra });
    const document = {
      id: 'mou', document_id: 'mou', family: 'contract', title: 'MOU #4', evidence: [],
      section_signals: { rate_section_present: true, rate_section_pages: [3] },
      structured_fields: {}, gaps: [], facts: [], text_preview: 'Rate schedule', related_document_ids: [],
      fact_map: {
        rate_schedule_present: fact(true),
        rate_schedule_pages: fact('p. 3'),
        rate_row_count: fact(0, { missing_source_context: ['3 review-only rate candidate(s) withheld: no proven rate; not counted.'] }),
      },
    } as unknown as NormalizedNodeDocument;
    const output = contractSkill.run({
      primaryDocument: document, relatedDocuments: [],
      allEvidenceById: new Map([['ev-1', { id: 'ev-1', text: 'Rate schedule', location: {} } as never]]),
    } as never);
    const ids = output.decisions.map((decision) => decision.id);
    expect(ids).not.toContain('contract:rate_schedule_confirmed');
    expect(ids).toContain('contract:rate_schedule_rows_unproven');
  });
});
