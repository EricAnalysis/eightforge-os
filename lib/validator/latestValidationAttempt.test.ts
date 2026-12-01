import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import {
  STALLED_VALIDATION_ATTEMPT_MS,
  latestValidationAttemptBlocksRevalidate,
  latestValidationAttemptNeedsAttention,
  resolveLatestValidationAttempt,
  resolveValidationCurrency,
  validationAttemptFailureRecord,
  type LatestValidationAttemptRun,
} from '@/lib/validator/latestValidationAttempt';
import { ValidationInputsChangedError } from '@/lib/validator/validationInputsFence';

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const run = (overrides: Partial<LatestValidationAttemptRun>): LatestValidationAttemptRun => ({
  id: 'run-2', status: 'complete', run_at: '2026-12-01T11:59:00.000Z', completed_at: '2026-12-01T11:59:30.000Z', ...overrides,
});

describe('latest validation attempt (founder decision 2026-12-01)', () => {
  it('A: a completed latest run is the current view; nothing extra is shown', () => {
    const state = resolveLatestValidationAttempt(run({}), null, NOW);
    assert.deepEqual(state, { kind: 'complete', runId: 'run-2' });
    assert.equal(latestValidationAttemptNeedsAttention(state), false);
    assert.equal(latestValidationAttemptBlocksRevalidate(state), false);
  });

  it('B: a refused latest run is shown as refused, with its recorded cause and the supported action', () => {
    const state = resolveLatestValidationAttempt(run({ status: 'failed' }), { reason_code: 'inputs_changed', reason: null }, NOW);
    assert.equal(state.kind, 'refused');
    assert.ok(latestValidationAttemptNeedsAttention(state));
    if (state.kind !== 'refused') return;
    assert.equal(state.headline, 'Latest validation attempt was refused');
    assert.match(state.reason, /changed while this validation was running/);
    assert.match(state.reason, /nothing was published/);
    assert.match(state.guidance, /reruns automatically/);
    assert.equal(state.endedAt, '2026-12-01T11:59:30.000Z');
    assert.equal(latestValidationAttemptBlocksRevalidate(state), false);
  });

  it('C: a failed latest run shows its actual error and retry guidance', () => {
    const state = resolveLatestValidationAttempt(run({ status: 'failed' }),
      { reason_code: 'processing_error', reason: 'Failed to persist validation evidence for finding f-1: timeout' }, NOW);
    assert.equal(state.kind, 'failed');
    if (state.kind !== 'failed') return;
    assert.equal(state.reason, 'Validation stopped with an error: Failed to persist validation evidence for finding f-1: timeout');
    assert.match(state.guidance, /^Revalidate the project/);
  });

  it('C: a failed admitted run without a server record falls back to its terminal reason; an unknown one says so', () => {
    const leased = resolveLatestValidationAttempt(run({ status: 'failed', terminal_reason: 'lease_expired' }), null, NOW);
    assert.equal(leased.kind, 'failed');
    if (leased.kind === 'failed') assert.match(leased.reason, /lease expired/);
    const unknown = resolveLatestValidationAttempt(run({ status: 'failed' }), null, NOW);
    assert.equal(unknown.kind, 'failed');
    if (unknown.kind === 'failed') assert.equal(unknown.reason, 'No reason was recorded for this attempt.');
  });

  it('D: after recovery the newest completed run is the current view again', () => {
    assert.equal(resolveLatestValidationAttempt(run({ id: 'run-3' }), null, NOW).kind, 'complete');
  });

  it('a running attempt blocks Revalidate; a stalled one (worker gone) does not and is explained', () => {
    const running = resolveLatestValidationAttempt(run({ status: 'running', completed_at: null }), null, NOW);
    assert.equal(running.kind, 'in_progress');
    assert.equal(latestValidationAttemptBlocksRevalidate(running), true);
    const old = new Date(NOW - STALLED_VALIDATION_ATTEMPT_MS - 1).toISOString();
    const stalled = resolveLatestValidationAttempt(run({ status: 'running', run_at: old, completed_at: null }), null, NOW);
    assert.equal(stalled.kind, 'stalled');
    assert.equal(latestValidationAttemptBlocksRevalidate(stalled), false);
    assert.ok(latestValidationAttemptNeedsAttention(stalled));
    const pendingAtLimit = resolveLatestValidationAttempt(
      run({ status: 'pending', run_at: new Date(NOW - STALLED_VALIDATION_ATTEMPT_MS).toISOString(), completed_at: null }), null, NOW);
    assert.equal(pendingAtLimit.kind, 'in_progress');
  });

  it('no run: nothing to show', () => {
    assert.deepEqual(resolveLatestValidationAttempt(null, null, NOW), { kind: 'none' });
  });

  it('the server record classifies fence refusals by code and other errors as processing errors', () => {
    assert.deepEqual(validationAttemptFailureRecord(new ValidationInputsChangedError('inputs_changed', 'p')),
      { reason_code: 'inputs_changed', reason: null });
    assert.deepEqual(validationAttemptFailureRecord(new ValidationInputsChangedError('inputs_unfenced', 'p')),
      { reason_code: 'inputs_unfenced', reason: null });
    assert.deepEqual(validationAttemptFailureRecord(new Error('boom')), { reason_code: 'processing_error', reason: 'boom' });
    const long = validationAttemptFailureRecord(new Error('x'.repeat(400)));
    assert.equal(long.reason?.length, 300);
    assert.ok(long.reason?.endsWith('...'));
  });
});

describe('C-3: validation currency (inputs revision)', () => {
  it('is current only when the last completed run read the project revision', () => {
    assert.deepEqual(resolveValidationCurrency(4, { inputs_authority_revision: 4 }), { kind: 'current' });
  });
  it('says revalidation is needed when a correction moved the revision after the last completed run', () => {
    const state = resolveValidationCurrency(5, { inputs_authority_revision: 4 });
    assert.equal(state.kind, 'inputs_changed');
    if (state.kind === 'inputs_changed') {
      assert.match(state.headline, /Revalidation needed/);
      assert.match(state.detail, /does not include it yet/);
      assert.match(state.detail, /Revalidate Project/);
    }
  });
  it('treats an unbound legacy run as not shown to be current', () => {
    assert.equal(resolveValidationCurrency(5, { inputs_authority_revision: null }).kind, 'unbound');
  });
  it('makes no claim without a revision or a completed run', () => {
    assert.equal(resolveValidationCurrency(null, { inputs_authority_revision: 3 }).kind, 'unknown');
    assert.equal(resolveValidationCurrency(3, null).kind, 'no_completed_run');
  });
});
