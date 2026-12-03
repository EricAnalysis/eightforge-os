/**
 * V1 authority closure: the atomic, source-bound authority mutations end to end
 * through a DISPOSABLE PostgreSQL + PostgREST stack
 * (scripts/qualify-gate3-contract-rate-rows.sh, or its WSL runner
 * scripts/qualify-gate3-postgrest-wsl.py), exactly as the routes call them:
 * apply_document_fact_correction, record_document_fact_review and
 * apply_document_precedence_decision over PostgREST RPC, the production
 * source-artifact identity RPC as the source replacement, and the closed
 * direct-write boundary for an authenticated caller. Authoritative phase only.
 * Skipped unless RATE_ROWS_E2E_URL and RATE_ROWS_E2E_JWT_SECRET are set.
 *
 * Fixture (seeded by the script, organization 3 only, so no other suite's
 * exact sets change): actor 98, project 305, contract documents 20 and 21
 * with distinct source bytes and no A1 publication (current source = latest
 * source artifact).
 */
import { createHmac, randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';

const url = process.env.RATE_ROWS_E2E_URL;
const secret = process.env.RATE_ROWS_E2E_JWT_SECRET;
const mode = process.env.RATE_ROWS_E2E_MODE ?? 'authoritative';
const ORG = 'e2e00000-0000-4000-8000-000000000003';
const ACTOR = 'e2e00000-0000-4000-8000-000000000098';
const PROJECT = 'e2e00000-0000-4000-8000-000000000305';
const DOC_A = 'e2e00000-0000-4000-8000-000000000120';
const DOC_B = 'e2e00000-0000-4000-8000-000000000121';
const SHA_A = '7'.repeat(64);
const SHA_B = '8'.repeat(64);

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
let member: SupabaseClient;

async function correct(params: { requestId: string; value: unknown; expected: string[]; reapprove?: boolean; reviewed?: string }) {
  return service.rpc('apply_document_fact_correction', {
    p_organization_id: ORG, p_document_id: DOC_A, p_actor_id: ACTOR, p_override_id: randomUUID(),
    p_request_id: params.requestId, p_field_key: 'nte_amount', p_alias_keys: ['nte_amount'], p_value_json: params.value,
    p_raw_value: null, p_action_type: 'correct', p_reason: 'e2e', p_reapprove: params.reapprove ?? false,
    p_expected_active_ids: params.expected, p_old_value: null, p_new_value: { source: 'e2e' },
    p_reviewed_source_sha256: params.reviewed ?? SHA_A,
  });
}
/** The project as an operator's client reads it (the decision view). */
async function projectView() {
  const documents = await service.from('documents')
    .select('id, authority_status, operator_override_precedence, precedence_rank, document_subtype').eq('project_id', PROJECT);
  const relationships = await service.from('document_relationships').select('id').eq('project_id', PROJECT);
  expect(documents.error).toBeNull();
  expect(relationships.error).toBeNull();
  return {
    documents: (documents.data ?? []).map((row) => ({ ...row, operator_override_precedence: row.operator_override_precedence === true })),
    relationshipIds: (relationships.data ?? []).map((row) => row.id as string),
  };
}
async function documentState(id: string) {
  const { data, error } = await service.from('documents')
    .select('operator_override_precedence, precedence_rank, precedence_source_sha256').eq('id', id).single();
  expect(error).toBeNull();
  return data as { operator_override_precedence: boolean | null; precedence_rank: number | null; precedence_source_sha256: string | null };
}

describe.skipIf(!url || !secret)(`atomic authority mutations end to end (${mode} mode, disposable PostgREST)`, () => {
  beforeAll(() => {
    service = client(jwt({ role: 'service_role' }));
    member = client(jwt({ role: 'authenticated', sub: ACTOR }));
  });

  it.skipIf(mode !== 'authoritative')('a correction is source-bound and journaled in one call; retry replays; a stale predecessor is refused', async () => {
    const requestId = randomUUID();
    const first = await correct({ requestId, value: 150000, expected: [] });
    expect(first.error).toBeNull();
    const row = (Array.isArray(first.data) ? first.data[0] : first.data) as { override_id: string; replayed: boolean; reviewed_source_sha256: string };
    expect(row).toMatchObject({ replayed: false, reviewed_source_sha256: SHA_A });

    const journal = await service.from('activity_events').select('event_type, new_value, changed_by')
      .eq('entity_id', DOC_A).eq('event_type', 'override_applied');
    expect(journal.error).toBeNull();
    expect(journal.data).toEqual([expect.objectContaining({ changed_by: ACTOR,
      new_value: expect.objectContaining({ override_id: row.override_id, reviewed_source_sha256: SHA_A }) })]);

    const replay = await correct({ requestId, value: 150000, expected: [] });
    expect(replay.error).toBeNull();
    expect((Array.isArray(replay.data) ? replay.data[0] : replay.data)).toMatchObject({ override_id: row.override_id, replayed: true });

    // A replacement computed against the empty predecessor set is now stale.
    const stale = await correct({ requestId: randomUUID(), value: 175000, expected: [] });
    expect(stale.error?.code).toBe('55000');
    const active = await service.from('document_fact_overrides').select('id, value_json')
      .eq('document_id', DOC_A).eq('is_active', true);
    expect(active.data).toEqual([{ id: row.override_id, value_json: 150000 }]);
  });

  it.skipIf(mode !== 'authoritative')('a fact review is source-bound and atomic', async () => {
    const reviewId = randomUUID();
    const { data, error } = await service.rpc('record_document_fact_review', {
      p_organization_id: ORG, p_document_id: DOC_A, p_actor_id: ACTOR, p_review_id: reviewId, p_request_id: reviewId,
      p_field_key: 'owner_name', p_review_status: 'confirmed', p_reviewed_value_json: 'City of Example', p_notes: null,
      p_expected_latest_review_id: null, p_event_type: 'review_recorded', p_old_value: null,
      p_new_value: { field_key: 'owner_name', new_status: 'confirmed' }, p_reviewed_source_sha256: SHA_A,
    });
    expect(error).toBeNull();
    expect((Array.isArray(data) ? data[0] : data)).toMatchObject({ review_id: reviewId, replayed: false, reviewed_source_sha256: SHA_A });
  });

  it.skipIf(mode !== 'authoritative')('an authenticated caller cannot call the authority RPCs or write corrections directly', async () => {
    const rpc = await member.rpc('apply_document_fact_correction', {
      p_organization_id: ORG, p_document_id: DOC_A, p_actor_id: ACTOR, p_override_id: randomUUID(),
      p_request_id: randomUUID(), p_field_key: 'nte_amount', p_alias_keys: ['nte_amount'], p_value_json: 1,
      p_raw_value: null, p_action_type: 'correct', p_reason: 'forged', p_reapprove: false,
      p_expected_active_ids: [], p_old_value: null, p_new_value: {}, p_reviewed_source_sha256: SHA_A,
    });
    expect(rpc.error?.code).toBe('42501');
    const insert = await member.from('document_fact_overrides').insert({ organization_id: ORG, document_id: DOC_A,
      field_key: 'nte_amount', value_json: 1, action_type: 'correct', created_by: ACTOR, is_active: true });
    expect(insert.error?.code).toBe('42501');
  });

  it.skipIf(mode !== 'authoritative')('a correction reviewed on a source that is no longer current is refused (B-01)', async () => {
    const active = await service.from('document_fact_overrides').select('id').eq('document_id', DOC_A).eq('is_active', true);
    const stale = await correct({ requestId: randomUUID(), value: 190000, expected: (active.data ?? []).map((row) => row.id as string),
      reviewed: '0'.repeat(64) });
    expect(stale.error?.code).toBe('55000');
    expect(stale.error?.message).toMatch(/reviewed source changed/);
    const missing = await correct({ requestId: randomUUID(), value: 190000, expected: [], reviewed: undefined as never });
    expect(missing.error).not.toBeNull();
  });

  it.skipIf(mode !== 'authoritative')('a relationship link and its journal are one call; the same request replays (D-01A)', async () => {
    const view = await projectView();
    const requestId = randomUUID();
    const events = [{ entity_type: 'document', entity_id: DOC_B, event_type: 'document_relationship_created', old_value: null,
      new_value: { relationship_type: 'attached_to' } }];
    const link = (journal: unknown[] = events) => service.rpc('apply_document_relationship_decision', {
      p_organization_id: ORG, p_project_id: PROJECT, p_actor_id: ACTOR, p_request_id: requestId, p_action: 'link',
      p_relationship: { source_document_id: DOC_B, target_document_id: DOC_A, relationship_type: 'attached_to' },
      p_expected_documents: view.documents, p_expected_relationship_ids: view.relationshipIds,
      p_reviewed_sources: { [DOC_A]: SHA_A, [DOC_B]: SHA_B },
      p_events: journal,
    });
    const first = await link();
    expect(first.error).toBeNull();
    expect(first.data).toMatchObject({ changed: true, replayed: false });
    const replay = await link();
    expect(replay.error).toBeNull();
    expect(replay.data).toMatchObject({ relationship_id: (first.data as { relationship_id: string }).relationship_id, replayed: true });
    const journal = await service.from('activity_events').select('new_value').eq('entity_id', DOC_B)
      .eq('event_type', 'document_relationship_created');
    expect(journal.data).toHaveLength(1);
    expect(journal.data![0]!.new_value).toMatchObject({ request_id: requestId });
    // V1-R1: the route finds the receipt (service role only) and replays an exact
    // retry with no journal entries of its own; nothing new is written.
    const kind = await service.rpc('authority_decision_receipt_kind', { p_organization_id: ORG, p_request_id: requestId });
    expect(kind).toMatchObject({ error: null, data: 'relationship' });
    const memberLookup = await member.rpc('authority_decision_receipt_kind', { p_organization_id: ORG, p_request_id: requestId });
    expect(memberLookup.error).not.toBeNull();
    const routeRetry = await link([]);
    expect(routeRetry.error).toBeNull();
    expect(routeRetry.data).toMatchObject({ relationship_id: (first.data as { relationship_id: string }).relationship_id, replayed: true });
    const after = await service.from('activity_events').select('id').eq('entity_id', DOC_B).eq('event_type', 'document_relationship_created');
    expect(after.data).toHaveLength(1);
  });

  it.skipIf(mode !== 'authoritative')('V1-R1: an exact unlink retry after the edge is gone replays its receipt', async () => {
    const view = await projectView();
    const edgeId = view.relationshipIds[0]!;
    const requestId = randomUUID();
    const unlink = (journal: unknown[]) => service.rpc('apply_document_relationship_decision', {
      p_organization_id: ORG, p_project_id: PROJECT, p_actor_id: ACTOR, p_request_id: requestId, p_action: 'unlink',
      p_relationship: { id: edgeId, reason: null, evidence_reference: null },
      p_expected_documents: view.documents, p_expected_relationship_ids: view.relationshipIds,
      p_reviewed_sources: { [DOC_A]: SHA_A, [DOC_B]: SHA_B }, p_events: journal,
    });
    const first = await unlink([{ entity_type: 'document', entity_id: DOC_B, event_type: 'document_relationship_changed',
      old_value: { relationship_id: edgeId }, new_value: { action: 'removed' } }]);
    expect(first.error).toBeNull();
    expect(first.data).toMatchObject({ relationship_id: edgeId, changed: true, replayed: false });
    const retry = await unlink([]);
    expect(retry.error).toBeNull();
    expect(retry.data).toMatchObject({ relationship_id: edgeId, replayed: true });
    const edges = await service.from('document_relationships').select('id').eq('id', edgeId);
    expect(edges.data).toHaveLength(0);
    const journal = await service.from('activity_events').select('new_value').eq('entity_id', DOC_B)
      .eq('event_type', 'document_relationship_changed');
    expect(journal.data!.filter((row) => (row.new_value as { request_id?: string }).request_id === requestId)).toHaveLength(1);
  });

  it.skipIf(mode !== 'authoritative')('a manual rank binds to the current source, survives an identical re-upload, is retired by changed bytes, and re-ranks', async () => {
    const decide = async (expected: Array<Record<string, unknown>>, reviewed: string) => {
      const view = await projectView();
      return service.rpc('apply_document_precedence_decision', {
        p_organization_id: ORG, p_project_id: PROJECT, p_actor_id: ACTOR, p_request_id: randomUUID(),
        p_intent: { action: 'set_governing', documentId: DOC_B }, p_expected: expected,
        p_updates: [{ id: DOC_B, operator_override_precedence: true, precedence_rank: 1 }],
        p_events: [{ entity_type: 'document', entity_id: DOC_B, event_type: 'governing_document_changed', old_value: null,
          new_value: { governing_document_id: DOC_B } }],
        p_expected_documents: view.documents, p_expected_relationship_ids: view.relationshipIds,
        p_reviewed_sources: { [DOC_B]: reviewed },
      });
    };
    const unranked = [{ id: DOC_B, authority_status: null, operator_override_precedence: false, precedence_rank: null, document_subtype: null }];
    expect((await decide(unranked, SHA_B)).error).toBeNull();
    expect(await documentState(DOC_B)).toEqual({ operator_override_precedence: true, precedence_rank: 1, precedence_source_sha256: SHA_B });

    const upload = (sha: string, version: string) => service.rpc('record_extraction_source_artifact_identity', { payload: {
      organization_id: ORG, source_document_id: DOC_B, source_sha256: sha, storage_object_version: version,
      storage_bucket: 'documents', storage_path: 'e2e/21', media_type_sniffed: 'application/pdf', byte_length: 1, identity_origin: 'upload' } });
    // Identical bytes as a new object version: same source identity, rank kept.
    expect((await upload(SHA_B, 'v2-identical')).error).toBeNull();
    expect(await documentState(DOC_B)).toEqual({ operator_override_precedence: true, precedence_rank: 1, precedence_source_sha256: SHA_B });

    // Changed bytes: the rank is retired in the same call, the previous rank journaled.
    expect((await upload('9'.repeat(64), 'v3-changed')).error).toBeNull();
    expect(await documentState(DOC_B)).toEqual({ operator_override_precedence: false, precedence_rank: null, precedence_source_sha256: null });
    const retired = await service.from('activity_events').select('old_value, new_value, changed_by')
      .eq('entity_id', DOC_B).eq('event_type', 'document_precedence_changed');
    expect(retired.data).toEqual([{ changed_by: null,
      old_value: { operator_override_precedence: true, precedence_rank: 1, precedence_source_sha256: SHA_B },
      new_value: expect.objectContaining({ reason: 'source_replaced', origin: 'source_artifact', current_source_sha256: '9'.repeat(64) }) }]);

    // A decision reviewed on the replaced source is refused (B-01) ...
    expect((await decide(unranked, SHA_B)).error?.code).toBe('55000');
    // ... and a new decision reviewed on the replacement source binds to it.
    expect((await decide(unranked, '9'.repeat(64))).error).toBeNull();
    expect(await documentState(DOC_B)).toEqual({ operator_override_precedence: true, precedence_rank: 1, precedence_source_sha256: '9'.repeat(64) });
  });
});
