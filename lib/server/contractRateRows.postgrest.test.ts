/**
 * Gate 3 contract rate rows, end to end through the real authoritative path
 * against a DISPOSABLE PostgreSQL + PostgREST stack (scripts/qualify-gate3-
 * contract-rate-rows.sh): verified A1 publication (publishNewBlobExtraction),
 * scope binding through the existing A1 update path and promotion
 * (bindContractRateRows), and the guarded reader. Skipped unless
 * RATE_ROWS_E2E_URL and RATE_ROWS_E2E_JWT_SECRET are set.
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

const url = process.env.RATE_ROWS_E2E_URL;
const secret = process.env.RATE_ROWS_E2E_JWT_SECRET;
const mode = process.env.RATE_ROWS_E2E_MODE ?? 'authoritative';
const ORG = 'e2e00000-0000-4000-8000-000000000001';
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

/** The consumer rows the production builder selects, and the scope record contract intelligence binds. */
function consumer(n: number, pages: number[]): { rows: ContractRateScheduleRow[]; record: ReturnType<typeof buildContractPricingScopeRecord> } {
  const p = payload(n) as { extraction: { content_layers_v1: { pdf: { layout_observations_v1: unknown } } } };
  const rows = pages.includes(3)
    ? buildPagePricedScheduleRows(reconstruction(), p.extraction.content_layers_v1.pdf.layout_observations_v1,
      { sourceDocumentId: doc(n), sourceArtifactId: art(n), totalPhysicalPages: 3 })
    : [];
  return { rows, record: scope(rows, pages) };
}
function scope(rows: ContractRateScheduleRow[], pages: number[]) {
  return buildContractPricingScopeRecord({
    documentType: 'contract', operatorPageRanges: pages.map((p) => ({ start: p, end: p })), operatorPageHints: pages,
    captureState: 'captured', pageScopeApplicable: true, unscopedCompatibility: false,
    scope: { kind: 'authoritative', authoritativePages: pages, provisionalPages: [], blockedReason: null, blockedPages: [], diagnostics: [] },
    pricedPages: pages, rows,
  });
}

let service: SupabaseClient;
async function publish(n: number) {
  await publishNewBlobExtraction(service, { documentId: doc(n), organizationId: ORG, data: payload(n), requestId: randomUUID(),
    verifiedSource: { sourceArtifactId: art(n), sourceSha256: 'a'.repeat(64), storageObjectVersion: 'v1' } });
}
async function reader(n: number) {
  const { data, error } = await service.rpc('read_a2_current_contract_rate_rows', { p_organization_id: ORG, p_document_id: doc(n) });
  if (error) throw new Error(error.message);
  return data as Array<{ publication_status: string; evidence_verdict: string | null; withholding_reason: string | null;
    row_fact: Record<string, unknown> | null; withheld_fact: Record<string, unknown> | null }>;
}
async function generations(n: number) {
  const { data, error } = await service.from('source_output_generations').select('id, status, authority_version')
    .eq('document_id', doc(n)).eq('owner', 'contract_rate_rows').order('created_at');
  if (error) throw new Error(error.message);
  return data as Array<{ id: string; status: string; authority_version: number }>;
}

describe.skipIf(!url || !secret)(`contract rate rows end to end (${mode} mode, disposable PostgREST)`, () => {
  beforeAll(() => {
    // The production client, addressed to a bare PostgREST (no /rest/v1 gateway prefix).
    service = createClient('http://disposable.invalid', jwt({ role: 'service_role' }), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: (input, init) => fetch(String(input instanceof Request ? input.url : input)
        .replace('http://disposable.invalid/rest/v1', url!.replace(/\/$/, '')), init) },
    });
  });

  it.skipIf(mode !== 'authoritative')('binds the consumer scope and serves verified priced rows', async () => {
    await publish(1);
    const { rows, record } = consumer(1, [3]);
    expect(rows.map((r) => r.row_id)).toEqual(['page_priced_schedule:p3:r0', 'page_priced_schedule:p3:r1']);
    const result = await bindContractRateRows(service, { organizationId: ORG, documentId: doc(1), scopeRecord: record, consumerRows: rows });
    expect(result?.status).toBe('complete');
    const read = await reader(1);
    expect(read.every((r) => r.publication_status === 'complete')).toBe(true);
    expect(read.map((r) => [r.row_fact?.description, r.row_fact?.rate])).toEqual([['Vegetative debris', 12.5], ['Stumps', 40]]);
    // An exact re-bind is a replay, not a new publication or generation.
    const again = await bindContractRateRows(service, { organizationId: ORG, documentId: doc(1), scopeRecord: record, consumerRows: rows });
    expect(again?.publicationId).toBe(result?.publicationId);
    expect(again?.generationId).toBe(result?.generationId);
  });

  it.skipIf(mode !== 'authoritative')('a scope change re-binds on a new A1 version and keeps history', async () => {
    await publish(2);
    const first = consumer(2, [3]);
    const done = await bindContractRateRows(service, { organizationId: ORG, documentId: doc(2), scopeRecord: first.record, consumerRows: first.rows });
    expect(done?.status).toBe('complete');
    const changed = consumer(2, [9]);  // operator guidance now names page 9: no priced rows in scope
    const after = await bindContractRateRows(service, { organizationId: ORG, documentId: doc(2), scopeRecord: changed.record, consumerRows: changed.rows });
    expect(after?.publicationId).not.toBe(done?.publicationId);
    expect(after?.status).toBe('pending_evidence_review');
    const history = await generations(2);
    expect(history.map((g) => g.status)).toEqual(['complete', 'pending_evidence_review']);
    expect((await reader(2))[0].publication_status).toBe('pending_evidence_review');
  });

  it.skipIf(mode !== 'authoritative')('a source-precedence change to an unbound family never completes', async () => {
    await publish(3);
    const structural = { row_id: 'structural_table:pdf:table:p3:t0:r1', source_kind: 'structural_table', page: 3,
      description: 'Vegetative debris', unit: 'CY', rate: 12.5, category: null, source_anchor_ids: ['pdf:table:p3:t0:r1'],
      rate_raw: '$12.50', material_type: null, unit_type: null, rate_amount: 12.5,
      rate_authority: { status: 'read', basis: 'native_text' } } as unknown as ContractRateScheduleRow;
    const result = await bindContractRateRows(service, { organizationId: ORG, documentId: doc(3),
      scopeRecord: scope([structural], []), consumerRows: [structural] });
    expect(result?.status).toBe('pending_evidence_review');
    expect((await reader(3)).map((r) => [r.withholding_reason, r.row_fact])).toEqual([['rate_source_unbound', null]]);
  });

  it.skipIf(mode !== 'authoritative')('a scanned schedule stays visible as review-required, never as a rate', async () => {
    await publish(7);
    const scanned = { row_id: 'structural_table:pdf:table:p2:t3:r1', source_kind: 'structural_table', page: 2,
      description: 'Loading and Hauling Vegetative Debris', unit: 'Cubic Yard (CY)', rate: null, category: null,
      source_anchor_ids: ['pdf:table:p2:t3:r1'], rate_raw: '$27.00', material_type: null, unit_type: null, rate_amount: null,
      rate_authority: { status: 'review_required', basis: 'scanned_source', candidate_rate: 27, candidate_rate_raw: '$27.00' },
    } as unknown as ContractRateScheduleRow;
    const result = await bindContractRateRows(service, { organizationId: ORG, documentId: doc(7),
      scopeRecord: scope([scanned], [2]), consumerRows: [scanned] });
    expect(result?.status).toBe('pending_evidence_review');
    const [row] = await reader(7);
    expect(row).toMatchObject({ publication_status: 'pending_evidence_review', evidence_verdict: 'unsupported',
      withholding_reason: 'rate_review_required', row_fact: null });
    expect(row.withheld_fact).toMatchObject({ rate: null, candidate_rate: 27, rate_status: 'review_required',
      description: 'Loading and Hauling Vegetative Debris' });
  });

  it.skipIf(mode !== 'authoritative')('an incomplete consumer inventory and forged evidence are withheld', async () => {
    await publish(4);
    const { rows } = consumer(4, [3]);
    const partial = await bindContractRateRows(service, { organizationId: ORG, documentId: doc(4),
      scopeRecord: scope([rows[0]], [3]), consumerRows: [rows[0]] });
    expect(partial?.status).toBe('evidence_qualified_partial');
    expect((await reader(4)).map((r) => r.withholding_reason)).toEqual([null, 'rate_row_not_priced_by_extractor']);

    await publish(5);
    const own = consumer(5, [3]);
    const forged = own.rows.map((row, i) => (i === 1 ? { ...row, description: 'Stumps and roots' } : row));
    const tampered = await bindContractRateRows(service, { organizationId: ORG, documentId: doc(5),
      scopeRecord: scope(forged, [3]), consumerRows: forged });
    expect(tampered?.status).toBe('evidence_qualified_partial');
    expect((await reader(5)).map((r) => r.withholding_reason)).toEqual([null, 'rate_row_text_mismatch']);
  });

  it.skipIf(mode !== 'shadow')('shadow mode binds and promotes nothing', async () => {
    const { rows, record } = consumer(6, [3]);
    expect(await bindContractRateRows(service, { organizationId: ORG, documentId: doc(6), scopeRecord: record, consumerRows: rows })).toBeNull();
    expect(await generations(6)).toEqual([]);
    expect((await reader(6))[0].publication_status).toBe('shadow');
  });
});
