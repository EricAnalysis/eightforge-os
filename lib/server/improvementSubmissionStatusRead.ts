import { z } from 'zod';

import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';

const inputSchema = z.object({
  submissionId: z.string().uuid(),
  organizationId: z.string().uuid(),
}).strict();

const signalKinds = new Set([
  'recurring_deterministic_failure', 'recurring_manual_correction',
  'forgewing_rejected', 'qualification_demand', 'rule_semantics_review',
  'operator_reported_improvement',
]);
const triageDispositions = new Set([
  'route_to_engineering', 'customer_config_or_mapping', 'reject', 'defer',
]);
const linearStatuses = new Set(['claimed', 'projected', 'failed', 'withdrawn']);
const MAX_RELATED_ROWS = 100;

type QueryResult = PromiseLike<{ data: unknown; error: unknown }>;
type Query = QueryResult & {
  eq(column: string, value: unknown): Query;
  in(column: string, values: readonly string[]): Query;
  order(column: string, options: { ascending: boolean }): Query;
  limit(count: number): Query;
  maybeSingle(): QueryResult;
};
export type ImprovementStatusReadAdmin = {
  from(table: string): { select(columns: string): Query };
};

type Row = Record<string, unknown>;
function isRow(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function rows(value: unknown): Row[] | null {
  return Array.isArray(value) && value.every(isRow) && value.length <= MAX_RELATED_ROWS
    ? value : null;
}
function ids(values: readonly Row[], key: string): string[] {
  return [...new Set(values.flatMap((row) => typeof row[key] === 'string' ? [row[key] as string] : []))];
}

export type ImprovementSubmissionStatus = Readonly<{
  submission: Readonly<{ id: string; signalKind: string; submittedAt: string }>;
  triage: Readonly<{ disposition: string; version: number }> | null;
  engineeringReviews: readonly Readonly<{
    recommendationId: string;
    disposition: 'accepted' | 'modified';
    reviewVersion: number;
    linear: Readonly<{ status: string; issueIdentifier: string | null }> | null;
  }>[];
}>;

/** Organization-scoped, local-only progress for one improvement submission. */
export async function readImprovementSubmissionStatus(
  input: unknown,
  dependencies: Readonly<{ admin?: ImprovementStatusReadAdmin | null }> = {},
): Promise<
  | Readonly<{ status: 'ok'; view: ImprovementSubmissionStatus }>
  | Readonly<{ status: 'invalid_input' | 'not_found' | 'not_configured' | 'read_failed' }>
> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { status: 'invalid_input' };
  const admin = dependencies.admin === undefined
    ? getSupabaseAdmin() as unknown as ImprovementStatusReadAdmin | null
    : dependencies.admin;
  if (!admin) return { status: 'not_configured' };

  const { submissionId, organizationId } = parsed.data;
  try {
    const submissionRead = await admin.from('improvement_signal_submissions')
      .select('id, organization_id, signal_kind, submitted_at')
      .eq('id', submissionId).eq('organization_id', organizationId).maybeSingle();
    if (submissionRead.error) return { status: 'read_failed' };
    const submission = submissionRead.data;
    if (!isRow(submission)) return { status: 'not_found' };
    if (submission.id !== submissionId || submission.organization_id !== organizationId
      || typeof submission.signal_kind !== 'string' || !signalKinds.has(submission.signal_kind)
      || typeof submission.submitted_at !== 'string') return { status: 'read_failed' };

    const triageRead = await admin.from('improvement_signal_triage_reviews')
      .select('id, submission_id, organization_id, triage_version, disposition')
      .eq('submission_id', submissionId).eq('organization_id', organizationId)
      .order('triage_version', { ascending: false }).limit(1);
    if (triageRead.error) return { status: 'read_failed' };
    const triages = rows(triageRead.data);
    if (!triages) return { status: 'read_failed' };
    const latest = triages[0];
    if (latest && (typeof latest.id !== 'string' || latest.submission_id !== submissionId
      || latest.organization_id !== organizationId
      || typeof latest.triage_version !== 'number' || !Number.isInteger(latest.triage_version)
      || latest.triage_version < 1 || typeof latest.disposition !== 'string'
      || !triageDispositions.has(latest.disposition))) return { status: 'read_failed' };

    const base = {
      submission: { id: submissionId, signalKind: submission.signal_kind, submittedAt: submission.submitted_at },
      triage: latest ? { disposition: latest.disposition as string, version: latest.triage_version as number } : null,
    };
    if (!latest || latest.disposition !== 'route_to_engineering') {
      return { status: 'ok', view: { ...base, engineeringReviews: [] } };
    }

    const planRead = await admin.from('workflow_repository_plan_v2_runs')
      .select('id, triage_review_id, triage_version')
      .eq('triage_review_id', latest.id).eq('triage_version', latest.triage_version)
      .limit(MAX_RELATED_ROWS + 1);
    if (planRead.error) return { status: 'read_failed' };
    const plans = rows(planRead.data);
    if (!plans || plans.some((row) => typeof row.id !== 'string'
      || row.triage_review_id !== latest.id || row.triage_version !== latest.triage_version)) {
      return { status: 'read_failed' };
    }
    if (plans.length === 0) return { status: 'ok', view: { ...base, engineeringReviews: [] } };

    const reviewRead = await admin.from('workflow_repository_plan_recommendation_reviews')
      .select('id, plan_v2_run_id, recommendation_id, review_version, disposition')
      .in('plan_v2_run_id', ids(plans, 'id')).limit(MAX_RELATED_ROWS + 1);
    if (reviewRead.error) return { status: 'read_failed' };
    const reviews = rows(reviewRead.data);
    const planIds = new Set(ids(plans, 'id'));
    if (!reviews || reviews.some((row) => typeof row.id !== 'string'
      || typeof row.plan_v2_run_id !== 'string' || !planIds.has(row.plan_v2_run_id)
      || typeof row.recommendation_id !== 'string'
      || typeof row.review_version !== 'number' || !Number.isInteger(row.review_version)
      || row.review_version < 1 || typeof row.disposition !== 'string')) {
      return { status: 'read_failed' };
    }
    const current = new Map<string, Row>();
    for (const review of reviews) {
      const key = `${review.plan_v2_run_id}:${review.recommendation_id}`;
      const prior = current.get(key);
      if (!prior || (review.review_version as number) > (prior.review_version as number)) current.set(key, review);
    }
    const approved = [...current.values()].filter((row) => row.disposition === 'accepted' || row.disposition === 'modified');
    if (approved.length === 0) return { status: 'ok', view: { ...base, engineeringReviews: [] } };

    const correlationRead = await admin.from('linear_projection_correlations')
      .select('review_id, status, linear_issue_identifier, created_at')
      .in('review_id', ids(approved, 'id')).order('created_at', { ascending: false })
      .limit(MAX_RELATED_ROWS + 1);
    if (correlationRead.error) return { status: 'read_failed' };
    const correlations = rows(correlationRead.data);
    const approvedIds = new Set(ids(approved, 'id'));
    if (!correlations || correlations.some((row) => typeof row.review_id !== 'string'
      || !approvedIds.has(row.review_id) || typeof row.status !== 'string'
      || !linearStatuses.has(row.status)
      || (row.linear_issue_identifier !== null && typeof row.linear_issue_identifier !== 'string')
      || typeof row.created_at !== 'string')) return { status: 'read_failed' };
    const active = new Map<string, Row>();
    for (const row of correlations) {
      const prior = active.get(row.review_id as string);
      if (!prior || (prior.status === 'withdrawn' && row.status !== 'withdrawn')) {
        active.set(row.review_id as string, row);
      }
    }
    const engineeringReviews = approved.map((row) => {
      const correlation = active.get(row.id as string);
      return {
        recommendationId: row.recommendation_id as string,
        disposition: row.disposition as 'accepted' | 'modified',
        reviewVersion: row.review_version as number,
        linear: correlation ? {
          status: correlation.status as string,
          issueIdentifier: correlation.linear_issue_identifier as string | null,
        } : null,
      };
    });
    return { status: 'ok', view: { ...base, engineeringReviews } };
  } catch {
    return { status: 'read_failed' };
  }
}
