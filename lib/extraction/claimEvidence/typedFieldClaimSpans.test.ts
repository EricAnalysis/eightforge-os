import { describe, expect, it } from 'vitest';
import { attachTypedFieldClaimSpans, type ExtractionPayload } from '@/lib/server/documentExtraction';
import { buildEvidenceV1, type PageTextEvidence } from '@/lib/server/documentEvidencePipelineV1';
import { applyClaimSpanTransform } from './claimSpans';
import { buildNormalizationCandidates } from '@/lib/server/sourceBoundNormalizationPublication';

const pageText: PageTextEvidence[] = [
  { page_number: 1, source_method: 'pdf_text', text: 'SERVICES CONTRACT\nDated August 28, 2025 and effective\n  September 1, 2025.' },
  { page_number: 2, source_method: 'pdf_text',
    text: 'This contract ends December 31, 2026.\nTermination for convenience: either party may end this contract on 30 days notice.' },
];

function payloadWith(typed: Record<string, unknown>): ExtractionPayload {
  return {
    fields: { typed_fields: typed },
    extraction: { evidence_v1: buildEvidenceV1({ pageText, documentTypeHint: 'invoice' }) },
  } as unknown as ExtractionPayload;
}

describe('typed-field claim proofs (shadow trace over the combined page text)', () => {
  it('proves values the same rule reproduces on the located page text, without changing them', () => {
    const typed = {
      schema_type: 'contract',
      contract_date: 'August 28, 2025',
      effective_date: 'September 1, 2025',
      expiration_date: 'December 31, 2026',
      termination_clause: 'Termination for convenience: either party may end this contract on 30 days notice.',
    };
    const payload = payloadWith(structuredClone(typed));
    attachTypedFieldClaimSpans(payload);
    expect(payload.fields.typed_fields).toEqual(typed);
    const spans = (payload.extraction.evidence_v1?.claim_spans ?? []);
    const byKey = new Map(spans.map((s) => [s.source_path[2], s]));
    for (const key of ['contract_date', 'effective_date', 'expiration_date', 'termination_clause']) {
      const span = byKey.get(key);
      expect(span, key).toBeDefined();
      const page = pageText.find((p) => p.page_number === span!.page)!;
      expect(page.text.slice(span!.start, span!.end)).toBe(span!.quote);
      expect(applyClaimSpanTransform('verbatim', span!.quote.slice(span!.capture_start, span!.capture_end)))
        .toBe((typed as Record<string, unknown>)[key]);
    }
    // effective_date crosses a line break on page 1: still one page, collapsed by the transform.
    expect(byKey.get('effective_date')!.page).toBe(1);

    const candidates = buildNormalizationCandidates({
      organizationId: 'o', documentId: 'd', sourceArtifactId: 'a', payload: payload as unknown as Record<string, unknown>,
    });
    expect(candidates.find((c) => c.source_path[2] === 'contract_date')?.evidence_ref).toBe(byKey.get('contract_date')!.id);
  });

  it('adds no proof when the stored value came from text that disagrees with the page text', () => {
    const payload = payloadWith({ schema_type: 'contract', contract_date: 'August 29, 2025', effective_date: null });
    attachTypedFieldClaimSpans(payload);
    expect(payload.extraction.evidence_v1?.claim_spans ?? []).toEqual([]);
  });

  it('adds no proof on a synthetic unlocated page', () => {
    const payload = {
      fields: { typed_fields: { schema_type: 'contract', contract_date: 'August 28, 2025' } },
      extraction: { evidence_v1: buildEvidenceV1({
        pageText: [{ ...pageText[0], physical_page_mapping_origin: 'synthetic_unlocated' }], documentTypeHint: 'invoice',
      }) },
    } as unknown as ExtractionPayload;
    attachTypedFieldClaimSpans(payload);
    expect(payload.extraction.evidence_v1?.claim_spans ?? []).toEqual([]);
  });
});
