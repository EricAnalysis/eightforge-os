// lib/server/documentExtraction.ts
// Server-side document extraction: text decoding, PDF text extraction, and fallbacks.

import { join as joinPath } from 'node:path';
import {
  observeExtractionRuntimeIdentity,
  primeExtractionRuntimeFingerprints,
  type ExtractionRuntimeIdentity,
} from '@/lib/server/extractionRuntimeIdentity';
import type {
  TypedExtraction,
  ContractExtraction,
  InvoiceExtraction,
  ReportExtraction,
  RateTableEntry,
  Finding,
} from '@/lib/types/extractionSchemas';
import { extractInvoiceTypedFields } from '@/lib/invoices/invoiceParser';
import {
  buildEvidenceV1,
  type DocumentEvidenceV1,
  type PageTextEvidence,
  type EvidenceSourceMethod,
} from '@/lib/server/documentEvidencePipelineV1';
import {
  applyClaimSpanTransform,
  buildCollapsedPageIndex,
  listSpanFromElements,
  spanFromIndexedRange,
  type ClaimEvidenceSpan,
  type ClaimSpan,
} from '@/lib/extraction/claimEvidence/claimSpans';
import { cleanContractPartyName, isPlausiblePartyName } from '@/lib/extraction/claimEvidence/partyNames';
import {
  findContractTermObservations,
  resolveContractDateFields,
  storedDateRoles,
  storedTermObservations,
} from '@/lib/extraction/contractDateRoles';
import { findContractIdentifierConflicts } from '@/lib/extraction/contractIdentifiers';
import { findBoundedProvision, isWageContext } from '@/lib/extraction/contractProvisions';
import { invoiceTypedFieldClaimSpans } from '@/lib/extraction/claimEvidence/invoiceClaimSpans';
import type { EvidenceObject, ExtractionGap } from '@/lib/extraction/types';
import {
  classifyDocumentFamily,
} from '@/lib/ai/instructor/classifyDocumentFamily';
import {
  maybeAssistTypedExtraction,
} from '@/lib/ai/instructor/extractionAssist';
import type {
  InstructorAssistSnapshot,
  InstructorClassificationSnapshot,
} from '@/lib/ai/instructor/types';
import {
  loadPdfLayout,
  buildPdfTextExtraction,
  computeLayoutPlainCombinedText,
} from '@/lib/extraction/pdf/extractText';
import {
  mergeOcrFallbackLayout,
  type OcrGeometryPage,
  type OcrGeometryWord,
  type OcrLayoutDiagnostics,
} from '@/lib/extraction/pdf/ocrGeometryLayout';
import { buildPdfTableExtraction, type PdfTable } from '@/lib/extraction/pdf/extractTables';
import {
  buildPagePricedScheduleReconstruction,
  type ConfirmedRateObservation,
} from '@/lib/extraction/pdf/pagePricedScheduleReconstruction';
import type { RecoveryCandidateV2 } from '@/lib/extraction/recovery/recoveryCandidateV2';
import {
  admittedRecoveryV2GenerationTypes,
  readRecoveryOperationalConfig,
} from '@/lib/extraction/recovery/recoveryOperationalPolicy';
import {
  buildPdfLayoutObservationsLayer,
  buildPdfTableObservationsLayer,
  type PdfLayoutObservationsLayer,
  type PdfTableObservationsLayer,
} from '@/lib/extraction/pdf/layoutObservationEvidence';
import type { PdfLayoutObservationIdentityContext } from '@/lib/extraction/pdf/layoutObservationIdentity';
import {
  PAGE_EXTRACTION_COVERAGE_VERSION,
  coverageAllowsRecovery,
  evaluatePageExtractionCoverage,
  finalizePageExtractionCoverage,
  finalizePageExtractionCoverageForDecode,
  omittedPageCoverage,
  selectPagesForOcr,
  type PageExtractionCoverage,
  type PageExtractionCoverageLayer,
} from '@/lib/extraction/pdf/pageExtractionCoverage';
import {
  classifyDecodeFailures,
  inspectPageImageDecoding,
  type InspectablePdfPage,
  type RenderDecodeInspection,
} from '@/lib/extraction/pdf/renderDecodeInspection';
import { buildPdfFormExtraction } from '@/lib/extraction/pdf/extractForms';
import { buildEvidenceMap as buildPdfEvidenceMap } from '@/lib/extraction/pdf/buildEvidenceMap';
import { buildElementEvidence } from '@/lib/extraction/pdf/buildElementEvidence';
import { mapUnstructuredElements } from '@/lib/extraction/pdf/mapUnstructuredElements';
import { partitionWithUnstructured } from '@/lib/extraction/pdf/partitionWithUnstructured';
import type { ParsedElementsV1 } from '@/lib/extraction/pdf/types';
import { parseWorkbook } from '@/lib/extraction/xlsx/parseWorkbook';
import { detectSheets } from '@/lib/extraction/xlsx/detectSheets';
import { normalizeTicketExport } from '@/lib/extraction/xlsx/normalizeTicketExport';
import { normalizeTransactionData } from '@/lib/extraction/xlsx/normalizeTransactionData';
import { buildSpreadsheetEvidence } from '@/lib/extraction/xlsx/buildSpreadsheetEvidence';
import {
  countUnsafeTextControls,
  stripUnsafeTextControls,
} from '@/lib/extraction/textSanitization';
import { hashCanonical, sha256Hex } from '@/lib/extraction/domain/hash';
import { isEmailDocument, parseEmlMessage, EMAIL_PARSER } from '@/lib/extraction/email/emlMessage';
import { buildEmailObservations } from '@/lib/extraction/email/emailObservations';
import {
  attachLocatedOcrObservations,
  type LocatedOcrObservationSidecar,
} from '@/lib/extraction/ocrObservationSidecar';
import { opaqueIds } from '@/lib/extraction/domain/opaqueIds';
import {
  conflictingPhysicalPageCoordinate,
  physicalPageFromExtractorIteration,
  unresolvedPhysicalPageCoordinate,
  type PhysicalPageCoordinate,
} from '@/lib/extraction/provenance/physicalPageCoordinate';
import type { ProvenanceCaptureState } from '@/lib/extraction/provenance/provenanceCaptureState';
import {
  scheduleGenericContentExtraction,
  type GenericRegion,
} from '@/lib/extraction/domain/genericContentScheduling';
import { extractWordDocumentText, wordDocumentFormat } from '@/lib/extraction/word/wordDocumentText';

const TEXT_EXTENSIONS = new Set([
  'txt',
  'json',
  'csv',
  'md',
  'html',
  'htm',
  'xml',
]);
const TEXT_MIMES = new Set([
  'text/plain',
  'application/json',
  'text/csv',
  'text/markdown',
  'text/html',
  'application/xml',
  'text/xml',
]);
const SPREADSHEET_EXTENSIONS = new Set(['xlsx', 'xlsm', 'xls']);
const SPREADSHEET_MIMES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/vnd.ms-excel.sheet.macroenabled.12',
]);

const MAX_PREVIEW_CHARS = 12000;
const MAX_MENTIONS = 15;

// Keyword lists for heuristic field extraction (case-insensitive match)
const RATE_KEYWORDS = [
  'rate', 'price', 'per ton', 'per cubic yard', 'per mile', 'hourly',
  'unit price', 'tipping fee', 'haul rate',
];
const MATERIAL_KEYWORDS = [
  'debris', 'vegetative', 'c&d', 'ash', 'stump', 'soil', 'sand', 'mulch',
  'metal', 'hazardous', 'white goods',
];
const SCOPE_KEYWORDS = [
  'scope', 'collection', 'removal', 'hauling', 'reduction', 'monitoring',
  'disposal', 'pickup', 'loading',
];
const COMPLIANCE_KEYWORDS = [
  'termination', 'remedies', 'equal opportunity', 'breach', 'compliance',
  'fema', 'eligibility', 'ineligible',
];

// ── Typed extraction patterns ────────────────────────────────────────────────

// Contract patterns
// Project truth review ENG-2 (2026-12-04): keyword text is matched without
// regard to case, but a captured party name must start with a real capital.
// With a whole-pattern `i` flag the capture's [A-Z] also matched lowercase, so
// "acting by and through the duly authorized Executive Director…" or
// "Contractor to add lines…" became the vendor. Bare labels now need an
// explicit ':' or '=' delimiter, and "company"/"firm" are no longer labels.
function ciLiteral(words: string): string {
  return words.trim().split(/\s+/)
    .map((word) => word.replace(/[a-z]/gi, (ch) => `[${ch.toUpperCase()}${ch.toLowerCase()}]`))
    .join('\\s+');
}
const PARTY_QUOTE = `["'“”‘’]`;
const DEFINED_CONTRACTOR_SUFFIX =
  `\\s*,?\\s*\\(\\s*(?:${ciLiteral('hereinafter')}\\s+(?:${ciLiteral('referred to as')}\\s+)?)?(?:${ciLiteral('the')}\\s+)?`
  + `${PARTY_QUOTE}?(?:Contractor|CONTRACTOR)${PARTY_QUOTE}?\\s*\\)`;
const VENDOR_NAME_RE = new RegExp(
  `(?:${ciLiteral('contractor')}|${ciLiteral('vendor')}|${ciLiteral('consultant')})\\s*[:=]\\s*([A-Z][A-Za-z0-9 &.,'-]{2,60})`, 'g');
// Contract party language varies a lot across PDF generators.
// Keep these deterministic + keyword-scoped (no OCR; no broad “named entity” logic).
const CONTRACT_PARTY_CAPTURE = `([A-Z][A-Za-z0-9 &.,'-]{2,120})`;
const PARTY_AND_LINK = `\\b${ciLiteral('and')}\\b[\\s|,:;()"'\\-]*`;
const CONTRACT_PARTY_PATTERNS = [
  // The executing party the agreement itself defines as "Contractor".
  new RegExp(`\\b${ciLiteral('between')}\\b[\\s\\S]{0,260}?\\b${ciLiteral('and')}\\s+([A-Z][A-Za-z0-9 &.,'\\-]{2,160}?)${DEFINED_CONTRACTOR_SUFFIX}`),
  new RegExp(`\\b([A-Z][A-Za-z0-9 &.,'\\-]{2,160}?)${DEFINED_CONTRACTOR_SUFFIX}`),
  new RegExp(`${ciLiteral('entered into by and between')}[\\s\\S]{0,250}?${PARTY_AND_LINK}${CONTRACT_PARTY_CAPTURE}`),
  new RegExp(`${ciLiteral('by and between')}[\\s\\S]{0,250}?${PARTY_AND_LINK}${CONTRACT_PARTY_CAPTURE}`),
  new RegExp(`${ciLiteral('agreement between')}[\\s\\S]{0,250}?${PARTY_AND_LINK}${CONTRACT_PARTY_CAPTURE}`),
  new RegExp(`${ciLiteral('contract between')}[\\s\\S]{0,250}?${PARTY_AND_LINK}${CONTRACT_PARTY_CAPTURE}`),
];
const CONTRACTOR_LABEL_RE = new RegExp(`${ciLiteral('contractor')}\\s*[:=]\\s*([A-Z][A-Za-z0-9 &.,'-]{2,80})`, 'g');
const DATE_RE = /(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4})/gi;
const RATE_AMOUNT_RE = /\$\s?([\d,]+(?:\.\d{1,2})?)\s*(?:per|\/)\s*(ton|cubic yard|cy|mile|hour|load|each)/gi;
// ENG-3: requirement phrases before generic words, so a distribution list or
// a surety mention in a withholding clause does not open the excerpt.
const INSURANCE_KEYWORDS = [
  'insurance requirements', 'required insurance', 'commercial general liability', 'certificate of insurance',
  'general liability', 'workers compensation', "workers' compensation", 'insurance', 'indemnification',
];
const BONDING_KEYWORDS = ['performance and payment bond', 'performance bond', 'payment bond', 'bonding', 'bond'];
const TERMINATION_CLAUSE_KEYWORDS = ['termination for convenience', 'termination for cause', 'right to terminate', 'termination clause'];
const TIPPING_FEE_RE = /(?:tipping\s+fee|disposal\s+fee|landfill\s+fee)\s*[:=]?\s*\$?\s*([\d,]+(?:\.\d{1,2})?)/gi;
const HAULING_RATE_RE = /(?:haul(?:ing)?\s+rate|transport(?:ation)?\s+rate)\s*[:=]?\s*\$?\s*([\d,]+(?:\.\d{1,2})?)/gi;

// Report patterns
const REPORT_TYPE_KEYWORDS = ['daily report', 'weekly report', 'monthly report', 'final report', 'compliance report', 'progress report', 'monitoring report', 'status report'];
const COMPLIANCE_STATUS_KEYWORDS_REPORT = ['compliant', 'non-compliant', 'non compliant', 'partial compliance', 'in compliance', 'out of compliance'];
const FINDING_RE = /(?:finding|observation|issue|deficiency|violation)\s*(?:#?\d+)?\s*[:=\-]\s*(.{10,200})/gi;
const REPORTING_PERIOD_RE = /(?:reporting\s+period|period\s+(?:of|from)|date\s+range)\s*[:=]?\s*(.{5,80})/gi;
const AUTHOR_RE = /(?:prepared\s+by|author|inspector|monitor)\s*[:=]?\s*([A-Z][A-Za-z .,'-]{2,50})/gi;

import { prepareCustomerHeaderMappingAssignments, type CustomerHeaderMappingContext } from '@/lib/customerAdaptation/headerMappingConsumption';

export type DocumentMetadata = {
  id: string;
  title: string | null;
  name: string;
  document_type: string | null;
  storage_path: string;
  /** Persisted operator guidance; controls inspection priority, never extracted truth. */
  rate_schedule_page_hints?: readonly number[];
  rate_schedule_page_ranges?: readonly Readonly<{ start: number; end: number }>[] | null;
  rate_schedule_included?: 'yes' | 'no' | 'unsure' | null;
  rate_schedule_guidance_state?: 'absent' | 'loaded' | 'malformed' | 'unavailable';
};

export type ExtractionProvenanceContext = {
  readonly sourceArtifactId: string;
  readonly sourceDocumentId: string;
};

/**
 * Rate observations a human confirmed, already resolved by the server-side
 * confirmation resolver before extraction begins.
 *
 * Extraction never queries for these itself: the pipeline resolves them once,
 * from the exact accepted or modified reviews, and hands the closed set in.
 * A browser can request that a document be reprocessed; it can never say which
 * observations are confirmed.
 */
export type ExtractionRecoveryContext = {
  readonly confirmedRateObservations: readonly ConfirmedRateObservation[];
  readonly confirmedRecoveryCandidates?: readonly RecoveryCandidateV2[];
  readonly confirmedHeaderSelections?: readonly Readonly<{ candidate: RecoveryCandidateV2; reviewId: string }>[];
};

export type ExtractionPayload = {
  status: string;
  source: string;
  summary: string;
  document_id: string;
  document_title: string;
  analyzed_at: string;
  file: {
    name: string;
    path: string;
    mime_type: string | null;
    size_bytes: number | null;
  };
  extraction: {
    mode: ExtractionMode;
    runtime_identity_v1?: ExtractionRuntimeIdentity;
    text_preview: string | null;
    detected_document_type: string | null;
    evidence_v1?: ReturnType<typeof buildEvidenceV1>;
    content_layers_v1?: Record<string, unknown>;
    parsed_elements_v1?: ParsedElementsV1;
    ai_assist_v1?: InstructorAssistSnapshot;
    metadata?: Record<string, unknown>;
    physical_page_provenance_v1?: {
      /**
       * Declared capture outcome. Required: readers must never infer provenance
       * disposition from the absence of this container or this field.
       */
      readonly capture_state: ProvenanceCaptureState;
      readonly source_artifact_id: string | null;
      readonly total_physical_pages: number | null;
      readonly pages: readonly PhysicalPageCoordinate[];
    };
  };
  fields: {
    detected_document_type: string | null;
    file_name: string;
    title: string | null;
    rate_mentions?: string[];
    material_mentions?: string[];
    scope_mentions?: string[];
    compliance_mentions?: string[];
    detected_keywords?: string[];
    typed_fields?: TypedExtraction | null;
  };
};

type ExtractionMode =
  | 'text'
  | 'word'
  | 'email'
  | 'pdf_text'
  | 'pdf_fallback'
  | 'ocr_recovery'
  | 'spreadsheet'
  | 'binary_fallback';

type PdfExtractionMode = 'pdf_text' | 'pdf_fallback' | 'ocr_recovery';

const MAX_EVIDENCE_PAGES = 200;

function getExtension(fileName: string): string {
  const last = fileName.split('.').pop();
  return last ? last.toLowerCase() : '';
}

function isTextLike(fileName: string, mimeType: string | null): boolean {
  const ext = getExtension(fileName);
  if (TEXT_EXTENSIONS.has(ext)) return true;
  if (mimeType && TEXT_MIMES.has(mimeType.toLowerCase())) return true;
  return false;
}

function isPdf(fileName: string, mimeType: string | null): boolean {
  const ext = getExtension(fileName);
  if (ext === 'pdf') return true;
  if (mimeType && mimeType.toLowerCase() === 'application/pdf') return true;
  return false;
}

function isSpreadsheet(fileName: string, mimeType: string | null): boolean {
  const ext = getExtension(fileName);
  if (SPREADSHEET_EXTENSIONS.has(ext)) return true;
  if (mimeType && SPREADSHEET_MIMES.has(mimeType.toLowerCase())) return true;
  return false;
}

/**
 * Evidence text for a text-like document: the whole decoded file up to a hard
 * bound, with an honest coverage record. The 12k preview above stays the input
 * of the legacy derived fields; evidence is no longer silently cut to it.
 */
const MAX_TEXT_EVIDENCE_CHARS = 1_000_000;

export type DocumentTextCoverage = Readonly<{
  parser: 'utf8_text_v1' | 'word_extractor_v1' | typeof EMAIL_PARSER;
  source_method: 'text' | 'word' | 'email';
  page_count: 1;
  /** Unicode code points of evidence_v1.page_text[0].text. */
  characters: number;
  complete: boolean;
  gaps: readonly string[];
}>;

function decodeTextEvidence(bytes: ArrayBuffer): { text: string; coverage: DocumentTextCoverage } | null {
  try {
    const raw = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    // jsonb cannot hold U+0000: removed, and recorded, so the text is not claimed to be the file.
    const decoded = raw.replace(/\u0000/g, '');
    const truncated = decoded.length > MAX_TEXT_EVIDENCE_CHARS;
    const text = truncated ? decoded.slice(0, MAX_TEXT_EVIDENCE_CHARS) : decoded;
    const gaps = [
      ...(truncated ? ['text_truncated'] : []),
      ...(decoded.length !== raw.length ? ['text_nul_removed'] : []),
      // U+FFFD: the decoder replaced bytes it could not read; the text is not the file.
      ...(decoded.includes('\uFFFD') ? ['text_decoding_lossy'] : []),
      ...(/[A-Za-z]{2}/.test(text) ? [] : ['text_empty']),
    ];
    return { text, coverage: { parser: 'utf8_text_v1', source_method: 'text', page_count: 1,
      characters: [...text].length, complete: gaps.length === 0, gaps } };
  } catch {
    return null;
  }
}

function decodeTextPreview(bytes: ArrayBuffer): string | null {
  try {
    const decoder = new TextDecoder('utf-8', { fatal: false });
    const full = decoder.decode(bytes);
    return full.length > MAX_PREVIEW_CHARS
      ? full.slice(0, MAX_PREVIEW_CHARS)
      : full;
  } catch {
    return null;
  }
}

function normalizeWhitespace(s: string): string {
  return stripUnsafeTextControls(s).trim().replace(/\s+/g, ' ').trim();
}

function normalizePageLikeText(s: string): string {
  return stripUnsafeTextControls(s)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cloneArrayBuffer(bytes: ArrayBuffer): ArrayBuffer {
  return bytes.slice(0);
}

function getLocalTesseractLangPath(): string {
  return joinPath(
    process.cwd(),
    'node_modules',
    '@tesseract.js-data',
    'eng',
    '4.0.0',
  );
}

function isMostlyWhitespace(s: string): boolean {
  // Assumes `s` is already a string; treat empty as weak/whitespace.
  const trimmed = s.trim();
  if (!trimmed) return true;
  // If fewer than ~10% of characters are non-whitespace after trimming, treat as weak.
  const nonWs = trimmed.replace(/\s/g, '').length;
  return nonWs / Math.max(1, trimmed.length) < 0.1;
}

function countReadableWords(text: string | null): number {
  if (!text) return 0;
  const matches = text.match(/[A-Za-z0-9][A-Za-z0-9'/-]*/g);
  return matches?.length ?? 0;
}

const SHORT_VALID_TEXT_MIN_CHARS = 120;
const SHORT_VALID_TEXT_MIN_WORDS = 24;

function isWeakExtractedText(text: string | null): boolean {
  if (text == null) return true;
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (isMostlyWhitespace(trimmed)) return true;
  if (trimmed.length < 500) {
    const wordCount = countReadableWords(trimmed);
    if (trimmed.length >= SHORT_VALID_TEXT_MIN_CHARS && wordCount >= SHORT_VALID_TEXT_MIN_WORDS) {
      return false;
    }
    return true;
  }
  return false;
}

/** Below pdf-parse “weak” threshold but still meaningful when native/layout text exists. */
const MEANINGFUL_LAYOUT_PLAIN_MIN_CHARS = 200;
const MEANINGFUL_LAYOUT_PLAIN_MIN_WORDS = 24;
const MEANINGFUL_NATIVE_TOTAL_MIN_CHARS = 200;
const MEANINGFUL_NATIVE_TOTAL_MIN_WORDS = 24;
const MEANINGFUL_NATIVE_PAGE_MIN_CHARS = 80;
const MEANINGFUL_NATIVE_PAGE_MIN_WORDS = 12;

/**
 * True when the PDF has extractable meaning: structured plain-text blocks from pdf.js layout,
 * enough layout-derived plain text, or enough native page text. Used to block OCR/pdf_fallback
 * when pdf-parse alone looks weak.
 */
function hasMeaningfulPdfTextSignals(params: {
  hasStructuredPlainBlocks: boolean;
  layoutPlainCombinedText: string;
  nativePageTexts: string[] | null;
}): boolean {
  if (params.hasStructuredPlainBlocks) return true;
  if (params.layoutPlainCombinedText.length >= MEANINGFUL_LAYOUT_PLAIN_MIN_CHARS) return true;
  if (countReadableWords(params.layoutPlainCombinedText) >= MEANINGFUL_LAYOUT_PLAIN_MIN_WORDS) return true;
  const pages = params.nativePageTexts ?? [];
  const total = pages.reduce((sum, t) => sum + (t?.length ?? 0), 0);
  if (total >= MEANINGFUL_NATIVE_TOTAL_MIN_CHARS) return true;
  const totalWords = pages.reduce((sum, t) => sum + countReadableWords(t), 0);
  if (totalWords >= MEANINGFUL_NATIVE_TOTAL_MIN_WORDS) return true;
  const maxPage = pages.reduce((max, t) => Math.max(max, t?.length ?? 0), 0);
  if (maxPage >= MEANINGFUL_NATIVE_PAGE_MIN_CHARS) return true;
  const maxPageWords = pages.reduce((max, t) => Math.max(max, countReadableWords(t)), 0);
  if (maxPageWords >= MEANINGFUL_NATIVE_PAGE_MIN_WORDS) return true;
  return false;
}

function countPdfLayoutLinesByKind(
  layout: Awaited<ReturnType<typeof loadPdfLayout>>,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const page of layout.pages) {
    for (const line of page.lines) {
      counts[line.kind] = (counts[line.kind] ?? 0) + 1;
    }
  }
  return counts;
}

/**
 * Splits normalized text into sentence- or line-like chunks for heuristic search.
 */
function splitIntoChunks(text: string): string[] {
  const normalized = normalizeWhitespace(text);
  const chunks = normalized
    .split(/\n|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 10);
  return [...new Set(chunks)];
}

function chunkContainsAnyKeyword(chunkLower: string, keywords: readonly string[]): boolean {
  return keywords.some((kw) => chunkLower.includes(kw.toLowerCase()));
}

/**
 * Finds unique chunks that contain any of the given keywords, limited to maxItems.
 */
function findMentions(
  chunks: string[],
  keywords: readonly string[],
  maxItems: number
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const chunk of chunks) {
    if (out.length >= maxItems) break;
    const lower = chunk.toLowerCase();
    if (!chunkContainsAnyKeyword(lower, keywords)) continue;
    const key = normalizeWhitespace(chunk).slice(0, 200);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalizeWhitespace(chunk).slice(0, 500));
  }
  return out;
}

export type DerivedFields = {
  rate_mentions: string[];
  material_mentions: string[];
  scope_mentions: string[];
  compliance_mentions: string[];
  detected_keywords: string[];
};

/**
 * First-pass heuristic extraction from extracted text. No AI; regex and keyword lists only.
 */
function deriveHeuristicFields(text: string): DerivedFields {
  const normalized = normalizeWhitespace(text);
  if (normalized.length === 0) {
    return {
      rate_mentions: [],
      material_mentions: [],
      scope_mentions: [],
      compliance_mentions: [],
      detected_keywords: [],
    };
  }
  const chunks = splitIntoChunks(normalized);
  const rate_mentions = findMentions(chunks, RATE_KEYWORDS, MAX_MENTIONS);
  const material_mentions = findMentions(chunks, MATERIAL_KEYWORDS, MAX_MENTIONS);
  const scope_mentions = findMentions(chunks, SCOPE_KEYWORDS, MAX_MENTIONS);
  const compliance_mentions = findMentions(chunks, COMPLIANCE_KEYWORDS, MAX_MENTIONS);

  const keywordSet = new Set<string>();
  const textLower = normalized.toLowerCase();
  [...RATE_KEYWORDS, ...MATERIAL_KEYWORDS, ...SCOPE_KEYWORDS, ...COMPLIANCE_KEYWORDS].forEach(
    (kw) => {
      if (textLower.includes(kw.toLowerCase())) keywordSet.add(kw);
    }
  );
  const detected_keywords = [...keywordSet].slice(0, MAX_MENTIONS);

  return {
    rate_mentions,
    material_mentions,
    scope_mentions,
    compliance_mentions,
    detected_keywords,
  };
}

// ── Typed extraction functions ────────────────────────────────────────────────

function firstMatch(text: string, re: RegExp, group = 1): string | null {
  const copy = new RegExp(re.source, re.flags);
  const m = copy.exec(text);
  return m?.[group]?.trim() ?? null;
}

/** The party attempts in order; the claim-proof replay walks the same list. */
const CONTRACT_PARTY_ATTEMPTS: readonly RegExp[] = [...CONTRACT_PARTY_PATTERNS, CONTRACTOR_LABEL_RE, VENDOR_NAME_RE];

/**
 * The first attempt whose cleaned capture is a plausible party name (ENG-2).
 * A clause fragment, price row, route, address or jurisdiction list is passed
 * over; when none qualifies the vendor stays unknown.
 */
function extractContractPartyName(text: string): string | null {
  for (const pattern of CONTRACT_PARTY_ATTEMPTS) {
    const candidate = cleanContractPartyName(firstMatch(text, pattern));
    if (isPlausiblePartyName(candidate)) return candidate;
  }
  return null;
}

/** Whitespace-collapsed text: the form the located-span replay indexes. */
function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** RATE_AMOUNT_RE matches that are prices, not labor-standard wage figures (ENG-7). */
function contractRateMatches(text: string): RegExpExecArray[] {
  const rateRe = new RegExp(RATE_AMOUNT_RE.source, RATE_AMOUNT_RE.flags);
  const out: RegExpExecArray[] = [];
  let rm: RegExpExecArray | null;
  while ((rm = rateRe.exec(text)) !== null && out.length < 15) {
    if (isWageContext(text, rm.index, rm.index + rm[0].length)) continue;
    out.push(rm);
  }
  return out;
}

function allMatches(text: string, re: RegExp, group = 1, max = 15): string[] {
  const copy = new RegExp(re.source, re.flags);
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = copy.exec(text)) !== null && out.length < max) {
    const val = m[group]?.trim();
    if (val) out.push(val);
  }
  return out;
}

function textIncludesAny(textLower: string, keywords: string[]): boolean {
  return keywords.some((kw) => textLower.includes(kw.toLowerCase()));
}

function firstKeywordMention(textLower: string, keywords: string[]): string | null {
  for (const kw of keywords) {
    if (textLower.includes(kw.toLowerCase())) return kw;
  }
  return null;
}

function parseAmount(raw: string): number | null {
  const cleaned = raw.replace(/,/g, '');
  const num = parseFloat(cleaned);
  return isNaN(num) ? null : num;
}

/** Typed contract fields from the document text (exported for focused tests). */
export function extractContractFields(text: string): ContractExtraction {
  const lower = text.toLowerCase();

  // Vendor name
  const vendor_name = extractContractPartyName(text);

  // Dates (ENG-1): each field only from a date the source labels with that
  // role. Position is never a role; letting, award, amendment and reference
  // dates are kept as observations and never fill a contract date.
  const flat = collapseWhitespace(text);
  const dateFields = resolveContractDateFields(flat);
  const contract_date = dateFields.contract_date?.value ?? null;
  const effective_date = dateFields.effective_date?.value ?? null;
  const expiration_date = dateFields.expiration_date?.value ?? null;

  // Termination clause (ENG-3): the bounded provision, not a fixed-width slice.
  const terminationRange = findBoundedProvision(flat, TERMINATION_CLAUSE_KEYWORDS);
  const termination_clause = terminationRange ? flat.slice(terminationRange.start, terminationRange.end) : null;

  // Rate table
  const rate_table: RateTableEntry[] = [];
  for (const rm of contractRateMatches(text)) {
    const amount = parseAmount(rm[1]);
    const unit = rm[2]?.toLowerCase() ?? null;
    rate_table.push({
      material_type: null,
      unit: unit ? `per ${unit}` : null,
      rate_amount: amount,
      rate_raw: rm[0].trim(),
    });
  }

  // Material types from MATERIAL_KEYWORDS
  const material_types: string[] = [];
  for (const kw of MATERIAL_KEYWORDS) {
    if (lower.includes(kw.toLowerCase()) && !material_types.includes(kw)) {
      material_types.push(kw);
    }
  }

  // Hauling rates & tipping fees
  const hauling_rates = allMatches(text, HAULING_RATE_RE, 0, 10);
  const tipping_fees = allMatches(text, TIPPING_FEE_RE, 0, 10);

  // FEMA reference
  const fema_reference = textIncludesAny(lower, ['fema', 'federal emergency management']);

  // Insurance & bonding (ENG-3): the bounded provision a requirement keyword opens.
  const insuranceRange = findBoundedProvision(flat, INSURANCE_KEYWORDS);
  const insurance_requirements = insuranceRange ? flat.slice(insuranceRange.start, insuranceRange.end) : null;
  const bondingRange = findBoundedProvision(flat, BONDING_KEYWORDS);
  const bonding_requirements = bondingRange ? flat.slice(bondingRange.start, bondingRange.end) : null;

  return {
    schema_type: 'contract',
    vendor_name,
    contract_date,
    effective_date,
    expiration_date,
    termination_clause,
    rate_table,
    material_types,
    hauling_rates,
    tipping_fees,
    fema_reference,
    insurance_requirements,
    bonding_requirements,
    date_roles: storedDateRoles(dateFields.roles),
    term_observations: storedTermObservations(findContractTermObservations(flat)),
    // Item 8: identifiers the document states with conflicting values, as written; never resolved here.
    identifier_conflicts: findContractIdentifierConflicts(flat),
  };
}

function extractInvoiceFields(
  text: string,
  contentLayers?: Record<string, unknown> | null,
): InvoiceExtraction {
  return extractInvoiceTypedFields({
    text,
    contentLayers: (contentLayers ?? null) as Record<string, unknown> | null,
  });
}

function extractReportFields(text: string): ReportExtraction {
  const lower = text.toLowerCase();

  // Report type
  const report_type = firstKeywordMention(lower, REPORT_TYPE_KEYWORDS);

  // Reporting period
  const reporting_period = firstMatch(text, REPORTING_PERIOD_RE);

  // Author
  const author = firstMatch(text, AUTHOR_RE);

  // Date
  const date = firstMatch(text, DATE_RE);

  // Compliance status
  let compliance_status: string | null = null;
  for (const kw of COMPLIANCE_STATUS_KEYWORDS_REPORT) {
    if (lower.includes(kw.toLowerCase())) {
      compliance_status = kw.includes('non') ? 'non_compliant'
        : kw.includes('partial') ? 'partial'
        : 'compliant';
      break;
    }
  }

  // Findings
  const findings: Finding[] = [];
  const findingTexts = allMatches(text, FINDING_RE, 1, 20);
  for (const ft of findingTexts) {
    const ftLower = ft.toLowerCase();
    const severity: Finding['severity'] =
      textIncludesAny(ftLower, ['critical', 'severe', 'violation', 'major']) ? 'critical'
      : textIncludesAny(ftLower, ['warning', 'caution', 'minor', 'deficiency']) ? 'warning'
      : 'info';
    findings.push({ finding_text: ft.slice(0, 200), severity });
  }

  return {
    schema_type: 'report',
    report_type,
    reporting_period,
    findings,
    metrics: null,
    compliance_status,
    author,
    date,
  };
}

function deriveTypedFields(
  documentType: string | null,
  text: string,
  contentLayers?: Record<string, unknown> | null,
): TypedExtraction | null {
  if (!text || text.length === 0) return null;
  switch (documentType) {
    case 'contract': return extractContractFields(text);
    case 'invoice':  return extractInvoiceFields(text, contentLayers);
    case 'report':   return extractReportFields(text);
    default:         return null;
  }
}

type TracedMatch = { value: string; matchStart: number; matchEnd: number; capStart: number; capEnd: number };

/** allMatches / firstMatch semantics over an indexed text, keeping match and trimmed-capture ranges. */
function traceMatches(text: string, re: RegExp, group: number, max: number): Array<TracedMatch | null> {
  const flags = re.flags.includes('d') ? re.flags : `${re.flags}d`;
  const copy = new RegExp(re.source, flags);
  const out: Array<TracedMatch | null> = [];
  let m: (RegExpExecArray & { indices?: Array<[number, number] | undefined> }) | null;
  while ((m = copy.exec(text) as typeof m) !== null && out.filter(Boolean).length < max) {
    const raw = m[group];
    const value = raw?.trim();
    const range = m.indices?.[group];
    if (value && raw && range) {
      out.push({
        value, matchStart: m.index, matchEnd: m.index + m[0].length,
        capStart: range[0] + (raw.length - raw.trimStart().length),
        capEnd: range[1] - (raw.length - raw.trimEnd().length),
      });
    } else if (value === '' || value === undefined) {
      out.push(null);
    }
    if (!copy.global) break;
  }
  return out;
}

/**
 * Located-span proofs for typed fields (ADR-CLAIM-PROOF). The typed rules ran
 * over the extracted text; this re-runs the same rules over the combined page
 * text (combinePageTextEvidence form, indexed back to page offsets) and keeps a
 * proof only when the traced value equals the stored typed value. Stored
 * values are never changed; a disagreement simply leaves the field unproven.
 */
export function attachTypedFieldClaimSpans(payload: ExtractionPayload): void {
  const typed = payload.fields.typed_fields as Record<string, unknown> | null | undefined;
  const evidence = payload.extraction.evidence_v1 as DocumentEvidenceV1 | undefined;
  if (!typed || typeof typed !== 'object' || !evidence || !Array.isArray(evidence.page_text)) return;
  const pages = evidence.page_text;
  if (typed.schema_type === 'invoice') {
    // Invoice fields: label-bound proofs per located page, and a precise
    // withholding for every field that cannot be proven (invoiceClaimSpans.ts).
    const proof = invoiceTypedFieldClaimSpans(typed, pages);
    if (proof.spans.length > 0) evidence.claim_spans = [...(evidence.claim_spans ?? []), ...proof.spans];
    if (proof.withholdings.length > 0) {
      evidence.claim_withholdings = [...(evidence.claim_withholdings ?? []), ...proof.withholdings];
    }
    return;
  }
  const index = buildCollapsedPageIndex(pages, combinePageTextEvidence([...pages]));
  if (!index) return;
  const text = index.text;
  const spans: ClaimEvidenceSpan[] = [];
  const locate = (key: string, hit: TracedMatch, rule: string, transform: 'verbatim' | 'contract_party_name') =>
    spanFromIndexedRange({
      index, pages, matchStart: hit.matchStart, matchEnd: hit.matchEnd, capStart: hit.capStart, capEnd: hit.capEnd,
      sourcePath: ['fields', 'typed_fields', key], rule, transform,
    });
  // vendor_name: the extractor's party patterns, then the contractor and vendor
  // labels, each first match cleaned by cleanContractPartyName. Proved only when
  // a located match cleans to exactly the stored value.
  const proveVendorName = () => {
    if (typeof typed.vendor_name !== 'string') return;
    for (const [ordinal, re] of CONTRACT_PARTY_ATTEMPTS.entries()) {
      const hit = traceMatches(text, re, 1, 1)[0];
      if (!hit || cleanContractPartyName(hit.value) !== typed.vendor_name) continue;
      const span = locate('vendor_name', hit, `typed.contract.vendor_name.pattern_${ordinal + 1}@1`, 'contract_party_name');
      if (span && applyClaimSpanTransform('contract_party_name', span.quote.slice(span.capture_start, span.capture_end))
        === typed.vendor_name) {
        spans.push(span);
      }
      return;
    }
  };
  // A joined list (hauling_rates, tipping_fees): every whole match, in order,
  // located; the normalizer joins them with ', '. Proved only when the located
  // matches are exactly the stored list.
  const proveList = (key: string, re: RegExp, rule: string) => {
    const values = typed[key];
    if (!Array.isArray(values) || values.length === 0 || !values.every((v) => typeof v === 'string')) return;
    const hits = traceMatches(text, re, 0, 10).filter((h): h is TracedMatch => h !== null);
    if (hits.length !== values.length || hits.some((h, i) => h.value !== values[i])) return;
    const elements: ClaimSpan[] = [];
    for (const [i, hit] of hits.entries()) {
      const span = locate(key, hit, rule, 'verbatim');
      if (!span || applyClaimSpanTransform('verbatim', span.quote.slice(span.capture_start, span.capture_end)) !== values[i]) return;
      elements.push(span);
    }
    const list = listSpanFromElements({ sourcePath: ['fields', 'typed_fields', key], rule, elements });
    if (list) spans.push(list);
  };
  const prove = (key: string, hit: TracedMatch | null | undefined, rule: string) => {
    if (!hit || typeof typed[key] !== 'string' || typed[key] !== hit.value) return;
    const span = spanFromIndexedRange({
      index, pages, matchStart: hit.matchStart, matchEnd: hit.matchEnd, capStart: hit.capStart, capEnd: hit.capEnd,
      sourcePath: ['fields', 'typed_fields', key], rule, transform: 'verbatim',
    });
    if (span && applyClaimSpanTransform('verbatim', span.quote.slice(span.capture_start, span.capture_end)) === typed[key]) {
      spans.push(span);
    }
  };
  // ENG-3: the same bounded provision the extractor stored.
  const proveProvision = (key: string, keywords: readonly string[], rule: string) => {
    const range = findBoundedProvision(text, keywords);
    if (!range) return;
    prove(key, {
      value: text.slice(range.start, range.end),
      matchStart: range.start, matchEnd: range.end, capStart: range.start, capEnd: range.end,
    }, rule);
  };
  if (typed.schema_type === 'contract') {
    // ENG-1: the labeled date for each role; the located match includes the
    // label, so the verifier reads the role from the quote itself.
    const dateFields = resolveContractDateFields(text);
    prove('contract_date', dateFields.contract_date, 'typed.contract.contract_date.role@2');
    prove('effective_date', dateFields.effective_date, 'typed.contract.effective_date.role@2');
    prove('expiration_date', dateFields.expiration_date, 'typed.contract.expiration_date.role@2');
    proveProvision('termination_clause', TERMINATION_CLAUSE_KEYWORDS, 'typed.contract.termination_clause@2');
    proveProvision('insurance_requirements', INSURANCE_KEYWORDS, 'typed.contract.insurance_requirements@2');
    proveProvision('bonding_requirements', BONDING_KEYWORDS, 'typed.contract.bonding_requirements@2');
    proveVendorName();
    proveList('hauling_rates', HAULING_RATE_RE, 'typed.contract.hauling_rates@1');
    proveList('tipping_fees', TIPPING_FEE_RE, 'typed.contract.tipping_fees@1');
  } else if (typed.schema_type === 'report') {
    prove('reporting_period', traceMatches(text, REPORTING_PERIOD_RE, 1, 1)[0], 'typed.report.reporting_period@1');
    prove('author', traceMatches(text, AUTHOR_RE, 1, 1)[0], 'typed.report.author@1');
    prove('date', traceMatches(text, DATE_RE, 1, 1)[0], 'typed.report.date@1');
  }
  if (spans.length > 0) {
    evidence.claim_spans = [...(evidence.claim_spans ?? []), ...spans];
  }
}

// ── Apply derived fields ─────────────────────────────────────────────────────

function applyDerivedFields(
  payload: ExtractionPayload,
  fullText: string
): void {
  const derived = deriveHeuristicFields(fullText);
  payload.fields.rate_mentions = derived.rate_mentions;
  payload.fields.material_mentions = derived.material_mentions;
  payload.fields.scope_mentions = derived.scope_mentions;
  payload.fields.compliance_mentions = derived.compliance_mentions;
  payload.fields.detected_keywords = derived.detected_keywords;

  // Typed extraction based on document_type
  const docType = payload.fields.detected_document_type ?? null;
  payload.fields.typed_fields = deriveTypedFields(
    docType,
    fullText,
    (payload.extraction.content_layers_v1 as Record<string, unknown> | undefined) ?? null,
  );
}

/**
 * Extracts text from PDF bytes using pdf-parse. Returns null on failure or empty result.
 *
 * Uses 'pdf-parse/lib/pdf-parse.js' directly to bypass index.js, which contains a
 * module.parent debug guard that fires when loaded via createRequire in ESM contexts
 * and tries to synchronously read a test file from CWD — causing an ENOENT throw.
 */
async function extractPdfText(bytes: ArrayBuffer): Promise<string | null> {
  try {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    const pdf = require('pdf-parse/lib/pdf-parse.js') as
      | ((buffer: Buffer) => Promise<{ text?: string }>)
      | undefined;
    if (typeof pdf !== 'function') {
      if (process.env.EIGHTFORGE_OCR_DEBUG === '1') {
        console.warn('[extractPdfText] pdf-parse/lib/pdf-parse.js did not resolve to a function');
      }
      return null;
    }
    const buffer = Buffer.from(bytes);
    const result = await pdf(buffer);
    const raw = result?.text;
    if (typeof raw !== 'string') return null;
    const strippedControlCount = countUnsafeTextControls(raw);
    if (
      strippedControlCount > 0 &&
      (process.env.EIGHTFORGE_PDF_EXTRACT_DEBUG === '1' || process.env.EIGHTFORGE_OCR_DEBUG === '1')
    ) {
      console.log('[pdf-extract][sanitize-pdf-parse]', {
        mode: 'full',
        stripped_control_count: strippedControlCount,
      });
    }
    const text = normalizeWhitespace(raw);
    return text.length > 0 ? text : null;
  } catch (err) {
    console.error(
      '[pdf-extract][extractPdfText] pdf-parse threw',
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

async function extractPdfPageTextNative(bytes: ArrayBuffer): Promise<string[] | null> {
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const data = new Uint8Array(bytes);
    const pdfDoc = await pdfjs.getDocument({ data }).promise;
    const numPages = Math.min(pdfDoc.numPages, MAX_EVIDENCE_PAGES);
    const pages: string[] = [];
    const sanitizedPages = new Map<number, number>();

    for (let pageNum = 1; pageNum <= numPages; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const tc = await page.getTextContent();
      const items = (tc.items ?? []) as Array<{ str?: string; transform?: number[] }>;
      // Best-effort “line” reconstruction using y-coordinates from transforms.
      // This keeps the layer deterministic + lightweight without requiring layout OCR.
      const rows = items
        .map((it) => {
          const rawText = it.str ?? '';
          const strippedControlCount = countUnsafeTextControls(rawText);
          const sanitizedText = stripUnsafeTextControls(rawText).trim();
          if (strippedControlCount > 0) {
            sanitizedPages.set(
              pageNum,
              (sanitizedPages.get(pageNum) ?? 0) + strippedControlCount,
            );
          }
          return {
            str: sanitizedText,
            x: Array.isArray(it.transform) ? (it.transform[4] ?? 0) : 0,
            y: Array.isArray(it.transform) ? (it.transform[5] ?? 0) : 0,
          };
        })
        .filter((it) => it.str.length > 0);

      rows.sort((a, b) => (b.y - a.y) || (a.x - b.x));

      const lineBuckets: Array<{ y: number; parts: Array<{ x: number; str: string }> }> = [];
      const Y_TOL = 2; // points
      for (const r of rows) {
        const bucket = lineBuckets.find((b) => Math.abs(b.y - r.y) <= Y_TOL);
        if (bucket) {
          bucket.parts.push({ x: r.x, str: r.str });
        } else {
          lineBuckets.push({ y: r.y, parts: [{ x: r.x, str: r.str }] });
        }
      }

      // Re-sort buckets by y (top to bottom), then x inside.
      lineBuckets.sort((a, b) => b.y - a.y);
      const lines = lineBuckets.map((b) => {
        b.parts.sort((p1, p2) => p1.x - p2.x);
        return b.parts.map((p) => p.str).join(' ').trim();
      });

      const text = lines.join('\n').trim();
      pages.push(text);
    }

    if (
      sanitizedPages.size > 0 &&
      (process.env.EIGHTFORGE_PDF_EXTRACT_DEBUG === '1' || process.env.EIGHTFORGE_OCR_DEBUG === '1')
    ) {
      console.log('[pdf-extract][sanitize-native-page-text]', {
        sanitized_page_count: sanitizedPages.size,
        pages: Array.from(sanitizedPages.entries()).map(([page_number, stripped_control_count]) => ({
          page_number,
          stripped_control_count,
        })),
      });
    }

    // If everything is empty, treat as null.
    const totalLen = pages.reduce((sum, t) => sum + (t?.length ?? 0), 0);
    return totalLen > 0 ? pages : null;
  } catch (error) {
    console.error('[pdf-extract][extractPdfPageTextNative] pdfjs page text failed', error);
    return null;
  }
}

async function extractPdfTextWithOptions(
  bytes: ArrayBuffer,
  opts: { maxPages?: number },
): Promise<string | null> {
  try {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    // Use the lib entry directly — same reason as extractPdfText above.
    const pdf = require('pdf-parse/lib/pdf-parse.js') as
      | ((buffer: Buffer, options?: Record<string, unknown>) => Promise<{ text?: string }>)
      | undefined;
    if (typeof pdf !== 'function') return null;
    const buffer = Buffer.from(bytes);
    const pdfOpts: Record<string, unknown> = {};
    if (typeof opts.maxPages === 'number' && opts.maxPages > 0) {
      // pdf-parse supports `max` (max number of pages).
      pdfOpts.max = opts.maxPages;
    }
    const result = await pdf(buffer, pdfOpts);
    const raw = result?.text;
    if (typeof raw !== 'string') return null;
    const strippedControlCount = countUnsafeTextControls(raw);
    if (
      strippedControlCount > 0 &&
      (process.env.EIGHTFORGE_PDF_EXTRACT_DEBUG === '1' || process.env.EIGHTFORGE_OCR_DEBUG === '1')
    ) {
      console.log('[pdf-extract][sanitize-pdf-parse]', {
        mode: 'partial',
        stripped_control_count: strippedControlCount,
        max_pages: opts.maxPages ?? null,
      });
    }
    const text = normalizeWhitespace(raw);
    return text.length > 0 ? text : null;
  } catch (err) {
    console.error(
      '[pdf-extract][extractPdfTextWithOptions] pdf-parse threw',
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

function combinePageTextEvidence(
  pages: PageTextEvidence[] | null,
): string | null {
  if (!pages || pages.length === 0) return null;
  const combined = normalizeWhitespace(
    pages
      .map((page) => page.text)
      .filter((text): text is string => typeof text === 'string' && text.trim().length > 0)
      .join('\n\n'),
  );
  return combined.length > 0 ? combined : null;
}

function mergeOcrGeometryPages(
  existing: OcrGeometryPage[],
  incoming: OcrGeometryPage[],
): OcrGeometryPage[] {
  const byPage = new Map<number, OcrGeometryPage>();
  for (const page of existing) byPage.set(page.page_number, page);
  for (const page of incoming) byPage.set(page.page_number, page);
  return Array.from(byPage.values()).sort((left, right) => left.page_number - right.page_number);
}

/**
 * Minimal OCR recovery for weak contract-like PDFs.
 * Runs whole-page OCR only after the existing weak PDF gate has fired so
 * downstream normalization can keep using the shared text/evidence path.
 */
export type PdfOcrExtractionFailure = Readonly<{
  kind: 'ocr_execution_failed' | 'ocr_input_or_render_unavailable';
  detail: string;
}>;

export type PdfOcrExtractionResult = {
  pages: PageTextEvidence[] | null;
  geometryPages: OcrGeometryPage[];
  pagesAttempted: number;
  confidenceAvg: number | null;
  totalPhysicalPages: number | null;
  /** Additive diagnostic only; existing production callers retain their fail-closed behavior. */
  failure: PdfOcrExtractionFailure | null;
  pageImages?: Array<{
    page_number: number;
    png_buffer: Buffer;
    render_sha256: string;
    width: number;
    height: number;
    text_detected: boolean;
  }>;
  /**
   * Per rendered page: whether every painted image provably decoded. A page
   * that is not `clean` is never recognized, because OCR over a render with a
   * skipped image cannot establish coverage of that image.
   */
  decodeInspections?: Array<{ page_number: number; inspection: RenderDecodeInspection }>;
};

function extractOcrGeometryWords(data: unknown): OcrGeometryWord[] {
  const blocks = (data as { blocks?: unknown })?.blocks;
  if (!Array.isArray(blocks)) return [];
  const words: OcrGeometryWord[] = [];

  for (const [blockIndex, block] of blocks.entries()) {
    const paragraphs = (block as { paragraphs?: unknown })?.paragraphs;
    if (!Array.isArray(paragraphs)) continue;
    for (const [paragraphIndex, paragraph] of paragraphs.entries()) {
      const lines = (paragraph as { lines?: unknown })?.lines;
      if (!Array.isArray(lines)) continue;
      for (const [lineIndex, line] of lines.entries()) {
        const lineWords = (line as { words?: unknown })?.words;
        if (!Array.isArray(lineWords)) continue;
        for (const [wordIndex, word] of lineWords.entries()) {
          const text = (word as { text?: unknown }).text;
          const bbox = (word as { bbox?: unknown }).bbox;
          const confidence = (word as { confidence?: unknown }).confidence;
          const box = bbox as { x0?: unknown; y0?: unknown; x1?: unknown; y1?: unknown } | null;
          if (
            typeof text !== 'string' ||
            !box ||
            typeof box.x0 !== 'number' ||
            typeof box.y0 !== 'number' ||
            typeof box.x1 !== 'number' ||
            typeof box.y1 !== 'number'
          ) {
            continue;
          }
          words.push({
            text,
            confidence: typeof confidence === 'number' ? confidence : null,
            parser_path: `block:${blockIndex}/paragraph:${paragraphIndex}/line:${lineIndex}/word:${wordIndex}`,
            bbox: {
              x0: box.x0,
              y0: box.y0,
              x1: box.x1,
              y1: box.y1,
            },
          });
        }
      }
    }
  }

  return words;
}

export async function extractPdfPageTextViaOcr(
  bytes: ArrayBuffer,
  opts?: {
    pageNumbers?: number[] | null;
    recognitionPageNumbers?: number[] | null;
  },
): Promise<PdfOcrExtractionResult> {
  const fallbackResult = (failure: PdfOcrExtractionFailure): PdfOcrExtractionResult => ({
    pages: null,
    geometryPages: [],
    pagesAttempted: 0,
    confidenceAvg: null,
    totalPhysicalPages: null,
    failure,
  });
  let failureKind: PdfOcrExtractionFailure['kind'] = 'ocr_execution_failed';

  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const { createCanvas } = await import('@napi-rs/canvas');
    const { createWorker } = await import('tesseract.js');

    failureKind = 'ocr_input_or_render_unavailable';
    const data = new Uint8Array(bytes);
    const pdfDoc = await pdfjs.getDocument({ data }).promise;

    const requestedPages =
      opts?.pageNumbers?.filter((pageNum) => Number.isInteger(pageNum) && pageNum > 0)
      ?? Array.from({ length: pdfDoc.numPages }, (_, index) => index + 1);
    const pagesToRender = requestedPages.filter((p) => p >= 1 && p <= pdfDoc.numPages);
    if (pagesToRender.length === 0) {
      return fallbackResult({
        kind: 'ocr_input_or_render_unavailable',
        detail: 'no requested physical page was available to render',
      });
    }
    const recognitionPages = new Set(
      (opts?.recognitionPageNumbers ?? pagesToRender)
        .filter((pageNum) => pagesToRender.includes(pageNum)),
    );

    const langPath = getLocalTesseractLangPath();
    failureKind = 'ocr_execution_failed';
    const worker = await createWorker('eng', undefined, { langPath });
    try {
      await worker.setParameters({ tessedit_pageseg_mode: '11' as unknown as never });
      const out: PageTextEvidence[] = [];
      const geometryPages: OcrGeometryPage[] = [];
      const confidences: number[] = [];
      const pageImages: NonNullable<PdfOcrExtractionResult['pageImages']> = [];
      const decodeInspections: NonNullable<PdfOcrExtractionResult['decodeInspections']> = [];
      const pdfjsOps = (pdfjs as unknown as { OPS?: Record<string, number> }).OPS;
      let pagesRecognized = 0;

      for (const pageNum of pagesToRender) {
        failureKind = 'ocr_input_or_render_unavailable';
        const page = await pdfDoc.getPage(pageNum);
        const inspection = recognitionPages.has(pageNum)
          ? await classifyDecodeFailures(
              pdfDoc as unknown as Parameters<typeof classifyDecodeFailures>[0],
              pageNum,
              await inspectPageImageDecoding(page as unknown as InspectablePdfPage, pdfjsOps),
            )
          : null;
        if (inspection) decodeInspections.push({ page_number: pageNum, inspection });
        const recognize = inspection?.state === 'clean';
        if (recognize) pagesRecognized += 1;
        const viewport = page.getViewport({ scale: 2 });
        const width = Math.floor(viewport.width);
        const height = Math.floor(viewport.height);
        const canvas = createCanvas(width, height);
        const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;

        const renderContext: Parameters<typeof page.render>[0] = {
          canvas: canvas as unknown as HTMLCanvasElement,
          canvasContext: ctx,
          viewport,
        };
        await page.render(renderContext).promise;
        const pngBuffer = canvas.toBuffer('image/png');
        const renderSha256 = sha256Hex(pngBuffer);
        failureKind = 'ocr_execution_failed';
        const result = recognize
          ? await worker.recognize(
              pngBuffer,
              {},
              { text: true, blocks: true },
            )
          : null;
        const text = result?.data?.text;
        const confidence = result?.data?.confidence;
        const words = extractOcrGeometryWords(result?.data);
        pageImages.push({
          page_number: pageNum,
          png_buffer: pngBuffer,
          render_sha256: renderSha256,
          width,
          height,
          text_detected: typeof text === 'string' && text.trim().length > 0,
        });

        if (typeof confidence === 'number' && Number.isFinite(confidence)) {
          confidences.push(confidence);
        }
        if (typeof text === 'string' && text.trim().length > 0) {
          out.push({
            page_number: pageNum,
            text: normalizePageLikeText(text),
            source_method: 'ocr' as EvidenceSourceMethod,
          });
        }
        if (words.length > 0) {
          geometryPages.push({
            page_number: pageNum,
            width,
            height,
            representation_key: `tesseract:eng:psm11:pdfjs-scale2:${renderSha256}`,
            words,
          });
        }
      }

      return {
        pages: out.length > 0 ? out : null,
        geometryPages,
        pagesAttempted: pagesRecognized,
        confidenceAvg:
          confidences.length > 0
            ? Number((confidences.reduce((sum, value) => sum + value, 0) / confidences.length).toFixed(2))
            : null,
        pageImages,
        decodeInspections,
        totalPhysicalPages: pdfDoc.numPages,
        failure: null,
      };
    } finally {
      await worker.terminate();
    }
  } catch (error) {
    if (process.env.EIGHTFORGE_OCR_DEBUG === '1') {
      console.error('[extractPdfPageTextViaOcr] failed', error);
    }
    return fallbackResult({
      kind: failureKind,
      detail: error instanceof Error ? error.message : String(error),
    });
  }
}

function buildLocatedOcrObservationSidecar(
  pageImages: NonNullable<PdfOcrExtractionResult['pageImages']>,
  geometryPages: readonly OcrGeometryPage[],
  totalPhysicalPages: number | null,
): LocatedOcrObservationSidecar {
  const geometryByPage = new Map(
    geometryPages.map((page) => [page.page_number, page] as const),
  );
  const imagesByPage = new Map(
    pageImages.map((page) => [page.page_number, page] as const),
  );

  return {
    pages: Array.from(imagesByPage.values())
      .sort((left, right) => left.page_number - right.page_number)
      .map((page) => ({
        page_number: page.page_number,
        render_sha256: page.render_sha256,
        width: page.width,
        height: page.height,
        text_detected: page.text_detected,
        words: (geometryByPage.get(page.page_number)?.words ?? []).map((word) => ({
          text: word.text,
          confidence: word.confidence,
          bbox: word.bbox,
        })),
        physical_page_provenance: totalPhysicalPages != null
          ? { state: 'iterated' as const, seed: {
              physical_page_number: page.page_number,
              total_physical_pages: totalPhysicalPages,
              source_layer: 'pdf_page_render' as const,
              artifact_local_index: page.page_number - 1,
            } }
          : undefined,
      })),
  };
}

function genericRegionsFromLayout(
  layout: Awaited<ReturnType<typeof loadPdfLayout>>,
): GenericRegion[] {
  const bandCount = 4;
  return layout.pages.flatMap((page) => {
    const maxY = Math.max(1, ...page.lines.map((line) => line.y));
    return Array.from({ length: bandCount }, (_, band) => {
      const lines = page.lines.filter((line) => {
        const normalizedFromTop = Math.max(0, Math.min(0.999999, 1 - (line.y / maxY)));
        return Math.floor(normalizedFromTop * bandCount) === band;
      });
      const structuralKind: GenericRegion['structural_kind'] =
        lines.some((line) => line.kind === 'table_candidate') ? 'table'
          : lines.some((line) => line.kind === 'form_candidate') ? 'form'
            : lines.length > 0 ? 'text'
              : 'unknown';
      return {
        region_id: `page:${page.page_number}:band:${band + 1}`,
        page: page.page_number,
        bounding_box: {
          x0: 0,
          y0: band / bandCount,
          x1: 1,
          y1: (band + 1) / bandCount,
        },
        native_text: lines.map((line) => line.text).join('\n'),
        structural_kind: structuralKind,
      };
    });
  });
}

export async function buildGenericPdfShadowSidecar(
  bytes: ArrayBuffer,
  mediaTypeSniffed: string,
): Promise<LocatedOcrObservationSidecar | null> {
  const signature = String.fromCharCode(...new Uint8Array(bytes.slice(0, 5)));
  if (mediaTypeSniffed !== 'application/pdf' || signature !== '%PDF-') return null;
  const sourceSha256 = sha256Hex(bytes);
  let contentAnalysis: ReturnType<typeof scheduleGenericContentExtraction>;
  let nativeLayout: Awaited<ReturnType<typeof loadPdfLayout>>;
  try {
    nativeLayout = await loadPdfLayout(cloneArrayBuffer(bytes), {
      maxPages: MAX_EVIDENCE_PAGES,
    });
    contentAnalysis = scheduleGenericContentExtraction({
      source_sha256: sourceSha256,
      byte_length: bytes.byteLength,
      media_type_sniffed: mediaTypeSniffed,
      page_count: nativeLayout.page_count,
      regions: genericRegionsFromLayout(nativeLayout),
    });
  } catch (error) {
    const rawCategory = error instanceof Error && error.name
      ? error.name
      : 'UnknownDecodeError';
    const errorCategory = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(rawCategory)
      ? rawCategory
      : 'UnknownDecodeError';
    console.error('[generic-ocr-shadow] byte/MIME decode or scheduling failed', {
      errorCategory,
    });
    return {
      pages: [],
      content_gaps: [{
        gap_key: `step2:decode_failure:${sourceSha256}`,
        stage: 'source_ingest',
        reason: 'decode_failure',
        retryable: false,
        attempts: 1,
        error_category: errorCategory,
      }],
    };
  }
  try {
    const ocr = await extractPdfPageTextViaOcr(cloneArrayBuffer(bytes), {
      pageNumbers: Array.from(
        { length: contentAnalysis.page_count },
        (_, index) => index + 1,
      ),
      recognitionPageNumbers: [...contentAnalysis.pages_scheduled_for_ocr],
    });
    const located = buildLocatedOcrObservationSidecar(
      ocr.pageImages ?? [],
      ocr.geometryPages,
      ocr.totalPhysicalPages,
    );
    const imageByPage = new Map(
      (ocr.pageImages ?? []).map((page) => [page.page_number, page] as const),
    );
    const nativeParser = {
      stage: 'native_text' as const,
      name: 'pdfjs-native-text',
      version: '5.5.207',
      configuration_hash: sha256Hex('pdfjs-native-text:5.5.207:step3-located-tokens-v1'),
    };
    const ocrParser = {
      stage: 'ocr' as const,
      name: 'tesseract',
      version: '7.0.0',
      configuration_hash: sha256Hex('tesseract:7.0.0:eng:psm11:scale2'),
    };
    const nativeEnginePages = nativeLayout.pages.flatMap((page) => {
      const image = imageByPage.get(page.page_number);
      if (!image || !page.width || !page.height) return [];
      const scaleX = image.width / page.width;
      const scaleY = image.height / page.height;
      const words = page.lines.flatMap((line) => line.tokens).map((token) => {
        const x0 = token.x * scaleX;
        const x1 = (token.x + token.width) * scaleX;
        const y1 = image.height - (token.y * scaleY);
        const y0 = y1 - (token.height * scaleY);
        return {
          text: token.text,
          confidence: null,
          bbox: { x0, y0, x1, y1 },
        };
      }).filter((word) =>
        word.text.trim().length > 0
        && word.bbox.x0 >= 0
        && word.bbox.y0 >= 0
        && word.bbox.x1 <= image.width
        && word.bbox.y1 <= image.height
        && word.bbox.x0 < word.bbox.x1
        && word.bbox.y0 < word.bbox.y1
      );
      return [{
        page_number: page.page_number,
        render_sha256: image.render_sha256,
        width: image.width,
        height: image.height,
        text_detected: words.length > 0,
        words,
        engine: 'native' as const,
        parser: nativeParser,
        physical_page_provenance: { state: 'iterated' as const, seed: {
          physical_page_number: page.page_number,
          total_physical_pages: nativeLayout.page_count,
          source_layer: 'pdf_native_text' as const,
          artifact_local_index: page.page_number - 1,
        } },
      }];
    });
    const ocrEnginePages = located.pages
      .filter((page) => contentAnalysis.pages_scheduled_for_ocr.includes(page.page_number))
      .map((page) => ({
        ...page,
        engine: 'ocr' as const,
        parser: ocrParser,
        physical_page_provenance: { state: 'iterated' as const, seed: {
          physical_page_number: page.page_number,
          total_physical_pages: nativeLayout.page_count,
          source_layer: 'ocr' as const,
          artifact_local_index: page.page_number - 1,
        } },
      }));
    return {
      pages: located.pages,
      engine_pages: [...nativeEnginePages, ...ocrEnginePages],
      content_analysis: contentAnalysis,
    };
  } catch (error) {
    console.error('[generic-ocr-shadow] scheduled OCR failed', {
      errorCategory: error instanceof Error ? error.name : 'UnknownOcrError',
    });
    return {
      pages: [],
      content_analysis: contentAnalysis,
      content_gaps: [{
        gap_key: `step3:ocr_region_failure:${sourceSha256}`,
        stage: 'ocr',
        reason: 'ocr_region_failure',
        retryable: true,
        attempts: 1,
        error_category: error instanceof Error ? error.name : 'UnknownOcrError',
      }],
    };
  }
}

export function mergeLocatedSidecars(
  generic: LocatedOcrObservationSidecar | null,
  legacy: LocatedOcrObservationSidecar,
): LocatedOcrObservationSidecar {
  const byPage = new Map<number, LocatedOcrObservationSidecar['pages'][number]>();
  const conflictedPages = new Set<number>();
  for (const page of generic?.pages ?? []) byPage.set(page.page_number, page);
  for (const page of legacy.pages) {
    const existing = byPage.get(page.page_number);
    if (!existing) {
      byPage.set(page.page_number, page);
      continue;
    }
    const words = [...existing.words];
    const seedsAgree = hashCanonical(existing.physical_page_provenance ?? null)
      === hashCanonical(page.physical_page_provenance ?? null);
    if (existing.physical_page_provenance && page.physical_page_provenance && !seedsAgree) {
      conflictedPages.add(page.page_number);
    }
    const seen = new Set(words.map((word) => hashCanonical({
      text: word.text,
      bbox: word.bbox,
    })));
    for (const word of page.words) {
      const key = hashCanonical({ text: word.text, bbox: word.bbox });
      if (!seen.has(key)) {
        words.push(word);
        seen.add(key);
      }
    }
    byPage.set(page.page_number, {
      ...existing,
      text_detected: existing.text_detected || page.text_detected,
      words,
      physical_page_provenance: conflictedPages.has(page.page_number)
        ? { state: 'conflicting' }
        : existing.physical_page_provenance ?? page.physical_page_provenance,
    });
  }
  return {
    pages: [...byPage.values()].sort((left, right) => left.page_number - right.page_number),
    engine_pages: [
      ...(generic?.engine_pages ?? []),
      ...(legacy.engine_pages ?? []),
    ].map((page) => conflictedPages.has(page.page_number)
      ? { ...page, physical_page_provenance: { state: 'conflicting' as const } }
      : page),
    content_analysis: generic?.content_analysis,
    content_gaps: generic?.content_gaps,
  };
}

async function extractContractTextViaOcr(bytes: ArrayBuffer): Promise<string | null> {
  const result = await extractPdfPageTextViaOcr(bytes);
  return combinePageTextEvidence(result.pages);
}

function buildBase(
  metadata: DocumentMetadata,
  mode: ExtractionMode,
  textPreview: string | null
): ExtractionPayload {
  const title = metadata.title ?? metadata.name;
  return {
    status: 'completed',
    source: 'server_analysis',
    summary: 'Server-side extraction completed',
    document_id: metadata.id,
    document_title: title,
    analyzed_at: new Date().toISOString(),
    file: {
      name: metadata.name,
      path: metadata.storage_path,
      mime_type: null,
      size_bytes: null,
    },
    extraction: {
      mode,
      runtime_identity_v1: observeExtractionRuntimeIdentity(),
      text_preview: textPreview,
      detected_document_type: metadata.document_type ?? null,
    },
    fields: {
      detected_document_type: metadata.document_type ?? null,
      file_name: metadata.name,
      title: metadata.title ?? null,
    },
  };
}

function applyPdfExtractionMetadata(
  payload: ExtractionPayload,
  metadata: {
    extraction_mode: PdfExtractionMode;
    ocr_trigger_reason: string | null;
    ocr_pages_attempted: number;
    ocr_confidence_avg: number | null;
    canonical_persisted: boolean;
    gate_context: {
      contract_like: boolean;
      full_weak: boolean;
      meaningful_pdf_text: boolean;
      fallback_allowed: boolean;
      fallback_reason: string | null;
    };
  },
): void {
  payload.extraction.metadata = metadata;
}

function dedupeEvidence(evidence: EvidenceObject[]): EvidenceObject[] {
  const seen = new Set<string>();
  return evidence.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function dedupeGaps(gaps: ExtractionGap[]): ExtractionGap[] {
  const seen = new Set<string>();
  return gaps.filter((gap) => {
    const key = `${gap.category}:${gap.page ?? gap.sheet ?? 'global'}:${gap.row ?? '0'}:${gap.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function applyPdfContentLayers(
  payload: ExtractionPayload,
  params: {
    text: ReturnType<typeof buildPdfTextExtraction>;
    tables: ReturnType<typeof buildPdfTableExtraction>;
    pricedScheduleReconstruction: ReturnType<typeof buildPagePricedScheduleReconstruction>;
    layoutObservations: PdfLayoutObservationsLayer;
    tableObservations?: PdfTableObservationsLayer | null;
    forms: ReturnType<typeof buildPdfFormExtraction>;
    pdfEvidenceLayer: ReturnType<typeof buildPdfEvidenceMap>;
    parsedElementsLayer?: ParsedElementsV1 | null;
    layoutDiagnostics?: OcrLayoutDiagnostics | null;
    pageExtractionCoverage?: PageExtractionCoverageLayer | null;
  },
): void {
  const parsedElementEvidence =
    params.parsedElementsLayer?.status === 'available'
      ? buildElementEvidence({
          sourceDocumentId: payload.document_id,
          elements: params.parsedElementsLayer.elements,
        })
      : [];

  const evidence = dedupeEvidence([
    ...params.pdfEvidenceLayer.evidence,
    ...parsedElementEvidence,
  ]).map((item) => ({
    ...item,
    // These observations were produced from the same verified input bytes as
    // the layout layer. Preserve its source identity for A2 claim checks.
    ...(params.layoutObservations.source_artifact_id
      ? { source_artifact_id: params.layoutObservations.source_artifact_id } : {}),
  }));
  const gaps = dedupeGaps([
    ...params.pdfEvidenceLayer.gaps,
    ...(params.parsedElementsLayer?.gaps ?? []),
  ]);

  if (params.parsedElementsLayer) {
    payload.extraction.parsed_elements_v1 = params.parsedElementsLayer;
  }

  payload.extraction.content_layers_v1 = {
    parser_version: 'content_layers_v1',
    source_kind: 'pdf',
    pdf: {
      text: params.text,
      tables: params.tables,
      priced_schedule_reconstruction_v1: params.pricedScheduleReconstruction,
      layout_observations_v1: params.layoutObservations,
      ...(params.tableObservations ? { table_observations_v1: params.tableObservations } : {}),
      forms: params.forms,
      evidence,
      confidence: params.pdfEvidenceLayer.confidence,
      gaps,
      layout_diagnostics: params.layoutDiagnostics ?? null,
      page_extraction_coverage_v1: params.pageExtractionCoverage ?? null,
    },
  };
}

function estimatedTextConfidence(text: string | null): number {
  if (!text) return 0;
  const normalized = normalizeWhitespace(text);
  if (normalized.length >= 6000) return 0.96;
  if (normalized.length >= 2500) return 0.88;
  if (normalized.length >= 1000) return 0.78;
  if (normalized.length >= 300) return 0.62;
  return 0.45;
}

function resolvedDetectedDocumentType(
  classification: InstructorClassificationSnapshot,
  current: string | null,
): string | null {
  if (classification.detected_document_type) return classification.detected_document_type;
  return current;
}

function applyDetectedDocumentType(
  payload: ExtractionPayload,
  classification: InstructorClassificationSnapshot,
): void {
  const detectedType = resolvedDetectedDocumentType(
    classification,
    payload.fields.detected_document_type ?? payload.extraction.detected_document_type ?? null,
  );
  payload.fields.detected_document_type = detectedType;
  payload.extraction.detected_document_type = detectedType;
}

function ensureAiAssist(payload: ExtractionPayload): InstructorAssistSnapshot {
  if (!payload.extraction.ai_assist_v1) {
    payload.extraction.ai_assist_v1 = {
      parser_version: 'instructor_ai_assist_v1',
      provider: 'openai_instructor',
      classification: {
        parser_version: 'instructor_classification_v1',
        status: 'skipped',
        source: 'fallback',
        family: 'generic',
        detected_document_type: null,
        confidence: 0,
        reasons: [],
        warnings: [],
        attempts: 0,
        model: null,
      },
    };
  }

  return payload.extraction.ai_assist_v1;
}

function applyInstructorClassification(
  payload: ExtractionPayload,
  classification: InstructorClassificationSnapshot,
): void {
  const aiAssist = ensureAiAssist(payload);
  aiAssist.classification = classification;
  applyDetectedDocumentType(payload, classification);
}

function uniqueStrings(values: Array<string | null | undefined>, maxItems = 12): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const normalized = typeof value === 'string' ? normalizeWhitespace(value) : '';
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
    if (out.length >= maxItems) break;
  }
  return out;
}

function extractPdfSectionLabels(params: {
  text: ReturnType<typeof buildPdfTextExtraction>;
  tables: ReturnType<typeof buildPdfTableExtraction>;
}): string[] {
  return uniqueStrings([
    ...params.tables.tables.flatMap((table) => table.header_context),
    ...params.text.pages.flatMap((page) =>
      page.plain_text_blocks
        .map((block) => block.text.split('\n')[0]?.trim() ?? '')
        .filter((line) =>
          line.length >= 4
          && line.length <= 140
          && (/^(section|exhibit|attachment|appendix)\b/i.test(line)
            || line === line.toUpperCase()),
        ),
    ),
  ]);
}

function extractPdfTableHeaders(
  tables: ReturnType<typeof buildPdfTableExtraction>,
): string[] {
  return uniqueStrings(tables.tables.flatMap((table) => table.headers));
}

function extractPdfFormLabels(
  forms: ReturnType<typeof buildPdfFormExtraction>,
): string[] {
  return uniqueStrings(forms.fields.map((field) => field.label));
}

/**
 * Extracts structured information from file bytes. Text-like files get a preview;
 * PDFs attempt real text extraction, then fall back to metadata-only; other binary get fallback.
 */
export async function extractDocument(
  metadata: DocumentMetadata,
  fileBytes: ArrayBuffer,
  mimeType: string | null,
  fileName: string,
  provenanceContext?: ExtractionProvenanceContext | null,
  recoveryContext?: ExtractionRecoveryContext | null,
  customerHeaderMappingContext?: CustomerHeaderMappingContext | null,
): Promise<ExtractionPayload> {
  await primeExtractionRuntimeFingerprints();
  const size = fileBytes.byteLength;
  const pdfLayoutObservationIdentityContext: PdfLayoutObservationIdentityContext | null =
    provenanceContext
    && provenanceContext.sourceDocumentId === metadata.id
    && typeof provenanceContext.sourceArtifactId === 'string'
    && provenanceContext.sourceArtifactId.trim().length > 0
      ? {
          sourceDocumentId: provenanceContext.sourceDocumentId,
          sourceArtifactId: provenanceContext.sourceArtifactId,
        }
      : null;
  const contractDebugEnabled = process.env.EIGHTFORGE_DEBUG_CONTRACT === '1';
  /**
   * Terminal wrapper for sources with no page topology (text, CSV, spreadsheets).
   *
   * These declare `not_applicable_non_paginated` rather than emitting nothing.
   * Emitting nothing is what made a modern workbook indistinguishable from a
   * pre-provenance PDF, which silently restored whole-document pricing scope and
   * wrote a false historical claim into the audit record.
   */
  const withoutLocatedOcrObservations = (
    payload: ExtractionPayload,
  ): ExtractionPayload => {
    payload.extraction.physical_page_provenance_v1 = {
      capture_state: 'not_applicable_non_paginated',
      source_artifact_id: provenanceContext
        && provenanceContext.sourceDocumentId === metadata.id
        ? provenanceContext.sourceArtifactId
        : null,
      total_physical_pages: null,
      pages: [],
    };
    return attachLocatedOcrObservations(payload, { pages: [] });
  };
  const withUnsupportedPageTopology = (
    payload: ExtractionPayload,
  ): ExtractionPayload => {
    payload.extraction.physical_page_provenance_v1 = {
      capture_state: 'capture_failed',
      source_artifact_id: provenanceContext
        && provenanceContext.sourceDocumentId === metadata.id
        ? provenanceContext.sourceArtifactId
        : null,
      total_physical_pages: null,
      pages: [],
    };
    return attachLocatedOcrObservations(payload, { pages: [] });
  };

  if (process.env.EIGHTFORGE_EMAIL_EXTRACTION_ENABLED === '1' && isEmailDocument(fileName, mimeType)) {
    // V1 native email (flag-gated, before the text path so raw MIME never
    // becomes evidence text). One evidence page rendered from the parsed
    // message, an email_message_v1 provenance layer and non-canonical
    // correspondence observations. No typed fields and no contract, invoice or
    // report derivations: an email is correspondence evidence, never contract
    // authority (no NTE, party, date or rate candidates reach A2 from it).
    const message = parseEmlMessage(fileBytes);
    const text = message.status === 'parsed' ? message.text : '';
    const payload = buildBase(metadata, 'email', text.length > MAX_PREVIEW_CHARS ? text.slice(0, MAX_PREVIEW_CHARS) : (text || null));
    payload.file.mime_type = mimeType;
    payload.file.size_bytes = size;
    payload.extraction.detected_document_type = 'email_correspondence';
    payload.fields.detected_document_type = 'email_correspondence';
    payload.fields.typed_fields = null;
    payload.extraction.content_layers_v1 = {
      ...(payload.extraction.content_layers_v1 ?? {}),
      document_text_coverage_v1: {
        parser: EMAIL_PARSER, source_method: 'email', page_count: 1,
        characters: message.status === 'parsed' ? message.characters : 0,
        complete: message.status === 'parsed' && message.complete,
        gaps: message.status === 'parsed' ? message.gaps : [message.reason],
      } satisfies DocumentTextCoverage,
      ...(message.status === 'parsed'
        ? { email_message_v1: message.layer, email_observations_v1: buildEmailObservations(message.text, message.layer) }
        : { email_message_v1: { schema_version: 1, source_sha256: message.source_sha256, rejected: message.reason } }),
    };
    payload.extraction.evidence_v1 = buildEvidenceV1({
      pageText: text.length > 0 ? [{ page_number: 1, text, source_method: 'email' as EvidenceSourceMethod }] : [],
      documentTypeHint: 'email_correspondence',
    });
    return withoutLocatedOcrObservations(payload);
  }

  if (isTextLike(fileName, mimeType)) {
    const fullDecoded = decodeTextPreview(fileBytes);
    const textPreview =
      fullDecoded != null && fullDecoded.length > MAX_PREVIEW_CHARS
        ? fullDecoded.slice(0, MAX_PREVIEW_CHARS)
        : fullDecoded;
    const payload = buildBase(metadata, 'text', textPreview);
    payload.file.mime_type = mimeType;
    payload.file.size_bytes = size;
    const classification = await classifyDocumentFamily({
      documentType: metadata.document_type ?? null,
      fileName,
      title: metadata.title ?? null,
      mimeType,
      textPreview: fullDecoded,
    });
    applyInstructorClassification(payload, classification);
    if (fullDecoded && fullDecoded.length > 0) {
      applyDerivedFields(payload, fullDecoded);
    }
    const extractionAssist = await maybeAssistTypedExtraction({
      detectedDocumentType: payload.fields.detected_document_type ?? null,
      currentTypedFields: payload.fields.typed_fields ?? null,
      extractionConfidence: estimatedTextConfidence(fullDecoded),
      gaps: [],
      textPreview: fullDecoded,
    });
    if (extractionAssist.snapshot) {
      ensureAiAssist(payload).extraction_assist = extractionAssist.snapshot;
    }

    // Gate 3: evidence holds the whole decoded file (bounded), and says so.
    const textEvidence = decodeTextEvidence(fileBytes);
    const pageText: PageTextEvidence[] = textEvidence && textEvidence.text.length > 0
      ? [{ page_number: 1, text: textEvidence.text, source_method: 'text' as EvidenceSourceMethod }]
      : [];
    if (textEvidence) {
      payload.extraction.content_layers_v1 = {
        ...(payload.extraction.content_layers_v1 ?? {}),
        document_text_coverage_v1: textEvidence.coverage,
      };
    }
    payload.extraction.evidence_v1 = buildEvidenceV1({
      pageText,
      documentTypeHint: payload.fields.detected_document_type ?? null,
    });
    attachTypedFieldClaimSpans(payload);
    return withoutLocatedOcrObservations(payload);
  }

  const wordFormat = process.env.EIGHTFORGE_WORD_EXTRACTION_ENABLED === '1'
    ? wordDocumentFormat(fileName, mimeType) : null;
  if (wordFormat) {
    // Gate 3 Word documents (flag-gated): the body text is the evidence page;
    // anything outside it (headers, notes, embedded media) makes coverage
    // incomplete, which withholds negatives but never a located proof.
    let word: Awaited<ReturnType<typeof extractWordDocumentText>> | null = null;
    try {
      word = await extractWordDocumentText(fileBytes, wordFormat);
    } catch {
      word = null;
    }
    if (word) {
      const preview = word.body.length > MAX_PREVIEW_CHARS ? word.body.slice(0, MAX_PREVIEW_CHARS) : word.body;
      const payload = buildBase(metadata, 'word', preview);
      payload.file.mime_type = mimeType;
      payload.file.size_bytes = size;
      const classification = await classifyDocumentFamily({
        documentType: metadata.document_type ?? null,
        fileName,
        title: metadata.title ?? null,
        mimeType,
        textPreview: preview,
      });
      applyInstructorClassification(payload, classification);
      if (preview.length > 0) applyDerivedFields(payload, preview);
      payload.extraction.content_layers_v1 = {
        ...(payload.extraction.content_layers_v1 ?? {}),
        document_text_coverage_v1: {
          parser: 'word_extractor_v1', source_method: 'word', page_count: 1, characters: word.characters,
          complete: word.coverage.complete, gaps: word.coverage.gaps,
        } satisfies DocumentTextCoverage,
      };
      payload.extraction.evidence_v1 = buildEvidenceV1({
        pageText: word.body.length > 0
          ? [{ page_number: 1, text: word.body, source_method: 'word' as EvidenceSourceMethod }] : [],
        documentTypeHint: payload.fields.detected_document_type ?? null,
      });
      attachTypedFieldClaimSpans(payload);
      return withoutLocatedOcrObservations(payload);
    }
  }

  if (isPdf(fileName, mimeType)) {
    const pdfExtractionStartedAt = Date.now();
    const ocrDebug = process.env.EIGHTFORGE_OCR_DEBUG === '1';
    const pdfDebug = ocrDebug || process.env.EIGHTFORGE_PDF_EXTRACT_DEBUG === '1';
    const logPdf = (message: string, data?: Record<string, unknown>) => {
      if (!pdfDebug) return;
      // Keep logs structured for single-rerun diagnosis.
      console.log('[pdf-extract]', message, data ?? {});
    };
    const [extractedTextFull, nativePageTexts] = await Promise.all([
      extractPdfText(cloneArrayBuffer(fileBytes)),
      extractPdfPageTextNative(cloneArrayBuffer(fileBytes)),
    ]);
    const nativeExtractionCompletedAt = Date.now();

    const ocrEligible = (() => {
      const docType = (metadata.document_type ?? '').toLowerCase();
      return (
        docType.includes('contract') ||
        docType.includes('price_sheet') ||
        fileName.toLowerCase().includes('contract')
      );
    })();

    logPdf('pdf-parse full complete', {
      fileName,
      ocrEligible,
      did_pdf_parse_full: true,
      extracted_text_length: extractedTextFull?.length ?? 0,
      native_page_text_count: nativePageTexts?.length ?? 0,
      native_page_text_total_length: (nativePageTexts ?? []).reduce((sum, t) => sum + (t?.length ?? 0), 0),
    });

    // Always evaluate text quality. OCR/pdf_fallback only when pdf-parse is weak AND
    // there is no meaningful native/layout text (length or structured blocks).
    const fullWeak = isWeakExtractedText(extractedTextFull);
    let extractedText: string | null = null;
    let extractionMode: PdfExtractionMode = 'pdf_text';
    let didAttemptOcr = false;
    let didAttemptOcrPrimary = false;
    let didAttemptOcrTargeted = false;
    let ocrCombinedTextLength = 0;
    let ocrEvidencePageCount = 0;
    let ocrPagesAttempted = 0;
    let ocrConfidenceAvg: number | null = null;
    let ocrTriggerReason: string | null = null;
    let ocrGeometryPages: OcrGeometryPage[] = [];
    let ocrPageImages: NonNullable<PdfOcrExtractionResult['pageImages']> = [];
    let parserPhysicalPageCount: number | null = null;
    let parserPhysicalPageCountConflicted = false;
    const observePhysicalPageCount = (value: number | null) => {
      if (value == null || !Number.isSafeInteger(value) || value <= 0) return;
      if (parserPhysicalPageCount == null) parserPhysicalPageCount = value;
      else if (parserPhysicalPageCount !== value) parserPhysicalPageCountConflicted = true;
    };
    const withLocatedOcrObservations = (
      payload: ExtractionPayload,
    ): ExtractionPayload => {
      const sidecar = buildLocatedOcrObservationSidecar(
        ocrPageImages,
        ocrGeometryPages,
        parserPhysicalPageCount,
      );
      const provenanceSidecar = parserPhysicalPageCountConflicted
        ? {
            ...sidecar,
            pages: sidecar.pages.map((page) => ({
              ...page,
              physical_page_provenance: { state: 'conflicting' as const },
            })),
          }
        : sidecar;
      const sourceArtifact = provenanceContext
        && provenanceContext.sourceDocumentId === metadata.id
        ? {
            id: opaqueIds.existingSourceArtifact(provenanceContext.sourceArtifactId),
            source_document_id: provenanceContext.sourceDocumentId,
          }
        : null;
      const nativeIteratedPages = new Set(pdfLayout.pages.map((page) => page.page_number));
      const ocrIteratedPages = new Set(ocrPageImages.map((page) => page.page_number));
      const pageCoordinate = (pageNumber: number, sourceLayer: 'pdf_native_text' | 'ocr') =>
        parserPhysicalPageCountConflicted
          ? conflictingPhysicalPageCoordinate({
              sourceDocumentId: metadata.id,
              sourceArtifactId: sourceArtifact?.id ?? null,
              sourceLayer,
              artifactLocalIndex: pageNumber - 1,
            })
          : sourceArtifact
              && parserPhysicalPageCount != null
              && (sourceLayer === 'ocr'
                ? ocrIteratedPages.has(pageNumber)
                : nativeIteratedPages.has(pageNumber))
          ? physicalPageFromExtractorIteration({
              sourceArtifact,
              physicalPageNumber: pageNumber,
              totalPhysicalPages: parserPhysicalPageCount,
              sourceLayer,
              artifactLocalIndex: pageNumber - 1,
            })
          : unresolvedPhysicalPageCoordinate({
              sourceDocumentId: metadata.id,
              sourceArtifactId: sourceArtifact?.id ?? null,
              sourceLayer,
              artifactLocalIndex: pageNumber - 1,
            });
      const evidence = payload.extraction.evidence_v1;
      if (evidence) {
        evidence.page_text = evidence.page_text.map((page) => ({
          ...page,
          physical_page_coordinate:
            page.physical_page_mapping_origin === 'synthetic_unlocated'
              ? unresolvedPhysicalPageCoordinate({
                  sourceDocumentId: metadata.id,
                  sourceArtifactId: sourceArtifact?.id ?? null,
                  sourceLayer: page.source_method === 'ocr' ? 'ocr' : 'pdf_native_text',
                })
              : pageCoordinate(
                  page.page_number,
                  page.source_method === 'ocr' ? 'ocr' : 'pdf_native_text',
                ),
        }));
      }
      const provenancePages = evidence?.page_text.map(
        (page) => page.physical_page_coordinate,
      ).filter((coordinate): coordinate is PhysicalPageCoordinate => coordinate != null) ?? [];
      // A paginated source only counts as captured when the artifact binding and
      // an unconflicted page count are both established; otherwise page proof
      // cannot exist for this run and the state says so rather than going quiet.
      const captureState: ProvenanceCaptureState =
        sourceArtifact != null
        && !parserPhysicalPageCountConflicted
        && parserPhysicalPageCount != null
          ? 'captured'
          : 'capture_failed';
      payload.extraction.physical_page_provenance_v1 = {
        capture_state: captureState,
        source_artifact_id: sourceArtifact?.id ?? null,
        total_physical_pages: parserPhysicalPageCountConflicted
          ? null
          : parserPhysicalPageCount,
        pages: provenancePages,
      };
      return attachLocatedOcrObservations(payload, provenanceSidecar);
    };
    const pdfParsePartialLength: number | null = null;
    const partialWeak: boolean | null = null;
    let fallbackReason: string | null = null;
    let evidencePageText: PageTextEvidence[] = [];

    if (nativePageTexts && nativePageTexts.length > 0) {
      evidencePageText = nativePageTexts.map((t, idx) => ({
        page_number: idx + 1,
        text: t,
        source_method: 'pdf_text' as EvidenceSourceMethod,
      }));
    }
    const nativeEvidencePageText: readonly PageTextEvidence[] = [...evidencePageText];

    const preflightStartedAt = Date.now();
    // Malformed or unreadable guidance widens nothing and narrows nothing: every
    // page is still evaluated, and the state is recorded on the coverage layer.
    const guidanceRangesWellFormed = metadata.rate_schedule_page_ranges == null
      || (Array.isArray(metadata.rate_schedule_page_ranges)
        && metadata.rate_schedule_page_ranges.every((range) => range != null
          && typeof range === 'object'
          && Number.isSafeInteger(range.start)
          && Number.isSafeInteger(range.end)
          && range.start >= 1
          && range.end >= range.start));
    const operatorGuidanceState = !guidanceRangesWellFormed
      ? 'malformed' as const
      : metadata.rate_schedule_guidance_state
        ?? ((metadata.rate_schedule_page_hints?.length ?? 0) > 0 ? 'loaded' as const : 'absent' as const);
    const expectedPricingPages = [...new Set((guidanceRangesWellFormed
      ? metadata.rate_schedule_page_hints ?? [] : [])
      .filter((page) => Number.isSafeInteger(page) && page >= 1))]
      .sort((left, right) => left - right);
    const expectedPricingPageSet = new Set(expectedPricingPages);
    const pdfLayout = await loadPdfLayout(cloneArrayBuffer(fileBytes), {
      maxPages: MAX_EVIDENCE_PAGES,
      priorityPageNumbers: expectedPricingPages,
      observationIdentity: pdfLayoutObservationIdentityContext,
    });
    observePhysicalPageCount(pdfLayout.page_count);
    const coverageByPage = new Map<number, PageExtractionCoverage>();
    for (const page of pdfLayout.pages) {
      coverageByPage.set(page.page_number, evaluatePageExtractionCoverage({
        page,
        ocrEligible,
        expectedPricing: expectedPricingPageSet.has(page.page_number),
      }));
    }
    for (let pageNumber = 1; pageNumber <= pdfLayout.page_count; pageNumber += 1) {
      if (!coverageByPage.has(pageNumber)) {
        coverageByPage.set(pageNumber, omittedPageCoverage({
          pageNumber,
          expectedPricing: expectedPricingPageSet.has(pageNumber),
        }));
      }
    }
    for (const pageNumber of expectedPricingPages.filter((page) => page > pdfLayout.page_count)) {
      coverageByPage.set(pageNumber, {
        ...omittedPageCoverage({ pageNumber, expectedPricing: true }),
        reasons: ['operator_guidance_page_out_of_bounds'],
      });
    }
    const preflightCompletedAt = Date.now();
    const pdfGateTextLayer = buildPdfTextExtraction({
      layout: pdfLayout,
      fallbackText: null,
      fallbackPages: null,
    });
    const layoutPlainCombinedForGate = computeLayoutPlainCombinedText(pdfLayout);
    const nativePageWordCounts = (nativePageTexts ?? []).map((text) => countReadableWords(text));
    const hasStructuredPlainBlocks = pdfGateTextLayer.pages.some(
      (p) => p.plain_text_blocks.length > 0,
    );
    const meaningfulPdfText = hasMeaningfulPdfTextSignals({
      hasStructuredPlainBlocks,
      layoutPlainCombinedText: layoutPlainCombinedForGate,
      nativePageTexts,
    });
    const fallbackAllowed = fullWeak && !meaningfulPdfText;
    logPdf('pdf fallback gate evaluated', {
      fileName,
      ocrEligible,
      page_count: pdfLayout.page_count,
      extracted_text_length: extractedTextFull?.length ?? 0,
      native_page_text_lengths: nativePageTexts
        ? nativePageTexts.slice(0, MAX_EVIDENCE_PAGES).map((t, idx) => ({
            page_number: idx + 1,
            text_length: t?.length ?? 0,
            word_count: nativePageWordCounts[idx] ?? 0,
          }))
        : [],
      has_structured_plain_blocks: hasStructuredPlainBlocks,
      layout_plain_combined_length: layoutPlainCombinedForGate.length,
      layout_plain_combined_word_count: countReadableWords(layoutPlainCombinedForGate),
      fullWeak,
      meaningful_pdf_text: meaningfulPdfText,
      fallback_allowed: fallbackAllowed,
      fallback_reason:
        meaningfulPdfText
          ? 'blocked_meaningful_native_or_layout_text'
          : fallbackAllowed
            ? 'allowed_pdf_parse_insufficient_no_structured_blocks'
            : 'skipped_pdf_parse_not_weak',
    });

    if (!fullWeak) {
      extractedText = extractedTextFull;
      extractionMode = 'pdf_text';
      fallbackReason = null;
    } else if (meaningfulPdfText) {
      const nativeAgg = combinePageTextEvidence(evidencePageText);
      const layoutCombined = pdfGateTextLayer.combined_text.trim();
      if (nativeAgg && nativeAgg.length > 0) {
        extractedText = nativeAgg;
      } else if (layoutCombined.length > 0) {
        extractedText = layoutCombined;
      } else {
        extractedText = extractedTextFull ?? '';
      }
      extractionMode = 'pdf_text';
      fallbackReason = null;
    } else if (ocrEligible && fallbackAllowed) {
      // Page-level coverage below decides exactly which selected pages need OCR.
      // Do not render an entire long document merely because aggregate text is weak.
      extractedText = extractedTextFull ?? '';
      extractionMode = 'pdf_fallback';
      fallbackReason = 'page_coverage_pending';
    }

    const pagesRequiringOcr = selectPagesForOcr(coverageByPage.values());
    let ocrElapsedMs = 0;
    if (pagesRequiringOcr.length > 0) {
      const ocrStartedAt = Date.now();
      didAttemptOcr = true;
      didAttemptOcrPrimary = pagesRequiringOcr.length === pdfLayout.pages.length;
      didAttemptOcrTargeted = !didAttemptOcrPrimary;
      ocrTriggerReason = pagesRequiringOcr.some((page) => page.priority)
        ? 'expected_pricing_page_incomplete'
        : 'page_visual_coverage_incomplete';
      const ocrResult = await extractPdfPageTextViaOcr(cloneArrayBuffer(fileBytes), {
        pageNumbers: pagesRequiringOcr.map((coverage) => coverage.page_number),
      });
      observePhysicalPageCount(ocrResult.totalPhysicalPages);
      ocrGeometryPages = mergeOcrGeometryPages(ocrGeometryPages, ocrResult.geometryPages);
      ocrPageImages = [...ocrPageImages, ...(ocrResult.pageImages ?? [])];
      ocrPagesAttempted = ocrResult.pagesAttempted;
      ocrConfidenceAvg = ocrResult.confidenceAvg;
      const ocrPages = ocrResult.pages ?? [];
      ocrEvidencePageCount = ocrPages.length;
      ocrCombinedTextLength = combinePageTextEvidence(ocrPages)?.length ?? 0;
      const textPages = new Set(ocrPages.map((page) => page.page_number));
      const geometryPages = new Set(ocrResult.geometryPages
        .filter((page) => page.words.length > 0).map((page) => page.page_number));
      const attempted = ocrResult.pagesAttempted > 0;
      const decodeByPage = new Map((ocrResult.decodeInspections ?? [])
        .map((entry) => [entry.page_number, entry.inspection] as const));
      for (const coverage of pagesRequiringOcr) {
        const decode = decodeByPage.get(coverage.page_number);
        coverageByPage.set(coverage.page_number, decode && decode.state !== 'clean'
          // Visual content that did not provably decode was never seen by OCR,
          // so the page stays uncovered whatever the render produced.
          ? finalizePageExtractionCoverageForDecode(coverage, decode)
          : finalizePageExtractionCoverage(
            coverage,
            textPages.has(coverage.page_number) && geometryPages.has(coverage.page_number)
              ? 'produced'
              : attempted ? 'abstained' : 'failed',
          ));
      }
      if (ocrPages.length > 0) {
        const byPage = new Map(evidencePageText.map((page) => [page.page_number, page] as const));
        for (const page of ocrPages) byPage.set(page.page_number, page);
        evidencePageText = [...byPage.values()].sort((left, right) => left.page_number - right.page_number);
        extractedText = combinePageTextEvidence(evidencePageText) ?? extractedText;
        // The document-level mode only becomes OCR recovery when native text is
        // not meaningful anywhere; page OCR inside a native document stays pdf_text.
        if (fullWeak && !meaningfulPdfText) extractionMode = 'ocr_recovery';
      }
      ocrElapsedMs = Date.now() - ocrStartedAt;
    }
    if (fallbackReason === 'page_coverage_pending') {
      fallbackReason = extractionMode === 'ocr_recovery'
        ? 'ocr_recovery_used_required_pages'
        : pagesRequiringOcr.length > 0
          ? 'ocr_recovery_attempted_but_empty'
          : 'page_coverage_found_no_ocr_required';
    }

    const textPreview: string | null =
      extractedText != null
        ? extractedText.length > MAX_PREVIEW_CHARS
          ? extractedText.slice(0, MAX_PREVIEW_CHARS)
          : extractedText
        : null;

    const unstructuredPartitionPromise = partitionWithUnstructured({
      bytes: cloneArrayBuffer(fileBytes),
      fileName,
      mimeType,
    });
    logPdf('pdfjs layout complete', {
      did_pdfjs_layout_run: true,
      layout_page_count: pdfLayout.page_count,
      layout_pages_parsed: pdfLayout.pages.length,
      layout_gaps: pdfLayout.gaps.map((g) => ({ id: g.id, category: g.category, severity: g.severity })),
    });
    const ocrLayoutMerge = mergeOcrFallbackLayout({
      nativeLayout: pdfLayout,
      ocrPages: ocrGeometryPages,
      ocrTextPageNumbers: evidencePageText
        .filter((page) => page.source_method === 'ocr')
        .map((page) => page.page_number),
      observationIdentity: pdfLayoutObservationIdentityContext,
    });
    // Structural text, table and form layers keep their established layout:
    // native precedence and OCR render pixels, which the OCR table geometry
    // heuristics depend on.
    const structuredLayout = ocrLayoutMerge.layout;
    // Priced-schedule reconstruction, its observations and recovery candidates
    // consume one reconciled page evidence representation in PDF points.
    const reconciledLayoutMerge = mergeOcrFallbackLayout({
      nativeLayout: pdfLayout,
      ocrPages: ocrGeometryPages,
      ocrTextPageNumbers: evidencePageText
        .filter((page) => page.source_method === 'ocr')
        .map((page) => page.page_number),
      observationIdentity: pdfLayoutObservationIdentityContext,
      representation: 'reconciled_pdf_points',
    });
    const reconciledLayout = reconciledLayoutMerge.layout;
    // Page text must describe the same representation as the page's layout.
    // Pages whose effective layout includes OCR take their text from that
    // reconciled layout. A page whose OCR evidence was fully absorbed by native
    // observations reverts to its native text, so text never claims OCR while
    // geometry stays native. Native-only pages keep their native text unchanged.
    const ocrLayoutPages = new Map(reconciledLayout.pages
      .filter((page) => page.source === 'ocr_fallback' || page.source === 'mixed')
      .map((page) => [page.page_number, page] as const));
    const nativeLayoutPages = new Set(reconciledLayout.pages
      .filter((page) => page.lines.length > 0 && !ocrLayoutPages.has(page.page_number))
      .map((page) => page.page_number));
    if (ocrGeometryPages.length > 0) {
      const nativeTextByPage = new Map(nativeEvidencePageText
        .map((page) => [page.page_number, page] as const));
      const byPage = new Map(evidencePageText.map((page) => [page.page_number, page] as const));
      // OCR text without word geometry never joined the layout; it stays as
      // text evidence and the merge records the geometry gap for that page.
      const ocrGeometryPageNumbers = new Set(ocrGeometryPages
        .filter((page) => page.words.length > 0).map((page) => page.page_number));
      for (const [pageNumber, current] of byPage) {
        if (current.source_method !== 'ocr' || !nativeLayoutPages.has(pageNumber)
          || !ocrGeometryPageNumbers.has(pageNumber)) continue;
        const native = nativeTextByPage.get(pageNumber);
        if (native) byPage.set(pageNumber, native);
        else byPage.delete(pageNumber);
      }
      for (const page of ocrLayoutPages.values()) {
        const text = page.lines.map((line) => line.text).filter(Boolean).join('\n').trim();
        if (text) {
          byPage.set(page.page_number, {
            page_number: page.page_number,
            text,
            source_method: 'ocr' as EvidenceSourceMethod,
          });
        }
      }
      evidencePageText = [...byPage.values()].sort((left, right) => left.page_number - right.page_number);
      if (ocrLayoutPages.size > 0 || evidencePageText.some((page) => page.source_method === 'ocr')) {
        extractedText = combinePageTextEvidence(evidencePageText) ?? extractedText;
      }
    }
    for (const page of reconciledLayout.pages) {
      const current = coverageByPage.get(page.page_number);
      if (current && page.effective_representation_digest) {
        coverageByPage.set(page.page_number, {
          ...current,
          page_representation_digest: page.effective_representation_digest,
        });
      }
    }
    const pageExtractionCoverageLayer: PageExtractionCoverageLayer = {
      parser_version: PAGE_EXTRACTION_COVERAGE_VERSION,
      representations: {
        priced_schedule_evidence: 'reconciled_pdf_points',
        structural_layers: 'legacy_render_pixels',
      },
      operator_guidance: {
        state: operatorGuidanceState,
        expected_pricing_pages: expectedPricingPages,
      },
      pages: [...coverageByPage.values()].sort((left, right) => left.page_number - right.page_number),
      performance: {
        native_extraction_ms: nativeExtractionCompletedAt - pdfExtractionStartedAt,
        preflight_ms: preflightCompletedAt - preflightStartedAt,
        ocr_ms: ocrElapsedMs,
        total_through_reconciliation_ms: Date.now() - pdfExtractionStartedAt,
        ocr_pages_attempted: ocrPagesAttempted,
      },
    };
    const pdfTextLayer = buildPdfTextExtraction({
      layout: structuredLayout,
      fallbackText: extractedText ?? textPreview ?? null,
      fallbackPages: evidencePageText,
    });
    const layoutLineKindCounts = countPdfLayoutLinesByKind(structuredLayout);
    const layoutPlainCombinedLength = computeLayoutPlainCombinedText(structuredLayout).length;
    const textLayerUsedFallbackTextOnlyGap = pdfTextLayer.gaps.some(
      (g) => g.category === 'fallback_text_only',
    );
    const pdfTableLayer = buildPdfTableExtraction({
      layout: structuredLayout,
    });
    // Native-table provenance (Gate 3): the tokens table cells were built from.
    const pdfTableObservationsLayer = buildPdfTableObservationsLayer({
      layout: structuredLayout, tables: pdfTableLayer.tables, context: pdfLayoutObservationIdentityContext,
    });
    // Qualification-capped, not raw gates: env alone cannot admit a
    // synthetic-only recovery type to candidate generation.
    const admittedRecoveryTypes = admittedRecoveryV2GenerationTypes(
      readRecoveryOperationalConfig(process.env, {
        emitWarnings: true, context: 'candidate_generation_admission',
      }),
    );
    // The effective evidence each page currently presents. A confirmed recovery
    // re-applies only to the exact evidence state a human reviewed, on a page
    // whose coverage is trusted; this is independent of candidate generation.
    const currentPageEvidence = Object.fromEntries(reconciledLayout.pages.map((page) => {
      const coverage = coverageByPage.get(page.page_number);
      const digest = page.effective_representation_digest
        ?? page.lines.flatMap((line) => line.tokens)
          .find((token) => token.observation_identity)?.observation_identity
          ?.page_representation_digest
        ?? null;
      return [page.page_number, {
        pageRepresentationDigest: digest,
        recoveryAllowed: coverage != null && coverageAllowsRecovery(coverage),
      }];
    }));
    const rulingLineInputs = ocrPageImages.length ? await (await import('@/lib/server/rulingLineRaster')).buildRulingLineInputsFromRenders({
      sourceBytes: fileBytes, renders: ocrPageImages, ocrPages: ocrGeometryPages,
    }) : [];
    const pricedScheduleInput = {
      layout: reconciledLayout,
      rulingLineInputs,
      rulingLineSourceSha256: sha256Hex(fileBytes),
      // Absent or empty leaves this call byte-identical to the one made before
      // recovery re-entry existed.
      confirmedRateObservations: recoveryContext?.confirmedRateObservations,
      confirmedRecoveryCandidates: recoveryContext?.confirmedRecoveryCandidates,
      confirmedHeaderSelections: recoveryContext?.confirmedHeaderSelections,
      currentPageEvidence,
      ...(admittedRecoveryTypes.length > 0
        && provenanceContext
        ? { recoveryCandidateBuildContext: {
            sourceDocumentId: provenanceContext.sourceDocumentId,
            sourceArtifactId: provenanceContext.sourceArtifactId,
            allowedRecoveryTypes: admittedRecoveryTypes,
            pageRepresentationDigestByPage: Object.fromEntries(
              reconciledLayout.pages.flatMap((page) => {
                if (!coverageAllowsRecovery(coverageByPage.get(page.page_number)!)) return [];
                const digest = page.effective_representation_digest
                  ?? page.lines.flatMap((line) => line.tokens)
                    .find((token) => token.observation_identity)?.observation_identity
                    ?.page_representation_digest;
                return digest ? [[page.page_number, digest]] : [];
              }),
            ),
          } }
        : {}),
    };
    let pricedScheduleReconstructionLayer = buildPagePricedScheduleReconstruction(pricedScheduleInput);
    let pdfLayoutObservationsLayer = buildPdfLayoutObservationsLayer({
      layout: reconciledLayout,
      reconstruction: pricedScheduleReconstructionLayer,
      context: pdfLayoutObservationIdentityContext,
    });
    if (customerHeaderMappingContext?.revisions.length && provenanceContext
      && customerHeaderMappingContext.documentType === metadata.document_type) {
      const assignments = prepareCustomerHeaderMappingAssignments({ mappingContext: customerHeaderMappingContext,
        reconstruction: pricedScheduleReconstructionLayer, observations: pdfLayoutObservationsLayer,
        sourceDocumentId: metadata.id, sourceArtifactId: provenanceContext.sourceArtifactId, currentPageEvidence });
      if (assignments.length) {
        pricedScheduleReconstructionLayer = buildPagePricedScheduleReconstruction({ ...pricedScheduleInput, customerHeaderMappings: assignments });
        pdfLayoutObservationsLayer = buildPdfLayoutObservationsLayer({ layout: reconciledLayout,
          reconstruction: pricedScheduleReconstructionLayer, context: pdfLayoutObservationIdentityContext });
      }
    }
    logPdf('pdf text layer built', {
      extracted_text_length: extractedText?.length ?? 0,
      text_preview_length: textPreview?.length ?? 0,
      pdf_text_page_count: pdfTextLayer.page_count,
      pdf_text_combined_length: pdfTextLayer.combined_text.length,
      layout_plain_combined_length: layoutPlainCombinedLength,
      layout_line_kind_counts: layoutLineKindCounts,
      layout_table_candidate_lines: layoutLineKindCounts.table_candidate ?? 0,
      ocr_layout_diagnostics: ocrLayoutMerge.diagnostics,
      text_layer_fallback_text_only_gap: textLayerUsedFallbackTextOnlyGap,
      pdf_table_count: pdfTableLayer.tables.length,
      pdf_text_gaps: pdfTextLayer.gaps.map((g) => ({ id: g.id, category: g.category, severity: g.severity })),
    });
    const pdfFormLayer = buildPdfFormExtraction({
      layout: structuredLayout,
    });
    const pdfEvidenceLayer = buildPdfEvidenceMap({
      sourceDocumentId: metadata.id,
      text: pdfTextLayer,
      tables: pdfTableLayer,
      forms: pdfFormLayer,
    });
    const unstructuredPartition = await unstructuredPartitionPromise;
    const parsedElementsLayer = unstructuredPartition
      ? mapUnstructuredElements({
          partition: unstructuredPartition,
          tables: pdfTableLayer,
        })
      : null;
    // If pdfjs layout produced strong text, do not label this run as "pdf_fallback" just because pdf-parse was weak.
    const layoutTextStrong = pdfTextLayer.combined_text.trim().length >= 500 && !isMostlyWhitespace(pdfTextLayer.combined_text);
    if ((extractionMode as PdfExtractionMode) === 'pdf_fallback' && layoutTextStrong) {
      logPdf('overriding pdf_fallback due to strong layout text', {
        prior_fallback_reason: fallbackReason,
        combined_text_length: pdfTextLayer.combined_text.length,
      });
      extractionMode = 'pdf_text';
      fallbackReason = 'layout_text_strong_overrode_fallback';
    }
    const fallbackPathUsed =
      (extractionMode as PdfExtractionMode) === 'pdf_fallback' || extractionMode === 'ocr_recovery';
    const combinedPdfGaps = dedupeGaps([
      ...pdfEvidenceLayer.gaps,
      ...(parsedElementsLayer?.gaps ?? []),
    ]);

    const nativeTextTotalLength = (nativePageTexts ?? []).reduce(
      (sum, t) => sum + (t?.length ?? 0),
      0,
    );
    const layoutTotalLineCount = structuredLayout.pages.reduce((n, p) => n + p.lines.length, 0);
    const syntheticEvidencePageCollapsed =
      evidencePageText.length === 0
      && textPreview != null
      && textPreview.trim().length > 0;

    let upstreamDiagnosticNote: string | null = null;
    if (layoutTotalLineCount > 0 && layoutPlainCombinedLength === 0) {
      upstreamDiagnosticNote =
        'layout_has_lines_but_plain_text_blocks_empty_fell_back_to_pdf_parse_or_ocr_string';
    }
    if (
      pdfTableLayer.tables.length === 0
      && (layoutLineKindCounts.table_candidate ?? 0) >= 4
    ) {
      upstreamDiagnosticNote = upstreamDiagnosticNote
        ? `${upstreamDiagnosticNote};table_candidate_lines_but_no_extracted_tables`
        : 'table_candidate_lines_present_but_zero_extracted_tables';
    }

    const upstreamExtractionDebug: Record<string, unknown> | null = contractDebugEnabled
      ? {
          source_mode: extractionMode,
          contract_like: ocrEligible,
          pdf_parse_full_length: extractedTextFull?.length ?? 0,
          pdf_parse_full_weak: fullWeak,
          pdf_parse_partial_length: pdfParsePartialLength,
          pdf_parse_partial_weak: partialWeak,
          pdf_text_length: extractedText?.length ?? 0,
          pdf_text_preview_length: textPreview?.length ?? 0,
          native_page_text_page_count: nativePageTexts?.length ?? 0,
          native_text_total_length: nativeTextTotalLength,
          native_page_text_available: Boolean(nativePageTexts && nativePageTexts.length > 0),
          ocr_text_length: ocrCombinedTextLength,
          ocr_evidence_page_count: ocrEvidencePageCount,
          ocr_pages_attempted: ocrPagesAttempted,
          ocr_confidence_avg: ocrConfidenceAvg,
          ocr_trigger_reason: ocrTriggerReason,
          did_attempt_ocr: didAttemptOcr,
          did_attempt_ocr_primary: didAttemptOcrPrimary,
          did_attempt_ocr_targeted: didAttemptOcrTargeted,
          pdfjs_page_count: pdfLayout.page_count,
          layout_pages_parsed: pdfLayout.pages.length,
          layout_total_line_count: layoutTotalLineCount,
          layout_line_kind_counts: layoutLineKindCounts,
          layout_plain_combined_length: layoutPlainCombinedLength,
          ocr_layout_diagnostics: ocrLayoutMerge.diagnostics,
          pdf_text_layer_combined_length: pdfTextLayer.combined_text.length,
          text_layer_fallback_text_only_gap: textLayerUsedFallbackTextOnlyGap,
          parsed_elements_present: Boolean(parsedElementsLayer),
          parsed_elements_count: parsedElementsLayer?.element_count ?? 0,
          parsed_elements_status: parsedElementsLayer?.status ?? null,
          table_count: pdfTableLayer.tables.length,
          table_candidate_line_count: layoutLineKindCounts.table_candidate ?? 0,
          synthetic_evidence_page_collapsed: syntheticEvidencePageCollapsed,
          fallback_path_used: fallbackPathUsed,
          fallback_reason: fallbackPathUsed ? fallbackReason : null,
          upstream_diagnostic_note: upstreamDiagnosticNote,
          table_candidates: pdfTableLayer.tables.map((t) => ({
            id: t.id,
            page: t.page_number,
            headers: t.headers,
            row_count: t.rows.length,
          })),
          native_page_text_lengths: nativePageTexts
            ? nativePageTexts.slice(0, 25).map((t, idx) => ({
                page_number: idx + 1,
                text_length: t?.length ?? 0,
              }))
            : null,
        }
      : null;

    // If OCR ran, we must not return `text_preview: null` even if OCR was imperfect.
    if (textPreview != null && (textPreview.length > 0 || didAttemptOcr)) {
      logPdf('building extraction payload (primary pdf path)', {
        extraction_mode: extractionMode,
        fallback_reason: fallbackPathUsed ? fallbackReason : null,
        evidence_page_text_count: evidencePageText.length,
        synthetic_evidence_page_collapsed: syntheticEvidencePageCollapsed,
        will_persist_parsed_elements_v1: Boolean(parsedElementsLayer),
        will_persist_content_layers_v1: true,
        pdf_evidence_object_count: pdfEvidenceLayer.evidence.length,
      });
      const payload = buildBase(metadata, extractionMode, textPreview);
      payload.file.mime_type = mimeType ?? 'application/pdf';
      payload.file.size_bytes = size;
      applyPdfExtractionMetadata(payload, {
        extraction_mode: extractionMode,
        ocr_trigger_reason: ocrTriggerReason,
        ocr_pages_attempted: ocrPagesAttempted,
        ocr_confidence_avg: ocrConfidenceAvg,
        canonical_persisted: false,
        gate_context: {
          contract_like: ocrEligible,
          full_weak: fullWeak,
          meaningful_pdf_text: meaningfulPdfText,
          fallback_allowed: fallbackAllowed,
          fallback_reason: fallbackPathUsed ? fallbackReason : null,
        },
      });
      if (upstreamExtractionDebug) {
        (payload.extraction as Record<string, unknown>).debug_contract = upstreamExtractionDebug;
      }
      const classification = await classifyDocumentFamily({
        documentType: metadata.document_type ?? null,
        fileName,
        title: metadata.title ?? null,
        mimeType,
        textPreview: extractedText ?? textPreview,
        tableHeaders: extractPdfTableHeaders(pdfTableLayer),
        sectionLabels: extractPdfSectionLabels({
          text: pdfTextLayer,
          tables: pdfTableLayer,
        }),
      });
      applyInstructorClassification(payload, classification);
      applyPdfContentLayers(payload, {
        text: pdfTextLayer,
        tables: pdfTableLayer,
        pricedScheduleReconstruction: pricedScheduleReconstructionLayer,
        layoutObservations: pdfLayoutObservationsLayer,
        tableObservations: pdfTableObservationsLayer,
        forms: pdfFormLayer,
        pdfEvidenceLayer,
        parsedElementsLayer,
        layoutDiagnostics: reconciledLayoutMerge.diagnostics,
        pageExtractionCoverage: pageExtractionCoverageLayer,
      });
      applyDerivedFields(payload, extractedText ?? '');
      const extractionAssist = await maybeAssistTypedExtraction({
        detectedDocumentType: payload.fields.detected_document_type ?? null,
        currentTypedFields: payload.fields.typed_fields ?? null,
        extractionConfidence: pdfEvidenceLayer.confidence,
        gaps: combinedPdfGaps,
        textPreview: extractedText ?? textPreview,
        sectionLabels: extractPdfSectionLabels({
          text: pdfTextLayer,
          tables: pdfTableLayer,
        }),
        tableHeaders: extractPdfTableHeaders(pdfTableLayer),
        formLabels: extractPdfFormLabels(pdfFormLayer),
      });
      if (extractionAssist.snapshot) {
        ensureAiAssist(payload).extraction_assist = extractionAssist.snapshot;
      }
      const fallbackPageText: PageTextEvidence[] =
        evidencePageText.length > 0
          ? evidencePageText
          : (textPreview != null && textPreview.trim().length > 0)
            ? [{
                page_number: 1,
                text: textPreview,
                source_method: extractionMode === 'pdf_text' ? 'pdf_text' : 'ocr',
                physical_page_mapping_origin: 'synthetic_unlocated',
              } as PageTextEvidence]
            : [];
      payload.extraction.evidence_v1 = buildEvidenceV1({
        pageText: fallbackPageText,
        documentTypeHint: payload.fields.detected_document_type ?? null,
        layoutCombinedText: pdfTextLayer.combined_text,
      });
      attachTypedFieldClaimSpans(payload);
      // Always log fallback selection reason at least once, even if debug is off.
      if (!pdfDebug && fallbackPathUsed) {
        const contentLayers = payload.extraction.content_layers_v1 as
          | { pdf?: { evidence?: unknown } }
          | undefined;
        const pdfEvidence = contentLayers?.pdf?.evidence;
        const pdfEvidenceCount = Array.isArray(pdfEvidence) ? pdfEvidence.length : null;
        console.warn(`[pdf-extract] selected ${extractionMode}`, {
          fileName,
          extraction_mode: extractionMode,
          fallback_reason: fallbackReason,
          extracted_text_length: extractedText?.length ?? 0,
          page_count: pdfLayout.page_count,
          ocr_trigger_reason: ocrTriggerReason,
          ocr_pages_attempted: ocrPagesAttempted,
          ocr_confidence_avg: ocrConfidenceAvg,
          native_page_text_lengths: nativePageTexts
            ? nativePageTexts.slice(0, 25).map((t, idx) => ({
                page_number: idx + 1,
                text_length: t?.length ?? 0,
              }))
            : [],
          native_page_text_count: nativePageTexts?.length ?? 0,
          layout_pages_parsed: pdfLayout.pages.length,
          pdf_text_combined_length: pdfTextLayer.combined_text.length,
          pdf_evidence_object_count: pdfEvidenceCount,
          evidence_v1_page_text_count: fallbackPageText.length,
          parsed_elements_v1_present: Boolean(payload.extraction.parsed_elements_v1),
          content_layers_v1_present: Boolean(payload.extraction.content_layers_v1),
        });
      }
      if (fallbackPathUsed) {
        payload.summary =
          extractionMode === 'ocr_recovery'
            ? 'File received; weak native PDF text triggered recovery OCR.'
            : 'File received; PDF extraction is not yet deeply parsed server-side.';
      }
      return withLocatedOcrObservations(payload);
    }

    const payload = buildBase(metadata, 'pdf_fallback', null);
    payload.file.mime_type = mimeType ?? 'application/pdf';
    payload.file.size_bytes = size;
    applyPdfExtractionMetadata(payload, {
      extraction_mode: 'pdf_fallback',
      ocr_trigger_reason: ocrTriggerReason,
      ocr_pages_attempted: ocrPagesAttempted,
      ocr_confidence_avg: ocrConfidenceAvg,
      canonical_persisted: false,
      gate_context: {
        contract_like: ocrEligible,
        full_weak: fullWeak,
        meaningful_pdf_text: meaningfulPdfText,
        fallback_allowed: fallbackAllowed,
        fallback_reason: fallbackReason,
      },
    });
    if (upstreamExtractionDebug) {
      (payload.extraction as Record<string, unknown>).debug_contract = {
        ...upstreamExtractionDebug,
        null_text_preview_path: true,
        synthetic_evidence_page_collapsed: false,
      };
    }
    payload.summary =
      'File received; PDF extraction is not yet deeply parsed server-side.';
    const classification = await classifyDocumentFamily({
      documentType: metadata.document_type ?? null,
      fileName,
      title: metadata.title ?? null,
      mimeType,
      textPreview: extractedText ?? textPreview,
      tableHeaders: extractPdfTableHeaders(pdfTableLayer),
      sectionLabels: extractPdfSectionLabels({
        text: pdfTextLayer,
        tables: pdfTableLayer,
      }),
    });
    applyInstructorClassification(payload, classification);
    applyPdfContentLayers(payload, {
      text: pdfTextLayer,
      tables: pdfTableLayer,
      pricedScheduleReconstruction: pricedScheduleReconstructionLayer,
      layoutObservations: pdfLayoutObservationsLayer,
      tableObservations: pdfTableObservationsLayer,
      forms: pdfFormLayer,
      pdfEvidenceLayer,
      parsedElementsLayer,
      layoutDiagnostics: reconciledLayoutMerge.diagnostics,
      pageExtractionCoverage: pageExtractionCoverageLayer,
    });
    applyDerivedFields(payload, extractedText ?? textPreview ?? '');
    const extractionAssist = await maybeAssistTypedExtraction({
      detectedDocumentType: payload.fields.detected_document_type ?? null,
      currentTypedFields: payload.fields.typed_fields ?? null,
      extractionConfidence: pdfEvidenceLayer.confidence,
      gaps: combinedPdfGaps,
      textPreview: extractedText ?? textPreview,
      sectionLabels: extractPdfSectionLabels({
        text: pdfTextLayer,
        tables: pdfTableLayer,
      }),
      tableHeaders: extractPdfTableHeaders(pdfTableLayer),
      formLabels: extractPdfFormLabels(pdfFormLayer),
    });
    if (extractionAssist.snapshot) {
      ensureAiAssist(payload).extraction_assist = extractionAssist.snapshot;
    }
    payload.extraction.evidence_v1 = buildEvidenceV1({
      pageText: evidencePageText,
      documentTypeHint: payload.fields.detected_document_type ?? null,
      layoutCombinedText: pdfTextLayer.combined_text,
    });
    attachTypedFieldClaimSpans(payload);
    if (pdfDebug) {
      const contentLayers = payload.extraction.content_layers_v1 as
        | { pdf?: { evidence?: unknown } }
        | undefined;
      const pdfEvidence = contentLayers?.pdf?.evidence;
      const evidenceCount = Array.isArray(pdfEvidence) ? pdfEvidence.length : 0;
      logPdf('building extraction payload (null text preview path)', {
        extraction_mode: payload.extraction.mode,
        fallback_reason:
          payload.extraction.mode === 'pdf_fallback' || payload.extraction.mode === 'ocr_recovery'
            ? (fallbackReason ?? 'missing_text_preview')
            : null,
        evidence_page_text_count: evidencePageText.length,
        evidence_v1_page_text_count: evidencePageText.length,
        pdf_evidence_object_count: evidenceCount,
        will_persist_parsed_elements_v1: Boolean(payload.extraction.parsed_elements_v1),
        will_persist_content_layers_v1: Boolean(payload.extraction.content_layers_v1),
      });
    }
    return withLocatedOcrObservations(payload);
  }

  if (isSpreadsheet(fileName, mimeType)) {
    console.log('[documents/process][spreadsheet] workbook parse start', {
      documentId: metadata.id,
      fileName,
      mimeType,
    });
    const workbook = await parseWorkbook(cloneArrayBuffer(fileBytes));
    console.log('[documents/process][spreadsheet] workbook parse complete', {
      documentId: metadata.id,
      sheetCount: workbook.sheet_count,
      parsedSheets: workbook.sheets.length,
      rowLimitReached: workbook.row_limit_reached === true,
    });
    const detectedSheets = detectSheets(workbook);
    const explicitDocumentType = (metadata.document_type ?? '').trim().toLowerCase();
    const transactionDataRequested = explicitDocumentType === 'transaction_data';
    if (transactionDataRequested) {
      console.log('[documents/process][spreadsheet] normalizeTransactionData start', {
        documentId: metadata.id,
        detectedSheets: detectedSheets.sheets.length,
      });
    }
    const transactionData = transactionDataRequested
      ? normalizeTransactionData({
          workbook,
          detectedSheets,
        })
      : null;
    if (transactionDataRequested) {
      console.log('[documents/process][spreadsheet] normalizeTransactionData complete', {
        documentId: metadata.id,
        rowCount: transactionData?.row_count ?? 0,
        processedSheets: transactionData?.processed_sheet_names?.length ?? 0,
      });
    }
    const ticketExport = transactionDataRequested
      ? null
      : normalizeTicketExport({
          workbook,
          detectedSheets,
        });
    const spreadsheetEvidence = buildSpreadsheetEvidence({
      sourceDocumentId: metadata.id,
      workbook,
      detectedSheets,
      ticketExport,
      transactionData,
    });
    const textPreview = workbook.workbook_text_preview || null;
    const payload = buildBase(metadata, 'spreadsheet', textPreview);
    payload.file.mime_type = mimeType;
    payload.file.size_bytes = size;
    if (transactionDataRequested) {
      payload.fields.detected_document_type = 'transaction_data';
      payload.extraction.detected_document_type = 'transaction_data';
    } else if (!payload.fields.detected_document_type && ticketExport) {
      payload.fields.detected_document_type = 'ticket';
      payload.extraction.detected_document_type = 'ticket';
    }
    const classification = await classifyDocumentFamily({
      documentType: payload.fields.detected_document_type ?? metadata.document_type ?? null,
      fileName,
      title: metadata.title ?? null,
      mimeType,
      textPreview,
      tableHeaders: detectedSheets.sheets.map((sheet) => sheet.sheet_name),
    });
    applyInstructorClassification(payload, classification);
    if (transactionDataRequested) {
      payload.fields.detected_document_type = 'transaction_data';
      payload.extraction.detected_document_type = 'transaction_data';
    }
    if (textPreview) {
      applyDerivedFields(payload, textPreview);
    }
    if (transactionData) {
      payload.extraction.evidence_v1 = {
        parser_version: 'evidence_v1',
        page_text: [],
        structured_fields: {
          source_type: transactionData.source_type,
          row_count: transactionData.row_count,
          sheet_names: transactionData.sheet_names,
          header_map: transactionData.header_map,
          inferred_project_name: transactionData.inferred_project_name,
          inferred_invoice_numbers: transactionData.inferred_invoice_numbers,
          inferred_date_range: transactionData.inferred_date_range,
          detected_metric_columns: transactionData.detected_metric_columns,
          detected_code_columns: transactionData.detected_code_columns,
          detected_amount_columns: transactionData.detected_amount_columns,
          transaction_data_records: transactionData.records,
          transaction_data_summary: transactionData.summary,
          transaction_data_rollups: transactionData.rollups,
          total_extended_cost: transactionData.rollups.total_extended_cost,
          total_transaction_quantity: transactionData.rollups.total_transaction_quantity,
          total_tickets: transactionData.rollups.total_tickets,
          total_cyd: transactionData.rollups.total_cyd,
          invoiced_ticket_count: transactionData.rollups.invoiced_ticket_count,
          distinct_invoice_count: transactionData.rollups.distinct_invoice_count,
          total_invoiced_amount: transactionData.rollups.total_invoiced_amount,
          uninvoiced_line_count: transactionData.rollups.uninvoiced_line_count,
          eligible_count: transactionData.rollups.eligible_count,
          ineligible_count: transactionData.rollups.ineligible_count,
          distinct_rate_codes: transactionData.rollups.distinct_rate_codes,
          distinct_invoice_numbers: transactionData.rollups.distinct_invoice_numbers,
          distinct_service_items: transactionData.rollups.distinct_service_items,
          distinct_materials: transactionData.rollups.distinct_materials,
          project_operations_overview: transactionData.summary.project_operations_overview,
          invoice_readiness_summary: transactionData.summary.invoice_readiness_summary,
          rows_with_missing_rate_code: transactionData.rollups.rows_with_missing_rate_code,
          rows_with_missing_invoice_number: transactionData.rollups.rows_with_missing_invoice_number,
          rows_with_missing_quantity: transactionData.rollups.rows_with_missing_quantity,
          rows_with_missing_extended_cost: transactionData.rollups.rows_with_missing_extended_cost,
          rows_with_zero_cost: transactionData.rollups.rows_with_zero_cost,
          rows_with_extreme_unit_rate: transactionData.rollups.rows_with_extreme_unit_rate,
          grouped_by_rate_code: transactionData.rollups.grouped_by_rate_code,
          grouped_by_invoice: transactionData.rollups.grouped_by_invoice,
          grouped_by_site_material: transactionData.rollups.grouped_by_site_material,
          grouped_by_service_item: transactionData.rollups.grouped_by_service_item,
          grouped_by_material: transactionData.rollups.grouped_by_material,
          grouped_by_site_type: transactionData.rollups.grouped_by_site_type,
          grouped_by_disposal_site: transactionData.rollups.grouped_by_disposal_site,
          outlier_rows: transactionData.rollups.outlier_rows,
          dms_fds_lifecycle_summary: transactionData.summary.dms_fds_lifecycle_summary,
          boundary_location_review: transactionData.summary.boundary_location_review,
          distance_from_feature_review: transactionData.summary.distance_from_feature_review,
          debris_class_at_disposal_site_review: transactionData.summary.debris_class_at_disposal_site_review,
          mileage_review: transactionData.summary.mileage_review,
          load_call_review: transactionData.summary.load_call_review,
          linked_mobile_load_consistency_review: transactionData.summary.linked_mobile_load_consistency_review,
          truck_trip_time_review: transactionData.summary.truck_trip_time_review,
          detected_header_map: transactionData.summary.detected_header_map,
          detected_sheet_names: transactionData.summary.detected_sheet_names,
          inferred_date_range_start: transactionData.summary.inferred_date_range_start,
          inferred_date_range_end: transactionData.summary.inferred_date_range_end,
        },
        section_signals: {},
      };
    }
    payload.extraction.content_layers_v1 = {
      parser_version: 'content_layers_v1',
      source_kind: 'xlsx',
      spreadsheet: {
        workbook,
        detected_sheets: detectedSheets,
        normalized_ticket_export: ticketExport,
        normalized_transaction_data: transactionData,
        evidence: spreadsheetEvidence.evidence,
        confidence: spreadsheetEvidence.confidence,
        gaps: spreadsheetEvidence.gaps,
      },
    };
    payload.summary = transactionData
      ? 'Workbook parsed with transaction-data normalization.'
      : ticketExport
        ? 'Workbook parsed with ticket-export normalization.'
        : 'Workbook parsed into structured sheet evidence.';
    return withoutLocatedOcrObservations(payload);
  }

  const payload = buildBase(metadata, 'binary_fallback', null);
  payload.file.mime_type = mimeType;
  payload.file.size_bytes = size;
  return withUnsupportedPageTopology(payload);
}
