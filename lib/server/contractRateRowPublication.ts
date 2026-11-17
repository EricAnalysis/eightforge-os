import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { pickPreferredExtractionBlob } from '@/lib/blobExtractionSelection';
import type { ContractPricingScopeRecordV1 } from '@/lib/contracts/contractPricingScopeRecord';
import { CONTRACT_PRICING_SCOPE_RECORD_VERSION, contractRateRowFamily } from '@/lib/contracts/contractPricingScopeRecord';
import type { ContractRateScheduleRow } from '@/lib/contracts/types';
import { STRUCTURAL_DESCRIPTION_RULE } from '@/lib/contracts/exhibitARateTableRows';
import type {
  PagePricedScheduleReconstruction,
  PricedSchedulePage,
  PricedScheduleRow,
} from '@/lib/extraction/pdf/pagePricedScheduleReconstruction';
import { canonicalJson } from '@/lib/extraction/domain/hash';
import { pricingAuthoritativePage } from '@/lib/extraction/pdf/pricedScheduleAuthority';
import {
  publishUpdatedBlobExtraction,
  readCanonicalAuthorityMode,
  readCompleteBlobCandidateSet,
} from '@/lib/server/blobExtractionPublication';

/**
 * Canonical contract rate rows (ADR-RATE-ROWS slice 2b). The candidates are
 * exactly the rows existing contract intelligence selected (its family, scope
 * and order, recorded in the bound contract_pricing_scope_v1 record), plus,
 * for the page_priced_schedule family, every required reconstruction row in
 * the recorded scope (a declined row is a candidate with a reason). Only
 * page_priced_schedule rows can verify; every other family is kept visible
 * and always withheld by the database.
 */
export type ContractRateRowCandidate = Readonly<{ source_path: readonly string[]; fact: Record<string, unknown> }>;

type PayloadLike = Record<string, unknown>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function pdfLayer(payload: PayloadLike): Record<string, unknown> | null {
  return asRecord(asRecord(asRecord(asRecord(payload.extraction)?.content_layers_v1)?.pdf));
}

export function boundScopeRecord(payload: PayloadLike): ContractPricingScopeRecordV1 | null {
  const record = asRecord(asRecord(asRecord(payload.extraction)?.diagnostics)?.contract_pricing_scope_v1);
  return record && record.version === CONTRACT_PRICING_SCOPE_RECORD_VERSION ? record as unknown as ContractPricingScopeRecordV1 : null;
}

function observationIds(refs: ReadonlyArray<{ observation_id?: string }> | undefined): string[] {
  return (refs ?? []).flatMap((ref) => (ref.observation_id ? [ref.observation_id] : []));
}

function requiredRow(row: PricedScheduleRow): boolean {
  const roles = new Set(row.cells.map((cell) => cell.role));
  return roles.has('description') && roles.has('rate');
}

function rateStatus(row: ContractRateScheduleRow): string {
  return row.rate_authority?.status ?? (row.rate == null ? 'review_required' : 'read');
}

function pricedFact(row: ContractRateScheduleRow, projected: PricedSchedulePage | null, rowIndex: number): Record<string, unknown> {
  const rateCell = projected?.rows.find((candidate) => candidate.row_index === rowIndex)
    ?.cells.find((cell) => cell.role === 'rate') ?? null;
  const structured = rateCell?.structured_rate ?? null;
  return {
    status: 'priced', row_id: row.row_id, source_kind: 'page_priced_schedule', page: row.page,
    description: row.description, unit: row.unit, origin_destination: row.origin_destination ?? null,
    category: row.category, rate: row.rate, rate_status: rateStatus(row),
    rate_text: structured?.amount_text ?? rateCell?.raw_text ?? null,
    rate_observation_ids: structured?.amount_source_ref?.observation_id
      ? [structured.amount_source_ref.observation_id] : observationIds(rateCell?.source_refs),
    category_cell: row.source_category_evidence
      ? { raw_text: row.source_category_evidence.raw_text, observation_ids: observationIds(row.source_category_evidence.source_refs) }
      : null,
    cells: (row.pricing_cell_evidence ?? []).map((cell) => ({
      role: cell.source_cell_role, raw_text: cell.authored_raw_text, observation_ids: cell.source_observation_ids,
    })),
    // Not established by the observation proof (categorizer output, header
    // continuation, table segment): retained for review, never served
    // (read_a2_current_contract_rate_rows strips it).
    diagnostic: {
      canonical_category: row.canonical_category ?? null,
      category_resolution_status: row.category_resolution_status ?? null,
      ...(row.inherited_header ? { inherited_header: row.inherited_header } : {}),
      ...(row.table_segment ? { table_segment: row.table_segment } : {}),
    },
  };
}

/** A consumer row whose family cannot carry machine source proof: kept, visible, withheld. */
function unboundFact(row: ContractRateScheduleRow): Record<string, unknown> {
  return {
    status: 'unbound', row_id: row.row_id, source_kind: contractRateRowFamily(row), page: row.page,
    description: row.description, unit: row.unit, origin_destination: row.origin_destination ?? null,
    category: row.category, canonical_category: row.canonical_category ?? null,
    rate: null, rate_status: rateStatus(row),
    candidate_rate: row.rate_authority?.status === 'review_required' ? row.rate_authority.candidate_rate : row.rate,
    rate_raw: row.rate_raw, raw_cells: row.raw_cells ?? null, source_anchor_ids: row.source_anchor_ids,
    confidence: row.confidence ?? null,
  };
}

export function buildContractRateRowCandidates(params: Readonly<{
  payload: PayloadLike;
  consumerRows: readonly ContractRateScheduleRow[];
}>): ContractRateRowCandidate[] {
  const record = boundScopeRecord(params.payload);
  if (!record) throw new Error('No bound contract pricing scope record');
  const recordIds = record.rows.map((row) => row.row_id);
  const consumerIds = params.consumerRows.map((row) => row.row_id);
  if (JSON.stringify(recordIds) !== JSON.stringify(consumerIds)) {
    throw new Error('Consumer rate rows differ from the bound pricing scope record');
  }
  const candidates: ContractRateRowCandidate[] = [];
  const consumerById = new Map(params.consumerRows.map((row) => [row.row_id, row]));
  const pricedHandled = new Set<string>();
  const reconstruction = pdfLayer(params.payload)?.priced_schedule_reconstruction_v1 as PagePricedScheduleReconstruction | undefined;
  const pricedPages = new Set(record.priced_pages);
  if (reconstruction && Array.isArray(reconstruction.pages)) {
    reconstruction.pages.forEach((page: PricedSchedulePage, pageIndex: number) => {
      if (page.semantic_status === 'unresolved' || !pricedPages.has(page.physical_page_number)) return;
      const projected = pricingAuthoritativePage(page, reconstruction.parser_version);
      page.rows.forEach((row: PricedScheduleRow, rowIndex: number) => {
        if (!requiredRow(row)) return;
        const rowId = `page_priced_schedule:p${page.physical_page_number}:r${row.row_index}`;
        const consumer = consumerById.get(rowId);
        pricedHandled.add(rowId);
        candidates.push({
          source_path: ['extraction', 'content_layers_v1', 'pdf', 'priced_schedule_reconstruction_v1',
            'pages', String(pageIndex), 'rows', String(rowIndex)],
          fact: consumer
            ? pricedFact(consumer, projected, row.row_index)
            : { status: 'not_priced', row_id: rowId, page: page.physical_page_number,
                withholding_reason: projected ? 'rate_row_not_priced_by_extractor' : 'rate_row_page_not_pricing_authoritative' },
        });
      });
    });
  }
  // Native tables (Gate 3): a structural row whose four positioned cells all
  // name their source observations is bound to its published pdf.tables row;
  // every other money row of the same table is represented (placeholder or
  // its own candidate) so no table rate escapes the inventory.
  const tables = asRecord(pdfLayer(params.payload)?.tables)?.tables;
  const tableIndex = new Map<string, { tableIndex: number; rowIndex: number; page: number; tableId: string }>();
  if (Array.isArray(tables)) {
    (tables as PdfTableLike[]).forEach((table, ti) => table.rows?.forEach((row, ri) =>
      tableIndex.set(row.id, { tableIndex: ti, rowIndex: ri, page: row.page_number ?? table.page_number, tableId: table.id })));
  }
  const boundTables = new Set<string>();
  const representedTableRows = new Set<string>();
  params.consumerRows.forEach((row, index) => {
    if (pricedHandled.has(row.row_id)) return;
    const location = tableBindable(row) ? tableIndex.get(row.table_cell_evidence!.table_row_id) : undefined;
    if (location) {
      boundTables.add(location.tableId);
      representedTableRows.add(row.table_cell_evidence!.table_row_id);
      candidates.push({ source_path: tablePath(location), fact: tableFact(row) });
      return;
    }
    if (row.table_cell_evidence) representedTableRows.add(row.table_cell_evidence.table_row_id);
    candidates.push({
      source_path: ['extraction', 'diagnostics', 'contract_pricing_scope_v1', 'rows', String(index)],
      fact: unboundFact(row),
    });
  });
  if (Array.isArray(tables)) {
    for (const table of tables as PdfTableLike[]) {
      if (!boundTables.has(table.id)) continue;
      for (const row of table.rows ?? []) {
        if (representedTableRows.has(row.id) || !row.cells?.some((cell) => TABLE_MONEY_TEXT.test(cell.text ?? ''))) continue;
        candidates.push({ source_path: tablePath(tableIndex.get(row.id)!), fact: {
          status: 'not_priced', row_id: `structural_table:${row.id}`, page: row.page_number ?? table.page_number,
          withholding_reason: 'rate_row_not_priced_by_extractor' } });
      }
    }
  }
  return candidates;
}

type PdfTableLike = { id: string; page_number: number;
  rows?: Array<{ id: string; page_number?: number; cells?: Array<{ text?: string }> }> };

/** Mirrors extraction_authority_private.a2_table_money_text: a table row that can carry a rate. */
const TABLE_MONEY_TEXT = /[$#§]\s*[\d,]+(?:\.\d{1,2})?/;

function tablePath(location: { tableIndex: number; rowIndex: number }): string[] {
  return ['extraction', 'content_layers_v1', 'pdf', 'tables', 'tables', String(location.tableIndex), 'rows', String(location.rowIndex)];
}

function tableBindable(row: ContractRateScheduleRow): boolean {
  const evidence = row.table_cell_evidence;
  // A scanned (review-required) rate can never verify: it stays on the
  // review path with its candidate rate visible, not table-bound.
  // Only the semantic-role rule binds: a row read by role from an aligned,
  // source-established header (structural_table.semantic_roles@2).
  return contractRateRowFamily(row) === 'structural_table' && evidence != null && rateStatus(row) === 'read'
    && evidence.description_rule === STRUCTURAL_DESCRIPTION_RULE && evidence.unit_basis != null
    && evidence.cells.some((cell) => cell.role === 'rate')
    && evidence.cells.every((cell) => (cell.source_observation_ids?.length ?? 0) > 0);
}

/** A table-bound structural row: its role-aligned cells, verbatim, plus the derived values. */
function tableFact(row: ContractRateScheduleRow): Record<string, unknown> {
  const evidence = row.table_cell_evidence!;
  const rateCell = evidence.cells.find((cell) => cell.role === 'rate')!;
  return {
    status: 'table_priced', row_id: row.row_id, source_kind: 'structural_table', page: row.page,
    table_id: evidence.table_id, table_row_id: evidence.table_row_id,
    description: row.description, unit: row.unit, origin_destination: row.origin_destination ?? null,
    rate: row.rate, rate_status: rateStatus(row), rate_text: rateCell.authored_raw_text,
    // The description is derived from observed cells by a named, versioned rule.
    description_basis: 'derived', description_rule: evidence.description_rule, unit_basis: evidence.unit_basis,
    cells: evidence.cells.map((cell) => ({ role: cell.role, column_index: cell.column_index,
      raw_text: cell.authored_raw_text, observation_ids: cell.source_observation_ids })),
    diagnostic: { canonical_category: row.canonical_category ?? null, category: row.category ?? null,
      candidate_rate: row.rate_authority?.status === 'review_required' ? row.rate_authority.candidate_rate : null },
  };
}

/**
 * Key-order-insensitive JSON identity. The bound record comes back from jsonb
 * with its keys reordered, and undefined members are dropped on the way in;
 * comparing raw JSON.stringify output would re-publish A1 on every run.
 */
function jsonIdentity(value: unknown): string {
  return canonicalJson(value === undefined ? null : JSON.parse(JSON.stringify(value)));
}

function sameJson(left: unknown, right: unknown): boolean {
  return jsonIdentity(left) === jsonIdentity(right);
}

/**
 * Binds contract intelligence's pricing scope to the A1 publication and
 * promotes the contract_rate_rows generation for exactly that publication.
 * Authoritative mode only: in shadow mode nothing is written. The scope
 * record rides the existing A1 update path (Processing Hold, CAS, source
 * binding, history); an unchanged record is not re-published.
 */
export async function bindContractRateRows(
  admin: SupabaseClient,
  params: Readonly<{
    organizationId: string;
    documentId: string;
    scopeRecord: ContractPricingScopeRecordV1;
    consumerRows: readonly ContractRateScheduleRow[];
  }>,
): Promise<{ publicationId: string; generationId: string; status: string } | null> {
  if (await readCanonicalAuthorityMode(admin) !== 'authoritative') return null;
  const blobs = await readCompleteBlobCandidateSet(admin, params.documentId);
  const preferred = pickPreferredExtractionBlob(blobs);
  if (!preferred?.data) throw new Error('No preferred extraction to bind the pricing scope to');
  const data = preferred.data;
  let payload: PayloadLike = data;
  if (!sameJson(boundScopeRecord(data), params.scopeRecord)) {
    const extraction = asRecord(data.extraction) ?? {};
    payload = {
      ...data,
      extraction: { ...extraction, diagnostics: { ...(asRecord(extraction.diagnostics) ?? {}),
        contract_pricing_scope_v1: params.scopeRecord } },
    };
    await publishUpdatedBlobExtraction(admin, {
      documentId: params.documentId, organizationId: params.organizationId,
      extractionId: preferred.id, expectedData: data, data: payload,
    });
  }
  // The publication now current for the preferred extraction. Promotion
  // re-checks that its own immutable snapshot carries this scope record.
  const { data: authority, error: authorityError } = await admin.from('document_extraction_authority')
    .select('current_publication_id, preferred_extraction_id').eq('document_id', params.documentId).maybeSingle();
  const current = authority as { current_publication_id?: string; preferred_extraction_id?: string } | null;
  if (authorityError || !current?.current_publication_id || current.preferred_extraction_id !== preferred.id) {
    throw new Error(`Current A1 publication unavailable: ${authorityError?.message ?? 'not the preferred extraction'}`);
  }
  const publicationId = current.current_publication_id;
  const candidates = buildContractRateRowCandidates({ payload, consumerRows: params.consumerRows });
  const digest = createHash('sha256').update(jsonIdentity(candidates)).digest('hex').slice(0, 32);
  const { data: result, error } = await admin.rpc('promote_contract_rate_rows', {
    p_organization_id: params.organizationId, p_document_id: params.documentId,
    p_publication_id: publicationId, p_request_key: `rr:${publicationId}:${digest}`, p_candidates: candidates,
  }).single();
  if (error || !result) throw new Error(`promote_contract_rate_rows failed: ${error?.message ?? 'empty response'}`);
  const row = result as { generation_id: string; generation_status: string };
  return { publicationId, generationId: row.generation_id, status: row.generation_status };
}
