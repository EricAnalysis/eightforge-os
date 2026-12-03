import assert from 'node:assert/strict';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { triggerProjectValidationMock } = vi.hoisted(() => ({
  triggerProjectValidationMock: vi.fn(),
}));

vi.mock('@/lib/validator/triggerProjectValidation', () => ({
  retainPrecedenceValidation: vi.fn(),
  triggerProjectValidation: triggerProjectValidationMock,
}));

import {
  requestDecisionFeedbackRevalidation,
  requestDecisionStatusRevalidation,
  requestDocumentPrecedenceRevalidation,
  requestFactOverrideRevalidation,
  requestManualRateLinkRevalidation,
} from '@/lib/validator/revalidationRequests';

describe('revalidation requests', () => {
  afterEach(() => {
    triggerProjectValidationMock.mockReset();
  });

  it('triggers a validator rerun when a decision is resolved', async () => {
    triggerProjectValidationMock.mockResolvedValue({
      status: 'triggered',
      mode: 'sync',
      inputsSnapshotHash: 'abc',
    });

    const result = await requestDecisionStatusRevalidation({
      projectId: 'project-1',
      actorId: 'user-1',
      newStatus: 'resolved',
      decisionId: 'decision-1',
    });

    expect(triggerProjectValidationMock).toHaveBeenCalledWith('project-1', 'manual', 'user-1', {
      triggerEntity: { trigger_entity_type: 'decision', trigger_entity_id: 'decision-1' },
    });
    assert.deepEqual(result, {
      status: 'triggered',
      mode: 'sync',
      inputsSnapshotHash: 'abc',
    });
  });

  it('does not rerun validation for non-terminal decision status changes', async () => {
    const result = await requestDecisionStatusRevalidation({
      projectId: 'project-1',
      actorId: 'user-1',
      newStatus: 'in_review',
      decisionId: 'decision-1',
    });

    expect(triggerProjectValidationMock).not.toHaveBeenCalled();
    assert.equal(result, null);
  });

  it('triggers a validator rerun for decision feedback corrections and confirmations', async () => {
    triggerProjectValidationMock.mockResolvedValue({
      status: 'triggered',
      mode: 'background',
      inputsSnapshotHash: 'feedback-hash',
    });

    const result = await requestDecisionFeedbackRevalidation({
      projectId: 'project-1',
      actorId: 'user-2',
      feedbackType: 'override',
    });

    expect(triggerProjectValidationMock).toHaveBeenCalledWith('project-1', 'review_corrected', 'user-2');
    assert.equal(result?.status, 'triggered');
  });

  it('maps flagged review feedback to the review_flagged trigger source', async () => {
    triggerProjectValidationMock.mockResolvedValue({
      status: 'triggered',
      mode: 'sync',
      inputsSnapshotHash: 'feedback-flagged',
    });

    await requestDecisionFeedbackRevalidation({
      projectId: 'project-1',
      actorId: 'user-2',
      feedbackType: 'incorrect',
    });

    expect(triggerProjectValidationMock).toHaveBeenCalledWith('project-1', 'review_flagged', 'user-2');
  });

  it('triggers a validator rerun after a fact override is applied', async () => {
    triggerProjectValidationMock.mockResolvedValue({
      status: 'triggered',
      mode: 'sync',
      inputsSnapshotHash: 'override-hash',
    });

    await requestFactOverrideRevalidation({
      projectId: 'project-1',
      actorId: 'user-3',
      factId: 'fact-1',
    });

    expect(triggerProjectValidationMock).toHaveBeenCalledWith('project-1', 'override_applied', 'user-3', {
      triggerEntity: { trigger_entity_type: 'fact', trigger_entity_id: 'fact-1' },
    });
  });

  it('triggers a validator rerun after document precedence changes', async () => {
    triggerProjectValidationMock.mockResolvedValue({
      status: 'triggered',
      mode: 'sync',
      inputsSnapshotHash: 'precedence-hash',
    });

    await requestDocumentPrecedenceRevalidation({
      projectId: 'project-1',
      actorId: 'user-4',
    });

    expect(triggerProjectValidationMock).toHaveBeenCalledWith('project-1', 'relationship_change', 'user-4', {
      admitPrecedenceRun: true,
    });
  });

  it('triggers a validator rerun after a manual rate link is confirmed', async () => {
    triggerProjectValidationMock.mockResolvedValue({
      status: 'triggered',
      mode: 'sync',
      inputsSnapshotHash: 'manual-rate-link-hash',
    });

    const result = await requestManualRateLinkRevalidation({
      projectId: 'project-1',
      actorId: 'user-5',
      linkId: 'link-1',
    });

    expect(triggerProjectValidationMock).toHaveBeenCalledWith('project-1', 'relationship_change', 'user-5', {
      triggerEntity: { trigger_entity_type: 'invoice_line_rate_link', trigger_entity_id: 'link-1' },
    });
    assert.equal(result?.status, 'triggered');
  });

  it('does not rerun validation when no project id is available for a manual rate link', async () => {
    const result = await requestManualRateLinkRevalidation({
      projectId: null,
      actorId: 'user-5',
      linkId: 'link-1',
    });

    expect(triggerProjectValidationMock).not.toHaveBeenCalled();
    assert.equal(result, null);
  });
});

describe('C-3: correction revalidation is retained and a non-start is reported', () => {
  afterEach(() => {
    triggerProjectValidationMock.mockReset();
    vi.restoreAllMocks();
  });

  it('retains the fact-correction request in the request lifecycle and returns its result', async () => {
    const { retainPrecedenceValidation } = await import('@/lib/validator/triggerProjectValidation');
    vi.mocked(retainPrecedenceValidation).mockClear();
    triggerProjectValidationMock.mockResolvedValue({ status: 'triggered', mode: 'sync', inputsSnapshotHash: 'h' });
    const result = await requestFactOverrideRevalidation({ projectId: 'project-1', actorId: 'user-1', factId: 'override-1' });
    expect(vi.mocked(retainPrecedenceValidation)).toHaveBeenCalledTimes(1);
    assert.deepEqual(result, { status: 'triggered', mode: 'sync', inputsSnapshotHash: 'h' });
  });

  it('logs a correction revalidation that was skipped (another run in flight) instead of dropping it silently', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    triggerProjectValidationMock.mockResolvedValue({ status: 'skipped', reason: 'in_flight' });
    const result = await requestFactOverrideRevalidation({ projectId: 'project-1', factId: 'override-1' });
    assert.deepEqual(result, { status: 'skipped', reason: 'in_flight' });
    expect(warn).toHaveBeenCalledWith('[revalidationRequests] revalidation did not start',
      expect.objectContaining({ kind: 'fact_correction', projectId: 'project-1', status: 'skipped', reason: 'in_flight' }));
  });

  it('retains the manual rate-link request too', async () => {
    const { retainPrecedenceValidation } = await import('@/lib/validator/triggerProjectValidation');
    vi.mocked(retainPrecedenceValidation).mockClear();
    triggerProjectValidationMock.mockResolvedValue({ status: 'failed', error: 'boom' });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await requestManualRateLinkRevalidation({ projectId: 'project-1', linkId: 'link-1' });
    expect(vi.mocked(retainPrecedenceValidation)).toHaveBeenCalledTimes(1);
    assert.deepEqual(result, { status: 'failed', error: 'boom' });
  });
});
