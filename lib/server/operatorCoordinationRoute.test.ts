import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  actor: { ok: true, actor: { organizationId: 'org-1', actorId: 'user-1', role: 'member' as string | null, platformOwner: false } } as
    { ok: true; actor: { organizationId: string; actorId: string; role: string | null; platformOwner: boolean } } | { ok: false; error: string; status: number },
  projectOrg: 'org-1',
  calls: [] as string[],
  ceiling: false,
}));

vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: async () => state.actor }));
vi.mock('@/lib/server/guardedA2FactRead', () => ({ guardedA2ServingEnabled: () => state.ceiling }));
vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      state.calls.push(`from:${table}`);
      const filters: Record<string, string> = {};
      const chain = {
        select: (columns: string) => { state.calls.push(`select:${columns}`); return chain; },
        eq: (key: string, value: string) => { filters[key] = value; return chain; },
        maybeSingle: async () => ({
          error: null,
          data: filters.organization_id === state.projectOrg && filters.id === 'project-1' ? { id: 'project-1' } : null,
        }),
        insert: () => { state.calls.push('insert'); return chain; },
        update: () => { state.calls.push('update'); return chain; },
        rpc: () => { state.calls.push('rpc'); return chain; },
      };
      return chain;
    },
    rpc: () => { state.calls.push('rpc'); return Promise.resolve({ data: null, error: null }); },
  }),
}));

import { POST } from '@/app/api/projects/[id]/coordinate/route';

const call = async (body: Record<string, unknown>, projectId = 'project-1') => {
  const response = await POST(new Request('http://localhost/api/projects/x/coordinate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: projectId }) });
  return { status: response.status, json: await response.json() as Record<string, any> };
};

const asRole = (role: string | null, platformOwner = false) => {
  state.actor = { ok: true, actor: { organizationId: 'org-1', actorId: 'user-1', role, platformOwner } };
};

beforeEach(() => {
  asRole('member');
  state.projectOrg = 'org-1';
  state.calls = [];
  state.ceiling = false;
  vi.unstubAllEnvs();
});

describe('POST /api/projects/[id]/coordinate', () => {
  it('refuses an unauthenticated caller before reading anything', async () => {
    state.actor = { ok: false, error: 'Authentication required.', status: 401 };
    expect((await call({ statement: "What's missing?" })).status).toBe(401);
    expect(state.calls).toEqual([]);
  });

  it('refuses a project outside the caller\'s organization', async () => {
    state.projectOrg = 'org-2';
    const result = await call({ statement: "What's missing?" });
    expect(result.status).toBe(404);
    expect(result.json.selection).toBeUndefined();
  });

  it('validates the statement like the Ask entry point', async () => {
    expect((await call({})).status).toBe(400);
    expect((await call({ statement: '   ' })).status).toBe(400);
    expect((await call({ statement: 'x'.repeat(1201) })).status).toBe(400);
  });

  it('returns a decision only: no write, no provider, statement not echoed', async () => {
    const statement = 'Why is this flagged? Account 4471 is private';
    const result = await call({ statement });
    expect(result.status).toBe(200);
    expect(result.json.selection).toMatchObject({ action: 'invoke', capabilityId: 'operator_guidance' });
    expect(JSON.stringify(result.json)).not.toContain('4471');
    expect(state.calls).toEqual(['from:projects', 'select:id']);
  });

  it('uses the entry point\'s own contract-ceiling detection', async () => {
    state.ceiling = true;
    expect((await call({ statement: 'What is the contract not to exceed amount?' })).json.selection)
      .toMatchObject({ capabilityId: 'contract_ceiling_answer', pathway: 'answer_from_evidence' });
  });

  it('gives members and admins the same selection, and ignores body-supplied identity', async () => {
    const member = await call({ statement: 'This is a bug in the rate table', role: 'owner', platformOwner: true });
    expect(member.json.selection).toMatchObject({ action: 'invoke', capabilityId: 'improvement_request', pathway: 'propose_improvement' });
    asRole('admin');
    expect((await call({ statement: 'This is a bug in the rate table' })).json.selection).toEqual(member.json.selection);
    // A body claiming platform ownership still cannot reach a platform capability.
    asRole('member');
    expect((await call({ statement: 'Plan it', requestedCapabilityId: 'repository_plan_generation', platformOwner: true })).json.selection)
      .toMatchObject({ action: 'blocked', blockedReason: 'platform_only' });
  });

  it('keeps a requested disabled capability disabled with every switch on', async () => {
    for (const name of ['FORGEWING_SHADOW_ENABLED', 'FORGEWING_PROJECT_ASK_ENABLED', 'FORGEWING_GENERAL_INVESTIGATION_ENABLED',
      'FORGEWING_EXTRACTION_INVESTIGATOR_ENABLED', 'FORGEWING_CASE_INVESTIGATION_ENABLED']) vi.stubEnv(name, '1');
    asRole('owner', true);
    for (const requestedCapabilityId of ['general_investigation', 'case_investigation', 'extraction_investigator']) {
      expect((await call({ statement: 'Investigate this', requestedCapabilityId, documentId: 'doc-1', resolutionCaseId: 'case-1' })).json.selection)
        .toMatchObject({ action: 'blocked', situation: 'capability_disabled' });
    }
    expect((await call({ statement: 'Plan it', requestedCapabilityId: 'repository_plan_generation' })).json.selection)
      .toMatchObject({ action: 'blocked', blockedReason: 'platform_only' });
  });

  it('treats a reported evidence state as a hint that grants nothing', async () => {
    const member = await call({ statement: 'Why is this flagged?', reportedEvidenceState: 'likely_system_issue' });
    expect(member.json.selection).toMatchObject({ situation: 'suspected_system_defect', capabilityId: 'operator_guidance' });
    expect(member.json.selection.improvement).toMatchObject({ availability: 'available' });
    const bogus = await call({ statement: 'Why is this flagged?', reportedEvidenceState: 'grant_everything' });
    expect(bogus.json.selection).toMatchObject({ situation: 'answerable', capabilityId: 'operator_guidance', improvement: null });
  });
});
