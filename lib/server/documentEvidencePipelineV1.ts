// lib/server/documentEvidencePipelineV1.ts
// Deterministic, inspectable evidence layer for contracts (v1).
// No AI. Pure functions. Designed to be persisted inside extraction blobs.

import {
  applyClaimSpanTransform, buildNormalizedIndex, buildPartySearchIndex,
  firstOfWithClaimSpan, normalizeEvidenceWhitespace, spanFromIndexedRange, traceGroupSpan,
  type ClaimEvidenceSpan, type ClaimSpan,
} from '@/lib/extraction/claimEvidence/claimSpans';
import {
  MONETARY_EXPRESSION_RULE,
  readMonetaryExpressionAt,
  type MonetaryExpressionReading,
  type MonetaryMagnitude,
  type MonetaryQualifier,
  type MonetaryWithholdingReason,
} from '@/lib/extraction/money/monetaryExpression';
import type { ClaimWithholding } from '@/lib/extraction/claimEvidence/invoiceClaimSpans';
import { sectionSignalClaims } from '@/lib/extraction/claimEvidence/sectionSignalClaims';
import { anyDateToIso, ordinalDayMonthYearToIso } from '@/lib/extraction/claimEvidence/dateTransforms';
import { isPlausiblePartyName, takeBestNameCandidate } from '@/lib/extraction/claimEvidence/partyNames';
import { CONTRACT_FAILURE_MODES } from '@/lib/extraction/failureModes/contractFailureModes';
import type { PhysicalPageCoordinate } from '@/lib/extraction/provenance/physicalPageCoordinate';

export type EvidenceSourceMethod = 'pdf_text' | 'ocr' | 'text' | 'word' | 'email';

export type PageTextEvidence = {
  page_number: number; // 1-indexed
  text: string;
  source_method: EvidenceSourceMethod;
  physical_page_coordinate?: PhysicalPageCoordinate;
  /** True only for compatibility containers with no page-bound source span. */
  physical_page_mapping_origin?: 'extractor_page' | 'synthetic_unlocated';
};

export type ContractStructuredFieldsV1 = {
  contractor_name: string | null;
  owner_name: string | null;
  executed_date: string | null;
  expiration_date: string | null;
  term_start_date?: string | null;
  term_end_date?: string | null;
  nte_amount: number | null;
  contractor_name_source?: 'explicit_definition' | 'heuristic' | null;
};

export type ContractSectionSignalsV1 = {
  // Pricing / compensation section signals
  // `rate_section_present` / `rate_section_pages` / `rate_items_detected`
  // are reserved for actual table-like schedule pages with structured pricing rows.
  // `unit_price_structure_present` stays broad enough to preserve narrative
  // schedule references for downstream pricing logic.
  rate_section_present: boolean;
  rate_section_label: string | null;
  rate_section_pages: number[];
  rate_items_detected: number;
  rate_units_detected: string[];
  time_and_materials_present: boolean;
  unit_price_structure_present: boolean;

  // Compliance / clause signals
  fema_reference_present: boolean;
  federal_clause_signals: string[];
  insurance_requirements_present: boolean;
  permit_or_tdec_reference_present: boolean;
};

export type DocumentEvidenceV1 = {
  parser_version: 'evidence_v1';
  page_text: PageTextEvidence[];
  structured_fields: Record<string, unknown>;
  section_signals: Record<string, unknown>;
  claim_spans?: ClaimEvidenceSpan[];
  /** Why a typed field has no proof (invoiceClaimSpans.ts); explains, never verifies. */
  claim_withholdings?: ClaimWithholding[];
  /**
   * F-3 audit record, present only when a monetary expression was scaled,
   * qualified or withheld. Diagnostic only: no reader or verifier consumes it
   * as a value, and it never proves anything.
   */
  monetary_expressions_v1?: MonetaryExpressionDiagnosticV1[];
};

export type MonetaryExpressionDiagnosticV1 = {
  source_path: string[];
  rule: string;
  status: 'exact' | 'scaled' | 'withheld';
  reason: MonetaryWithholdingReason | null;
  expression: string;
  value: number | null;
  magnitude: MonetaryMagnitude | null;
  qualifiers: MonetaryQualifier[];
};

function normalizeWhitespace(s: string): string {
  // Lockstep with the claim-span index (lib/extraction/claimEvidence/claimSpans.ts).
  return normalizeEvidenceWhitespace(s);
}

function safeLower(s: string): string {
  return s.toLowerCase();
}

function uniqStrings(values: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of values) {
    const key = v.trim().toLowerCase();
    if (!key) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v.trim());
  }
  return out;
}

/** Which trimmed, non-empty lines the party search keeps (shared with the claim-span index). */
export function partySearchKeepFlags(lines: readonly string[]): boolean[] {
  let insideAcknowledgment = false;
  return lines.map((line) => {
    if (/\b(?:acknowledg(?:ment)?|notary)\b/i.test(line)) {
      insideAcknowledgment = true;
      return false;
    }
    if (/\b(?:contract|vendor)\s+no\.?\b/i.test(line)) return false;
    if (
      insideAcknowledgment &&
      /^(?:state of\b(?!.*\bdepartment\b)|county of\b|subscribed and sworn\b|before me\b|my commission expires\b|\)\s*ss\b)/i.test(line)
    ) {
      return false;
    }
    return true;
  });
}

export function partySearchText(text: string): string {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const keep = partySearchKeepFlags(lines);
  return normalizeWhitespace(lines.filter((_, i) => keep[i]).join('\n'));
}

function firstGroup(text: string, re: RegExp): string | null {
  const copy = new RegExp(re.source, re.flags);
  const m = copy.exec(text);
  return m?.[1]?.trim() ?? null;
}

function collectHeadings(pageText: string): string[] {
  const lines = pageText.split('\n').map((l) => l.trim()).filter(Boolean);
  // Prefer early and uppercase-ish headings; keep deterministic.
  return lines.slice(0, 40).filter((l) => {
    if (l.length < 4 || l.length > 120) return false;
    const letters = l.replace(/[^A-Za-z]/g, '');
    if (letters.length < 4) return false;
    const upper = letters.replace(/[^A-Z]/g, '').length;
    return upper / Math.max(1, letters.length) >= 0.6 || /^[0-9]+\./.test(l);
  });
}

function testRegex(value: string, pattern: RegExp): boolean {
  const flags = pattern.flags.replace(/g/g, '');
  return new RegExp(pattern.source, flags).test(value);
}

function matchesAnyRegex(value: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => testRegex(value, pattern));
}

function matchesRateScheduleTitleAlias(value: string): boolean {
  return matchesAnyRegex(value, CONTRACT_FAILURE_MODES.rateSchedules.titleAliases);
}

function matchesRateScheduleHeaderSignal(value: string): boolean {
  return matchesAnyRegex(value, CONTRACT_FAILURE_MODES.rateSchedules.headerSignals);
}

// Project truth review ENG-2 (2026-12-04): keywords match in any case, but a
// captured party name must begin with a real capital (a whole-pattern `i` flag
// let [A-Z] match "acting by and through…" or "to add lines…"). A bare
// owner/contractor label needs an explicit ':' or '=' delimiter; geographic
// words (county, city, town, authority, agency) and "company"/"firm" are no
// longer role cues, so a county option list never becomes the owner.
function ciLiteral(words: string): string {
  return words.trim().split(/\s+/)
    .map((word) => word.replace(/[a-z]/gi, (ch) => `[${ch.toUpperCase()}${ch.toLowerCase()}]`))
    .join('\\s+');
}
const PARTY_OWNER_RE = new RegExp(
  `\\b(?:${ciLiteral('owner')}|${ciLiteral('client')})\\b\\s*[:=]\\s*([A-Z][A-Za-z0-9 &.,'()-]{2,120})`, 'm');
const PARTY_CONTRACTOR_RE = new RegExp(
  `\\b(?:${ciLiteral('contractor')}|${ciLiteral('vendor')}|${ciLiteral('consultant')})\\b\\s*[:=]\\s*([A-Z][A-Za-z0-9 &.,'()-]{2,120})`, 'm');
// Matches the common government contract pattern: "[NAME] ("Contractor")" anywhere in the intro/signature text.
// This is more reliable than "between ..." because owner clauses often include "by and through" which confuses simple BETWEEN patterns.
const QUOTE = `["'“”‘’]`;
const DEFINED_ROLE_PREFIX =
  `\\s*,?\\s*\\(\\s*(?:${ciLiteral('hereinafter')}\\s+(?:${ciLiteral('referred to as')}\\s+)?)?(?:${ciLiteral('the')}\\s+)?${QUOTE}?`;
const DEFINED_CONTRACTOR_RE = new RegExp(
  `\\b([A-Z][A-Za-z0-9 &.,'\\-]{2,160}?)${DEFINED_ROLE_PREFIX}(?:Contractor|CONTRACTOR)${QUOTE}?\\s*\\)`,
);
// Matches "between ... and [NAME] ("Contractor")" (contractor appears after the conjunction).
const AND_DEFINED_CONTRACTOR_RE = new RegExp(
  `\\b${ciLiteral('between')}\\b[\\s\\S]{0,260}?\\b${ciLiteral('and')}\\b\\s+([A-Z][A-Za-z0-9 &.,'\\-]{2,160}?)${DEFINED_ROLE_PREFIX}(?:Contractor|CONTRACTOR)${QUOTE}?\\s*\\)`,
);
// The contracting authority the agreement defines by its role ("County", "City", "State", ...).
const DEFINED_OWNER_RE = new RegExp(
  `\\b([A-Z][A-Za-z0-9 &.,'\\-]{2,160}?)${DEFINED_ROLE_PREFIX}`
  + `(?:County|City|Town|Village|State|Owner|Client|Commission|Department|Authority|University|Agency|Parish|District|COUNTY|CITY|TOWN|STATE|OWNER|CLIENT|COMMISSION|DEPARTMENT)${QUOTE}?\\s*\\)`,
);
const BETWEEN_RE = new RegExp(
  `\\b(?:${ciLiteral('by and between')}|${ciLiteral('contract between')})\\b[\\s\\S]{0,200}?\\b${ciLiteral('and')}\\b\\s+([A-Z][A-Za-z0-9 &.,'()-]{2,120})`);
// A numeric date needs a 2- or 4-digit year (a citation such as "12-3-309" is not a date).
const NUMERIC_DATE = `\\d{1,2}[\\/\\-]\\d{1,2}[\\/\\-](?:\\d{4}|\\d{2})(?![\\d\\-\\/])`;
// ENG-1: an execution label only; an "effective" label is the effective date
// (term_start_date below), never the execution date.
const EXECUTED_DATE_RE = new RegExp(`\\b(?:executed\\s+(?:on|this)?|dated\\s+this)\\b[^0-9A-Za-z]{0,30}(${NUMERIC_DATE}|\\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\\s+\\d{1,2},?\\s+\\d{4})`, 'i');
// Matches "this 28th day of August, 2025" — common government contract date format.
// \s+ intentionally matches newlines so it works when "of" and the month are on adjacent lines.
const ORDINAL_EXECUTED_DATE_RE = /\bthis\s+(\d{1,2}(?:st|nd|rd|th)\s+day\s+of\s+(?:January|February|March|April|May|June|July|August|September|October|November|December),?\s+\d{4})/i;
const EXPIRATION_DATE_RE = new RegExp(`\\b(?:expires?\\s+on|expiration\\s+date|term\\s+ends?\\s+on)\\b[^0-9A-Za-z]{0,30}(${NUMERIC_DATE}|\\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\\s+\\d{1,2},?\\s+\\d{4})`, 'i');
// Allow hyphens in "not-to-exceed" (government contracts use the hyphenated form).
const NTE_RE = /\b(?:not[\s\-]+(?:to[\s\-]+)?exceed|nte|maximum\s+(?:amount|contract|price))\b[\s\S]{0,120}?\$\s*([\d,]+(?:\.\d{1,2})?)/i;

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

const DATE_CAPTURE = `(` +
  `${NUMERIC_DATE}` +
  `|(?:${MONTHS.join('|')})\\s+\\d{1,2},?\\s+\\d{4}` +
  `|\\d{1,2}(?:st|nd|rd|th)\\s+day\\s+of\\s+(?:${MONTHS.join('|')}),?\\s+\\d{4}` +
`)`;

// ENG-2: case-insensitive keywords, case-sensitive name captures.
const OPENING_PARTY_PAIR_RE = new RegExp(
  `\\b${ciLiteral('between')}\\b[\\s\\S]{0,40}?(?:${ciLiteral('the')}\\s+)?([A-Z][A-Za-z0-9 &.,'()-]{2,160}?)\\s+\\b${ciLiteral('and')}\\b\\s+([A-Z][A-Za-z0-9 &.,'()-]{2,160}?)`
  + `(?=[.;]|\\s+(?:${ciLiteral('agreement date')}|${ciLiteral('effective date')}|${ciLiteral('hereinafter')}\\b|${ciLiteral('for')}\\b)|$)`,
);
const AGREEMENT_DATE_RE = new RegExp(`\\bagreement\\s+date\\b[^0-9A-Za-z]{0,24}${DATE_CAPTURE}`, 'i');
const MADE_ENTERED_DATE_RE = new RegExp(`\\b(?:made\\s+and\\s+entered\\s+into|entered\\s+into)\\b[^0-9A-Za-z]{0,24}(?:this\\s+)?${DATE_CAPTURE}`, 'i');
const EFFECTIVE_DATE_ONLY_RE = new RegExp(
  `\\beffective\\s+date(?:\\s+of\\s+(?:this|the)\\s+(?:agreement|contract))?(?:\\s+is|\\s*:|\\s+shall\\s+be)?[^0-9A-Za-z]{0,24}${DATE_CAPTURE}`,
  'i',
);
const RELATIVE_TERM_FROM_EFFECTIVE_RE = /\bnot\s+to\s+exceed\s+(?:(\d+)|([A-Za-z]+))\s+(day|month|year)s?\s+from\s+(?:the\s+)?effective\s+date\b/i;
const SMALL_NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

function extractOpeningPartyPair(text: string): { owner: string | null; contractor: string | null } | null {
  const match = OPENING_PARTY_PAIR_RE.exec(text);
  if (!match) return null;
  return {
    owner: takeBestNameCandidate(match[1] ?? null),
    contractor: takeBestNameCandidate(match[2] ?? null),
  };
}

function parseSmallInt(rawDigits: string | undefined, rawWord: string | undefined): number | null {
  if (rawDigits) {
    const value = Number(rawDigits);
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (!rawWord) return null;
  return SMALL_NUMBER_WORDS[rawWord.toLowerCase()] ?? null;
}

function addRelativeDurationToIsoDate(
  isoDate: string,
  amount: number,
  unit: 'day' | 'month' | 'year',
): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (unit === 'day') {
    date.setUTCDate(date.getUTCDate() + amount);
  } else if (unit === 'month') {
    date.setUTCMonth(date.getUTCMonth() + amount);
  } else {
    date.setUTCFullYear(date.getUTCFullYear() + amount);
  }
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

const TERM_RANGE_RE = new RegExp(
  `\\b(?:from|beginning|effective\\s+from)\\s+` +
    `(?:the\\s+date\\s+of\\s+(?:the\\s+)?|date\\s+of\\s+(?:the\\s+)?)?(` +
    `\\d{1,2}[\\/\\-]\\d{1,2}[\\/\\-]\\d{2,4}` +
    `|(?:${MONTHS.join('|')})\\s+\\d{1,2},?\\s+\\d{4}` +
  `)\\s*,?\\s*(?:to|through|thru|until)\\s+(` +
    `\\d{1,2}[\\/\\-]\\d{1,2}[\\/\\-]\\d{2,4}` +
    `|(?:${MONTHS.join('|')})\\s+\\d{1,2},?\\s+\\d{4}` +
  `)\\b`,
  'i',
);
const BETWEEN_RANGE_RE = new RegExp(
  `\\bbetween\\s+(` +
    `\\d{1,2}[\\/\\-]\\d{1,2}[\\/\\-]\\d{2,4}` +
    `|(?:${MONTHS.join('|')})\\s+\\d{1,2},?\\s+\\d{4}` +
  `)\\s+and\\s+(` +
    `\\d{1,2}[\\/\\-]\\d{1,2}[\\/\\-]\\d{2,4}` +
    `|(?:${MONTHS.join('|')})\\s+\\d{1,2},?\\s+\\d{4}` +
  `)\\b`,
  'i',
);
const THROUGH_UNTIL_RE = new RegExp(
  `\\b(?:through|thru|until)\\s+(` +
    `\\d{1,2}[\\/\\-]\\d{1,2}[\\/\\-]\\d{2,4}` +
    `|(?:${MONTHS.join('|')})\\s+\\d{1,2},?\\s+\\d{4}` +
  `)\\b`,
  'i',
);

type TermRangePatternId = 'TERM_RANGE' | 'BETWEEN';

function findTermRangeInHaystacks(
  haystacks: Array<{ label: string; text: string }>,
): { match: RegExpExecArray; pattern: TermRangePatternId; haystackLabel: string; sourceText: string } | null {
  for (const { label, text } of haystacks) {
    const t = text.trim();
    if (!t) continue;
    let m = TERM_RANGE_RE.exec(t);
    if (m) return { match: m, pattern: 'TERM_RANGE', haystackLabel: label, sourceText: t };
    m = BETWEEN_RANGE_RE.exec(t);
    if (m) return { match: m, pattern: 'BETWEEN', haystackLabel: label, sourceText: t };
  }
  return null;
}

function termClauseDebugWindow(sourceText: string, rawMatch: string | null | undefined): string {
  if (rawMatch && sourceText.includes(rawMatch)) {
    const i = sourceText.indexOf(rawMatch);
    return sourceText.slice(Math.max(0, i - 50), Math.min(sourceText.length, i + rawMatch.length + 140));
  }
  return (
    sourceText.match(/\bterm of this agreement\b[\s\S]{0,220}/i)?.[0] ??
    sourceText.match(/\bfrom the date of\b[\s\S]{0,160}/i)?.[0] ??
    sourceText.slice(0, 320)
  );
}

const RATE_HEADING_KEYWORDS = [
  'exhibit',
  'attachment',
  'appendix',
  'schedule',
  'pricing',
  'price',
  'rates',
  'rate',
  'compensation',
  'fee',
  'fees',
  'fee schedule',
  'rate table',
  'rate schedule',
  'unit prices',
  'bid schedule',
  'cost schedule',
  'time and materials',
  'time-and-materials',
  't&m',
];

const RATE_PHRASES = [
  'compensation shall be based on',
  'rates set forth',
  'rates set out',
  'unit price',
  'hourly rate',
  'time and materials',
  'time-and-materials',
  't&m',
  'cost per',
  'pass through',
  'pass-through',
];

const RATE_PRICE_STRUCTURE_HEADER_SIGNAL_REGEXES = CONTRACT_FAILURE_MODES.rateSchedules.headerSignals.filter((pattern) =>
  /unit price|unit rate|unit cost|rate per|price per|scheduled value/i.test(pattern.source),
);

const TIME_AND_MATERIALS_RE = /\btime(?:\s+|-)?(?:and|&)(?:\s+|-)?materials\b/i;

const UNIT_TOKENS = [
  'cubic yard', 'cy', 'ton', 'tons', 'hour', 'hours', 'hr', 'hrs',
  'mile', 'miles', 'each', 'ea', 'load', 'loads', 'day', 'days',
  'lf', 'linear foot', 'sq ft', 'square foot', 'yard', 'yd',
  'pound', 'lb', 'lbs', 'unit', 'tree', 'stump',
];

const RATE_ROW_RE = /(\$?\s*[\d,]+(?:\.\d{1,2})?)\s*(?:per|\/)\s*(ton|tons|cubic\s+yard|cy|hour|hr|hrs|mile|each|ea|load|day|yd|yard|linear\s+foot|lf|sq\s*ft|square\s+foot|pound|lb|lbs|unit|tree|stump)/gi;
const RATE_REFERENCE_LINE_RE = /\b(?:fee schedule|price schedule|pricing schedule|rate schedule|unit prices?|time\s*(?:and|&)\s*materials(?:\s+rates?)?)\b/i;

type PricingReferencePageDetection = {
  present: boolean;
  score: number;
  labelCandidate: string | null;
};

type StrictRateSchedulePageDetection = {
  qualifies: boolean;
  score: number;
  labelCandidate: string | null;
  rateRows: number;
  units: string[];
};

function unitMatchesForLine(line: string): string[] {
  const lower = safeLower(line);
  return UNIT_TOKENS.filter((unit) => lower.includes(unit));
}

function lineContainsMoneyValue(line: string): boolean {
  const normalized = normalizeWhitespace(line);
  return (
    /\$\s*[\d,]+(?:\.\d+)?/.test(normalized) ||
    /\b\d{1,3}(?:,\d{3})+(?:\.\d{2})?\b/.test(normalized) ||
    /\b\d+\.\d{2}\b/.test(normalized)
  );
}

function lineLooksLikeInlineRateRow(line: string): boolean {
  const normalized = normalizeWhitespace(line);
  if (!lineContainsMoneyValue(normalized)) return false;
  if ((normalized.match(/[A-Za-z]/g) ?? []).length < 4) return false;
  if (/[.!?]$/.test(normalized)) return false;
  return normalized.split(/\s+/).filter(Boolean).length >= 3;
}

function splitLineColumns(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed) return [];

  const pipeColumns = trimmed.split('|').map((value) => value.trim()).filter(Boolean);
  if (pipeColumns.length >= 2) return pipeColumns;

  const tabColumns = trimmed.split(/\t+/).map((value) => value.trim()).filter(Boolean);
  if (tabColumns.length >= 3) return tabColumns;

  const spacedColumns = trimmed.split(/\s{2,}/).map((value) => value.trim()).filter(Boolean);
  if (spacedColumns.length >= 3) return spacedColumns;

  return [trimmed];
}

function looksLikeDescriptionSegment(value: string): boolean {
  const normalized = normalizeWhitespace(value);
  if (!normalized) return false;
  if (lineContainsMoneyValue(normalized)) return false;
  if (unitMatchesForLine(normalized).length > 0) return false;
  const letters = (normalized.match(/[A-Za-z]/g) ?? []).length;
  return letters >= 4;
}

function lineContainsRateValue(line: string): boolean {
  return lineContainsMoneyValue(line) || /pass[\s-]?through/i.test(line);
}

function detectHeaderCategories(line: string): {
  description: boolean;
  price: boolean;
  unit: boolean;
  support: boolean;
  score: number;
} {
  const description =
    /\b(?:category|description|service|classification|work activity|labor class|item|pay item)\b/i.test(line);
  const price =
    matchesRateScheduleHeaderSignal(line) ||
    /\b(?:rate|price|cost|scheduled value)\b/i.test(line);
  const unit =
    CONTRACT_FAILURE_MODES.units.headerAliases.some((pattern) => testRegex(line, pattern)) ||
    /\bunit\b/i.test(line);
  const support =
    /\b(?:qty|quantity|total|clin|contract line item number)\b/i.test(line);
  const score = [description, price, unit, support].filter(Boolean).length;
  return { description, price, unit, support, score };
}

function scorePricingReferencePage(pageText: string): PricingReferencePageDetection {
  const normalized = normalizeWhitespace(pageText);
  const lower = safeLower(normalized);
  const lines = pageText.split('\n').map((line) => line.trim()).filter(Boolean);
  const headings = collectHeadings(pageText);

  const titleHeadingHit = headings.find((heading) => matchesRateScheduleTitleAlias(heading)) ?? null;
  const headerSignalHeadingHit = headings.find((heading) => matchesRateScheduleHeaderSignal(heading)) ?? null;
  const headingKeywordHit =
    headings.find((heading) => RATE_HEADING_KEYWORDS.some((keyword) => safeLower(heading).includes(keyword))) ?? null;
  const explicitReferenceLine =
    lines.find((line) => RATE_REFERENCE_LINE_RE.test(line)) ?? null;
  const phraseHits = RATE_PHRASES.filter((phrase) => lower.includes(phrase));

  let score = 0;
  if (titleHeadingHit) score += 5;
  if (headerSignalHeadingHit) score += 3;
  if (headingKeywordHit) score += 2;
  if (explicitReferenceLine) score += 3;
  score += Math.min(4, phraseHits.length * 2);

  return {
    present: score >= 3,
    score,
    labelCandidate: titleHeadingHit ?? headerSignalHeadingHit ?? headingKeywordHit ?? explicitReferenceLine,
  };
}

function scoreStrictRateSchedulePage(pageText: string): StrictRateSchedulePageDetection {
  const normalized = normalizeWhitespace(pageText);
  const lines = pageText.split('\n').map((line) => line.trim()).filter(Boolean);
  const headings = collectHeadings(pageText);

  const titleHeadingHit = headings.find((heading) => matchesRateScheduleTitleAlias(heading)) ?? null;
  const headerLines = lines
    .map((line) => ({ line, categories: detectHeaderCategories(line) }))
    .filter(({ categories }) => categories.score >= 2 && (categories.price || categories.unit));
  const hasHeaderLine = headerLines.length > 0;
  const hasSupportHeader = headerLines.some(({ categories }) => categories.support);
  const hasDescriptionHeader = headerLines.some(({ categories }) => categories.description);

  const inlineMatchUnits: string[] = [];
  let inlineRateRows = 0;
  const inlineRegex = new RegExp(RATE_ROW_RE.source, RATE_ROW_RE.flags);
  let inlineMatch: RegExpExecArray | null;
  while ((inlineMatch = inlineRegex.exec(normalized)) !== null && inlineRateRows < 200) {
    inlineRateRows += 1;
    if (inlineMatch[2]) inlineMatchUnits.push(inlineMatch[2].toLowerCase());
  }

  const inlineHeaderRows = lines.filter((line) => {
    const headerCategories = detectHeaderCategories(line);
    if (headerCategories.score >= 2 && (headerCategories.price || headerCategories.unit)) {
      return false;
    }
    return hasHeaderLine && lineLooksLikeInlineRateRow(line);
  }).length;

  const candidateRows = lines
    .map((line) => {
      const headerCategories = detectHeaderCategories(line);
      if (headerCategories.score >= 2 && (headerCategories.price || headerCategories.unit)) {
        return null;
      }

      const columns = splitLineColumns(line);
      const usesColumns = columns.length >= 3;
      const numericPrice = usesColumns
        ? columns.some((value) => lineContainsMoneyValue(value))
        : lineContainsMoneyValue(line);
      const hasRateValue = usesColumns
        ? columns.some((value) => lineContainsRateValue(value))
        : hasHeaderLine && lineLooksLikeInlineRateRow(line);
      const units = usesColumns
        ? uniqStrings(columns.flatMap((value) => unitMatchesForLine(value)))
        : uniqStrings(unitMatchesForLine(line));
      const hasUnit = units.length > 0;
      const hasDescription = usesColumns
        ? columns.some((value) => looksLikeDescriptionSegment(value))
        : looksLikeDescriptionSegment(line);
      const isStructured =
        hasRateValue &&
        hasDescription &&
        (
          (usesColumns && (hasUnit || hasHeaderLine || titleHeadingHit != null)) ||
          (!usesColumns && hasHeaderLine)
        );

      if (!isStructured) return null;
      return {
        columns,
        numericPrice,
        hasUnit,
        units,
      };
    })
    .filter((row): row is { columns: string[]; numericPrice: boolean; hasUnit: boolean; units: string[] } => row != null);

  const columnRows = candidateRows.filter((row) => row.columns.length >= 3);
  const columnWidths = columnRows.map((row) => row.columns.length);
  const consistentColumns =
    columnWidths.length >= 2 &&
    Math.max(...columnWidths) - Math.min(...columnWidths) <= 1;
  const structuredRowCount = candidateRows.length;
  const numericPriceRowCount = candidateRows.filter((row) => row.numericPrice).length;
  const unitRowCount = candidateRows.filter((row) => row.hasUnit).length;
  const inferredRowCount = Math.max(structuredRowCount, inlineHeaderRows, inlineRateRows);
  const rowUnits = uniqStrings([
    ...candidateRows.flatMap((row) => row.units),
    ...inlineMatchUnits,
  ]);

  const qualifiesInlineRatePage =
    titleHeadingHit != null &&
    inlineRateRows >= 2;
  const qualifiesUnitRatePage =
    (structuredRowCount >= 2 || inlineRateRows >= 2) &&
    (numericPriceRowCount >= 1 || inlineRateRows >= 2) &&
    unitRowCount >= 1 &&
    (hasHeaderLine || titleHeadingHit != null || consistentColumns);
  const qualifiesStructuredPricePage =
    hasHeaderLine &&
    hasDescriptionHeader &&
    (structuredRowCount >= 2 || inlineHeaderRows >= 2) &&
    (numericPriceRowCount >= 2 || inlineHeaderRows >= 2) &&
    (unitRowCount >= 1 || hasSupportHeader || titleHeadingHit != null);
  const qualifiesContinuationPage =
    consistentColumns &&
    structuredRowCount >= 3 &&
    numericPriceRowCount >= 1 &&
    (unitRowCount >= 1 || hasSupportHeader);

  const qualifies =
    qualifiesInlineRatePage ||
    qualifiesUnitRatePage ||
    qualifiesStructuredPricePage ||
    qualifiesContinuationPage;

  let score = 0;
  if (titleHeadingHit) score += 4;
  if (hasHeaderLine) score += 3;
  if (consistentColumns) score += 2;
  score += Math.min(6, inferredRowCount);
  if (numericPriceRowCount >= 2) score += 2;
  if (unitRowCount >= 1) score += 1;
  if (inlineRateRows >= 2) score += 1;

  return {
    qualifies,
    score,
    labelCandidate: titleHeadingHit ?? headerLines[0]?.line ?? null,
    rateRows: inferredRowCount,
    units: rowUnits,
  };
}

function scoreRateBearingPage(pageText: string): {
  score: number;
  labelCandidate: string | null;
  rateRows: number;
  units: string[];
} {
  const reference = scorePricingReferencePage(pageText);
  const strict = scoreStrictRateSchedulePage(pageText);

  return {
    score: strict.qualifies ? Math.max(10, strict.score) : (reference.present ? reference.score : 0),
    labelCandidate: strict.labelCandidate ?? (reference.present ? reference.labelCandidate : null),
    rateRows: strict.qualifies ? strict.rateRows : 0,
    units: strict.qualifies ? strict.units : [],
  };
}

function detectFederalSignals(textLower: string): string[] {
  const signals: string[] = [];
  const pushIf = (id: string, cond: boolean) => { if (cond) signals.push(id); };
  pushIf('far', /\bfar\b|\bfederal acquisition regulation\b/.test(textLower));
  pushIf('2_cfr_200', /\b2\s*cfr\s*200\b|\buniform guidance\b/.test(textLower));
  pushIf('davis_bacon', /\bdavis[-\s]?bacon\b|\bprevailing wage\b/.test(textLower));
  pushIf('buy_america', /\bbuy america\b|\bbuild america\b/.test(textLower));
  pushIf('e_verify', /\be-verify\b|\beverify\b/.test(textLower));
  pushIf('eo_11246', /\b11246\b|\bequal opportunity\b/.test(textLower));
  return uniqStrings(signals);
}

export function buildEvidenceV1(params: {
  pageText: readonly PageTextEvidence[];
  documentTypeHint: string | null;
  /** Pdf.js / layout combined text (may differ from native per-page strings). Used only for term-range search. */
  layoutCombinedText?: string | null;
}): DocumentEvidenceV1 {
  const docType = (params.documentTypeHint ?? '').toLowerCase();
  const isContractLike = docType.includes('contract');

  const structured_fields: Record<string, unknown> = {};
  const section_signals: Record<string, unknown> = {};
  const claim_spans: ClaimEvidenceSpan[] = [];
  const claim_withholdings: ClaimWithholding[] = [];
  const monetary_expressions: MonetaryExpressionDiagnosticV1[] = [];

  if (isContractLike) {
    const contract = parseContractEvidenceV1({
      pages: params.pageText,
      layoutCombinedText: params.layoutCombinedText ?? null,
    });
    Object.assign(structured_fields, contract.structured_fields);
    Object.assign(section_signals, contract.section_signals);
    claim_spans.push(...contract.claim_spans);
    claim_withholdings.push(...contract.claim_withholdings);
    monetary_expressions.push(...contract.monetary_expressions);
    // Gate 3 section signals: located spans for true keyword signals, and
    // verified-negative claims for false ones (decided in SQL, P-A).
    const signalClaims = sectionSignalClaims(contract.section_signals, params.pageText);
    claim_spans.push(...signalClaims.spans);
    claim_withholdings.push(...signalClaims.withholdings);
  }

  return {
    parser_version: 'evidence_v1',
    page_text: [...params.pageText],
    structured_fields,
    section_signals,
    // Located-span claim proofs: additive, present only when one was proven.
    ...(claim_spans.length > 0 ? { claim_spans } : {}),
    ...(claim_withholdings.length > 0 ? { claim_withholdings } : {}),
    ...(monetary_expressions.length > 0 ? { monetary_expressions_v1: monetary_expressions } : {}),
  };
}

export function parseContractEvidenceV1(params: {
  pages: readonly PageTextEvidence[];
  layoutCombinedText?: string | null;
}): {
  structured_fields: ContractStructuredFieldsV1;
  section_signals: ContractSectionSignalsV1;
  claim_spans: ClaimSpan[];
  claim_withholdings: ClaimWithholding[];
  monetary_expressions: MonetaryExpressionDiagnosticV1[];
} {
  const pages = [...(params.pages ?? [])].sort((a, b) => a.page_number - b.page_number);
  const combined = normalizeWhitespace(pages.map((p) => p.text).join('\n\n'));
  const lower = safeLower(combined);

  // Parties: bias toward first 2 pages (cover page / signature / intro).
  const firstPages = pages.filter((p) => p.page_number <= 2).map((p) => p.text).join('\n\n');
  const firstNormalized = normalizeWhitespace(firstPages);
  const firstPartySearch = partySearchText(firstPages);
  const firstLower = safeLower(firstNormalized);
  // Party-name chains (project truth review ENG-2, 2026-12-04). One ordered
  // attempt list drives both the stored value and its claim proof: the first
  // attempt whose cleaned capture is a plausible party name wins. A capture
  // that is a clause fragment, an address or a quantity ("acting by and
  // through…", "to add lines…") is skipped, never stored; when nothing
  // qualifies the field stays null for a human to supply.
  const partyProofPages = pages.filter((p) => p.page_number <= 2);
  const partyIndexes = {
    ps: buildPartySearchIndex(partyProofPages, partySearchKeepFlags, firstPartySearch),
    fn: buildNormalizedIndex(partyProofPages),
    all: buildNormalizedIndex(pages),
  };
  const partyTexts = { ps: firstPartySearch, fn: firstNormalized, all: combined };
  type PartyVariant = keyof typeof partyTexts;
  type PartyAttempt =
    | { kind: 'single'; variant: PartyVariant; re: RegExp; explicit: boolean }
    | { kind: 'pair'; group: 1 | 2 };
  const openingVariant = (['ps', 'fn'] as const).find((v) =>
    new RegExp(OPENING_PARTY_PAIR_RE.source, OPENING_PARTY_PAIR_RE.flags.replace('g', '')).test(partyTexts[v])) ?? null;
  const attemptCandidate = (attempt: PartyAttempt): string | null => {
    if (attempt.kind === 'pair') {
      if (!openingVariant) return null;
      const pair = extractOpeningPartyPair(partyTexts[openingVariant]);
      return attempt.group === 1 ? pair?.owner ?? null : pair?.contractor ?? null;
    }
    return takeBestNameCandidate(firstGroup(partyTexts[attempt.variant], attempt.re));
  };
  const resolveParty = (attempts: readonly PartyAttempt[]): { value: string | null; attempt: PartyAttempt | null } => {
    for (const attempt of attempts) {
      const candidate = attemptCandidate(attempt);
      if (candidate !== null && isPlausiblePartyName(candidate)) return { value: candidate, attempt };
    }
    return { value: null, attempt: null };
  };
  const single = (variant: PartyVariant, re: RegExp, explicit = false): PartyAttempt =>
    ({ kind: 'single', variant, re, explicit });
  const contractorAttempts: PartyAttempt[] = [
    // Highest precision: explicit ("Contractor") definition, preferring the "and [Name]" side.
    single('ps', AND_DEFINED_CONTRACTOR_RE, true), single('ps', DEFINED_CONTRACTOR_RE, true),
    single('fn', AND_DEFINED_CONTRACTOR_RE, true), single('fn', DEFINED_CONTRACTOR_RE, true),
    single('all', AND_DEFINED_CONTRACTOR_RE, true), single('all', DEFINED_CONTRACTOR_RE, true),
    { kind: 'pair', group: 2 },
    single('ps', PARTY_CONTRACTOR_RE), single('ps', BETWEEN_RE),
    single('fn', PARTY_CONTRACTOR_RE), single('fn', BETWEEN_RE),
    single('all', PARTY_CONTRACTOR_RE),
  ];
  const ownerAttempts: PartyAttempt[] = [
    // The contracting authority the agreement defines by role ("County", "State", ...).
    single('ps', DEFINED_OWNER_RE, true), single('fn', DEFINED_OWNER_RE, true),
    { kind: 'pair', group: 1 },
    single('ps', PARTY_OWNER_RE), single('fn', PARTY_OWNER_RE), single('all', PARTY_OWNER_RE),
  ];
  const contractorPick = resolveParty(contractorAttempts);
  const ownerPick = resolveParty(ownerAttempts);
  const contractor = contractorPick.value;
  const owner = ownerPick.value;
  const contractorFromExplicitDefinition =
    contractorPick.attempt?.kind === 'single' && contractorPick.attempt.explicit;

  // Party-name claim proofs: replay the winning attempt over the indexed text.
  // A proof is kept only when the replay reaches the stored value and the
  // located raw capture reproduces it.
  const traceName = (variant: PartyVariant, re: RegExp, group: number, field: 'contractor_name' | 'owner_name') =>
    traceGroupSpan({
      index: partyIndexes[variant], text: partyTexts[variant], pages: variant === 'all' ? pages : partyProofPages,
      re, group, sourcePath: ['extraction', 'evidence_v1', 'structured_fields', field],
      rule: `evidence_v1.${field}@1`, transform: 'party_name',
    });
  const proveParty = (
    field: 'contractor_name' | 'owner_name',
    stored: string | null,
    attempt: PartyAttempt | null,
  ): ClaimSpan | null => {
    if (stored === null || attempt === null) return null;
    let traced: string | null;
    let span: ClaimSpan | null;
    if (attempt.kind === 'pair') {
      if (!openingVariant) return null;
      const hit = traceName(openingVariant, OPENING_PARTY_PAIR_RE, attempt.group, field);
      traced = takeBestNameCandidate(hit.raw);
      span = hit.span;
    } else {
      const hit = traceName(attempt.variant, attempt.re, 1, field);
      traced = takeBestNameCandidate(hit.value);
      span = hit.span;
    }
    if (traced !== stored || !span) return null;
    return applyClaimSpanTransform('party_name', span.quote.slice(span.capture_start, span.capture_end)) === stored
      ? span : null;
  };
  const contractorProof = proveParty('contractor_name', contractor, contractorPick.attempt);
  const ownerProof = proveParty('owner_name', owner, ownerPick.attempt);

  // Term range extraction (explicit ranges win; do not allow unrelated later dates to override once found).
  // Haystacks: native page text first, then optional pdf.js layout combined (often closer to on-screen reading order).
  const layoutNorm = params.layoutCombinedText ? normalizeWhitespace(params.layoutCombinedText) : '';
  const termHaystacks: Array<{ label: string; text: string }> = [
    { label: 'first_pages', text: firstNormalized },
    { label: 'all_pages', text: combined },
  ];
  if (layoutNorm.trim().length > 0 && !termHaystacks.some((h) => h.text === layoutNorm)) {
    termHaystacks.push({ label: 'layout_combined', text: layoutNorm });
  }
  const termRangeHit = findTermRangeInHaystacks(termHaystacks);
  const termRange = termRangeHit?.match ?? null;
  const explicitTermStartDate = termRange?.[1] ? (anyDateToIso(termRange[1]) ?? termRange[1].replace(/\s+/g, ' ').trim()) : null;
  const explicitTermEndDate = termRange?.[2] ? (anyDateToIso(termRange[2]) ?? termRange[2].replace(/\s+/g, ' ').trim()) : null;
  const termDebug = process.env.EIGHTFORGE_PDF_EXTRACT_DEBUG === '1' || process.env.EIGHTFORGE_OCR_DEBUG === '1';
  if (termDebug) {
    const dbgSource =
      termRangeHit?.sourceText ??
      (layoutNorm.trim().length > 0 ? layoutNorm : firstNormalized || combined);
    console.log('[pdf-extract][term-range]', {
      matched: Boolean(termRange),
      pattern: termRangeHit?.pattern ?? null,
      haystack: termRangeHit?.haystackLabel ?? null,
      raw_match: termRange?.[0] ?? null,
      raw_start: termRange?.[1] ?? null,
      raw_end: termRange?.[2] ?? null,
      normalized_start: explicitTermStartDate,
      normalized_end: explicitTermEndDate,
      text_window: termClauseDebugWindow(dbgSource, termRange?.[0]),
    });
  }

  // Normalize captured date value to collapse any mid-value newlines (e.g. "28th day of\nAugust").
  // Same chain and order as before. Attempts over the page text itself carry a
  // located-span proof; the party-search text is rewritten, so its hits do not.
  const firstProofPages = pages.filter((p) => p.page_number <= 2);
  const executedHit = firstOfWithClaimSpan(
    { sourcePath: ['extraction', 'evidence_v1', 'structured_fields', 'executed_date'],
      rule: 'evidence_v1.executed_date@1', transform: 'executed_date' },
    [
      { text: firstPartySearch, re: AGREEMENT_DATE_RE },
      { text: firstPartySearch, re: MADE_ENTERED_DATE_RE },
      { pages: firstProofPages, re: EXECUTED_DATE_RE },
      { pages: firstProofPages, re: ORDINAL_EXECUTED_DATE_RE },
      { pages: firstProofPages, re: AGREEMENT_DATE_RE },
      { pages: firstProofPages, re: MADE_ENTERED_DATE_RE },
      { pages, re: EXECUTED_DATE_RE },
      { pages, re: ORDINAL_EXECUTED_DATE_RE },
    ],
  );
  const rawExecutedDate = executedHit.value;
  const executed_date = rawExecutedDate
    ? (ordinalDayMonthYearToIso(rawExecutedDate) ?? rawExecutedDate.replace(/\s+/g, ' ').trim())
    : null;

  const effectiveHit = firstOfWithClaimSpan(
    { sourcePath: ['extraction', 'evidence_v1', 'structured_fields', 'term_start_date'],
      rule: 'evidence_v1.term_start_date.effective@1', transform: 'any_date' },
    [{ pages: firstProofPages, re: EFFECTIVE_DATE_ONLY_RE }, { pages, re: EFFECTIVE_DATE_ONLY_RE }],
  );
  const effectiveDateRaw = effectiveHit.value;
  const effective_date = effectiveDateRaw
    ? (anyDateToIso(effectiveDateRaw) ?? effectiveDateRaw.replace(/\s+/g, ' ').trim())
    : null;
  const relativeTermMatch = effective_date && termRange == null
    ? (
        RELATIVE_TERM_FROM_EFFECTIVE_RE.exec(firstNormalized) ??
        RELATIVE_TERM_FROM_EFFECTIVE_RE.exec(combined)
      )
    : null;
  const derivedTermEndDate =
    effective_date && relativeTermMatch
      ? addRelativeDurationToIsoDate(
          effective_date,
          parseSmallInt(relativeTermMatch[1], relativeTermMatch[2]) ?? 0,
          (relativeTermMatch[3]?.toLowerCase() as 'day' | 'month' | 'year') ?? 'day',
        )
      : null;
  const term_start_date = explicitTermStartDate ?? effective_date;
  const term_end_date = explicitTermEndDate ?? derivedTermEndDate;

  // Expiration: prefer explicit term end when present; otherwise fall back to explicit expiry language.
  const expirationHit = term_end_date === null
    ? firstOfWithClaimSpan(
      { sourcePath: ['extraction', 'evidence_v1', 'structured_fields', 'expiration_date'],
        rule: 'evidence_v1.expiration_date@1', transform: 'any_date' },
      [
        { pages, re: EXPIRATION_DATE_RE },
        ...(termRange == null ? [{ pages: firstProofPages, re: THROUGH_UNTIL_RE }] : []),
      ],
    )
    : { value: null, span: null };
  const expirationRaw = term_end_date ?? expirationHit.value ?? null;
  const expiration_date = expirationRaw
    ? (anyDateToIso(expirationRaw) ?? expirationRaw.replace(/\s+/g, ' ').trim())
    : null;

  // Same two searches as before (first pages, then all pages); the located
  // span of the winning match is recorded as the value's claim proof.
  // F-3: the whole monetary expression is read (magnitude, truncation,
  // currency, qualifiers, unit rates, conflicting ceilings). A proof is kept
  // only for an exact amount the `decimal` transform replays.
  const nteFirstScope = pages.filter((p) => p.page_number <= 2);
  const nteFirst = resolveNteAmount(nteFirstScope);
  const nteResult = nteFirst.matched ? nteFirst : resolveNteAmount(pages);
  const nte_amount = nteResult.value;
  const claim_spans: ClaimSpan[] = [];
  if (nte_amount !== null && nteResult.span) claim_spans.push(nteResult.span);
  // Each proof is recorded only when its hit is the value actually stored.
  if (executed_date !== null && executedHit.span) claim_spans.push(executedHit.span);
  if (explicitTermStartDate === null && effective_date !== null && effectiveHit.span) {
    claim_spans.push(effectiveHit.span);
  }
  if (term_end_date === null && expiration_date !== null && expirationHit.span) {
    claim_spans.push(expirationHit.span);
  }
  if (contractorProof) claim_spans.push(contractorProof);
  if (ownerProof) claim_spans.push(ownerProof);

  // Pricing / rate-bearing section detection (operational meaning, not literal label).
  const ratePages: Array<{ page: number; score: number; label: string | null; rateRows: number; units: string[] }> = [];
  let bestLabel: string | null = null;
  let bestLabelScore = -1;
  let totalRateRows = 0;
  const allUnits: string[] = [];

  for (const p of pages) {
    const r = scoreRateBearingPage(p.text);
    if (r.labelCandidate && r.score > bestLabelScore) {
      bestLabelScore = r.score;
      bestLabel = r.labelCandidate;
    }
    totalRateRows += r.rateRows;
    allUnits.push(...r.units);
    // Threshold chosen to avoid “Exhibit A” dependency while still requiring multiple signals.
    if (r.score >= 10) {
      ratePages.push({ page: p.page_number, score: r.score, label: r.labelCandidate, rateRows: r.rateRows, units: r.units });
    }
  }

  const rate_section_pages = ratePages
    .sort((a, b) => a.page - b.page)
    .map((r) => r.page);

  const time_and_materials_present =
    TIME_AND_MATERIALS_RE.test(firstLower) ||
    /\bt\s*&\s*m\b/.test(firstLower) ||
    /\bt&m\b/.test(firstLower) ||
    TIME_AND_MATERIALS_RE.test(lower) ||
    /\bt\s*&\s*m\b/.test(lower) ||
    /\bt&m\b/.test(lower);

  const unit_price_structure_present =
    rate_section_pages.length > 0 ||
    bestLabelScore >= 3 ||
    matchesAnyRegex(combined, RATE_PRICE_STRUCTURE_HEADER_SIGNAL_REGEXES);

  const fema_reference_present =
    /\bfema\b/.test(lower) ||
    /\bdr-\d{4}\b/i.test(combined) ||
    lower.includes('federal emergency management');

  const insurance_requirements_present =
    /\binsurance\b/.test(lower) ||
    /\bliability\b/.test(lower) ||
    /\bworkers\s+comp\b/.test(lower) ||
    /\bindemnif/.test(lower);

  const permit_or_tdec_reference_present =
    /\btdec\b/.test(lower) ||
    /\bpermit\b/.test(lower);

  const federal_clause_signals = detectFederalSignals(lower);

  const structured_fields: ContractStructuredFieldsV1 = {
    contractor_name: contractor,
    owner_name: owner,
    executed_date: executed_date ?? null,
    expiration_date: (term_end_date ?? expiration_date) ?? null,
    term_start_date: term_start_date ?? null,
    term_end_date: term_end_date ?? null,
    nte_amount,
    contractor_name_source: contractorFromExplicitDefinition ? 'explicit_definition' : (contractor ? 'heuristic' : null),
  };

  const section_signals: ContractSectionSignalsV1 = {
    rate_section_present: rate_section_pages.length > 0,
    rate_section_label: bestLabel,
    rate_section_pages,
    rate_items_detected: totalRateRows,
    rate_units_detected: uniqStrings(allUnits),
    time_and_materials_present,
    unit_price_structure_present,
    fema_reference_present,
    federal_clause_signals,
    insurance_requirements_present,
    permit_or_tdec_reference_present,
  };

  return {
    structured_fields, section_signals, claim_spans,
    claim_withholdings: nteResult.withholding ? [nteResult.withholding] : [],
    monetary_expressions: nteResult.diagnostics,
  };
}

const NTE_SOURCE_PATH = ['extraction', 'evidence_v1', 'structured_fields', 'nte_amount'] as const;
const NTE_RULE = 'evidence_v1.nte_amount@1';
const MAX_MONETARY_DIAGNOSTICS = 10;
const NTE_READ_OPTIONS = { withholdQualified: true, withholdUnitRate: true, strictCeiling: true } as const;

// Closure (M-03): TS mirror of the competing-ceiling classification in
// supabase/migrations/20261117250000_gate3_semantic_closure.sql
// (a2_nte_masked / a2_nte_long_pre / a2_nte_long_post /
// a2_nte_sentence_disqualified / a2_nte_other_subject and the conflict scan
// grammars). The database stays the authority; this only keeps the producer
// from withholding (or proposing) on a different classification.
// Built with the constructor: the `d` (match indices) flag is ES2022 syntax in a literal.
const NTE_CONFLICT_RE = new RegExp(String.raw`\b(?:not[\s-]+(?:to[\s-]+)?exceed|nte|maximum\s+(?:amount|contract|price|of)|capped\s+at|cap\s+of|(?:not|no)\s+(?:more|greater)\s+than|exceed|limited\s+to|limit\s+of|ceiling\s+of)\b[^$]{0,120}\$\s*([\d,]+(?:\.\d{1,2})?)`, 'gid');
const NTE_ABBREVIATION_RE = /\b(secs?|nos?|arts?|inc|co|corp|ltd|llc|st|mr|mrs|ms|dr|vs|ord|res|paras?|ch|vol|figs?|ex|exh|approx|etc|jr|sr|dept|govt|ave|blvd|rd|[A-Za-z])\./gi;
const NTE_DISQUALIFIER_RE = new RegExp(String.raw`\b(?:penalt[a-z]*|fines?|fined|punish[a-z]*|imprison[a-z]*|misdemeanor|felony|damages|liquidated`
  + String.raw`|deductibles?|insurance|coverage|liabilit[a-z]*|indemn[a-z]*|retainage|interest|bids?|bidding`
  + String.raw`|purchases?|procure[a-z]*|thresholds?|(?:change|task|work|purchase|delivery)\s+orders?`
  + String.raw`|travel|expenses?|mobiliz[a-z]*|subcontract[a-z]*|statut[a-z]*|ordinances?`
  + String.raw`|deposits?|bonds?|bonding|escrow|per\s+(?:day|diem|occurrence|claim|violation|incident|event))\b`, 'i');
const NTE_STATUTE_RE = /§|F\.\s?S\.|U\.\s?S\.\s?C/;
const NTE_INCLUSION_TAIL_RE = /\b(?:including|inclusive\s+of|includes|which\s+includes?)\b[\s\S]*$/i;
const NTE_SUBJECT_TERM_RE = new RegExp(String.raw`\b(?:compensat[a-z]*|pay|pays|paid|payable|payments?|fees?|prices?|pricing|sums?|amounts?`
  + String.raw`|costs?|values?|totals?|ceilings?|contract[a-z]*|agreements?|obligations?|budgets?|projects?|works?`
  + String.raw`|services?|invoic[a-z]*|bill[a-z]*|charges?|consideration|maximum|limits?|nte|engagements?|scope`
  + String.raw`|jobs?|orders?|expenditures?|spend[a-z]*|funds?|funding|money|monies|dollars?|reimburs[a-z]*`
  + String.raw`|contractors?|consultants?|vendors?|owners?|clients?|part(?:y|ies)|count(?:y|ies)|city|state`
  + String.raw`|departments?|agenc(?:y|ies)|compan(?:y|ies)|firms?)\b`, 'i');
const NTE_SUBJECT_STOPWORD_RE = new RegExp(String.raw`\b(?:the|a|an|this|that|these|those|it|its|they|them|their|such|said|which|who`
  + String.raw`|shall|will|may|must|can|could|would|should|is|are|be|been|being|was|were|has|have|had|do|does|did`
  + String.raw`|not|no|never|in|on|at|of|for|to|by|with|from|into|under|upon|any|all|each|every|event|case|time`
  + String.raw`|herein|hereunder|thereunder|hereof|then|also|only|however|so|than|as|if|other`
  + String.raw`|sec|secs|section|sections|art|arts|article|articles|para|paras|paragraph|paragraphs|clause|clauses`
  + String.raw`|exhibit|exh|schedule|appendix|attachment|item|nos?)\b`, 'gi');

function maskNteAbbreviations(text: string): string {
  return text.replace(NTE_ABBREVIATION_RE, (_m, word: string) => `${word}_`);
}

/** Start of the long sentence holding offset `at` (abbreviation periods masked). */
function nteLongSentenceStart(masked: string, at: number): number {
  const from = Math.max(0, at - 600);
  const window = masked.slice(from, at);
  let cut = 0;
  for (const m of window.matchAll(/[.!?;]\s+(?=[A-Z"'“‘(\[])|\n\s*\n/g)) cut = m.index! + m[0].length;
  return from + cut;
}

/** End (exclusive) of the long sentence after offset `at`. */
function nteLongSentenceEnd(masked: string, at: number): number {
  const rest = masked.slice(at);
  const m = /^([\s\S]{0,255}?)(?:[.!?;](?:\s+(?=[A-Z"'“‘(\[])|\s*$)|\n\s*\n|$)/.exec(rest);
  return at + (m ? m[1]!.length : Math.min(255, rest.length));
}

/** a2_nte_sentence_disqualified: the amount bounds something other than the compensation. */
function nteSentenceDisqualified(text: string, masked: string, keywordStart: number, capStart: number, capEnd: number): boolean {
  const from = Math.min(keywordStart, capStart);
  const post = text.slice(capEnd, nteLongSentenceEnd(masked, capEnd)).replace(NTE_INCLUSION_TAIL_RE, '');
  const sentence = text.slice(nteLongSentenceStart(masked, from), capEnd) + post;
  return NTE_DISQUALIFIER_RE.test(sentence) || NTE_STATUTE_RE.test(sentence);
}

/**
 * Owner decision (NTE authority, 2026-11-26): an amount the document only
 * proposes, requests or would set ("The City has proposed to increase the
 * not-to-exceed amount to $480,000") is not a current ceiling. It neither
 * becomes authoritative nor competes with the established amount. An
 * executed change in the same document ("is hereby increased to") still
 * competes.
 */
const NTE_PROSPECTIVE_CHANGE_RE = new RegExp(String.raw`\b(?:propos(?:ed|es|e|al|als)|request(?:ed|s)?|draft|would|contemplat(?:ed|es)`
  + String.raw`|(?:may|might|could)\s+(?:be\s+)?(?:increas|rais|amend|adjust|revis)[a-z]*`
  + String.raw`|(?:has|have)\s+not\s+(?:yet\s+)?been\s+(?:executed|approved|adopted|signed))\b`, 'i');
function nteProspectiveChange(text: string, masked: string, keywordStart: number, capEnd: number): boolean {
  const sentence = text.slice(nteLongSentenceStart(masked, keywordStart), nteLongSentenceEnd(masked, capEnd));
  return NTE_PROSPECTIVE_CHANGE_RE.test(sentence);
}

/** a2_nte_other_subject: the clause before the keyword names a non-compensation subject. */
function nteOtherSubject(masked: string, keywordStart: number): boolean {
  const window = masked.slice(Math.max(0, keywordStart - 300), keywordStart);
  let cut = 0;
  for (const m of window.matchAll(/[.!?;]\s|\n\s*\n|[,:(]|\b(?:and|but|or|whereas|while)\b/g)) cut = m.index! + m[0].length;
  const subject = window.slice(cut).replace(/_/g, ' ');
  if (/\b(?:optional|additional|ancillary)\s+services?\b/i.test(subject)) return true;
  return !NTE_SUBJECT_TERM_RE.test(subject) && /[A-Za-z]{2,}/.test(subject.replace(NTE_SUBJECT_STOPWORD_RE, ' '));
}

type NteHit = { matchStart: number; matchEnd: number; capStart: number; capEnd: number; reading: MonetaryExpressionReading };

/** The database conflict scan's grammars ("capped at", "limited to", ...), for comparison only. */
function conflictScanHits(text: string): NteHit[] {
  const out: NteHit[] = [];
  const re = new RegExp(NTE_CONFLICT_RE.source, NTE_CONFLICT_RE.flags);
  for (let m = re.exec(text) as (RegExpExecArray & { indices?: Array<[number, number] | undefined> }) | null;
    m; m = re.exec(text) as typeof m) {
    const range = m.indices?.[1];
    if (!range) continue;
    out.push({ matchStart: m.index, matchEnd: m.index + m[0].length, capStart: range[0], capEnd: range[1],
      reading: readMonetaryExpressionAt(text, range[0], range[1], { keywordStart: m.index, ...NTE_READ_OPTIONS }) });
  }
  return out;
}

/**
 * F-3: every NTE_RE match in scope, read as a whole monetary expression.
 * Unit rates and non-amounts are not ceilings. The first remaining match
 * decides; it must be complete, unqualified, and agree with every other
 * readable ceiling in scope, or the field is withheld (null).
 */
function resolveNteAmount(scopePages: readonly PageTextEvidence[]): {
  matched: boolean;
  value: number | null;
  span: ClaimSpan | null;
  withholding: ClaimWithholding | null;
  diagnostics: MonetaryExpressionDiagnosticV1[];
} {
  const index = buildNormalizedIndex(scopePages);
  const text = index?.text ?? normalizeEvidenceWhitespace(scopePages.map((p) => p.text).join('\n\n'));
  const re = new RegExp(NTE_RE.source, 'gid');
  const hits: Array<{ matchStart: number; matchEnd: number; capStart: number; capEnd: number;
    reading: MonetaryExpressionReading }> = [];
  for (let m = re.exec(text) as (RegExpExecArray & { indices?: Array<[number, number] | undefined> }) | null;
    m; m = re.exec(text) as typeof m) {
    const range = m.indices?.[1];
    if (!range) continue;
    hits.push({
      matchStart: m.index, matchEnd: m.index + m[0].length, capStart: range[0], capEnd: range[1],
      reading: readMonetaryExpressionAt(text, range[0], range[1], {
        keywordStart: m.index, withholdQualified: true, withholdUnitRate: true, strictCeiling: true,
      }),
    });
  }
  if (hits.length === 0) return { matched: false, value: null, span: null, withholding: null, diagnostics: [] };

  const diagnostic = (reading: MonetaryExpressionReading, reason = reading.reason): MonetaryExpressionDiagnosticV1 => ({
    source_path: [...NTE_SOURCE_PATH], rule: MONETARY_EXPRESSION_RULE, status: reason ? 'withheld' : reading.status,
    reason, expression: reading.expression, value: reason ? null : reading.value, magnitude: reading.magnitude,
    qualifiers: [...reading.qualifiers],
  });
  const diagnostics = hits
    .filter((hit) => hit.reading.status !== 'exact' || hit.reading.qualifiers.length > 0)
    .map((hit) => diagnostic(hit.reading));
  const ceilings = hits.filter((hit) => hit.reading.reason !== 'unit_rate' && hit.reading.reason !== 'not_monetary');
  const primary = ceilings[0] ?? null;
  const withheld = (extra: MonetaryExpressionDiagnosticV1[] = []) => ({
    matched: true, value: null, span: null,
    withholding: { source_path: NTE_SOURCE_PATH, reason: 'claim_value_incomplete' as const },
    diagnostics: [...diagnostics, ...extra].slice(0, MAX_MONETARY_DIAGNOSTICS),
  });
  if (!primary || primary.reading.status === 'withheld') return withheld();

  // Closure (M-03), mirroring 20261117250000: every competing ceiling in the
  // database's grammars is classified before comparison. An amount whose long
  // sentence bounds something else (penalty, bid, deposit, ...), or whose own
  // clause names another subject ("Equipment rental is capped at"), is not a
  // competing ceiling; every other readable amount must agree.
  const masked = maskNteAbbreviations(text);
  const competitors = [...ceilings, ...conflictScanHits(text)]
    .filter((hit) => hit === primary
      || (!nteSentenceDisqualified(text, masked, hit.matchStart, hit.capStart, hit.capEnd)
        && !nteOtherSubject(masked, hit.matchStart)
        && !nteProspectiveChange(text, masked, hit.matchStart, hit.capEnd)));
  const readable = new Set(competitors
    .filter((hit) => hit.reading.status !== 'withheld')
    .map((hit) => hit.reading.value));
  if (readable.size > 1) return withheld([diagnostic(primary.reading, 'conflicting_amounts')]);

  if (primary.reading.status === 'scaled') {
    return {
      matched: true, value: primary.reading.value, span: null,
      // The value is right but `decimal` cannot replay a magnitude: unverified.
      withholding: { source_path: NTE_SOURCE_PATH, reason: 'claim_derived_value_unsupported' },
      diagnostics: diagnostics.slice(0, MAX_MONETARY_DIAGNOSTICS),
    };
  }
  const span = index ? spanFromIndexedRange({
    index, pages: scopePages, matchStart: primary.matchStart, matchEnd: primary.matchEnd,
    capStart: primary.capStart, capEnd: primary.capEnd,
    sourcePath: NTE_SOURCE_PATH, rule: NTE_RULE, transform: 'decimal',
  }) : null;
  return {
    matched: true, value: primary.reading.value, span, withholding: null,
    diagnostics: diagnostics.slice(0, MAX_MONETARY_DIAGNOSTICS),
  };
}

