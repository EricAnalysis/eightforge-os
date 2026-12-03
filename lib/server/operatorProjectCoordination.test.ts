import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  actor: { ok: true, actor: { organizationId: 'org-1', actorId: 'user-1', role: 'member' as string | null, platformOwner: false } } as
    { ok: true; actor: { organizationId: string; actorId: string; role: string | null; platformOwner: boolean } } | { ok: false; error: string; status: number },
  writes: [] as string[],
}));

vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: async () => state.actor }));
vi.mock('@/lib/server/guardedA2FactRead', () => ({ guardedA2ServingEnabled: () => false }));
vi.mock('@/lib/ask/retrieval', () => ({ retrieveProjectTruth: async () => ({ retrievalUsed: 'mock' }) }));
vi.mock('@/lib/ask/answerBuilder', () => ({
  buildAskResponse: () => ({ answer: 'Deterministic project answer.', projectId: 'project-1', sources: [], confidence: 'high',
    intent: 'status', reasoning: 'r', retrievalUsed: 'mock', suggestedActions: [] }),
}));
vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: () => ({
    from() {
      const filters: Record<string, string> = {};
      const chain = {
        select: () => chain,
        eq: (key: string, value: string) => { filters[key] = value; return chain; },
        maybeSingle: async () => ({ error: null, data: filters.organization_id === 'org-1' && filters.id === 'project-1'
          ? { id: 'project-1', name: 'P', validation_status: null, validation_summary_json: null } : null }),
        insert: () => { state.writes.push('insert'); return chain; },
        update: () => { state.writes.push('update'); return chain; },
      };
      return chain;
    },
    rpc: () => { state.writes.push('rpc'); return Promise.resolve({ data: null, error: null }); },
  }),
}));

import { POST as askProject } from '@/app/api/ask/project/route';
import { POST as coordinate } from '@/app/api/projects/[id]/coordinate/route';
import { mapProjectAskResponse } from '@/lib/ask/useAskDispatch';
import { coordinateProjectStatement, projectAskHandoff } from '@/lib/server/operatorProjectCoordination';
import type { ResolutionSelection } from '@/lib/server/operatorResolutionSelector';

const STATEMENTS = [
  'Why is this invoice flagged?',
  'What should I do next on this project?',
  'This is a bug: the unit price is read as the line total',
  'EightForge should support scanned weight tickets',
  'Investigate the rate table on page 4',
  'Approve this invoice',
];

async function viaAsk(question: string) {
  const response = await askProject(new Request('http://localhost/api/ask/project', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: 'project-1', question }),
  }));
  return { status: response.status, json: await response.json() as Record<string, any> };
}
async function viaCoordinate(statement: string) {
  const response = await coordinate(new Request('http://localhost/api/projects/project-1/coordinate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ statement }),
  }), { params: Promise.resolve({ id: 'project-1' }) });
  return (await response.json() as { selection: ResolutionSelection }).selection;
}

let fetchSpy: { mockRestore(): void } & Parameters<typeof expect>[0];
beforeEach(() => {
  state.actor = { ok: true, actor: { organizationId: 'org-1', actorId: 'user-1', role: 'member', platformOwner: false } };
  state.writes = [];
  fetchSpy = vi.spyOn(globalThis, 'fetch');
});
afterEach(() => { fetchSpy.mockRestore(); vi.unstubAllEnvs(); });

describe('Phase C: one ForgeWing decision across project entry points', () => {
  it.each(STATEMENTS)('the command-bar route and /coordinate agree on %j', async (statement) => {
    const ask = await viaAsk(statement);
    expect(ask.status).toBe(200);
    expect(ask.json.answer).toBe('Deterministic project answer.');
    expect(ask.json.forgewing ?? null).toEqual(projectAskHandoff(await viaCoordinate(statement)));
  });

  it('keeps the deterministic direct path deterministic: no provider call, no write, statement never echoed in the handoff', async () => {
    for (const statement of STATEMENTS) {
      const ask = await viaAsk(statement);
      if (ask.json.forgewing) expect(JSON.stringify(ask.json.forgewing)).not.toContain(statement);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(state.writes).toEqual([]);
  });

  it('never activates a disabled capability: with every switch requested off, nothing routes to a provider capability', async () => {
    for (const statement of STATEMENTS) {
      const selection = coordinateProjectStatement({ statement, actor: { role: 'member', platformOwner: false } });
      if (['general_investigation', 'extraction_investigator', 'case_investigation'].includes(selection.capabilityId ?? '')) {
        expect(selection.action).not.toBe('invoke');
      }
    }
  });

  it('gives members and admins the same handoff (V1 equal access)', async () => {
    for (const statement of STATEMENTS) {
      const member = coordinateProjectStatement({ statement, actor: { role: 'member', platformOwner: false } });
      const admin = coordinateProjectStatement({ statement, actor: { role: 'admin', platformOwner: false } });
      expect(projectAskHandoff(member)).toEqual(projectAskHandoff(admin));
    }
  });

  it('still refuses unauthenticated and cross-organization callers on the Ask route', async () => {
    state.actor = { ok: false, error: 'Unauthorized', status: 401 };
    expect((await viaAsk('Why is this flagged?')).status).toBe(401);
    state.actor = { ok: true, actor: { organizationId: 'org-2', actorId: 'u', role: 'owner', platformOwner: false } };
    expect((await viaAsk('Why is this flagged?')).status).toBe(404);
  });
});

describe('projectAskHandoff', () => {
  const base = { selectorVersion: 'v', registryVersion: 'v', registryDigest: 'd', intent: null, pathway: null, blockedReason: null,
    missingInputs: [], improvement: null } as unknown as ResolutionSelection;

  it('is null when the plain project answer is the selected pathway', () => {
    for (const capabilityId of ['project_ask', 'contract_ceiling_answer']) {
      expect(projectAskHandoff({ ...base, situation: 'answerable', action: 'invoke', capabilityId, nextAction: 'x' })).toBeNull();
    }
  });

  it('names where ForgeWing would go, or why it cannot, without registry internals', () => {
    const handoff = projectAskHandoff({ ...base, situation: 'capability_disabled', action: 'blocked', capabilityId: 'general_investigation',
      nextAction: 'That assistance is not turned on.' });
    expect(handoff).toEqual({ situation: 'capability_disabled', action: 'blocked', capabilityId: 'general_investigation',
      nextAction: 'That assistance is not turned on.' });
  });

  it('maps into the command-bar contract with a link to the project page', () => {
    const contract = mapProjectAskResponse('q', { answer: 'a', projectId: 'p 1', sources: [], confidence: 'high', intent: 'i',
      reasoning: 'r', retrievalUsed: 'm', suggestedActions: [],
      forgewing: { situation: 's', action: 'invoke', capabilityId: 'operator_guidance', nextAction: 'n' } } as never);
    expect(contract.operatorHandoff).toEqual({ situation: 's', action: 'invoke', capabilityId: 'operator_guidance', nextAction: 'n',
      href: '/platform/projects/p%201' });
    expect(mapProjectAskResponse('q', { answer: 'a', projectId: 'p', sources: [], confidence: 'high', intent: 'i', reasoning: 'r',
      retrievalUsed: 'm', suggestedActions: [], forgewing: null } as never).operatorHandoff).toBeUndefined();
  });
});
