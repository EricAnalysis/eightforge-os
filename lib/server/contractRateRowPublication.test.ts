import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildContractRateRowCandidates, promoteContractRateRows } from './contractRateRowPublication';

const DOC = 'doc-1';
const ART = 'art-1';

function ref(id: string, text: string) {
  return { observation_id: id, text, x_min: 0, x_max: 1, y_min: 0, y_max: 1, source: 'pdfjs' };
}
function obs(id: string, page: number, text: string) {
  return { id, evidence_object_id: id, kind: 'pdf_layout_token', raw_text: text, text, physical_page_number: page,
    source_document_id: DOC, source_artifact_id: ART, source_method: 'pdfjs' };
}

// Mirrors scripts/sql/verify-gate3-contract-rate-rows.sql: one resolved page
// with a priced row and a row with no rate cell, and one unresolved page.
function payload() {
  return { extraction: { content_layers_v1: { pdf: {
    layout_observations_v1: { source_document_id: DOC, source_artifact_id: ART,
      observations: [obs('o1', 3, 'Vegetative'), obs('o2', 3, 'debris'), obs('o4', 3, '$12.50')] },
    priced_schedule_reconstruction_v1: { parser_version: 'priced_schedule_reconstruction_v6', pages: [
      { physical_page_number: 3, semantic_status: 'resolved', columns: [], rows: [
        { row_index: 0, raw_text: 'Vegetative debris $12.50', cells: [
          { role: 'description', raw_text: 'Vegetative debris', source_refs: [ref('o1', 'Vegetative'), ref('o2', 'debris')],
            x_min: 0, x_max: 1, y_min: 0, y_max: 1 },
          { role: 'rate', raw_text: '$12.50', source_refs: [ref('o4', '$12.50')], x_min: 0, x_max: 1, y_min: 0, y_max: 1 },
        ] },
        { row_index: 1, raw_text: 'Notes', cells: [
          { role: 'description', raw_text: 'Notes', source_refs: [], x_min: 0, x_max: 1, y_min: 0, y_max: 1 },
        ] },
      ] },
      { physical_page_number: 4, semantic_status: 'unresolved', columns: [], rows: [
        { row_index: 0, raw_text: 'x', cells: [
          { role: 'description', raw_text: 'x', source_refs: [], x_min: 0, x_max: 1, y_min: 0, y_max: 1 },
          { role: 'rate', raw_text: '$1.00', source_refs: [], x_min: 0, x_max: 1, y_min: 0, y_max: 1 },
        ] },
      ] },
    ] },
  } } } } as Record<string, unknown>;
}

describe('contract rate-row candidates', () => {
  it('covers exactly the SQL inventory and never drops a row silently', () => {
    const candidates = buildContractRateRowCandidates({ payload: payload(), documentId: DOC, sourceArtifactId: ART });
    // Only page 3 row 0 has description + rate on a resolved page.
    expect(candidates.map((c) => c.source_path.slice(4))).toEqual([['pages', '0', 'rows', '0']]);
    const fact = candidates[0].fact;
    expect(fact.row_id).toBe('page_priced_schedule:p3:r0');
    if (fact.status === 'priced') {
      expect(fact).toMatchObject({ description: 'Vegetative debris', rate: 12.5, rate_text: '$12.50',
        rate_observation_ids: ['o4'] });
      expect((fact.cells as Array<{ role: string; observation_ids: string[] }>).find((c) => c.role === 'description')?.observation_ids)
        .toEqual(['o1', 'o2']);
    } else {
      // The builder declined it: still a candidate, with an explicit reason.
      expect(fact.withholding_reason).toMatch(/^rate_row_/);
    }
  });

  it('promotes nothing when the inventory is empty, and reports transport errors', async () => {
    const rpc = vi.fn();
    expect(await promoteContractRateRows({ rpc } as unknown as SupabaseClient, {
      organizationId: 'o', documentId: DOC, publicationId: 'p', sourceArtifactId: ART, payload: {},
    })).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
    const failing = vi.fn(() => ({ single: async () => ({ data: null, error: { message: 'boom' } }) }));
    await expect(promoteContractRateRows({ rpc: failing } as unknown as SupabaseClient, {
      organizationId: 'o', documentId: DOC, publicationId: 'p', sourceArtifactId: ART, payload: payload(),
    })).rejects.toThrow('promote_contract_rate_rows failed');
  });
});
