// Contract provision boundaries and rate-context exclusions (project truth
// review ENG-3 and ENG-7, 2026-12-04).
//
// A clause excerpt is the bounded provision a keyword opens: from the start of
// the sentence that holds the keyword to the next section or subsection
// heading, capped and cut back to a sentence end. A fixed-width slice clipped
// insurance limits and termination triggers mid-sentence. The excerpt is still
// only a candidate: the A2 verifier withholds obligations and clauses
// (claim_obligation_unproven / claim_clause_unproven), and a human reviews
// the provision. Nothing here proves an obligation exists or is complete.
//
// Pure and deterministic; the typed extractor and its located-span replay call
// it over the same whitespace-collapsed text.

const MAX_PROVISION_CHARS = 1500;

// The next heading after the provision start, in whitespace-collapsed text.
const NEXT_HEADING_RE = new RegExp(
  [
    String.raw`\s(?:Section|SECTION|Article|ARTICLE)\s+[\dIVXLC]+[.:)]?\s`,
    String.raw`\s\d{1,2}\.\d{0,2}\.?\s+[A-Z][A-Za-z]`,
    String.raw`\s\(\s?[a-z]{1,2}\s?\)\s+[A-Z]`,
  ].join('|'),
  'g',
);

function sentenceStart(text: string, at: number): number {
  let s = at;
  const floor = Math.max(0, at - 400);
  while (s > floor) {
    const ch = text[s - 1];
    if (ch === ';' || ch === ':') break;
    if (ch === '.' && /\s/.test(text[s] ?? ' ')
      && !/\b(?:Inc|Co|Corp|Ltd|No|St|Mr|Ms|Dr|Jr|Sr|U\.S|Sec|v)$/i.test(text.slice(Math.max(floor, s - 6), s - 1))) break;
    s -= 1;
  }
  while (s < at && /\s/.test(text[s])) s += 1;
  return s;
}

/**
 * The bounded provision opened at `keywordAt`: [start, end) over `text`, or
 * null when nothing usable remains. Start is the beginning of the keyword's
 * sentence; end is the next heading, else the cap cut back to the last
 * sentence end inside it.
 */
export function boundedProvisionRange(text: string, keywordAt: number): [number, number] | null {
  if (keywordAt < 0 || keywordAt >= text.length) return null;
  const start = sentenceStart(text, keywordAt);
  const limit = Math.min(text.length, start + MAX_PROVISION_CHARS);
  NEXT_HEADING_RE.lastIndex = keywordAt + 1;
  let end = limit;
  let m: RegExpExecArray | null;
  while ((m = NEXT_HEADING_RE.exec(text)) !== null) {
    if (m.index >= limit) break;
    if (m.index > keywordAt + 20) { end = m.index; break; }
  }
  if (end === limit && limit < text.length) {
    const window = text.slice(start, limit);
    const lastStop = Math.max(window.lastIndexOf('. '), window.lastIndexOf('; '));
    if (lastStop > keywordAt - start) end = start + lastStop + 1;
  }
  while (end > start && /\s/.test(text[end - 1])) end -= 1;
  return end > start ? [start, end] : null;
}

/** The first bounded provision for the keywords, tried in keyword order. */
export function findBoundedProvision(
  text: string,
  keywords: readonly string[],
): { start: number; end: number; keyword: string } | null {
  const lower = text.toLowerCase();
  if (lower.length !== text.length) return null;
  for (const keyword of keywords) {
    const at = lower.indexOf(keyword.toLowerCase());
    if (at === -1) continue;
    const range = boundedProvisionRange(text, at);
    if (!range) return null;
    return { start: range[0], end: range[1], keyword };
  }
  return null;
}

// Labor-standard wage figures (Davis-Bacon, prevailing or minimum wage, EO
// 14026 and similar) are compliance terms, never contract prices. "overtime"
// alone is not a cue: price schedules list overtime rates as prices.
const WAGE_CONTEXT_RE = /\b(?:wages?|prevailing|Davis[\s-]+Bacon|minimum\s+(?:hourly\s+)?(?:wage|rate|pay)|fringe|laborers?\s+and\s+mechanics|Executive\s+Order\s+1\d{4}|rate\s+of\s+pay|hours\s+worked|Service\s+Contract\s+Act|wage\s+determination)\b/i;

// A sentence ends at a terminator followed by whitespace, or at a blank line.
// A decimal point inside "$17.75" is not a terminator.
const SENTENCE_BREAK_RE = /[.!?](?=\s)|\n[ \t]*\n/g;

/**
 * True when the sentence holding [start, end) (capped at `radius` characters
 * each side) is a labor-wage statement, not a price. A price in the next
 * sentence of the same paragraph stays a price.
 */
export function isWageContext(text: string, start: number, end: number, radius = 200): boolean {
  const before = text.slice(Math.max(0, start - radius), start);
  const after = text.slice(end, Math.min(text.length, end + radius));
  let from = 0;
  for (const m of before.matchAll(SENTENCE_BREAK_RE)) from = (m.index ?? 0) + m[0].length;
  const stop = after.search(SENTENCE_BREAK_RE);
  const sentence = `${before.slice(from)}${text.slice(start, end)}${stop === -1 ? after : after.slice(0, stop)}`;
  return WAGE_CONTEXT_RE.test(sentence);
}
