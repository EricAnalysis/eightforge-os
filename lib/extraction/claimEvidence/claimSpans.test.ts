import { describe, expect, it } from 'vitest';
import {
  buildNormalizedIndex,
  claimSpanEvidenceRef,
  firstGroupWithClaimSpan,
  normalizeEvidenceWhitespace,
  type ClaimSpanPage,
} from './claimSpans';
import { buildEvidenceV1, parseContractEvidenceV1, type PageTextEvidence } from '@/lib/server/documentEvidencePipelineV1';
import { buildNormalizationCandidates } from '@/lib/server/sourceBoundNormalizationPublication';

const NTE_RE = /\b(?:not[\s\-]+(?:to[\s\-]+)?exceed|nte|maximum\s+(?:amount|contract|price))\b[\s\S]{0,120}?\$\s*([\d,]+(?:\.\d{1,2})?)/i;
const pageText = (): PageTextEvidence[] => pages.map((p) => ({ page_number: p.page_number, text: p.text, source_method: 'pdf_text' }));
const PATH = ['extraction', 'evidence_v1', 'structured_fields', 'nte_amount'];

const pages: ClaimSpanPage[] = [
  { page_number: 1, text: 'AGREEMENT\r\n\r\n\r\nbetween   the County\tand Acme Debris LLC.' },
  { page_number: 2, text: 'Scope of work.\n\n\n\nThe total shall not   to exceed\n$5,000,000.00 for all work.' },
  { page_number: 3, text: 'Exhibit A  rates.' },
];

describe('located-span claim proofs', () => {
  it('rebuilds the parsers\' whitespace normalization with exact raw origins', () => {
    const index = buildNormalizedIndex(pages);
    expect(index).not.toBeNull();
    expect(index!.text).toBe(normalizeEvidenceWhitespace(pages.map((p) => p.text).join('\n\n')));
    index!.origins.forEach((origin, i) => {
      if (!origin) { expect(index!.text[i]).toBe('\n'); return; }
      const raw = pages.find((p) => p.page_number === origin[0])!.text[origin[1]];
      expect(index!.text[i] === raw || (index!.text[i] === ' ' && /[ \t]/.test(raw))).toBe(true);
    });
  });

  it('locates the regex match and capture on the raw page text, with the same value as firstGroup', () => {
    const { value, span } = firstGroupWithClaimSpan({ pages, re: NTE_RE, sourcePath: PATH, rule: 'r@1', transform: 'decimal' });
    expect(value).toBe('5,000,000.00');
    expect(span).not.toBeNull();
    const page = pages[1].text;
    expect(span!.page).toBe(2);
    expect(page.slice(span!.start, span!.end)).toBe(span!.quote);
    expect(span!.quote.slice(span!.capture_start, span!.capture_end)).toBe('5,000,000.00');
    expect(span!.id).toMatch(/^[0-9a-f]{32}$/);
  });

  it('records no proof on an unlocated page or across pages, but keeps the value', () => {
    const unlocated = firstGroupWithClaimSpan({
      pages: [{ ...pages[1], physical_page_mapping_origin: 'synthetic_unlocated' }],
      re: NTE_RE, sourcePath: PATH, rule: 'r@1', transform: 'decimal',
    });
    expect(unlocated.value).toBe('5,000,000.00');
    expect(unlocated.span).toBeNull();
    const split = firstGroupWithClaimSpan({
      pages: [{ page_number: 1, text: 'shall not to exceed' }, { page_number: 2, text: '$100.00 total' }],
      re: NTE_RE, sourcePath: PATH, rule: 'r@1', transform: 'decimal',
    });
    expect(split.value).toBe('100.00');
    expect(split.span).toBeNull();
  });

  it('adds the proof to evidence_v1 without changing any extracted value', () => {
    const contract = parseContractEvidenceV1({ pages: pageText() });
    expect(contract.structured_fields.nte_amount).toBe(5000000);
    expect(contract.claim_spans.filter((s) => s.source_path[3] === 'nte_amount')).toHaveLength(1);
    const evidence = buildEvidenceV1({ pageText: pageText(), documentTypeHint: 'contract' });
    expect(evidence.claim_spans?.[0].source_path).toEqual(PATH);
    const nonContract = buildEvidenceV1({ pageText: pageText(), documentTypeHint: 'invoice' });
    expect('claim_spans' in nonContract).toBe(false);
  });

  it('emits the evidence reference only for an exact, replayable, located proof', () => {
    const evidence = buildEvidenceV1({ pageText: pageText(), documentTypeHint: 'contract' });
    const payload = { extraction: { evidence_v1: evidence } } as Record<string, unknown>;
    const ref = claimSpanEvidenceRef({ payload, sourcePath: PATH, fieldType: 'number', value: 5000000 });
    expect(ref).toBe(evidence.claim_spans![0].id);
    const candidates = buildNormalizationCandidates({ organizationId: 'o', documentId: 'd', sourceArtifactId: 'a', payload });
    expect(candidates.find((c) => c.source_path.join('.') === PATH.join('.'))?.evidence_ref).toBe(ref);

    expect(claimSpanEvidenceRef({ payload, sourcePath: PATH, fieldType: 'number', value: 5000001 })).toBeNull();
    expect(claimSpanEvidenceRef({ payload, sourcePath: PATH, fieldType: 'text', value: '5000000' })).toBeNull();
    const forgedQuote = structuredClone(payload) as { extraction: { evidence_v1: { claim_spans: Array<{ quote: string }> } } };
    forgedQuote.extraction.evidence_v1.claim_spans[0].quote += 'x';
    expect(claimSpanEvidenceRef({ payload: forgedQuote, sourcePath: PATH, fieldType: 'number', value: 5000000 })).toBeNull();
    const unlocated = structuredClone(payload) as { extraction: { evidence_v1: { page_text: Array<Record<string, unknown>> } } };
    unlocated.extraction.evidence_v1.page_text[1].physical_page_mapping_origin = 'synthetic_unlocated';
    expect(claimSpanEvidenceRef({ payload: unlocated, sourcePath: PATH, fieldType: 'number', value: 5000000 })).toBeNull();
  });
});
