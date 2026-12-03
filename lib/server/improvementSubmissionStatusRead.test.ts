import { describe, expect, it } from 'vitest';

import {
  readImprovementSubmissionStatus,
  type ImprovementStatusReadAdmin,
} from '@/lib/server/improvementSubmissionStatusRead';

const SUBMISSION = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';
const OTHER_ORG = '33333333-3333-4333-8333-333333333333';
const TRIAGE = '44444444-4444-4444-8444-444444444444';
const PLAN = '55555555-5555-4555-8555-555555555555';
const REVIEW = '66666666-6666-4666-8666-666666666666';

type Row = Record<string, unknown>;
function adminFor(data: Record<string, Row[]>) {
  const reads: Array<{ table: string; columns: string; filters: Array<[string, unknown]> }> = [];
  const admin = {
    from(table: string) {
      return {
        select(columns: string) {
          const filters: Array<[string, unknown]> = [];
          reads.push({ table, columns, filters });
          let descending: string | null = null;
          let limit = Infinity;
          const run = () => {
            const result = (data[table] ?? []).filter((row) => filters.every(([column, value]) =>
              Array.isArray(value) ? value.includes(row[column]) : row[column] === value));
            if (descending) result.sort((a, b) => String(b[descending!]).localeCompare(String(a[descending!])));
            return result.slice(0, limit);
          };
          const query = {
            eq(column: string, value: unknown) { filters.push([column, value]); return query; },
            in(column: string, values: readonly string[]) { filters.push([column, values]); return query; },
            order(column: string, options: { ascending: boolean }) {
              if (!options.ascending) descending = column;
              return query;
            },
            limit(count: number) { limit = count; return query; },
            maybeSingle() { return Promise.resolve({ data: run()[0] ?? null, error: null }); },
            then(resolve: (value: { data: Row[]; error: null }) => unknown) {
              return Promise.resolve(resolve({ data: run(), error: null }));
            },
          };
          return query;
        },
      };
    },
  } as unknown as ImprovementStatusReadAdmin;
  return { admin, reads };
}

function fixture(kind = 'operator_reported_improvement') {
  return {
    improvement_signal_submissions: [
      { id: SUBMISSION, organization_id: ORG, signal_kind: kind, submitted_at: '2026-12-02T10:00:00Z' },
    ],
    improvement_signal_triage_reviews: [
      { id: TRIAGE, submission_id: SUBMISSION, organization_id: ORG,
        triage_version: 1, disposition: 'route_to_engineering' },
    ],
    workflow_repository_plan_v2_runs: [
      { id: PLAN, triage_review_id: TRIAGE, triage_version: 1 },
    ],
    workflow_repository_plan_recommendation_reviews: [
      { id: REVIEW, plan_v2_run_id: PLAN, recommendation_id: `rec_${'a'.repeat(64)}`,
        review_version: 1, disposition: 'accepted' },
    ],
    linear_projection_correlations: [
      { review_id: REVIEW, status: 'projected', linear_issue_identifier: 'ENG-17',
        created_at: '2026-12-02T12:00:00Z' },
    ],
  };
}

describe('readImprovementSubmissionStatus', () => {
  it('returns bounded local status for a novel submission without exposing source content', async () => {
    const { admin, reads } = adminFor(fixture());
    const result = await readImprovementSubmissionStatus({ submissionId: SUBMISSION, organizationId: ORG }, { admin });
    expect(result).toEqual({ status: 'ok', view: {
      submission: { id: SUBMISSION, signalKind: 'operator_reported_improvement',
        submittedAt: '2026-12-02T10:00:00Z' },
      triage: { disposition: 'route_to_engineering', version: 1 },
      engineeringReviews: [{ recommendationId: `rec_${'a'.repeat(64)}`,
        disposition: 'accepted', reviewVersion: 1,
        linear: { status: 'projected', issueIdentifier: 'ENG-17' } }],
    } });
    expect(reads.map((read) => read.columns).join(' ')).not.toMatch(/payload|rationale|reviewer_actor_id|raw_output/);
    expect(reads[0]?.filters).toContainEqual(['organization_id', ORG]);
  });

  it('hides another organization before reading any related records', async () => {
    const { admin, reads } = adminFor(fixture());
    expect(await readImprovementSubmissionStatus({ submissionId: SUBMISSION, organizationId: OTHER_ORG },
      { admin })).toEqual({ status: 'not_found' });
    expect(reads).toHaveLength(1);
  });

  it('uses the latest triage and current review, withholding superseded approval', async () => {
    const data = fixture('recurring_manual_correction');
    data.improvement_signal_triage_reviews.push({ id: '77777777-7777-4777-8777-777777777777',
      submission_id: SUBMISSION, organization_id: ORG, triage_version: 2, disposition: 'defer' });
    const { admin } = adminFor(data);
    expect(await readImprovementSubmissionStatus({ submissionId: SUBMISSION, organizationId: ORG },
      { admin })).toMatchObject({ status: 'ok', view: {
        submission: { signalKind: 'recurring_manual_correction' },
        triage: { disposition: 'defer', version: 2 }, engineeringReviews: [],
      } });

    data.improvement_signal_triage_reviews.pop();
    data.workflow_repository_plan_recommendation_reviews.push({
      id: '88888888-8888-4888-8888-888888888888', plan_v2_run_id: PLAN,
      recommendation_id: `rec_${'a'.repeat(64)}`, review_version: 2, disposition: 'rejected',
    });
    const second = adminFor(data);
    expect(await readImprovementSubmissionStatus({ submissionId: SUBMISSION, organizationId: ORG },
      { admin: second.admin })).toMatchObject({ status: 'ok', view: { engineeringReviews: [] } });
  });

  it('refuses malformed identity and unknown signal kinds', async () => {
    const { admin } = adminFor(fixture('unexpected_customer_text'));
    expect(await readImprovementSubmissionStatus({ submissionId: 'bad', organizationId: ORG },
      { admin })).toEqual({ status: 'invalid_input' });
    expect(await readImprovementSubmissionStatus({ submissionId: SUBMISSION, organizationId: ORG },
      { admin })).toEqual({ status: 'read_failed' });
  });
});
