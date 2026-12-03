import { createHash } from 'node:crypto';
import { anyDateToIso, ordinalDayMonthYearToIso } from './dateTransforms';
import { cleanContractPartyName, takeBestNameCandidate } from './partyNames';
import { cleanInvoicePartyName, invoiceStatusTransform, normalizeCanonicalInvoiceNumber } from './invoiceNames';

/**
 * Located-span claim proofs (Gate 3 ADR-CLAIM-PROOF).
 *
 * A proof records exactly where in the extracted page text an extractor read a
 * value: the page, character offsets into that page's `evidence_v1.page_text`
 * entry, the exact quote, the captured sub-range and a closed, replayable
 * transform from the captured text to the typed value. The database replays the
 * same check (`extraction_authority_private.a2_claim_span_proves`); the proof
 * proves provenance, while the named extractor rule carries the semantics.
 */

/**
 * Closed transform set. `executed_date` and `any_date` are the evidence_v1
 * parser's own conversions (lib/extraction/claimEvidence/dateTransforms.ts):
 * the converted ISO date when it applies, otherwise the whitespace-collapsed text.
 * `contract_party_name` is the typed contract extractor's vendor_name cleaning
 * (`cleanContractPartyName`).
 */
export type ClaimSpanTransform =
  | 'decimal' | 'verbatim' | 'executed_date' | 'any_date' | 'party_name' | 'contract_party_name'
  // Invoice typed fields (invoiceClaimSpans.ts): the database also replays
  // each one's label, boundary context and (amounts, numbers) page agreement.
  | 'labeled_amount' | 'identifier' | 'invoice_number' | 'invoice_party_name' | 'invoice_status' | 'labeled_date'
  // A true section signal: one whole-word keyword occurrence (sectionSignalClaims.ts).
  | 'section_signal';

export type ClaimSpan = Readonly<{
  id: string;
  source_path: readonly string[];
  rule: string;
  transform: ClaimSpanTransform;
  layer: 'evidence_v1.page_text';
  page: number;
  start: number;
  end: number;
  quote: string;
  capture_start: number;
  capture_end: number;
}>;

/** One located element of a list proof: a scalar span's location fields. */
export type ClaimListElement = Readonly<{
  page: number;
  start: number;
  end: number;
  quote: string;
  capture_start: number;
  capture_end: number;
}>;

/**
 * A joined-list proof (`verbatim_list`): every element of a typed string list
 * located in order. Its value is the whitespace-collapsed captures joined with
 * ', ', exactly as the normalizer joins the stored list.
 */
export type ClaimListSpan = Readonly<{
  id: string;
  source_path: readonly string[];
  rule: string;
  transform: 'verbatim_list';
  layer: 'evidence_v1.page_text';
  elements: readonly ClaimListElement[];
}>;

/**
 * A false section signal's verified-negative claim. It has no location: the
 * database proves it only from complete native coverage of every page and the
 * absence of every keyword (P-A), never from this record alone.
 */
export type ClaimSignalAbsence = Readonly<{
  id: string;
  source_path: readonly string[];
  rule: string;
  transform: 'section_signal_absent';
  layer: 'evidence_v1.page_text';
}>;

export type ClaimEvidenceSpan = ClaimSpan | ClaimListSpan | ClaimSignalAbsence;

export function isScalarClaimSpan(span: ClaimEvidenceSpan): span is ClaimSpan {
  return span.transform !== 'verbatim_list' && span.transform !== 'section_signal_absent';
}

export const MAX_CLAIM_LIST_ELEMENTS = 10;

export function listSpanFromElements(params: Readonly<{
  sourcePath: readonly string[];
  rule: string;
  elements: readonly ClaimSpan[];
}>): ClaimListSpan | null {
  if (params.elements.length === 0 || params.elements.length > MAX_CLAIM_LIST_ELEMENTS) return null;
  const elements = params.elements.map(({ page, start, end, quote, capture_start, capture_end }) =>
    ({ page, start, end, quote, capture_start, capture_end }));
  const base = { source_path: params.sourcePath, rule: params.rule, transform: 'verbatim_list' as const,
    layer: 'evidence_v1.page_text' as const, elements };
  const id = createHash('sha256').update(JSON.stringify([
    base.source_path, base.rule, base.transform, base.layer,
    elements.map((e) => [e.page, e.start, e.end, e.quote, e.capture_start, e.capture_end]),
  ])).digest('hex').slice(0, 32);
  return { id, ...base };
}

export type ClaimSpanPage = Readonly<{
  page_number: number;
  text: string;
  physical_page_mapping_origin?: string | null;
}>;

type Origin = readonly [pageNumber: number, offset: number] | null;

/** The whitespace normalization the evidence_v1 parsers apply (kept in lockstep). */
export function normalizeEvidenceWhitespace(s: string): string {
  return s.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Rebuilds `normalizeEvidenceWhitespace(pages.join('\n\n'))` while keeping, for
 * every output character, the page and raw offset it came from (null for the
 * page separator). Returns null if the rebuilt text differs from the real
 * normalization, so a mapping is never guessed.
 */
export type IndexedText = { text: string; origins: Origin[] };

function joinPages(pages: readonly ClaimSpanPage[]): { chars: string[]; origins: Origin[] } {
  const chars: string[] = [];
  const origins: Origin[] = [];
  pages.forEach((page, index) => {
    if (index > 0) { chars.push('\n', '\n'); origins.push(null, null); }
    for (let i = 0; i < page.text.length; i += 1) { chars.push(page.text[i]); origins.push([page.page_number, i]); }
  });
  return { chars, origins };
}

export function buildNormalizedIndex(pages: readonly ClaimSpanPage[]): IndexedText | null {
  const joined = joinPages(pages);
  const result = normalizeIndexed(joined.chars, joined.origins);
  const expected = normalizeEvidenceWhitespace(pages.map((p) => p.text).join('\n\n'));
  return result.text === expected && result.origins.length === result.text.length ? result : null;
}

/**
 * The party search text (trimmed, non-empty lines kept by the parser's own
 * keep rule, joined, normalized) with origins. Null unless it reproduces the
 * parser's text exactly.
 */
export function buildPartySearchIndex(
  pages: readonly ClaimSpanPage[],
  keepFlags: (lines: readonly string[]) => boolean[],
  expected: string,
): IndexedText | null {
  const joined = joinPages(pages);
  const lines: Array<{ chars: string[]; origins: Origin[] }> = [{ chars: [], origins: [] }];
  joined.chars.forEach((c, i) => {
    if (c === '\n') { lines.push({ chars: [], origins: [] }); return; }
    lines[lines.length - 1].chars.push(c);
    lines[lines.length - 1].origins.push(joined.origins[i]);
  });
  const trimmed = lines.map((line) => {
    let a = 0;
    let b = line.chars.length;
    while (a < b && /\s/.test(line.chars[a])) a += 1;
    while (b > a && /\s/.test(line.chars[b - 1])) b -= 1;
    return { chars: line.chars.slice(a, b), origins: line.origins.slice(a, b) };
  }).filter((line) => line.chars.length > 0);
  const keep = keepFlags(trimmed.map((line) => line.chars.join('')));
  const chars: string[] = [];
  const origins: Origin[] = [];
  trimmed.filter((_, i) => keep[i]).forEach((line, i) => {
    if (i > 0) { chars.push('\n'); origins.push(null); }
    chars.push(...line.chars);
    origins.push(...line.origins);
  });
  const result = normalizeIndexed(chars, origins);
  return result.text === expected && result.origins.length === result.text.length ? result : null;
}

/** The parsers' whitespace normalization applied to text whose characters carry origins. */
function normalizeIndexed(inputChars: string[], inputOrigins: Origin[]): IndexedText {
  let chars = inputChars;
  let origins = inputOrigins;
  const pass = (keep: (i: number) => boolean) => {
    const c: string[] = []; const o: Origin[] = [];
    for (let i = 0; i < chars.length; i += 1) if (keep(i)) { c.push(chars[i]); o.push(origins[i]); }
    chars = c; origins = o;
  };
  pass((i) => !(chars[i] === '\r' && chars[i + 1] === '\n'));
  // [ \t]+ -> ' ' (first character of the run keeps its origin)
  {
    const c: string[] = []; const o: Origin[] = [];
    for (let i = 0; i < chars.length; i += 1) {
      if (chars[i] === ' ' || chars[i] === '\t') {
        if (i > 0 && (chars[i - 1] === ' ' || chars[i - 1] === '\t')) continue;
        c.push(' '); o.push(origins[i]);
      } else { c.push(chars[i]); o.push(origins[i]); }
    }
    chars = c; origins = o;
  }
  // \n{3,} -> \n\n
  {
    const c: string[] = []; const o: Origin[] = [];
    for (let i = 0; i < chars.length;) {
      if (chars[i] !== '\n') { c.push(chars[i]); o.push(origins[i]); i += 1; continue; }
      let j = i;
      while (j < chars.length && chars[j] === '\n') j += 1;
      const keep = j - i >= 3 ? 2 : j - i;
      for (let k = 0; k < keep; k += 1) { c.push('\n'); o.push(origins[i + k]); }
      i = j;
    }
    chars = c; origins = o;
  }
  const joined = chars.join('');
  const lead = joined.length - joined.trimStart().length;
  const text = joined.trim();
  const mapped = origins.slice(lead, lead + text.length);
  return { text, origins: mapped };
}

export function claimSpanId(span: Omit<ClaimSpan, 'id'>): string {
  return createHash('sha256').update(JSON.stringify([
    span.source_path, span.rule, span.transform, span.layer, span.page, span.start, span.end,
    span.quote, span.capture_start, span.capture_end,
  ])).digest('hex').slice(0, 32);
}

/**
 * Runs `re` (first match, group 1 trimmed, exactly as the parsers' firstGroup)
 * over `normalizeEvidenceWhitespace(pages joined)` and, when it matches, locates
 * the full match and the trimmed capture on one located page.
 * `value` mirrors firstGroup's result; `span` is null whenever the location
 * cannot be proven (unlocated page, cross-page match, mapping mismatch).
 */
export function firstGroupWithClaimSpan(params: Readonly<{
  pages: readonly ClaimSpanPage[];
  re: RegExp;
  sourcePath: readonly string[];
  rule: string;
  transform: ClaimSpanTransform;
}>): { value: string | null; span: ClaimSpan | null } {
  const index = buildNormalizedIndex(params.pages);
  const text = index?.text ?? normalizeEvidenceWhitespace(params.pages.map((p) => p.text).join('\n\n'));
  const hit = traceGroupSpan({ ...params, index, text, group: 1 });
  return { value: hit.value, span: hit.span };
}

type IndexedMatch = RegExpExecArray & { indices?: Array<[number, number] | undefined> };

/**
 * First match of `re` over `text` (an indexed variant of the page text): the
 * raw and trimmed capture of `group` (firstGroup semantics for group 1) and,
 * when it can be proven, the located span of the match and that capture.
 */
export function traceGroupSpan(params: Readonly<{
  index: IndexedText | null;
  text: string;
  pages: readonly ClaimSpanPage[];
  re: RegExp;
  group: number;
  sourcePath: readonly string[];
  rule: string;
  transform: ClaimSpanTransform;
}>): { raw: string | null; value: string | null; span: ClaimSpan | null } {
  const index = params.index;
  const flags = params.re.flags.replace('g', '').replace('y', '');
  const m = new RegExp(params.re.source, flags.includes('d') ? flags : `${flags}d`).exec(params.text) as IndexedMatch | null;
  const rawGroup = m?.[params.group] ?? null;
  const value = rawGroup?.trim() ?? null;
  const none = { raw: rawGroup, value, span: null };
  if (!m || rawGroup === null || value === null || value === '' || !index || !m.indices?.[params.group]) return none;
  const [groupStart, groupEnd] = m.indices[params.group]!;
  const raw = rawGroup;
  const capStart = groupStart + (raw.length - raw.trimStart().length);
  const capEnd = groupEnd - (raw.length - raw.trimEnd().length);
  const span = spanFromIndexedRange({
    ...params, index, matchStart: m.index, matchEnd: m.index + m[0].length, capStart, capEnd,
  });
  return { raw: rawGroup, value, span };
}

/**
 * The located span for a match range [matchStart, matchEnd) and capture range
 * [capStart, capEnd) of an indexed text: null unless every character maps to
 * one located (not synthetic_unlocated) page.
 */
export function spanFromIndexedRange(params: Readonly<{
  index: IndexedText;
  pages: readonly ClaimSpanPage[];
  matchStart: number;
  matchEnd: number;
  capStart: number;
  capEnd: number;
  sourcePath: readonly string[];
  rule: string;
  transform: ClaimSpanTransform;
}>): ClaimSpan | null {
  const { index, matchStart, matchEnd, capStart, capEnd } = params;
  if (!(matchStart <= capStart && capStart < capEnd && capEnd <= matchEnd)) return null;
  const first = index.origins[matchStart];
  const last = index.origins[matchEnd - 1];
  const capFirst = index.origins[capStart];
  const capLast = index.origins[capEnd - 1];
  if (!first || !last || !capFirst || !capLast) return null;
  if (new Set([first[0], last[0], capFirst[0], capLast[0]]).size !== 1) return null;
  for (let i = matchStart; i < matchEnd; i += 1) if (!index.origins[i] || index.origins[i]![0] !== first[0]) return null;
  const page = params.pages.find((p) => p.page_number === first[0]);
  if (!page || page.physical_page_mapping_origin === 'synthetic_unlocated') return null;
  const start = first[1];
  const end = last[1] + 1;
  const base = {
    source_path: params.sourcePath, rule: params.rule, transform: params.transform,
    layer: 'evidence_v1.page_text' as const, page: page.page_number, start, end,
    quote: page.text.slice(start, end),
    capture_start: capFirst[1] - start, capture_end: capLast[1] + 1 - start,
  };
  return { id: claimSpanId(base), ...base };
}

/**
 * `combinePageTextEvidence` (documentExtraction.ts) with origins: non-empty
 * pages joined, every whitespace run collapsed to one space, trimmed. Null
 * unless it reproduces `expected` (the real combined text) exactly, so text
 * the real normalizer strips (unsafe controls) can never produce a proof.
 */
export function buildCollapsedPageIndex(pages: readonly ClaimSpanPage[], expected: string | null): IndexedText | null {
  if (expected === null) return null;
  const joined = joinPages(pages.filter((p) => typeof p.text === 'string' && p.text.trim().length > 0));
  const chars: string[] = [];
  const origins: Origin[] = [];
  for (let i = 0; i < joined.chars.length; i += 1) {
    if (/\s/.test(joined.chars[i])) {
      if (chars.length > 0 && chars[chars.length - 1] === ' ' && /\s/.test(joined.chars[i - 1])) continue;
      chars.push(' '); origins.push(joined.origins[i]);
    } else { chars.push(joined.chars[i]); origins.push(joined.origins[i]); }
  }
  let a = 0;
  let b = chars.length;
  while (a < b && chars[a] === ' ') a += 1;
  while (b > a && chars[b - 1] === ' ') b -= 1;
  const text = chars.slice(a, b).join('');
  return text === expected ? { text, origins: origins.slice(a, b) } : null;
}

export function applyClaimSpanTransform(transform: ClaimSpanTransform, capture: string): string | number | null {
  const collapsed = capture.replace(/\s+/g, ' ').trim();
  if (transform === 'executed_date') return ordinalDayMonthYearToIso(capture) ?? collapsed;
  if (transform === 'any_date') return anyDateToIso(capture) ?? collapsed;
  if (transform === 'party_name') return takeBestNameCandidate(capture);
  if (transform === 'contract_party_name') return cleanContractPartyName(capture);
  if (transform === 'decimal') {
    if (!/^\$?\s*[0-9][0-9,]*(\.[0-9]{1,2})?$/.test(capture)) return null;
    const n = Number(capture.replace(/[$,\s]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  if (transform === 'labeled_amount') {
    return /^[0-9]+(?:,[0-9]{3})*(?:\.[0-9]{1,2})?$/.test(capture) ? Number(capture.replace(/,/g, '')) : null;
  }
  if (transform === 'invoice_number') return normalizeCanonicalInvoiceNumber(capture);
  if (transform === 'invoice_party_name') return cleanInvoicePartyName(capture);
  if (transform === 'invoice_status') return invoiceStatusTransform(capture);
  if (transform === 'labeled_date') return anyDateToIso(capture);
  return collapsed;
}

function transformedValue(span: ClaimSpan): string | number | null {
  return applyClaimSpanTransform(span.transform, span.quote.slice(span.capture_start, span.capture_end));
}

/**
 * The parsers' `firstGroup(a) ?? firstGroup(b) ?? ...` chain, in the same
 * order, with a proof for the winning attempt when it searched the normalized
 * page text itself (`pages`). Attempts over a rewritten text (`text`) keep
 * their value but carry no proof.
 */
export function firstOfWithClaimSpan(
  proof: Readonly<{ sourcePath: readonly string[]; rule: string; transform: ClaimSpanTransform }>,
  attempts: ReadonlyArray<Readonly<{ re: RegExp; pages?: readonly ClaimSpanPage[]; text?: string }>>,
): { value: string | null; span: ClaimSpan | null } {
  for (const attempt of attempts) {
    if (attempt.pages) {
      const hit = firstGroupWithClaimSpan({ ...proof, pages: attempt.pages, re: attempt.re });
      if (hit.value !== null) return hit;
      continue;
    }
    const m = new RegExp(attempt.re.source, attempt.re.flags).exec(attempt.text ?? '');
    const value = m?.[1]?.trim() ?? null;
    if (value !== null) return { value, span: null };
  }
  return { value: null, span: null };
}

/**
 * The captured text of a located span (or list element): offsets valid, the
 * quote exactly the stored text of exactly one located page. Null otherwise.
 * Mirrors `extraction_authority_private.a2_span_capture`.
 */
function locatedCapture(span: ClaimListElement, pages: readonly ClaimSpanPage[]): string | null {
  if (!span || typeof span !== 'object') return null;
  const nums = [span.page, span.start, span.end, span.capture_start, span.capture_end];
  if (!nums.every((n) => Number.isInteger(n) && n >= 0) || span.start >= span.end
    || span.capture_start >= span.capture_end || span.capture_end > span.end - span.start
    || typeof span.quote !== 'string') return null;
  const located = pages.filter((p) => p.page_number === span.page);
  if (located.length !== 1 || located[0].physical_page_mapping_origin === 'synthetic_unlocated'
    || typeof located[0].text !== 'string' || span.end > located[0].text.length
    || located[0].text.slice(span.start, span.end) !== span.quote) return null;
  return span.quote.slice(span.capture_start, span.capture_end);
}

/**
 * The evidence reference for one candidate: the single claim span whose path
 * equals the candidate's, whose quote is exactly the stored page text at its
 * offsets on a located page, and whose transform reproduces the typed value.
 * Mirrors `extraction_authority_private.a2_claim_span_proves`.
 */
export function claimSpanEvidenceRef(params: Readonly<{
  payload: Record<string, unknown>;
  sourcePath: readonly string[];
  fieldType: string;
  value: unknown;
}>): string | null {
  const extraction = params.payload.extraction as Record<string, unknown> | undefined;
  const evidence = extraction?.evidence_v1 as Record<string, unknown> | undefined;
  const spans = Array.isArray(evidence?.claim_spans) ? evidence.claim_spans as ClaimEvidenceSpan[] : [];
  const pages = Array.isArray(evidence?.page_text) ? evidence.page_text as ClaimSpanPage[] : [];
  const path = JSON.stringify(params.sourcePath);
  const matching = spans.filter((span) => {
    if (!span || typeof span !== 'object' || JSON.stringify(span.source_path) !== path
      || span.layer !== 'evidence_v1.page_text') return false;
    if (span.transform === 'verbatim_list') {
      // Mirrors the SQL list proof: every element located, collapsed, joined.
      const elements = Array.isArray(span.elements) ? span.elements : [];
      if (elements.length === 0 || elements.length > MAX_CLAIM_LIST_ELEMENTS) return false;
      const values = elements.map((element) => locatedCapture(element, pages));
      if (values.some((value) => value === null)) return false;
      return params.fieldType === 'text'
        && values.map((value) => applyClaimSpanTransform('verbatim', value!)).join(', ') === params.value;
    }
    if (span.transform === 'section_signal_absent') {
      // A verified negative is decided in SQL (coverage, keyword absence); the
      // reference only states which value it is offered for.
      return params.fieldType === 'boolean' && params.value === false;
    }
    if (locatedCapture(span, pages) === null) return false;
    if (span.transform === 'section_signal') {
      // Whole quote captured; the database replays the keyword set and boundaries.
      return params.fieldType === 'boolean' && params.value === true
        && span.capture_start === 0 && span.capture_end === span.quote.length;
    }
    const replayed = transformedValue(span);
    if (span.transform === 'decimal' || span.transform === 'labeled_amount') {
      return params.fieldType === 'number' && replayed !== null && Number(params.value) === replayed;
    }
    if (span.transform === 'identifier' || span.transform === 'invoice_number') {
      // An identifier coerced to a number is proven only when the coercion is
      // lossless (no leading zero, no separator): mirrors a2_claim_span_proves.
      if (typeof replayed !== 'string') return false;
      if (params.fieldType === 'number') return /^[1-9][0-9]{0,14}$/.test(replayed) && Number(params.value) === Number(replayed);
      return params.fieldType === 'text' && replayed === params.value;
    }
    if (span.transform === 'invoice_party_name' || span.transform === 'invoice_status') {
      return params.fieldType === 'text' && replayed === params.value;
    }
    if (typeof replayed === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(replayed)
      && span.transform !== 'verbatim' && span.transform !== 'contract_party_name') {
      const value = params.value instanceof Date ? params.value.toISOString().slice(0, 10) : String(params.value);
      return params.fieldType === 'date' && value === replayed;
    }
    return params.fieldType === 'text' && replayed === params.value;
  });
  return matching.length === 1 && typeof matching[0].id === 'string' ? matching[0].id : null;
}
