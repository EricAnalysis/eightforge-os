/**
 * F-3: one deterministic reader for a monetary amount captured by an existing
 * extractor regex.
 *
 * The extractors capture only the digits (`[\d,]+(?:\.\d{1,2})?`), so
 * "$1.5 million" was read as 1.5. This reader looks at the whole expression
 * around the capture and returns the amount only when the expression is
 * complete and its magnitude is supported; otherwise it withholds with a
 * closed reason. It reads amounts; it never decides whether an amount is a
 * governing ceiling (contractual applicability stays with document authority).
 *
 * Version `monetary_expression@1`. Closed sets:
 *   - magnitudes: the words thousand / million / billion (any case), and the
 *     attached abbreviations "K" and "M" (upper case only: "$2.25M", "$750K");
 *   - unsupported (withheld): "trillion", "tn", "mm", "MM", "mil", "mill", "mln", "mn", "bn",
 *     "B", "T", and attached lower-case "m"/"k";
 *   - currencies: "$" or "US$" (and a following "USD"); any other upper-case
 *     letter-prefixed dollar ("CA$", "C$", "A$", "NZ$", ...), a known currency
 *     prefix in any case ("cad$", "ca$"), or a following foreign code in any
 *     case is ambiguous and withheld;
 *   - with `strictCeiling` (the NTE ceiling): any other letter attached to the
 *     amount ("$1.5T", "$500,000X"; "USD" excepted) and a range
 *     ("$10,000-$20,000", "$10,000 to $20,000", "between $10,000 and
 *     $20,000", from either end) are withheld.
 * The V1 final closure (Codex re-audit M-02) reads the capture as one complete
 * token with explicit boundaries. (On the V1 branch these rules are mirrored in
 * gate3 SQL migrations that are not part of main; here the reader serves only
 * email observations, which are non-canonical.)
 *   - grouping: a space-like separator (no-break, narrow no-break, thin,
 *     figure) or an apostrophe before a digit, or a plain space and a
 *     three-digit group after an integer ("$500 000", "$500'000") is a
 *     malformed group, never the first group alone;
 *   - sign: a minus, hyphen, dash or plus attached before the currency marker
 *     ("-$500,000", "−$500,000") is a signed amount; with `strictCeiling` an
 *     opening parenthesis attached before it ("($500,000)") is too, except the
 *     restatement of an amount written in words ("... Dollars ($500,000)");
 *   - currency: a known currency code attached in any case ("chf$"), a code or
 *     currency name before the marker across spaces ("CAD $", "euro $") or
 *     after the amount ("$500,000 SEK"), and "USD" glued to more letters or
 *     digits ("$500,000USD0") are ambiguous;
 *   - magnitude: a spaced single-letter magnitude ("$1.5 T", "$1.5 M") is
 *     unsupported (only the attached "K" / "M" are supported);
 *   - unit rate: "a" / "an" + noun, every, daily, weekly, monthly, annually
 *     and yearly join per / slash / each / hourly ("$500 a cubic yard").
 *   - qualifiers: proposed, estimated, approximate(ly), approx., anticipated,
 *     projected, requested, tentative (and about/around between the keyword
 *     and the amount); change statements (increase/decrease/reduce/revise/
 *     amend/raise) are preserved as `change_statement` and never withhold.
 */

export const MONETARY_EXPRESSION_RULE = 'monetary_expression@1';

export type MonetaryMagnitude = 'thousand' | 'million' | 'billion';

export type MonetaryQualifier =
  | 'proposed'
  | 'estimated'
  | 'approximate'
  | 'anticipated'
  | 'projected'
  | 'requested'
  | 'tentative'
  | 'change_statement';

export type MonetaryWithholdingReason =
  | 'truncated_number'
  | 'malformed_grouping'
  | 'unsupported_magnitude'
  | 'ambiguous_currency'
  | 'unit_rate'
  | 'not_monetary'
  | 'qualified_amount'
  | 'conflicting_amounts'
  | 'amount_range'
  | 'signed_amount';

export type MonetaryExpressionReading = Readonly<{
  status: 'exact' | 'scaled' | 'withheld';
  /** The amount in whole currency units; null whenever withheld. */
  value: number | null;
  reason: MonetaryWithholdingReason | null;
  magnitude: MonetaryMagnitude | null;
  /** The full expression as written: currency marker through magnitude. */
  expression: string;
  start: number;
  end: number;
  qualifiers: readonly MonetaryQualifier[];
}>;

export type MonetaryReadOptions = Readonly<{
  /** Start of the keyword that introduced the amount ("not to exceed"), when known. */
  keywordStart?: number | null;
  /** Withhold amounts carrying a non-final qualifier (proposed, estimated, ...). */
  withholdQualified?: boolean;
  /** Withhold per-unit amounts ("$25 per hour", "$4/ton"). */
  withholdUnitRate?: boolean;
  /** A governing ceiling: also withhold attached unread letters and ranges. */
  strictCeiling?: boolean;
}>;

const WITHHOLDING_QUALIFIERS: ReadonlySet<MonetaryQualifier> = new Set([
  'proposed', 'estimated', 'approximate', 'anticipated', 'projected', 'requested', 'tentative',
]);

const QUALIFIER_WORD = 'proposed|estimated|approximately|approximate|approx\\.?|anticipated|projected|requested|tentative';
const QUALIFIER_BEFORE_RE = new RegExp(
  `\\b(${QUALIFIER_WORD})\\s+(?:(?:the|an?|total|overall|contract|maximum|revised|new)\\s+){0,3}$`, 'i');
const QUALIFIER_BETWEEN_RE = new RegExp(`\\b(${QUALIFIER_WORD}|about|around)\\b`, 'i');
const CHANGE_STATEMENT_RE = /\b(?:increas(?:e|es|ed|ing)|decreas(?:e|es|ed|ing)|reduc(?:e|es|ed|ing)|revis(?:e|es|ed|ing)|amend(?:s|ed|ing)?|rais(?:e|es|ed|ing))\b/i;

const GROUPED_RE = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
const PLAIN_RE = /^\d+(?:\.\d+)?$/;
const SUPPORTED_WORD_MAGNITUDE_RE = /^\s*(thousand|million|billion)(?![A-Za-z])/i;
// Attached only, and not the start of a compound like "M/WBE" or "M&E".
const SUPPORTED_ABBREVIATION_RE = /^(K|M)(?![A-Za-z0-9/&-])/;
// Closure: a spaced single-letter magnitude ("$1.5 T") is unsupported as well.
const UNSUPPORTED_MAGNITUDE_RE = /^(?:\s*(?:trillion|mil|mill|mln|mn|bn|mm|tn)\.?(?![A-Za-z])|(?:MM|BN|B|T|m|k)(?![A-Za-z0-9])|\s+(?:k|m|b|t)\.?(?![A-Za-z0-9/&'’-]))/i;
// Currency codes (any case) and names: the database rule's closed sets.
const CURRENCY_CODE = 'cad|aud|nzd|hkd|sgd|mxn|cdn|eur|gbp|chf|jpy|sek|nok|dkk|cny|rmb|inr|brl|zar|twd|ntd|krw|ars|clp|cop'
  + '|bsd|bbd|bzd|bmd|kyd|xcd|fjd|jmd|ttd|lrd|nad|sbd|srd|gyd|bnd';
const CURRENCY_NAME = String.raw`euros?|pounds?|sterling|yen|yuan|renminbi|francs?|pesos?|rupees?|reais|rand|kron(?:a|e|or|er)`
  + String.raw`|canadian|australian|mexican|singapore|taiwan(?:ese)?|hong\s+kong|new\s+zealand`;
const FOREIGN_CODE_AFTER_RE = new RegExp(String.raw`^\s*(?:\(\s*|in\s+)?(?:${CURRENCY_CODE}|${CURRENCY_NAME})\b`, 'i');
const GLUED_USD_AFTER_RE = /^\s*usd[A-Za-z0-9]/i;
// V1 final closure (Codex M-02): further ISO 4217 codes, matched upper-case
// only. Codes that are also common English words in capitals (ALL, TOP, TRY,
// CUP, MAD, PEN, BOB, SOS, LAK, GEL, DOP, MOP) are left out, so all-caps
// contract text ("$500,000 ALL INCLUSIVE") is not misread as a currency. The
// database mirror is 20261117290000_v1_semantic_final_closure.sql.
export const UPPER_ISO_CURRENCY_CODES = 'AED|AFN|AMD|ANG|AOA|AWG|AZN|BAM|BDT|BGN|BHD|BIF|BWP|BYN|CDF|CLF|CRC|CVE|CZK|DJF|DZD'
  + '|EGP|ERN|ETB|GHS|GIP|GMD|GNF|GTQ|HNL|HRK|HTG|HUF|IDR|ILS|IQD|IRR|ISK|JOD|KES|KGS|KHR|KMF|KPW|KWD|KZT|LBP|LKR'
  + '|LSL|LYD|MDL|MGA|MKD|MMK|MNT|MRU|MUR|MVR|MWK|MYR|MZN|NGN|NIO|NPR|OMR|PAB|PGK|PHP|PKR|PLN|PYG|QAR|RON|RSD|RUB'
  + '|RWF|SAR|SCR|SDG|SHP|SLE|SLL|SSP|STN|SYP|SZL|THB|TJS|TMT|TND|TZS|UAH|UGX|UYU|UZS|VES|VND|VUV|WST|XAF|XOF|XPF'
  + '|YER|ZMW|ZWL';
const UPPER_CODE_AFTER_RE = new RegExp(String.raw`^\s*\(?(?:${UPPER_ISO_CURRENCY_CODES})(?![A-Za-z])`);
const UPPER_CODE_BEFORE_RE = new RegExp(String.raw`(?:^|[^A-Za-z])(?:${UPPER_ISO_CURRENCY_CODES})\s*$`);
// Ceiling readings only: a sign separated from the marker ("− $500,000"), a
// sign trailing the amount ("$500,000−"), and any digit continuing the token
// after a space ("$50 0000", "$500,000 00") make the token incomplete.
const SPACED_SIGN_BEFORE_RE = /(?:^|[^0-9A-Za-z])[-\u2212\u2013\u2014]\s+$/;
// A dash leading into a second amount ("$10,000-$20,000") is a range, left to
// the range check.
const TRAILING_SIGN_AFTER_RE = /^[-\u2212\u2013\u2014](?![0-9]|\s*(?:[A-Za-z]{0,3}\$|usd\b))/i;
const SPACED_DIGIT_AFTER_RE = /^[ \t\u00a0\u202f\u2009\u2007]+\d/;
// Acceptance V1-S1: "$410,000+" is an open lower bound, not a ceiling. The
// database mirror is 20261117300000_v1_acceptance_closure.sql.
const TRAILING_PLUS_AFTER_RE = /^[ \t\u00a0\u202f\u2009\u2007]*[+\uff0b]/;
// V1 remaining acceptance gaps: "$410,000 \u00b1 $8,000" is a tolerance band, not an
// exact ceiling (database mirror: 20261117310000_v1_acceptance_gaps.sql).
const TOLERANCE_AFTER_RE = /^[ \t\u00a0\u202f\u2009\u2007]*(?:\u00b1|\+\s*\/\s*-|plus\s+or\s+minus\b)/i;
const CURRENCY_ATTACHED_BEFORE_RE = new RegExp(`(?:^|[^A-Za-z])(?:${CURRENCY_CODE})$`, 'i');
const CURRENCY_SPACED_BEFORE_RE = new RegExp(String.raw`(?:^|[^A-Za-z])(?:${CURRENCY_CODE}|${CURRENCY_NAME})\s+$`, 'i');
// A sign attached before the marker (and any attached letter prefix); a digit
// or letter before the sign makes it a range or a hyphenated word instead.
const SIGN_BEFORE_RE = /(?:^|[^0-9A-Za-z])[-−–—+][A-Za-z]{0,3}$/;
const PAREN_BEFORE_RE = /\([A-Za-z]{0,3}$/;
const WRITTEN_AMOUNT_PAREN_RE = /\bdollars?\s*\([A-Za-z]{0,3}$/i;
// A digit group continued past the capture.
const GROUP_SEPARATOR_AFTER_RE = /^[    '’]\d/;
const PLAIN_SPACE_GROUP_AFTER_RE = /^[ \t]\d{3}(?!\d)/;
const GROUP_SEPARATOR_BEFORE_RE = /\d[    '’]\$?\s*$/;
// Read in any case ("cad$"); any other upper-case prefix is ambiguous as well.
const KNOWN_CURRENCY_PREFIXES: ReadonlySet<string> = new Set([
  'CA', 'C', 'A', 'AU', 'NZ', 'HK', 'S', 'SG', 'MX', 'NT', 'R', 'CAD', 'AUD', 'NZD', 'HKD', 'SGD', 'MXN', 'CDN',
]);
const ATTACHED_LETTER_RE = /^[A-Za-z]/;
const ATTACHED_USD_RE = /^usd(?![A-Za-z0-9])/i;
const RANGE_AFTER_RE = /^\s*(?:[-–—]|to\b|through\b|thru\b)\s*(?:us)?\$?\s*\d/i;
const RANGE_BEFORE_RE = /(?:\b(?:between|from)\s+|\d\s*(?:[-–—]|\bto|\bthrough|\bthru)\s*|\bbetween\s+(?:(?:us)?\$)?\s*\d[\d,.]*\s+and\s+)(?:(?:us)?\$)?\s*$/i;
const UNIT_RATE_AFTER_RE = /^\s*(?:per\b|\/\s*[A-Za-z]|each\b|every\b|hourly\b|daily\b|weekly\b|monthly\b|annually\b|yearly\b|for\s+(?:each|every)\b|an?\s+[A-Za-z])/i;
// "%" stands alone: a "\b" right after it never matches (M-03).
const NON_MONETARY_UNIT_AFTER_RE = /^\s*(?:%|(?:(?:calendar|working|business)\s+)?(?:days?|weeks?|months?|years?|hours?|percent|tons?|cubic|cy\b|miles?|loads?)\b)/i;
const REFERENCE_BEFORE_RE = /\b(?:section|sec\.|§|article|art\.|exhibit|paragraph|para\.|page|item|clause|no\.)\s*$/i;

const MAGNITUDE_EXPONENT: Record<MonetaryMagnitude, number> = { thousand: 3, million: 6, billion: 9 };

function scaleDecimalString(digits: string, exponent: number): number {
  const [integer, fraction = ''] = digits.split('.');
  const shifted = `${integer}${fraction.slice(0, exponent).padEnd(exponent, '0')}`;
  const rest = fraction.slice(exponent);
  return Number(rest.length > 0 ? `${shifted}.${rest}` : shifted);
}

function qualifiersFor(text: string, anchor: number, amountStart: number): MonetaryQualifier[] {
  const sentenceStart = (() => {
    const window = text.slice(Math.max(0, anchor - 160), anchor);
    const cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('; '), window.lastIndexOf('! '),
      window.lastIndexOf('? '), window.lastIndexOf('\n\n'));
    return cut >= 0 ? anchor - window.length + cut + 1 : Math.max(0, anchor - 160);
  })();
  const before = text.slice(sentenceStart, anchor);
  const between = text.slice(Math.max(anchor, amountStart - 256), amountStart);
  const found = new Set<MonetaryQualifier>();
  const add = (word: string | undefined) => {
    const w = (word ?? '').toLowerCase();
    if (w.startsWith('approx') || w === 'about' || w === 'around') found.add('approximate');
    else if (w) found.add(w as MonetaryQualifier);
  };
  add(QUALIFIER_BEFORE_RE.exec(before)?.[1]);
  add(QUALIFIER_BETWEEN_RE.exec(between)?.[1]);
  if (CHANGE_STATEMENT_RE.test(before) || CHANGE_STATEMENT_RE.test(between)) found.add('change_statement');
  return [...found].sort();
}

/**
 * Reads the monetary expression around the capture [captureStart, captureEnd)
 * of `text`. The capture is the digits an existing regex selected.
 */
export function readMonetaryExpressionAt(
  text: string,
  captureStart: number,
  captureEnd: number,
  options: MonetaryReadOptions = {},
): MonetaryExpressionReading {
  let end = captureEnd;
  while (end > captureStart && text[end - 1] === ',') end -= 1;
  const digits = text.slice(captureStart, end);

  // Currency marker: the nearest "$" before the capture, across whitespace only.
  let markerStart = captureStart;
  let dollarIndex: number | null = null;
  {
    let i = captureStart - 1;
    while (i >= 0 && /\s/.test(text[i]!)) i -= 1;
    if (i >= 0 && text[i] === '$') { dollarIndex = i; markerStart = i; }
  }
  let prefixAmbiguous = false;
  if (dollarIndex !== null) {
    const prefix = /(?:^|[^A-Za-z])([A-Za-z]{1,3})$/.exec(text.slice(Math.max(0, dollarIndex - 4), dollarIndex));
    const letters = prefix?.[1] ?? '';
    if (prefix && (/^[A-Z]+$/.test(letters) || KNOWN_CURRENCY_PREFIXES.has(letters.toUpperCase()))) {
      markerStart = dollarIndex - letters.length;
      prefixAmbiguous = letters.toUpperCase() !== 'US';
    }
  }

  const anchor = options.keywordStart ?? markerStart;
  const qualifiers = qualifiersFor(text, Math.min(anchor, markerStart), markerStart);
  const withheld = (reason: MonetaryWithholdingReason, exprEnd = end, magnitude: MonetaryMagnitude | null = null) =>
    Object.freeze({
      status: 'withheld' as const, value: null, reason, magnitude,
      expression: text.slice(markerStart, exprEnd), start: markerStart, end: exprEnd, qualifiers,
    });

  if (!(GROUPED_RE.test(digits) || PLAIN_RE.test(digits))) return withheld('malformed_grouping');
  const previous = text[captureStart - 1] ?? '';
  if (/\d/.test(previous) || (previous === '.' && /\d/.test(text[captureStart - 2] ?? ''))) {
    return withheld('truncated_number');
  }
  const next = text.slice(end, end + 64);
  if (/^\d/.test(next) || /^[.,]\d/.test(next)) return withheld('truncated_number');
  // Closure: the digit group continues past the capture ("$500 000", "$500'000").
  if (GROUP_SEPARATOR_AFTER_RE.test(next) || (!digits.includes('.') && PLAIN_SPACE_GROUP_AFTER_RE.test(next))
    || GROUP_SEPARATOR_BEFORE_RE.test(text.slice(Math.max(0, captureStart - 8), captureStart))) {
    return withheld('malformed_grouping');
  }
  // Closure: a sign attached before the marker ("-$500,000", "−$500,000").
  const beforeMarker = text.slice(Math.max(0, markerStart - 48), markerStart);
  if (dollarIndex !== null && SIGN_BEFORE_RE.test(beforeMarker)) return withheld('signed_amount');
  if (options.strictCeiling) {
    // Final closure (Codex M-02): the complete token, or nothing.
    if (!digits.includes('.') && SPACED_DIGIT_AFTER_RE.test(next)) return withheld('malformed_grouping');
    if (dollarIndex !== null && SPACED_SIGN_BEFORE_RE.test(beforeMarker)) return withheld('signed_amount');
    if (TRAILING_SIGN_AFTER_RE.test(next)) return withheld('signed_amount');
    if (TRAILING_PLUS_AFTER_RE.test(next)) return withheld('qualified_amount');
    if (TOLERANCE_AFTER_RE.test(next)) return withheld('qualified_amount');
  }
  if (REFERENCE_BEFORE_RE.test(text.slice(Math.max(0, markerStart - 16), markerStart))) {
    return withheld('not_monetary');
  }

  let magnitude: MonetaryMagnitude | null = null;
  let exprEnd = end;
  const word = SUPPORTED_WORD_MAGNITUDE_RE.exec(next);
  const abbreviation = word ? null : SUPPORTED_ABBREVIATION_RE.exec(next);
  if (word) {
    magnitude = word[1]!.toLowerCase() as MonetaryMagnitude;
    exprEnd = end + word[0].length;
  } else if (abbreviation) {
    magnitude = abbreviation[1] === 'K' ? 'thousand' : 'million';
    exprEnd = end + abbreviation[0].length;
  } else {
    const unsupported = UNSUPPORTED_MAGNITUDE_RE.exec(next);
    if (unsupported) return withheld('unsupported_magnitude', end + unsupported[0].length);
  }

  const after = text.slice(exprEnd, exprEnd + 64);
  if (prefixAmbiguous || FOREIGN_CODE_AFTER_RE.test(after) || GLUED_USD_AFTER_RE.test(after) || UPPER_CODE_AFTER_RE.test(after)) {
    return withheld('ambiguous_currency', exprEnd, magnitude);
  }
  // Closure: a currency code attached in any case ("chf$"), or a code or name
  // before the marker across spaces ("CAD $", "euro $").
  if (dollarIndex !== null) {
    const lead = text.slice(Math.max(0, dollarIndex - 24), dollarIndex);
    if (CURRENCY_ATTACHED_BEFORE_RE.test(lead) || CURRENCY_SPACED_BEFORE_RE.test(lead) || UPPER_CODE_BEFORE_RE.test(lead)) {
      return withheld('ambiguous_currency', exprEnd, magnitude);
    }
  }
  if (options.strictCeiling) {
    // Closure: an accounting parenthesis ("($500,000)"), not the restatement
    // of an amount written in words ("... Dollars ($500,000)").
    if (dollarIndex !== null && PAREN_BEFORE_RE.test(beforeMarker) && !WRITTEN_AMOUNT_PAREN_RE.test(beforeMarker)) {
      return withheld('signed_amount', exprEnd, magnitude);
    }
    if (magnitude === null && ATTACHED_LETTER_RE.test(after) && !ATTACHED_USD_RE.test(after)) {
      return withheld('unsupported_magnitude', exprEnd + 1);
    }
    if (RANGE_AFTER_RE.test(after) || RANGE_BEFORE_RE.test(text.slice(Math.max(0, markerStart - 48), markerStart))) {
      return withheld('amount_range', exprEnd, magnitude);
    }
  }
  if (NON_MONETARY_UNIT_AFTER_RE.test(after)) return withheld('not_monetary', exprEnd, magnitude);
  if (options.withholdUnitRate && UNIT_RATE_AFTER_RE.test(after)) return withheld('unit_rate', exprEnd, magnitude);
  if (options.withholdQualified && qualifiers.some((q) => WITHHOLDING_QUALIFIERS.has(q))) {
    return withheld('qualified_amount', exprEnd, magnitude);
  }

  const plain = digits.replace(/,/g, '');
  const value = magnitude ? scaleDecimalString(plain, MAGNITUDE_EXPONENT[magnitude]) : Number(plain);
  if (!Number.isFinite(value)) return withheld('malformed_grouping', exprEnd, magnitude);
  return Object.freeze({
    status: magnitude ? 'scaled' as const : 'exact' as const,
    value, reason: null, magnitude,
    expression: text.slice(markerStart, exprEnd), start: markerStart, end: exprEnd, qualifiers,
  });
}

type IndexedMatch = RegExpExecArray & { indices?: Array<[number, number] | undefined> };

/** The first match of `re` with its capture-group offsets (adds the `d` flag). */
export function execWithGroupIndices(re: RegExp, text: string, group = 1): {
  match: RegExpExecArray; groupStart: number; groupEnd: number;
} | null {
  const flags = re.flags.replace('g', '').replace('y', '');
  const m = new RegExp(re.source, flags.includes('d') ? flags : `${flags}d`).exec(text) as IndexedMatch | null;
  const range = m?.indices?.[group];
  if (!m || !range) return null;
  return { match: m, groupStart: range[0], groupEnd: range[1] };
}

/**
 * The legacy "first pattern that matches wins" amount scan, reading the whole
 * expression. A match that is not a monetary amount at all (a section number,
 * a duration) lets the next pattern try, exactly as a non-match would; any
 * other withholding ends the scan with null. Returns the reading for audit.
 */
export function scanFirstMonetaryAmount(
  text: string,
  patterns: readonly RegExp[],
  options: MonetaryReadOptions = {},
): MonetaryExpressionReading | null {
  for (const re of patterns) {
    const copy = new RegExp(re.source, re.flags.includes('i') ? re.flags : `${re.flags}i`);
    const hit = execWithGroupIndices(copy, text);
    if (!hit) continue;
    const reading = readMonetaryExpressionAt(text, hit.groupStart, hit.groupEnd, {
      ...options, keywordStart: hit.match.index,
    });
    if (reading.reason === 'not_monetary') continue;
    return reading;
  }
  return null;
}

/** A free-text field value (e.g. a typed "nte_amount" string) read as one expression. */
export function readMonetaryText(value: string): MonetaryExpressionReading | null {
  const hit = /^\s*(?:US)?\$?\s*(\d[\d,]*(?:\.\d+)?)/.exec(value);
  if (!hit) return null;
  const start = hit.index + hit[0].length - hit[1]!.length;
  const reading = readMonetaryExpressionAt(value, start, start + hit[1]!.length);
  if (reading.status === 'withheld') return reading;
  return value.slice(reading.end).trim().replace(/^[.;,]$/, '') === '' ? reading
    : Object.freeze({ ...reading, status: 'withheld' as const, value: null, reason: 'not_monetary' as const });
}

/** The amount a reading supports, or null when it is withheld. */
export function monetaryValue(reading: MonetaryExpressionReading | null): number | null {
  return reading && reading.status !== 'withheld' ? reading.value : null;
}
