import { afterEach, describe, expect, it, vi } from 'vitest';

const { getActorContextMock, replaceMock } = vi.hoisted(() => ({
  getActorContextMock: vi.fn(),
  replaceMock: vi.fn(),
}));
vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: getActorContextMock }));
vi.mock('@/lib/server/operatorImprovementRequests', () => ({ replaceOperatorImprovementProposal: replaceMock }));

import { NextRequest } from 'next/server';

import { POST } from '@/app/api/projects/[id]/improvements/proposal/route';

const ORG = '22222222-2222-4222-8222-222222222222';
const ACTOR = '33333333-3333-4333-8333-333333333333';
const PROJECT = '44444444-4444-4444-8444-444444444444';
const REQUEST = '66666666-6666-4666-8666-666666666666';
const PREVIOUS = '88888888-8888-4888-8888-888888888888';
const params = Promise.resolve({ id: PROJECT });
const body = { requestId: REQUEST, supersedesDisclosureId: PREVIOUS, approvedText: 'Revised proposal',
  approvedTextDigestSha256: 'a'.repeat(64), approvedForPlatformStaff: true };

function post(value: unknown) {
  return new NextRequest(`https://example.test/api/projects/${PROJECT}/improvements/proposal`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  });
}
function signedIn(role = 'owner') {
  getActorContextMock.mockResolvedValue({ ok: true, actor: { organizationId: ORG, actorId: ACTOR, role } });
}

afterEach(() => { getActorContextMock.mockReset(); replaceMock.mockReset(); });

describe('POST /api/projects/[id]/improvements/proposal (G-4 replacement)', () => {
  it('requires authentication', async () => {
    getActorContextMock.mockResolvedValue({ ok: false, status: 401, error: 'Unauthorized' });
    expect((await POST(post(body), { params })).status).toBe(401);
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it.each(['member', 'viewer', null])('lets a member with role %s revise their request (V1 user access policy)', async (role) => {
    signedIn(role as string);
    replaceMock.mockResolvedValue({ status: 'replaced', disclosure: { status: 'approved', disclosureId: 'd2', approvedTextDigestSha256: 'a'.repeat(64), revision: 2 } });
    expect((await POST(post(body), { params })).status).toBe(201);
    expect(replaceMock).toHaveBeenCalledWith(expect.objectContaining({ organizationId: ORG, actorId: ACTOR }));
  });

  it('requires the explicit approval flag for the revised text', async () => {
    signedIn();
    const response = await POST(post({ ...body, approvedForPlatformStaff: undefined }), { params });
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('disclosure_approval_required');
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it('passes the server actor, organization and route project; never body-supplied identity', async () => {
    signedIn();
    replaceMock.mockResolvedValue({ status: 'replaced', disclosure: { status: 'approved', disclosureId: 'd2', approvedTextDigestSha256: 'a'.repeat(64), revision: 2 } });
    const response = await POST(post({ ...body, organizationId: 'x', actorId: 'y', projectId: 'z' }), { params });
    expect(response.status).toBe(201);
    expect(replaceMock).toHaveBeenCalledWith({ organizationId: ORG, actorId: ACTOR, projectId: PROJECT, requestId: REQUEST,
      supersedesDisclosureId: PREVIOUS, approvedText: 'Revised proposal', approvedTextDigestSha256: 'a'.repeat(64) });
  });

  it.each([
    ['already_replaced', 200], ['invalid_input', 400], ['unchanged_or_mismatch', 400], ['stale_or_conflict', 409],
    ['request_not_active', 409], ['scope_unavailable', 403], ['not_configured', 503],
  ] as const)('maps %s to HTTP %i', async (status, http) => {
    signedIn();
    replaceMock.mockResolvedValue(status === 'already_replaced'
      ? { status, disclosure: { status: 'already_approved', disclosureId: 'd2', approvedTextDigestSha256: 'a'.repeat(64), revision: 2 } }
      : { status });
    expect((await POST(post(body), { params })).status).toBe(http);
  });
});
