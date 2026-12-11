import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  runValidation: vi.fn(),
  persist: vi.fn(),
  start: vi.fn(),
  failStarted: vi.fn(),
}));

vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/lib/validator/validatorFreshnessAudit', () => ({ reportValidatorFreshnessShadow: vi.fn(async () => undefined) }));
vi.mock('@/lib/validator/projectValidator', () => ({ runProjectValidation: mocks.runValidation }));
vi.mock('@/lib/validator/persistValidationRun', () => ({
  persistValidationRun: mocks.persist,
  startValidationRun: mocks.start,
  failStartedValidationRun: mocks.failStarted,
}));
vi.mock('@/lib/canonical/publication/publishProjectTruthShadow', () => ({
  scheduleCanonicalProjectTruthShadowPublication: vi.fn(),
}));

import { runValidationFlow } from '@/lib/validator/triggerProjectValidation';
import {
  VALIDATION_INPUT_FENCE_MAX_EXECUTIONS,
  VALIDATION_REQUEST_EXECUTION_BUDGET_MS,
  ValidationInputsUnsettledError,
  ValidationPublicationRefusedError,
} from '@/lib/validator/validationPublication';

const PARAMS = { projectId: 'project-1', source: 'manual' as const, inputsSnapshotHash: 'hash' };

function started(index: number) {
  return {
    runId: `run-${index}`,
    organizationId: 'org-1',
    binding: {
      inputsReadAt: `2026-12-11T00:00:0${index}.000Z`,
      inputsAuthorityRevision: index,
      inputsPublicationRunId: null,
      leaseToken: `lease-${index}`,
      leaseExpiresAt: '2026-12-11T00:15:00.000Z',
    },
  };
}

const PUBLISHED = {
  runId: 'run-published',
  effectiveResult: { status: 'VALIDATED', findings: [] },
  persistedFindings: [],
  publication: { status: 'published', downstream: { status: 'complete', errors: [] } },
};

describe('authority-input fence: bounded re-execution (20261211120000)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    let index = 0;
    mocks.start.mockImplementation(async () => started(++index));
    mocks.runValidation.mockResolvedValue({
      result: { status: 'VALIDATED', findings: [] },
      input: { project: { id: 'project-1' } },
    });
  });

  it('binds before reading inputs, and publishes under that binding', async () => {
    const order: string[] = [];
    mocks.start.mockImplementation(async () => { order.push('start'); return started(1); });
    mocks.runValidation.mockImplementation(async () => {
      order.push('read');
      return { result: { status: 'VALIDATED', findings: [] }, input: { project: { id: 'project-1' } } };
    });
    mocks.persist.mockImplementation(async () => { order.push('publish'); return PUBLISHED; });

    await runValidationFlow(PARAMS);

    expect(order).toEqual(['start', 'read', 'publish']);
    expect(mocks.start).toHaveBeenCalledWith({
      projectId: 'project-1', triggerSource: 'manual', triggeredByUserId: undefined, inputsSnapshotHash: 'hash',
    });
    expect(mocks.persist.mock.calls[0]![7]).toEqual({ started: started(1) });
  });

  it('executes again from a fresh binding when an input changed during execution', async () => {
    mocks.persist
      .mockRejectedValueOnce(new ValidationPublicationRefusedError('refused_inputs_changed', 'run-1', null, true))
      .mockResolvedValueOnce(PUBLISHED);

    const flow = await runValidationFlow(PARAMS);

    expect(flow.downstreamStatus).toBe('complete');
    expect(mocks.start).toHaveBeenCalledTimes(2);
    expect(mocks.runValidation).toHaveBeenCalledTimes(2);
    expect(mocks.persist.mock.calls[1]![7]).toEqual({ started: started(2) });
  });

  function refuseEveryExecution() {
    mocks.persist.mockImplementation(async (_project: string, _result: unknown, _source: unknown, _user: unknown,
      _hash: unknown, _entity: unknown, _metadata: unknown, publication: { started: { runId: string } }) => {
      throw new ValidationPublicationRefusedError('refused_inputs_changed', publication.started.runId, null, true);
    });
  }

  it('stops after exactly three executions with an operator-facing outcome', async () => {
    refuseEveryExecution();

    const error = await runValidationFlow(PARAMS).catch((caught: unknown) => caught);

    expect(VALIDATION_INPUT_FENCE_MAX_EXECUTIONS).toBe(3);
    expect(error).toBeInstanceOf(ValidationInputsUnsettledError);
    expect(error).toMatchObject({
      code: 'VALIDATION_INPUTS_CHANGING',
      stoppedBy: 'executions_exhausted',
      refusedRunIds: ['run-1', 'run-2', 'run-3'],
      lastRefusal: { reason: 'refused_inputs_changed', runId: 'run-3' },
    });
    expect((error as Error).message).toMatch(/previously published validation results, findings and status are unchanged/);
    expect((error as Error).message).toMatch(/Run validation again once/);
    expect(mocks.start).toHaveBeenCalledTimes(3);
    expect(mocks.runValidation).toHaveBeenCalledTimes(3);
    expect(mocks.persist).toHaveBeenCalledTimes(3);
  });

  it('does not start an execution that would not fit the request budget', async () => {
    refuseEveryExecution();
    // Each execution takes 45% of the budget: after the first (45%), a second
    // fits (90%); after the second, a third would end at 135%, so it never starts.
    let clock = 0;
    const executionMs = Math.ceil(VALIDATION_REQUEST_EXECUTION_BUDGET_MS * 0.45);
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    mocks.runValidation.mockImplementation(async () => {
      clock += executionMs;
      return { result: { status: 'VALIDATED', findings: [] }, input: { project: { id: 'project-1' } } };
    });

    try {
      await expect(runValidationFlow(PARAMS)).rejects.toMatchObject({
        code: 'VALIDATION_INPUTS_CHANGING',
        stoppedBy: 'deadline_reached',
        refusedRunIds: ['run-1', 'run-2'],
      });
      expect(mocks.start).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it('a single long execution ends the request without another attempt', async () => {
    refuseEveryExecution();
    let clock = 0;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    mocks.runValidation.mockImplementation(async () => {
      clock += VALIDATION_REQUEST_EXECUTION_BUDGET_MS * 0.6;
      return { result: { status: 'VALIDATED', findings: [] }, input: { project: { id: 'project-1' } } };
    });

    try {
      await expect(runValidationFlow(PARAMS)).rejects.toMatchObject({ stoppedBy: 'deadline_reached', refusedRunIds: ['run-1'] });
      expect(mocks.start).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
  });

  it.each([
    ['another publication committed, no input changed', new ValidationPublicationRefusedError('refused_inputs_changed', 'run-1', 'run-0', false)],
    ['superseded', new ValidationPublicationRefusedError('refused_superseded', 'run-1', 'run-0')],
    ['lease expired', new ValidationPublicationRefusedError('refused_lease_expired', 'run-1')],
    ['stale read exhausted', new ValidationPublicationRefusedError('stale_read_exhausted', 'run-1')],
    ['the publisher refuses the caller (42501)', Object.assign(new Error('validation_run_actor_not_in_organization'), { code: '42501' })],
    ['an ordinary failure', new Error('boom')],
  ])('does not execute again when %s', async (_label, error) => {
    mocks.persist.mockRejectedValueOnce(error);

    await expect(runValidationFlow(PARAMS)).rejects.toBe(error);
    expect(mocks.start).toHaveBeenCalledTimes(1);
  });

  it('does not execute when binding is refused for the organization (42501)', async () => {
    const denied = Object.assign(new Error('validation_project_organization_mismatch'), { code: '42501' });
    mocks.start.mockRejectedValueOnce(denied);

    await expect(runValidationFlow(PARAMS)).rejects.toBe(denied);
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.runValidation).not.toHaveBeenCalled();
    expect(mocks.persist).not.toHaveBeenCalled();
  });

  it('fails the started run when reading its inputs fails', async () => {
    const failure = new Error('input read failed');
    mocks.runValidation.mockRejectedValueOnce(failure);

    await expect(runValidationFlow(PARAMS)).rejects.toBe(failure);
    expect(mocks.failStarted).toHaveBeenCalledWith('run-1');
    expect(mocks.persist).not.toHaveBeenCalled();
  });
});
