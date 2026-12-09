import { createClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { readSettingsDirectory } from './settingsDirectory';

const actor = { id: 'settings-user', email: 'self@example.invalid' };
const organizationId = 'settings-organization';
const member = { id: 'teammate', display_name: 'Teammate', role: 'member', created_at: null };

type Options = {
  user?: typeof actor;
  profileFails?: boolean;
  teamFails?: boolean;
  members?: typeof member[];
  count?: number;
};

function fixture(options: Options = {}) {
  const requests: URL[] = [];
  const client = createClient('https://settings-fixture.invalid', 'public-test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: { Authorization: 'Bearer synthetic-session' },
      fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : input);
        requests.push(url);
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-session');
        expect(url.origin).toBe('https://settings-fixture.invalid');
        if (url.pathname === '/auth/v1/user') return Response.json(options.user ?? actor);
        expect(url.pathname).toBe('/rest/v1/user_profiles');
        if (url.searchParams.has('id')) {
          return options.profileFails
            ? Response.json({ code: '42501', message: 'Profile read failed' }, { status: 403 })
            : Response.json([{ display_name: 'Current user', role: 'admin' }]);
        }
        return options.teamFails
          ? Response.json({ code: '42501', message: 'Directory read failed' }, { status: 403 })
          : Response.json(options.members ?? [member], {
            headers: { 'content-range': `*/${options.count ?? 1}` },
          });
      }),
    },
  });

  return {
    requests,
    read: () => readSettingsDirectory(client, actor.id, organizationId, new AbortController().signal),
  };
}

describe('authenticated Settings directory', () => {
  it('reads the current Auth email and only valid organization-scoped profile fields', async () => {
    const { requests, read } = fixture({ count: 51 });
    expect(await read()).toEqual({
      profile: { display_name: 'Current user', role: 'admin', email: actor.email },
      team: { members: [member], count: 51 },
    });

    const profile = requests.find((url) => url.searchParams.has('id'))!;
    const team = requests.find((url) => url.searchParams.has('order'))!;
    expect(profile.searchParams.get('id')).toBe(`eq.${actor.id}`);
    expect(profile.searchParams.get('organization_id')).toBe(`eq.${organizationId}`);
    expect(profile.searchParams.get('select')).toBe('display_name,role');
    expect(team.searchParams.get('organization_id')).toBe(`eq.${organizationId}`);
    expect(team.searchParams.get('select')).toBe('id,display_name,role,created_at');
    expect(team.searchParams.get('limit')).toBe('50');
  });

  it('distinguishes an inaccessible directory from an empty organization team', async () => {
    const unavailable = await fixture({ teamFails: true }).read();
    const empty = await fixture({ members: [], count: 0 }).read();
    expect(unavailable.profile?.email).toBe(actor.email);
    expect(unavailable.team).toBeNull();
    expect(empty.team).toEqual({ members: [], count: 0 });
  });

  it('retains an authorized team when the current profile read fails', async () => {
    expect(await fixture({ profileFails: true }).read()).toEqual({
      profile: null,
      team: { members: [member], count: 1 },
    });
  });

  it('withholds scoped results when the Auth account has changed', async () => {
    expect(await fixture({ user: { ...actor, id: 'other-user' } }).read())
      .toEqual({ profile: null, team: null });
  });
});
