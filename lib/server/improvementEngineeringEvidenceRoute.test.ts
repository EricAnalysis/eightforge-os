import { afterEach, describe, expect, it, vi } from 'vitest';

const { actorMock, attachMock, readMock } = vi.hoisted(() => ({ actorMock: vi.fn(), attachMock: vi.fn(), readMock: vi.fn() }));
vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: actorMock }));
vi.mock('@/lib/server/improvementEngineeringEvidence', () => ({
  attachImprovementEngineeringEvidence: attachMock, readImprovementEngineeringEvidence: readMock,
}));

import { GET, POST } from '@/app/api/internal/improvement-signals/evidence-refs/route';

const SUBMISSION = '33333333-3333-4333-8333-333333333333';
const as = (platformOwner: boolean, role = 'owner') =>
  actorMock.mockResolvedValue({ ok: true, actor: { actorId: 'u1', organizationId: 'o1', email: null, role, platformOwner } });
const post = (body: unknown) => new Request('https://example.test/api/internal/improvement-signals/evidence-refs',
  { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const get = () => new Request(`https://example.test/api/internal/improvement-signals/evidence-refs?submissionId=${SUBMISSION}`);

afterEach(() => { actorMock.mockReset(); attachMock.mockReset(); readMock.mockReset(); });

describe('/api/internal/improvement-signals/evidence-refs', () => {
  it('refuses unauthenticated callers', async () => {
    actorMock.mockResolvedValue({ ok: false, status: 401, error: 'Unauthorized' });
    expect((await POST(post({}))).status).toBe(401);
    expect((await GET(get())).status).toBe(401);
    expect(attachMock).not.toHaveBeenCalled();
    expect(readMock).not.toHaveBeenCalled();
  });

  it('refuses a customer owner who is not the platform owner (organization role is not platform authority)', async () => {
    as(false, 'owner');
    expect((await POST(post({ submissionId: SUBMISSION }))).status).toBe(403);
    expect((await GET(get())).status).toBe(403);
    expect(attachMock).not.toHaveBeenCalled();
    expect(readMock).not.toHaveBeenCalled();
  });

  it('attaches with the session reviewer, never a body-supplied one', async () => {
    as(true, 'member');
    attachMock.mockResolvedValue({ status: 'attached', refId: 'r1', ref: {} });
    const body = { submissionId: SUBMISSION, kind: 'qualification_manifest', identity: { manifestSha256: 'a'.repeat(64) } };
    expect((await POST(post(body))).status).toBe(201);
    expect(attachMock).toHaveBeenCalledWith(body, { actorId: 'u1', email: null, role: 'member', platformOwner: true });
  });

  it.each([
    ['already_attached', 200], ['invalid_input', 400], ['submission_not_found', 404], ['digest_conflict', 409],
    ['not_configured', 503], ['persist_failed', 500],
  ])('maps %s to HTTP %i', async (status, http) => {
    as(true);
    attachMock.mockResolvedValue({ status, refId: 'r1', ref: {} });
    expect((await POST(post({}))).status).toBe(http);
  });

  it('reads the submission given in the query', async () => {
    as(true);
    readMock.mockResolvedValue({ status: 'ok', submissionId: SUBMISSION, refs: [] });
    const response = await GET(get());
    expect(response.status).toBe(200);
    expect(readMock.mock.calls[0]![0]).toBe(SUBMISSION);
  });
});
