import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectApprovalSnapshot } from '@/lib/server/approvalSnapshots';

// V1 operator authority integrity S4: an approval snapshot is history. The
// gates that rely on it (canProjectProceed, and approval actions planned
// outside a just-completed run) must use it only while it is CURRENT: its run
// is complete and that run's inputs equal the project's inputs now. Run-d1 (disposable qualification) showed an `approved` snapshot planning
// "Project approved — ready for export" after the governing source changed and
// every revalidation was refused.
const { latestSnapshot, currentHash, writes, taskRow, runRow, fence, projectRevision } = vi.hoisted(() => ({
  latestSnapshot: vi.fn(),
  currentHash: vi.fn(),
  writes: [] as Array<{ table: string; op: string; value?: unknown }>,
  taskRow: { current: null as null | { id: string } },
  runRow: { current: { id: 'run-1', project_id: 'p', status: 'complete', inputs_snapshot_hash: 'h1', inputs_authority_revision: 0 } as
    { id: string; project_id: string; status: string; inputs_snapshot_hash: string | null; inputs_authority_revision?: number | null } | null },
  fence: { refuse: null as null | string },
  // The project's authority input revision now; null = still at the run's revision.
  projectRevision: { current: null as null | number, reads: [] as number[] },
}));

vi.mock('@/lib/server/approvalSnapshots', () => ({ getLatestApprovalSnapshot: latestSnapshot }));
vi.mock('@/lib/validator/triggerProjectValidation', () => ({ loadCurrentValidationInputsSnapshotHash: currentHash }));
vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: () => ({
    // V1 R-3: the fenced task write. A refusal leaves no task write.
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name !== 'write_approval_task_fenced') return { data: null, error: null };
      if (fence.refuse) return { data: null, error: { code: '55000', message: fence.refuse } };
      writes.push({ table: 'workflow_tasks', op: 'rpc', value: args });
      return { data: [{ task_id: taskRow.current?.id ?? 't', task_action: taskRow.current ? 'updated' : 'created' }], error: null };
    },
    from(table: string) {
      const chain: Record<string, unknown> = {
        select: () => chain, eq: () => chain, in: () => chain, order: () => chain, limit: () => chain,
        maybeSingle: async () => ({ error: null,
          data: table === 'project_validation_runs' ? runRow.current
            : table === 'workflow_tasks' ? taskRow.current
            : table === 'projects' ? { authority_input_revision: projectRevision.reads.length
                ? projectRevision.reads.shift()
                : projectRevision.current ?? runRow.current?.inputs_authority_revision ?? 0 }
            : null }),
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
  taskRow.current = null;
  runRow.current = { id: 'run-1', project_id: 'p', status: 'complete', inputs_snapshot_hash: 'h1', inputs_authority_revision: 0 };
  fence.refuse = null;
  projectRevision.current = null;
  projectRevision.reads = [];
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
  // V1 validation publication hardening: the run's bound revision must still be
  // the project's (the fenced writer's contract), even when the hash matches.
  it('an approved snapshot whose run revision is behind the project does not allow', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    projectRevision.current = 1;
    expect(await canProjectProceed('p')).toMatchObject({ status: 'unknown' });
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
  it('a supplied snapshot whose source changed before execution is refused', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    currentHash.mockResolvedValue('h2');
    const result = await executeApprovalActions({ projectId: 'p', organizationId: 'org', snapshot: snapshot('approved') });
    expect(result.approval_current).toBe(false);
    expect(result.actions_planned).toEqual([]);
    expect(writes.filter((write) => write.table === 'workflow_tasks')).toEqual([]);
    expect(currentHash).toHaveBeenCalled();
  });

  it('a historical or cross-project supplied approval cannot create tasks', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    for (const supplied of [
      { ...snapshot('approved'), id: 'old-snap' },
      { ...snapshot('approved'), project_id: 'other-project' },
    ]) {
      const result = await executeApprovalActions({ projectId: 'p', organizationId: 'org', snapshot: supplied });
      expect(result.approval_current).toBe(false);
      expect(result.approval_not_current_reason).toBe('snapshot_mismatch');
      expect(result.actions_planned).toEqual([]);
      expect(writes.filter((write) => write.table === 'workflow_tasks')).toEqual([]);
    }
  });

  it.each(['insert', 'update'])('rechecks immediately before a task %s', async (kind) => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    taskRow.current = kind === 'update' ? { id: 'existing-task' } : null;
    currentHash.mockResolvedValueOnce('h1').mockResolvedValue('h2');
    const result = await executeApprovalActions({ projectId: 'p', organizationId: 'org', snapshot: snapshot('approved') });
    expect(result.approval_current).toBe(false);
    expect(result.approval_not_current_reason).toBe('inputs_changed');
    expect(result.tasks_created + result.tasks_updated).toBe(0);
    expect(writes.filter((write) => write.table === 'workflow_tasks')).toEqual([]);
  });

  it('stops remaining actions when inputs change between task writes', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    currentHash.mockResolvedValueOnce('h1').mockResolvedValueOnce('h1').mockResolvedValue('h2');
    const result = await executeApprovalActions({ projectId: 'p', organizationId: 'org' });
    expect(result.tasks_created + result.tasks_updated).toBe(1);
    expect(result.approval_current).toBe(false);
    expect(writes.filter((write) => write.table === 'workflow_tasks')).toHaveLength(1);
  });

  it('a missing or failed current input lookup refuses a supplied snapshot', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    for (const failure of [new Error('missing inputs'), new Error('lookup failed')]) {
      currentHash.mockRejectedValue(failure);
      const result = await executeApprovalActions({ projectId: 'p', organizationId: 'org', snapshot: snapshot('approved') });
      expect(result.approval_current).toBe(false);
      expect(result.actions_planned).toEqual([]);
      expect(writes.filter((write) => write.table === 'workflow_tasks')).toEqual([]);
    }
  });

  it('stale retries remain refused and a later valid reapproval can execute repeatedly', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    currentHash.mockResolvedValue('h2');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const stale = await executeApprovalActions({ projectId: 'p', organizationId: 'org', snapshot: snapshot('approved') });
      expect(stale.approval_current).toBe(false);
      expect(stale.tasks_created + stale.tasks_updated).toBe(0);
    }
    expect(writes.filter((write) => write.table === 'workflow_tasks')).toEqual([]);

    const reapproved = { ...snapshot('approved', 'run-2'), id: 'snap-2' };
    latestSnapshot.mockResolvedValue(reapproved);
    runRow.current = { id: 'run-2', project_id: 'p', status: 'complete', inputs_snapshot_hash: 'h2', inputs_authority_revision: 3 };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const current = await executeApprovalActions({ projectId: 'p', organizationId: 'org', snapshot: reapproved });
      expect(current.approval_current).toBe(true);
      expect(current.actions_planned.map((action) => action.action_type)).toEqual(['mark_project_ready', 'generate_approval_log']);
    }
    expect(writes.filter((write) => write.table === 'workflow_tasks')).toHaveLength(4);
  });

  // V1 R-3: the recheck alone is not atomic. The database fence refuses a write
  // whose run revision is no longer the project's, and nothing is written.
  it('a fenced refusal (revision moved after the recheck) writes no task and stops execution', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    fence.refuse = 'approval_inputs_changed';
    const result = await executeApprovalActions({ projectId: 'p', organizationId: 'org' });
    expect(result.tasks_created + result.tasks_updated).toBe(0);
    expect(result.approval_current).toBe(false);
    expect(writes.filter((write) => write.table === 'workflow_tasks')).toEqual([]);
  });
  it('the fenced write carries the run revision the approval was computed at', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    runRow.current = { id: 'run-1', project_id: 'p', status: 'complete', inputs_snapshot_hash: 'h1', inputs_authority_revision: 5 };
    await executeApprovalActions({ projectId: 'p', organizationId: 'org' });
    const fenced = writes.filter((write) => write.op === 'rpc');
    expect(fenced.length).toBeGreaterThan(0);
    expect(fenced.every((write) => (write.value as { p_expected_authority_revision: number }).p_expected_authority_revision === 5)).toBe(true);
  });
  it('a run revision behind the project (unchanged hash) plans and writes nothing', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    projectRevision.current = 2;
    const result = await executeApprovalActions({ projectId: 'p', organizationId: 'org' });
    expect(result.approval_current).toBe(false);
    expect(result.approval_not_current_reason).toBe('inputs_changed');
    expect(result.actions_planned).toEqual([]);
    expect(writes.filter((write) => write.table === 'workflow_tasks')).toEqual([]);
  });
  it('a revision move between the plan and the task write is caught by the recheck', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    projectRevision.reads = [0];
    projectRevision.current = 1;
    const result = await executeApprovalActions({ projectId: 'p', organizationId: 'org', snapshot: snapshot('approved') });
    expect(result.approval_current).toBe(false);
    expect(result.approval_not_current_reason).toBe('inputs_changed');
    expect(writes.filter((write) => write.table === 'workflow_tasks')).toEqual([]);
  });
  it('an unfenced run (no revision) is not current and writes nothing', async () => {
    latestSnapshot.mockResolvedValue(snapshot('approved'));
    runRow.current = { id: 'run-1', project_id: 'p', status: 'complete', inputs_snapshot_hash: 'h1', inputs_authority_revision: null };
    const result = await executeApprovalActions({ projectId: 'p', organizationId: 'org' });
    expect(result.approval_current).toBe(false);
    expect(writes.filter((write) => write.table === 'workflow_tasks')).toEqual([]);
  });
});
