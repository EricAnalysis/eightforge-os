/**
 * V1 operator authority integrity (S1/S2): the fact-correction ROUTE end to end
 * through a DISPOSABLE PostgreSQL + PostgREST stack
 * (scripts/qualify-gate3-contract-rate-rows.sh, or its WSL runner
 * scripts/qualify-gate3-postgrest-wsl.py). The route's own reads (document,
 * active corrections, machine fact history) and the atomic
 * apply_document_fact_correction write all run against the real schema, so a
 * select of a column the schema does not have fails here, as it did in
 * production code (document_extractions.page_number). Only the actor context
 * and the admin client wiring are substituted; revalidation is observed, not run.
 * Authoritative phase only. Skipped unless RATE_ROWS_E2E_URL and
 * RATE_ROWS_E2E_JWT_SECRET are set.
 *
 * Fixture (seeded by the script, organization 4 only): actor 97, project 306,
 * contracts 30 (source 5…5) and 31 (6…6), unpublished.
 * Organization 3's contract 20 is read only, as the foreign document.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const url = process.env.RATE_ROWS_E2E_URL;
const secret = process.env.RATE_ROWS_E2E_JWT_SECRET;
const mode = process.env.RATE_ROWS_E2E_MODE ?? 'authoritative';
const ORG = 'e2e00000-0000-4000-8000-000000000004';
const ACTOR = 'e2e00000-0000-4000-8000-000000000097';
const DOC = 'e2e00000-0000-4000-8000-000000000130';
const DOC_OTHER = 'e2e00000-0000-4000-8000-000000000131';
const FOREIGN_DOC = 'e2e00000-0000-4000-8000-000000000120';
const SHA = '5'.repeat(64);

const { adminRef, revalidationMock } = vi.hoisted(() => ({
  adminRef: { current: null as unknown }, revalidationMock: vi.fn(),
}));
vi.mock('@/lib/server/getActorContext', () => ({
  getActorContext: async () => ({ ok: true, actor: { organizationId: ORG, actorId: ACTOR, role: 'member' } }),
}));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: () => adminRef.current }));
vi.mock('@/lib/validator/revalidationRequests', () => ({ requestFactOverrideRevalidation: revalidationMock }));

import { POST } from '@/app/api/documents/[id]/facts/override/route';

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signed = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${signed}.${createHmac('sha256', secret!).update(signed).digest('base64url')}`;
}
function client(token: string): SupabaseClient {
  return createClient('http://disposable.invalid', token, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(String(input instanceof Request ? input.url : input)
      .replace('http://disposable.invalid/rest/v1', url!.replace(/\/$/, '')), init) },
  });
}
let service: SupabaseClient;

async function correct(documentId: string, body: Record<string, unknown>) {
  const response = await POST(new Request(`http://localhost/api/documents/${documentId}/facts/override`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reviewedSourceSha256: SHA, actionType: 'correct', requestId: randomUUID(), ...body }),
  }) as never, { params: Promise.resolve({ id: documentId }) });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}
async function overrides(documentId: string) {
  const { data, error } = await service.from('document_fact_overrides')
    .select('id, field_key, value_json, is_active, created_by, reason, reviewed_source_sha256, supersedes_override_id, request_id')
    .eq('document_id', documentId).order('created_at', { ascending: true });
  expect(error).toBeNull();
  return data ?? [];
}

describe.skipIf(!url || !secret || mode !== 'authoritative')('fact-correction route over the real schema (disposable PostgREST)', () => {
  beforeAll(() => {
    service = client(jwt({ role: 'service_role' }));
    adminRef.current = service;
  });

  it('records a document-page ceiling correction (contract_ceiling) under nte_amount, bound to the reviewed source, with its journal', async () => {
    const result = await correct(DOC, { fieldKey: 'contract_ceiling', valueJson: 900000, reason: 'Board minutes 2026-03-04' });
    expect(result.status).toBe(200);
    const rows = await overrides(DOC);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ field_key: 'nte_amount', value_json: 900000, is_active: true, created_by: ACTOR,
      reason: 'Board minutes 2026-03-04', reviewed_source_sha256: SHA });
    const journal = await service.from('activity_events').select('event_type, changed_by, old_value, new_value').eq('entity_id', DOC);
    expect(journal.error).toBeNull();
    const applied = (journal.data ?? []).filter((event) => event.event_type === 'override_applied');
    expect(applied).toHaveLength(1);
    expect(applied[0]!.changed_by).toBe(ACTOR);
    expect(revalidationMock).toHaveBeenCalledTimes(1);
  });

  it('an exact retry replays without a second row or a second revalidation', async () => {
    const requestId = randomUUID();
    const first = await correct(DOC, { fieldKey: 'nte_amount', valueJson: 840000, requestId });
    const again = await correct(DOC, { fieldKey: 'nte_amount', valueJson: 840000, requestId });
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    const active = (await overrides(DOC)).filter((row) => row.is_active);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ field_key: 'nte_amount', value_json: 840000, request_id: requestId });
    expect(revalidationMock).toHaveBeenCalledTimes(2);
  });

  it('a later correction under either key supersedes the active one: one active ceiling correction, history kept', async () => {
    const result = await correct(DOC, { fieldKey: 'contract_ceiling', valueJson: 850000 });
    expect(result.status).toBe(200);
    const rows = await overrides(DOC);
    expect(rows.filter((row) => row.is_active)).toHaveLength(1);
    expect(rows.filter((row) => row.is_active)[0]).toMatchObject({ field_key: 'nte_amount', value_json: 850000 });
    expect(rows.length).toBeGreaterThanOrEqual(3);
    const head = rows.find((row) => row.is_active)!;
    expect(rows.some((row) => row.id === head.supersedes_override_id && row.is_active === false)).toBe(true);
  });

  it('refuses a correction reviewed on another source, and writes nothing', async () => {
    const before = await overrides(DOC_OTHER);
    const result = await correct(DOC_OTHER, { fieldKey: 'nte_amount', valueJson: 700000, reviewedSourceSha256: SHA });
    expect(result.status).toBe(409);
    expect(await overrides(DOC_OTHER)).toEqual(before);
  });

  it('refuses another organization\'s document, and writes nothing', async () => {
    const before = await service.from('document_fact_overrides').select('id').eq('document_id', FOREIGN_DOC);
    const result = await correct(FOREIGN_DOC, { fieldKey: 'nte_amount', valueJson: 700000, reviewedSourceSha256: '7'.repeat(64) });
    expect(result.status).toBe(404);
    const after = await service.from('document_fact_overrides').select('id').eq('document_id', FOREIGN_DOC);
    expect(after.data).toEqual(before.data);
  });

  it('refuses an invalid ceiling value before any write', async () => {
    const before = await overrides(DOC_OTHER);
    const result = await correct(DOC_OTHER, { fieldKey: 'contract_ceiling', valueJson: 'about a million',
      reviewedSourceSha256: '6'.repeat(64) });
    expect(result.status).toBe(400);
    expect(await overrides(DOC_OTHER)).toEqual(before);
  });
});
