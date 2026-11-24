/**
 * V1 authority closure, A-03 (route half). The independent audit found that
 * a precedence decision was not bound to its classification (a reclassified
 * document kept its rank 1) and that the mutation preceded a best-effort audit
 * event. Now:
 *   - any authority-status change retires that document's own selection;
 *   - set_governing / move / revert / set_authority_status stand only with
 *     their audit event; otherwise the prior state is restored and the request
 *     fails closed, with no revalidation.
 */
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

const ORG = 'org-1';
const PROJECT = 'project-1';

type Row = DocumentPrecedenceRecord & { organization_id: string };

function createAdmin(rows: Row[]) {
  const updates: Array<{ id: string; payload: Record<string, unknown> }> = [];
  const admin = {
    from(table: string) {
      if (table === 'projects') {
        return { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: PROJECT }, error: null }) }) }) }) };
      }
      assert.equal(table, 'documents');
      return {
        update(payload: Record<string, unknown>) {
          const predicates: Record<string, unknown> = {};
          const builder = {
            eq(column: string, value: unknown) { predicates[column] = value; return builder; },
            then(resolve: (value: { error: null }) => unknown) {
              const row = rows.find((candidate) => candidate.id === predicates.id
                && candidate.organization_id === predicates.organization_id);
              if (row) {
                Object.assign(row, payload);
                updates.push({ id: row.id, payload });
              }
              return Promise.resolve({ error: null }).then(resolve);
            },
          };
          return builder;
        },
      };
    },
  };
  return { admin, updates };
}

function snapshotOf(rows: Row[]) {
  const documents = rows.map((row) => ({ ...row }));
  return { documents, relationships: [], families: resolveDocumentPrecedence({ documents, relationships: [] }) };
}

function request(body: Record<string, unknown>) {
  return new Request(`http://localhost/api/projects/${PROJECT}/document-precedence`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
}

const sheet = (id: string, extra: Partial<Row> = {}): Row => ({
  id, organization_id: ORG, project_id: PROJECT, title: id, name: `${id}.pdf`, document_type: 'price_sheet',
  created_at: '2026-06-01T00:00:00.000Z', authority_status: 'active', operator_override_precedence: false, precedence_rank: null,
  ...extra,
});

let rows: Row[];
let updates: Array<{ id: string; payload: Record<string, unknown> }>;

beforeEach(() => {
  vi.clearAllMocks();
  getActorContextMock.mockResolvedValue({ ok: true, actor: { actorId: 'actor-1', organizationId: ORG, role: 'member' } });
  loadSnapshotMock.mockImplementation(async () => snapshotOf(rows));
  logActivityEventMock.mockResolvedValue({ ok: true });
});

function install(seed: Row[]) {
  rows = seed;
  const created = createAdmin(rows);
  updates = created.updates;
  getSupabaseAdminMock.mockReturnValue(created.admin);
}

describe('A-03: a precedence selection is bound to its classification', () => {
  it('reclassifying the rank-1 document to reference_only retires its override and rank', async () => {
    install([sheet('chosen', { operator_override_precedence: true, precedence_rank: 1 }),
      sheet('other', { operator_override_precedence: true, precedence_rank: 2 })]);
    const response = await PATCH(request({ action: 'set_authority_status', documentId: 'chosen', authorityStatus: 'reference_only' }),
      { params: Promise.resolve({ id: PROJECT }) });
    assert.equal(response.status, 200);
    const chosen = rows.find((row) => row.id === 'chosen')!;
    assert.equal(chosen.authority_status, 'reference_only');
    assert.equal(chosen.operator_override_precedence, false);
    assert.equal(chosen.precedence_rank, null);
    const body = await response.json() as { families: Array<{ family: string; governing_document_id: string | null }> };
    assert.equal(body.families.find((f) => f.family === 'rate_sheet')?.governing_document_id, 'other');
  });

  it('archiving and reactivating also retire the selection; an unchanged status keeps it', async () => {
    install([sheet('chosen', { operator_override_precedence: true, precedence_rank: 1 })]);
    await PATCH(request({ action: 'set_authority_status', documentId: 'chosen', authorityStatus: 'active' }),
      { params: Promise.resolve({ id: PROJECT }) });
    assert.equal(rows[0]!.precedence_rank, 1, 'unchanged status keeps the selection');
    await PATCH(request({ action: 'set_authority_status', documentId: 'chosen', authorityStatus: 'archived' }),
      { params: Promise.resolve({ id: PROJECT }) });
    assert.equal(rows[0]!.precedence_rank, null);
    assert.equal(rows[0]!.operator_override_precedence, false);
  });
});

describe('A-03: governance mutations require their audit event', () => {
  it('set_authority_status: a refused audit restores the prior state and fails closed without revalidation', async () => {
    install([sheet('chosen', { operator_override_precedence: true, precedence_rank: 1 })]);
    logActivityEventMock.mockResolvedValue({ ok: false, error: 'audit store unavailable' });
    const response = await PATCH(request({ action: 'set_authority_status', documentId: 'chosen', authorityStatus: 'reference_only' }),
      { params: Promise.resolve({ id: PROJECT }) });
    assert.equal(response.status, 503);
    assert.deepEqual(
      { status: rows[0]!.authority_status, override: rows[0]!.operator_override_precedence, rank: rows[0]!.precedence_rank },
      { status: 'active', override: true, rank: 1 },
    );
    assert.equal(requestRevalidationMock.mock.calls.length, 0);
  });

  it('set_governing: a refused audit restores every family document it reordered', async () => {
    install([sheet('a', { created_at: '2026-01-01T00:00:00.000Z' }), sheet('b', { created_at: '2026-02-01T00:00:00.000Z' })]);
    logActivityEventMock.mockResolvedValue({ ok: false, error: 'audit store unavailable' });
    const response = await PATCH(request({ action: 'set_governing', family: 'rate_sheet', documentId: 'a' }),
      { params: Promise.resolve({ id: PROJECT }) });
    assert.equal(response.status, 503);
    for (const row of rows) {
      assert.equal(row.operator_override_precedence, false, row.id);
      assert.equal(row.precedence_rank, null, row.id);
    }
    assert.ok(updates.length >= 4, 'mutation then compensation');
    assert.equal(requestRevalidationMock.mock.calls.length, 0);
  });

  it('control: an audited set_governing stands and requests revalidation', async () => {
    install([sheet('a', { created_at: '2026-01-01T00:00:00.000Z' }), sheet('b', { created_at: '2026-02-01T00:00:00.000Z' })]);
    const response = await PATCH(request({ action: 'set_governing', family: 'rate_sheet', documentId: 'a' }),
      { params: Promise.resolve({ id: PROJECT }) });
    assert.equal(response.status, 200);
    assert.equal(rows.find((row) => row.id === 'a')?.precedence_rank, 1);
    assert.equal(requestRevalidationMock.mock.calls.length, 1);
    assert.ok(logActivityEventMock.mock.calls.some(([event]) => event.event_type === 'governing_document_changed'));
  });

  it('a reference-only document chosen by set_governing still does not govern (shared predicate)', async () => {
    install([sheet('ref', { authority_status: 'reference_only' }), sheet('active', { created_at: '2026-01-01T00:00:00.000Z' })]);
    const response = await PATCH(request({ action: 'set_governing', family: 'rate_sheet', documentId: 'ref' }),
      { params: Promise.resolve({ id: PROJECT }) });
    const body = await response.json() as { families: Array<{ family: string; governing_document_id: string | null }> };
    assert.equal(rows.find((row) => row.id === 'ref')?.precedence_rank, 1);
    assert.equal(body.families.find((f) => f.family === 'rate_sheet')?.governing_document_id, 'active');
  });
});
