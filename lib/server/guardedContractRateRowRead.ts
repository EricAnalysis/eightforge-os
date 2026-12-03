import type { SupabaseClient } from '@supabase/supabase-js';
import type { GuardedContractRateRowRead } from '@/lib/validator/guardedContractRateRows';

type ReaderRow = {
  publication_status: string;
  publication_id: string | null;
  generation_id: string | null;
  candidate_ordinal: number | null;
  evidence_verdict: string | null;
  withholding_reason: string | null;
  row_fact: Record<string, unknown> | null;
  withheld_fact: Record<string, unknown> | null;
};

/**
 * One RPC pins the current A1 publication, its contract_rate_rows generation
 * and that generation's rows in a single database snapshot. A failed or
 * inconsistent read is reported as a nonserving status, never as an empty
 * clean set: the Validator's rate-row gate then withholds the document's rows.
 */
export async function readGuardedContractRateRows(
  admin: SupabaseClient,
  organizationId: string,
  documentId: string,
): Promise<GuardedContractRateRowRead> {
  const failed = (status: string): GuardedContractRateRowRead =>
    ({ documentId, status, publicationId: null, generationId: null, rows: [] });
  const { data, error } = await admin.rpc('read_a2_current_contract_rate_rows', {
    p_organization_id: organizationId,
    p_document_id: documentId,
  });
  if (error || !Array.isArray(data) || data.length === 0) return failed('read_failed');
  const rows = data as ReaderRow[];
  const first = rows[0]!;
  if (rows.some((row) => row.publication_status !== first.publication_status
    || row.publication_id !== first.publication_id || row.generation_id !== first.generation_id)) {
    return failed('inconsistent');
  }
  return {
    documentId,
    status: first.publication_status,
    publicationId: first.publication_id,
    generationId: first.generation_id,
    rows: rows.filter((row) => row.candidate_ordinal !== null).map((row) => ({
      ordinal: row.candidate_ordinal!,
      verdict: row.evidence_verdict,
      reason: row.withholding_reason,
      fact: row.row_fact,
      withheld: row.withheld_fact,
    })),
  };
}
