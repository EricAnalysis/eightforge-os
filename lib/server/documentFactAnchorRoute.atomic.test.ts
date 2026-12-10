/**
 * Project truth review ENG-5 / item 6 (2026-12-04): fact and rate-schedule
 * anchors are recorded only through record_document_fact_anchor (migration
 * 20261205010000), which demotes the prior primary anchor, inserts the new
 * one and writes its activity_events row in one transaction. This file proves
 * the routes' half: no direct table writes, the scope and reset arguments,
 * and honest statuses when the transaction refuses (nothing is reported as
 * recorded). The SQL half is the migration itself; no hosted database is used.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it, vi } from 'vitest';

const { getActorContextMock, getSupabaseAdminMock } = vi.hoisted(() => ({
  getActorContextMock: vi.fn(), getSupabaseAdminMock: vi.fn(),
}));

vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: getActorContextMock }));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: getSupabaseAdminMock }));

import { POST as postFactAnchor } from '@/app/api/documents/[id]/facts/anchor/route';
import { POST as postRateScheduleAnchor } from '@/app/api/documents/[id]/rate-schedule/anchor/route';

const ORG = 'org-1';
const DOC = 'doc-1';
const OVERRIDE = '11111111-1111-4111-8111-111111111111';
type Row = Record<string, unknown>;

function createAdmin(rpc: (args: Row) => { data: unknown; error: { code: string; message: string } | null }) {
  const calls: Array<{ name: string; args: Row }> = [];
  const admin = {
    from() {
      throw new Error('direct table access: anchors must be written through record_document_fact_anchor');
    },
    rpc: async (name: string, args: Row) => {
      calls.push({ name, args });
      return rpc(args);
    },
  };
  return { admin, calls };
}

function anchorRow(args: Row): Row {
  return {
    id: 'anchor-new', organization_id: args.p_organization_id, document_id: args.p_document_id,
    field_key: args.p_field_key, override_id: args.p_override_id, anchor_type: args.p_anchor_type,
    page_number: args.p_start_page, start_page: args.p_start_page, end_page: args.p_end_page,
    snippet: args.p_snippet, quote_text: args.p_quote_text, rect_json: args.p_rect_json,
    anchor_json: args.p_anchor_json, created_by: args.p_actor_id, created_at: '2026-12-05T00:00:00Z', is_primary: true,
  };
}

function request(path: string, body: Row) {
  return new Request(`http://localhost/api/documents/${DOC}/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }) as never;
}
const params = { params: Promise.resolve({ id: DOC }) };

beforeEach(() => {
  getActorContextMock.mockReset();
  getSupabaseAdminMock.mockReset();
  getActorContextMock.mockResolvedValue({ ok: true, actor: { actorId: 'actor-1', organizationId: ORG } });
});

describe('fact anchor route', () => {
  it('records the anchor through the atomic function with the override scope', async () => {
    const { admin, calls } = createAdmin((args) => ({ data: [anchorRow(args)], error: null }));
    getSupabaseAdminMock.mockReturnValue(admin);
    const response = await postFactAnchor(request('facts/anchor', {
      fieldKey: 'vendor_name', anchorType: 'text', pageNumber: 2, overrideId: OVERRIDE, quoteText: 'Phillips Heavy, Inc.',
    }), params);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.anchor.id, 'anchor-new');
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.name, 'record_document_fact_anchor');
    assert.equal(calls[0]!.args.p_organization_id, ORG);
    assert.equal(calls[0]!.args.p_override_id, OVERRIDE);
    assert.equal(calls[0]!.args.p_start_page, 2);
    assert.equal(calls[0]!.args.p_end_page, 2);
    assert.equal(calls[0]!.args.p_reset_anchor_types, null);
  });

  it('reports no anchor when the transaction refuses the override scope', async () => {
    const { admin } = createAdmin(() => ({ data: null, error: { code: '42501', message: 'override outside document' } }));
    getSupabaseAdminMock.mockReturnValue(admin);
    const response = await postFactAnchor(request('facts/anchor', {
      fieldKey: 'vendor_name', anchorType: 'text', pageNumber: 1, overrideId: OVERRIDE,
    }), params);
    assert.equal(response.status, 404);
    const body = await response.json();
    assert.equal(body.anchor, undefined);
  });

  it('reports failure, never success, when the activity record or insert fails', async () => {
    const { admin } = createAdmin(() => ({ data: null, error: { code: '23514', message: 'activity_events check violation' } }));
    getSupabaseAdminMock.mockReturnValue(admin);
    const response = await postFactAnchor(request('facts/anchor', {
      fieldKey: 'vendor_name', anchorType: 'region', pageNumber: 1,
    }), params);
    assert.equal(response.status, 500);
    assert.equal((await response.json()).ok, undefined);
  });

  it('refuses invalid input before any write', async () => {
    const { admin, calls } = createAdmin(() => { throw new Error('no call expected'); });
    getSupabaseAdminMock.mockReturnValue(admin);
    const response = await postFactAnchor(request('facts/anchor', { fieldKey: 'vendor_name', anchorType: 'text', pageNumber: 0 }), params);
    assert.equal(response.status, 400);
    assert.equal(calls.length, 0);
  });
});

describe('rate schedule anchor route', () => {
  it('demotes only prior rate-schedule anchor types inside the same transaction', async () => {
    const { admin, calls } = createAdmin((args) => ({ data: [anchorRow(args)], error: null }));
    getSupabaseAdminMock.mockReturnValue(admin);
    const response = await postRateScheduleAnchor(request('rate-schedule/anchor', { startPage: 8, endPage: 9 }), params);
    assert.equal(response.status, 200);
    assert.equal(calls[0]!.args.p_field_key, 'rate_schedule_pages');
    assert.equal(calls[0]!.args.p_anchor_type, 'page_range');
    assert.deepEqual(calls[0]!.args.p_reset_anchor_types, ['page_range', 'table_region']);
    assert.equal(calls[0]!.args.p_override_id, null);
  });
});
