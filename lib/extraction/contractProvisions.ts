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

// Section and subsection markers in the source text.
const NEXT_HEADING_RE = /(?:^|[ \t\n])(?:[Ss]ection|SECTION|[Aa]rticle|ARTICLE)\s+(?:\d+(?:\.\d+)*|[IVXLC]+)[.:)]?(?=\s|$)|(?:^|[ \t\n])(?:\d{1,3}(?:\.\d{1,3})+\.?|\d{1,3}[.)]|\([a-z]{1,2}\))\s+(?=[A-Z])|(?:^|\n)[ \t]*[A-Z][A-Z &/-]{3,80}(?=[ \t]*(?:\n|$))/gm;

function sentenceStart(text: string, at: number): number {
  let s = at;
  const floor = Math.max(0, at - 400);
  while (s > floor) {
    const ch = text[s - 1];
    if (ch === ';' || ch === ':' || (ch === '\n' && text[s - 2] === '\n')) break;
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
  const heading = NEXT_HEADING_RE.exec(text.slice(0, limit));
  let end = heading?.index ?? limit;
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

// A price can share a sentence or table with a wage. Identify the role
// closest to the amount and carry explicit wage headings across table rows.
const WAGE_CONTEXT_RE = /\b(?:wages?|Davis[\s-]+Bacon|minimum\s+(?:hourly\s+)?(?:rate|pay)|fringe|laborers?\s+and\s+mechanics|Executive\s+Order\s+1\d{4}|rate\s+of\s+pay|hours\s+worked|overtime\s+pay|(?:employees?|workers?)\s+(?:must|shall)\s+be\s+paid|Service\s+Contract\s+Act)\b/i;
export const WAGE_RATE_HEADER_RE = /\b(?:prevailing\s+wages?|minimum\s+wages?|living\s+wages?|wage\s+(?:rates?|determination|schedule|table)|(?:base|basic|hourly)\s+(?:wage|pay)|fringe(?:\s+benefits?)?)\b/i;
export const CONTRACT_PRICE_HEADER_RE = /\b(?:(?:contract(?:ual)?|service|billable|billing|bid)\s+(?:unit\s+)?(?:prices?|rates?|pricing|schedule)|schedule\s+of\s+(?:prices|values)|unit\s+prices?)\b/i;
const PRICE_CONTEXT_RE = /\b(?:bid\s+item|(?:contract(?:ual)?|service|billable|billing|bid)\s+(?:unit\s+)?(?:prices?|rates?)|unit\s+prices?|(?:county|owner|client|authority)\s+(?:shall|will|must)\s+pay|price\s+for)\b/i;
const SENTENCE_BREAK_RE = /[.!?](?=\s)|\n/g;
const AMOUNT_ROLE_RE = new RegExp(`(${WAGE_CONTEXT_RE.source})|(${PRICE_CONTEXT_RE.source})`, 'gi');
const AMOUNT_RE = /\$\s?[\d,]+(?:\.\d{1,2})?/g;
const HAS_AMOUNT_RE = /\d+(?:,\d{3})*\.\d{2}\b|\$\s?\d/;

/** Classify a figure by its sentence and the closest explicit clause roles. */
export function isWageContext(text: string, start: number, end: number, radius = 200): boolean {
  const before = text.slice(Math.max(0, start - radius), start);
  const after = text.slice(end, Math.min(text.length, end + radius));
  let from = 0;
  for (const match of before.matchAll(SENTENCE_BREAK_RE)) from = match.index + match[0].length;
  const stop = after.search(SENTENCE_BREAK_RE);
  const prefix = before.slice(from);
  const tail = stop === -1 ? after : after.slice(0, stop);
  const lastAmount = [...prefix.matchAll(AMOUNT_RE)].at(-1);
  const sameClausePrefix = lastAmount ? prefix.slice(lastAmount.index + lastAmount[0].length) : prefix;
  const sameClauseTail = tail.split(/;|\b(?:but|while|whereas)\b|\band\b(?=[^$]*\$)/i, 1)[0]!;
  const nearestCue = [...sameClausePrefix.matchAll(AMOUNT_ROLE_RE)].at(-1);
  if (nearestCue) return nearestCue[1] != null;
  if (WAGE_CONTEXT_RE.test(sameClauseTail)) return true;
  return [...prefix.matchAll(AMOUNT_ROLE_RE)].at(-1)?.[1] != null;
}

/**
 * Mask wage figures in the input to price detection. Keep offsets and line
 * breaks so the caller can still quote the original source text.
 */
export function contractPriceText(text: string): string {
  let wageTable = false;
  let wageColumns = new Set<number>();
  return text.split('\n').map((line) => {
    const columns = line.split('|');
    const looksLikeHeader = !HAS_AMOUNT_RE.test(line)
      && (columns.length > 1 || (line.trim().split(/\s+/).length <= 12 && !/[.!?]\s*$/.test(line)));
    const wageHeader = looksLikeHeader && WAGE_RATE_HEADER_RE.test(line);
    const priceHeader = looksLikeHeader && CONTRACT_PRICE_HEADER_RE.test(line);
    if (wageHeader || priceHeader) {
      wageColumns = new Set(columns.flatMap((column, index) => WAGE_RATE_HEADER_RE.test(column) ? [index] : []));
      wageTable = wageHeader && !priceHeader;
      return wageTable ? line.replace(/[^\r]/g, ' ') : line;
    }
    if (/^\s*(?:section|article|exhibit|schedule)\s+\w+/i.test(line) || PRICE_CONTEXT_RE.test(line)) {
      wageTable = false;
      wageColumns.clear();
    }
    let offset = 0;
    return columns.map((column, index) => {
      const columnStart = offset;
      offset += column.length + 1;
      if (wageTable || wageColumns.has(index)) return column.replace(/[^\r]/g, ' ');
      return column.replace(AMOUNT_RE, (amount, at: number) =>
        isWageContext(line, columnStart + at, columnStart + at + amount.length) ? ' '.repeat(amount.length) : amount);
    }).join('|');
  }).join('\n');
}
