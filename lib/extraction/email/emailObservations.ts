/**
 * Reviewable observations from email correspondence (`email_observations@1`).
 *
 * NON-CANONICAL. These are located statements about what the correspondence
 * says, for operator review. They have no candidate path into A2 facts, never
 * amend a contract, never change a ceiling, rate or party, and never make the
 * email governing. Amounts are read with the shared monetary reader
 * (monetary_expression@1); a reading is recorded as what the text states, not
 * as a contract value. Who proposed or accepted is recorded only as the
 * segment the sentence sits in (depth, claimed sender domain as written in the
 * body); party roles are not decided here.
 */
import { readMonetaryExpressionAt } from '@/lib/extraction/money/monetaryExpression';
import { extractClaimedDomain, type EmailMessageLayerV1, type EmailThreadSegmentV1 } from './emlMessage';

export const EMAIL_OBSERVATIONS_RULE = 'email_observations@1' as const;
export const EMAIL_OBSERVATION_LIMITS = Object.freeze({
  maxSentences: 5_000,
  maxSentenceChars: 4_096,
  maxSignals: 256,
  maxAmountsPerSignal: 32,
});

type SegmentRef = Readonly<{ segment_id: string | null; depth: number; claimed_from_domain: string | null }>;

export type EmailSignalV1 = Readonly<{
  signal_id: string;
  kind: 'possible_amendment' | 'acceptance' | 'acceptance_request' | 'formal_instrument_pending';
  page_range: readonly [number, number];
  quote: string;
  segment: SegmentRef;
}>;

export type EmailStatedAmountV1 = Readonly<{
  expression: string;
  page_range: readonly [number, number];
  reading_status: 'exact' | 'scaled' | 'withheld';
  value: number | null;
  reason: string | null;
  rule: 'monetary_expression@1';
}>;

export type EmailAmendmentObservationV1 = Readonly<{
  observation_id: string;
  kind: 'proposed_compensation_change';
  rule: typeof EMAIL_OBSERVATIONS_RULE;
  proposal_signal_ids: readonly string[];
  acceptance_signal_ids: readonly string[];
  acceptance_request_signal_ids: readonly string[];
  referenced_sections: readonly string[];
  stated_amounts: readonly EmailStatedAmountV1[];
  formal_instrument_pending: boolean;
  authority: 'unconfirmed_correspondence';
  canonical: false;
  governing: false;
  operator_review_required: true;
  /** Evidence a governing compensation change would still need. */
  missing_evidence: readonly string[];
}>;

export type EmailObservationsV1 = Readonly<{
  rule: typeof EMAIL_OBSERVATIONS_RULE;
  signals: readonly EmailSignalV1[];
  amendment_observations: readonly EmailAmendmentObservationV1[];
}>;

const CEILING_TERM_RE = /\b(?:not[\s-]+to[\s-]+exceed|NTE|compensation|contract\s+(?:amount|price|sum|value)|maximum\s+(?:amount|compensation))\b/i;
const CHANGE_TERM_RE = /\b(?:increas\w*|decreas\w*|amend\w*|revis\w*|chang\w*|updat\w*|rais\w*|adjust\w*)\b/i;
const ACCEPTANCE_RE = /\b(?:mutual(?:ly)?\s+accept\w*|accept(?:s|ed|ance)?\s+(?:of\s+)?(?:the\s+|this\s+)?(?:amendment|change|amount|amended\s+amount|terms|increase)|we\s+(?:accept|agree)|agreed\s+to\s+the)\b/i;
const REQUEST_WORD_RE = /\b(?:please|kindly|can\s+you|could\s+you)\b/i;
const FORMAL_PENDING_RE = /\b(?:more\s+formal|formal\s+(?:amendment|document|agreement|instrument|change\s+order|contract\s+amendment))\b/i;
const SECTION_RE = /\bSection\s+["“]?(\d+(?:\.\d+)*)/gi;
const AMOUNT_RE = /\$\s*(\d[\d,]*(?:\.\d+)?)/g;

/** Sentence-like units inside [start, end) of the page text, bounded in count and length. */
function sentences(text: string, start: number, end: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let s = start;
  const re = /(?<=[.!?])["”’)]?\s+|\n\s*\n/g;
  re.lastIndex = start;
  for (let m = re.exec(text); m && m.index < end; m = re.exec(text)) {
    if (m.index > s) {
      out.push([s, Math.min(m.index, s + EMAIL_OBSERVATION_LIMITS.maxSentenceChars)]);
      if (out.length >= EMAIL_OBSERVATION_LIMITS.maxSentences) break;
    }
    s = m.index + m[0].length;
  }
  if (s < end && out.length < EMAIL_OBSERVATION_LIMITS.maxSentences) {
    out.push([s, Math.min(end, s + EMAIL_OBSERVATION_LIMITS.maxSentenceChars)]);
  }
  return out.map(([a, b]) => {
    while (a < b && /\s/.test(text[a]!)) a += 1;
    while (b > a && /\s/.test(text[b - 1]!)) b -= 1;
    return [a, b] as [number, number];
  }).filter(([a, b]) => b > a);
}

function segmentAt(
  segments: readonly EmailThreadSegmentV1[],
  rootClaimedDomain: string | null,
  offset: number,
): SegmentRef {
  let lo = 0;
  let hi = segments.length - 1;
  let hit: EmailThreadSegmentV1 | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const seg = segments[mid]!;
    if (offset < seg.page_range[0]) {
      hi = mid - 1;
    } else if (offset >= seg.page_range[1]) {
      lo = mid + 1;
    } else {
      hit = seg;
      break;
    }
  }
  if (!hit) return { segment_id: null, depth: 0, claimed_from_domain: rootClaimedDomain };
  return { segment_id: hit.segment_id, depth: hit.depth, claimed_from_domain: hit.claimed.from_domain };
}

export function buildEmailObservations(text: string, layer: EmailMessageLayerV1): EmailObservationsV1 {
  const bodyStart = layer.root_segment.page_range[0];
  const rootClaimedDomain = extractClaimedDomain(layer.headers.from);
  const boundedSegments = layer.thread_segments.length > 256
    ? layer.thread_segments.slice(0, 256)
    : layer.thread_segments;
  const signals: EmailSignalV1[] = [];
  const amounts = new Map<string, EmailStatedAmountV1[]>();
  const sections = new Map<string, string[]>();
  for (const [a, b] of sentences(text, bodyStart, text.length)) {
    if (signals.length >= EMAIL_OBSERVATION_LIMITS.maxSignals) break;
    const quote = text.slice(a, b);
    const add = (kind: EmailSignalV1['kind']) => {
      if (signals.length >= EMAIL_OBSERVATION_LIMITS.maxSignals) return null;
      const signal = Object.freeze({ signal_id: `sig-${signals.length + 1}`, kind, page_range: [a, b] as const, quote,
        segment: Object.freeze(segmentAt(boundedSegments, rootClaimedDomain, a)) });
      signals.push(signal);
      return signal;
    };
    const hasAmount = /\$\s*\d/.test(quote);
    if (CEILING_TERM_RE.test(quote) && CHANGE_TERM_RE.test(quote) && hasAmount) {
      const sig = add('possible_amendment');
      if (sig) {
        const stated: EmailStatedAmountV1[] = [];
        for (const m of quote.matchAll(AMOUNT_RE)) {
          if (stated.length >= EMAIL_OBSERVATION_LIMITS.maxAmountsPerSignal) break;
          const capStart = a + m.index! + m[0].length - m[1]!.length;
          const reading = readMonetaryExpressionAt(text, capStart, capStart + m[1]!.length);
          stated.push(Object.freeze({ expression: reading.expression, page_range: [reading.start, reading.end] as const,
            reading_status: reading.status, value: reading.value, reason: reading.reason, rule: 'monetary_expression@1' as const }));
        }
        amounts.set(sig.signal_id, stated);
        sections.set(sig.signal_id, [...quote.matchAll(SECTION_RE)].map((m) => m[1]!));
      }
    }
    if (ACCEPTANCE_RE.test(quote)) {
      const isRequest = quote.endsWith('?') || REQUEST_WORD_RE.test(quote);
      add(isRequest ? 'acceptance_request' : 'acceptance');
    }
    if (FORMAL_PENDING_RE.test(quote)) add('formal_instrument_pending');
  }

  const proposals = signals.filter((s) => s.kind === 'possible_amendment');
  const observations: EmailAmendmentObservationV1[] = [];
  if (proposals.length > 0) {
    const formalPending = signals.some((s) => s.kind === 'formal_instrument_pending');
    const stated = proposals.flatMap((p) => amounts.get(p.signal_id) ?? []);
    observations.push(Object.freeze({
      observation_id: 'obs-1', kind: 'proposed_compensation_change', rule: EMAIL_OBSERVATIONS_RULE,
      proposal_signal_ids: proposals.map((p) => p.signal_id),
      acceptance_signal_ids: signals.filter((s) => s.kind === 'acceptance').map((s) => s.signal_id),
      acceptance_request_signal_ids: signals.filter((s) => s.kind === 'acceptance_request').map((s) => s.signal_id),
      referenced_sections: [...new Set(proposals.flatMap((p) => sections.get(p.signal_id) ?? []))],
      stated_amounts: stated,
      formal_instrument_pending: formalPending,
      authority: 'unconfirmed_correspondence', canonical: false, governing: false, operator_review_required: true,
      missing_evidence: ['executed_amendment_or_change_order', 'operator_authority_decision'],
    }));
  }
  return Object.freeze({ rule: EMAIL_OBSERVATIONS_RULE, signals, amendment_observations: observations });
}
