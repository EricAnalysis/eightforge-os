import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runAssessment = vi.hoisted(() => vi.fn());

// The manual trigger now goes through the shared claim seam, so it cannot
// reach the provider without acquiring a claim the sweep would also need.
vi.mock('@/lib/server/workflowAssessmentClaim', () => ({
  executeClaimedWorkflowAssessment: runAssessment,
}));

import { maxDuration, POST } from '@/app/api/internal/workflow-assessment/route';
import { WORKFLOW_ASSESSMENT_MAX_TIMEOUT_MS } from '@/lib/forgewing/runtime/modelConfig';
import { WORKFLOW_ASSESSMENT_STAGE_LIMITS } from '@/lib/forgewing/tasks/workflowAssessmentDecomposed';

describe('internal workflow assessment route budget (D2/D4)', () => {
  it('declares 660 s, enough for one 600 s call plus claim and finalization', () => {
    expect(maxDuration).toBe(660);
    expect(maxDuration * 1000).toBeGreaterThanOrEqual(WORKFLOW_ASSESSMENT_MAX_TIMEOUT_MS + 60_000);
    // Vercel Pro/Enterprise with Fluid compute allow at most 800 s.
    expect(maxDuration).toBeLessThanOrEqual(800);
  });

  it('also fits the decomposed pipeline: stage A then stage B (batches in parallel) plus 60 s', () => {
    const { A, B } = WORKFLOW_ASSESSMENT_STAGE_LIMITS;
    expect(maxDuration * 1000).toBeGreaterThanOrEqual(A.timeoutMs + B.timeoutMs + 60_000);
  });
});

const SUBMISSION_ID = '11111111-1111-4111-8111-111111111111';
const SECRET = 'workflow-assessment-review-secret';

function request(body: unknown, authorization = `Bearer ${SECRET}`): Request {
  return new Request('http://localhost/api/internal/workflow-assessment', {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('internal workflow assessment route', () => {
  beforeEach(() => {
    process.env.CRON_SECRET = SECRET;
    runAssessment.mockReset();
    runAssessment.mockResolvedValue({ status: 'submission_not_found' });
  });

  afterEach(() => {
    delete process.env.CRON_SECRET;
  });

  it.each([
    ['workflowDescription', 'caller-controlled prose'],
    ['organizationId', 'organization-1'],
    ['assessment', { authority: 'authoritative' }],
    ['providerSettings', { model: 'caller-model' }],
    ['model', 'caller-model'],
  ])('rejects unknown field %s before orchestration', async (field, value) => {
    const response = await POST(request({ submissionId: SUBMISSION_ID, [field]: value }));
    expect(response.status).toBe(400);
    expect(runAssessment).not.toHaveBeenCalled();
  });

  it.each([
    null,
    [],
    {},
    { submissionId: 'not-a-uuid' },
    { submissionId: 42 },
  ])('rejects an invalid body before orchestration', async (body) => {
    const response = await POST(request(body));
    expect(response.status).toBe(400);
    expect(runAssessment).not.toHaveBeenCalled();
  });

  it('accepts exactly one valid submission identity', async () => {
    runAssessment.mockResolvedValue({ status: 'nothing_claimable' });
    const response = await POST(request({ submissionId: `  ${SUBMISSION_ID}  ` }));
    // Nothing claimable is a conflict, not a missing submission: the row may
    // exist but already be assessed, claimed, or out of attempts.
    expect(response.status).toBe(409);
    expect(runAssessment).toHaveBeenCalledExactlyOnceWith(SUBMISSION_ID);
  });

  it('refuses to assess a submission that cannot be claimed', async () => {
    runAssessment.mockResolvedValue({ status: 'nothing_claimable' });
    const response = await POST(request({ submissionId: SUBMISSION_ID }));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: 'nothing_claimable' });
  });

  it('reports a recorded assessment as non-authoritative', async () => {
    runAssessment.mockResolvedValue({
      status: 'attempt_completed', attemptId: 'att-1', submissionId: SUBMISSION_ID,
      attemptNumber: 1, outcome: 'assessment_recorded', recorded: true,
    });
    const response = await POST(request({ submissionId: SUBMISSION_ID }));
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      ok: true, authority: 'non_authoritative', requiresHumanReview: true,
    });
  });

  it('rejects an anonymous trigger before orchestration', async () => {
    const response = await POST(request({ submissionId: SUBMISSION_ID }, ''));
    expect(response.status).toBe(401);
    expect(runAssessment).not.toHaveBeenCalled();
  });

  it('reports finalization failure even when the assessment was recorded', async () => {
    runAssessment.mockResolvedValue({
      status: 'attempt_finalization_failed', attemptId: 'att-1', submissionId: SUBMISSION_ID,
      attemptNumber: 1, outcome: 'assessment_recorded', recorded: true,
      reason: 'finalization_rpc_error',
    });
    const response = await POST(request({ submissionId: SUBMISSION_ID }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      ok: false, error: 'attempt_finalization_failed', attemptId: 'att-1',
      assessmentRecorded: true,
    });
    expect(runAssessment).toHaveBeenCalledTimes(1);
  });

  it('fails closed with 503 when the generation mode is not the qualified one', async () => {
    runAssessment.mockResolvedValue({ status: 'generation_mode_unsupported' });
    const response = await POST(request({ submissionId: SUBMISSION_ID }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ ok: false, error: 'generation_mode_unsupported' });
  });

  it('reports an attempt left for recovery with identifiers and a reason code only', async () => {
    runAssessment.mockResolvedValue({
      status: 'attempt_left_for_recovery', attemptId: 'att-1', submissionId: SUBMISSION_ID,
      attemptNumber: 1, outcome: 'claim_lost', recorded: false, reason: 'workflow_assessment_claim_expired',
    });
    const response = await POST(request({ submissionId: SUBMISSION_ID }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      ok: false, error: 'attempt_left_for_recovery', reason: 'workflow_assessment_claim_expired',
      attemptId: 'att-1', sourceSubmissionId: SUBMISSION_ID, attemptNumber: 1, assessmentRecorded: false,
    });
  });
});
