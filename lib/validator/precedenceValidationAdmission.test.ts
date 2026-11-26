import { beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  read: vi.fn(),
  admit: vi.fn(),
  persist: vi.fn(),
  fail: vi.fn(),
  note: vi.fn(),
  input: {
    allFacts: [] as Array<{ id: string; key: string; value: string }>,
    transactionData: null,
    mobileTickets: [],
    loadTickets: [],
    invoices: [],
    invoiceLines: [],
    factLookups: { rateScheduleItems: [] },
    ruleStateByRuleId: new Map(),
  },
}));

vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: () => ({ from: fixture.read, rpc: fixture.admit }),
}));
vi.mock('@/lib/validator/projectValidator', () => ({
  loadValidatorSourceSnapshot: async () => ({
    documents: [], documentRelationships: [], precedenceFamilies: [],
    validationPhase: 'contract_setup', project: { organization_id: 'org' },
    mobileTickets: [], loadTickets: [],
  }),
  buildValidatorInputFromSourceSnapshot: () => fixture.input,
  executeProjectValidation: () => ({ input: fixture.input, result: {} }),
}));
vi.mock('@/lib/server/activity/logActivityEvent', () => ({ logActivityEvent: fixture.note }));
vi.mock('@/lib/validator/persistValidationRun', () => ({
  RULE_VERSION: 'test',
  persistValidationRun: fixture.persist,
  markValidationRunFailed: vi.fn(),
  failAdmittedValidationRun: fixture.fail,
}));
vi.mock('@/lib/validator/validatorFreshnessAudit', () => ({ reportValidatorFreshnessShadow: async () => undefined }));
vi.mock('@/lib/canonical/publication/publishProjectTruthShadow', () => ({ scheduleCanonicalProjectTruthShadowPublication: vi.fn() }));
vi.mock('@/lib/canonical/comparison/authorityComparisonFlag', () => ({ readCanonicalAuthorityComparisonEnabled: () => false }));

import { requestDocumentPrecedenceRevalidation } from '@/lib/validator/revalidationRequests';

beforeEach(() => {
  vi.resetAllMocks();
  fixture.input.allFacts = [];
});

it('authorizes only the admitted dispatcher and retries a failed dispatch without a second successful run', async () => {
  let releaseReads!: () => void;
  let reads = 0;
  const bothReading = new Promise<void>((resolve) => { releaseReads = resolve; });
  let pending = false;
  let completed: string | null = null;
  type AdmissionRecord = { inputHash: string; runId: string };
  const admissions: AdmissionRecord[] = [];
  fixture.read.mockImplementation(() => ({
    update: (values: { status: string }) => {
      expect(values).toEqual({ status: 'running' });
      const update = {
        eq: () => update,
        select: () => ({ maybeSingle: async () => ({ data: { id: 'admitted' }, error: null }) }),
      };
      return update;
    },
    select: (fields: string) => fields === 'id'
      ? { eq: () => ({ in: () => ({ gte: () => ({ limit: async () => ({ data: [], error: null }) }) }) }) }
      : { eq: () => ({ eq: () => ({ order: () => ({ limit: () => ({
          maybeSingle: async () => {
            const last = completed;
            if (++reads === 2) releaseReads();
            await bothReading;
            return { data: last ? { inputs_snapshot_hash: last } : null, error: null };
          },
        }) }) }) }) },
  }));
  fixture.admit.mockImplementation(async (name, args) => {
    // V1-R1: the dispatcher claims its reservation and receives a lease token.
    if (name === 'claim_precedence_validation_run') return { data: 'lease-' + args.p_run_id, error: null };
    expect(name).toBe('admit_document_precedence_validation');
    if (pending) return { data: { status: 'in_flight' }, error: null };
    pending = true;
    const runId = 'run-' + (admissions.length + 1);
    admissions.push({ inputHash: args.p_inputs_snapshot_hash, runId });
    return { data: { status: 'admitted', run_id: runId }, error: null };
  });
  fixture.fail.mockImplementation(async () => { pending = false; });
  fixture.persist.mockRejectedValueOnce(new Error('synthetic transient dispatch failure'));
  fixture.persist.mockImplementation(async (...args) => {
    completed = args[4];
    pending = false;
    return { runId: args[7], effectiveResult: {}, persistedFindings: [] };
  });

  const request = () => requestDocumentPrecedenceRevalidation({ projectId: 'project' });
  const outcomes = await Promise.all([request(), request()]);
  expect(outcomes.map((result) => result?.status).sort()).toEqual(['failed', 'skipped']);
  expect(fixture.persist).toHaveBeenCalledTimes(1);
  expect(fixture.fail).toHaveBeenCalledWith('project', 'run-1', 'lease-run-1');
  expect(fixture.note).not.toHaveBeenCalled();

  expect(await request()).toMatchObject({ status: 'triggered' });
  expect(await request()).toMatchObject({ status: 'skipped', reason: 'unchanged' });
  expect(admissions[0].inputHash).toBe(admissions[1].inputHash);
  expect(fixture.persist.mock.calls[1][7]).toBe('run-2');
  expect(fixture.persist.mock.calls[1][8]).toBe('lease-run-2');

  fixture.input.allFacts = [{ id: 'fact', key: 'nte_amount', value: '61700' }];
  expect(await request()).toMatchObject({ status: 'triggered' });
  expect(admissions[2].inputHash).not.toBe(admissions[1].inputHash);
});

it('does no work and ends only its own reservation when the claim is refused (V1-R1)', async () => {
  fixture.read.mockImplementation(() => ({
    select: (fields: string) => fields === 'id'
      ? { eq: () => ({ in: () => ({ gte: () => ({ limit: async () => ({ data: [], error: null }) }) }) }) }
      : { eq: () => ({ eq: () => ({ order: () => ({ limit: () => ({
          maybeSingle: async () => ({ data: null, error: null }) }) }) }) }) },
  }));
  fixture.admit.mockImplementation(async (name) => name === 'claim_precedence_validation_run'
    ? { data: null, error: null }
    : { data: { status: 'admitted', run_id: 'run-superseded' }, error: null });
  expect(await requestDocumentPrecedenceRevalidation({ projectId: 'project' })).toMatchObject({ status: 'failed' });
  expect(fixture.persist).not.toHaveBeenCalled();
  expect(fixture.fail).toHaveBeenCalledWith('project', 'run-superseded', null);
});

it('a worker that loses ownership mid-run reports failure and fabricates no completion (V1-R1)', async () => {
  fixture.read.mockImplementation(() => ({
    select: (fields: string) => fields === 'id'
      ? { eq: () => ({ in: () => ({ gte: () => ({ limit: async () => ({ data: [], error: null }) }) }) }) }
      : { eq: () => ({ eq: () => ({ order: () => ({ limit: () => ({
          maybeSingle: async () => ({ data: null, error: null }) }) }) }) }) },
  }));
  fixture.admit.mockImplementation(async (name) => name === 'claim_precedence_validation_run'
    ? { data: 'lease-owned', error: null }
    : { data: { status: 'admitted', run_id: 'run-owned' }, error: null });
  fixture.persist.mockRejectedValueOnce(Object.assign(new Error('Validation run run-owned is no longer owned by this worker (completion)'),
    { name: 'ValidationOwnershipLostError' }));
  expect(await requestDocumentPrecedenceRevalidation({ projectId: 'project' })).toMatchObject({ status: 'failed' });
  expect(fixture.persist.mock.calls[0][7]).toBe('run-owned');
  expect(fixture.persist.mock.calls[0][8]).toBe('lease-owned');
  expect(fixture.fail).toHaveBeenCalledWith('project', 'run-owned', 'lease-owned');
});
