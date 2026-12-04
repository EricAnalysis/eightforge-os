import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ actor: vi.fn(), admin: vi.fn(), read: vi.fn() }));
vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: mocks.actor }));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: mocks.admin }));
vi.mock('@/lib/server/controlledEngineeringEvidenceAccess', () => ({ readControlledRun4Evidence: mocks.read }));

import { POST } from '@/app/api/internal/forgewing/engineering-evidence/route';

const request = (body: unknown) => new Request('http://localhost/api/internal/forgewing/engineering-evidence', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

describe('controlled engineering evidence route', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'test');
    mocks.actor.mockResolvedValue({ ok: true, actor: { actorId: '22222222-2222-4222-8222-222222222222',
      organizationId: '33333333-3333-4333-8333-333333333333', platformOwner: true } });
    mocks.admin.mockReturnValue({});
    mocks.read.mockResolvedValue({ status: 'verified', inspection: { overall: 'fail' } });
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

  it('is absent in production even for a platform owner', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect((await POST(request({ requestId: 'run-1', reference: {} }))).status).toBe(404);
    expect(mocks.actor).not.toHaveBeenCalled();
  });

  it('requires authenticated actor resolution and delegates the platform decision server-side', async () => {
    mocks.actor.mockResolvedValueOnce({ ok: false, status: 401, error: 'Unauthorized' });
    expect((await POST(request({ requestId: 'run-1', reference: {} }))).status).toBe(401);
    expect(mocks.read).not.toHaveBeenCalled();
    const response = await POST(request({ requestId: 'run-1', reference: {} }));
    expect(response.status).toBe(200);
    expect((await response.json()).requestId).toMatch(/^[a-f0-9-]{36}$/u);
    expect(mocks.read).toHaveBeenCalledWith(expect.objectContaining({
      actor: expect.objectContaining({ platformOwner: true }), providerId: null, approvedProviderId: null,
      requestId: expect.not.stringMatching(/^run-1$/u),
    }));
  });

  it('refuses unauthorized evidence and fails closed on audit errors', async () => {
    mocks.read.mockResolvedValueOnce({ status: 'blocked', reason: 'not_platform_owner' });
    expect((await POST(request({ requestId: 'run-1', reference: {} }))).status).toBe(403);
    mocks.read.mockRejectedValueOnce(new Error('engineering_evidence_audit_failed'));
    expect((await POST(request({ requestId: 'run-1', reference: {} }))).status).toBe(503);
  });
});
