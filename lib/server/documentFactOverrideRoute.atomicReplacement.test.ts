/**
 * V1 authority final closure — the correction route over the atomic,
 * source-bound database mutation (apply_document_fact_correction).
 *
 * Atomicity, predecessor checking, journal rollback, idempotent retry, source
 * binding and the closed direct-write boundary are proven against PostgreSQL
 * in scripts/sql/verify-v1-atomic-authority.sql (AT1-AT15). This file proves
 * the route's half: typed values are refused before any write, the route
 * sends the predecessor set across aliases, a request id and the journal
 * payload, maps refusals to honest statuses, and requests revalidation only
 * after a committed (non-replayed) write. The guarded overlay serves only a
 * correction bound to the current source.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, vi } from 'vitest';

const {
  getActorContextMock, getSupabaseAdminMock, requestRevalidationMock,
} = vi.hoisted(() => ({
  getActorContextMock: vi.fn(), getSupabaseAdminMock: vi.fn(), requestRevalidationMock: vi.fn(),
}));

vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: getActorContextMock }));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: getSupabaseAdminMock }));
vi.mock('@/lib/validator/revalidationRequests', () => ({ requestFactOverrideRevalidation: requestRevalidationMock }));

import { POST } from '@/app/api/documents/[id]/facts/override/route';

const ORG = 'org-1';
const DOC = 'doc-1';

type Row = Record<string, unknown>;

function createAdmin(seed: { overrides: Row[]; rpc?: (args: Row) => { data: unknown; error: { code: string; message: string } | null } }) {
  const rpcCalls: Array<{ name: string; args: Row }> = [];
  const tables: Record<string, Row[]> = {
    documents: [{ id: DOC, organization_id: ORG, project_id: 'project-1', title: 'Contract', name: 'contract.pdf' }],
    document_fact_overrides: seed.overrides,
    document_extractions: [],
  };
  const query = (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    const rows = () => tables[table]!.filter((row) => filters.every((filter) => filter(row)));
    const builder: Record<string, unknown> = {
      select() { return builder; },
      eq(column: string, value: unknown) { filters.push((row) => row[column] === value); return builder; },
      in(column: string, values: unknown[]) { filters.push((row) => values.includes(row[column])); return builder; },
      not(column: string, _op: string, value: unknown) { filters.push((row) => row[column] !== value); return builder; },
      order() { return builder; },
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      then(resolve: (value: unknown) => unknown) { return Promise.resolve({ data: rows(), error: null }).then(resolve); },
      insert() { throw new Error('direct insert: the route must write through the atomic RPC'); },
      update() { throw new Error('direct update: the route must write through the atomic RPC'); },
      delete() { throw new Error('direct delete: the route must write through the atomic RPC'); },
    };
    return builder;
  };
  const admin = {
    from: (table: string) => query(table),
    rpc: async (name: string, args: Row) => {
      rpcCalls.push({ name, args });
      return seed.rpc ? seed.rpc(args) : { data: [{ override_id: args.p_override_id, replayed: false,
        reviewed_source_sha256: 'a'.repeat(64), supersedes_override_id: (args.p_expected_active_ids as string[])[0] ?? null,
        value_json: args.p_value_json, created_at: '2026-11-24T00:00:00Z' }], error: null };
    },
  };
  return { admin, rpcCalls };
}

const active = (id: string, field: string, value: unknown): Row => ({
  id, organization_id: ORG, document_id: DOC, field_key: field, value_json: value, raw_value: null, action_type: 'correct',
  reason: 'signed copy', created_by: 'actor-0', created_at: '2026-11-01T00:00:00Z', is_active: true, supersedes_override_id: null,
});

// V1 final closure: the UI sends the source it reviewed (overridable per test).
const REVIEWED = 'a'.repeat(64);
function post(body: Record<string, unknown>) {
  return POST(new Request(`http://localhost/api/documents/${DOC}/facts/override`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reviewedSourceSha256: REVIEWED, ...body }),
  }) as never, { params: Promise.resolve({ id: DOC }) });
}

let rpcCalls: Array<{ name: string; args: Row }>;
function install(seed: Parameters<typeof createAdmin>[0]) {
  const created = createAdmin(seed);
  rpcCalls = created.rpcCalls;
  getSupabaseAdminMock.mockReturnValue(created.admin);
}

beforeEach(() => {
  vi.clearAllMocks();
  getActorContextMock.mockResolvedValue({ ok: true, actor: { actorId: 'actor-1', organizationId: ORG, role: 'member' } });
});

describe('correction route over the atomic source-bound mutation', () => {
  it('sends one atomic call with the predecessor set across aliases, a request id and the journal payload', async () => {
    install({ overrides: [active('old', 'vendor_name', 'Acme')] });
    const response = await post({ fieldKey: 'contractor_name', valueJson: 'Acme Co', actionType: 'correct', requestId: 'req-1' });
    assert.equal(response.status, 200);
    assert.equal(rpcCalls.length, 1);
    const args = rpcCalls[0]!.args;
    assert.equal(rpcCalls[0]!.name, 'apply_document_fact_correction');
    assert.deepEqual(args.p_expected_active_ids, ['old']);
    assert.ok((args.p_alias_keys as string[]).includes('vendor_name'));
    assert.equal(args.p_request_id, 'req-1');
    assert.equal((args.p_old_value as Row).override_id, 'old');
    assert.equal((args.p_new_value as Row).override_id, args.p_override_id);
    const body = await response.json() as { reviewedSourceSha256: string };
    assert.equal(body.reviewedSourceSha256, 'a'.repeat(64));
    assert.equal(requestRevalidationMock.mock.calls.length, 1);
  });

  it('V1 operator authority integrity S1: a ceiling correction under either key supersedes every active ceiling correction and is stored as nte_amount', async () => {
    install({ overrides: [active('by-page', 'contract_ceiling', 900000), active('by-api', 'nte_amount', 833640), active('other', 'vendor_name', 'Acme')] });
    const response = await post({ fieldKey: 'contract_ceiling', valueJson: 840000, actionType: 'correct', requestId: 'req-ceiling' });
    assert.equal(response.status, 200);
    const args = rpcCalls[0]!.args;
    assert.equal(args.p_field_key, 'nte_amount');
    assert.deepEqual([...(args.p_alias_keys as string[])].sort(), ['contract_ceiling', 'nte_amount']);
    assert.deepEqual([...(args.p_expected_active_ids as string[])].sort(), ['by-api', 'by-page']);
    const body = await response.json() as { override: { fieldKey: string } };
    assert.equal(body.override.fieldKey, 'nte_amount');
  });

  it('V1 operator authority integrity S1: a non-ceiling field keeps its own key and predecessor set', async () => {
    install({ overrides: [active('by-page', 'contract_ceiling', 900000), active('date', 'effective_date', '2026-01-01')] });
    const response = await post({ fieldKey: 'effective_date', valueJson: '2026-02-01', actionType: 'correct', requestId: 'req-date' });
    assert.equal(response.status, 200);
    const args = rpcCalls[0]!.args;
    assert.equal(args.p_field_key, 'effective_date');
    assert.deepEqual(args.p_expected_active_ids, ['date']);
  });

  it('V1 final closure B-01: a correction without the reviewed source is refused before any write', async () => {
    install({ overrides: [active('old', 'nte_amount', 150000)] });
    const response = await post({ fieldKey: 'nte_amount', valueJson: 175000, actionType: 'correct', reviewedSourceSha256: null });
    assert.equal(response.status, 400);
    assert.equal(rpcCalls.length, 0);
  });

  it('V1 final closure B-01: the reviewed source is sent, and a changed source is a 409 that says so', async () => {
    install({ overrides: [active('old', 'nte_amount', 150000)],
      rpc: () => ({ data: null, error: { code: '55000', message: 'reviewed source changed: the document source is no longer the one that was reviewed' } }) });
    const response = await post({ fieldKey: 'nte_amount', valueJson: 175000, actionType: 'correct', reviewedSourceSha256: 'c'.repeat(64) });
    assert.equal(response.status, 409);
    assert.equal(rpcCalls[0]!.args.p_reviewed_source_sha256, 'c'.repeat(64));
    assert.match((await response.json() as { error: string }).error, /source changed after this value was reviewed/);
    assert.equal(requestRevalidationMock.mock.calls.length, 0);
  });

  it('a concurrent change (55000) is a 409 and requests no revalidation', async () => {
    install({ overrides: [active('old', 'nte_amount', 150000)],
      rpc: () => ({ data: null, error: { code: '55000', message: 'correction predecessor changed' } }) });
    const response = await post({ fieldKey: 'nte_amount', valueJson: 175000, actionType: 'correct' });
    assert.equal(response.status, 409);
    assert.equal(requestRevalidationMock.mock.calls.length, 0);
  });

  it('a document without a verified source cannot be corrected (409 with the reason)', async () => {
    install({ overrides: [], rpc: () => ({ data: null, error: { code: '55000', message: 'correction requires a current verified source' } }) });
    const response = await post({ fieldKey: 'nte_amount', valueJson: 175000, actionType: 'correct' });
    assert.equal(response.status, 409);
    assert.match((await response.json() as { error: string }).error, /verified source/);
  });

  it('a database failure (journal or otherwise) is a 500 with nothing applied by the route', async () => {
    install({ overrides: [], rpc: () => ({ data: null, error: { code: '58000', message: 'journal unavailable' } }) });
    const response = await post({ fieldKey: 'nte_amount', valueJson: 175000, actionType: 'correct' });
    assert.equal(response.status, 500);
    assert.equal(requestRevalidationMock.mock.calls.length, 0);
  });

  it('a replayed request returns the recorded correction and does not revalidate twice', async () => {
    install({ overrides: [], rpc: (args) => ({ data: [{ override_id: 'first', replayed: true, reviewed_source_sha256: 'a'.repeat(64),
      supersedes_override_id: null, value_json: args.p_value_json, created_at: '2026-11-24T00:00:00Z' }], error: null }) });
    const response = await post({ fieldKey: 'nte_amount', valueJson: 175000, actionType: 'correct', requestId: 'req-1' });
    assert.equal(response.status, 200);
    assert.equal((await response.json() as { replayed: boolean }).replayed, true);
    assert.equal(requestRevalidationMock.mock.calls.length, 0);
  });

  it('re-approval re-binds the active value without a new value', async () => {
    install({ overrides: [active('old', 'nte_amount', 150000)] });
    const response = await post({ fieldKey: 'nte_amount', actionType: 'correct', reapprove: true });
    assert.equal(response.status, 200);
    assert.equal(rpcCalls[0]!.args.p_reapprove, true);
    assert.equal(rpcCalls[0]!.args.p_value_json, 150000);
  });

  it('re-approval of a stored value that fails the typed check is refused before any write', async () => {
    install({ overrides: [active('old', 'expiration_date', 'next tuesday')] });
    const response = await post({ fieldKey: 'expiration_date', actionType: 'correct', reapprove: true });
    assert.equal(response.status, 409);
    assert.equal(rpcCalls.length, 0);
  });

  it('re-approval with nothing active is refused before any write', async () => {
    install({ overrides: [] });
    const response = await post({ fieldKey: 'nte_amount', actionType: 'correct', reapprove: true });
    assert.equal(response.status, 409);
    assert.equal(rpcCalls.length, 0);
  });
});

describe('rejected input never reaches the database', () => {
  for (const [fieldKey, valueJson] of [
    ['effective_date', 'next tuesday'], ['expiration_date', '2026-02-30'], ['contract_date', 20260101],
    ['nte_amount', 'about a million'], ['nte_amount', -5], ['nte_amount', 0],
  ] as const) {
    it(`${fieldKey} = ${JSON.stringify(valueJson)} is refused before any write`, async () => {
      install({ overrides: [active('old', fieldKey, fieldKey === 'nte_amount' ? 150000 : '2026-01-01')] });
      const response = await post({ fieldKey, valueJson, actionType: 'correct' });
      assert.equal(response.status, 400);
      assert.equal(rpcCalls.length, 0);
    });
  }
});

describe('the guarded overlay serves only a correction bound to the current source', () => {
  const sha = (c: string) => c.repeat(64);
  const authority = async (overrides: Row[], currentSha: string | null) => {
    const { overlayHumanCorrections } = await import('@/lib/canonical/governedFacts');
    const read = { status: 'read', documents: [{ documentId: DOC, status: 'complete', coverage: 'complete', facts: [], withheld: [],
      duplicateOfDocumentId: null, publicationId: 'p', generationId: 'g', sourceSha256: currentSha }] };
    return overlayHumanCorrections(read as never, overrides as never);
  };
  const correction = (reviewed: string | null) => ({ ...active('o1', 'effective_date', '2026-03-01'), reviewed_source_sha256: reviewed });
  const period = async (corrections: unknown[]) => {
    const { resolveCanonicalProjectTruthSections } = await import('@/lib/projectFacts');
    const governedAuthority = {
      rateAuthority: { state: 'none' as const, governingRows: 0, verifiedScopedRows: 0, reviewRequiredRows: 0, incompleteDocumentIds: [] },
      completeness: { state: 'incomplete', reasons: [], counts: { documents: 1, contributing: 1, complete: 0, partial: 0, unproven: 0,
        nonserving: 0, duplicates: 0, verifiedFacts: 0, withheldFacts: 0 } },
      documents: [{ documentId: DOC, status: 'stale', coverage: 'nonserving', facts: [], withheld: [], duplicateOfDocumentId: null }],
      corrections,
    };
    return resolveCanonicalProjectTruthSections({ documents: [{ id: DOC, title: 'Contract', name: 'contract.pdf',
      document_type: 'contract', created_at: '2026-01-01T00:00:00Z' }] as never, governedAuthority: governedAuthority as never })
      .flatMap((section) => section.rows).find((row) => row.key === 'contract_period') ?? null;
  };

  it('bound to the current source: served', async () => {
    const corrections = await authority([correction(sha('a'))], sha('a'));
    assert.equal(corrections[0]!.sourceBinding, 'current');
    assert.match(String((await period(corrections))?.value ?? ''), /2026/);
  });

  it('source replaced since review: held (history kept, not served)', async () => {
    const corrections = await authority([correction(sha('a'))], sha('b'));
    assert.equal(corrections[0]!.sourceBinding, 'source_changed');
    assert.equal((await period(corrections))?.value, 'Unavailable');
  });

  it('unbound (recorded before source binding): held', async () => {
    const corrections = await authority([correction(null)], sha('a'));
    assert.equal(corrections[0]!.sourceBinding, 'unbound');
    assert.equal((await period(corrections))?.value, 'Unavailable');
  });

  it('a stored non-date correction serves nothing even when bound', async () => {
    const corrections = await authority([{ ...correction(sha('a')), value_json: 'next tuesday' }], sha('a'));
    assert.equal((await period(corrections))?.value, 'Unavailable');
  });
});
