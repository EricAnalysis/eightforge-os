import { beforeEach, describe, expect, it, vi } from 'vitest';

const actorContext = vi.hoisted(() => vi.fn());
const record = vi.hoisted(() => vi.fn());
const queue = vi.hoisted(() => vi.fn());

vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: actorContext }));
vi.mock('@/lib/server/improvementSignalTriage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/improvementSignalTriage')>()),
  recordImprovementSignalTriage: record,
  readImprovementSignalTriageQueue: queue,
}));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: () => null }));

import { POST } from '@/app/api/internal/improvement-signals/triage/route';
import { GET } from '@/app/api/internal/improvement-signals/triage-queue/route';

/** B8.3c routes: platform reviewers only; identity from the session; strict body. */

const PLATFORM = 'platform.reviewer@example.test';
const body = {
  submissionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', expectedTriageVersion: 0, disposition: 'reject',
  capabilityScope: null, semanticsDefectClass: null, rationale: 'Not a defect.',
};
const request = (payload?: unknown) => new Request('http://test/x', {
  method: payload === undefined ? 'GET' : 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
  ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
});
const actor = (email: string, role = 'admin', platformOwner = false) => ({ ok: true, actor: {
  actorId: '22222222-2222-4222-8222-222222222222', organizationId: 'org-1', displayName: null, role, email, platformOwner } });

describe('improvement signal triage routes (B8.3c)', () => {
  beforeEach(() => { actorContext.mockReset(); record.mockReset(); queue.mockReset(); });

  it('refuses tenant administrators who are not platform reviewers', async () => {
    for (const refused of [actor('tenant.owner@example.test', 'owner'), actor(PLATFORM)]) {
      actorContext.mockResolvedValue(refused);
      expect((await GET(request())).status).toBe(403);
      expect((await POST(request(body))).status).toBe(403);
    }
    expect(queue).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('records with the session identity and rejects a body that names a reviewer', async () => {
    actorContext.mockResolvedValue(actor(PLATFORM, 'admin', true));
    expect((await POST(request({ ...body, reviewerActorId: 'someone-else' }))).status).toBe(400);
    expect(record).not.toHaveBeenCalled();
    record.mockResolvedValue({ status: 'triage_recorded', triageId: 't1', triageVersion: 1, disposition: 'reject' });
    expect((await POST(request(body))).status).toBe(201);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ submissionId: body.submissionId, disposition: 'reject' }),
      { actorId: '22222222-2222-4222-8222-222222222222', email: PLATFORM, role: 'admin', platformOwner: true });
    record.mockResolvedValue({ status: 'version_conflict', currentTriageVersion: 2 });
    expect((await POST(request(body))).status).toBe(409);
  });

  it('passes the reviewer summary through and refuses routing without one (D-1)', async () => {
    actorContext.mockResolvedValue(actor(PLATFORM, 'admin', true));
    const routed = { ...body, disposition: 'route_to_engineering', capabilityScope: 'reusable_platform_capability', planClassification: 'VERIFY' };
    record.mockResolvedValue({ status: 'input_invalid', reason: 'reviewed_summary_required' });
    const refused = await POST(request({ ...routed, reviewedSummary: '   ' }));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ ok: false, error: 'invalid triage request', reason: 'reviewed_summary_required' });
    expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ reviewedSummary: '   ' }), expect.anything());
    record.mockResolvedValue({ status: 'triage_recorded', triageId: 't1', triageVersion: 1, disposition: 'route_to_engineering' });
    expect((await POST(request({ ...routed, reviewedSummary: 'Tighten the investigator output contract.' }))).status).toBe(201);
    record.mockClear();
    expect((await POST(request({ ...routed, reviewedSummary: 7 }))).status).toBe(400);
    expect(record).not.toHaveBeenCalled();
  });

  it('serves the queue to platform reviewers', async () => {
    actorContext.mockResolvedValue(actor(PLATFORM, 'admin', true));
    queue.mockResolvedValue({ status: 'ok', rows: [] });
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, rows: [] });
  });
});
