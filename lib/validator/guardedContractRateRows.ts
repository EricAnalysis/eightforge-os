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
