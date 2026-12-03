import type { ContractRateScheduleRow } from '@/lib/contracts/types';

/**
 * Guarded contract rate-row serving for the Validator (Gate 3, ADR-RATE-ROWS).
 *
 * Under guarded A2 serving, a machine rate row prices only when the current
 * contract_rate_rows generation for its document verified that exact row
 * (same row id and the same description, unit, rate and page). Every other
 * row is withheld with its reason and surfaced as an unverified rate row,
 * never dropped silently and never counted. Duplicate uploads are still
 * collapsed afterwards by the one logical-source resolver; human-reviewed rows
 * still join afterwards from their own ledger (P-B).
 */
export type GuardedContractRateRowRead = Readonly<{
  documentId: string;
  /** Reader publication_status, or read_failed / inconsistent / not_loaded. */
  status: string;
  publicationId: string | null;
  generationId: string | null;
  rows: ReadonlyArray<Readonly<{
    ordinal: number;
    verdict: string | null;
    reason: string | null;
    fact: Record<string, unknown> | null;
    withheld: Record<string, unknown> | null;
  }>>;
}>;

export type GuardedRateRowWithheld = Readonly<{
  documentId: string;
  rowId: string;
  page: number | null;
  description: string | null;
  /** The generation's own withholding reason, or the nonserving status. */
  reason: string;
  status: string;
  publicationId: string | null;
  generationId: string | null;
  candidateRate: number | null;
  /** Byte-identical uploads (same source SHA) of this row, withheld under this one entry. */
  aliasDocumentIds?: readonly string[];
}>;

// P-C: only a complete generation is pricing authority. A partial generation's
// verified rows stay withheld here (the reader also serves no row facts from
// it), so they can never satisfy pricing or Validator completion.
const SERVING_STATUSES = new Set(['complete']);

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function sameServedValues(row: ContractRateScheduleRow, fact: Record<string, unknown>): boolean {
  return text(row.description) === text(fact.description)
    && text(row.unit) === text(fact.unit)
    && num(row.rate) === num(fact.rate)
    && (num(row.page) ?? null) === (num(fact.page) ?? null);
}

export function governContractRateRows(
  documentId: string,
  rows: readonly ContractRateScheduleRow[],
  read: GuardedContractRateRowRead | undefined,
): { rows: ContractRateScheduleRow[]; withheld: GuardedRateRowWithheld[] } {
  const status = read?.status ?? 'not_loaded';
  const served = new Map<string, Record<string, unknown>>();
  const listed = new Map<string, Readonly<{ reason: string | null; withheld: Record<string, unknown> | null }>>();
  for (const entry of read?.rows ?? []) {
    const rowId = text(entry.fact?.row_id) ?? text(entry.withheld?.row_id);
    if (!rowId) continue;
    if (entry.verdict === 'verified' && entry.fact && SERVING_STATUSES.has(status)) served.set(rowId, entry.fact);
    else listed.set(rowId, { reason: entry.reason, withheld: entry.withheld });
  }
  const kept: ContractRateScheduleRow[] = [];
  const withheld: GuardedRateRowWithheld[] = [];
  for (const row of rows) {
    const fact = served.get(row.row_id);
    if (fact && sameServedValues(row, fact)) {
      kept.push(row);
      continue;
    }
    const entry = listed.get(row.row_id);
    const reason = fact
      ? 'rate_row_differs_from_verified_fact'
      : entry?.reason ?? (SERVING_STATUSES.has(status) ? 'rate_row_not_in_bound_generation' : `rate_authority_${status}`);
    withheld.push({
      documentId, rowId: row.row_id, page: num(row.page), description: text(row.description), reason, status,
      publicationId: read?.publicationId ?? null, generationId: read?.generationId ?? null,
      candidateRate: num(entry?.withheld?.candidate_rate) ?? num(row.rate_authority?.status === 'review_required'
        ? row.rate_authority.candidate_rate : row.rate),
    });
  }
  return { rows: kept, withheld };
}

/**
 * Rate-schedule state under guarded serving: a PROJECTION of the governed
 * rate-row reader contract (each read's status and per-row verdicts) and of
 * the gate's own outcome (which rows are priceable, how many it withheld). It
 * decides nothing the reader and the gate did not already decide; it only
 * names the state so it is never collapsed into "schedule missing":
 *
 *   governing            a rate row is priceable: verified by a complete
 *                        generation, or human-reviewed (P-B); quarantined
 *                        (authored-unverified) items never count
 *   verified_incomplete  rows were verified, but in a generation that is not
 *                        complete (Post Disaster: 13 verified hourly rows, two
 *                        unresolved subtotal rows), so nothing is priceable
 *   review_required      rate rows exist, none verified (Goodlettsville OCR rows,
 *                        or consumer rows the gate withheld)
 *   unknown              no rate row is known, and some rate document's
 *                        authority is unread, nonserving, or an empty inventory.
 *                        An empty inventory is not evidence of absence (P-A).
 *   missing              evidence-qualified absence: the project has no
 *                        rate-source document at all
 *
 * Verified rate pages are source-qualified references: the document, physical
 * page and row of each verified row served by a complete generation, and of
 * each human-reviewed priceable item (with its assertion).
 */
export type GuardedRateScheduleAuthority = 'governing' | 'verified_incomplete' | 'review_required' | 'unknown' | 'missing';

export type GovernedRatePageReference = Readonly<{
  documentId: string;
  page: number;
  rowId: string;
  basis: 'verified_rate_row' | 'human_reviewed';
  generationId: string | null;
  assertionId: string | null;
}>;

/** The gate's priceable outcome for one item: what the projection needs from it. */
export type GovernedPriceableItem = Readonly<{
  source_document_id: string;
  record_id: string;
  human_review?: Readonly<{ assertion_id: string; source_document_id: string; physical_page_number: number }> | null;
}>;

export function governedRateScheduleAuthority(params: Readonly<{
  rateDocumentIds: readonly string[];
  reads: ReadonlyMap<string, GuardedContractRateRowRead>;
  priceableItems: readonly GovernedPriceableItem[];
  withheldRowCount: number;
}>): { authority: GuardedRateScheduleAuthority; pages: GovernedRatePageReference[] } {
  const pages: GovernedRatePageReference[] = [];
  let verifiedNotPriceable = false;
  let rowsExist = params.withheldRowCount > 0;
  for (const documentId of params.rateDocumentIds) {
    const read = params.reads.get(documentId);
    if (!read) continue;
    if (read.rows.length > 0) rowsExist = true;
    for (const row of read.rows) {
      if (row.verdict !== 'verified') continue;
      if (read.status !== 'complete' || !row.fact) { verifiedNotPriceable = true; continue; }
      const page = num(row.fact.page);
      const rowId = text(row.fact.row_id);
      if (page !== null && Number.isInteger(page) && page > 0 && rowId) {
        pages.push({ documentId, page, rowId, basis: 'verified_rate_row', generationId: read.generationId, assertionId: null });
      }
    }
  }
  for (const item of params.priceableItems) {
    const review = item.human_review;
    if (review && Number.isInteger(review.physical_page_number) && review.physical_page_number > 0) {
      pages.push({ documentId: review.source_document_id, page: review.physical_page_number, rowId: item.record_id,
        basis: 'human_reviewed', generationId: null, assertionId: review.assertion_id });
    }
  }
  pages.sort((a, b) => a.documentId.localeCompare(b.documentId) || a.page - b.page || a.rowId.localeCompare(b.rowId));
  const authority: GuardedRateScheduleAuthority = params.priceableItems.length > 0 ? 'governing'
    : verifiedNotPriceable ? 'verified_incomplete'
      : rowsExist ? 'review_required'
        : params.rateDocumentIds.length > 0 ? 'unknown'
          : 'missing';
  return { authority, pages };
}

/** Operator-facing source-qualified page references: "p.2 (document / row)". */
export function governedRatePagesDisplay(pages: readonly GovernedRatePageReference[]): string | null {
  return pages.length === 0 ? null
    : pages.map((ref) => `p.${ref.page} (${ref.documentId} / ${ref.rowId})`).join('; ');
}
