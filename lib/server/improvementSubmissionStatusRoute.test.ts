import { afterEach, describe, expect, it, vi } from 'vitest';

const { getActorContextMock, readStatusMock } = vi.hoisted(() => ({
  getActorContextMock: vi.fn(),
  readStatusMock: vi.fn(),
}));
vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: getActorContextMock }));
vi.mock('@/lib/server/improvementSubmissionStatusRead', () => ({
  readImprovementSubmissionStatus: readStatusMock,
}));

import { GET } from '@/app/api/internal/improvement-signals/status/route';

const SUBMISSION = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';
function request(query = `?submissionId=${SUBMISSION}`) {
  return new Request(`https://example.test/api/internal/improvement-signals/status${query}`);
}
afterEach(() => {
  getActorContextMock.mockReset();
  readStatusMock.mockReset();
});

describe('GET /api/internal/improvement-signals/status', () => {
  it('requires authentication and accepts only one submission id', async () => {
    getActorContextMock.mockResolvedValue({ ok: false, status: 401, error: 'Unauthorized' });
    expect((await GET(request())).status).toBe(401);
    expect(readStatusMock).not.toHaveBeenCalled();
    getActorContextMock.mockResolvedValue({ ok: true, actor: { organizationId: ORG } });
    expect((await GET(request('?submissionId=x&organizationId=other'))).status).toBe(400);
    expect(readStatusMock).not.toHaveBeenCalled();
  });

  it('derives organization scope from the verified actor', async () => {
    getActorContextMock.mockResolvedValue({ ok: true, actor: { organizationId: ORG } });
    readStatusMock.mockResolvedValue({ status: 'ok', view: {
      submission: { id: SUBMISSION, signalKind: 'operator_reported_improvement',
        submittedAt: '2026-12-02T10:00:00Z' },
      triage: null, engineeringReviews: [],
    } });
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(readStatusMock).toHaveBeenCalledWith({ submissionId: SUBMISSION, organizationId: ORG });
    expect(await response.json()).toMatchObject({ ok: true, submission: { id: SUBMISSION } });
  });

  it.each([
    ['invalid_input', 400], ['not_found', 404], ['not_configured', 503], ['read_failed', 502],
  ] as const)('maps %s to %i', async (code, status) => {
    getActorContextMock.mockResolvedValue({ ok: true, actor: { organizationId: ORG } });
    readStatusMock.mockResolvedValue({ status: code });
    const response = await GET(request());
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ ok: false, error: code });
  });
});
