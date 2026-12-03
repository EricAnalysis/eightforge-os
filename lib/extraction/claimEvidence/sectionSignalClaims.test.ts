import { describe, expect, it } from 'vitest';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';
import { claimSpanEvidenceRef } from './claimSpans';
import {
  isProvenSectionSignal,
  sectionSignalClaims,
  sectionSignalKeywordMatches,
  sectionSignalKeywordOccurs,
} from './sectionSignalClaims';

const page = (page_number: number, text: string) => ({ page_number, text, source_method: 'pdf_text' as const });

describe('sectionSignalClaims', () => {
  it('locates the first whole-word keyword for a true signal and offers negatives for false ones', () => {
    const pages = [page(1, 'Agreement for debris removal.'), page(2, 'Reimbursable by FEMA under DR-4609.')];
    const { spans, withholdings } = sectionSignalClaims(
      { fema_reference_present: true, time_and_materials_present: false, permit_or_tdec_reference_present: false }, pages);
    expect(withholdings).toEqual([]);
    const fema = spans.find((span) => span.source_path[3] === 'fema_reference_present');
    expect(fema).toMatchObject({ transform: 'section_signal', page: 2, quote: 'FEMA', start: 16, end: 20,
      capture_start: 0, capture_end: 4 });
    expect(spans.filter((span) => span.transform === 'section_signal_absent').map((span) => span.source_path[3]).sort())
      .toEqual(['permit_or_tdec_reference_present', 'time_and_materials_present']);
  });

  it('skips a keyword inside a longer word and withholds a true signal with no whole-word span', () => {
    const { spans, withholdings } = sectionSignalClaims({ permit_or_tdec_reference_present: true },
      [page(1, 'Permitted work only.'), page(2, 'A permit-holder: see Permit No. 7')]);
    expect(spans[0]).toMatchObject({ page: 2, quote: 'permit' });
    expect(sectionSignalClaims({ time_and_materials_present: true }, [page(1, 'time and'), page(2, 'materials')]).withholdings)
      .toEqual([{ source_path: ['extraction', 'evidence_v1', 'section_signals', 'time_and_materials_present'],
        reason: 'claim_signal_span_unlocated' }]);
    expect(withholdings).toEqual([]);
  });

  it('proposes nothing for diagnostic signals', () => {
    const { spans } = sectionSignalClaims({ rate_section_present: true, insurance_requirements_present: true,
      unit_price_structure_present: false }, [page(1, 'Insurance and rates')]);
    expect(spans).toEqual([]);
    expect(isProvenSectionSignal('rate_section_present')).toBe(false);
  });

  it('keyword sets match the parser alternatives (anchored) and the strict absence test', () => {
    for (const quote of ['time and materials', 'Time & Materials', 'time-and-materials', 'T&M', 't & m']) {
      expect(sectionSignalKeywordMatches('time_and_materials_present', quote)).toBe(true);
    }
    for (const quote of ['FEMA', 'DR-4609', 'Federal Emergency Management']) {
      expect(sectionSignalKeywordMatches('fema_reference_present', quote)).toBe(true);
    }
    expect(sectionSignalKeywordMatches('fema_reference_present', 'Federal')).toBe(false);
    expect(sectionSignalKeywordMatches('permit_or_tdec_reference_present', 'permits')).toBe(false);
    expect(sectionSignalKeywordOccurs('permit_or_tdec_reference_present', 'Work is permitted')).toBe(true);
  });
});

describe('buildEvidenceV1 section-signal claims (production path)', () => {
  it('attaches signal claims and the candidate evidence references resolve', () => {
    const evidence = buildEvidenceV1({ documentTypeHint: 'contract', pageText: [
      page(1, 'This agreement between the City and Acme LLC.'),
      page(2, 'Work is reimbursable by FEMA. Time and materials rates apply.'),
    ] });
    expect(evidence.section_signals).toMatchObject({ fema_reference_present: true, time_and_materials_present: true,
      permit_or_tdec_reference_present: false });
    const payload = { extraction: { evidence_v1: evidence } } as Record<string, unknown>;
    const ref = (key: string, value: boolean) => claimSpanEvidenceRef({ payload, fieldType: 'boolean', value,
      sourcePath: ['extraction', 'evidence_v1', 'section_signals', key] });
    expect(ref('fema_reference_present', true)).toMatch(/^[0-9a-f]{32}$/);
    expect(ref('time_and_materials_present', true)).toMatch(/^[0-9a-f]{32}$/);
    expect(ref('permit_or_tdec_reference_present', false)).toMatch(/^[0-9a-f]{32}$/);
    // A reference is never offered for the opposite value.
    expect(ref('fema_reference_present', false)).toBeNull();
    expect(ref('permit_or_tdec_reference_present', true)).toBeNull();
  });
});
