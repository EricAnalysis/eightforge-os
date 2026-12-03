/**
 * A2-S2 processing integration regression against a DISPOSABLE Supabase
 * PostgreSQL + PostgREST stack, through the production supabase-js client and
 * the real processing adapter. Skipped unless A2_S2_REGRESSION_URL and
 * A2_S2_REGRESSION_JWT_SECRET point at that stack, seeded with
 * scripts/sql/seed-a2-s2-processing-regression.sql. Never point it at production.
 */
import { createHmac } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { sha256Hex } from '@/lib/extraction/domain/hash';
import {
  publishSpreadsheetGenerationFromProcessing,
  resolveSpreadsheetProcessingSource,
} from '@/lib/server/spreadsheetGenerationProcessing';
import {
  persistTransactionDataForDocument,
  publishTransactionGenerationForDocument,
} from '@/lib/server/transactionDataPersistence';

const url = process.env.A2_S2_REGRESSION_URL;
const secret = process.env.A2_S2_REGRESSION_JWT_SECRET;

const ORG = 'a25e0000-0000-4000-8000-000000000101';
const OTHER_ORG = 'a25e0000-0000-4000-8000-000000000102';
const OWNER = 'a25e0000-0000-4000-8000-000000000001';
const PROJECT = 'a25e0000-0000-4000-8000-000000000201';
const MOVE_TARGET = 'a25e0000-0000-4000-8000-000000000202';
const doc = (n: number) => `a25e0000-0000-4000-8000-00000000030${n}`;
const ARTIFACT = { A: 'a25e0000-0000-4000-8000-000000000401', B: 'a25e0000-0000-4000-8000-000000000402',
  C: 'a25e0000-0000-4000-8000-000000000403', E: 'a25e0000-0000-4000-8000-000000000405',
  F: 'a25e0000-0000-4000-8000-000000000406' } as const;
const WORKBOOK = { A: 'regression workbook A', B: 'regression workbook B', C: 'regression workbook C',
  E: 'regression workbook E', F: 'regression workbook F' } as const;
type Source = keyof typeof ARTIFACT;
const SOURCE_DOC: Record<Source, number> = { A: 1, B: 1, C: 2, E: 4, F: 5 };

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signed = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    ...claims, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${signed}.${createHmac('sha256', secret!).update(signed).digest('base64url')}`;
}

/** The production client, pointed at a bare PostgREST (no /rest/v1 gateway prefix). */
function client(claims: Record<string, unknown>): SupabaseClient {
  return createClient('http://disposable.invalid', jwt(claims), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(String(input instanceof Request ? input.url : input)
      .replace('http://disposable.invalid/rest/v1', url!.replace(/\/$/, '')), init) },
  });
}

let service: SupabaseClient;
let owner: SupabaseClient;

function rows(count: number, tag: string) {
  return Array.from({ length: count }, (_, index) => ({
    id: `transaction:Sheet:${index + 2}`, evidence_ref: `sheet:Sheet:row:${index + 2}`,
    source_sheet_name: 'Sheet', source_row_number: index + 2,
    raw_row: { A: `${tag} ${index}` }, invoice_number: `I-${index}`, extended_cost: index + 1,
  }));
}
function payload(count: number, tag: string) {
  const records = rows(count, tag);
  return { extraction: { mode: 'spreadsheet', content_layers_v1: { spreadsheet: {
    workbook: { row_limit_reached: false },
    normalized_transaction_data: { source_type: 'transaction_data', row_count: records.length,
      records, summary: {} },
  } } } };
}

type Overrides = Partial<{ admin: unknown; organizationId: string; projectId: string;
  storagePath: string; before: string | null; after: string | null; bytes: string;
  identity: Record<string, unknown>; count: number; tag: string }>;

/** What processDocument passes after downloading `source`'s bytes under `attempt`. */
function processing(source: Source, attempt: string, o: Overrides = {}) {
  const n = SOURCE_DOC[source];
  const bytes = new TextEncoder().encode(o.bytes ?? WORKBOOK[source]).buffer;
  const version = `v${source}`;
  return {
    admin: (o.admin ?? service) as never,
    organizationId: o.organizationId ?? ORG, projectId: o.projectId ?? PROJECT,
    documentId: doc(n), storageBucket: 'documents', storagePath: o.storagePath ?? `a25e/d${n}.xlsx`,
    storageVersionBeforeDownload: o.before === undefined ? version : o.before,
    storageVersionAfterDownload: o.after === undefined ? version : o.after,
    sourceBytes: bytes,
    processingIdentity: (o.identity ?? { status: 'persisted', sourceArtifactId: ARTIFACT[source],
      sourceSha256: sha256Hex(bytes), storageObjectVersion: version,
      outcome: 'already_populated', failure: null }) as never,
    processingAttemptId: attempt,
    extractionPayload: payload(o.count ?? 3, o.tag ?? `workbook ${source}`),
  };
}

/** Wraps the client so a test can interleave a concurrent change before an RPC. */
function interleaved(hooks: Record<string, () => Promise<void>>) {
  return {
    from: (table: string) => service.from(table),
    rpc: async (name: string, args: Record<string, unknown>) => {
      const hook = hooks[name];
      if (hook) { delete hooks[name]; await hook(); }
      return service.rpc(name, args);
    },
  };
}

async function select(n: number, source: Source, key: string) {
  const { data: current } = await service.from('spreadsheet_source_authority')
    .select('authority_version').eq('document_id', doc(n)).maybeSingle();
  const { data, error } = await owner.rpc('select_spreadsheet_source', {
    p_document_id: doc(n), p_source_artifact_id: ARTIFACT[source],
    p_expected_version: Number(current?.authority_version ?? 0),
    p_reason: `regression selects ${source}`, p_request_key: key });
  if (error) throw new Error(`select ${source}: ${error.message}`);
  return data;
}

async function generations(n: number) {
  const { data, error } = await service.from('spreadsheet_transaction_generations')
    .select('id, status, source_artifact_id, source_authority_version, publication_request_key, expected_row_count, published_row_count, content_digest_sha256, publication_verified_at, failure_reason, project_id')
    .eq('document_id', doc(n)).order('publication_sequence');
  if (error) throw new Error(error.message);
  return data as Array<Record<string, unknown>>;
}
const byKey = async (n: number, key: string) =>
  (await generations(n)).find((g) => g.publication_request_key === key);

async function readPublication(n: number) {
  const { data, error } = await service.rpc('read_spreadsheet_generation_publication', {
    p_organization_id: ORG, p_document_id: doc(n) });
  if (error) throw new Error(error.message);
  return (data as Array<Record<string, unknown>>)[0];
}

async function authorityEvidence() {
  const tables = ['spreadsheet_source_authority_decisions', 'spreadsheet_project_contribution_decisions',
    'spreadsheet_project_contributions'] as const;
  const out: Record<string, unknown> = {};
  for (const table of tables) {
    const { data, error } = await service.from(table).select('*').eq('organization_id', ORG);
    if (error) throw new Error(error.message);
    out[table] = (data ?? []).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  return out;
}

const enabled = () => vi.stubEnv('EIGHTFORGE_A2_S2_SHADOW_PUBLICATION_ENABLED', '1');
afterEach(() => vi.unstubAllEnvs());

describe.skipIf(!url || !secret)('A2-S2 processing integration on disposable Supabase PostgREST', () => {
  beforeAll(async () => {
    service = client({ role: 'service_role' });
    owner = client({ role: 'authenticated', sub: OWNER });
    await select(1, 'A', 'reg-select-1-A');
    await select(2, 'C', 'reg-select-2-C');
    await select(4, 'E', 'reg-select-4-E');
    await select(5, 'F', 'reg-select-5-F');
  });

  it('0. gate off: no source query, no generation', async () => {
    expect(await publishSpreadsheetGenerationFromProcessing(processing('A', 'job-off'))).toBeNull();
    expect(await byKey(1, 'job-off')).toBeUndefined();
  });

  it('1. selected artifact A publishes one verified, non-serving generation', async () => {
    enabled();
    const published = await publishSpreadsheetGenerationFromProcessing(processing('A', 'job-a1'));
    const g = await byKey(1, 'job-a1');
    expect(g).toMatchObject({ id: published!.generationId, status: 'complete',
      source_artifact_id: ARTIFACT.A, source_authority_version: 1, expected_row_count: 3,
      published_row_count: 3 });
    expect(g!.publication_verified_at).not.toBeNull();
    expect(await readPublication(1)).toMatchObject({ generation_id: g!.id,
      publication_state: 'complete', contribution_state: null, serving_eligible: false });
  });

  it('2-3. B selected while A is staging: stale A cannot finalize; failure evidence kept', async () => {
    enabled();
    const admin = interleaved({ complete_spreadsheet_transaction_generation: async () => {
      await select(1, 'B', 'reg-select-1-B'); } });
    await expect(publishSpreadsheetGenerationFromProcessing(processing('A', 'job-a2', { admin })))
      .rejects.toThrow(/selected spreadsheet source changed/);
    expect(await byKey(1, 'job-a2')).toMatchObject({ status: 'failed',
      failure_reason: 'finalization_failed', publication_verified_at: null });
    // A later A attempt is refused by the application, and independently by the database.
    await expect(publishSpreadsheetGenerationFromProcessing(processing('A', 'job-a3')))
      .rejects.toThrow(/not the selected source/);
    await expect(publishTransactionGenerationForDocument({ admin: service, organizationId: ORG,
      projectId: PROJECT, documentId: doc(1), sourceArtifactId: ARTIFACT.A, sourceAuthorityVersion: 1,
      requestKey: 'job-a3-direct', extracted: payload(3, 'x').extraction.content_layers_v1.spreadsheet
        .normalized_transaction_data })).rejects.toThrow(/selected spreadsheet source changed/);
    expect(await byKey(1, 'job-a3')).toBeUndefined();
    expect(await byKey(1, 'job-a3-direct')).toBeUndefined();
  });

  it('4. B publishes an independent generation; A history is unchanged', async () => {
    enabled();
    const before = await byKey(1, 'job-a1');
    const published = await publishSpreadsheetGenerationFromProcessing(processing('B', 'job-b1'));
    expect(await byKey(1, 'job-b1')).toMatchObject({ id: published!.generationId,
      status: 'complete', source_artifact_id: ARTIFACT.B, source_authority_version: 2 });
    expect(published!.generationId).not.toBe(before!.id);
    expect(await byKey(1, 'job-a1')).toEqual(before);
  });

  it('5. source metadata that does not match the processed bytes is refused', async () => {
    enabled();
    const count = (await generations(1)).length;
    await expect(publishSpreadsheetGenerationFromProcessing(
      processing('B', 'job-m1', { storagePath: 'a25e/other.xlsx' }))).rejects.toThrow(/does not match/);
    await expect(publishSpreadsheetGenerationFromProcessing(
      processing('B', 'job-m2', { after: 'vB-changed' }))).rejects.toThrow(/unverified/);
    await expect(publishSpreadsheetGenerationFromProcessing(
      processing('B', 'job-m3', { organizationId: OTHER_ORG }))).rejects.toThrow(/does not match/);
    await expect(publishSpreadsheetGenerationFromProcessing(
      processing('B', 'job-m4', { projectId: MOVE_TARGET }))).rejects.toThrow(/spreadsheet document unavailable/);
    expect((await generations(1)).length).toBe(count);
  });

  it('6. modified workbook bytes cannot reuse B\'s source identity', async () => {
    enabled();
    const count = (await generations(1)).length;
    const tampered = processing('B', 'job-t1', { bytes: 'regression workbook B, edited' });
    // Identity still claims B's digest: the downloaded bytes disagree.
    await expect(publishSpreadsheetGenerationFromProcessing({ ...tampered,
      processingIdentity: processing('B', 'x').processingIdentity })).rejects.toThrow(/unverified/);
    // Identity recomputed from the edited bytes but pointing at B's artifact: the artifact disagrees.
    await expect(publishSpreadsheetGenerationFromProcessing(tampered)).rejects.toThrow(/does not match/);
    expect((await generations(1)).length).toBe(count);
  });

  it('7-8. exact replay converges; a changed replay under the same attempt conflicts', async () => {
    enabled();
    const before = await byKey(1, 'job-b1');
    const replay = await publishSpreadsheetGenerationFromProcessing(processing('B', 'job-b1'));
    expect(replay!.generationId).toBe(before!.id);
    await expect(publishSpreadsheetGenerationFromProcessing(
      processing('B', 'job-b1', { tag: 'different content' }))).rejects.toThrow(/replay conflict/);
    expect(await byKey(1, 'job-b1')).toEqual(before);
  });

  it('9-10. interrupted staging stays pending and non-serving; exact retry or a new attempt recovers', async () => {
    enabled();
    const crash = async () => { throw new Error('process terminated'); };
    const admin = interleaved({ stage_spreadsheet_transaction_batch: async () => undefined });
    let staged = 0;
    const crashing = { from: admin.from, rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === 'stage_spreadsheet_transaction_batch' && ++staged === 2) return crash();
      if (name === 'fail_spreadsheet_transaction_generation') return crash();
      return service.rpc(name, args);
    } };
    await expect(publishSpreadsheetGenerationFromProcessing(
      processing('B', 'job-b2', { admin: crashing, count: 400 }))).rejects.toThrow(/requires inspection/);
    const interrupted = await byKey(1, 'job-b2');
    expect(interrupted).toMatchObject({ status: 'staging', published_row_count: null });
    expect(await readPublication(1)).toMatchObject({ generation_id: interrupted!.id,
      publication_state: 'pending', serving_eligible: false });
    // Exact replay of the same job completes the same generation.
    const recovered = await publishSpreadsheetGenerationFromProcessing(processing('B', 'job-b2', { count: 400 }));
    expect(recovered!.generationId).toBe(interrupted!.id);
    expect(await byKey(1, 'job-b2')).toMatchObject({ status: 'complete', published_row_count: 400 });
    // A recovered job runs as a new processing attempt: an independent generation.
    const fresh = await publishSpreadsheetGenerationFromProcessing(processing('B', 'job-b3', { count: 400 }));
    expect(fresh!.generationId).not.toBe(interrupted!.id);
  });

  it('11. concurrent attempts: identical attempts converge, distinct attempts stay independent', async () => {
    enabled();
    const [one, two] = await Promise.all([
      publishSpreadsheetGenerationFromProcessing(processing('B', 'job-c1')),
      publishSpreadsheetGenerationFromProcessing(processing('B', 'job-c1')),
    ]);
    expect(one!.generationId).toBe(two!.generationId);
    const [x, y] = await Promise.all([
      publishSpreadsheetGenerationFromProcessing(processing('B', 'job-c2')),
      publishSpreadsheetGenerationFromProcessing(processing('B', 'job-c3')),
    ]);
    expect(x!.generationId).not.toBe(y!.generationId);
    for (const key of ['job-c1', 'job-c2', 'job-c3']) {
      expect(await byKey(1, key)).toMatchObject({ status: 'complete' });
    }
  });

  it('12. a document moved during processing cannot finalize under its old project', async () => {
    enabled();
    const move = (project: string) => async () => {
      const { error } = await service.from('documents').update({ project_id: project }).eq('id', doc(5));
      if (error) throw new Error(error.message);
    };
    const admin = interleaved({ complete_spreadsheet_transaction_generation: move(MOVE_TARGET) });
    await expect(publishSpreadsheetGenerationFromProcessing(processing('F', 'job-f1', { admin })))
      .rejects.toThrow(/no longer eligible/);
    expect(await byKey(5, 'job-f1')).toMatchObject({ status: 'failed', project_id: PROJECT });
    await expect(publishSpreadsheetGenerationFromProcessing(processing('F', 'job-f2')))
      .rejects.toThrow(/spreadsheet document unavailable/);
    await move(PROJECT)();
  });

  it('13. a legacy workbook without verified identity stays on the legacy path only', async () => {
    enabled();
    const bytes = new TextEncoder().encode('legacy workbook').buffer;
    const legacy = { ...processing('A', 'job-l1'), documentId: doc(3), storagePath: 'a25e/d3.xlsx',
      sourceBytes: bytes, processingIdentity: { status: 'unavailable', sourceArtifactId: null,
        sourceSha256: sha256Hex(bytes), storageObjectVersion: null, outcome: null,
        failure: 'storage_version_unavailable' } as never };
    await expect(publishSpreadsheetGenerationFromProcessing(legacy)).rejects.toThrow(/unverified/);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const persisted = await persistTransactionDataForDocument({ admin: service, organizationId: ORG,
      projectId: PROJECT, documentId: doc(3),
      extracted: payload(3, 'legacy').extraction.content_layers_v1.spreadsheet.normalized_transaction_data });
    log.mockRestore();
    expect(persisted.persisted).toBe(true);
    expect(await generations(3)).toEqual([]);
    expect(await readPublication(3)).toMatchObject({ generation_id: null,
      publication_state: 'legacy_unverified', serving_eligible: false });
  });

  it('14. independent documents cannot rebind each other\'s sources', async () => {
    enabled();
    const own = await publishSpreadsheetGenerationFromProcessing(processing('C', 'job-d2'));
    expect(await byKey(2, 'job-d2')).toMatchObject({ id: own!.generationId, source_artifact_id: ARTIFACT.C });
    const borrowed = { ...processing('B', 'job-x1'), documentId: doc(2), storagePath: 'a25e/d1.xlsx' };
    await expect(publishSpreadsheetGenerationFromProcessing(borrowed)).rejects.toThrow(/does not match/);
    await expect(publishTransactionGenerationForDocument({ admin: service, organizationId: ORG,
      projectId: PROJECT, documentId: doc(2), sourceArtifactId: ARTIFACT.B, sourceAuthorityVersion: 1,
      requestKey: 'job-x1-direct', extracted: payload(3, 'x').extraction.content_layers_v1.spreadsheet
        .normalized_transaction_data })).rejects.toThrow(/selected spreadsheet source changed/);
    expect((await generations(2)).map((g) => g.publication_request_key)).toEqual(['job-d2']);
  });

  it('15-16. a new generation never changes an approved contribution or any human decision', async () => {
    enabled();
    const first = await publishSpreadsheetGenerationFromProcessing(processing('E', 'job-e1'));
    const { data: project } = await service.from('spreadsheet_project_contribution_authority')
      .select('membership_version').eq('project_id', PROJECT).maybeSingle();
    const { error } = await owner.rpc('decide_spreadsheet_contribution', {
      p_project_id: PROJECT, p_document_id: doc(4), p_action: 'include',
      p_generation_id: first!.generationId, p_replacement_document_id: null,
      p_expected_version: Number(project?.membership_version ?? 0),
      p_reason: 'regression includes E1', p_request_key: 'reg-include-4-E1' });
    expect(error).toBeNull();
    const evidence = await authorityEvidence();
    const completed = (await generations(1)).filter((g) => g.status !== 'staging');
    const second = await publishSpreadsheetGenerationFromProcessing(processing('E', 'job-e2'));
    expect(second!.generationId).not.toBe(first!.generationId);
    expect(await authorityEvidence()).toEqual(evidence);
    expect((await generations(1)).filter((g) => completed.some((c) => c.id === g.id))).toEqual(completed);
    expect(await readPublication(4)).toMatchObject({ generation_id: first!.generationId,
      contribution_state: 'included', coverage_state: 'unassessed', serving_eligible: false });
    const { data: contributions } = await service.from('spreadsheet_project_contributions')
      .select('document_id').eq('organization_id', ORG);
    expect((contributions ?? []).map((c) => c.document_id)).toEqual([doc(4)]);
  });

  it('17. no direct-write bypass for service or operator roles', async () => {
    const generation = (await generations(1))[0];
    const attempts = [
      service.from('spreadsheet_transaction_generations').insert({ organization_id: ORG,
        project_id: PROJECT, document_id: doc(1), source_artifact_id: ARTIFACT.B,
        source_authority_version: 2, status: 'complete', expected_row_count: 0 }),
      service.from('spreadsheet_transaction_generations').update({ status: 'failed' }).eq('id', generation.id),
      service.from('spreadsheet_transaction_generation_rows').delete().eq('generation_id', generation.id),
      service.from('spreadsheet_transaction_generation_batches').insert({ generation_id: generation.id,
        batch_index: 99, row_count: 1, payload_sha256: 'a'.repeat(64) }),
      service.from('spreadsheet_project_contributions').insert({ organization_id: ORG,
        project_id: PROJECT, document_id: doc(1), state: 'included', generation_id: generation.id,
        coverage_state: 'reviewed', membership_version: 99 }),
      owner.rpc('begin_spreadsheet_transaction_generation', { p_organization_id: ORG,
        p_project_id: PROJECT, p_document_id: doc(1), p_source_artifact_id: ARTIFACT.B,
        p_source_authority_version: 2, p_expected_row_count: 0, p_expected_batch_count: 0,
        p_expected_manifest_sha256: 'a'.repeat(64), p_request_key: 'owner-bypass' }),
    ];
    for (const attempt of attempts) {
      const { error } = await attempt;
      expect(error?.code).toBe('42501');
    }
    expect(await byKey(1, 'owner-bypass')).toBeUndefined();
    expect((await generations(1))[0]).toEqual(generation);
  });

  it('18. nothing staged, failed or merely completed is serving-eligible', async () => {
    for (const n of [1, 2, 3, 4, 5]) {
      expect(await readPublication(n)).toMatchObject({ serving_eligible: false });
    }
  });
});
