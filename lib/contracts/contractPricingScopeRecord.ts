import { createHash } from 'node:crypto';
import type { ContractRateScheduleRow } from '@/lib/contracts/types';
import type { PricingSourceScopeResult } from '@/lib/contracts/pricingSourceScope';

/**
 * Immutable record of the pricing scope contract intelligence used to select
 * the consumer rate rows (ADR-RATE-ROWS slice 2b). It is bound into the A1
 * publication (extraction.diagnostics.contract_pricing_scope_v1) so the A2
 * contract_rate_rows owner verifies exactly the rows the consumer uses: the
 * same family, the same scope, the same ordered row inventory. Built from the
 * values buildContractIntelligencePricingSourcePreparation already computed;
 * it decides nothing itself.
 */
/**
 * Version 2 (Gate 3 rate-scope integrity): each recorded row carries the
 * consumer's identity, family and served values (page, description, unit,
 * rate), so the database reconciles every candidate against exactly what the
 * consumer uses, not against the candidate list it is handed.
 */
export const CONTRACT_PRICING_SCOPE_RECORD_VERSION = 2 as const;
export const CONTRACT_PRICING_SCOPE_BUILDER = 'buildContractIntelligencePricingSourcePreparation@1';

export type ContractRateFamily =
  | 'professional_services_table' | 'exhibit_a_table' | 'exhibit_a_text_recovery'
  | 'mdot_section_905_bid_schedule' | 'page_priced_schedule' | 'structural_table'
  | 'tdot_appendix_b_stitched_table' | 'typed_rate_table' | 'canonical_assembly'
  | 'fallback_source_entries' | 'mixed' | 'none';

export type ContractPricingScopeRecordV1 = Readonly<{
  version: typeof CONTRACT_PRICING_SCOPE_RECORD_VERSION;
  builder: typeof CONTRACT_PRICING_SCOPE_BUILDER;
  document_type: string | null;
  guidance_page_ranges: unknown;
  guidance_digest: string | null;
  operator_page_hints: readonly number[];
  capture_state: string;
  page_scope_applicable: boolean;
  unscoped_compatibility: boolean;
  scope_kind: string;
  scope_authoritative_pages: readonly number[];
  scope_blocked_reason: string | null;
  /** Pages on which page_priced_schedule rows were admitted, ascending. */
  priced_pages: readonly number[];
  source_family: ContractRateFamily;
  /** The consumer's row inventory, in the consumer's order. */
  rows: ReadonlyArray<Readonly<{
    row_id: string;
    source_kind: ContractRateFamily;
    page: number | null;
    description: string | null;
    unit: string | null;
    rate: number | null;
  }>>;
}>;

/** Family of one consumer row: its source_kind, else the builder's row-id convention. */
export function contractRateRowFamily(row: Pick<ContractRateScheduleRow, 'row_id' | 'source_kind'>): ContractRateFamily {
  if (row.source_kind) return row.source_kind;
  if (row.row_id.startsWith('contract:')) return 'canonical_assembly';
  if (row.row_id.startsWith('rate_row:fallback:')) return 'fallback_source_entries';
  return 'typed_rate_table';
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>).sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function buildContractPricingScopeRecord(params: Readonly<{
  documentType: string | null;
  operatorPageRanges: unknown;
  operatorPageHints: readonly number[];
  captureState: string;
  pageScopeApplicable: boolean;
  unscopedCompatibility: boolean;
  scope: PricingSourceScopeResult;
  pricedPages: Iterable<number>;
  rows: readonly ContractRateScheduleRow[];
}>): ContractPricingScopeRecordV1 {
  const ranges = params.operatorPageRanges ?? null;
  const families = [...new Set(params.rows.map(contractRateRowFamily))];
  return Object.freeze({
    version: CONTRACT_PRICING_SCOPE_RECORD_VERSION,
    builder: CONTRACT_PRICING_SCOPE_BUILDER,
    document_type: params.documentType,
    guidance_page_ranges: ranges,
    guidance_digest: ranges == null ? null : createHash('sha256').update(canonicalJson(ranges)).digest('hex'),
    operator_page_hints: [...params.operatorPageHints],
    capture_state: params.captureState,
    page_scope_applicable: params.pageScopeApplicable,
    unscoped_compatibility: params.unscopedCompatibility,
    scope_kind: params.scope.kind,
    scope_authoritative_pages: [...params.scope.authoritativePages],
    scope_blocked_reason: params.scope.blockedReason,
    priced_pages: [...new Set(params.pricedPages)].sort((a, b) => a - b),
    // One precedence step can still mix kinds (Exhibit A table + text recovery);
    // a mixed set is recorded as such and never verifies as a whole.
    source_family: families.length === 0 ? 'none' : families.length === 1 ? families[0] : 'mixed',
    rows: params.rows.map((row) => Object.freeze({
      row_id: row.row_id,
      source_kind: contractRateRowFamily(row),
      page: typeof row.page === 'number' && Number.isFinite(row.page) ? row.page : null,
      description: row.description ?? null,
      unit: row.unit ?? null,
      rate: typeof row.rate === 'number' && Number.isFinite(row.rate) ? row.rate : null,
    })),
  });
}
