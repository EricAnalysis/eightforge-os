/** Manual disposable-PostgREST benchmark. Seed with seed-a2-s2-processing-benchmark.sql first. */
import { createHmac, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { expect, it, vi } from 'vitest';

import { sha256Hex } from '@/lib/extraction/domain/hash';
import { persistTransactionDataForDocument } from '@/lib/server/transactionDataPersistence';
import { publishSpreadsheetGenerationFromProcessing,
  resolveSpreadsheetProcessingSource } from '@/lib/server/spreadsheetGenerationProcessing';

const url = process.env.A2_S2_BENCH_URL;
const secret = process.env.A2_S2_BENCH_JWT_SECRET;
const org = 'a2580000-0000-4000-8000-000000000101';
const project = 'a2580000-0000-4000-8000-000000000201';
const document = 'a2580000-0000-4000-8000-000000000301';
const artifact = 'a2580000-0000-4000-8000-000000000401';
const bytes = new TextEncoder().encode('one actual downloaded workbook').buffer;

function bearer(key: string) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const head = encode({ alg: 'HS256', typ: 'JWT' });
  const body = encode({ role: 'service_role', exp: Math.floor(Date.now() / 1000) + 3600 });
  const signed = `${head}.${body}`;
  return `${signed}.${createHmac('sha256', key).update(signed).digest('base64url')}`;
}

it.skipIf(!url || !secret)('measures source-bound adapter and legacy writer on disposable PostgREST', async () => {
  const endpoint = url!;
  const token = bearer(secret!);
  const calls: Array<{ path: string; ms: number; bytes: number }> = [];
  async function request(path: string, method = 'GET', body?: unknown,
    accept = 'application/json') {
    const start = performance.now();
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const response = await fetch(new URL(path, endpoint), {
      method, headers: { authorization: `Bearer ${token}`,
        'content-type': 'application/json', accept,
        prefer: path.startsWith('/rpc/') ? 'return=representation' : 'return=minimal' }, body: payload,
    });
    const text = await response.text();
    calls.push({ path: path.split('?')[0], ms: performance.now() - start,
      bytes: Buffer.byteLength(payload ?? '') });
    const data = text ? JSON.parse(text) : null;
    return response.ok ? { data, error: null }
      : { data: null, error: data ?? { message: `HTTP ${response.status}` } };
  }
  const admin = {
    rpc(name: string, args: Record<string, unknown>) {
      return request(`/rpc/${name}`, 'POST', args, 'application/json');
    },
    from(table: string) {
      return {
        select(columns: string) {
          const filters: string[] = [];
          const chain = {
            eq(column: string, value: unknown) {
              filters.push(`${column}=eq.${encodeURIComponent(String(value))}`);
              return chain;
            },
            single() {
              return request(`/${table}?select=${encodeURIComponent(columns)}&${filters.join('&')}`,
                'GET', undefined, 'application/vnd.pgrst.object+json');
            },
          };
          return chain;
        },
        delete() { return { eq(column: string, value: unknown) {
          return request(`/${table}?${column}=eq.${encodeURIComponent(String(value))}`, 'DELETE');
        } }; },
        insert(value: unknown) { return request(`/${table}`, 'POST', value); },
      };
    },
  };
  const rows = Array.from({ length: 1500 }, (_, index) => ({
    id: `transaction:sheet:${index + 2}`, evidence_ref: `sheet:sheet:row:${index + 2}`,
    source_sheet_name: 'Sheet', source_row_number: index + 2,
    raw_row: { A: `value ${index}` }, invoice_number: `I-${index}`,
    extended_cost: index + 1,
  }));
  const normalized = { source_type: 'transaction_data', row_count: rows.length,
    records: rows, summary: {} };
  const input = { admin: admin as never, organizationId: org, projectId: project,
    documentId: document, storageBucket: 'documents', storagePath: 'a/processing-bench.xlsx',
    storageVersionBeforeDownload: 'benchmark-version',
    storageVersionAfterDownload: 'benchmark-version', sourceBytes: bytes,
    processingIdentity: { status: 'persisted' as const, sourceArtifactId: artifact,
      sourceSha256: sha256Hex(bytes), storageObjectVersion: 'benchmark-version',
      outcome: 'newly_populated' as const, failure: null },
    processingAttemptId: `benchmark-${randomUUID()}`,
    extractionPayload: { extraction: { mode: 'spreadsheet', content_layers_v1: {
      spreadsheet: { workbook: { row_limit_reached: false },
        normalized_transaction_data: normalized },
    } } },
  };
  const probe = await admin.from('extraction_source_artifacts')
    .select('id, organization_id, source_document_id, source_sha256, storage_object_version, storage_bucket, storage_path, byte_length')
    .eq('id', artifact).eq('organization_id', org).eq('source_document_id', document).single();
  expect(probe.error).toBeNull();
  expect(probe.data).toMatchObject({ id: artifact, source_sha256: sha256Hex(bytes) });
  const sourceStart = performance.now();
  await resolveSpreadsheetProcessingSource(input);
  const sourceMs = performance.now() - sourceStart;
  vi.stubEnv('EIGHTFORGE_A2_S2_SHADOW_PUBLICATION_ENABLED', '1');
  const publicationStart = performance.now();
  const published = await publishSpreadsheetGenerationFromProcessing(input);
  const publicationMs = performance.now() - publicationStart;
  expect(published?.rowCount).toBe(rows.length);
  const firstPublicationCalls = [...calls];
  const retryStart = performance.now();
  const replay = await publishSpreadsheetGenerationFromProcessing(input);
  const replayMs = performance.now() - retryStart;
  expect(replay?.generationId).toBe(published?.generationId);
  const replayCalls = calls.slice(firstPublicationCalls.length);
  const readStart = performance.now();
  const read = await admin.rpc('read_spreadsheet_generation_publication', {
    p_organization_id: org, p_document_id: document });
  const readMs = performance.now() - readStart;
  expect(read.error).toBeNull();
  expect((read.data as Array<Record<string, unknown>>)[0].serving_eligible).toBe(false);
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const legacyStart = performance.now();
  const legacy = await persistTransactionDataForDocument({ admin: admin as never,
    organizationId: org, projectId: project, documentId: document, extracted: normalized });
  const legacyMs = performance.now() - legacyStart;
  log.mockRestore();
  expect(legacy.persisted).toBe(true);
  const legacyReadStart = performance.now();
  const legacyRead = await request(`/transaction_data_rows?select=id&document_id=eq.${document}&limit=1`);
  const legacyReadMs = performance.now() - legacyReadStart;
  expect(legacyRead.error).toBeNull();
  const counts: Record<string, number> = {};
  for (const call of calls) counts[call.path] = (counts[call.path] ?? 0) + 1;
  console.log('A2-S2 disposable PostgREST benchmark', JSON.stringify({ rows: rows.length,
    sourceMs, publicationMs, replayMs, readMs, legacyMs, legacyReadMs,
    requestCounts: counts, requestBodyBytes: calls.reduce((n, call) => n + call.bytes, 0),
    stageMs: firstPublicationCalls.filter(call => call.path.endsWith('stage_spreadsheet_transaction_batch'))
      .reduce((n, call) => n + call.ms, 0),
    finalizeMs: firstPublicationCalls.filter(call => call.path.endsWith('complete_spreadsheet_transaction_generation'))
      .reduce((n, call) => n + call.ms, 0),
    replayStageRequests: replayCalls.filter(call => call.path.endsWith('stage_spreadsheet_transaction_batch')).length,
  }));
  vi.unstubAllEnvs();
}, 120_000);
