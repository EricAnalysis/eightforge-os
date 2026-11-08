// Durable fenced claim, bounded retry, recovery routing and race safety.
//
// The provider is reachable only while holding a claim, so sweep/sweep,
// sweep/manual and manual/manual double-spend are all closed by one rule. The
// claim's token authorizes every later write (20261108120000). Every test here
// is provider-free; the database semantics are proven against PostgreSQL by
// scripts/sql/verify-workflow-assessment-claim-fencing.sql.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getAdmin = vi.hoisted(() => vi.fn());
const runAssessment = vi.hoisted(() => vi.fn());
const enabled = vi.hoisted(() => vi.fn());
const qualified = vi.hoisted(() => vi.fn());

// The organization gates (S3) are exercised in workflowAssessmentGates.test.ts.
// Here every candidate organization is eligible, and the candidate listing is
// answered beside each test's own claim/fail database.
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
  executeClaimedWorkflowAssessment,
  WORKFLOW_ASSESSMENT_CLAIM_FUNCTION,
  WORKFLOW_ASSESSMENT_FAIL_FUNCTION,
  WORKFLOW_ASSESSMENT_MAX_ATTEMPTS,
} from '@/lib/server/workflowAssessmentClaim';

const SUBMISSION = '11111111-1111-4111-8111-111111111111';
const ATTEMPT = '22222222-2222-4222-8222-222222222222';
const TOKEN = '44444444-4444-4444-8444-444444444444';
const LEASE = '2026-11-08T12:11:00.000Z';

/**
 * A database that grants at most one live claim per submission, mirroring the
 * partial unique index on (source_submission_id) WHERE status = 'claimed'.
 * Success is finalized inside the run (atomic success RPC); only failures are
 * finalized here, with the claim token.
 */
function claimingDatabase(options: {
  attemptsUsed?: number;
  alreadyAssessed?: boolean;
  failError?: { code: string; message: string };
  failThrows?: boolean;
  noToken?: boolean;
} = {}) {
  const state = {
    live: false,
    attempts: options.attemptsUsed ?? 0,
    assessed: options.alreadyAssessed ?? false,
    failed: [] as Array<{ failureClass: string; token: unknown }>,
  };

  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === WORKFLOW_ASSESSMENT_CLAIM_FUNCTION) {
      const max = args.p_max_attempts as number;
      // Exactly the eligibility the SQL enforces.
      if (state.assessed || state.live || state.attempts >= max) {
        return { data: [], error: null };
      }
      state.live = true;
      state.attempts += 1;
      return {
        data: [{
          attempt_id: ATTEMPT, source_submission_id: SUBMISSION, attempt_number: state.attempts,
          organization_id: ORGANIZATION, reservation_id: 'reservation',
          ...(options.noToken ? {} : { claim_token: TOKEN, lease_expires_at: LEASE }),
        }],
        error: null,
      };
    }
    if (name === WORKFLOW_ASSESSMENT_FAIL_FUNCTION) {
      if (options.failThrows) throw new Error('transport error with private details');
      if (options.failError) return { data: null, error: options.failError };
      if (!state.live) throw new Error('failing an attempt that is not live');
      state.live = false;
      state.failed.push({ failureClass: args.p_failure_class as string, token: args.p_claim_token });
      return { data: 'failed', error: null };
    }
    throw new Error(`unexpected rpc ${name}`);
  });

  getAdmin.mockReturnValue({ rpc });
  // A recorded assessment ends the claim (the atomic success RPC ran inside the run).
  runAssessment.mockImplementation(async () => {
    state.live = false; state.assessed = true;
    return recorded;
  });
  return { state, rpc };
}

const recorded = {
  status: 'assessment_recorded', assessmentId: 'a1', sourceSubmissionId: SUBMISSION,
  assessmentVersion: 1, requiresHumanReview: true, authority: 'non_authoritative',
} as const;

describe('workflow assessment claim', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    enabled.mockReturnValue(true);
    qualified.mockReturnValue(true);
  });

  it('is bounded to two attempts: one execution plus one retry', () => {
    expect(WORKFLOW_ASSESSMENT_MAX_ATTEMPTS).toBe(2);
  });

  it('claims through the fenced claim and hands the run its token, once', async () => {
    const { rpc } = claimingDatabase();
    const result = await executeClaimedWorkflowAssessment();
    expect(result).toMatchObject({ status: 'attempt_completed', recorded: true });
    expect(WORKFLOW_ASSESSMENT_CLAIM_FUNCTION).toBe('claim_fenced_workflow_assessment_attempt');
    expect(rpc.mock.calls[0]![1]).toMatchObject({
      p_max_attempts: 2, p_eligible_organization_ids: [ORGANIZATION], p_daily_cap: 5,
    });
    expect(runAssessment).toHaveBeenCalledTimes(1);
    expect(runAssessment).toHaveBeenCalledWith(SUBMISSION, {
      attemptId: ATTEMPT, submissionId: SUBMISSION, claimToken: TOKEN, leaseExpiresAt: LEASE,
    });
    // Success was already final: no separate finalization call.
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([WORKFLOW_ASSESSMENT_CLAIM_FUNCTION]);
  });

  it.each([
    ['sweep vs sweep', undefined, undefined],
    ['sweep vs manual', undefined, SUBMISSION],
    ['manual vs manual', SUBMISSION, SUBMISSION],
  ])('%s: only one caller reaches the provider', async (_label, a, b) => {
    const { state } = claimingDatabase();
    let releaseFirst: () => void = () => {};
    runAssessment.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { releaseFirst = resolve; });
      state.live = false; state.assessed = true;
      return recorded;
    });

    const first = executeClaimedWorkflowAssessment(a);
    await Promise.resolve();
    const second = await executeClaimedWorkflowAssessment(b);

    expect(second.status).toBe('nothing_claimable');
    releaseFirst();
    expect((await first).status).toBe('attempt_completed');
    expect(runAssessment).toHaveBeenCalledTimes(1);
    expect(state.attempts).toBe(1);
  });

  it('fails a non-producing attempt with its claim token and a reason code only', async () => {
    const { state } = claimingDatabase();
    runAssessment.mockResolvedValue({ status: 'assessment_not_produced', reason: 'x' });
    const result = await executeClaimedWorkflowAssessment();
    expect(result).toMatchObject({ status: 'attempt_completed', recorded: false });
    expect(state.failed).toEqual([{ failureClass: 'assessment_not_produced', token: TOKEN }]);
  });

  it('fails an attempt whose accounting failed as call_accounting_failed', async () => {
    const { state } = claimingDatabase();
    runAssessment.mockResolvedValue({ status: 'accounting_failed', reason: 'call_intent_not_recorded' });
    await executeClaimedWorkflowAssessment();
    expect(state.failed).toEqual([{ failureClass: 'call_accounting_failed', token: TOKEN }]);
  });

  it('fails as execution_threw when the runner throws, without surfacing the error', async () => {
    const { state } = claimingDatabase();
    runAssessment.mockRejectedValue(new Error('provider said something quotable'));
    const result = await executeClaimedWorkflowAssessment();
    expect(result).toMatchObject({ recorded: false });
    expect(state.failed).toEqual([{ failureClass: 'execution_threw', token: TOKEN }]);
    expect(JSON.stringify(result)).not.toContain('quotable');
  });

  it.each([
    ['an unaccounted dispatched call', 'workflow_assessment_call_unresolved', 'assessment_not_produced'],
    ['an expired claim', 'workflow_assessment_claim_expired', 'claim_lost'],
  ])('leaves %s for recovery, never retrying', async (_label, code, outcomeStatus) => {
    const { state } = claimingDatabase({ failError: { code: '40001', message: code } });
    runAssessment.mockResolvedValue(outcomeStatus === 'claim_lost'
      ? { status: 'claim_lost', reason: 'workflow_assessment_claim_expired' }
      : { status: 'assessment_not_produced', reason: 'provider_failed' });
    const result = await executeClaimedWorkflowAssessment();
    expect(result).toMatchObject({ status: 'attempt_left_for_recovery', reason: code, recorded: false });
    expect(state.live).toBe(true);
    expect(await executeClaimedWorkflowAssessment()).toEqual({ status: 'nothing_claimable' });
    expect(runAssessment).toHaveBeenCalledTimes(1);
  });

  it('reports a failed finalization for any other error, never completion', async () => {
    const { rpc } = claimingDatabase({ failError: { code: 'XX000', message: 'database error containing private details' } });
    runAssessment.mockResolvedValue({ status: 'persist_failed', reason: 'rpc_error' });
    const result = await executeClaimedWorkflowAssessment();
    expect(result).toEqual({
      status: 'attempt_finalization_failed', attemptId: ATTEMPT, submissionId: SUBMISSION, attemptNumber: 1,
      outcome: 'persist_failed', recorded: false, reason: 'finalization_rpc_error',
    });
    expect(rpc.mock.calls.filter(([name]) => name === WORKFLOW_ASSESSMENT_FAIL_FUNCTION)).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('private details');
  });

  it.each([false, true])('handles a failure-transport error after runner threw=%s', async (threw) => {
    claimingDatabase({ failThrows: true });
    if (threw) runAssessment.mockRejectedValue(new Error('private provider text'));
    else runAssessment.mockResolvedValue({ status: 'assessment_not_produced', reason: 'x' });
    const result = await executeClaimedWorkflowAssessment();
    expect(result).toMatchObject({ status: 'attempt_finalization_failed', reason: 'finalization_rpc_threw', recorded: false });
    expect(runAssessment).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('retries an ordinary failure once and then refuses to claim again', async () => {
    const { state } = claimingDatabase();
    runAssessment.mockResolvedValue({ status: 'assessment_not_produced', reason: 'provider_failed' });
    expect((await executeClaimedWorkflowAssessment()).status).toBe('attempt_completed');
    expect((await executeClaimedWorkflowAssessment()).status).toBe('attempt_completed');
    expect((await executeClaimedWorkflowAssessment()).status).toBe('nothing_claimable');
    expect(runAssessment).toHaveBeenCalledTimes(WORKFLOW_ASSESSMENT_MAX_ATTEMPTS);
    expect(state.attempts).toBe(2);
  });

  it('never claims a submission that already has an assessment', async () => {
    claimingDatabase({ alreadyAssessed: true });
    expect((await executeClaimedWorkflowAssessment()).status).toBe('nothing_claimable');
    expect(runAssessment).not.toHaveBeenCalled();
  });

  it('never claims an exhausted submission, even manually', async () => {
    claimingDatabase({ attemptsUsed: WORKFLOW_ASSESSMENT_MAX_ATTEMPTS });
    expect((await executeClaimedWorkflowAssessment(SUBMISSION)).status).toBe('nothing_claimable');
    expect(runAssessment).not.toHaveBeenCalled();
  });

  it('creates no attempt row at all while the feature is disabled', async () => {
    const { rpc } = claimingDatabase();
    enabled.mockReturnValue(false);
    expect((await executeClaimedWorkflowAssessment()).status).toBe('assessment_disabled');
    expect(rpc).not.toHaveBeenCalled();
    expect(runAssessment).not.toHaveBeenCalled();
  });

  it('fails closed before any claim when the generation mode is not the qualified one', async () => {
    const { rpc } = claimingDatabase();
    qualified.mockReturnValue(false);
    expect(await executeClaimedWorkflowAssessment(SUBMISSION)).toEqual({ status: 'generation_mode_unsupported' });
    expect(rpc).not.toHaveBeenCalled();
    expect(runAssessment).not.toHaveBeenCalled();
  });

  it('refuses an unfenced claim (no token) without calling the provider', async () => {
    claimingDatabase({ noToken: true });
    expect(await executeClaimedWorkflowAssessment()).toEqual({ status: 'claim_failed', reason: 'claim_unfenced' });
    expect(runAssessment).not.toHaveBeenCalled();
  });

  it('reports not_configured without a service client', async () => {
    getAdmin.mockReturnValue(null);
    await expect(executeClaimedWorkflowAssessment()).resolves.toEqual({ status: 'not_configured' });
    expect(runAssessment).not.toHaveBeenCalled();
  });

  it('does not call the provider when claim acquisition errors (for example, before the migration)', async () => {
    getAdmin.mockReturnValue({
      rpc: vi.fn(async () => ({ data: null, error: { message: 'Could not find the function public.claim_fenced_workflow_assessment_attempt' } })),
    });
    expect((await executeClaimedWorkflowAssessment()).status).toBe('claim_failed');
    expect(runAssessment).not.toHaveBeenCalled();
  });

  it('does not call the provider when the claim row is malformed', async () => {
    getAdmin.mockReturnValue({ rpc: vi.fn(async () => ({ data: [{ attempt_id: 42 }], error: null })) });
    expect(await executeClaimedWorkflowAssessment()).toMatchObject({ status: 'claim_failed' });
    expect(runAssessment).not.toHaveBeenCalled();
  });

  it('lets a later submission proceed after an earlier one is exhausted', async () => {
    const OTHER = '33333333-3333-4333-8333-333333333333';
    getAdmin.mockReturnValue({
      rpc: vi.fn(async (name: string) => (name === WORKFLOW_ASSESSMENT_CLAIM_FUNCTION
        ? { data: [{ attempt_id: ATTEMPT, source_submission_id: OTHER, attempt_number: 1,
            claim_token: TOKEN, lease_expires_at: LEASE }], error: null }
        : { data: 'failed', error: null })),
    });
    runAssessment.mockResolvedValue(recorded);
    expect(await executeClaimedWorkflowAssessment()).toMatchObject({ submissionId: OTHER });
  });
});
