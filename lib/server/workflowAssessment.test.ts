import { readFileSync } from 'node:fs';

import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

const dependencyMocks = vi.hoisted(() => ({
  admin: null as unknown,
  singleCall: vi.fn(),
  decomposed: vi.fn(),
}));

vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: () => dependencyMocks.admin,
}));

// The unqualified single-call task must be unreachable from the server seam.
vi.mock('@/lib/forgewing/tasks/workflowAssessment', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runForgewingWorkflowAssessment: (...args: unknown[]) => dependencyMocks.singleCall(...args),
}));
vi.mock('@/lib/forgewing/tasks/workflowAssessmentDecomposed', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runDecomposedWorkflowAssessment: (...args: unknown[]) => dependencyMocks.decomposed(...args),
}));

import {
  loadWorkflowIntakeSubmission,
  runAndRecordWorkflowAssessment,
  type WorkflowAssessmentClaimContext,
  WORKFLOW_INTAKE_READ_FUNCTION,
  WORKFLOW_ASSESSMENT_SUCCEED_FUNCTION,
} from '@/lib/server/workflowAssessment';

const SUBMISSION_ID = '11111111-1111-4111-8111-111111111111';
const claim: WorkflowAssessmentClaimContext = {
  attemptId: '22222222-2222-4222-8222-222222222222', submissionId: SUBMISSION_ID,
  claimToken: '44444444-4444-4444-8444-444444444444', leaseExpiresAt: '2099-01-01T00:00:00.000Z',
};

function intakeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SUBMISSION_ID,
    schema_version: 'workflow_intake_v1',
    workflow_description: 'Reviewing contractor invoices against rate schedules.',
    documents_involved: 'Invoices, rate schedules, approved work orders.',
    manual_checks: 'A reviewer compares billed rates to the contract rate.',
    frequency_and_volume: '40 packages each week.',
    exceptions: 'Mismatches escalate to the project manager.',
    human_decisions: 'Final approval of any payment adjustment.',
    submitted_at: '2026-08-30T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  dependencyMocks.admin = null;
  dependencyMocks.singleCall.mockReset();
  dependencyMocks.decomposed.mockReset();
  vi.unstubAllEnvs();
  vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
  vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_ENABLED', '1');
  vi.stubEnv('FORGEWING_MODEL', 'claude-sonnet-4-6');
  vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_GENERATION', 'decomposed');
});

/** Records every table and function touched so intake immutability can be asserted. */
function fakeAdmin(intake: unknown = [intakeRow()]) {
  const from = vi.fn((table: string) => { throw new Error(`no direct table access: ${table}`); });
  const rpc = vi.fn(async (name: string) => (name === WORKFLOW_INTAKE_READ_FUNCTION
    ? { data: intake, error: null }
    : { data: null, error: { message: `unexpected ${name}` } }));
  return { admin: { from, rpc } as never, from, rpc };
}

describe('workflow intake read seam', () => {
  it('reads one submission through the SECURITY DEFINER function by id', async () => {
    const { admin, rpc } = fakeAdmin();
    const loaded = await loadWorkflowIntakeSubmission(SUBMISSION_ID, admin);

    expect(rpc).toHaveBeenCalledWith(WORKFLOW_INTAKE_READ_FUNCTION, {
      submission_id: SUBMISSION_ID,
    });
    expect(loaded?.submissionId).toBe(SUBMISSION_ID);
    expect(loaded?.answers.workflowDescription).toContain('contractor invoices');
    expect(Object.keys(loaded!.answers)).toHaveLength(6);
  });

  it('returns nothing when the row is absent, mismatched, or incomplete', async () => {
    const cases: unknown[] = [
      [],
      null,
      [intakeRow({ id: '22222222-2222-4222-8222-222222222222' })],
      [intakeRow({ manual_checks: '   ' })],
      [intakeRow({ human_decisions: 42 })],
      [intakeRow({ schema_version: 5 })],
    ];
    for (const data of cases) {
      const admin = { rpc: vi.fn(async () => ({ data, error: null })) } as never;
      await expect(loadWorkflowIntakeSubmission(SUBMISSION_ID, admin)).resolves.toBeNull();
    }
  });
});

describe('workflow assessment run under a claim', () => {
  it('reports a missing submission without running any task', async () => {
    const fake = fakeAdmin([]);
    dependencyMocks.admin = fake.admin;
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim)).resolves.toEqual({ status: 'submission_not_found' });
    expect(dependencyMocks.decomposed).not.toHaveBeenCalled();
    expect(dependencyMocks.singleCall).not.toHaveBeenCalled();
  });

  it('persists nothing when the assessment is not produced', async () => {
    for (const status of [
      'assessment_disabled', 'input_invalid', 'provider_failed',
      'structured_output_invalid', 'deterministic_validation_failed',
    ] as const) {
      const fake = fakeAdmin();
      dependencyMocks.admin = fake.admin;
      dependencyMocks.decomposed.mockResolvedValueOnce({ status, reason: 'x' });
      await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim))
        .resolves.toEqual({ status: 'assessment_not_produced', reason: status });
      expect(fake.rpc.mock.calls.map(([name]) => name)).not.toContain(WORKFLOW_ASSESSMENT_SUCCEED_FUNCTION);
      expect(fake.from).not.toHaveBeenCalled();
    }
  });

  it('never reaches the unqualified single-call task, in any mode', async () => {
    for (const mode of ['decomposed', 'single_call', '']) {
      vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_GENERATION', mode);
      const fake = fakeAdmin();
      dependencyMocks.admin = fake.admin;
      dependencyMocks.decomposed.mockResolvedValueOnce({ status: 'provider_failed', reason: 'x' });
      await runAndRecordWorkflowAssessment(SUBMISSION_ID, claim);
    }
    expect(dependencyMocks.singleCall).not.toHaveBeenCalled();
    expect(dependencyMocks.decomposed).toHaveBeenCalledTimes(1);
  });

  it('reports unconfigured storage instead of throwing', async () => {
    await expect(runAndRecordWorkflowAssessment(SUBMISSION_ID, claim))
      .resolves.toEqual({ status: 'not_configured' });
  });

  it('takes only the submission and its claim, and honors no dependency overrides', async () => {
    expectTypeOf(runAndRecordWorkflowAssessment)
      .parameters.toEqualTypeOf<[submissionId: string, attempt: WorkflowAssessmentClaimContext]>();

    const fake = fakeAdmin();
    dependencyMocks.admin = fake.admin;
    dependencyMocks.decomposed.mockResolvedValue({ status: 'provider_failed', reason: 'x' });
    const injectedAdmin = { from: vi.fn(), rpc: vi.fn() };
    const injectedRun = vi.fn();
    const widened = runAndRecordWorkflowAssessment as unknown as (
      submissionId: string, attempt: WorkflowAssessmentClaimContext, overrides: unknown,
    ) => ReturnType<typeof runAndRecordWorkflowAssessment>;

    await widened(SUBMISSION_ID, claim, { admin: injectedAdmin, run: injectedRun });

    expect(injectedAdmin.from).not.toHaveBeenCalled();
    expect(injectedAdmin.rpc).not.toHaveBeenCalled();
    expect(injectedRun).not.toHaveBeenCalled();
    expect(fake.rpc).toHaveBeenCalled();
    expect(dependencyMocks.decomposed).toHaveBeenCalledOnce();
  });
});

describe('workflow assessment boundaries', () => {
  it('never writes canonical, Validator, or Project Truth state', () => {
    // The intake read now lives in a neutral module so the review read seam can
    // share it without importing this guarded one. Both files are checked, so
    // relocating the code did not relocate the property out of the test.
    const sources = [
      'lib/server/workflowAssessment.ts',
      'lib/server/workflowIntakeRead.ts',
    ].map((file) => readFileSync(file, 'utf8'));

    for (const source of sources) {
      for (const forbidden of [
        'lib/canonical', 'lib/validator', 'lib/projectFacts', 'lib/truthQuery',
        'lib/effectiveFacts', 'CanonicalFact', 'VerifiedField',
      ]) {
        expect(source).not.toContain(forbidden);
      }
      // The intake table is only ever reached through the read-only RPC seam.
      expect(source).not.toContain("from('workflow_intake_submissions')");
    }

    expect(sources.join(' ')).toContain(WORKFLOW_INTAKE_READ_FUNCTION);
    // Assessments, provider calls and attempts are written only through the
    // claim-fenced RPCs: no direct table write and no single-call task remain.
    expect(sources[0]).not.toMatch(/\.from\([^)]*\)\s*\.insert/);
    expect(sources[0]).not.toContain('runForgewingWorkflowAssessment');
  });

  it('exposes no anonymous read path for assessments', () => {
    const route = readFileSync('app/api/internal/workflow-assessment/route.ts', 'utf8');
    // No GET handler exists, and the POST trigger is secret-gated.
    expect(route).not.toMatch(/export\s+async\s+function\s+GET/);
    expect(route).toContain('timingSafeEqual');
    expect(route).toContain('CRON_SECRET');
    expect(route).toContain('unauthorized');
    // Only a submission id is accepted; prose is never taken from the caller.
    expect(route).toContain('submissionId');
    expect(route).not.toContain('workflowDescription');
  });

  it('keeps assessment storage denied to anon and authenticated', () => {
    const migration = readFileSync(
      'supabase/migrations/20260830160000_workflow_assessments.sql', 'utf8');
    expect(migration).toContain('ENABLE ROW LEVEL SECURITY');
    expect(migration).toMatch(
      /REVOKE ALL ON TABLE "public"\."workflow_assessments" FROM "anon", "authenticated"/);
    // Append-only: no UPDATE or DELETE grant, plus a trigger that refuses both.
    expect(migration).not.toMatch(/GRANT[^;]*UPDATE[^;]*workflow_assessments/);
    expect(migration).toContain('BEFORE UPDATE OR DELETE ON "public"."workflow_assessments"');
    // The read seam must not relax the intake table's own grants.
    expect(migration).not.toMatch(/GRANT[^;]*ON TABLE "public"\."workflow_intake_submissions"/);
    expect(migration).toContain('GRANT EXECUTE ON FUNCTION "public"."read_workflow_intake_submission"("uuid")');
  });
});
