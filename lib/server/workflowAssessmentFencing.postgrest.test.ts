// End-to-end claim lifecycle through the REAL server seam, supabase-js, PostgREST and PostgreSQL
// (20261108120000). Only the observed stage provider is faked: no provider is ever called.
//
// Disposable infrastructure only. Skipped unless both are set:
//   WA_FENCE_POSTGREST_URL  PostgREST base URL for a replayed database (e.g. http://127.0.0.1:55440)
//   WA_FENCE_JWT_SECRET     that PostgREST's JWT secret (signs a service_role key)
//   WA_FENCE_PSQL_CMD       JSON argv for an owner psql on the same database, e.g.
//                           ["docker","exec","-i","wa-fence-db","psql","-U","postgres","-d","wa_test"]
// Fixtures use their own identities (9a130000-...) and leases are backdated as the table owner to simulate time.
import { execFile, execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { promisify } from 'node:util';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const POSTGREST = process.env.WA_FENCE_POSTGREST_URL;
const SECRET = process.env.WA_FENCE_JWT_SECRET;
const PSQL = process.env.WA_FENCE_PSQL_CMD;
const enabled = Boolean(POSTGREST && SECRET && PSQL);

const fake = vi.hoisted(() => ({
  admin: null as unknown,
  stageOutput: (_call: { stage: string; batch: number }): string | Promise<string> => '',
  dispatched: [] as string[],
}));
// The real supabase-js client, addressed to a bare PostgREST (which serves from its root, not /rest/v1).
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: () => fake.admin }));
vi.mock('@/lib/forgewing/runtime/observedWorkflowAssessmentClient', () => ({
  createObservedWorkflowAssessmentProvider: () => async () => { throw new Error('single-call must never run'); },
  createObservedWorkflowAssessmentStageProvider: (observer: (o: Record<string, unknown>, c: { stage: string; batch: number }) => void) =>
    async (_request: unknown, call: { stage: string; batch: number }) => {
      fake.dispatched.push(`${call.stage}${call.batch}`);
      const output = await fake.stageOutput(call);
      observer({ requestId: `req_e2e_${call.stage}${call.batch}`, returnedModel: 'claude-sonnet-4-6', stopReason: 'end_turn',
        inputTokens: 100, outputTokens: 50, latencyMs: 10 }, call);
      return output;
    },
}));

const ORG = '9a130000-0000-4000-8000-0000000000a1';
const sub = (n: number) => `9a130000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const eligible = { resolveEligibility: vi.fn(async () => ({ eligible: true as const, entitlementEventId: 'e', dataPolicyEventIds: ['d'], dailyCap: 10 })) };

function psql(sql: string): string {
  const [command, ...args] = JSON.parse(PSQL!) as string[];
  return execFileSync(command!, [...args, '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' }).trim();
}
const one = (sql: string) => psql(sql).split('\n')[0] ?? '';
function serviceKey(secret: string): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role: 'service_role', iss: 'wa-fence-e2e', exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}
const execFileAsync = promisify(execFile);
/** Owner-only time travel, asynchronous so the event loop (and in-flight requests) keep running. */
async function backdateLease(submission: string, ago: string) {
  const [command, ...args] = JSON.parse(PSQL!) as string[];
  const child = execFileAsync(command!, [...args, '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', `BEGIN;
    SET CONSTRAINTS public.workflow_assessment_attempts_success_requires_assessment IMMEDIATE;
    ALTER TABLE public.workflow_assessment_attempts DISABLE TRIGGER workflow_assessment_attempts_lifecycle;
    UPDATE public.workflow_assessment_attempts SET lease_expires_at = clock_timestamp() - interval '${ago}',
      claimed_at = clock_timestamp() - interval '${ago}' - public.workflow_assessment_claim_lease()
    WHERE source_submission_id = '${submission}' AND status = 'claimed';
    ALTER TABLE public.workflow_assessment_attempts ENABLE TRIGGER workflow_assessment_attempts_lifecycle;
    COMMIT;`]);
  await child;
}

// ---- strictly valid stage outputs (same shape the decomposed-mode test uses) ----
async function stageFixtures() {
  const { WORKFLOW_DETERMINISM_CONDITIONS } = await import('@/lib/forgewing/runtime/workflowAssessmentStructuredOutput');
  const { STAGE_A_FIELDS } = await import('@/lib/forgewing/runtime/workflowAssessmentStageGrammars');
  const { DERIVED_DETAIL_ID_SUFFIX: S } = await import('@/lib/forgewing/tasks/workflowAssessmentDecomposed');
  const basis = Object.fromEntries(WORKFLOW_DETERMINISM_CONDITIONS.map((c) => [c, true]));
  const support = WORKFLOW_DETERMINISM_CONDITIONS.map((condition) => ({ condition, sourceQuestion: 'manualChecks',
    sourceExcerpt: 'compares billed rates to the contract rate', rationale: `Supports ${condition}.` }));
  const step = (stepId: string, classification: string) => ({ stepId, sourceQuestions: ['manualChecks'], description: `Handle ${stepId}.`,
    classification, rationale: 'Stated.', requiredInputs: [], evidenceRequirements: [], proposedOutput: 'An outcome.', dependencies: [],
    failureConsequence: 'A consequence.', unresolvedAssumptions: [], determinismBasis: classification === 'RULE' ? basis : null,
    determinismGaps: [], determinismSupport: classification === 'RULE' ? support : [] });
  const x = { summary: 'Invoice rate verification.', documents: [], workflowSteps: [step('r', 'RULE'), step('h', 'HUMAN')],
    extractionRequirements: [], evidenceRelationships: [], verificationRuleProposals: [], forgewingRecoveryTasks: [],
    advisorySteps: [], failureConsequences: [], limitations: [] } as Record<string, unknown>;
  const a = JSON.stringify(Object.fromEntries(STAGE_A_FIELDS.map((k) => [k, x[k]])));
  void S;
  const b = JSON.stringify({
    r: { plainLanguageRule: 'Billed rate must equal the contract rate.', requiredFacts: ['Billed rate'], conditionType: 'comparison',
      expectedEvidence: ['Invoice line'], expectedOutcome: 'Flag differences.', userDescribedExceptions: [], unresolvedAssumptions: [] },
    h: { description: 'Approve an adjustment.', whyHumanControlled: 'Approval authority.' },
  });
  return { a, b };
}

describe.skipIf(!enabled)('workflow assessment claim lifecycle through PostgREST (disposable)', { timeout: 60_000 }, () => {
  let claimModule: typeof import('@/lib/server/workflowAssessmentClaim');
  let stages: { a: string; b: string };

  beforeAll(async () => {
    const { createClient } = await import('@supabase/supabase-js');
    const root = POSTGREST!.replace(/\/$/, '');
    fake.admin = createClient('http://supabase.invalid', serviceKey(SECRET!), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: (input, init) => fetch(String(input instanceof Request ? input.url : input)
        .replace('http://supabase.invalid/rest/v1', root), init) },
    });
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
    vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_ENABLED', '1');
    vi.stubEnv('FORGEWING_MODEL', 'claude-sonnet-4-6');
    vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_GENERATION', 'decomposed');
    vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_DAILY_CAP', '10');
    claimModule = await import('@/lib/server/workflowAssessmentClaim');
    stages = await stageFixtures();
    psql(`INSERT INTO public.organizations (id, name) VALUES ('${ORG}', 'E2E fencing org') ON CONFLICT DO NOTHING;
      INSERT INTO public.workflow_intake_submissions (id, workflow_description, documents_involved, manual_checks,
        frequency_and_volume, exceptions, human_decisions, submitted_at, organization_id)
      SELECT ('9a130000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid,
        'Reviewing contractor invoices against rate schedules.', 'Invoices, rate schedules, approved work orders.',
        'A reviewer compares billed rates to the contract rate.', '40 packages each week.',
        'Mismatches escalate to the project manager.', 'Final approval of any payment adjustment.',
        now() - make_interval(mins => 60 - n), '${ORG}'
      FROM generate_series(1, 6) AS n ON CONFLICT DO NOTHING;`);
  });
  afterAll(() => { vi.unstubAllEnvs(); });
  beforeEach(() => { fake.dispatched = []; });

  it('success: intents before dispatch, one observation per call, assessment linked to its succeeded attempt', async () => {
    fake.stageOutput = (call) => (call.stage === 'A' ? stages.a : stages.b);
    const result = await claimModule.executeClaimedWorkflowAssessment(sub(1), [], undefined, eligible);
    expect(result).toMatchObject({ status: 'attempt_completed', recorded: true, attemptNumber: 1 });
    expect(fake.dispatched).toEqual(['A0', 'B0']);
    expect(one(`SELECT a.status || '|' || w.assessment_version || '|' || w.review_status || '|' || w.prompt_template_id
      || '|' || (w.organization_id = '${ORG}') FROM public.workflow_assessment_attempts a
      JOIN public.workflow_assessments w ON w.source_attempt_id = a.id WHERE a.source_submission_id = '${sub(1)}'`))
      .toBe('succeeded|1|pending_human_review|forgewing-workflow-assessment-decomposed|true');
    expect(psql(`SELECT c.stage || c.stage_batch || ':' || c.status || ':' || o.provider_request_id || ':' || (o.reservation_id = a.reservation_id)
      FROM public.workflow_assessment_provider_calls c JOIN public.forgewing_provider_call_observations o ON o.id = c.observation_id
      JOIN public.workflow_assessment_attempts a ON a.id = c.attempt_id
      WHERE c.source_submission_id = '${sub(1)}' ORDER BY c.stage, c.stage_batch`).split('\n'))
      .toEqual(['A0:succeeded:req_e2e_A0:true', 'B0:succeeded:req_e2e_B0:true']);
    // Human approval remains mandatory and unrecorded: the assessment sits in the review queue.
    expect(one(`SELECT count(*) FROM public.read_workflow_assessment_review_queue(200, NULL)
      WHERE source_submission_id = '${sub(1)}'`)).toBe('1');
  });

  it('ordinary failure: stage outcomes recorded, attempt failed with a reason code, one retry remains', async () => {
    fake.stageOutput = (call) => (call.stage === 'A' ? stages.a : '{not json');
    const result = await claimModule.executeClaimedWorkflowAssessment(sub(2), [], undefined, eligible);
    expect(result).toMatchObject({ status: 'attempt_completed', recorded: false, outcome: 'assessment_not_produced' });
    expect(one(`SELECT status || '|' || failure_class || '|' || (recovered_at IS NULL) FROM public.workflow_assessment_attempts
      WHERE source_submission_id = '${sub(2)}'`)).toBe('failed|assessment_not_produced|true');
    expect(psql(`SELECT stage || stage_batch || ':' || status FROM public.workflow_assessment_provider_calls
      WHERE source_submission_id = '${sub(2)}' ORDER BY stage, stage_batch`).split('\n')).toEqual(['A0:succeeded', 'B0:output_invalid']);
    expect(one(`SELECT claim_state FROM public.read_pending_workflow_assessments(100) WHERE submission_id = '${sub(2)}'`)).toBe('retry_eligible');
  });

  it('claim terminated during provider execution: the late response is fenced, recovery records it unknown, no regeneration', async () => {
    let releaseA!: (value: string) => void;
    fake.stageOutput = (call) => (call.stage === 'A' ? new Promise<string>((resolve) => { releaseA = resolve; }) : stages.b);
    const run = claimModule.executeClaimedWorkflowAssessment(sub(3), [], undefined, eligible);
    await vi.waitFor(() => expect(fake.dispatched).toEqual(['A0']), { timeout: 20_000 });
    // While stage A is in flight the lease ends (simulated): the owner loses every write authority.
    await backdateLease(sub(3), '1 second');
    releaseA(stages.a);
    const result = await run;
    expect(result).toMatchObject({ status: 'attempt_left_for_recovery', recorded: false });
    expect(fake.dispatched).toEqual(['A0']); // stage B never began
    expect(one(`SELECT status FROM public.workflow_assessment_provider_calls WHERE source_submission_id = '${sub(3)}'`)).toBe('intent');
    expect(one(`SELECT lease_state FROM public.read_workflow_assessment_attempt_health(200) WHERE source_submission_id = '${sub(3)}'`))
      .toBe('expired_awaiting_recovery');

    await backdateLease(sub(3), '300 seconds');
    fake.stageOutput = (call) => (call.stage === 'A' ? stages.a : stages.b);
    const sweep = await claimModule.sweepWorkflowAssessments(eligible);
    expect(sweep.recovered).toContainEqual(expect.objectContaining({ submissionId: sub(3), outcome: 'recovered',
      failureClass: 'claim_abandoned_dispatch_unknown', unknownCalls: 1 }));
    // The same sweep claimed the next eligible submission, never the recovered one.
    expect(sweep.outcomes.map((o) => ('submissionId' in o ? o.submissionId : null))).not.toContain(sub(3));
    expect(one(`SELECT count(*) FROM public.workflow_assessment_attempts WHERE source_submission_id = '${sub(3)}'`)).toBe('1');
    expect(one(`SELECT o.outcome || '|' || (o.input_tokens IS NULL) FROM public.workflow_assessment_provider_calls c
      JOIN public.forgewing_provider_call_observations o ON o.id = c.observation_id WHERE c.source_submission_id = '${sub(3)}'`))
      .toBe('outcome_unknown|true');
    expect(await claimModule.executeClaimedWorkflowAssessment(sub(3), [], undefined, eligible)).toEqual({ status: 'nothing_claimable' });
    expect(one(`SELECT claim_state FROM public.read_pending_workflow_assessments(100) WHERE submission_id = '${sub(3)}'`)).toBe('recovered');
  });

  it('fails closed before claiming when the generation mode is not the qualified one', async () => {
    vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_GENERATION', 'single_call');
    try {
      expect(await claimModule.executeClaimedWorkflowAssessment(sub(6), [], undefined, eligible))
        .toEqual({ status: 'generation_mode_unsupported' });
    } finally {
      vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_GENERATION', 'decomposed');
    }
    expect(one(`SELECT count(*) FROM public.workflow_assessment_attempts WHERE source_submission_id = '${sub(6)}'`)).toBe('0');
  });
});
