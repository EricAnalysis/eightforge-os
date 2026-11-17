/**
 * Gate 3 contract rate rows, end to end through the real authoritative path
 * against a DISPOSABLE PostgreSQL + PostgREST stack (scripts/qualify-gate3-
 * contract-rate-rows.sh): verified A1 publication (publishNewBlobExtraction),
 * scope binding through the existing A1 update path and promotion
 * (bindContractRateRows), and the guarded reader, with the production admin
 * client fetch wrapper (processing admission header). Phases (RATE_ROWS_E2E_MODE):
 * authoritative, hold (Processing Hold active, RATE_ROWS_E2E_ADMISSION names an
 * admission for the hold document), shadow. Skipped unless RATE_ROWS_E2E_URL
 * and RATE_ROWS_E2E_JWT_SECRET are set.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildContractPricingScopeRecord } from '@/lib/contracts/contractPricingScopeRecord';
import { buildPagePricedScheduleRows } from '@/lib/contracts/contractRateScheduleRows';
import type { ContractRateScheduleRow } from '@/lib/contracts/types';
import type { PagePricedScheduleReconstruction } from '@/lib/extraction/pdf/pagePricedScheduleReconstruction';
import { publishNewBlobExtraction } from '@/lib/server/blobExtractionPublication';
import { bindContractRateRows } from '@/lib/server/contractRateRowPublication';
import {
  runWithDocumentProcessingAdmission,
  withDocumentProcessingAdmissionHeader,
} from '@/lib/server/documentProcessingAdmissionContext';
import { readGuardedContractRateRows } from '@/lib/server/guardedContractRateRowRead';
import { governContractRateRows } from '@/lib/validator/guardedContractRateRows';

const url = process.env.RATE_ROWS_E2E_URL;
const secret = process.env.RATE_ROWS_E2E_JWT_SECRET;
const mode = process.env.RATE_ROWS_E2E_MODE ?? 'authoritative';
const ORG = 'e2e00000-0000-4000-8000-000000000001';
const SHA = 'a'.repeat(64);
const doc = (n: number) => `e2e00000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const art = (n: number) => `e2e00000-0000-4000-8000-0000000002${String(n).padStart(2, '0')}`;

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signed = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${signed}.${createHmac('sha256', secret!).update(signed).digest('base64url')}`;
}

const ref = (id: string, text: string) => ({ observation_id: id, text, x_min: 0, x_max: 1, y_min: 0, y_max: 1, source: 'pdfjs' as const });
const obs = (documentId: string, artifactId: string, id: string, text: string) => ({
  id, evidence_object_id: id, kind: 'pdf_layout_token', raw_text: text, text, physical_page_number: 3,
  source_document_id: documentId, source_artifact_id: artifactId, source_method: 'pdfjs', confidence: 0.95, weak: false,
  location: { page: 3, bounding_box: { x_min: 0, x_max: 1, y_min: 0, y_max: 1 } },
});
const cell = (role: string, text: string, refs: ReturnType<typeof ref>[]) =>
  ({ role, raw_text: text, source_refs: refs, x_min: 0, x_max: 1, y_min: 0, y_max: 1 });

function reconstruction(): PagePricedScheduleReconstruction {
  return { parser_version: 'priced_schedule_reconstruction_v6', pages: [{
    physical_page_number: 3, semantic_status: 'resolved', columns: [], rejected_spines: [], unassigned_lines: [],
    rows: [
      { row_index: 0, raw_text: 'Vegetative debris CY $12.50', cells: [
        cell('description', 'Vegetative debris', [ref('o1', 'Vegetative'), ref('o2', 'debris')]),
        cell('unit', 'CY', [ref('o3', 'CY')]), cell('rate', '$12.50', [ref('o4', '$12.50')])] },
      { row_index: 1, raw_text: 'Stumps EA $40.00', cells: [
        cell('description', 'Stumps', [ref('o5', 'Stumps')]), cell('unit', 'EA', [ref('o6', 'EA')]),
        cell('rate', '$40.00', [ref('o7', '$40.00')])] },
    ],
  }] } as unknown as PagePricedScheduleReconstruction;
}

function payload(n: number): Record<string, unknown> {
  const d = doc(n); const a = art(n);
  return { fields: {}, extraction: { content_layers_v1: { pdf: {
    priced_schedule_reconstruction_v1: reconstruction(),
    layout_observations_v1: { parser_version: 'pdf_layout_observations_v1', source_document_id: d, source_artifact_id: a,
      total_physical_pages: 3, observations: [['o1', 'Vegetative'], ['o2', 'debris'], ['o3', 'CY'], ['o4', '$12.50'],
        ['o5', 'Stumps'], ['o6', 'EA'], ['o7', '$40.00']].map(([id, text]) => obs(d, a, id, text)) },
  } } } };
}

/** Guidance as contract_upload_guidance stores it (null: no guidance row). */
type Guidance = Array<{ start: number; end: number }> | null;
const PAGE3: Guidance = [{ start: 3, end: 3 }];

function consumerRows(n: number, pages: number[]): ContractRateScheduleRow[] {
  const p = payload(n) as { extraction: { content_layers_v1: { pdf: { layout_observations_v1: unknown } } } };
  return pages.includes(3)
    ? buildPagePricedScheduleRows(reconstruction(), p.extraction.content_layers_v1.pdf.layout_observations_v1,
      { sourceDocumentId: doc(n), sourceArtifactId: art(n), totalPhysicalPages: 3 })
    : [];
}
/** The record contract intelligence binds: scope from the operator's guidance, documents.document_type 'contract'. */
function scope(rows: ContractRateScheduleRow[], guidance: Guidance) {
  const pages = (guidance ?? []).flatMap((r) => Array.from({ length: r.end - r.start + 1 }, (_, i) => r.start + i));
  return buildContractPricingScopeRecord({
    documentType: 'contract', operatorPageRanges: guidance, operatorPageHints: pages,
    captureState: 'captured', pageScopeApplicable: true, unscopedCompatibility: false,
    scope: { kind: 'authoritative', authoritativePages: pages, provisionalPages: [], blockedReason: null, blockedPages: [], diagnostics: [] },
    pricedPages: pages, rows,
  });
}

let service: SupabaseClient;
async function setGuidance(n: number, guidance: Guidance) {
  const { error } = guidance
    ? await service.from('contract_upload_guidance').upsert({ organization_id: ORG, document_id: doc(n),
        rate_schedule_included: 'yes', rate_schedule_page_ranges: guidance }, { onConflict: 'document_id' })
    : await service.from('contract_upload_guidance').delete().eq('document_id', doc(n));
  if (error) throw new Error(error.message);
}
async function publish(n: number, guidance: Guidance = PAGE3) {
  await setGuidance(n, guidance);
  await publishNewBlobExtraction(service, { documentId: doc(n), organizationId: ORG, data: payload(n), requestId: randomUUID(),
    verifiedSource: { sourceArtifactId: art(n), sourceSha256: SHA, storageObjectVersion: 'v1' } });
}
async function bind(n: number, rows: ContractRateScheduleRow[], guidance: Guidance = PAGE3) {
  return bindContractRateRows(service, { organizationId: ORG, documentId: doc(n), scopeRecord: scope(rows, guidance), consumerRows: rows });
}
async function reader(n: number) {
  const { data, error } = await service.rpc('read_a2_current_contract_rate_rows', { p_organization_id: ORG, p_document_id: doc(n) });
  if (error) throw new Error(error.message);
  return data as Array<{ publication_status: string; evidence_verdict: string | null; withholding_reason: string | null;
    row_fact: Record<string, unknown> | null; withheld_fact: Record<string, unknown> | null }>;
}
async function generations(n: number) {
  const { data, error } = await service.from('source_output_generations').select('id, status, publication_id, failure_code')
    .eq('document_id', doc(n)).eq('owner', 'contract_rate_rows').order('created_at');
  if (error) throw new Error(error.message);
  return data as Array<{ id: string; status: string; publication_id: string; failure_code: string | null }>;
}

describe.skipIf(!url || !secret)(`contract rate rows end to end (${mode} mode, disposable PostgREST)`, () => {
  beforeAll(() => {
    // The production admin client shape: bare PostgREST (no /rest/v1 prefix) and
    // the processing-admission fetch wrapper.
    service = createClient('http://disposable.invalid', jwt({ role: 'service_role' }), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: withDocumentProcessingAdmissionHeader((input, init) => fetch(String(input instanceof Request ? input.url : input)
        .replace('http://disposable.invalid/rest/v1', url!.replace(/\/$/, '')), init)) },
    });
  });

  it.skipIf(mode !== 'authoritative')('binds the consumer scope and serves verified priced rows; exact replay', async () => {
    await publish(1);
    const rows = consumerRows(1, [3]);
    const result = await bind(1, rows);
    expect(result?.status).toBe('complete');
    const read = await reader(1);
    expect(read.map((r) => [r.publication_status, r.row_fact?.description, r.row_fact?.rate])).toEqual([
      ['complete', 'Vegetative debris', 12.5], ['complete', 'Stumps', 40]]);
    // Served records never carry unverified metadata.
    expect(read.every((r) => r.row_fact && !('diagnostic' in r.row_fact) && !('canonical_category' in r.row_fact))).toBe(true);
    const again = await bind(1, rows);
    expect([again?.publicationId, again?.generationId]).toEqual([result?.publicationId, result?.generationId]);
    // The Validator gate through the production reader prices both rows.
    const read1 = await readGuardedContractRateRows(service, ORG, doc(1));
    expect(governContractRateRows(doc(1), rows, read1).rows).toHaveLength(2);
  });

  it.skipIf(mode !== 'authoritative')('a guidance change makes the bound scope stale until it is re-bound on a new A1 version', async () => {
    await publish(2);
    const done = await bind(2, consumerRows(2, [3]));
    expect(done?.status).toBe('complete');
    await setGuidance(2, [{ start: 9, end: 9 }]);   // operator moves the schedule to page 9
    const stale = await reader(2);
    expect(stale.map((r) => [r.publication_status, r.row_fact])).toEqual([['scope_stale', null], ['scope_stale', null]]);
    expect(governContractRateRows(doc(2), consumerRows(2, [3]), await readGuardedContractRateRows(service, ORG, doc(2))).rows).toEqual([]);
    const after = await bind(2, [], [{ start: 9, end: 9 }]);   // reprocessing under the new guidance
    expect(after?.publicationId).not.toBe(done?.publicationId);
    expect(after?.status).toBe('pending_evidence_review');
    expect((await generations(2)).map((g) => g.status)).toEqual(['complete', 'pending_evidence_review']);
    expect((await reader(2)).every((r) => r.publication_status === 'pending_evidence_review' && r.row_fact === null)).toBe(true);
  });

  it.skipIf(mode !== 'authoritative')('a record that disagrees with current guidance is a recorded failed generation', async () => {
    await publish(3);
    const rows = consumerRows(3, [3]);
    // Guidance failed to load during intelligence (record built without it).
    const failed = await bindContractRateRows(service, { organizationId: ORG, documentId: doc(3),
      scopeRecord: scope(rows, null), consumerRows: rows });
    expect(failed?.status).toBe('failed');
    expect((await generations(3)).map((g) => g.failure_code)).toEqual(['scope_record_stale']);
    // The reader names the stale scope ahead of the failed generation; nothing is served.
    expect((await reader(3)).map((r) => [r.publication_status, r.row_fact])).toEqual([['scope_stale', null]]);
  });

  it.skipIf(mode !== 'authoritative')('a source-precedence change to an unbound family never completes', async () => {
    await publish(4, null);
    const structural = { row_id: 'structural_table:pdf:table:p3:t0:r1', source_kind: 'structural_table', page: 3,
      description: 'Vegetative debris', unit: 'CY', rate: 12.5, category: null, source_anchor_ids: ['pdf:table:p3:t0:r1'],
      rate_raw: '$12.50', material_type: null, unit_type: null, rate_amount: 12.5,
      rate_authority: { status: 'read', basis: 'native_text' } } as unknown as ContractRateScheduleRow;
    const result = await bind(4, [structural], null);
    expect(result?.status).toBe('pending_evidence_review');
    expect((await reader(4)).map((r) => [r.withholding_reason, r.row_fact])).toEqual([['rate_source_unbound', null]]);
  });

  it.skipIf(mode !== 'authoritative')('incomplete inventory, forged evidence: partial, and a partial generation serves nothing', async () => {
    await publish(5);
    const rows = consumerRows(5, [3]);
    const partial = await bindContractRateRows(service, { organizationId: ORG, documentId: doc(5),
      scopeRecord: scope([rows[0]], PAGE3), consumerRows: [rows[0]] });
    expect(partial?.status).toBe('evidence_qualified_partial');
    const read = await reader(5);
    expect(read.map((r) => [r.evidence_verdict, r.withholding_reason, r.row_fact])).toEqual([
      ['verified', null, null], ['unsupported', 'rate_row_not_priced_by_extractor', null]]);
    expect(governContractRateRows(doc(5), [rows[0]], await readGuardedContractRateRows(service, ORG, doc(5))).rows).toEqual([]);

    await publish(6);
    const forged = consumerRows(6, [3]).map((row, i) => (i === 1 ? { ...row, description: 'Stumps and roots' } : row));
    const tampered = await bind(6, forged);
    expect(tampered?.status).toBe('evidence_qualified_partial');
    expect((await reader(6)).map((r) => r.withholding_reason)).toEqual([null, 'rate_row_text_mismatch']);
  });

  it.skipIf(mode !== 'authoritative')('promotion against a non-current publication is refused', async () => {
    const [current] = await generations(1);
    await publish(7);
    const { error } = await service.rpc('promote_contract_rate_rows', { p_organization_id: ORG, p_document_id: doc(7),
      p_publication_id: current.publication_id, p_request_key: 'rr:mismatch', p_candidates: [] });
    expect(error?.message).toContain('stale or unbound A1 publication');
  });

  it.skipIf(mode !== 'authoritative')('a byte-identical re-upload is a separate document with its own authority', async () => {
    await publish(8);
    const result = await bind(8, consumerRows(8, [3]));
    expect(result?.status).toBe('complete');
    const [first] = await generations(1);
    const [second] = await generations(8);
    expect(second.publication_id).not.toBe(first.publication_id);
  });

  it.skipIf(mode !== 'authoritative')('prepares the hold document: scope record already bound in A1', async () => {
    await setGuidance(9, PAGE3);
    const data = payload(9) as { extraction: Record<string, unknown> };
    data.extraction.diagnostics = { contract_pricing_scope_v1: scope(consumerRows(9, [3]), PAGE3) };
    await publishNewBlobExtraction(service, { documentId: doc(9), organizationId: ORG, data, requestId: randomUUID(),
      verifiedSource: { sourceArtifactId: art(9), sourceSha256: SHA, storageObjectVersion: 'v1' } });
    expect(await generations(9)).toEqual([]);
  });

  it.skipIf(mode !== 'hold')('Processing Hold: unadmitted binding refused, the admitted unit of work proceeds', async () => {
    // Published before the hold (runner), bound now.
    const rows = consumerRows(9, [3]);
    await expect(bind(9, rows)).rejects.toThrow(/protected processing write refused|held_unadmitted|document_processing_write_fenced/);
    expect(await generations(9)).toEqual([]);
    const admitted = await runWithDocumentProcessingAdmission(process.env.RATE_ROWS_E2E_ADMISSION!, () => bind(9, rows));
    expect(admitted?.status).toBe('complete');
  });

  it.skipIf(mode !== 'shadow')('shadow mode binds and promotes nothing', async () => {
    const rows = consumerRows(10, [3]);
    expect(await bind(10, rows)).toBeNull();
    expect(await generations(10)).toEqual([]);
    expect((await reader(10))[0].publication_status).toBe('shadow');
  });
});
