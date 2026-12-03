// app/api/internal/workflow-assessment-sweep/route.ts
// The scheduled production caller between intake and assessment.
//
// GET is the cron method: Vercel Cron invokes scheduled paths with GET, so a
// POST-only handler would have returned 405 on every run and the sweep would
// never have executed. POST is retained for manual internal invocation and
// delegates to the same function, so the two cannot drift.
//
// Neither method reaches the provider directly. Both go through
// executeClaimedWorkflowAssessment, which acquires a durable claim first, so a
// sweep racing another sweep -- or a sweep racing the manual trigger -- cannot
// both spend a provider call on the same submission.
//
// Anonymous submission still cannot cause provider spend: a visitor persists a
// row and returns, and this path is CRON_SECRET gated and feature-flagged.

import { timingSafeEqual } from 'node:crypto';

import {
  summarizeRecoveredWorkflowAssessmentAttempts,
  sweepWorkflowAssessments,
} from '@/lib/server/workflowAssessmentClaim';

export const runtime = 'nodejs';
// Same budget as the manual trigger: the sweep makes one attempt of up to
// 600 s (WORKFLOW_ASSESSMENT_SWEEP_BATCH_SIZE = 1), plus claim and finalization.
export const maxDuration = 660;

function authorized(request: Request, secret: string): boolean {
  const provided = request.headers.get('authorization') ?? '';
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** One bounded sweep. Shared by both methods so behaviour cannot diverge. */
async function sweep(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return Response.json({ ok: false, error: 'sweep_not_configured' }, { status: 503 });
  }
  if (!authorized(request, secret)) {
    return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }

  // At most WORKFLOW_ASSESSMENT_SWEEP_BATCH_SIZE attempts, claimed one at a
  // time. A backlog drains at the batch cap per day rather than in one burst.
  const result = await sweepWorkflowAssessments();
  // Abandoned claims this sweep terminalized: identifiers and reason codes only.
  const recovery = {
    recovered: summarizeRecoveredWorkflowAssessmentAttempts(result.recovered),
    recoveryFailed: result.recoveryFailed,
  };
  if (result.recoveryFailed) console.error('[workflowAssessmentSweep] abandoned-claim recovery failed');

  if (result.stoppedBecause === 'not_configured') {
    return Response.json({ ok: false, error: 'not_configured' }, { status: 503 });
  }
  if (result.stoppedBecause === 'generation_mode_unsupported') {
    // Only the qualified decomposed generation may run; nothing was claimed.
    return Response.json({ ok: false, error: 'generation_mode_unsupported', ...recovery }, { status: 503 });
  }
  if (result.stoppedBecause === 'gate_lookup_failed') {
    console.error('[workflowAssessmentSweep] organization gate lookup failed');
    return Response.json({ ok: false, error: 'gate_lookup_failed', ...recovery }, { status: 503 });
  }
  if (result.stoppedBecause === 'claim_failed') {
    console.error('[workflowAssessmentSweep] claim failed');
    return Response.json({ ok: false, error: 'claim_failed', ...recovery }, { status: 503 });
  }
  if (result.stoppedBecause === 'attempt_finalization_failed'
    || result.stoppedBecause === 'attempt_left_for_recovery') {
    console.error(`[workflowAssessmentSweep] ${result.stoppedBecause}`);
    return Response.json({
      ok: false,
      error: result.stoppedBecause,
      attempted: result.attempted,
      assessed: result.recorded,
      ...recovery,
    }, { status: 503 });
  }

  return Response.json({
    ok: true,
    // Attempts made, and how many produced a recorded assessment. Reason codes
    // only; intake answers are never returned from here.
    attempted: result.attempted,
    assessed: result.recorded,
    reason: result.stoppedBecause,
    ...recovery,
  });
}

export async function GET(request: Request): Promise<Response> {
  return sweep(request);
}

export async function POST(request: Request): Promise<Response> {
  return sweep(request);
}
