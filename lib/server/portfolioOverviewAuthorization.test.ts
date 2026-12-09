import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/portfolio/overview/route';
import { getActorContext } from '@/lib/server/getActorContext';
import { buildPortfolioCommandCenter } from '@/lib/server/portfolioCommandCenter';

vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: vi.fn() }));
vi.mock('@/lib/server/portfolioCommandCenter', () => ({ buildPortfolioCommandCenter: vi.fn() }));

const request = (org = 'own-org') => new Request(`https://app.example/api/portfolio/overview?organizationId=${org}`);
const authorize = () => vi.mocked(getActorContext).mockResolvedValue({ ok: true, actor: { organizationId: 'own-org' } } as never);

describe('Portfolio overview authorization', () => {
  beforeEach(() => vi.resetAllMocks());

  it('refuses unauthenticated requests before reading privileged portfolio data', async () => {
    vi.mocked(getActorContext).mockResolvedValue({ ok: false, status: 401, error: 'Unauthorized' });
    expect((await GET(request())).status).toBe(401);
    expect(buildPortfolioCommandCenter).not.toHaveBeenCalled();
  });

  it('refuses another organization even when the caller is authenticated', async () => {
    authorize();
    expect((await GET(request('other-org'))).status).toBe(403);
    expect(buildPortfolioCommandCenter).not.toHaveBeenCalled();
  });

  it('returns the authenticated organization data without retaining an account-shared response cache', async () => {
    authorize();
    vi.mocked(buildPortfolioCommandCenter).mockResolvedValue({ totalProjects: 1 } as never);
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(buildPortfolioCommandCenter).toHaveBeenCalledExactlyOnceWith('own-org');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ totalProjects: 1 });
  });
});
