import { afterEach, describe, expect, it, vi } from 'vitest';

const { getActorContextMock, submitMock } = vi.hoisted(() => ({
  getActorContextMock: vi.fn(),
  submitMock: vi.fn(),
}));
vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: getActorContextMock }));
vi.mock('@/lib/server/operatorImprovementRequests', () => ({ submitOperatorImprovementRequest: submitMock }));

import { NextRequest } from 'next/server';

import { POST } from '@/app/api/projects/[id]/improvements/route';

const ORG = '22222222-2222-4222-8222-222222222222';
const ACTOR = '33333333-3333-4333-8333-333333333333';
const PROJECT = '44444444-4444-4444-8444-444444444444';
const KEY = '55555555-5555-4555-8555-555555555555';
const REQUEST = '66666666-6666-4666-8666-666666666666';
const SUBMISSION = '77777777-7777-4777-8777-777777777777';

function post(body: unknown) {
  return new NextRequest('https://example.test/api/projects/' + PROJECT + '/improvements', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
const params = Promise.resolve({ id: PROJECT });
const okBody = { statement: 'Page 10 rate looks wrong.', requestKind: 'defect', idempotencyKey: KEY, confirmed: true };

afterEach(() => {
  getActorContextMock.mockReset();
  submitMock.mockReset();
});

function asOwner() {
  getActorContextMock.mockResolvedValue({ ok: true, actor: { organizationId: ORG, actorId: ACTOR, role: 'owner' } });
}

describe('POST /api/projects/[id]/improvements', () => {
  it('requires authentication', async () => {
    getActorContextMock.mockResolvedValue({ ok: false, status: 401, error: 'Unauthorized' });
    const response = await POST(post(okBody), { params });
    expect(response.status).toBe(401);
    expect(submitMock).not.toHaveBeenCalled();
  });

  it('refuses an actor with no organization (getActorContext 403)', async () => {
    getActorContextMock.mockResolvedValue({ ok: false, status: 403, error: 'No organization associated with user' });
    const response = await POST(post(okBody), { params });
    expect(response.status).toBe(403);
    expect(submitMock).not.toHaveBeenCalled();
  });

  it.each(['member', 'viewer', null, 'admin'])('lets any organization member (role %s) submit, with the session identity (V1 user access policy)', async (role) => {
    getActorContextMock.mockResolvedValue({ ok: true, actor: { organizationId: ORG, actorId: ACTOR, role } });
    submitMock.mockResolvedValue({ status: 'submitted', requestId: REQUEST, submissionId: SUBMISSION, statementDigestSha256: 'd' });
    const response = await POST(post(okBody), { params });
    expect(response.status).toBe(201);
    expect(submitMock).toHaveBeenCalledWith(expect.objectContaining({ organizationId: ORG, actorId: ACTOR, projectId: PROJECT }));
  });

  it('requires explicit confirmation', async () => {
    asOwner();
    const response = await POST(post({ ...okBody, confirmed: false }), { params });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'confirmation_required' });
    expect(submitMock).not.toHaveBeenCalled();
  });

  it('rejects a non-array documentIds', async () => {
    asOwner();
    const response = await POST(post({ ...okBody, documentIds: 'x' }), { params });
    expect(response.status).toBe(400);
    expect(submitMock).not.toHaveBeenCalled();
  });

  it('submits with actor-derived scope and the project from the path', async () => {
    asOwner();
    submitMock.mockResolvedValue({ status: 'submitted', requestId: REQUEST, submissionId: SUBMISSION, statementDigestSha256: 'd' });
    const response = await POST(post(okBody), { params });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ status: 'submitted', submissionId: SUBMISSION, requestId: REQUEST });
    expect(submitMock).toHaveBeenCalledWith({
      organizationId: ORG, actorId: ACTOR, projectId: PROJECT,
      statement: okBody.statement, requestKind: 'defect', documentIds: undefined, idempotencyKey: KEY,
    });
  });

  it.each([
    ['already_submitted', 200],
    ['invalid_input', 400],
    ['scope_unavailable', 403],
    ['replay_conflict', 409],
    ['retryable', 503],
    ['not_configured', 503],
  ] as const)('maps service status %s to %i', async (status, httpStatus) => {
    asOwner();
    submitMock.mockResolvedValue(status === 'already_submitted'
      ? { status, requestId: REQUEST, submissionId: SUBMISSION, statementDigestSha256: 'd' }
      : { status });
    const response = await POST(post(okBody), { params });
    expect(response.status).toBe(httpStatus);
  });
});

describe('POST /api/projects/[id]/improvements — shareable proposal (G-5)', () => {
  const DIGEST = 'a'.repeat(64);

  it('requires explicit approval for platform staff before forwarding a proposal', async () => {
    asOwner();
    const response = await POST(post({ ...okBody, disclosure: { approvedText: 'Share this.', approvedTextDigestSha256: DIGEST } }), { params });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'disclosure_approval_required' });
    expect(submitMock).not.toHaveBeenCalled();
  });

  it('forwards only the approved text and digest, with the session identity', async () => {
    asOwner();
    submitMock.mockResolvedValue({ status: 'submitted', requestId: REQUEST, submissionId: SUBMISSION, statementDigestSha256: DIGEST,
      disclosure: { status: 'approved', disclosureId: REQUEST, approvedTextDigestSha256: DIGEST } });
    const response = await POST(post({ ...okBody, disclosure: { approvedText: 'Share this.', approvedTextDigestSha256: DIGEST,
      approvedForPlatformStaff: true } }), { params });
    expect(response.status).toBe(201);
    expect(submitMock).toHaveBeenCalledWith(expect.objectContaining({ organizationId: ORG, actorId: ACTOR,
      disclosure: { approvedText: 'Share this.', approvedTextDigestSha256: DIGEST } }));
  });

  it('maps a conflicting or mismatched proposal and keeps the request identity', async () => {
    asOwner();
    submitMock.mockResolvedValue({ status: 'disclosure_conflict', requestId: REQUEST, submissionId: SUBMISSION });
    const conflict = await POST(post({ ...okBody, disclosure: { approvedText: 'x', approvedTextDigestSha256: DIGEST, approvedForPlatformStaff: true } }), { params });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: 'disclosure_conflict', requestId: REQUEST });
    submitMock.mockResolvedValue({ status: 'disclosure_invalid', requestId: REQUEST, submissionId: SUBMISSION });
    expect((await POST(post({ ...okBody, disclosure: { approvedText: 'x', approvedTextDigestSha256: DIGEST, approvedForPlatformStaff: true } }), { params })).status).toBe(400);
  });

  it('rejects a non-object proposal', async () => {
    asOwner();
    expect((await POST(post({ ...okBody, disclosure: ['x'] }), { params })).status).toBe(400);
    expect(submitMock).not.toHaveBeenCalled();
  });
});
