import { describe, expect, it } from 'vitest';
import { anyDateToIso, ordinalDayMonthYearToIso } from './dateTransforms';
import { applyClaimSpanTransform, isScalarClaimSpan } from './claimSpans';
import { buildEvidenceV1, type PageTextEvidence } from '@/lib/server/documentEvidencePipelineV1';
import { buildNormalizationCandidates } from '@/lib/server/sourceBoundNormalizationPublication';

/**
 * Parity table shared with scripts/sql/verify-gate3-claim-span-proofs.sql
 * (CS7): the SQL mirrors must return exactly these values.
 */
export const DATE_PARITY: ReadonlyArray<readonly [string, string | null, string | null]> = [
  // input, ordinalDayMonthYearToIso, anyDateToIso
  ['28th day of August, 2025', '2025-08-28', '2025-08-28'],
  ['1st  day of\nMarch 2024', '2024-03-01', '2024-03-01'],
  ['August 28, 2025', null, '2025-08-28'],
  ['december 31 2026', null, '2026-12-31'],
  ['8/28/25', null, '2025-08-28'],
  ['08-28-2025', null, '2025-08-28'],
  ['the date of May 5, 2025', null, '2025-05-05'],
  ['13/01/2025', null, null],
  ['32nd day of May, 2025', null, null],
  ['May 5, 1899', null, null],
];

describe('contract-date claim proofs', () => {
  it('uses the parser\'s own conversions (parity table)', () => {
    for (const [input, ordinal, any] of DATE_PARITY) {
      expect([input, ordinalDayMonthYearToIso(input)]).toEqual([input, ordinal]);
      expect([input, anyDateToIso(input)]).toEqual([input, any]);
    }
    expect(applyClaimSpanTransform('executed_date', 'August 28, 2025')).toBe('August 28, 2025');
    expect(applyClaimSpanTransform('any_date', 'August  28, 2025')).toBe('2025-08-28');
  });

  it('records proofs for executed, effective-start and expiration dates without changing values', () => {
    const pageText: PageTextEvidence[] = [
      { page_number: 1, source_method: 'pdf_text',
        text: 'SERVICES AGREEMENT\nThis agreement is executed this 28th day of August, 2025 by the parties.' },
      { page_number: 2, source_method: 'pdf_text', text: 'Scope of services.' },
      // Page 3: outside the first-pages search, so the ordinal branch wins
      // executed_date (EXECUTED_DATE_RE also matches "effective date").
      { page_number: 3, source_method: 'pdf_text',
        text: 'Effective Date: September 1, 2025.\nThis contract expires on December 31, 2026.' },
    ];
    const evidence = buildEvidenceV1({ pageText, documentTypeHint: 'contract' });
    const fields = evidence.structured_fields as Record<string, unknown>;
    expect(fields.executed_date).toBe('2025-08-28');
    const proved = new Map((evidence.claim_spans ?? []).filter(isScalarClaimSpan).map((s) => [s.source_path[3], s]));
    expect(proved.get('executed_date')?.transform).toBe('executed_date');
    const exec = proved.get('executed_date')!;
    expect(pageText[0].text.slice(exec.start, exec.end)).toBe(exec.quote);
    expect(applyClaimSpanTransform(exec.transform, exec.quote.slice(exec.capture_start, exec.capture_end))).toBe('2025-08-28');
    for (const [key, span] of proved) {
      if (key === 'nte_amount') continue;
      expect(applyClaimSpanTransform(span.transform, span.quote.slice(span.capture_start, span.capture_end))).toBe(fields[key]);
    }

    const payload = { extraction: { evidence_v1: evidence } } as Record<string, unknown>;
    const candidates = buildNormalizationCandidates({ organizationId: 'o', documentId: 'd', sourceArtifactId: 'a', payload });
    const executedCandidate = candidates.find((c) => c.source_path[3] === 'executed_date');
    expect(executedCandidate?.fact.field_type).toBe('date');
    expect(executedCandidate?.evidence_ref).toBe(exec.id);
  });
});
