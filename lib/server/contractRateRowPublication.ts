import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildPagePricedScheduleRows } from '@/lib/contracts/contractRateScheduleRows';
import type { ContractRateScheduleRow } from '@/lib/contracts/types';
import type {
  PagePricedScheduleReconstruction,
  PricedSchedulePage,
} from '@/lib/extraction/pdf/pagePricedScheduleReconstruction';
import { pricingAuthoritativePage } from '@/lib/extraction/pdf/pricedScheduleAuthority';

/**
 * Canonical contract rate rows (ADR-RATE-ROWS). Candidates for the
 * `contract_rate_rows` A2 owner, built from the A1-published payload by the
 * existing row builder (buildPagePricedScheduleRows): no second extractor.
 * The inventory is every reconstruction row with description and rate cells
 * on a resolved page (mirrors extraction_authority_private.
 * a2_rate_row_expected_paths); a row the builder does not price stays a
 * candidate with an explicit reason, so no row disappears.
 */
export type ContractRateRowCandidate = Readonly<{
  source_path: readonly string[];
  fact: Record<string, unknown>;
}>;

type PayloadLike = Record<string, unknown>;

function pdfLayer(payload: PayloadLike): Record<string, unknown> | null {
  const extraction = payload.extraction as Record<string, unknown> | undefined;
  const layers = extraction?.content_layers_v1 as Record<string, unknown> | undefined;
  const pdf = layers?.pdf as Record<string, unknown> | undefined;
  return pdf ?? null;
}

function observationIds(refs: ReadonlyArray<{ observation_id?: string }> | undefined): string[] {
  return (refs ?? []).flatMap((ref) => (ref.observation_id ? [ref.observation_id] : []));
}

function hasRoles(row: PricedSchedulePage['rows'][number]): boolean {
  const roles = new Set(row.cells.map((cell) => cell.role));
  return roles.has('description') && roles.has('rate');
}

function rowFact(
  row: ContractRateScheduleRow,
  projectedPage: PricedSchedulePage | null,
  rowIndex: number,
): Record<string, unknown> {
  const projectedRow = projectedPage?.rows.find((candidate) => candidate.row_index === rowIndex) ?? null;
  const rateCell = projectedRow?.cells.find((cell) => cell.role === 'rate') ?? null;
  const structured = rateCell?.structured_rate ?? null;
  // The text the rate was read from, and the observations that carry it.
  const rateText = structured?.amount_text ?? rateCell?.raw_text ?? null;
  const rateIds = structured?.amount_source_ref?.observation_id
    ? [structured.amount_source_ref.observation_id]
    : observationIds(rateCell?.source_refs);
  return {
    status: 'priced',
    row_id: row.row_id,
    page: row.page,
    description: row.description,
    unit: row.unit,
    origin_destination: row.origin_destination ?? null,
    category: row.category,
    rate: row.rate,
    rate_status: row.rate_authority?.status ?? (row.rate == null ? 'review_required' : 'read'),
    rate_text: rateText,
    rate_observation_ids: rateIds,
    canonical_category: row.canonical_category ?? null,
    category_resolution_status: row.category_resolution_status ?? null,
    category_cell: row.source_category_evidence
      ? { raw_text: row.source_category_evidence.raw_text,
          observation_ids: observationIds(row.source_category_evidence.source_refs) }
      : null,
    cells: (row.pricing_cell_evidence ?? []).map((cell) => ({
      role: cell.source_cell_role, raw_text: cell.authored_raw_text, observation_ids: cell.source_observation_ids,
    })),
    ...(row.inherited_header ? { inherited_header: row.inherited_header } : {}),
    ...(row.table_segment ? { table_segment: row.table_segment } : {}),
  };
}

export function buildContractRateRowCandidates(params: Readonly<{
  payload: PayloadLike;
  documentId: string;
  sourceArtifactId: string;
}>): ContractRateRowCandidate[] {
  const pdf = pdfLayer(params.payload);
  const reconstruction = pdf?.priced_schedule_reconstruction_v1 as PagePricedScheduleReconstruction | undefined;
  if (!reconstruction || !Array.isArray(reconstruction.pages)) return [];
  const layer = pdf?.layout_observations_v1;
  const totalPages = Math.max(0, ...reconstruction.pages.map((page) => page.physical_page_number));
  const built = buildPagePricedScheduleRows(reconstruction, layer, {
    sourceDocumentId: params.documentId,
    sourceArtifactId: params.sourceArtifactId,
    totalPhysicalPages: totalPages,
  });
  const byId = new Map(built.map((row) => [row.row_id, row]));
  const candidates: ContractRateRowCandidate[] = [];
  reconstruction.pages.forEach((page, pageIndex) => {
    if (page.semantic_status === 'unresolved') return;
    const projected = pricingAuthoritativePage(page, reconstruction.parser_version);
    page.rows.forEach((row, rowIndex) => {
      if (!hasRoles(row)) return;
      const rowId = `page_priced_schedule:p${page.physical_page_number}:r${row.row_index}`;
      const builtRow = byId.get(rowId);
      candidates.push({
        source_path: ['extraction', 'content_layers_v1', 'pdf', 'priced_schedule_reconstruction_v1',
          'pages', String(pageIndex), 'rows', String(rowIndex)],
        fact: builtRow
          ? rowFact(builtRow, projected, row.row_index)
          : { status: 'not_priced', row_id: rowId, page: page.physical_page_number,
              withholding_reason: projected ? 'rate_row_not_priced_by_extractor' : 'rate_row_page_not_pricing_authoritative' },
      });
    });
  });
  return candidates;
}

/**
 * Promotes the published payload's rate rows under the contract_rate_rows
 * owner. Evidence problems never raise in the database (they become a failed
 * or partial generation); a transport or authority error is reported to the
 * caller, which treats rate rows as not served (fail closed).
 */
export async function promoteContractRateRows(
  admin: SupabaseClient,
  params: Readonly<{
    organizationId: string;
    documentId: string;
    publicationId: string;
    sourceArtifactId: string;
    payload: PayloadLike;
  }>,
): Promise<{ generationId: string; status: string } | null> {
  const candidates = buildContractRateRowCandidates(params);
  if (candidates.length === 0) return null;
  const digest = createHash('sha256').update(JSON.stringify(candidates)).digest('hex').slice(0, 32);
  const { data, error } = await admin.rpc('promote_contract_rate_rows', {
    p_organization_id: params.organizationId,
    p_document_id: params.documentId,
    p_publication_id: params.publicationId,
    p_request_key: `rr:${params.publicationId}:${digest}`,
    p_candidates: candidates,
  }).single();
  if (error || !data) throw new Error(`promote_contract_rate_rows failed: ${error?.message ?? 'empty response'}`);
  const row = data as { generation_id: string; generation_status: string };
  return { generationId: row.generation_id, status: row.generation_status };
}
