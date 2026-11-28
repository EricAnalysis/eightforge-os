import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectApprovalSnapshot } from '@/lib/server/approvalSnapshots';

// V1 operator authority integrity S4: an approval snapshot is history. The
// gates that rely on it (canProjectProceed, and approval actions planned
// outside a just-completed run) must use it only while it is CURRENT: its run
// is complete and that run's inputs equal the project's inputs now. Run-d1 (disposable qualification) showed an `approved` snapshot planning
// "Project approved — ready for export" after the governing source changed and
// every revalidation was refused.
const { latestSnapshot, currentHash, writes } = vi.hoisted(() => ({
  latestSnapshot: vi.fn(),
  currentHash: vi.fn(),
  writes: [] as Array<{ table: string; op: string; value?: unknown }>,
}));

vi.mock('@/lib/server/approvalSnapshots', () => ({ getLatestApprovalSnapshot: latestSnapshot }));
vi.mock('@/lib/validator/triggerProjectValidation', () => ({ loadCurrentValidationInputsSnapshotHash: currentHash }));
vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      const chain: Record<string, unknown> = {
        select: () => chain, eq: () => chain, in: () => chain, order: () => chain, limit: () => chain,
        maybeSingle: async () => ({ error: null,
          data: table === 'project_validation_runs' ? { id: 'run-1', status: 'complete', inputs_snapshot_hash: 'h1' } : null }),
        insert: (value: unknown) => { writes.push({ table, op: 'insert', value }); return { select: () => ({ single: async () => ({ data: { id: 't' }, error: null }) }), then: (r: (v: unknown) => unknown) => r({ error: null }) }; },
        update: (value: unknown) => { writes.push({ table, op: 'update', value }); return { eq: async () => ({ error: null }) }; },
        then: (resolve: (value: unknown) => unknown) => resolve({ data: [], error: null }),
      };
      return chain;
    },
  }),
}));

import { canProjectProceed } from '@/lib/server/approvalEnforcement';
import { executeApprovalActions } from '@/lib/server/approvalActionEngine';

const snapshot = (approval_status: string, run_id: string | null = 'run-1') => ({
  id: 'snap', project_id: 'p', approval_status, run_id, total_billed: 0, total_supported: 0, at_risk_amount: 0, blocked_amount: 0,
  invoice_count: 0, blocked_invoice_count: 0, needs_review_invoice_count: 0, approved_invoice_count: 0, finding_ids: [],
} as unknown as ProjectApprovalSnapshot);

beforeEach(() => {
  vi.clearAllMocks();
  writes.length = 0;
  currentHash.mockResolvedValue('h1');
});

describe('canProjectProceed uses current approval eligibility (S4)', () => {
  it('a current approved snapshot allows', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    expect(await canProjectProceed('p')).toMatchObject({ status: 'allowed' });
  });
  it('an approved snapshot whose inputs changed does not allow (fail closed)', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    currentHash.mockResolvedValue('h2');
    expect(await canProjectProceed('p')).toMatchObject({ status: 'unknown' });
  });
  it('an approved snapshot whose inputs the strict loader refuses does not allow', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    currentHash.mockRejectedValue(Object.assign(new Error('A2 authority for document d is evidence_qualified_partial'), { name: 'A2AuthorityUnavailable' }));
    expect(await canProjectProceed('p')).toMatchObject({ status: 'unknown' });
  });
  it('blocked and needs-review snapshots still block; no snapshot and not-evaluated keep today\'s behaviour', async () => {
    latestSnapshot.mockResolvedValue(snapshot('blocked'));
    expect(await canProjectProceed('p')).toMatchObject({ status: 'blocked' });
    latestSnapshot.mockResolvedValue(snapshot('needs_review'));
    expect(await canProjectProceed('p')).toMatchObject({ status: 'blocked' });
    latestSnapshot.mockResolvedValue(null);
    expect(await canProjectProceed('p')).toMatchObject({ status: 'allowed' });
    latestSnapshot.mockResolvedValue(snapshot('not_evaluated'));
    currentHash.mockResolvedValue('h2');
    expect(await canProjectProceed('p')).toMatchObject({ status: 'allowed' });
  });
});

describe('approval actions are never planned from a stale approval (S4)', () => {
  it('a stale approved snapshot plans and writes nothing', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    currentHash.mockResolvedValue('h2');
    const result = await executeApprovalActions({ projectId: 'p', organizationId: 'org' });
    expect(result.actions_planned).toEqual([]);
    expect(result.tasks_created + result.tasks_updated).toBe(0);
    expect(writes.filter((write) => write.table === 'workflow_tasks')).toEqual([]);
    expect(result.approval_current).toBe(false);
  });
  it('a refused current input plans nothing', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    currentHash.mockRejectedValue(new Error('refused'));
    const result = await executeApprovalActions({ projectId: 'p', organizationId: 'org' });
    expect(result.actions_planned).toEqual([]);
    expect(writes.filter((write) => write.table === 'workflow_tasks')).toEqual([]);
  });
  it('a current approved snapshot still plans its approval actions', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    const result = await executeApprovalActions({ projectId: 'p', organizationId: 'org' });
    expect(result.actions_planned.map((action) => action.action_type)).toEqual(['mark_project_ready', 'generate_approval_log']);
    expect(result.approval_current).toBe(true);
  });
  it('a snapshot handed over by the run that just persisted it is used as is (it is current by construction)', async () => {
    currentHash.mockResolvedValue('h2');
    const result = await executeApprovalActions({ projectId: 'p', organizationId: 'org', snapshot: snapshot('approved') });
    expect(result.actions_planned.map((action) => action.action_type)).toEqual(['mark_project_ready', 'generate_approval_log']);
    expect(currentHash).not.toHaveBeenCalled();
  });
});
