/**
 * V1 final authority acceptance V1-R1 and the remaining replay windows (Codex
 * corrected acceptance): an exact retry of a committed relationship decision
 * reaches the durable receipt through the real route, recovers follow-up work
 * the original request did not finish, and duplicates none.
 *
 * The mocks model the durable mechanisms:
 * - apply_document_relationship_decision's receipt: keyed on (organization,
 *   request id), a digest over the decision arguments other than the journal;
 *   the same digest replays, a different one is 55000;
 * - forgewing proposal review: one final review per proposal; a later attempt
 *   is 'already_decided' (the database's unique final-review rule);
 * - revalidation: triggerProjectValidation skips a run whose inputs are
 *   unchanged since the last completed run (the inputs-snapshot hash).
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
  finalReviews: new Set<string>(),
  recordedReviews: 0,
  validationRuns: 0,
  lastRunInputs: null as string | null,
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
const linkBody = (requestId: string, extra: Record<string, unknown> = {}) => ({ action: 'link_relationship',
  sourceDocumentId: 'amendment', targetDocumentId: 'contract', relationshipType: 'amends', forgewingProposalId: 'proposal-1',
  requestId, ...buildPrecedenceDecisionView(documents as never, [] as never), ...extra });

beforeEach(() => {
  setup.receipts.clear();
  setup.decisionCalls.length = 0;
  setup.lookups = 0;
  setup.edges = 0;
  setup.journals = 0;
  setup.finalReviews.clear();
  setup.recordedReviews = 0;
  setup.validationRuns = 0;
  setup.lastRunInputs = null;
  setup.projectFound = true;
  setup.snapshot.mockReset();
  setup.decided.mockReset().mockImplementation(async (_admin: unknown, params: { proposalId: string }) =>
    setup.finalReviews.has(params.proposalId));
  setup.review.mockReset().mockImplementation(async (_admin: unknown, params: { proposalId: string }) => {
    if (setup.finalReviews.has(params.proposalId)) return { status: 'already_decided' };
    setup.finalReviews.add(params.proposalId);
    setup.recordedReviews += 1;
    return { status: 'recorded', reviewId: `review-${setup.recordedReviews}` };
  });
  setup.revalidate.mockReset().mockImplementation(async () => {
    const inputs = `edges:${setup.edges}`;
    if (setup.lastRunInputs === inputs) return { status: 'skipped', reason: 'unchanged' };
    setup.lastRunInputs = inputs;
    setup.validationRuns += 1;
    return { status: 'triggered', mode: 'sync', inputsSnapshotHash: inputs };
  });
});

describe('V1-R1: an exact relationship retry returns the committed outcome', () => {
  it('unlink: the retry after the edge is gone replays (not 404); one edge change, one journal, one validation run', async () => {
    setup.snapshot.mockResolvedValueOnce(state([amends])).mockResolvedValue(state([]));
    const body = { action: 'delete_relationship', relationshipId: 'edge', requestId: 'unlink-1',
      ...buildPrecedenceDecisionView(documents as never, [amends] as never) };
    const initial = await request(body);
    expect(initial.status, await initial.clone().text()).toBe(200);
    const retry = await request(body);
    expect(retry.status, await retry.clone().text()).toBe(200);
    expect((await retry.json()).replayed).toBe(true);
    expect({ decisions: setup.decisionCalls.length, edges: setup.edges, journals: setup.journals,
      validationRuns: setup.validationRuns }).toEqual({ decisions: 2, edges: 1, journals: 1, validationRuns: 1 });
  });

  it('proposal-backed link: the retry after acceptance replays (not 409); one final review, one validation run', async () => {
    setup.snapshot.mockResolvedValue(state([]));
    const body = linkBody('link-1');
    expect((await request(body)).status).toBe(200);
    const retry = await request(body);
    expect(retry.status, await retry.clone().text()).toBe(200);
    const json = await retry.json();
    expect(json).toMatchObject({ replayed: true, proposalReview: 'already_decided' });
    expect({ edges: setup.edges, journals: setup.journals, recordedReviews: setup.recordedReviews,
      validationRuns: setup.validationRuns }).toEqual({ edges: 1, journals: 1, recordedReviews: 1, validationRuns: 1 });
  });

  it('pricing attachment: an exact retry replays with one edge and one journal', async () => {
    setup.snapshot.mockResolvedValue(state([]));
    const body = { action: 'link_relationship', sourceDocumentId: 'schedule', targetDocumentId: 'contract',
      relationshipType: 'attached_to', requestId: 'attach-1', ...buildPrecedenceDecisionView(documents as never, [] as never) };
    expect((await request(body)).status).toBe(200);
    expect((await request(body)).status).toBe(200);
    expect({ edges: setup.edges, journals: setup.journals, validationRuns: setup.validationRuns })
      .toEqual({ edges: 1, journals: 1, validationRuns: 1 });
  });

  it('a changed intent under the same request id is refused (409), with no second mutation', async () => {
    setup.snapshot.mockResolvedValueOnce(state([amends])).mockResolvedValue(state([]));
    const body = { action: 'delete_relationship', relationshipId: 'edge', requestId: 'unlink-2', reason: 'superseded',
      ...buildPrecedenceDecisionView(documents as never, [amends] as never) };
    expect((await request(body)).status).toBe(200);
    const changed = await request({ ...body, reason: 'a different reason' });
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ error: expect.stringMatching(/already used for a different decision/) });
    expect({ edges: setup.edges, journals: setup.journals }).toEqual({ edges: 1, journals: 1 });
  });

  it('a project outside the actor’s organization is refused before any receipt lookup or decision', async () => {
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
    expect(setup.decisionCalls.length).toBe(0);
  });
});

// The acceptance audit's remaining windows (independentV1RouteRetry fixture).
describe('remaining replay windows: overlap and post-commit failures', () => {
  it('an overlapping identical proposal request that sees the proposal decided reaches the committed outcome (not 409)', async () => {
    setup.snapshot.mockResolvedValue(state([]));
    let release!: () => void;
    let atProposal!: () => void;
    const reached = new Promise<void>((resolve) => { atProposal = resolve; });
    setup.decided.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
      atProposal();
      release = () => resolve(setup.finalReviews.has('proposal-1'));
    }));
    const body = linkBody('overlap-1');
    const contender = request(body); // its receipt probe found nothing; it now waits at the proposal check
    await reached;
    const committed = await request(body); // the identical request commits meanwhile
    expect(committed.status).toBe(200);
    release();
    const raced = await contender;
    expect(raced.status, await raced.clone().text()).toBe(200);
    expect((await raced.json()).replayed).toBe(true);
    expect({ edges: setup.edges, journals: setup.journals, recordedReviews: setup.recordedReviews,
      validationRuns: setup.validationRuns }).toEqual({ edges: 1, journals: 1, recordedReviews: 1, validationRuns: 1 });
  });

  it('a refresh failure after a committed unlink: the retry replays and its validation run still happens once', async () => {
    setup.snapshot.mockResolvedValueOnce(state([amends]))
      .mockRejectedValueOnce(new Error('synthetic post-commit refresh failure')).mockResolvedValue(state([]));
    const body = { action: 'delete_relationship', relationshipId: 'edge', requestId: 'unlink-refresh-fault',
      ...buildPrecedenceDecisionView(documents as never, [amends] as never) };
    expect((await request(body)).status).toBe(500);
    const retry = await request(body);
    expect(retry.status).toBe(200);
    expect((await retry.json()).replayed).toBe(true);
    expect({ edges: setup.edges, journals: setup.journals, validationRuns: setup.validationRuns })
      .toEqual({ edges: 1, journals: 1, validationRuns: 1 });
  });

  it('a proposal-review failure after a committed link: the retry records the missed review and runs validation once', async () => {
    setup.snapshot.mockResolvedValue(state([]));
    setup.review.mockImplementationOnce(async () => { throw new Error('synthetic proposal persistence failure'); });
    const body = linkBody('proposal-review-fault');
    expect((await request(body)).status).toBe(500);
    expect(setup.recordedReviews).toBe(0);
    const retry = await request(body);
    expect(retry.status, await retry.clone().text()).toBe(200);
    expect(await retry.json()).toMatchObject({ replayed: true, proposalReview: 'recorded' });
    const again = await request(body); // a repeated retry completes nothing twice
    expect(again.status).toBe(200);
    expect({ edges: setup.edges, journals: setup.journals, recordedReviews: setup.recordedReviews,
      validationRuns: setup.validationRuns }).toEqual({ edges: 1, journals: 1, recordedReviews: 1, validationRuns: 1 });
  });

  it('overlapping retries after a review failure record exactly one review', async () => {
    setup.snapshot.mockResolvedValue(state([]));
    setup.review.mockImplementationOnce(async () => { throw new Error('synthetic proposal persistence failure'); });
    const body = linkBody('proposal-review-overlap');
    expect((await request(body)).status).toBe(500);
    const [first, second] = await Promise.all([request(body), request(body)]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect({ edges: setup.edges, recordedReviews: setup.recordedReviews }).toEqual({ edges: 1, recordedReviews: 1 });
  });
});
