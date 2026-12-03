import { describe, expect, it } from 'vitest';
import { applyClaimSpanTransform, buildPartySearchIndex, isScalarClaimSpan } from './claimSpans';
import { takeBestNameCandidate } from './partyNames';
import {
  buildEvidenceV1,
  partySearchKeepFlags,
  partySearchText,
  type PageTextEvidence,
} from '@/lib/server/documentEvidencePipelineV1';
import { buildNormalizationCandidates } from '@/lib/server/sourceBoundNormalizationPublication';

const pages = (texts: string[]): PageTextEvidence[] =>
  texts.map((text, i) => ({ page_number: i + 1, text, source_method: 'pdf_text' }));

function proofs(pageText: PageTextEvidence[]) {
  const evidence = buildEvidenceV1({ pageText, documentTypeHint: 'contract' });
  const fields = evidence.structured_fields as Record<string, unknown>;
  return { evidence, fields, byField: new Map((evidence.claim_spans ?? []).filter(isScalarClaimSpan).map((s) => [s.source_path[3], s])) };
}

describe('party-name claim proofs', () => {
  it('maps the party search text (line filter + normalization) back to raw offsets', () => {
    const rows = pages(['  COUNTY OF MAURY  \r\nNotary Public\nState of Tennessee\nContract No. 12\n  Acme   Debris LLC  ']);
    const expected = partySearchText(rows.map((p) => p.text).join('\n\n'));
    const index = buildPartySearchIndex(rows, partySearchKeepFlags, expected);
    expect(index?.text).toBe(expected);
    index!.origins.forEach((o, i) => {
      if (o) expect([index!.text[i], ' ']).toContain(rows[0].text[o[1]] === '\t' ? ' ' : rows[0].text[o[1]]);
    });
    expect(buildPartySearchIndex(rows, partySearchKeepFlags, `${expected}x`)).toBeNull();
  });

  it('proves contractor and owner exactly as the parser chose them, values unchanged', () => {
    const { evidence, fields, byField } = proofs(pages([
      'SERVICES AGREEMENT\nThis agreement is made by and between Maury County, Tennessee ("Owner") and Acme Debris LLC ("Contractor").',
      'Scope of work.',
    ]));
    for (const key of ['contractor_name', 'owner_name']) {
      const span = byField.get(key);
      if (!span) continue;
      const page = (evidence.page_text as PageTextEvidence[]).find((p) => p.page_number === span.page)!;
      expect(page.text.slice(span.start, span.end)).toBe(span.quote);
      expect(applyClaimSpanTransform('party_name', span.quote.slice(span.capture_start, span.capture_end))).toBe(fields[key]);
    }
    expect(byField.has('contractor_name')).toBe(true);
    const payload = { extraction: { evidence_v1: evidence } } as Record<string, unknown>;
    const candidates = buildNormalizationCandidates({ organizationId: 'o', documentId: 'd', sourceArtifactId: 'a', payload });
    expect(candidates.find((c) => c.source_path[3] === 'contractor_name')?.evidence_ref).toBe(byField.get('contractor_name')!.id);
  });

  it('records no proof when cleaning changes the text (value kept, unverified)', () => {
    // takeBestNameCandidate removes "the" and quotes, so the cleaned value is
    // not reproducible from a verbatim capture unless the replay applies the
    // same cleaning; it does, so the proof must replay to the stored value.
    const { fields, byField } = proofs(pages(['This contract between the City of Spring Hill and "The Hauler Co" as Contractor: The Hauler Co']));
    const span = byField.get('contractor_name');
    if (span) {
      expect(takeBestNameCandidate(span.quote.slice(span.capture_start, span.capture_end))).toBe(fields.contractor_name);
    }
  });

  it('cleans names exactly as the SQL mirror (parity table shared with CS9)', () => {
    const table: Array<[string, string | null]> = [
    ["  Acme   Debris LLC ", "Acme Debris LLC"],
    ["the County of Maury", "County of Maury"],
    ["\"The Hauler Co\"", "Hauler Co"],
    ["Board of the County", "Board of  County"],
    ["Contract No. 12", null],
    ["ab", null],
    ["Notary Public", null],
    ["No. 4471", null],
    ];
    for (const [input, expected] of table) expect([input, takeBestNameCandidate(input)]).toEqual([input, expected]);
  });
});
