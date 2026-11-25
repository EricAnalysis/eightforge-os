/**
 * V1 final authority acceptance V1-R1: an exact retry of a committed
 * relationship decision reaches the durable receipt through the real route
 * (adapted from the acceptance audit's acceptanceRelationshipRetry fixture).
 * The RPC mock models apply_document_relationship_decision's receipt: keyed on
 * (organization, request id), a digest over the decision arguments other than
 * the journal entries; the same digest replays, a different one is 55000.
 */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPrecedenceDecisionView } from '@/lib/precedenceDecisionView';

const setup = vi.hoisted(() => ({
  snapshot: vi.fn(),
  decided: vi.fn(),
  review: vi.fn(),
  revalidate: vi.fn(),
  projectFound: true,
  receipts: new Map<string, { digest: string; result: Record<string, unknown> }>(),
  decisionCalls: [] as Array<Record<string, unknown>>,
  lookups: 0,
  edges: 0,
  journals: 0,
}));
vi.mock('@/lib/server/getActorContext', () => ({
  getActorContext: async () => ({ ok: true, actor: { organizationId: 'org-1', actorId: 'actor-1', role: 'admin' } }),
}));
vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: () => ({
    from: () => ({ select: () => ({ eq: () => ({ eq: () => ({
      maybeSingle: async () => ({ data: setup.projectFound ? { id: 'project-1' } : null, error: null }) }) }) }) }),
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === 'authority_decision_receipt_kind') {
        setup.lookups += 1;
        return { data: setup.receipts.has(`${args.p_organization_id}:${args.p_request_id}`) ? 'relationship' : null, error: null };
      }
      if (name !== 'apply_document_relationship_decision') throw new Error(`unexpected rpc ${name}`);
      setup.decisionCalls.push(args);
      const { p_events: events, ...decision } = args;
      const digest = createHash('md5').update(JSON.stringify(decision)).digest('hex');
      const key = `${args.p_organization_id}:${args.p_request_id}`;
      const prior = setup.receipts.get(key);
      if (prior) {
        if (prior.digest !== digest) return { data: null, error: { code: '55000', message: 'decision request identity changed' } };
        return { data: { ...prior.result, replayed: true }, error: null };
      }
      const result = { relationship_id: 'edge', changed: true };
      setup.edges += 1;
      setup.journals += (events as unknown[]).length > 0 ? 1 : 0;
      setup.receipts.set(key, { digest, result });
      return { data: { ...result, replayed: false }, error: null };
    },
  }),
}));
vi.mock('@/lib/server/documentPrecedence', () => ({ loadProjectDocumentPrecedenceSnapshot: setup.snapshot }));
vi.mock('@/lib/validator/revalidationRequests', () => ({ requestDocumentPrecedenceRevalidation: setup.revalidate }));
vi.mock('@/lib/server/relationshipProposals', () => ({
  readProposalForLink: async () => ({ source_document_id: 'amendment', target_document_id: 'contract', relationship_type: 'amends' }),
  relationshipProposalDecided: setup.decided,
  recordRelationshipProposalReview: setup.review,
}));

import { PATCH } from '@/app/api/projects/[id]/document-precedence/route';

const documents = [
  { id: 'amendment', title: 'First amendment', name: 'amendment.pdf', document_type: 'contract', project_id: 'project-1',
    created_at: '2026-11-23T12:00:00Z', current_source_sha256: 'a'.repeat(64) },
  { id: 'contract', title: 'Base agreement', name: 'contract.pdf', document_type: 'contract', project_id: 'project-1',
    created_at: '2026-11-23T12:00:00Z', current_source_sha256: 'b'.repeat(64) },
  { id: 'schedule', title: 'Rate schedule', name: 'schedule.pdf', document_type: 'rate_sheet', project_id: 'project-1',
    created_at: '2026-11-23T12:00:00Z', current_source_sha256: 'c'.repeat(64) },
];
const amends = { id: 'edge', project_id: 'project-1', source_document_id: 'amendment', target_document_id: 'contract',
  relationship_type: 'amends', created_at: '2026-11-23T12:00:00Z' };
const state = (relationships: Array<Record<string, unknown>>) => ({ documents, relationships, families: [] });

function request(body: Record<string, unknown>) {
  return PATCH(new Request('http://localhost/api/projects/project-1/document-precedence', {
    method: 'PATCH', body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: 'project-1' }) });
}

beforeEach(() => {
  setup.receipts.clear();
  setup.decisionCalls.length = 0;
  setup.lookups = 0;
  setup.edges = 0;
  setup.journals = 0;
  setup.projectFound = true;
  setup.snapshot.mockReset();
  setup.decided.mockReset();
  setup.review.mockReset().mockResolvedValue({ status: 'recorded' });
  setup.revalidate.mockReset().mockResolvedValue(undefined);
});

describe('V1-R1: an exact relationship retry returns the committed outcome', () => {
  it('unlink: the retry after the edge is gone replays (not 404); one edge change, one journal, one revalidation', async () => {
    setup.snapshot.mockResolvedValueOnce(state([amends])).mockResolvedValue(state([]));
    const body = { action: 'delete_relationship', relationshipId: 'edge', requestId: 'unlink-1',
      ...buildPrecedenceDecisionView(documents as never, [amends] as never) };
    const initial = await request(body);
    expect(initial.status, await initial.clone().text()).toBe(200);
    const retry = await request(body);
    expect(retry.status, await retry.clone().text()).toBe(200);
    expect((await retry.json()).replayed).toBe(true);
    expect({ decisions: setup.decisionCalls.length, edges: setup.edges, journals: setup.journals,
      revalidations: setup.revalidate.mock.calls.length }).toEqual({ decisions: 2, edges: 1, journals: 1, revalidations: 1 });
  });

  it('proposal-backed link: the retry after acceptance replays (not 409); one proposal review, one revalidation', async () => {
    setup.snapshot.mockResolvedValueOnce(state([])).mockResolvedValue(state([amends]));
    setup.decided.mockResolvedValueOnce(false).mockResolvedValue(true);
    const body = { action: 'link_relationship', sourceDocumentId: 'amendment', targetDocumentId: 'contract',
      relationshipType: 'amends', forgewingProposalId: 'proposal-1', requestId: 'link-1',
      ...buildPrecedenceDecisionView(documents as never, [] as never) };
    const initial = await request(body);
    expect(initial.status, await initial.clone().text()).toBe(200);
    const retry = await request(body);
    expect(retry.status, await retry.clone().text()).toBe(200);
    expect((await retry.json()).replayed).toBe(true);
    expect({ decisions: setup.decisionCalls.length, edges: setup.edges, journals: setup.journals,
      reviews: setup.review.mock.calls.length, decidedChecks: setup.decided.mock.calls.length,
      revalidations: setup.revalidate.mock.calls.length })
      .toEqual({ decisions: 2, edges: 1, journals: 1, reviews: 1, decidedChecks: 1, revalidations: 1 });
  });

  it('pricing attachment: an exact retry replays with one edge and one journal', async () => {
    setup.snapshot.mockResolvedValue(state([]));
    const body = { action: 'link_relationship', sourceDocumentId: 'schedule', targetDocumentId: 'contract',
      relationshipType: 'attached_to', requestId: 'attach-1', ...buildPrecedenceDecisionView(documents as never, [] as never) };
    expect((await request(body)).status).toBe(200);
    const retry = await request(body);
    expect(retry.status).toBe(200);
    expect({ edges: setup.edges, journals: setup.journals, revalidations: setup.revalidate.mock.calls.length })
      .toEqual({ edges: 1, journals: 1, revalidations: 1 });
  });

  it('a changed intent under the same request id is refused (409), with no second mutation', async () => {
    setup.snapshot.mockResolvedValueOnce(state([amends])).mockResolvedValue(state([]));
    const body = { action: 'delete_relationship', relationshipId: 'edge', requestId: 'unlink-2', reason: 'superseded',
      ...buildPrecedenceDecisionView(documents as never, [amends] as never) };
    expect((await request(body)).status).toBe(200);
    const changed = await request({ ...body, reason: 'a different reason' });
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ error: expect.stringMatching(/already used for a different decision/) });
    expect({ edges: setup.edges, journals: setup.journals, revalidations: setup.revalidate.mock.calls.length })
      .toEqual({ edges: 1, journals: 1, revalidations: 1 });
  });

  it('a project outside the actor\'s organization is refused before any receipt lookup or decision', async () => {
    setup.projectFound = false;
    setup.snapshot.mockResolvedValue(state([]));
    const response = await request({ action: 'delete_relationship', relationshipId: 'edge', requestId: 'unlink-3',
      ...buildPrecedenceDecisionView(documents as never, [] as never) });
    expect(response.status).toBe(404);
    expect({ lookups: setup.lookups, decisions: setup.decisionCalls.length }).toEqual({ lookups: 0, decisions: 0 });
  });

  it('a first request with no receipt still meets the state checks (an unknown edge is 404, nothing written)', async () => {
    setup.snapshot.mockResolvedValue(state([]));
    const response = await request({ action: 'delete_relationship', relationshipId: 'missing', requestId: 'unlink-4',
      ...buildPrecedenceDecisionView(documents as never, [] as never) });
    expect(response.status).toBe(404);
    expect({ lookups: setup.lookups, decisions: setup.decisionCalls.length }).toEqual({ lookups: 1, decisions: 0 });
  });
});
