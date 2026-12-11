import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

// The recovery route is operator-invoked and unscheduled. These checks pin its
// authentication and input bounds: no sweep runs without the exact server
// secret, and an operator body cannot widen the batch past the module bound.

vi.mock('@/lib/validator/validationDownstreamRecovery', () => ({
  recoverValidationDownstream: vi.fn().mockResolvedValue({ attempted: [] }),
}));

import { recoverValidationDownstream } from '@/lib/validator/validationDownstreamRecovery';
import { GET, POST } from '@/app/api/internal/validation-downstream-recovery/route';

const SECRET = 'test-recovery-secret';
const URL = 'http://localhost/api/internal/validation-downstream-recovery';
const RUN_ID = '11111111-2222-4333-8444-555555555555';
const recover = vi.mocked(recoverValidationDownstream);

function post(body: string | null, authorization: string | null = `Bearer ${SECRET}`): Request {
  const headers: Record<string, string> = {};
  if (authorization !== null) headers.authorization = authorization;
  return new Request(URL, { method: 'POST', headers, body });
}

describe('validation downstream recovery route', () => {
  const previousSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    process.env.CRON_SECRET = SECRET;
    recover.mockClear();
    recover.mockResolvedValue({ attempted: [] });
  });

  afterEach(() => {
    if (previousSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previousSecret;
  });

  it('refuses to run when no server secret is configured', async () => {
    delete process.env.CRON_SECRET;
    const response = await POST(post(null, 'Bearer '));
    assert.equal(response.status, 503);
    assert.equal(recover.mock.calls.length, 0);
  });

  it('rejects a missing or wrong bearer token without running a sweep', async () => {
    for (const authorization of [null, 'Bearer wrong', `Bearer ${SECRET}x`, SECRET]) {
      const response = await POST(post(null, authorization));
      assert.equal(response.status, 401);
    }
    const getResponse = await GET(new Request(URL, { headers: { authorization: 'Bearer wrong' } }));
    assert.equal(getResponse.status, 401);
    assert.equal(recover.mock.calls.length, 0);
  });

  it('rejects bodies outside the documented bounds', async () => {
    for (const body of [
      '{not json',
      '[]',
      JSON.stringify({ limit: 0 }),
      JSON.stringify({ limit: 51 }),
      JSON.stringify({ limit: 2.5 }),
      JSON.stringify({ runId: 'not-a-uuid' }),
      JSON.stringify({ dryRun: 'yes' }),
    ]) {
      const response = await POST(post(body));
      assert.equal(response.status, 400, body);
    }
    assert.equal(recover.mock.calls.length, 0);
  });

  it('passes a bounded, targeted dry run through unchanged', async () => {
    recover.mockResolvedValue({
      attempted: [{ runId: RUN_ID, projectId: 'project-1', status: 'eligible' }],
    });
    const response = await POST(post(JSON.stringify({ runId: RUN_ID, limit: 3, dryRun: true })));
    assert.equal(response.status, 200);
    assert.deepEqual(recover.mock.calls[0]?.[0], { runId: RUN_ID, limit: 3, dryRun: true });
    const json = await response.json();
    assert.equal(json.ok, true);
    assert.equal(json.attempted, 1);
  });

  it('uses the default batch for an authorized GET and reports failed entries', async () => {
    recover.mockResolvedValue({
      attempted: [
        { runId: RUN_ID, projectId: 'project-1', status: 'failed', errors: ['boom'] },
        { runId: 'other', projectId: 'project-2', status: 'skipped', reason: 'busy' },
      ],
    });
    const response = await GET(new Request(URL, { headers: { authorization: `Bearer ${SECRET}` } }));
    assert.deepEqual(recover.mock.calls[0]?.[0], {});
    const json = await response.json();
    assert.equal(json.ok, false);
    assert.equal(json.failed, 1);
  });

  it('returns 503 without detail when the sweep throws', async () => {
    recover.mockRejectedValue(new Error('database unavailable'));
    const response = await POST(post(null));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { ok: false, error: 'recovery_failed' });
  });
});
