/**
 * V1 authority closure, A-05: a human correction replacement must never leave
 * the field without its active assertion, must carry a value valid for the
 * field, and must stand only with its audit event.
 *
 * The fake enforces the production partial unique index (one active override
 * per organization, document and field).
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, vi } from 'vitest';

const {
  getActorContextMock, getSupabaseAdminMock, logActivityEventMock, requestRevalidationMock,
} = vi.hoisted(() => ({
  getActorContextMock: vi.fn(), getSupabaseAdminMock: vi.fn(), logActivityEventMock: vi.fn(), requestRevalidationMock: vi.fn(),
}));

vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: getActorContextMock }));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: getSupabaseAdminMock }));
vi.mock('@/lib/server/activity/logActivityEvent', () => ({ logActivityEvent: logActivityEventMock }));
vi.mock('@/lib/validator/revalidationRequests', () => ({ requestFactOverrideRevalidation: requestRevalidationMock }));

import { POST } from '@/app/api/documents/[id]/facts/override/route';

const ORG = 'org-1';
const DOC = 'doc-1';

type Row = Record<string, unknown>;

function createDb(seed: { overrides: Row[]; failInsert?: boolean }) {
  const tables: Record<string, Row[]> = {
    documents: [{ id: DOC, organization_id: ORG, project_id: 'project-1', title: 'Contract', name: 'contract.pdf' }],
    document_fact_overrides: seed.overrides,
    document_extractions: [],
  };
  let sequence = 0;
  const query = (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    let mode: 'select' | 'update' | 'delete' = 'select';
    let patch: Row = {};
    const rows = () => tables[table]!.filter((row) => filters.every((filter) => filter(row)));
    const run = () => {
      if (mode === 'update') {
        const targets = rows();
        const after = tables[table]!.map((row) => (targets.includes(row) ? { ...row, ...patch } : row));
        if (table === 'document_fact_overrides' && violatesOneActive(after)) {
          return { data: null, error: { code: '23505', message: 'one active override per field' } };
        }
        for (const row of targets) Object.assign(row, patch);
        return { data: targets, error: null };
      }
      if (mode === 'delete') {
        const targets = rows();
        tables[table] = tables[table]!.filter((row) => !targets.includes(row));
        return { data: targets, error: null };
      }
      return { data: rows(), error: null };
    };
    const builder: Record<string, unknown> = {
      select() { return builder; },
      eq(column: string, value: unknown) { filters.push((row) => row[column] === value); return builder; },
      in(column: string, values: unknown[]) { filters.push((row) => values.includes(row[column])); return builder; },
      not(column: string, _op: string, value: unknown) { filters.push((row) => row[column] !== value); return builder; },
      order() { return builder; },
      update(values: Row) { mode = 'update'; patch = values; return builder; },
      delete() { mode = 'delete'; return builder; },
      maybeSingle: async () => { const result = run(); return { data: (result.data as Row[] | null)?.[0] ?? null, error: result.error }; },
      then(resolve: (value: unknown) => unknown) { return Promise.resolve(run()).then(resolve); },
      insert(values: Row) {
        const single = async () => {
          if (seed.failInsert) return { data: null, error: { code: 'XX000', message: 'insert failed' } };
          sequence += 1;
          const row = { id: `new-${sequence}`, created_at: '2026-11-24T00:00:00Z', ...values };
          const after = [...tables[table]!, row];
          if (violatesOneActive(after)) return { data: null, error: { code: '23505', message: 'one active override per field' } };
          tables[table]!.push(row);
          return { data: row, error: null };
        };
        return { select: () => ({ single }) };
      },
    };
    return builder;
  };
  return { tables, admin: { from: (table: string) => query(table) } };
}

function violatesOneActive(rows: Row[]): boolean {
  const keys = rows.filter((row) => row.is_active === true).map((row) => `${row.organization_id}|${row.document_id}|${row.field_key}`);
  return new Set(keys).size !== keys.length;
}

const active = (id: string, field: string, value: unknown): Row => ({
  id, organization_id: ORG, document_id: DOC, field_key: field, value_json: value, raw_value: null, action_type: 'correct',
  reason: 'signed copy', created_by: 'actor-0', created_at: '2026-11-01T00:00:00Z', is_active: true, supersedes_override_id: null,
});

function post(body: Record<string, unknown>) {
  return POST(new Request(`http://localhost/api/documents/${DOC}/facts/override`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }) as never, { params: Promise.resolve({ id: DOC }) });
}

let db: ReturnType<typeof createDb>;
function install(seed: Parameters<typeof createDb>[0]) {
  db = createDb(seed);
  getSupabaseAdminMock.mockReturnValue(db.admin);
}
const activeRows = () => db.tables.document_fact_overrides!.filter((row) => row.is_active === true);

beforeEach(() => {
  vi.clearAllMocks();
  getActorContextMock.mockResolvedValue({ ok: true, actor: { actorId: 'actor-1', organizationId: ORG, role: 'member' } });
  logActivityEventMock.mockResolvedValue({ ok: true });
});

describe('A-05: correction replacement keeps exactly one active assertion', () => {
  it('a successful replacement supersedes the previous correction (history kept)', async () => {
    install({ overrides: [active('old', 'nte_amount', 150000)] });
    const response = await post({ fieldKey: 'nte_amount', valueJson: 175000, actionType: 'correct', reason: 'amendment 1' });
    assert.equal(response.status, 200);
    assert.deepEqual(activeRows().map((row) => [row.value_json, row.supersedes_override_id]), [[175000, 'old']]);
    assert.equal(db.tables.document_fact_overrides!.length, 2);
    assert.equal(requestRevalidationMock.mock.calls.length, 1);
  });

  it('a failed replacement insert restores the previous active correction', async () => {
    install({ overrides: [active('old', 'nte_amount', 150000)], failInsert: true });
    const response = await post({ fieldKey: 'nte_amount', valueJson: 175000, actionType: 'correct' });
    assert.equal(response.status, 500);
    assert.deepEqual(activeRows().map((row) => row.id), ['old']);
    assert.equal(requestRevalidationMock.mock.calls.length, 0);
  });

  it('a refused audit event removes the replacement and restores the previous correction', async () => {
    install({ overrides: [active('old', 'effective_date', '2026-01-01')] });
    logActivityEventMock.mockResolvedValue({ ok: false, error: 'audit store unavailable' });
    const response = await post({ fieldKey: 'effective_date', valueJson: '2026-02-01', actionType: 'correct' });
    assert.equal(response.status, 503);
    assert.deepEqual(activeRows().map((row) => [row.id, row.value_json]), [['old', '2026-01-01']]);
    assert.equal(db.tables.document_fact_overrides!.length, 1, 'the unaudited row does not persist');
    assert.equal(requestRevalidationMock.mock.calls.length, 0);
  });
});

describe('A-05: the guarded date overlay serves only a calendar date', () => {
  const period = async (value: unknown) => {
    const { resolveCanonicalProjectTruthSections } = await import('@/lib/projectFacts');
    const contract = { id: DOC, title: 'Contract', name: 'contract.pdf', document_type: 'contract', created_at: '2026-01-01T00:00:00Z',
      intelligence_trace: { classification: { family: 'contract' } } };
    const governedAuthority = {
      rateAuthority: { state: 'none' as const, governingRows: 0, verifiedScopedRows: 0, reviewRequiredRows: 0, incompleteDocumentIds: [] },
      completeness: { state: 'incomplete', reasons: [], counts: { documents: 1, contributing: 1, complete: 0, partial: 0, unproven: 0,
        nonserving: 0, duplicates: 0, verifiedFacts: 0, withheldFacts: 0 } },
      documents: [{ documentId: DOC, status: 'stale', coverage: 'nonserving', facts: [], withheld: [], duplicateOfDocumentId: null }],
      corrections: [{ documentId: DOC, fieldKey: 'effective_date', overrideId: 'o1', value, displaySource: 'human_corrected', machine: 'withheld' }],
    };
    return resolveCanonicalProjectTruthSections({ documents: [contract] as never, governedAuthority: governedAuthority as never })
      .flatMap((section) => section.rows).find((row) => row.key === 'contract_period') ?? null;
  };

  it('an authorized calendar-date correction is served', async () => {
    assert.match(String((await period('2026-03-01'))?.value ?? ''), /2026/);
  });

  it('a stored non-date correction serves nothing', async () => {
    assert.equal((await period('next tuesday'))?.value, 'Unavailable');
  });
});

describe('A-05: rejected input never touches the active correction', () => {
  for (const [fieldKey, valueJson] of [
    ['effective_date', 'next tuesday'], ['expiration_date', '2026-02-30'], ['contract_date', 20260101],
    ['nte_amount', 'about a million'], ['nte_amount', -5], ['nte_amount', 0],
  ] as const) {
    it(`${fieldKey} = ${JSON.stringify(valueJson)} is refused before any write`, async () => {
      install({ overrides: [active('old', fieldKey, fieldKey === 'nte_amount' ? 150000 : '2026-01-01')] });
      const response = await post({ fieldKey, valueJson, actionType: 'correct' });
      assert.equal(response.status, 400);
      assert.deepEqual(activeRows().map((row) => row.id), ['old']);
      assert.equal(logActivityEventMock.mock.calls.length, 0);
    });
  }

  it('control: a free-form field keeps its existing behaviour', async () => {
    install({ overrides: [] });
    const response = await post({ fieldKey: 'owner_name', valueJson: 'City of Example', actionType: 'add' });
    assert.equal(response.status, 200);
  });
});
