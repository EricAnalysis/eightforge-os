// The server seam in decomposed mode, under the fenced claim (P4 + 20261108120000). The REAL decomposed task
// runs; only the database and the observed stage provider are faked. The fake database mirrors the fenced RPCs
// (token, sequencing, one result per call, atomic success), whose SQL is proven separately against PostgreSQL by
// scripts/sql/verify-workflow-assessment-claim-fencing.sql. Proves: only the qualified mode runs; every provider
// call's intent is durable before dispatch; each result is recorded exactly once before any later stage; an
// accounting failure stops all further spend; persistence happens only through the atomic success after the strict
// final validation; and intake is never written.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  admin: null as unknown,
  events: [] as string[],
  stageCalls: [] as { stage: string; batch: number; timeoutMs: number }[],
  stageOutput: (_call: { stage: string; batch: number }, _inputJson: string): string | Promise<string> => '',
}));

vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: () => fake.admin }));
vi.mock('@/lib/forgewing/runtime/observedWorkflowAssessmentClient', () => ({
  createObservedWorkflowAssessmentProvider: () => async () => { throw new Error('single-call must never run'); },
  createObservedWorkflowAssessmentStageProvider: (observer: (o: Record<string, unknown>, c: { stage: string; batch: number }) => void) =>
    async (request: { inputJson: string; timeoutMs: number }, call: { stage: string; batch: number }) => {
      fake.events.push(`dispatch ${call.stage}${call.batch}`);
      fake.stageCalls.push({ stage: call.stage, batch: call.batch, timeoutMs: request.timeoutMs });
      const output = await fake.stageOutput(call, request.inputJson); // may throw or stay pending, like a provider
      observer({ requestId: `req_${call.stage}${call.batch}`, returnedModel: 'claude-sonnet-4-6', stopReason: 'end_turn',
        inputTokens: call.stage === 'A' ? 14000 : 20000, outputTokens: call.stage === 'A' ? 14000 : 4000, latencyMs: call.stage === 'A' ? 260000 : 130000 }, call);
      return output;
    },
}));

import { WORKFLOW_DETERMINISM_CONDITIONS } from '@/lib/forgewing/runtime/workflowAssessmentStructuredOutput';
import { STAGE_A_FIELDS } from '@/lib/forgewing/runtime/workflowAssessmentStageGrammars';
import { DERIVED_DETAIL_ID_SUFFIX as S } from '@/lib/forgewing/tasks/workflowAssessmentDecomposed';
import {
  runAndRecordWorkflowAssessment,
  WORKFLOW_ASSESSMENT_BEGIN_CALL_FUNCTION,
  WORKFLOW_ASSESSMENT_RECORD_CALL_FUNCTION,
  WORKFLOW_ASSESSMENT_SUCCEED_FUNCTION,
} from '@/lib/server/workflowAssessment';

const SUBMISSION_ID = '11111111-1111-4111-8111-111111111111';
const ATTEMPT = '22222222-2222-4222-8222-222222222222';
const TOKEN = '44444444-4444-4444-8444-444444444444';
const claim = { attemptId: ATTEMPT, submissionId: SUBMISSION_ID, claimToken: TOKEN, leaseExpiresAt: '2099-01-01T00:00:00.000Z' };
const intakeRow = {
  id: SUBMISSION_ID, schema_version: 'workflow_intake_v1',
  workflow_description: 'Reviewing contractor invoices against rate schedules.',
  documents_involved: 'Invoices, rate schedules, approved work orders.',
  manual_checks: 'A reviewer compares billed rates to the contract rate.',
  frequency_and_volume: '40 packages each week.', exceptions: 'Mismatches escalate to the project manager.',
  human_decisions: 'Final approval of any payment adjustment.', submitted_at: '2026-08-30T00:00:00.000Z',
};

type Call = { id: string; stage: string; batch: number; status: string; digest: string; timeoutMs: number;
  results: number; observation: Record<string, unknown> | null };
type Faults = {
  beginError?: (stage: string, batch: number) => string | null;
  recordErrors?: (stage: string, batch: number, tryNumber: number) => string | null;
  succeedError?: string;
  deadlineMs?: number;
};

/** The fenced RPCs, as state: what the SQL enforces, minus the SQL. */
function fencedDatabase(faults: Faults = {}) {
  const calls: Call[] = [];
  const assessments: Record<string, unknown>[] = [];
  const recordTries = new Map<string, number>();
  const tables: string[] = [];
  const err = (message: string) => ({ data: null, error: { message } });
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === 'read_workflow_intake_submission') return { data: [intakeRow], error: null };
    if (args.p_claim_token !== TOKEN || args.p_attempt_id !== ATTEMPT) return err('workflow_assessment_claim_token_mismatch');
    if (name === WORKFLOW_ASSESSMENT_BEGIN_CALL_FUNCTION) {
      const stage = args.p_stage as string; const batch = args.p_stage_batch as number;
      fake.events.push(`begin ${stage}${batch}`);
      const injected = faults.beginError?.(stage, batch);
      if (injected) return err(injected);
      if (stage === 'B' && !calls.some((c) => c.stage === 'A' && c.status === 'succeeded')) return err('workflow_assessment_call_sequence_invalid');
      if (calls.some((c) => c.stage === stage && c.batch === batch)) return err('workflow_assessment_call_already_begun');
      expect(args.p_request_digest_sha256).toMatch(/^[0-9a-f]{64}$/);
      const call: Call = { id: `call-${stage}${batch}`, stage, batch, status: 'intent', digest: args.p_request_digest_sha256 as string,
        timeoutMs: args.p_timeout_ms as number, results: 0, observation: null };
      calls.push(call);
      const deadline = new Date(Date.now() + (faults.deadlineMs ?? call.timeoutMs)).toISOString();
      return { data: [{ call_id: call.id, dispatch_deadline_at: deadline }], error: null };
    }
    if (name === WORKFLOW_ASSESSMENT_RECORD_CALL_FUNCTION) {
      const call = calls.find((c) => c.id === args.p_call_id)!;
      const tries = (recordTries.get(call.id) ?? 0) + 1; recordTries.set(call.id, tries);
      const injected = faults.recordErrors?.(call.stage, call.batch, tries);
      if (injected) return err(injected);
      fake.events.push(`record ${call.stage}${call.batch} ${args.p_outcome as string}`);
      if (call.status !== 'intent') return { data: 'already_recorded', error: null };
      call.status = args.p_outcome as string; call.results += 1;
      call.observation = { outcome: args.p_outcome, provider_request_id: args.p_provider_request_id,
        input_tokens: args.p_input_tokens, output_tokens: args.p_output_tokens };
      return { data: 'recorded', error: null };
    }
    if (name === WORKFLOW_ASSESSMENT_SUCCEED_FUNCTION) {
      fake.events.push('succeed');
      if (faults.succeedError) return err(faults.succeedError);
      if (calls.some((c) => c.status !== 'succeeded') || !calls.some((c) => c.stage === 'B')) return err('workflow_assessment_calls_not_settled');
      assessments.push(args);
      return { data: [{ assessment_row_id: 'row-1', assessment_version: 1 }], error: null };
    }
    throw new Error(`unexpected rpc ${name}`);
  });
  const from = vi.fn((table: string) => {
    tables.push(table);
    throw new Error(`no direct table access is allowed: ${table}`);
  });
  fake.admin = { rpc, from } as never;
  return { calls, assessments, rpc, from, tables };
}

// ---- A strictly valid canonical assessment (detail IDs already derived) and its stage projections ----
const basis = Object.fromEntries(WORKFLOW_DETERMINISM_CONDITIONS.map((c) => [c, true]));
const support = WORKFLOW_DETERMINISM_CONDITIONS.map((condition) => ({ condition, sourceQuestion: 'manualChecks',
  sourceExcerpt: 'compares billed rates to the contract rate', rationale: `Supports ${condition}.` }));
const step = (stepId: string, classification: string, extra: Record<string, unknown> = {}) => {
  const det = classification === 'RULE';
  return { stepId, sourceQuestions: ['manualChecks'], description: `Handle ${stepId}.`, classification, rationale: 'Stated.',
    requiredInputs: [], evidenceRequirements: [], proposedOutput: 'An outcome.', dependencies: [], failureConsequence: 'A consequence.',
    unresolvedAssumptions: [], determinismBasis: det ? basis : null, determinismGaps: [], determinismSupport: det ? support : [], ...extra };
};
const canonical = (humanExtra: Record<string, unknown> = {}) => ({
  summary: 'Invoice rate verification.', documents: [],
  workflowSteps: [step('r', 'RULE'), step('h', 'HUMAN', humanExtra), step('a', 'ADVISORY')],
  extractionRequirements: [],
  deterministicRuleProposals: [{ ruleId: `r${S.rule}`, stepId: 'r', plainLanguageRule: 'Billed rate must equal the contract rate.',
    requiredFacts: ['Billed rate'], conditionType: 'comparison', expectedEvidence: ['Invoice line'], expectedOutcome: 'Flag differences.',
    userDescribedExceptions: [], unresolvedAssumptions: [] }],
  evidenceRelationships: [], verificationRuleProposals: [], forgewingRecoveryTasks: [],
  humanDecisionPoints: [{ decisionId: `h${S.decision}`, stepId: 'h', description: 'Approve an adjustment.', whyHumanControlled: 'Approval authority.' }],
  advisorySteps: [{ advisoryId: `a${S.advisory}`, stepId: 'a', description: 'x'.repeat(650) }], // D-6: 401-800 accepted
  failureConsequences: [], limitations: [],
});
const strip = (r: Record<string, unknown>, ...k: string[]) => Object.fromEntries(Object.entries(r).filter(([key]) => !k.includes(key)));
function stageOutputs(x: ReturnType<typeof canonical>) {
  const a = JSON.stringify(Object.fromEntries(STAGE_A_FIELDS.map((k) => [k, (x as Record<string, unknown>)[k]])));
  const records: Record<string, unknown> = {
    r: strip(x.deterministicRuleProposals[0]!, 'ruleId', 'stepId'),
    h: strip(x.humanDecisionPoints[0]!, 'decisionId', 'stepId'),
    a: strip(x.advisorySteps[0]!, 'advisoryId', 'stepId'),
  };
  return { a, records };
}
const useStages = (x: ReturnType<typeof canonical>, b?: (records: Record<string, unknown>) => Record<string, unknown>) => {
  const { a, records } = stageOutputs(x);
  fake.stageOutput = (call) => (call.stage === 'A' ? a : JSON.stringify(b ? b(records) : records));
};
const outcomes = (calls: Call[]) => calls.map((c) => [`${c.stage}${c.batch}`, c.status]);

beforeEach(() => {
  vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
  vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_ENABLED', '1');
  vi.stubEnv('FORGEWING_MODEL', 'claude-sonnet-4-6');
  vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_GENERATION', 'decomposed');
  fake.events = [];
  fake.stageCalls = [];
});
afterEach(() => vi.unstubAllEnvs());

describe('only the qualified generation runs (single-call never falls back)', () => {
  it.each([[undefined], ['single_call'], ['Decomposed'], ['decomposed '], ['']])('mode %s fails closed with no call', async (mode) => {
    vi.unstubAllEnvs();
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
    vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_ENABLED', '1');
    vi.stubEnv('FORGEWING_MODEL', 'claude-sonnet-4-6');
    if (mode !== undefined) vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_GENERATION', mode);
    const db = fencedDatabase();
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim)).resolves.toEqual({ status: 'generation_mode_unsupported' });
    expect(db.rpc).not.toHaveBeenCalled();
    expect(fake.stageCalls).toEqual([]);
  });

  it('never begins or dispatches a call when assessment itself is disabled', async () => {
    vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_ENABLED', '0');
    const db = fencedDatabase();
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim)).resolves.toEqual({ status: 'assessment_not_produced', reason: 'assessment_disabled' });
    expect(db.calls).toEqual([]);
    expect(fake.stageCalls).toEqual([]);
  });

  it('refuses a claim that does not belong to the submission', async () => {
    const db = fencedDatabase();
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, { ...claim, submissionId: 'other' }))
      .resolves.toEqual({ status: 'claim_lost', reason: 'claim_submission_mismatch' });
    expect(db.rpc).not.toHaveBeenCalled();
  });
});

describe('decomposed mode through the fenced server seam', () => {
  it('begins each call before dispatch, records it once, then persists atomically', async () => {
    const db = fencedDatabase();
    useStages(canonical());
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim)).resolves.toMatchObject({
      status: 'assessment_recorded', assessmentVersion: 1, authority: 'non_authoritative', requiresHumanReview: true });
    expect(fake.events).toEqual(['begin A0', 'dispatch A0', 'record A0 succeeded', 'begin B0', 'dispatch B0', 'record B0 succeeded', 'succeed']);
    expect(outcomes(db.calls)).toEqual([['A0', 'succeeded'], ['B0', 'succeeded']]);
    expect(db.calls.map((c) => c.observation)).toEqual([
      { outcome: 'succeeded', provider_request_id: 'req_A0', input_tokens: 14000, output_tokens: 14000 },
      { outcome: 'succeeded', provider_request_id: 'req_B0', input_tokens: 20000, output_tokens: 4000 }]);
    const [persisted] = db.assessments;
    expect(persisted).toMatchObject({ p_attempt_id: ATTEMPT, p_claim_token: TOKEN, p_model: 'claude-sonnet-4-6',
      p_prompt_template_id: 'forgewing-workflow-assessment-decomposed', p_prompt_template_version: 'v2' });
    expect(String(persisted!.p_assessment_digest_sha256)).toMatch(/^[a-f0-9]{64}$/);
    expect((persisted!.p_assessment as { advisorySteps: { description: string }[] }).advisorySteps[0]!.description).toHaveLength(650);
    // No direct table writes: the assessment, ledger and attempt are written only through the fenced RPCs.
    expect(db.from).not.toHaveBeenCalled();
    // Calls are bound to distinct, content-free request digests.
    expect(new Set(db.calls.map((c) => c.digest)).size).toBe(2);
  });

  it('records a partial-stage failure call by call and persists nothing', async () => {
    const db = fencedDatabase();
    useStages(canonical(), (records) => strip(records, 'h')); // stage B omits a record
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim)).resolves.toEqual({ status: 'assessment_not_produced', reason: 'structured_output_invalid' });
    expect(outcomes(db.calls)).toEqual([['A0', 'succeeded'], ['B0', 'output_invalid']]);
    expect(db.assessments).toEqual([]);
    expect(fake.events).not.toContain('succeed');
  });

  it('stops after a stage A provider failure: one recorded call, no stage B intent or spend', async () => {
    const db = fencedDatabase();
    fake.stageOutput = () => { throw new Error('overloaded'); };
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim)).resolves.toEqual({ status: 'assessment_not_produced', reason: 'provider_failed' });
    expect(outcomes(db.calls)).toEqual([['A0', 'provider_failed']]);
    expect(fake.stageCalls.map((c) => `${c.stage}${c.batch}`)).toEqual(['A0']);
  });

  it('a composed answer that fails the shared final validation persists nothing; calls keep their stage outcomes', async () => {
    const db = fencedDatabase();
    useStages(canonical({ determinismBasis: basis })); // a basis on a HUMAN step is refused by finalization
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim)).resolves.toEqual({ status: 'assessment_not_produced', reason: 'deterministic_validation_failed' });
    expect(outcomes(db.calls)).toEqual([['A0', 'succeeded'], ['B0', 'succeeded']]);
    expect(db.assessments).toEqual([]);
  });

  it('accounting failure before dispatch: no intent, so no provider call is ever made', async () => {
    const db = fencedDatabase({ beginError: () => 'connection reset' });
    useStages(canonical());
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim)).resolves.toEqual({ status: 'accounting_failed', reason: 'call_intent_not_recorded' });
    expect(fake.stageCalls).toEqual([]);
    expect(db.calls).toEqual([]);
  });

  it('an expired claim at stage B begin is a lost claim; stage B is never dispatched', async () => {
    const db = fencedDatabase({ beginError: (stage) => (stage === 'B' ? 'workflow_assessment_claim_expired' : null) });
    useStages(canonical());
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim)).resolves.toEqual({ status: 'claim_lost', reason: 'workflow_assessment_claim_expired' });
    expect(fake.stageCalls.map((c) => `${c.stage}${c.batch}`)).toEqual(['A0']);
    expect(outcomes(db.calls)).toEqual([['A0', 'succeeded']]);
    expect(db.assessments).toEqual([]);
  });

  it('retries a transient result write idempotently and continues', async () => {
    const db = fencedDatabase({ recordErrors: (stage, _batch, tryNumber) => (stage === 'A' && tryNumber < 3 ? 'connection reset' : null) });
    useStages(canonical());
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim)).resolves.toMatchObject({ status: 'assessment_recorded' });
    expect(db.calls.map((c) => c.results)).toEqual([1, 1]);
  });

  it('accounting failure after the provider completed: no later stage begins, nothing persists', async () => {
    const db = fencedDatabase({ recordErrors: (stage) => (stage === 'A' ? 'database unavailable' : null) });
    useStages(canonical());
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim)).resolves.toEqual({ status: 'accounting_failed', reason: 'call_result_not_recorded' });
    expect(fake.stageCalls.map((c) => `${c.stage}${c.batch}`)).toEqual(['A0']);
    // The dispatched call stays an open intent: recovery declares it unknown, never zero.
    expect(outcomes(db.calls)).toEqual([['A0', 'intent']]);
    expect(fake.events).not.toContain('begin B0');
    expect(db.assessments).toEqual([]);
  });

  it('a fenced refusal of a result write is final (no retry) and reported as a lost claim', async () => {
    const db = fencedDatabase({ recordErrors: (stage) => (stage === 'B' ? 'workflow_assessment_claim_terminal' : null) });
    useStages(canonical());
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim)).resolves.toEqual({ status: 'claim_lost', reason: 'workflow_assessment_claim_terminal' });
    expect(db.rpc.mock.calls.filter(([name, args]) => name === WORKFLOW_ASSESSMENT_RECORD_CALL_FUNCTION
      && (args as { p_call_id: string }).p_call_id === 'call-B0')).toHaveLength(1);
    expect(db.assessments).toEqual([]);
  });

  it.each([
    ['an expired claim', 'workflow_assessment_claim_expired', { status: 'claim_lost', reason: 'workflow_assessment_claim_expired' }],
    ['any other refusal', 'workflow_assessment_payload_invalid: submission_mismatch', { status: 'persist_failed', reason: 'workflow_assessment_payload_invalid' }],
  ])('reports a refused atomic success (%s) without surfacing database prose', async (_label, message, expected) => {
    fencedDatabase({ succeedError: message });
    useStages(canonical());
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim)).resolves.toEqual(expected);
  });

  it('a delayed dispatch is bounded by the database deadline, never by the stage limit alone', async () => {
    fencedDatabase({ deadlineMs: 3_000 });
    useStages(canonical());
    await runAndRecordWorkflowAssessment(SUBMISSION_ID, claim);
    for (const call of fake.stageCalls) expect(call.timeoutMs).toBeLessThanOrEqual(3_000);
  });

  it('a deadline already passed at dispatch is a lost claim; nothing is dispatched', async () => {
    fencedDatabase({ deadlineMs: -1 });
    useStages(canonical());
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim)).resolves.toEqual({ status: 'claim_lost', reason: 'workflow_assessment_insufficient_lease' });
    expect(fake.stageCalls).toEqual([]);
  });

  it('bounds provider calls and wall clock: ≤3 calls per attempt, ≤6 per submission, stages inside the lease', async () => {
    const { readFileSync } = await import('node:fs');
    const { WORKFLOW_ASSESSMENT_MAX_ATTEMPTS } = await import('@/lib/server/workflowAssessmentClaim');
    const { WORKFLOW_ASSESSMENT_DECOMPOSED_MAX_CALLS, WORKFLOW_ASSESSMENT_STAGE_LIMITS } = await import('@/lib/forgewing/tasks/workflowAssessmentDecomposed');
    const { WORKFLOW_ASSESSMENT_MAX_TIMEOUT_MS } = await import('@/lib/forgewing/runtime/modelConfig');
    expect(WORKFLOW_ASSESSMENT_DECOMPOSED_MAX_CALLS).toBe(3); // stage A + at most two stage B batches (40 steps, 30 per batch)
    expect(WORKFLOW_ASSESSMENT_MAX_ATTEMPTS * WORKFLOW_ASSESSMENT_DECOMPOSED_MAX_CALLS).toBe(6); // lifetime ceiling per submission
    const attemptMs = WORKFLOW_ASSESSMENT_STAGE_LIMITS.A.timeoutMs + WORKFLOW_ASSESSMENT_STAGE_LIMITS.B.timeoutMs;
    expect(attemptMs).toBeLessThanOrEqual(WORKFLOW_ASSESSMENT_MAX_TIMEOUT_MS);
    // The database lease (660 s) and the 30 s recording margin hold both stages in series.
    const migration = readFileSync('supabase/migrations/20261108120000_workflow_assessment_claim_fencing.sql', 'utf8');
    const leaseSeconds = Number(/workflow_assessment_claim_lease\(\)\s*RETURNS interval[^$]*\$\$ SELECT interval '(\d+) seconds'/.exec(migration)?.[1]);
    const marginSeconds = Number(/workflow_assessment_dispatch_margin\(\)\s*RETURNS interval[^$]*\$\$ SELECT interval '(\d+) seconds'/.exec(migration)?.[1]);
    expect(leaseSeconds).toBe(660);
    expect(marginSeconds).toBe(30);
    expect(attemptMs + 2 * marginSeconds * 1000).toBeLessThanOrEqual(leaseSeconds * 1000);
    // Fenced refusals must be final: PostgREST retries serialization_failure (40001) indefinitely, which
    // turned an expired claim into an endless retry loop in the disposable PostgREST qualification.
    expect(migration).not.toContain('serialization_failure');
    // The calls ceiling matches the ledger's three slots (A0, B0, B1).
    expect(migration).toContain("(stage = 'A' AND stage_batch = 0) OR (stage = 'B' AND stage_batch BETWEEN 0 AND 1)");
    for (const route of ['app/api/internal/workflow-assessment/route.ts', 'app/api/internal/workflow-assessment-sweep/route.ts']) {
      const maxDuration = Number(/export const maxDuration = (\d+);/.exec(readFileSync(route, 'utf8'))?.[1]);
      expect(maxDuration, route).toBe(leaseSeconds);
      expect(attemptMs + 60_000, route).toBeLessThanOrEqual(maxDuration * 1000);
    }
  });

  it('records stage A durably before stage B settles, so an attempt cut off during stage B keeps its accounting', async () => {
    const db = fencedDatabase();
    const { a } = stageOutputs(canonical());
    let releaseB!: (value: string) => void;
    const pendingB = new Promise<string>((resolve) => { releaseB = resolve; });
    fake.stageOutput = (call) => (call.stage === 'A' ? a : pendingB);
    const run = runAndRecordWorkflowAssessment(SUBMISSION_ID, claim);
    await vi.waitFor(() => expect(fake.stageCalls.map((c) => `${c.stage}${c.batch}`)).toEqual(['A0', 'B0']));
    // Stage B is in flight: its intent is durable, stage A is resolved, nothing is persisted.
    expect(outcomes(db.calls)).toEqual([['A0', 'succeeded'], ['B0', 'intent']]);
    releaseB('{not json');
    await expect(run).resolves.toEqual({ status: 'assessment_not_produced', reason: 'structured_output_invalid' });
    expect(outcomes(db.calls)).toEqual([['A0', 'succeeded'], ['B0', 'output_invalid']]);
    expect(db.assessments).toEqual([]);
  });

  it('still rejects an advisory description above the 1,200-character contract (D-6, then D-7)', async () => {
    const db = fencedDatabase();
    const x = canonical(); x.advisorySteps[0]!.description = 'x'.repeat(1201);
    useStages(x);
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim)).resolves.toEqual({ status: 'assessment_not_produced', reason: 'structured_output_invalid' });
    expect(db.assessments).toEqual([]);
  });
});
