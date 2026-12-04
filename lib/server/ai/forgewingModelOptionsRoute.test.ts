import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ actor: vi.fn(), admin: vi.fn(), maybeSingle: vi.fn() }));
vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: mocks.actor }));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: mocks.admin }));

import { GET } from '@/app/api/projects/[id]/forgewing/models/route';

const request = new Request('http://localhost/api/projects/project-1/forgewing/models');
const params = { params: Promise.resolve({ id: 'project-1' }) };

describe('ForgeWing approved model options route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.actor.mockResolvedValue({ ok: true, actor: { actorId: 'actor-1', organizationId: 'org-1' } });
    const query = { select: vi.fn(), eq: vi.fn(), maybeSingle: mocks.maybeSingle };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    mocks.admin.mockReturnValue({ from: vi.fn(() => query) });
    mocks.maybeSingle.mockResolvedValue({ data: { id: 'project-1' }, error: null });
  });

  it('requires authentication and a project in the actor organization', async () => {
    mocks.actor.mockResolvedValueOnce({ ok: false, status: 401, error: 'Unauthorized' });
    expect((await GET(request, params)).status).toBe(401);
    expect(mocks.admin).not.toHaveBeenCalled();
    mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    expect((await GET(request, params)).status).toBe(404);
    const admin = mocks.admin.mock.results.at(-1)?.value;
    expect(admin.from).toHaveBeenCalledWith('projects');
    const query = admin.from.mock.results.at(-1)?.value;
    expect(query.eq).toHaveBeenCalledWith('organization_id', 'org-1');
  });

  it('returns Sonnet 5.5 as the default and Opus 5.5 as the explicit alternative', async () => {
    const response = await GET(request, params);
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.defaultModel).toBe('claude-sonnet-5-5');
    expect(payload.options.map((option: { id: string }) => option.id)).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5']);
  });
});
