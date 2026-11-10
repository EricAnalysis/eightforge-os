// Bounded daily batch: at most one provider attempt per scheduled sweep (D2).
//
// The cron is daily, so this constant is the scheduled ceiling on provider
// spend. It counts attempts, not successes, and never relaxes the
// per-submission lifetime cap. It was three until D2 (2026-11-06): one
// attempt may now run up to 420 s, and only one fits the 480 s sweep route.
//
// Every test is provider-free.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getAdmin = vi.hoisted(() => vi.fn());
const runAssessment = vi.hoisted(() => vi.fn());
const enabled = vi.hoisted(() => vi.fn());
const qualified = vi.hoisted(() => vi.fn(() => true));

// The organization gates (S3) are exercised in workflowAssessmentGates.test.ts.
// Here every candidate organization is eligible, and the candidate listing is
// answered beside each test's own claim/finalize database.
const ORGANIZATION = vi.hoisted(() => '99999999-9999-4999-8999-999999999999');
vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: () => {
    const admin = getAdmin() as { rpc: (name: string, args?: unknown) => Promise<unknown> } | null;
    if (!admin) return admin;
    return {
      ...admin,
      rpc: (name: string, args?: unknown) => (name === 'list_workflow_assessment_candidate_organizations'
        ? Promise.resolve({ data: [{ organization_id: ORGANIZATION }], error: null })
        : admin.rpc(name, args)),
    };
  },
}));
vi.mock('@/lib/server/forgewingGates', () => ({
  resolveForgewingWorkflowEligibility: vi.fn(async () => ({
    eligible: true, entitlementEventId: 'entitlement', dataPolicyEventIds: ['policy'], dailyCap: 5,
  })),
  readForgewingWorkflowDailyCap: vi.fn(() => 5),
}));
vi.mock('@/lib/server/workflowAssessment', () => ({
  runAndRecordWorkflowAssessment: runAssessment,
  isWorkflowAssessmentEnabled: enabled,
  isWorkflowAssessmentGenerationQualified: qualified,
}));

import {
  sweepWorkflowAssessments,
  WORKFLOW_ASSESSMENT_CLAIM_FUNCTION,
  WORKFLOW_ASSESSMENT_FAIL_FUNCTION,
  WORKFLOW_ASSESSMENT_RECOVER_FUNCTION,
  WORKFLOW_ASSESSMENT_MAX_ATTEMPTS,
  WORKFLOW_ASSESSMENT_SWEEP_BATCH_SIZE,
} from '@/lib/server/workflowAssessmentClaim';

type Submission = {
  id: string;
  attempts: number;
  assessed: boolean;
  live: boolean;
};

/** A database mirroring the claim function's eligibility rules exactly. */
function database(submissions: Submission[]) {
  const providerCalls: string[] = [];
  const finalized: Array<{ id: string; status: string }> = [];

  const rpc = vi.fn(async (
    name: string, args: Record<string, unknown>,
  ): Promise<{ data: unknown; error: { message: string } | null }> => {
    if (name === WORKFLOW_ASSESSMENT_CLAIM_FUNCTION) {
      const max = args.p_max_attempts as number;
      const only = args.p_submission_id as string | null;
      const excluded = (args.p_exclude_submission_ids as string[] | null) ?? [];
      const eligible = submissions.find((s) =>
        (only === null || s.id === only)
        && !excluded.includes(s.id)
        && !s.assessed
        && !s.live
        && s.attempts < max);
      if (!eligible) return { data: [], error: null };
      eligible.live = true;
      eligible.attempts += 1;
      return {
        data: [{
          attempt_id: `att-${eligible.id}-${eligible.attempts}`,
          source_submission_id: eligible.id,
          attempt_number: eligible.attempts,
          claim_token: `token-${eligible.id}`,
          lease_expires_at: '2026-11-08T12:11:00.000Z',
        }],
        error: null,
      };
    }
    if (name === WORKFLOW_ASSESSMENT_FAIL_FUNCTION) {
      const id = String(args.p_attempt_id).split('-')[1]!;
      const row = submissions.find((s) => s.id === id);
      if (row) row.live = false;
      finalized.push({ id, status: 'failed' });
      return { data: 'failed', error: null };
    }
    // Recovery runs first in every sweep; nothing is abandoned here.
    if (name === WORKFLOW_ASSESSMENT_RECOVER_FUNCTION) return { data: [], error: null };
    throw new Error(`unexpected rpc ${name}`);
  });

  getAdmin.mockReturnValue({ rpc });
  // A recorded assessment is the attempt's atomic success: the claim ends with it.
  const succeed = (submissionId: string) => {
    const row = submissions.find((s) => s.id === submissionId);
    if (row) { row.live = false; row.assessed = true; }
  };
  runAssessment.mockImplementation(async (submissionId: string) => {
    providerCalls.push(submissionId);
    succeed(submissionId);
    return { status: 'assessment_recorded', assessmentId: 'a', sourceSubmissionId: submissionId,
      assessmentVersion: 1, requiresHumanReview: true, authority: 'non_authoritative' };
  });

  return { providerCalls, finalized, rpc, succeed };
}

const pending = (...ids: string[]): Submission[] =>
  ids.map((id) => ({ id, attempts: 0, assessed: false, live: false }));

describe('bounded daily sweep batch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    enabled.mockReturnValue(true);
  });

  it('caps a scheduled sweep at one attempt', () => {
    expect(WORKFLOW_ASSESSMENT_SWEEP_BATCH_SIZE).toBe(1);
    // Independent of the per-submission lifetime ceiling.
    expect(WORKFLOW_ASSESSMENT_MAX_ATTEMPTS).toBe(2);
  });

  // 1. zero pending -> zero provider attempts
  it('makes no provider call when nothing is pending', async () => {
    const { providerCalls } = database([]);
    const result = await sweepWorkflowAssessments();
    expect(result).toMatchObject({ attempted: 0, stoppedBecause: 'nothing_claimable' });
    expect(providerCalls).toEqual([]);
  });

  // 2. one pending -> one attempt
  it('attempts exactly one when one is pending', async () => {
    const { providerCalls } = database(pending('a'));
    const result = await sweepWorkflowAssessments();
    expect(result).toMatchObject({ attempted: 1, recorded: 1 });
    expect(providerCalls).toEqual(['a']);
  });

  // 3/4. three pending -> one; five pending -> still one, oldest first
  it.each([
    ['three pending', ['a', 'b', 'c'], ['a']],
    ['five pending', ['a', 'b', 'c', 'd', 'e'], ['a']],
  ])('%s attempts at most one, oldest first', async (_label, ids, expected) => {
    const { providerCalls } = database(pending(...ids));
    const result = await sweepWorkflowAssessments();
    expect(providerCalls).toEqual(expected);
    expect(result.attempted).toBe(1);
    expect(result.stoppedBecause).toBe('batch_full');
  });

  it('drains a backlog one oldest-first submission per sweep', async () => {
    const { providerCalls } = database(pending('a', 'b', 'c'));
    for (let run = 0; run < 3; run += 1) {
      expect(await sweepWorkflowAssessments()).toMatchObject({ attempted: 1, recorded: 1, stoppedBecause: 'batch_full' });
    }
    expect(providerCalls).toEqual(['a', 'b', 'c']);
    expect(await sweepWorkflowAssessments()).toMatchObject({ attempted: 0, stoppedBecause: 'nothing_claimable' });
  });

  // 5. a failure is finalized and never blocks the queue past its lifetime cap
  it('finalizes a failure and moves on once the submission exhausts its lifetime attempts', async () => {
    const { providerCalls, finalized, succeed } = database(pending('a', 'b'));
    runAssessment.mockImplementation(async (submissionId: string) => {
      providerCalls.push(submissionId);
      if (submissionId === 'a') return { status: 'assessment_not_produced', reason: 'provider_failed' };
      succeed(submissionId);
      return { status: 'assessment_recorded', assessmentId: 'x',
        sourceSubmissionId: submissionId, assessmentVersion: 1,
        requiresHumanReview: true, authority: 'non_authoritative' };
    });
    const first = await sweepWorkflowAssessments();
    expect(first).toMatchObject({ attempted: 1, recorded: 0, stoppedBecause: 'batch_full' });
    expect(finalized[0]).toEqual({ id: 'a', status: 'failed' });
    // Oldest first, so 'a' takes its final lifetime attempt next, then 'b' runs.
    await sweepWorkflowAssessments();
    const third = await sweepWorkflowAssessments();
    expect(providerCalls).toEqual(['a', 'a', 'b']);
    expect(providerCalls.filter((id) => id === 'a')).toHaveLength(WORKFLOW_ASSESSMENT_MAX_ATTEMPTS);
    expect(third).toMatchObject({ attempted: 1, recorded: 1 });
  });

  // 9. no submission receives two attempts in one sweep
  it('never attempts the same submission twice in one sweep', async () => {
    // Only 'a' is pending and it fails, leaving it eligible again with one
    // lifetime attempt remaining. Without exclusion the next claim would take
    // it straight back and spend its final attempt in the same invocation.
    const { providerCalls } = database(pending('a'));
    runAssessment.mockImplementation(async (submissionId: string) => {
      providerCalls.push(submissionId);
      return { status: 'assessment_not_produced', reason: 'provider_failed' };
    });
    const result = await sweepWorkflowAssessments();
    expect(providerCalls).toEqual(['a']);
    expect(result).toMatchObject({ attempted: 1, stoppedBecause: 'batch_full' });
  });

  // 6. exhausted oldest item -> later items run
  it('skips an exhausted oldest submission and runs the next', async () => {
    const submissions: Submission[] = [
      { id: 'old', attempts: WORKFLOW_ASSESSMENT_MAX_ATTEMPTS, assessed: false, live: false },
      ...pending('next'),
    ];
    const { providerCalls } = database(submissions);
    await sweepWorkflowAssessments();
    expect(providerCalls).toEqual(['next']);
  });

  // 7. actively claimed item -> skipped without provider spend
  it('skips a submission another sweep already claimed', async () => {
    const submissions: Submission[] = [
      { id: 'claimed', attempts: 1, assessed: false, live: true },
      ...pending('free'),
    ];
    const { providerCalls } = database(submissions);
    await sweepWorkflowAssessments();
    expect(providerCalls).toEqual(['free']);
  });

  // 8. already-assessed item -> skipped
  it('skips a submission that already has an assessment', async () => {
    const submissions: Submission[] = [
      { id: 'done', attempts: 1, assessed: true, live: false },
      ...pending('todo'),
    ];
    const { providerCalls } = database(submissions);
    await sweepWorkflowAssessments();
    expect(providerCalls).toEqual(['todo']);
  });

  // 10. concurrent sweeps cannot double-claim
  it('lets two concurrent sweeps share the work without overlap', async () => {
    const { providerCalls } = database(pending('a', 'b', 'c', 'd', 'e', 'f'));
    await Promise.all([sweepWorkflowAssessments(), sweepWorkflowAssessments()]);
    // Two attempts across two sweeps, each capped at one, none repeated.
    expect(providerCalls).toHaveLength(2);
    expect(new Set(providerCalls).size).toBe(2);
  });

  // 11. feature flag off -> zero claims and zero provider attempts
  it('claims nothing while the feature is disabled', async () => {
    const { providerCalls, rpc } = database(pending('a', 'b', 'c'));
    enabled.mockReturnValue(false);
    const result = await sweepWorkflowAssessments();
    expect(result).toMatchObject({ attempted: 0, stoppedBecause: 'disabled' });
    // Only database-only recovery runs while disabled: no claim, no provider.
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([WORKFLOW_ASSESSMENT_RECOVER_FUNCTION]);
    expect(providerCalls).toEqual([]);
  });

  it('claims nothing when the generation mode is not the qualified one', async () => {
    const { providerCalls, rpc } = database(pending('a'));
    qualified.mockReturnValueOnce(false);
    const result = await sweepWorkflowAssessments();
    expect(result).toMatchObject({ attempted: 0, stoppedBecause: 'generation_mode_unsupported' });
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([WORKFLOW_ASSESSMENT_RECOVER_FUNCTION]);
    expect(providerCalls).toEqual([]);
  });

  it('reports recovered abandoned claims and still sweeps', async () => {
    const { rpc, providerCalls } = database(pending('a'));
    const normalRpc = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name, args) => (name === WORKFLOW_ASSESSMENT_RECOVER_FUNCTION
      ? { data: [{ attempt_id: 'att-z-1', source_submission_id: 'z', organization_id: 'o', outcome: 'recovered',
          failure_class: 'claim_abandoned_dispatch_unknown', unknown_calls: 1 }], error: null }
      : normalRpc(name, args)));
    const result = await sweepWorkflowAssessments();
    expect(result.recovered).toEqual([{ attemptId: 'att-z-1', submissionId: 'z', outcome: 'recovered',
      failureClass: 'claim_abandoned_dispatch_unknown', unknownCalls: 1 }]);
    expect(result.recoveryFailed).toBe(false);
    expect(providerCalls).toEqual(['a']);
    expect(rpc.mock.calls[0]![0]).toBe(WORKFLOW_ASSESSMENT_RECOVER_FUNCTION);
    expect(rpc.mock.calls[0]![1]).toEqual({ p_limit: 10, p_recovered_by: 'sweep' });
  });

  it('stops the batch without spending when a claim errors', async () => {
    getAdmin.mockReturnValue({
      rpc: vi.fn(async () => ({ data: null, error: { message: 'deadlock' } })),
    });
    const result = await sweepWorkflowAssessments();
    expect(result).toMatchObject({ attempted: 0, stoppedBecause: 'claim_failed', recoveryFailed: true });
    expect(runAssessment).not.toHaveBeenCalled();
  });

  // Success is finalized atomically inside the run, so only a failure can fail to finalize here.
  it.each([false])('stops after finalization failure and preserves recorded=%s', async (recorded) => {
    const submissions = pending('a', 'b', 'c');
    const { rpc } = database(submissions);
    const normalRpc = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name, args) => {
      if (name === WORKFLOW_ASSESSMENT_FAIL_FUNCTION) {
        return { data: null, error: { message: 'finalization failed' } };
      }
      return normalRpc(name, args);
    });
    if (!recorded) runAssessment.mockResolvedValue({ status: 'persist_failed', reason: 'insert failed' });
    const result = await sweepWorkflowAssessments();
    expect(result).toMatchObject({
      attempted: 1, recorded: recorded ? 1 : 0, stoppedBecause: 'attempt_finalization_failed',
      outcomes: [{ status: 'attempt_finalization_failed', submissionId: 'a', recorded }],
    });
    expect(runAssessment).toHaveBeenCalledTimes(1);
    expect(submissions[0]!.live).toBe(true);
    expect(submissions[1]!.attempts).toBe(0);
  });

  it.each([false])('reports a later sweep finalization failure without disturbing an earlier finalized attempt, recorded=%s', async (recorded) => {
    const submissions = pending('a', 'b', 'c');
    const { rpc, finalized } = database(submissions);
    const normalRpc = rpc.getMockImplementation()!;
    const normalRunner = runAssessment.getMockImplementation()!;
    rpc.mockImplementation(async (name, args) => {
      if (name === WORKFLOW_ASSESSMENT_FAIL_FUNCTION && args.p_attempt_id === 'att-b-1') {
        throw new Error('private transport details');
      }
      return normalRpc(name, args);
    });
    runAssessment.mockImplementation(async (submissionId: string) => {
      if (submissionId === 'b' && !recorded) {
        return { status: 'persist_failed', reason: 'private persistence details' };
      }
      return normalRunner(submissionId);
    });

    const first = await sweepWorkflowAssessments();
    expect(first).toMatchObject({
      attempted: 1, recorded: 1, stoppedBecause: 'batch_full',
      outcomes: [{ status: 'attempt_completed', submissionId: 'a', recorded: true }],
    });
    const result = await sweepWorkflowAssessments();
    expect(result).toMatchObject({
      attempted: 1, recorded: recorded ? 1 : 0, stoppedBecause: 'attempt_finalization_failed',
      outcomes: [
        { status: 'attempt_finalization_failed', submissionId: 'b', recorded,
          outcome: recorded ? 'assessment_recorded' : 'persist_failed',
          reason: 'finalization_rpc_threw' },
      ],
    });
    // 'a' succeeded atomically inside its run; only failures are finalized here.
    expect(finalized).toEqual([]);
    expect(runAssessment).toHaveBeenCalledTimes(2);
    expect(submissions[1]!.live).toBe(true);
    expect(submissions[2]!.attempts).toBe(0);
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('processes sequentially rather than in parallel', async () => {
    const { providerCalls } = database(pending('a', 'b', 'c'));
    let concurrent = 0;
    let peak = 0;
    runAssessment.mockImplementation(async (submissionId: string) => {
      concurrent += 1;
      peak = Math.max(peak, concurrent);
      await new Promise((resolve) => { setTimeout(resolve, 1); });
      concurrent -= 1;
      providerCalls.push(submissionId);
      return { status: 'assessment_recorded', assessmentId: 'a',
        sourceSubmissionId: submissionId, assessmentVersion: 1,
        requiresHumanReview: true, authority: 'non_authoritative' };
    });
    await sweepWorkflowAssessments();
    // One sweep holds at most one provider call: never two simultaneous costs.
    expect(providerCalls).toEqual(['a']);
    expect(peak).toBe(1);
  });
});
