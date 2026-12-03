/**
 * Gate 3 section-signal claims (migration 20261117160000).
 *
 * Only the decision-driving keyword signals are proven. A true signal is
 * proven by one located whole-word keyword occurrence on one page (transform
 * 'section_signal'); a false signal carries a verified-negative claim
 * ('section_signal_absent') that the database accepts only with complete
 * native coverage of every page and no keyword occurrence anywhere (P-A). The
 * database decides; this module only proposes. The rate-structure heuristics,
 * insurance_requirements_present and federal_clause_signals are P-D
 * diagnostics and get no claims.
 *
 * The keyword alternatives mirror the evidence_v1 parser's rules
 * (documentEvidencePipelineV1.ts) and
 * extraction_authority_private.a2_section_signal_keywords.
 */
import { createHash } from 'node:crypto';
import type { ClaimSignalAbsence, ClaimSpan, ClaimSpanPage } from './claimSpans';
import { claimSpanId } from './claimSpans';

export const PROVEN_SECTION_SIGNALS = {
  time_and_materials_present: /\btime(?:\s+|-)?(?:and|&)(?:\s+|-)?materials\b|\bt\s*&\s*m\b/gi,
  fema_reference_present: /\bfema\b|\bdr-\d{4}\b|federal emergency management/gi,
  permit_or_tdec_reference_present: /\btdec\b|\bpermit\b/gi,
} as const;

export type ProvenSectionSignal = keyof typeof PROVEN_SECTION_SIGNALS;

/** The anchored keyword set, unanchored-substring set (for absence) per signal. */
const KEYWORD_ALTERNATIVES: Record<ProvenSectionSignal, string> = {
  time_and_materials_present: 'time(?:\\s+|-)?(?:and|&)(?:\\s+|-)?materials|t\\s*&\\s*m',
  fema_reference_present: 'fema|dr-[0-9]{4}|federal emergency management',
  permit_or_tdec_reference_present: 'tdec|permit',
};

export function sectionSignalKeywordMatches(signal: ProvenSectionSignal, quote: string): boolean {
  return new RegExp(`^(?:${KEYWORD_ALTERNATIVES[signal]})$`, 'i').test(quote);
}

/** Any occurrence, even inside a longer word: the strict test a negative must pass. */
export function sectionSignalKeywordOccurs(signal: ProvenSectionSignal, text: string): boolean {
  return new RegExp(KEYWORD_ALTERNATIVES[signal], 'i').test(text);
}

const WORD = /[A-Za-z0-9_]/;

export function isProvenSectionSignal(key: string): key is ProvenSectionSignal {
  return Object.prototype.hasOwnProperty.call(PROVEN_SECTION_SIGNALS, key);
}

export function sectionSignalPath(signal: string): readonly string[] {
  return ['extraction', 'evidence_v1', 'section_signals', signal];
}

/** The first whole-word keyword occurrence on one located page, as a claim span. */
function locateSignal(signal: ProvenSectionSignal, pages: readonly ClaimSpanPage[]): ClaimSpan | null {
  const ordered = [...pages].sort((a, b) => a.page_number - b.page_number);
  for (const page of ordered) {
    if (page.physical_page_mapping_origin === 'synthetic_unlocated' || typeof page.text !== 'string') continue;
    const re = new RegExp(PROVEN_SECTION_SIGNALS[signal].source, 'gi');
    for (let m = re.exec(page.text); m; m = re.exec(page.text)) {
      if (m[0].length === 0) { re.lastIndex += 1; continue; }
      const start = m.index;
      const end = start + m[0].length;
      if ((start > 0 && WORD.test(page.text[start - 1]!)) || (end < page.text.length && WORD.test(page.text[end]!))) continue;
      if (!sectionSignalKeywordMatches(signal, m[0])) continue;
      const base = { source_path: sectionSignalPath(signal), rule: `evidence_v1.section_signal.${signal}@1`,
        transform: 'section_signal' as const, layer: 'evidence_v1.page_text' as const,
        page: page.page_number, start, end, quote: m[0], capture_start: 0, capture_end: m[0].length };
      return { id: claimSpanId(base), ...base };
    }
  }
  return null;
}

export function signalAbsenceClaim(signal: ProvenSectionSignal): ClaimSignalAbsence {
  const base = { source_path: sectionSignalPath(signal), rule: `evidence_v1.section_signal.${signal}.absent@1`,
    transform: 'section_signal_absent' as const, layer: 'evidence_v1.page_text' as const };
  const id = createHash('sha256').update(JSON.stringify([base.source_path, base.rule, base.transform, base.layer]))
    .digest('hex').slice(0, 32);
  return { id, ...base };
}

/**
 * Claims for the proven signals of one evidence_v1 record. A true signal with
 * no single-page whole-word occurrence (e.g. one split across pages) is
 * withheld as claim_signal_span_unlocated.
 */
export function sectionSignalClaims(
  signals: Readonly<Record<string, unknown>>,
  pages: readonly ClaimSpanPage[],
): { spans: Array<ClaimSpan | ClaimSignalAbsence>; withholdings: Array<{ source_path: readonly string[]; reason: 'claim_signal_span_unlocated' }> } {
  const spans: Array<ClaimSpan | ClaimSignalAbsence> = [];
  const withholdings: Array<{ source_path: readonly string[]; reason: 'claim_signal_span_unlocated' }> = [];
  for (const signal of Object.keys(PROVEN_SECTION_SIGNALS) as ProvenSectionSignal[]) {
    const value = signals[signal];
    if (value === true) {
      const span = locateSignal(signal, pages);
      if (span) spans.push(span);
      else withholdings.push({ source_path: sectionSignalPath(signal), reason: 'claim_signal_span_unlocated' });
    } else if (value === false) {
      spans.push(signalAbsenceClaim(signal));
    }
  }
  return { spans, withholdings };
}
