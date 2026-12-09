import assert from 'node:assert/strict';
import { afterEach, describe, it, vi } from 'vitest';
import { buildPortfolioCommandCenter } from '@/lib/server/portfolioCommandCenter';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';

vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: vi.fn(),
}));

function makePortfolioAdmin(options: { available?: boolean; snapshots?: unknown[]; snapshotError?: boolean; projectCount?: number } = {}) {
  return {
    from(table: string) {
      let selectValue = '';

      const query = {
        select(value: string) {
          selectValue = value;
          return query;
        },
        eq() {
          return query;
        },
        in() {
          return query;
        },
        neq() {
          return query;
        },
        not() {
          return query;
        },
        lt() {
          return query;
        },
        order() {
          return query;
        },
        limit() {
          return query;
        },
        then(
          resolve: (value: { data: unknown[] | null; error: Error | null }) => unknown,
          reject?: (reason: unknown) => unknown,
        ) {
          if (table === 'projects') {
            return Promise.resolve({
              data: Array.from({ length: options.projectCount ?? 1 }, (_, index) => ({
                id: `project-${index + 1}`,
                name: `Project ${index + 1}`,
                code: `P${index + 1}`,
                status: 'active',
                created_at: '2026-07-04T12:00:00.000Z',
              })),
              error: null,
            }).then(resolve, reject);
          }

          if (table === 'project_approval_snapshots') {
            return Promise.resolve({
              data: options.snapshotError ? null : options.snapshots ?? [],
              error: options.snapshotError ? new Error('snapshot read failed') : null,
            }).then(resolve, reject);
          }

          if (table === 'decision_detections' && selectValue === 'project_id') {
            return Promise.resolve({
              data: options.available ? [{ project_id: 'project-1' }] : null,
              error: options.available ? null : new Error('relation "public.decision_detections" does not exist'),
            }).then(resolve, reject);
          }

          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        },
      };

      return query;
    },
  };
}

describe('buildPortfolioCommandCenter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fails the portfolio aggregate when decision_detections is unavailable instead of silently zeroing issue counts', async () => {
    vi.mocked(getSupabaseAdmin).mockReturnValue(makePortfolioAdmin() as never);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const result = await buildPortfolioCommandCenter('org-1');

    assert.equal(result, null);
    assert.match(
      String(consoleError.mock.calls[0]?.[1] ?? ''),
      /decision_detections resolved-count query failed/,
    );
  });

  it('never treats missing snapshots as healthy even when a project has issue activity', async () => {
    vi.mocked(getSupabaseAdmin).mockReturnValue(makePortfolioAdmin({ available: true, projectCount: 2 }) as never);
    const result = await buildPortfolioCommandCenter('org-1');
    assert.equal(result?.projectsByStatus.healthy, 0);
    assert.equal(result?.projectsByStatus.not_evaluated, 2);
    assert.equal(result?.topRiskProjects[0].issuesCount, 1);
    assert.equal(result?.topRiskProjects[0].status, 'not_evaluated');
    assert.equal(result?.topRiskProjects[0].hasApprovalSnapshot, false);
  });

  it('recognizes a real zero-value snapshot and counts it outside the top-ten preview', async () => {
    vi.mocked(getSupabaseAdmin).mockReturnValue(makePortfolioAdmin({
      available: true, projectCount: 12,
      snapshots: [{ project_id: 'project-12', approval_status: 'approved', blocked_amount: 0, at_risk_amount: 0, blocked_invoice_count: 0, invoice_count: 0 }],
    }) as never);
    const result = await buildPortfolioCommandCenter('org-1');
    assert.equal(result?.projectsByStatus.healthy, 1);
    assert.equal(result?.projectsByStatus.not_evaluated, 11);
    assert.equal(result?.topRiskProjects.some(p => p.hasApprovalSnapshot), false);
    assert.equal(result?.totalProjects, 12);
    assert.deepEqual(result?.snapshotCoverage, { published: 1, financial: 1 });
  });

  it('preserves blocked and review snapshot states when financial amounts are unquantified', async () => {
    vi.mocked(getSupabaseAdmin).mockReturnValue(makePortfolioAdmin({ available: true, projectCount: 2,
      snapshots: [
        { project_id: 'project-1', approval_status: 'blocked', blocked_amount: null, at_risk_amount: null },
        { project_id: 'project-2', approval_status: 'needs_review', blocked_amount: null, at_risk_amount: null },
      ],
    }) as never);
    const result = await buildPortfolioCommandCenter('org-1');
    assert.equal(result?.projectsByStatus.healthy, 0);
    assert.equal(result?.projectsByStatus.blocked, 1);
    assert.equal(result?.projectsByStatus.requires_review, 1);
    assert.deepEqual(result?.snapshotCoverage, { published: 2, financial: 0 });
  });

  it('fails closed when the snapshot query fails instead of presenting an empty or healthy portfolio', async () => {
    vi.mocked(getSupabaseAdmin).mockReturnValue(makePortfolioAdmin({ available: true, snapshotError: true }) as never);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    assert.equal(await buildPortfolioCommandCenter('org-1'), null);
    assert.match(String(consoleError.mock.calls[0]?.[1] ?? ''), /approval snapshot query failed/);
  });
});
