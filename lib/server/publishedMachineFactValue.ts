import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * F-1 (2026-12-01): what the machine published for a field, for the correction
 * journal. Under authoritative extraction the normalized facts live as A2
 * candidates of the document's current publication (owner `normalization`;
 * one generation per publication), not as `document_extractions` fact rows, so
 * the correction route's legacy lookup found nothing and journaled
 * `original_machine_value: null` even when the machine had published a value.
 *
 * Read-only provenance: it never decides authority. A withheld candidate's
 * value is reported together with its verdict and withholding reason, so the
 * journal never presents an unproven reading as a served one. Any read failure
 * yields null (the correction itself is unaffected and still records the
 * publication it was reviewed against).
 */
export type PublishedMachineFactSnapshot = Readonly<{
  value: unknown;
  confidence: number | null;
  source_label: string;
  field_key: string;
  evidence_verdict: 'verified' | 'unsupported' | 'pending';
  withholding_reason: string | null;
  publication_id: string;
}>;

type CandidateRow = {
  fact: Record<string, unknown> | null;
  evidence_verdict: PublishedMachineFactSnapshot['evidence_verdict'];
  withholding_reason: string | null;
  candidate_ordinal: number;
};

function factValue(fact: Record<string, unknown>): unknown {
  return fact.field_value_text ?? fact.field_value_number ?? fact.field_value_date ?? fact.field_value_boolean ?? null;
}

export async function readPublishedMachineFactValue(
  admin: SupabaseClient,
  params: Readonly<{ documentId: string; fieldKeys: readonly string[] }>,
): Promise<PublishedMachineFactSnapshot | null> {
  try {
    const { data: authority, error: authorityError } = await admin.from('document_extraction_authority')
      .select('current_publication_id').eq('document_id', params.documentId).maybeSingle();
    const publicationId = (authority as { current_publication_id?: string | null } | null)?.current_publication_id ?? null;
    if (authorityError || !publicationId) return null;
    const { data: generation, error: generationError } = await admin.from('source_output_generations')
      .select('id').eq('document_id', params.documentId).eq('owner', 'normalization')
      .eq('publication_id', publicationId).maybeSingle();
    const generationId = (generation as { id?: string } | null)?.id ?? null;
    if (generationError || !generationId) return null;
    const { data: candidates, error: candidatesError } = await admin.from('source_output_generation_candidates')
      .select('fact, evidence_verdict, withholding_reason, candidate_ordinal').eq('generation_id', generationId)
      .order('candidate_ordinal', { ascending: true });
    if (candidatesError) return null;
    const keys = new Set(params.fieldKeys);
    const matches = ((candidates ?? []) as CandidateRow[])
      .filter((row) => row.fact && typeof row.fact.field_key === 'string' && keys.has(row.fact.field_key));
    if (matches.length === 0) return null;
    // Two candidates with different values are not one machine reading: report none rather than pick one.
    const values = new Set(matches.map((row) => JSON.stringify(factValue(row.fact!))));
    if (values.size > 1) return null;
    const first = matches[0];
    const verdicts = new Set(matches.map((row) => row.evidence_verdict));
    return {
      value: factValue(first.fact!),
      confidence: typeof first.fact!.confidence === 'number' ? first.fact!.confidence : null,
      source_label: 'a2_normalization',
      field_key: String(first.fact!.field_key),
      // The weakest verdict among equal-valued candidates: never overstate a proof.
      evidence_verdict: verdicts.has('unsupported') ? 'unsupported' : verdicts.has('pending') ? 'pending' : 'verified',
      withholding_reason: matches.find((row) => row.withholding_reason)?.withholding_reason ?? null,
      publication_id: publicationId,
    };
  } catch {
    return null;
  }
}
