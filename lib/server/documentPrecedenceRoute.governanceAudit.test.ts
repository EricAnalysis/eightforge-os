/**
 * V1 authority final closure — precedence decisions over the atomic database
 * mutation (apply_document_precedence_decision).
 *
 * The database half (revision check, one transaction with the journal,
 * rollback on journal failure, project scoping, the closed direct-write
 * boundary) is proven in scripts/sql/verify-v1-atomic-authority.sql
 * (AT12-AT14). This file proves the route's half:
 *   - a selection is bound to its classification (reclassification retires
 *     the document's own override and rank);
 *   - an ineligible target is refused before any write;
 *   - a reorder that changes nothing writes nothing;
 *   - the journal names the RESULTING governor, computed from the proposed
 *     state, and is written in the same call as the update;
 *   - the expected state sent is the state the decision was computed on, and
 *     a concurrent change is a 409 with no revalidation.
 */
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { beforeEach, describe, it, vi } from 'vitest';

import { resolveDocumentPrecedence, type DocumentPrecedenceRecord } from '@/lib/documentPrecedence';

const {
  getActorContextMock, getSupabaseAdminMock, loadSnapshotMock, logActivityEventMock, requestRevalidationMock,
} = vi.hoisted(() => ({
  getActorContextMock: vi.fn(), getSupabaseAdminMock: vi.fn(), loadSnapshotMock: vi.fn(),
  logActivityEventMock: vi.fn(), requestRevalidationMock: vi.fn(),
}));

vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: getActorContextMock }));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: getSupabaseAdminMock }));
vi.mock('@/lib/server/documentPrecedence', () => ({ loadProjectDocumentPrecedenceSnapshot: loadSnapshotMock }));
vi.mock('@/lib/server/activity/logActivityEvent', () => ({ logActivityEvent: logActivityEventMock }));
vi.mock('@/lib/validator/revalidationRequests', () => ({ requestDocumentPrecedenceRevalidation: requestRevalidationMock }));

import { PATCH } from '@/app/api/projects/[id]/document-precedence/route';
import { buildPrecedenceDecisionView } from '@/lib/precedenceDecisionView';

const ORG = 'org-1';
const PROJECT = 'project-1';

type Row = DocumentPrecedenceRecord & { organization_id: string };
type Decision = { p_expected: Array<Record<string, unknown>>; p_updates: Array<Record<string, unknown>>;
  p_events: Array<{ event_type: string; new_value: Record<string, unknown> | null }> };

let rows: Row[];
let decisions: Decision[];
let rpcError: { code: string; message: string } | null;

function install(seed: Row[]) {
  rows = seed;
  decisions = [];
  rpcError = null;
  getSupabaseAdminMock.mockReturnValue({
    from(table: string) {
      assert.equal(table, 'projects', 'governance writes go through the atomic decision only');
      return { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: PROJECT }, error: null }) }) }) }) };
    },
    async rpc(name: string, args: Decision) {
      assert.equal(name, 'apply_document_precedence_decision');
      decisions.push(args);
      if (rpcError) return { data: null, error: rpcError };
      for (const update of args.p_updates) {
        const row = rows.find((candidate) => candidate.id === update.id)!;
        Object.assign(row, Object.fromEntries(Object.entries(update).filter(([key]) => key !== 'id')));
      }
      return { data: args.p_updates.length, error: null };
    },
  });
}

function snapshotOf(current: Row[]) {
  const documents = current.map((row) => ({ ...row }));
  return { documents, relationships: [], families: resolveDocumentPrecedence({ documents, relationships: [] }) };
}

// V1 final closure: what the UI sends (buildPrecedenceDecisionView over the
// documents it loaded) plus a request id; `raw` sends the body unchanged.
let requestSeq = 0;
function request(body: Record<string, unknown>, options: { raw?: boolean } = {}) {
  const full = options.raw ? body : {
    requestId: `request-${++requestSeq}`,
    ...buildPrecedenceDecisionView(rows, []),
    ...body,
  };
  return PATCH(new Request(`http://localhost/api/projects/${PROJECT}/document-precedence`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(full),
  }), { params: Promise.resolve({ id: PROJECT }) });
}

const sheet = (id: string, extra: Partial<Row> = {}): Row => ({
  id, organization_id: ORG, project_id: PROJECT, title: id, name: `${id}.pdf`, document_type: 'price_sheet',
  created_at: '2026-06-01T00:00:00.000Z', authority_status: 'active', operator_override_precedence: false, precedence_rank: null,
  current_source_sha256: createHash('sha256').update(id).digest('hex'),
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  getActorContextMock.mockResolvedValue({ ok: true, actor: { actorId: 'actor-1', organizationId: ORG, role: 'member' } });
  loadSnapshotMock.mockImplementation(async () => snapshotOf(rows));
});

describe('A-03: a precedence selection is bound to its classification', () => {
  it('reclassifying the rank-1 document to reference_only retires its override and rank, atomically journaled', async () => {
    install([sheet('chosen', { operator_override_precedence: true, precedence_rank: 1 }),
      sheet('other', { operator_override_precedence: true, precedence_rank: 2 })]);
    const response = await request({ action: 'set_authority_status', documentId: 'chosen', authorityStatus: 'reference_only' });
    assert.equal(response.status, 200);
    assert.deepEqual(decisions[0]!.p_updates, [{ id: 'chosen', authority_status: 'reference_only',
      operator_override_precedence: false, precedence_rank: null }]);
    assert.deepEqual(decisions[0]!.p_expected, [{ id: 'chosen', authority_status: 'active', operator_override_precedence: true,
      precedence_rank: 1, document_subtype: null }]);
    const body = await response.json() as { families: Array<{ family: string; governing_document_id: string | null }> };
    assert.equal(body.families.find((f) => f.family === 'rate_sheet')?.governing_document_id, 'other');
    assert.equal(logActivityEventMock.mock.calls.length, 0, 'no separate best-effort journal write');
  });

  it('an unchanged status keeps the selection and writes nothing', async () => {
    install([sheet('chosen', { operator_override_precedence: true, precedence_rank: 1 })]);
    const response = await request({ action: 'set_authority_status', documentId: 'chosen', authorityStatus: 'active' });
    assert.equal(response.status, 200);
    assert.equal(decisions.length, 0);
  });
});

describe('A-03: governance decisions are atomic with a truthful journal', () => {
  it('an ineligible governing target is refused before any write', async () => {
    install([sheet('ref', { authority_status: 'reference_only' }), sheet('active', { created_at: '2026-01-01T00:00:00.000Z' })]);
    const response = await request({ action: 'set_governing', family: 'rate_sheet', documentId: 'ref' });
    assert.equal(response.status, 409);
    assert.equal(decisions.length, 0);
    assert.equal(requestRevalidationMock.mock.calls.length, 0);
  });

  it('set_governing journals the resulting governor in the same call', async () => {
    install([sheet('a', { created_at: '2026-01-01T00:00:00.000Z' }), sheet('b', { created_at: '2026-02-01T00:00:00.000Z' })]);
    const response = await request({ action: 'set_governing', family: 'rate_sheet', documentId: 'a' });
    assert.equal(response.status, 200);
    const event = decisions[0]!.p_events.find((candidate) => candidate.event_type === 'governing_document_changed')!;
    assert.equal(event.new_value?.governing_document_id, 'a');
    assert.equal(event.new_value?.requested_document_id, 'a');
    assert.equal(rows.find((row) => row.id === 'a')?.precedence_rank, 1);
    assert.equal(requestRevalidationMock.mock.calls.length, 1);
  });

  it('a no-op reorder (moving the first document up) writes nothing', async () => {
    install([sheet('a', { operator_override_precedence: true, precedence_rank: 1, created_at: '2026-01-01T00:00:00.000Z' }),
      sheet('b', { operator_override_precedence: true, precedence_rank: 2, created_at: '2026-02-01T00:00:00.000Z' })]);
    const response = await request({ action: 'move', family: 'rate_sheet', documentId: 'a', direction: 'up' });
    assert.equal(response.status, 200);
    assert.equal(decisions.length, 0);
    assert.equal(requestRevalidationMock.mock.calls.length, 0);
  });

  it('a concurrent change of an affected document is a 409 with no revalidation', async () => {
    install([sheet('a', { created_at: '2026-01-01T00:00:00.000Z' }), sheet('b', { created_at: '2026-02-01T00:00:00.000Z' })]);
    rpcError = { code: '55000', message: 'document precedence changed concurrently' };
    const response = await request({ action: 'set_governing', family: 'rate_sheet', documentId: 'a' });
    assert.equal(response.status, 409);
    assert.equal(requestRevalidationMock.mock.calls.length, 0);
  });

  it('a database failure (journal or otherwise) is a 500 and the route applies nothing itself', async () => {
    install([sheet('a', { created_at: '2026-01-01T00:00:00.000Z' })]);
    rpcError = { code: '58000', message: 'journal unavailable' };
    const response = await request({ action: 'revert_to_automatic', family: 'rate_sheet' });
    assert.equal(response.status, 200, 'nothing to revert: no write attempted');
    install([sheet('a', { operator_override_precedence: true, precedence_rank: 1 })]);
    rpcError = { code: '58000', message: 'journal unavailable' };
    const failed = await request({ action: 'revert_to_automatic', family: 'rate_sheet' });
    assert.equal(failed.status, 500);
    assert.equal(rows[0]!.precedence_rank, 1);
    assert.equal(requestRevalidationMock.mock.calls.length, 0);
  });
});

// ── V1 final closure (Codex B-01, D-01A, D-02A) ────────────────────────────
type RelationshipDecision = { p_action: string; p_relationship: Record<string, unknown>; p_request_id: string;
  p_reviewed_sources: Record<string, string>; p_expected_documents: unknown[]; p_expected_relationship_ids: string[];
  p_events: Array<{ event_type: string; new_value: Record<string, unknown> | null }> };

function installRelationships(seed: Row[], relationships: Array<Record<string, unknown>>,
  outcome: { data?: unknown; error?: { code: string; message: string } | null } = {}) {
  rows = seed;
  const calls: Array<{ name: string; args: RelationshipDecision }> = [];
  loadSnapshotMock.mockImplementation(async () => {
    const documents = rows.map((row) => ({ ...row }));
    return { documents, relationships, families: resolveDocumentPrecedence({ documents, relationships: relationships as never }) };
  });
  getSupabaseAdminMock.mockReturnValue({
    from(table: string) {
      assert.equal(table, 'projects', 'relationship writes go through the atomic decision only');
      return { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: PROJECT }, error: null }) }) }) }) };
    },
    async rpc(name: string, args: RelationshipDecision) {
      if (name === 'authority_decision_receipt_kind') return { data: null, error: null };
      calls.push({ name, args });
      return { data: outcome.data ?? { relationship_id: 'rel-new', changed: true, replayed: false }, error: outcome.error ?? null };
    },
  });
  return calls;
}

describe('V1 final closure: decisions carry the reviewed view', () => {
  it('a decision without its view (request id, reviewed sources, expected state) is refused before any write', async () => {
    install([sheet('a'), sheet('b')]);
    const response = await request({ action: 'set_governing', family: 'rate_sheet', documentId: 'a' }, { raw: true });
    assert.equal(response.status, 400);
    assert.equal(decisions.length, 0);
  });

  it('the decision is sent with its request id, intent, the client view and the reviewed sources', async () => {
    install([sheet('a'), sheet('b')]);
    const response = await request({ action: 'set_governing', family: 'rate_sheet', documentId: 'a', requestId: 'intent-1' });
    assert.equal(response.status, 200);
    const sent = decisions[0] as unknown as Record<string, unknown>;
    assert.equal(sent.p_request_id, 'intent-1');
    assert.deepEqual(sent.p_intent, { action: 'set_governing', family: 'rate_sheet', documentId: 'a' });
    assert.deepEqual(sent.p_reviewed_sources, { a: sheet('a').current_source_sha256, b: sheet('b').current_source_sha256 });
    assert.equal((sent.p_expected_documents as unknown[]).length, 2);
    assert.deepEqual(sent.p_expected_relationship_ids, []);
  });

  it('a document whose source changed since review is a 409 that says so, with no revalidation', async () => {
    install([sheet('a'), sheet('b')]);
    rpcError = { code: '55000', message: 'reviewed source changed: the document source is no longer the one that was reviewed' };
    const response = await request({ action: 'set_governing', family: 'rate_sheet', documentId: 'a' });
    assert.equal(response.status, 409);
    assert.match((await response.json() as { error: string }).error, /source changed after it was reviewed/);
    assert.equal(requestRevalidationMock.mock.calls.length, 0);
  });
});

describe('V1 final closure D-01A: relationship decisions are one atomic, journaled write', () => {
  it('a link commits the edge and its journal in one call (no direct table write)', async () => {
    const calls = installRelationships([sheet('base'), sheet('sched')], []);
    const response = await request({ action: 'link_relationship', sourceDocumentId: 'sched', targetDocumentId: 'base',
      relationshipType: 'attached_to', requestId: 'link-1' });
    assert.equal(response.status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.name, 'apply_document_relationship_decision');
    const args = calls[0]!.args;
    assert.equal(args.p_action, 'link');
    assert.equal(args.p_request_id, 'link-1');
    assert.deepEqual(args.p_relationship, { source_document_id: 'sched', target_document_id: 'base', relationship_type: 'attached_to',
      reason: null, evidence_reference: null, forgewing_proposal_id: null });
    assert.equal(args.p_events[0]!.event_type, 'document_relationship_created');
    assert.deepEqual(args.p_reviewed_sources, { base: sheet('base').current_source_sha256, sched: sheet('sched').current_source_sha256 });
    assert.equal(requestRevalidationMock.mock.calls.length, 1);
  });

  it('an unlink commits the removal and its journal in one call', async () => {
    const relationship = { id: 'rel-1', project_id: PROJECT, source_document_id: 'sched', target_document_id: 'base',
      relationship_type: 'attached_to', created_by: 'actor-0', created_at: '2026-06-01T00:00:00Z' };
    const calls = installRelationships([sheet('base'), sheet('sched')], [relationship]);
    const response = await PATCH(new Request(`http://localhost/api/projects/${PROJECT}/document-precedence`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'delete_relationship', relationshipId: 'rel-1', requestId: 'unlink-1',
        ...buildPrecedenceDecisionView(rows, [relationship as never]) }),
    }), { params: Promise.resolve({ id: PROJECT }) });
    assert.equal(response.status, 200);
    assert.equal(calls[0]!.args.p_action, 'unlink');
    assert.deepEqual(calls[0]!.args.p_relationship, { id: 'rel-1', reason: null, evidence_reference: null });
    assert.deepEqual(calls[0]!.args.p_expected_relationship_ids, ['rel-1']);
    assert.equal(calls[0]!.args.p_events[0]!.event_type, 'document_relationship_changed');
  });

  it('a refused relationship decision (concurrent change, stale source) is a 409 with no revalidation', async () => {
    installRelationships([sheet('base'), sheet('sched')], [], { error: { code: '55000', message: 'document relationships changed concurrently' } });
    const response = await request({ action: 'link_relationship', sourceDocumentId: 'sched', targetDocumentId: 'base',
      relationshipType: 'attached_to' });
    assert.equal(response.status, 409);
    assert.equal(requestRevalidationMock.mock.calls.length, 0);
  });

  // V1 remaining acceptance gaps: a replay re-requests the committed decision's
  // revalidation so a follow-up the original missed (it failed after commit) is
  // recovered. The request is idempotent: triggerProjectValidation skips a run
  // whose inputs are unchanged or already in flight, so nothing is duplicated.
  it('a replayed relationship request re-requests its (idempotent) revalidation', async () => {
    installRelationships([sheet('base'), sheet('sched')], [], { data: { relationship_id: 'rel-new', changed: true, replayed: true } });
    const response = await request({ action: 'link_relationship', sourceDocumentId: 'sched', targetDocumentId: 'base',
      relationshipType: 'attached_to', requestId: 'link-1' });
    assert.equal(response.status, 200);
    assert.equal((await response.json() as { replayed?: boolean }).replayed, true);
    assert.equal(requestRevalidationMock.mock.calls.length, 1);
  });
});
