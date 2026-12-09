// lib/server/documentEvidencePipelineV1.ts
// Deterministic, inspectable evidence layer for contracts (v1).
// No AI. Pure functions. Designed to be persisted inside extraction blobs.

import {
  CONTRACT_WRITTEN_DATE_PATTERN,
  resolveContractDateFields,
  writtenDateToIso,
} from '@/lib/extraction/contractDateRoles';
import { contractPriceText } from '@/lib/extraction/contractProvisions';
import { CONTRACT_FAILURE_MODES } from '@/lib/extraction/failureModes/contractFailureModes';
import { isPlausiblePartyName, trimPartyCapture } from '@/lib/invoices/invoiceFieldIdentity';
import type { PhysicalPageCoordinate } from '@/lib/extraction/provenance/physicalPageCoordinate';

export type EvidenceSourceMethod = 'pdf_text' | 'ocr' | 'text';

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
  effective_date?: string | null;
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
};

function normalizeWhitespace(s: string): string {
  return s.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function safeLower(s: string): string {
  return s.toLowerCase();
}

function parseMoney(raw: string): number | null {
  const cleaned = raw.replace(/[$,\s]/g, '');
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : null;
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

function takeBestNameCandidate(raw: string | null): string | null {
  if (!raw) return null;
  const cleaned = trimPartyCapture(raw)
    .replace(/\s{2,}/g, ' ')
    .replace(/^the\s+/i, '')
    .replace(/[“”"]/g, '')
    .trim();
  if (cleaned.length < 3) return null;
  if (
    /\b(?:contract|vendor)\s+no\.?\b/i.test(cleaned) ||
    /^no\.?\s*[A-Za-z0-9-]+$/i.test(cleaned) ||
    /\b(?:acknowledg(?:ment)?|notary|subscribed and sworn|my commission expires|docusign envelope id)\b/i.test(cleaned)
  ) {
    return null;
  }
  // Avoid capturing long clause text; cap to a reasonable org name length.
  return cleaned.length > 120 ? cleaned.slice(0, 120).trim() : cleaned;
}

function partySearchText(text: string): string {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  let insideAcknowledgment = false;
  const kept: string[] = [];

  for (const line of lines) {
    if (/\b(?:acknowledg(?:ment)?|notary)\b/i.test(line)) {
      insideAcknowledgment = true;
      continue;
    }
    if (/\b(?:contract|vendor)\s+no\.?\b/i.test(line)) continue;
    if (
      insideAcknowledgment &&
      /^(?:state of\b(?!.*\bdepartment\b)|county of\b|subscribed and sworn\b|before me\b|my commission expires\b|\)\s*ss\b)/i.test(line)
    ) {
      continue;
    }
    kept.push(line);
  }

  return normalizeWhitespace(kept.join('\n'));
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

// Project truth review ENG-2 (preserved 479f7a6 / 3cc1a27): keywords match in
// any case, but a captured party name must begin with a real capital (a
// whole-pattern `i` flag let [A-Z] match "acting by and through…" or "to add
// lines…"). A bare owner/contractor label needs an explicit ':' or '='
// delimiter and stops before the next field's label;
// geographic words (county, city, town, authority, agency) and "company"/"firm"
// are no longer role cues, so a county option list never becomes the owner.
function ciLiteral(words: string): string {
  return words.trim().split(/\s+/)
    .map((word) => word.replace(/[a-z]/gi, (ch) => `[${ch.toUpperCase()}${ch.toLowerCase()}]`))
    .join('\\s+');
}
const PARTY_OWNER_RE = new RegExp(
  `\\b(?:${ciLiteral('owner')}|${ciLiteral('client')})\\b\\s*[:=]\\s*([A-Z0-9][A-Za-z0-9 &.,'():=-]{2,120})`, 'm');
const PARTY_CONTRACTOR_RE = new RegExp(
  `\\b(?:${ciLiteral('contractor')}|${ciLiteral('vendor')}|${ciLiteral('consultant')})\\b\\s*[:=]\\s*([A-Z0-9][A-Za-z0-9 &.,'():=-]{2,120})`, 'm');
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
const REPRESENTED_OWNER_RE = /\b(?:this\s+(?:contract|agreement)\s+is\s+between|by\s+and\s+between)\s+(?:the\s+)?([\p{L}\d][\p{L}\d &.'’-]{2,110}),?\s+acting\s+by\s+and\s+through\b[^()\n]{1,180}\(\s*(?:the\s+)?["“']?(?:State|Owner|Client|County|City|Authority|Commission|Department)["”']?\s*\)/iu;
const BETWEEN_RE = new RegExp(
  `\\b(?:${ciLiteral('by and between')}|${ciLiteral('contract between')})\\b[\\s\\S]{0,200}?\\b${ciLiteral('and')}\\b\\s+([A-Z0-9][A-Za-z0-9 &.,'():=-]{2,120})`);
const NTE_RE = /\b(?:not[\s\-]+(?:to[\s\-]+)?exceed|nte|maximum\s+(?:amount|contract|price))\b[\s\S]{0,120}?\$\s*([\d,]+(?:\.\d{1,2})?)/i;

// ENG-2: case-insensitive keywords, case-sensitive name captures.
const OPENING_PARTY_PAIR_RE = new RegExp(
  `\\b${ciLiteral('between')}\\b[\\s\\S]{0,40}?(?:${ciLiteral('the')}\\s+)?([A-Z][A-Za-z0-9 &.,'()-]{2,160}?)\\s+\\b${ciLiteral('and')}\\b\\s+([A-Z][A-Za-z0-9 &.,'()-]{2,160}?)`
  + `(?=[.;]|\\s+(?:${ciLiteral('agreement date')}|${ciLiteral('effective date')}|${ciLiteral('hereinafter')}\\b|${ciLiteral('for')}\\b)|$)`,
);
function extractOpeningPartyPair(text: string): { owner: string | null; contractor: string | null } | null {
  const match = OPENING_PARTY_PAIR_RE.exec(text);
  if (!match) return null;
  return {
    owner: takeBestNameCandidate(match[1] ?? null),
    contractor: takeBestNameCandidate(match[2] ?? null),
  };
}

const TERM_RANGE_RE = new RegExp(
  `\\b(?:term(?:\\s+of\\s+(?:this|the)\\s+(?:contract|agreement))?|(?:this|the)\\s+(?:contract|agreement))\\s+`
  + `(?:(?:shall\\s+)?(?:be|run|remain\\s+in\\s+effect)\\s+)?(?:from|beginning|effective\\s+from|between)\\s+`
  + `(?:(?:the\\s+)?date\\s+of\\s+(?:the\\s+)?)?(${CONTRACT_WRITTEN_DATE_PATTERN})\\s*,?\\s*`
  + `(?:to|through|thru|until|and)\\s+(${CONTRACT_WRITTEN_DATE_PATTERN})`,
  'gi',
);

function readExplicitTermRanges(text: string): { start: string; end: string }[] {
  const ranges = new Map<string, { start: string; end: string }>();
  for (const match of text.matchAll(TERM_RANGE_RE)) {
    const start = writtenDateToIso(match[1]);
    const end = writtenDateToIso(match[2]);
    if (start && end && start <= end) ranges.set(`${start}/${end}`, { start, end });
  }
  return [...ranges.values()];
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

function scoreRateBearingPage(sourceText: string): {
  qualifies: boolean;
  score: number;
  labelCandidate: string | null;
  rateRows: number;
  units: string[];
} {
  const pageText = contractPriceText(sourceText);
  const reference = scorePricingReferencePage(pageText);
  const strict = scoreStrictRateSchedulePage(pageText);
  const candidate = strict.labelCandidate ?? (reference.present ? reference.labelCandidate : null);
  const labelCandidate = candidate && sourceText.includes(candidate) ? candidate : null;
  return {
    qualifies: strict.qualifies,
    score: strict.qualifies ? Math.max(10, strict.score) : (reference.present ? reference.score : 0),
    labelCandidate,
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

  if (isContractLike) {
    const contract = parseContractEvidenceV1({
      pages: params.pageText,
      layoutCombinedText: params.layoutCombinedText ?? null,
    });
    Object.assign(structured_fields, contract.structured_fields);
    Object.assign(section_signals, contract.section_signals);
  }

  return {
    parser_version: 'evidence_v1',
    page_text: [...params.pageText],
    structured_fields,
    section_signals,
  };
}

export function parseContractEvidenceV1(params: {
  pages: readonly PageTextEvidence[];
  layoutCombinedText?: string | null;
}): {
  structured_fields: ContractStructuredFieldsV1;
  section_signals: ContractSectionSignalsV1;
} {
  const pages = [...(params.pages ?? [])].sort((a, b) => a.page_number - b.page_number);
  const combined = normalizeWhitespace(pages.map((p) => p.text).join('\n\n'));
  const lower = safeLower(combined);

  // Parties: bias toward first 2 pages (cover page / signature / intro).
  const firstPages = pages.filter((p) => p.page_number <= 2).map((p) => p.text).join('\n\n');
  const firstNormalized = normalizeWhitespace(firstPages);
  const firstPartySearch = partySearchText(firstPages);
  const firstLower = safeLower(firstNormalized);
  // Party chains (project truth review ENG-2). One ordered attempt list per
  // role: the first attempt whose cleaned capture is a plausible party name
  // wins. A capture that is a clause fragment, an address, a quantity or a
  // form label ("acting by and through…", "to add lines…", "Description") is
  // passed over, never stored; when nothing qualifies the field stays null for
  // a human to supply.
  type PartyAttempt = { explicit: boolean; read: () => string | null };
  const openingPair =
    extractOpeningPartyPair(firstPartySearch) ??
    extractOpeningPartyPair(firstNormalized);
  const read = (text: string, re: RegExp, explicit = false): PartyAttempt =>
    ({ explicit, read: () => takeBestNameCandidate(firstGroup(text, re)) });
  const resolveParty = (attempts: readonly PartyAttempt[]): { value: string | null; explicit: boolean } => {
    for (const attempt of attempts) {
      const candidate = attempt.read();
      if (candidate !== null && isPlausiblePartyName(candidate)) return { value: candidate, explicit: attempt.explicit };
    }
    return { value: null, explicit: false };
  };
  const contractorPick = resolveParty([
    // Highest precision: explicit ("Contractor") definition, preferring the "and [Name]" side.
    read(firstPartySearch, AND_DEFINED_CONTRACTOR_RE, true), read(firstPartySearch, DEFINED_CONTRACTOR_RE, true),
    read(firstNormalized, AND_DEFINED_CONTRACTOR_RE, true), read(firstNormalized, DEFINED_CONTRACTOR_RE, true),
    read(combined, AND_DEFINED_CONTRACTOR_RE, true), read(combined, DEFINED_CONTRACTOR_RE, true),
    { explicit: false, read: () => openingPair?.contractor ?? null },
    read(firstPartySearch, PARTY_CONTRACTOR_RE), read(firstPartySearch, BETWEEN_RE),
    read(firstNormalized, PARTY_CONTRACTOR_RE), read(firstNormalized, BETWEEN_RE),
    read(combined, PARTY_CONTRACTOR_RE),
  ]);
  const ownerPick = resolveParty([
    // The contracting authority the agreement defines by role ("County", "State", ...).
    read(firstPartySearch, REPRESENTED_OWNER_RE, true), read(firstNormalized, REPRESENTED_OWNER_RE, true),
    read(firstPartySearch, DEFINED_OWNER_RE, true), read(firstNormalized, DEFINED_OWNER_RE, true),
    { explicit: false, read: () => openingPair?.owner ?? null },
    read(firstPartySearch, PARTY_OWNER_RE), read(firstNormalized, PARTY_OWNER_RE), read(combined, PARTY_OWNER_RE),
  ]);
  const contractor = contractorPick.value;
  const owner = ownerPick.value;

  // Native page text takes precedence. Layout is a fallback for a term
  // clause missing from the native extraction.
  const nativeTermRanges = readExplicitTermRanges(combined);
  const termRanges = nativeTermRanges.length > 0
    ? nativeTermRanges
    : readExplicitTermRanges(params.layoutCombinedText ?? '');
  const termRange = termRanges.length === 1 ? termRanges[0] : null;
  const dates = resolveContractDateFields(combined);
  const executed = dates.contract_date;
  const executed_date = executed
    ? (/\bday\s+of\b/i.test(executed.value) ? executed.iso : executed.value.replace(/\s+/g, ' '))
    : null;
  const effectiveObserved = dates.roles.some((hit) => hit.role === 'effective');
  const expirationObserved = dates.roles.some((hit) => hit.role === 'expiration');
  const term_start_date = effectiveObserved ? dates.effective_date?.iso ?? null : termRange?.start ?? null;
  const resolvedExpiry = dates.expiration_date?.iso ?? null;
  const term_end_date = termRange?.end ?? null;
  const expiration_date = expirationObserved
    ? term_end_date == null || term_end_date === resolvedExpiry ? resolvedExpiry : null
    : term_end_date;

  const nteRaw =
    firstGroup(firstNormalized, NTE_RE) ??
    firstGroup(combined, NTE_RE);
  const nte_amount = nteRaw ? parseMoney(nteRaw) : null;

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
    if (r.qualifies) {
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
    matchesAnyRegex(contractPriceText(combined), RATE_PRICE_STRUCTURE_HEADER_SIGNAL_REGEXES);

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
    expiration_date,
    effective_date: dates.effective_date?.iso ?? null,
    term_start_date: term_start_date ?? null,
    term_end_date: term_end_date ?? null,
    nte_amount,
    contractor_name_source: contractor && contractorPick.explicit ? 'explicit_definition' : (contractor ? 'heuristic' : null),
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

  return { structured_fields, section_signals };
}

