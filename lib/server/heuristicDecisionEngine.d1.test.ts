import { afterEach, describe, expect, it, vi } from 'vitest';

// Gate 3 D1 (20261117210000): termination, insurance and bonding text is the
// extractor's first-keyword excerpt. Its presence never establishes contract
// completeness or a FEMA eligibility decision, and its absence never creates a
// "missing clause" finding - with guarded A2 serving on or off. Independently
// supported decisions (rates, contract type) are unchanged.
const inserted: Array<Array<{ decision_type: string; decision_value: string }>> = [];
vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: () => ({
    from: () => ({
      delete: () => ({ eq: async () => ({ error: null }) }),
      insert: (rows: Array<{ decision_type: string; decision_value: string }>) => {
        inserted.push(rows);
        return { select: async () => ({ data: rows, error: null }) };
      },
    }),
  }),
}));

const { runDecisionEngine } = await import('@/lib/server/heuristicDecisionEngine');

function extraction(withExcerpts: boolean) {
  return {
    fields: {
      scope_mentions: ['debris removal'],
      rate_mentions: ['$120 per cubic yard'],
      typed_fields: {
        schema_type: 'contract',
        fema_reference: true,
        rate_table: [{ unit: 'Cubic Yard', rate_amount: 120 }],
        termination_clause: withExcerpts ? 'Termination for Cause, In the event of any breach … natur' : null,
        insurance_requirements: withExcerpts ? 'liability or waiving any right established hereunder' : null,
        bonding_requirements: withExcerpts ? 'Bond" and " Formal Written Protest " must be filed' : null,
      },
    },
  };
}

const EXCERPT_DECISIONS = new Set(['contract_completeness', 'contract_gap', 'fema_eligibility', 'fema_eligibility_gap']);

async function decisions(withExcerpts: boolean) {
  inserted.length = 0;
  await runDecisionEngine({ documentId: 'doc-1', organizationId: 'org-1',
    extraction: extraction(withExcerpts) as unknown as Parameters<typeof runDecisionEngine>[0]['extraction'] });
  return (inserted[0] ?? []).map((row) => `${row.decision_type}:${row.decision_value}`).sort();
}

describe('Gate 3 D1: heuristic contract decisions never rest on unproven excerpts', () => {
  afterEach(() => { delete process.env.EIGHTFORGE_A2_GUARDED_SERVING_ENABLED; });

  for (const guarded of ['true', 'false']) {
    it(`guarded serving ${guarded}: excerpts present or absent produce no completeness, gap or FEMA decision`, async () => {
      process.env.EIGHTFORGE_A2_GUARDED_SERVING_ENABLED = guarded;
      const present = await decisions(true);
      const absent = await decisions(false);
      for (const list of [present, absent]) {
        expect(list.filter((d) => EXCERPT_DECISIONS.has(d.split(':')[0]))).toEqual([]);
        // Independently supported decisions are unchanged.
        expect(list).toContain('contract_type:debris_contract');
        expect(list).toContain('rate_detected:true');
        expect(list).toContain('rate_validation:rate_high_cy');
      }
      expect(present).toEqual(absent);
    });
  }
});
