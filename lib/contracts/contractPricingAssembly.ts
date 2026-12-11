import type { ContractRateScheduleRow } from '@/lib/contracts/types';
import type { HumanReviewReceipt } from '@/lib/humanFactAssertions/humanReviewReceipt';
import { normalizeTableCellGeometry, type GeometryCellRef } from '@/lib/extraction/tableGeometry';
import { collapseToAlphanumericTokens } from '@/lib/contracts/dedupeKeyNormalization';
import { normalizeDashCharacters } from '@/lib/contracts/textCleanupPrimitives';
import {
  parseContractRateAuthority,
  rateWithheldByAuthority,
  type ContractRateAuthority,
} from '@/lib/contracts/rateAuthority';
import {
  parseAuthoredPricingDimensions,
  pricingDistanceDisplayLabel,
  pricingRouteDisplayLabel,
  pricingSizeRangeKey,
  readContractPricingSizeEvidence,
  toLegacyContractPricingDimensions,
  type ParsedPricingDimensions,
} from '@/lib/contracts/pricingDimensions';

export type ContractPricingAssemblyConfidence = 'high' | 'medium' | 'low' | 'needs_review';
export type ContractPricingSourceKind =
  | 'canonical'
  | 'typed_fields'
  | 'exhibit_a_table'
  | 'exhibit_a_text_recovery'
  | 'tdot_appendix_b_stitched_table'
  | 'mdot_section_905_bid_schedule'
  | 'professional_services_table'
  | 'rate_schedule'
  | 'fallback'
  /** An operator asserted this row for a source region extraction did not price (B3). */
  | 'human_reviewed_assertion';
export type ContractPricingSourceQuality = 'clean' | 'partial' | 'fallback' | 'junk';
type ContractPricingDescriptionQuality = 'readable' | 'partial' | 'damaged';
export type ContractRateDescriptionDisplayQuality = 'clean' | 'partial' | 'damaged';
export type ContractRateDescriptionStateHint = 'confirmed' | 'derived' | 'needs_review';

export type ContractRateDescriptionDisplayCleanup = {
  displayDescription: string;
  descriptionQuality: ContractRateDescriptionDisplayQuality;
  stateHint: ContractRateDescriptionStateHint;
  viaTokenRejoinFallback: boolean;
};

// A record of a row that selectOperatorFacingRows discarded in favor of this
// row at the cross-pipeline merge boundary, so the decision is auditable
// instead of the loser silently vanishing. Attached to the surviving row.
//
// comparisonMethod is always 'content_key' today: a real geometric/coordinate
// same-cell signal ('geometric', reserved here for that future case) was
// investigated and found unrecoverable without a much larger extraction-layer
// rework -- PdfTableRow/PdfTable have no bounding box at all, PdfTableCell's
// x_min/x_max is dropped by the canonical-assembler adapter before it reaches
// row construction, and per-pipeline table indices are computed independently
// so they aren't comparable across pipelines even where geometry does exist.
// Recording the method explicitly (rather than defaulting to geometric-looking
// confidence) keeps this honest: every decision today is a content-key match,
// not a verified same-physical-cell match.
export type ContractPricingRowMergeComparisonMethod = 'content_key' | 'geometric';

export type ContractPricingRowMergeDiagnostic = {
  droppedRowId: string;
  droppedSourceKind: ContractPricingSourceKind | null;
  droppedSourceAnchor: string | null;
  droppedRate: number | null;
  droppedDescription: string;
  /** The dropped row's immutable observed text, retained as merge evidence. */
  droppedSourceDescription?: string | null;
  droppedQualityScore: number;
  winningRowId: string;
  winningQualityScore: number;
  /**
   * `authored_equivalence_collapse` means a repository-authored correction
   * explicitly asserted the two rows are one physical item. The other reasons
   * are naturally deduced from matching source fields.
   */
  reason:
    | 'dedupe_key_collision'
    | 'trusted_coverage_suppression'
    | 'trusted_description_slot_suppression'
    | 'authored_equivalence_collapse';
  /** The equivalence class, when the merge was correction-authorized. */
  authoredEquivalenceKey?: string | null;
  comparisonMethod: ContractPricingRowMergeComparisonMethod;
};

export type ContractPricingAssemblyRow = {
  headerSemantics?: ContractRateScheduleRow['header_semantics'];
  /**
   * Present only on a row an operator asserted for a source region extraction
   * did not price (Forgewing resolution layer B3). Audit metadata: the row's
   * values ARE the human-reviewed values, and this receipt says so.
   */
  humanReview?: HumanReviewReceipt;
  /**
   * Whether `rate` is pricing authority, carried from the source row. A
   * `review_required` row has no rate until a person reviews its region.
   */
  rateAuthority?: ContractRateAuthority;
  /**
   * The row's own physical identity, verbatim from extraction. NOT unique
   * across documents: two uploads of one PDF mint identical `row_id`s, so this
   * must never be used alone as a semantic key. See
   * {@link contractPricingScopedRowId}.
   */
  id: string;
  /**
   * The document this row was actually read from.
   *
   * Carried per row rather than inferred from an assembly-wide governing
   * document, so a row assembled from an attached price sheet anchors its
   * evidence to that price sheet and not to the contract.
   */
  sourceDocumentId: string | null;
  /**
   * Content-addressed logical source formed only from an immutable source SHA.
   * This never replaces the physical document id above.
   */
  logicalSourceIdentity?: string | null;
  /** Every physical document record represented by this logical row. */
  sourceAliasDocumentIds?: readonly string[];
  /**
   * The description exactly as the source row published it, before any display
   * cleanup ran.
   *
   * `description` below is the OPERATOR-FACING value: it may be recovered,
   * rewritten, or replaced by the `Raw row needs review` sentinel when the
   * display heuristic judges the row unreadable. That sentinel is a display
   * decision, not source truth, and semantic identity must never be built from
   * it — two different line items ("Mobilization", "Maintenance of Traffic")
   * both collapse onto it and become indistinguishable.
   *
   * This field is therefore the only channel that survives display cleanup, and
   * it is read from `row.description` alone. It is deliberately NOT recovered
   * from `rawText`, `raw_cells`, category, rate code, neighbouring rows, or a
   * correction's display text: a fallback would manufacture source truth that
   * was never observed. `null` means the source genuinely published none.
   */
  sourceDescription: string | null;
  /**
   * Explicit authored assertion that this row and any other row carrying the
   * same key are one physical pricing item, permitting assembly grain to
   * collapse them across otherwise-distinct source identities.
   *
   * `null` for essentially every row: ordinary grain preserves distinct
   * document-scoped source observations, and equivalence is the exception. It
   * is emitted only by a repository-authored correction rule that states the
   * equality outright — never derived from display text, description
   * similarity, equal rates or units, category, page, or ordering.
   *
   * Deliberately NOT part of billing identity or `sourceDescription`.
   */
  authoredEquivalenceKey: string | null;
  category: string | null;
  description: string;
  route: string | null;
  distanceBand: string | null;
  sizeBand?: string | null;
  /** Source-neutral typed interpretation; legacy display fields remain above. */
  pricingDimensions?: ParsedPricingDimensions;
  pricingDimensionSources?: {
    readonly route: 'structured' | 'source_text' | 'authored_correction' | 'unresolved';
    readonly distance: 'structured' | 'source_text' | 'authored_correction' | 'unresolved';
  };
  unit: string | null;
  rate: number | null;
  quantity?: number | null;
  quantityText?: string | null;
  totalAmount?: number | null;
  page: number | null;
  sourceAnchor: string | null;
  confidence: ContractPricingAssemblyConfidence;
  sourceKind?: ContractPricingSourceKind;
  sourceQuality?: ContractPricingSourceQuality;
  authoredValueCorrection: boolean;
  rawText?: string;
  geometryRefs?: GeometryCellRef[];
  mergeDiagnostics?: ContractPricingRowMergeDiagnostic[];
};

export type ContractPricingAssemblySourceOptions = {
  canonicalRows?: readonly unknown[] | null;
  typedRows?: readonly unknown[] | null;
  /**
   * Effective category fallbacks used only while constructing the coordinated
   * selected-row candidate. Candidate visibility still follows the source row's
   * native singleton behavior.
   */
  selectedCategoryBySourceRow?: ReadonlyMap<ContractPricingSourceRowIdentity, string>;
};

declare const contractPricingSourceRowIdentityBrand: unique symbol;

export type ContractPricingSourceRowIdentity = string & {
  readonly [contractPricingSourceRowIdentityBrand]: true;
};

export type ContractPricingAssemblySourceScope = {
  readonly documentId: string;
  readonly sourceVersionIdentity: string | null;
};

export type ContractPricingAssemblyInputRole =
  | 'typed_source'
  | 'canonical_source'
  | 'authoritative_rate_schedule'
  | 'structural_candidate';

export type ContractPricingRateScheduleInputRole = Extract<
  ContractPricingAssemblyInputRole,
  'authoritative_rate_schedule' | 'structural_candidate'
>;

export type ContractPricingAssemblyResult = Readonly<{
  selectedRows: readonly ContractPricingAssemblyRow[];
  candidatesBySourceRow: ReadonlyMap<
    ContractPricingSourceRowIdentity,
    readonly ContractPricingAssemblyRow[]
  >;
}>;

export type ContractPricingCandidateLookupResult =
  | Readonly<{
      state: 'candidates';
      candidates: readonly ContractPricingAssemblyRow[];
    }>
  | Readonly<{
      state: 'no_visible_candidate';
    }>
  | Readonly<{
      state: 'identity_miss';
    }>;

export class ContractPricingSourceIdentityCollisionError extends Error {
  readonly code = 'contract_pricing_source_identity_collision';

  constructor(readonly sourceRowIdentity: ContractPricingSourceRowIdentity) {
    super(`Contract pricing source identity collision: ${sourceRowIdentity}`);
    this.name = 'ContractPricingSourceIdentityCollisionError';
  }
}

function clean(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0
    ? value.replace(/\s+/g, ' ').trim()
    : null;
}

function titleCategory(value: string | null): string | null {
  if (!value) return null;
  return value
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function escapeRegExp(value: string): string {
  return value.replace(/[\\^$*+?.()|[\]{}]/g, '\\$&');
}

const ALLOWED_CATEGORIES = [
  'Vegetative Collect, Remove & Haul',
  'C&D Collect, Remove & Haul',
  'Management & Reduction',
  'Final Disposal',
  'Tree Operations',
  'Equipment',
  'Personnel',
  'Specialty Removal',
] as const;

type AllowedCategory = (typeof ALLOWED_CATEGORIES)[number];

const EXPECTED_CATEGORY_COUNTS: Record<AllowedCategory, number> = {
  'Vegetative Collect, Remove & Haul': 9,
  'C&D Collect, Remove & Haul': 5,
  'Management & Reduction': 5,
  'Final Disposal': 8,
  'Tree Operations': 10,
  'Specialty Removal': 16,
  Personnel: 9,
  Equipment: 51,
};

const MANAGEMENT_PREPARATION_DESCRIPTION =
  'Preparation, Management, and segregating materials from recovery at DMS';

const PAGE_CATEGORY_EXPECTATIONS: Record<number, readonly AllowedCategory[]> = {
  8: [
    'Vegetative Collect, Remove & Haul',
    'C&D Collect, Remove & Haul',
    'Management & Reduction',
    'Final Disposal',
  ],
  9: ['Tree Operations', 'Specialty Removal'],
  10: ['Specialty Removal', 'Personnel', 'Equipment'],
  11: ['Personnel', 'Equipment'],
};

function normalizeCategoryKey(value: string): string {
  return normalizeOcrText(value)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function allowedCategoryFromText(value: string | null): AllowedCategory | null {
  if (!value) return null;
  const key = normalizeCategoryKey(value);
  const aliases: Array<[RegExp, AllowedCategory]> = [
    [/\bvegetative\b.*\bcollect\b.*\bremove\b.*\bha?ul\b/, 'Vegetative Collect, Remove & Haul'],
    [/\b(c\s?d|c and d|construction demolition)\b.*\bcollect\b.*\bremove\b.*\bha?ul\b/, 'C&D Collect, Remove & Haul'],
    [/\bmanagement\b.*\breduction\b/, 'Management & Reduction'],
    [/\bfinal\b.*\bdisposal\b/, 'Final Disposal'],
    [/\btree\b.*\boperations\b/, 'Tree Operations'],
    [/\bequipment\b/, 'Equipment'],
    [/\bpersonnel\b/, 'Personnel'],
    [/\bspecialty\b.*\bremoval\b/, 'Specialty Removal'],
  ];

  for (const [pattern, category] of aliases) {
    if (pattern.test(key)) return category;
  }

  return null;
}

const ALLOWED_CATEGORY_TAXONOMY_KEYS: Record<AllowedCategory, string> = {
  'Vegetative Collect, Remove & Haul': 'vegetative_removal',
  'C&D Collect, Remove & Haul': 'construction_demolition',
  'Management & Reduction': 'management_reduction',
  'Final Disposal': 'final_disposal',
  'Tree Operations': 'tree_operations',
  Equipment: 'equipment',
  Personnel: 'personnel',
  'Specialty Removal': 'specialty_removal',
};

/**
 * Maps assembler-canonical category text (ALLOWED_CATEGORIES, the sole canonical
 * rate-category taxonomy) onto the snake_case keys consumed by rateTaxonomy.ts /
 * billingKeys.ts. Returns null when the text doesn't resolve to an allowed category,
 * so callers can fall back to legacy heuristic inference for pre-assembly rows.
 */
export function canonicalTaxonomyKeyForAllowedCategory(value: string | null): string | null {
  const allowedCategory = allowedCategoryFromText(value);
  return allowedCategory ? ALLOWED_CATEGORY_TAXONOMY_KEYS[allowedCategory] : null;
}

function isRomanNumeralOnly(value: string): boolean {
  return /^(?:[ivxlcdm]+)$/i.test(value.trim());
}

function isNoisyCategory(value: string | null): boolean {
  if (!value) return true;
  const normalized = normalizeOcrText(value);
  const key = normalizeCategoryKey(normalized);
  if (!key) return true;
  if (/^\d+$/.test(key)) return true;
  if (isRomanNumeralOnly(normalized)) return true;
  if (/^[\W_]+$/.test(normalized)) return true;
  if (/\bfrom\s+unincorporated\s+neighborhood\b/i.test(normalized)) return true;
  if (/\bdiameter\s+[a-z]\b/i.test(normalized)) return true;
  if (/\b(page|category|description|unit|rate|table|row|pdf\s+text\s+block)\b/i.test(normalized)) {
    return true;
  }
  if (/[|[\]{}<>_]/.test(normalized)) return true;
  if (/\$\s*[\d,]+(?:\.\d{1,2})?/.test(normalized)) return true;
  if (/\b(row\s+to\s+dms|dms\s+to\s+fds|miles?|cubic\s+yard|yard|ton|hour)\b/i.test(normalized)) {
    return true;
  }
  return false;
}

export function parseContractPricingRate(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;
  if (/\bpass\s*through\b|\bpassthrough\b/i.test(value)) return null;
  const currencyMatches = value.match(/[$#§]\s*[\d,]+(?:\.\d{1,4})?/g) ?? [];
  if (currencyMatches.length > 1) return null;
  if (currencyMatches.length === 1) {
    const parsedCurrency = Number.parseFloat((currencyMatches[0] ?? '').replace(/[$#§,\s]/g, ''));
    return Number.isFinite(parsedCurrency) ? parsedCurrency : null;
  }
  const match = value.match(/\$?\s*(-?[\d,]+(?:\.\d{1,4})?)/);
  if (!match) return null;
  const parsed = Number.parseFloat((match[1] ?? '').replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatContractPricingRate(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return 'Unavailable';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function normalizeOcrText(value: string): string {
  return normalizeDashCharacters(value)
    .replace(/\u2192/g, ' to ')
    .replace(/\bMilesfrom\b/gi, 'Miles from')
    .replace(/\bMilesftom\b/gi, 'Miles from')
    .replace(/\bftom\b/gi, 'from')
    .replace(/\btrom\b/gi, 'from')
    .replace(/\bfrorn\b/gi, 'from')
    .replace(/\bROW\s*t6\s*DMS\b/gi, 'ROW to DMS')
    .replace(/\bROW\s*10\s*DMS\b/gi, 'ROW to DMS')
    .replace(/\bROW\s*to\s*DMS\b/gi, 'ROW to DMS')
    .replace(/\bROW\s*-\s*to\s*-\s*DMS\b/gi, 'ROW to DMS')
    .replace(/\bROWtoDMS\b/gi, 'ROW to DMS')
    .replace(/\bROWttoDMS\b/gi, 'ROW to DMS')
    .replace(/\bfromROWto\b/gi, 'from ROW to')
    .replace(/\bROWho\b/gi, 'ROW to')
    .replace(/\bROWto\b/gi, 'ROW to')
    .replace(/\bDMS\s*-\s*to\s*-\s*FDS\b/gi, 'DMS to FDS')
    .replace(/\bDMS\s*-\s*FDS\b/gi, 'DMS to FDS')
    .replace(/\bDMS\s*to\s*FDS\b/gi, 'DMS to FDS')
    .replace(/\bDMS\s*to\s*Final\s*Disposal\b/gi, 'DMS to Final Disposal')
    .replace(/\bNejghborhoods?\b/gi, 'Neighborhood')
    .replace(/\bNeighborhoods\b/gi, 'Neighborhood')
    .replace(/_{2,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeContractPricingUnit(unit: string | null, rawText: string): string | null {
  const unitText = (unit ?? '').toLowerCase();
  const haystack = normalizeOcrText(`${unit ?? ''} ${rawText}`).toLowerCase();
  if (/\b(c\.?\s*y\.?|cyd|cy|cubic\s+yards?|yards?)\b/.test(unitText)) {
    return 'Cubic Yard';
  }
  if (/\btrees?\b/.test(unitText)) return 'Tree';
  if (/\bstumps?\b/.test(unitText)) return 'Stump';
  if (/\btons?\b/.test(unitText)) return 'Ton';
  if (/\b(hours?|hrs?|hr)\b/.test(unitText)) return 'Hour';
  if (/\b(each|ea)\b/.test(unitText)) return 'Each';
  if (/\bunit\b/.test(unitText)) return 'Unit';
  if (/\bpounds?|lbs?\b/.test(unitText)) return 'Pound';
  if (/\bloads?\b/.test(unitText)) return 'Load';
  if (/\b(linear\s+foot|lf)\b/.test(unitText)) return 'Linear Foot';
  if (/\b(square\s+foot|sq\s*ft)\b/.test(unitText)) return 'Square Foot';
  if (/\bmiles?\b/.test(unitText) && /\b(c\.?\s*y\.?|cyd|cy|cubic\s+yards?|yards?)\b/.test(haystack)) {
    return 'Cubic Yard';
  }
  if (/\bmiles?\b/.test(unitText)) return 'Mile';
  if (!unit && /\b(c\.?\s*y\.?|cyd|cy|cubic\s+yards?)\b/.test(haystack)) {
    return 'Cubic Yard';
  }
  if (!unit && /\b(hours?|hrs?|hr)\b/.test(haystack)) return 'Hour';
  return unit ? titleCategory(unit) : null;
}

function hasStrongDescriptionNoise(value: string | null): boolean {
  if (!value) return true;
  const currencyMatches = value.match(/\$\s*[\d,]+(?:\.\d{1,2})?/g) ?? [];
  return (
    value.includes('|') ||
    value.includes('[') ||
    value.includes(']') ||
    /pdf\s+text\s+block/i.test(value) ||
    /\bpage\s+\d+\b/i.test(value) ||
    /\b(category|description|unit|rate)\b/i.test(value) ||
    /\b(?:Milesfrom|Milesftom|ROWtoDMS|ROWttoDMS|ROWho|t6\s+DMS)\b/i.test(value) ||
    currencyMatches.length > 0 ||
    /_{2,}/.test(value) ||
    /[{}<>]{2,}/.test(value)
  );
}

function rateToken(value: number): string {
  return value.toFixed(2).replace(/\.00$/, '');
}

function focusTextAroundRate(rawText: string, rate: number | null): string {
  if (rate == null || !Number.isFinite(rate) || !rawText) return rawText;
  const token = escapeRegExp(rateToken(rate));
  const match = new RegExp(`\\$?\\s*${token}\\b`).exec(rawText);
  if (!match) return rawText;
  return rawText.slice(Math.max(0, match.index - 220), Math.min(rawText.length, match.index + 140));
}

function canonicalCategoryFromText(value: string): string | null {
  const allowedCategory = allowedCategoryFromText(value);
  if (allowedCategory) return allowedCategory;

  const text = normalizeOcrText(value);
  const categoryPatterns: Array<[RegExp, string]> = [
    [/\bvegetative\b[\s\S]{0,80}\bcollect\b[\s\S]{0,50}\bremove\b[\s\S]{0,50}\bha?ul\b/i, 'Vegetative Collect, Remove & Haul'],
    [/\b(?:c\s*&\s*d|c\s+and\s+d|construction\s+&?\s*demolition)\b[\s\S]{0,80}\bcollect\b[\s\S]{0,50}\bremove\b[\s\S]{0,50}\bha?ul\b/i, 'C&D Collect, Remove & Haul'],
    [/\bmanagement\b[\s\S]{0,35}\breduction\b/i, 'Management & Reduction'],
    [/\bfinal\s+disposal\b/i, 'Final Disposal'],
    [/\btree\s+operations\b/i, 'Tree Operations'],
    [/\bequipment\b/i, 'Equipment'],
    [/\bpersonnel\b/i, 'Personnel'],
    [/\bspecialty\s+removal\b/i, 'Specialty Removal'],
  ];

  for (const [pattern, label] of categoryPatterns) {
    if (pattern.test(text)) return label;
  }

  return null;
}

function categoryFromCanonical(value: string | null): string | null {
  const allowedCategory = allowedCategoryFromText(value);
  if (allowedCategory) return allowedCategory;

  switch (value?.trim().toLowerCase()) {
    case 'vegetative':
    case 'vegetative_removal':
      return 'Vegetative Collect, Remove & Haul';
    case 'construction_demolition':
    case 'c_d':
    case 'c_and_d':
      return 'C&D Collect, Remove & Haul';
    case 'management_reduction':
      return 'Management & Reduction';
    case 'final_disposal':
      return 'Final Disposal';
    case 'tree_operations':
      return 'Tree Operations';
    case 'equipment':
      return 'Equipment';
    case 'personnel':
      return 'Personnel';
    case 'specialty_removal':
      return 'Specialty Removal';
    default:
      return null;
  }
}

function resolveCategory(row: ContractRateScheduleRow, text: string): string | null {
  const candidates = [
    clean(row.category),
    clean(row.source_category),
    clean(row.material_type),
  ];
  for (const candidate of candidates) {
    if (candidate && !hasStrongDescriptionNoise(candidate) && !isNoisyCategory(candidate)) {
      const category = canonicalCategoryFromText(candidate);
      if (category) return category;
    }
  }
  return canonicalCategoryFromText(text) ?? categoryFromCanonical(clean(row.canonical_category));
}

function pageAllowsCategory(page: number | null | undefined, category: string | null): boolean {
  if (!category) return false;
  if (typeof page !== 'number' || !Number.isFinite(page)) return true;
  const expected = PAGE_CATEGORY_EXPECTATIONS[page];
  return !expected || expected.includes(category as AllowedCategory);
}

function pageEightCategoryUsesCubicYard(page: number | null | undefined, category: string | null): boolean {
  return page === 8 && category != null && [
    'Vegetative Collect, Remove & Haul',
    'C&D Collect, Remove & Haul',
    'Management & Reduction',
    'Final Disposal',
  ].includes(category);
}

function categoryAllowsRouteDistance(category: string | null): boolean {
  return category === 'Vegetative Collect, Remove & Haul'
    || category === 'C&D Collect, Remove & Haul'
    || category === 'Final Disposal';
}

function refineCategoryByContext(
  row: ContractRateScheduleRow,
  category: string | null,
  rawText: string,
): string | null {
  const text = normalizedText(rawText);
  const page = typeof row.page === 'number' && Number.isFinite(row.page) ? row.page : null;

  if (page === 9) {
    if (
      category === 'Final Disposal' &&
      /\b(?:pass\s*-?\s*through|passthrough|actual\s+costs?|tipping\s+fees?|disposal\s*\/\s*tipping)\b/i.test(rawText)
    ) {
      return 'Final Disposal';
    }
    if (recoverySpecialtyDescription(rawText)) return 'Specialty Removal';
    if (recoveryTreeDescription(rawText)) return 'Tree Operations';
  }
  if (page === 10 || page === 11) {
    if (recoverySpecialtyDescription(rawText)) return 'Specialty Removal';
    if (recoveryPersonnelDescription(rawText)) return 'Personnel';
    if (recoveryEquipmentDescription(rawText)) return 'Equipment';
  }
  if (page === 8) {
    if (recoveryManagementDescription(rawText)) return 'Management & Reduction';
    if (recoveryFinalDisposalDescription(rawText, detectRoute(rawText), detectDistance(rawText).value)) {
      return 'Final Disposal';
    }
    if (/\bvegetative\b/.test(text) && /\brow\s+to\s+dms\b/.test(text)) {
      return 'Vegetative Collect, Remove & Haul';
    }
    if (/\bc\s*d\b|\bc\s+and\s+d\b|\bconstruction\b|\bdemolition\b/.test(text)) {
      return 'C&D Collect, Remove & Haul';
    }
  }

  if (!pageAllowsCategory(page, category)) return null;
  return category;
}

function detectRoute(rawText: string): string | null {
  const parsed = parseAuthoredPricingDimensions(normalizeOcrText(rawText));
  const route = pricingRouteDisplayLabel(parsed.routeKind, parsed.routeRawSpan);
  // Compatibility only: the old assembler exposed Any Distance in both
  // display fields. The shared canonical model correctly treats it as distance.
  return route ?? (/\bany\s+distance\b/i.test(rawText) ? 'Any Distance' : null);
}

function detectDistance(rawText: string): { value: string | null; ocrAmbiguous: boolean } {
  const parsed = parseAuthoredPricingDimensions(normalizeOcrText(rawText));
  return {
    value: pricingDistanceDisplayLabel(parsed.distanceBand),
    ocrAmbiguous: parsed.parseState === 'ambiguous',
  };
}

function detectScope(rawText: string): string | null {
  const normalized = normalizeOcrText(rawText);
  if (/\bunincorporated\b[\s\S]{0,40}\bneighborhood\b/i.test(normalized)) {
    return 'from Unincorporated Neighborhood';
  }
  if (/\brural\s+areas?\b/i.test(normalized)) return 'from Rural Areas';

  const beforeRoute = normalized.match(/\bfrom\s+(.{3,80}?)\s+(?:ROW\s+to\s+DMS|DMS\s+to\s+FDS|DMS\s+to\s+Final\s+Disposal|ROW\s+to\s+Final\s+Disposal)\b/i);
  if (!beforeRoute?.[1]) return null;

  const cleaned = beforeRoute[1]
    .replace(/\b(category|description|unit|rate)\b/gi, ' ')
    .replace(/\$\s*[\d,]+(?:\.\d{1,2})?/g, ' ')
    .replace(/\bCubic\s+Yard\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (/\b(row|dms|fds|miles?)\b/i.test(cleaned)) return null;
  return cleaned ? `from ${titleCategory(cleaned)}` : null;
}

function cleanDescriptionColumn(description: string): string {
  return normalizeOcrText(description)
    .replace(/pdf\s+text\s+block\s+on\s+page\s+\d+/gi, ' ')
    .replace(/\b(?:category|description|unit|rate)\b\s*:?/gi, ' ')
    .replace(/\$\s*[\d,]+(?:\.\d{1,4})?/g, ' ')
    .replace(/\bpass\s*through\b|\bpassthrough\b/gi, 'Passthrough')
    .replace(/\bLaborer\s*-\s*with\b/gi, 'Laborer with')
    .replace(/[|[\]{}<>]+/g, ' ')
    .replace(/_{2,}/g, ' ')
    .replace(/^[:;,\s-]+/g, '')
    .replace(/\s*[-~_]+\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizedText(value: string): string {
  return normalizeOcrText(value)
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactOcrKey(value: string): string {
  return normalizedText(value).replace(/[^a-z0-9+]+/g, '');
}

function hasAny(value: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(value));
}

function recoveryVegetativeDescription(rawText: string, route: string | null, distance: string | null): string | null {
  const text = normalizedText(rawText);
  const hasRowToDms = route === 'ROW to DMS' || /\brow\s+to\s+dms\b/.test(text);
  const hasAnyDistance = distance === 'Any Distance' || /\bany\s+distance\b/.test(text);
  if (!hasRowToDms && !hasAnyDistance) return null;
  if (hasAnyDistance || /\bsingle\s+cost\b/.test(text)) return 'Single Cost from ROW to DMS Any Distance';
  if (/\$?\s*6[.,\s]*90\b/.test(text) && /\bunincorporated\b/.test(text)) {
    return 'from Unincorporated Neighborhood ROW to DMS 0 to 15 Miles';
  }
  if (/\$?\s*15[.,\s]*50\b/.test(text) && /\brural\s+areas?\b/.test(text)) {
    return 'from Rural Areas ROW to DMS 31 to 60 Miles';
  }

  const area = /\brural\s+areas?\b/.test(text)
    ? 'from Rural Areas'
    : /\bunincorporated\b|\bneighborhood\b/.test(text)
      ? 'from Unincorporated Neighborhood'
      : null;
  if (!distance) return null;
  return [area, 'ROW to DMS', distance].filter(Boolean).join(' ');
}

function recoveryCDDescription(rawText: string, route: string | null, distance: string | null): string | null {
  const text = normalizedText(rawText);
  const isCd = /\bc\s*d\b|\bc\s+and\s+d\b|\bconstruction\b|\bdemolition\b/.test(text);
  if (!isCd) return null;
  if (distance === 'Any Distance' || /\bany\s+distance\b|\bsingle\s+cost\b/.test(text)) {
    return 'C&D Collect, Remove & Haul Single Cost Any Distance';
  }
  if ((route === 'ROW to DMS' || /\brow\s+to\s+dms\b/.test(text)) && distance) {
    return `C&D Collect, Remove & Haul from ROW to DMS ${distance}`;
  }
  return null;
}

function recoveryManagementDescription(rawText: string): string | null {
  const text = normalizedText(rawText);
  if (/\bair\s+curtain\s+burning\b|\bair\s+curtain\b/.test(text)) return 'Air Curtain Burning of Vegetative Debris';
  if (/\bopen\s+burning\b/.test(text)) return 'Open Burning of Vegetative Debris';
  if (hasAny(text, [/\bgrinding\b/, /\bchipping\b/])) return 'Grinding and Chipping Vegetative Debris';
  if (/\bcompaction\b|\bcompact(?:ing)?\b/.test(text)) {
    return 'Compaction (Preparation, Vegetative Management, Debris and Segregating Material at DMS)';
  }
  if (hasAny(text, [/\bpreparation\b/, /\bsegregating\b/, /\bvegetative\s+management\b/])) {
    return MANAGEMENT_PREPARATION_DESCRIPTION;
  }
  return null;
}

function recoveryFinalDisposalDescription(rawText: string, route: string | null, distance: string | null): string | null {
  const text = normalizedText(rawText);
  if (distance === 'Any Distance' || /\bany\s+distance\b|\bsingle\s+cost\b/.test(text)) {
    return 'Single Cost Any Distance';
  }
  const finalRoute = route === 'DMS to FDS' || /\bfds\b/.test(text)
    ? 'DMS to FDS'
    : route === 'DMS to Final Disposal' || /\bfinal\s+disposal\b/.test(text)
      ? 'DMS to Final Disposal'
      : /\bdms\b.*\bfinal\b|\bfinal\b.*\bdms\b/.test(text)
        ? 'DMS to Final Disposal'
        : null;
  if (!finalRoute || !distance) return null;
  return /\bmulch\b/.test(text) ? `Mulch ${finalRoute} ${distance}` : `${finalRoute} ${distance}`;
}

function recoveryTreeDescription(rawText: string): string | null {
  const text = normalizedText(rawText);
  const compact = compactOcrKey(rawText);
  const diameter = text.match(/\b(6|13|25|37)\s+(?:(?:to|-)\s+)?(12|24|36|48)\b/);
  if (diameter) return `Hazardous Trees ${diameter[1]} to ${diameter[2]} inch trunk`;
  if (/\blimbs?\b.*\bhanging\b|\bhanging\b.*\blimbs?\b/.test(text)) return 'Trees with Hazardous Limbs Hanging';
  if (/\bstump\b.*\bfill\b|\bfill\b.*\bstump\b/.test(text) || /stumpfldirt|fldirtforfilling/.test(compact)) {
    return 'Stump Fill Dirt for Filling Stump Holes';
  }
  const stumpDiameter = text.match(/\bstump\b[\s\S]{0,40}\b(24|49)\s*(?:inch|in|up)\b/);
  if (stumpDiameter) return `Hazardous Stump Removal ${stumpDiameter[1]} inch up`;
  if (/\bstump\b/.test(text)) return 'Hazardous Stump Removal 24 inch up';
  if (/\bhazardous\s+trees?\b/.test(text)) return 'Hazardous Trees';
  return null;
}

function recoverySpecialtyDescription(rawText: string): string | null {
  const text = normalizedText(rawText);
  const compact = compactOcrKey(rawText);
  if (/\bwhite\s+goods?\b.*\brow\b/.test(text) || /hitegoodsinro[wi]|whitegoodsinro[wi]/.test(compact)) return 'White Goods in ROW';
  if (/\bwhite\s+goods?\b/.test(text)) return 'White Goods';
  // Bare "computer" alone also appears in the Section 2 Personnel row "Operations
  // Supervisor (with cell phone, computer, and pickup truck)" — require it to co-occur
  // with another electronics term, or exclude the "cell phone" Personnel phrasing,
  // so that row isn't swallowed into Electronic Waste.
  if (
    /\belectronic\b|\be\s*waste\b|\btvs?\b/.test(text) ||
    (/\bcomputers?\b/.test(text) && !/\bcell\s+phone\b/.test(text))
  ) {
    return 'Electronic Waste';
  }
  if (/\bputrescent\b/.test(text)) return 'Putrescent Removal';
  if (/\bbio\b|\bpathological\b|\bblood\b/.test(text)) return 'Bio-waste';
  if (/\bhhw\b|\bhousehold\s+hazardous\b/.test(text)) return 'HHW Removal and Disposal';
  if (/\bsnow\s+removal\b.*\bfacilit/.test(text)) return 'Snow Removal Facilities';
  if (/\bsnow\s+removal\b.*\brow\b/.test(text)) return 'Snow Removal ROW';
  if (/\bcarcass\b/.test(text)) return 'Carcass Removal';
  if (/\bvessel\b/.test(text)) return 'Vessel Removal';
  if ((/\bvehicle\b/.test(text) && /\b(?:applicable|allowed|ri|oval)\b/.test(text)) || /vehiclerioval/.test(compact)) {
    return 'Vehicle Removal (if applicable/allowed)';
  }
  if (
    /\bdemolition\b.*\bprivate\b.*\bstructure\b/.test(text) ||
    /\bprivate\b.*\bstru?o?ture\b/.test(text) ||
    /(?:domalltion|ition).*private.*(?:structure|struoture)/.test(compact)
  ) {
    return 'Demolition of Private Structure';
  }
  // "Soil Compactor" (Section 2 Equipment, pages 10-11) also contains "soil" but is not
  // the page 9 "Soil & Sand Collection and Screening" Specialty Removal item.
  if ((/\bsoil\b|\bsand\b/.test(text)) && !/\bvehicle\b/.test(text) && !/\bcompactor\b/.test(text)) {
    return 'Soil or Sand Collection';
  }
  if (/\bfreon\b|\brecycling\b/.test(text) || /freonanagementandrecyclin/.test(compact)) {
    return 'Freon Management and Recycling';
  }
  return null;
}

function recoveryPersonnelDescription(rawText: string): string | null {
  const text = normalizedText(rawText);
  const compact = compactOcrKey(rawText);
  if (/\boperations?\s+supervisor\b|\bsupervisor\b/.test(text)) return 'Operations Supervisor';
  if (/\bcell\s+phone\b/.test(text) && /\bcomputer\b/.test(text) && /\bpickup\b/.test(text)) {
    return 'Operations Supervisor';
  }
  // normalizedText() strips accented characters to spaces, so OCR's "Forém" splits into
  // the separate tokens "for" and "m" instead of collapsing to "forem" — match that shape
  // too rather than only the clean "foreman" spelling.
  if (/\bcrew\s+foreman\b|\bforeman\b|\bcrew\s+for\s*m\b/.test(text)) return 'Crew Foreman';
  if (/\btruck\s+driver\b/.test(text)) return 'Truck Driver';
  if (/\bequipment\s+operator\b/.test(text)) return 'Equipment Operator';
  if (/\btraffic\s+control\b/.test(text)) return 'Traffic Control';
  if (/\blaborer\b.*\bchain\s+saw\b|\bchain\s+saw\b.*\blaborer\b/.test(text)) return 'Laborer with Chain Saw';
  if (/\bclerical\b|\badministrative\s+assistant\b/.test(text)) return 'Clerical/Administrative Assistant';
  if (/clericaladministrativeassistant/.test(compact)) return 'Clerical/Administrative Assistant';
  return null;
}

function recoveryEquipmentDescription(rawText: string): string | null {
  const text = normalizedText(rawText);
  const compact = compactOcrKey(rawText);
  if (/\barticulated\s+loader\b/.test(text) || /articulatedloader/.test(compact)) {
    return '3.0 to 4.0 Cu. Yd. Articulated Loader with bucket';
  }
  if (/\btub\s+grinder\b/.test(text) || /tubgrinder/.test(compact)) return 'Tub Grinder 800 to 1,000 HP';
  if (/wheelloaderwithdebrisgrapple/.test(compact)) return 'Wheel Loader with Debris Grapple';
  if (/\bbucket\s+truck\b/.test(text) && /\b50\s*(?:(?:to|-)\s*)?60\b/.test(text)) {
    return 'Bucket Truck with 50 to 60 foot Arm';
  }
  if (/\bbucket\s+truck\b/.test(text) && /\b50\b[\s\S]{0,20}\b(?:60|80)\b[\s\S]{0,20}\barm\b/.test(text)) {
    return 'Bucket Truck with 50 to 60 foot Arm';
  }
  if (/\bbucket\s+truck\b/.test(text)) return 'Bucket Truck';
  if (/\bcat\s+d6\s+dozer\b.*\btow\b|\bcat\s+d6\s+dozer\s+tow\b/.test(text)) return 'CAT D6 Dozer Tow';
  if (/\bcat\s+d6\s+dozer\b/.test(text)) return 'CAT D6 Dozer';
  if (/\bcat\b.*\bfront\s+end\b.*\bdozer\b.*\bloader\b/.test(text)) return 'CAT Front End Dozer Loader';
  if (/\btrackhoe\b.*\bbucket\b.*\bthumb\b/.test(text) || /trackhoowithbucket.*thumb/.test(compact)) {
    return 'Trackhoe with Bucket and Thumb';
  }
  if (/\btrackhoe\b.*\bdebris\s+grapple\b/.test(text)) return 'Trackhoe with debris grapple';
  if (/\brubber\s+tire\s+backhoe\b/.test(text) || /rubbertirebackhoe/.test(compact)) return 'Rubber Tire Backhoe';
  if (/\brubber\s+tired\s+excavator\b.*\bdebris\s+grapple\b/.test(text)) return 'Rubber Tired Excavator with Debris Grapple';
  if (/\bequipment\s+transports?\b|\btransports?\b/.test(text)) return 'Equipment Transports';
  if (/\bansports\b/.test(text)) return 'Equipment Transports';
  if (/\bself\s+loader\s+scraper\b/.test(text)) return 'Self Loader Scraper';
  if (/\bwater\s+truck\b/.test(text)) return 'Water Truck';
  if (/\bservice\s+truck\b|\bervice\s+truck\b|ervicetruck/.test(text) || /ervicetruck/.test(compact)) {
    return 'Service Truck';
  }
  if (/\bair\s*curtain\b.*\bincinerator\b|\bincinerator\s*self\s+contained\b/.test(text)) {
    return 'Air-Curtain Incinerator-Self Contained System';
  }
  if (/\bgenerator\b.*\blighting\b|\blighting\b.*\bgenerator\b/.test(text)) return 'Generator with Lighting';
  if (/\bself\s+loading\s+barge\b/.test(text)) return 'Self-loading Barge 30 to 45 ft';
  if (/\bprentiss\b.*\bknuckle\b|\bentlss\b.*\bknue?kle\b|entissknuckle/.test(text)) {
    return '210 Prentiss Knuckle-boom with debris grapple';
  }
  if (/\bmarsh\s+buggy\b.*\blow\s+impact\s+excavator\b/.test(text)) return 'Marsh Buggy, Low Impact Excavator';
  if (/\bdump\s+self\s+loading\s+truck\b/.test(text)) return 'Dump Self-loading Truck';
  if (/\btrailer\s+dump\s+truck\b/.test(text)) return 'Trailer Dump Truck';
  if (/\bdump\s+truck\b/.test(text) && /\b21\s+(?:to|-)\s+40\b/.test(text)) {
    return 'Dump Truck, 21-40 Cu. Yd. Capacity';
  }
  if (/\bdump\s+truck\b/.test(text)) return 'Dump Truck';
  if (/\bmotor\s+gradgr\b|\bmotor\s+grader\b/.test(text)) {
    return 'Motor Grader with 12 foot Blade - CAT125 or equivalent';
  }
  if (/\bhydraulic\s+excavator\b/.test(text)) return 'Hydraulic Excavator';
  if (/\bmarsh\s+buggy\b/.test(text)) return 'Marsh Buggy';
  if (/\bpickup\s+truck\b/.test(text)) return 'Pickup Truck';
  if (/\bdozer\b/.test(text)) return text.includes('cat') ? 'CAT D6 Dozer' : 'Dozer';
  if (/\bloader\b/.test(text)) return 'Loader';
  if (/\bexcavator\b/.test(text)) return 'Excavator';
  if (/\bbarge\b/.test(text)) return 'Barge';
  if (/\bportable\s+light\s+plant\b|\blight\s+plant\b/.test(text)) return 'Portable Light Plant';
  if (/\bcompactor\b/.test(text)) return 'Soil Compactor';
  if (/\bcrane\b/.test(text)) return 'Crane';
  if (/\btruck\b/.test(text)) return titleCategory(text.match(/\b[a-z0-9 ]*truck\b/)?.[0] ?? 'Truck');
  return null;
}

function recoverDescriptionByCategory(params: {
  category: string | null;
  rawText: string;
  route: string | null;
  distance: string | null;
}): string | null {
  switch (params.category) {
    case 'Vegetative Collect, Remove & Haul':
      return recoveryVegetativeDescription(params.rawText, params.route, params.distance);
    case 'C&D Collect, Remove & Haul':
      return recoveryCDDescription(params.rawText, params.route, params.distance);
    case 'Management & Reduction':
      return recoveryManagementDescription(params.rawText);
    case 'Final Disposal':
      return recoveryFinalDisposalDescription(params.rawText, params.route, params.distance);
    case 'Tree Operations':
      return recoveryTreeDescription(params.rawText);
    case 'Specialty Removal':
      return recoverySpecialtyDescription(params.rawText);
    case 'Personnel':
      return recoveryPersonnelDescription(params.rawText);
    case 'Equipment':
      return recoveryEquipmentDescription(params.rawText);
    default:
      return null;
  }
}

// Mechanism 3: category-item descriptions inside recoveryPersonnelDescription/
// recoveryEquipmentDescription/recoverySpecialtyDescription assume unsplit
// tokens (e.g. "bucket truck", "hydraulic excavator"). When OCR drops a
// character such that a word gets tokenized as a longer fragment abutting a
// short 1-2 character residue (the same shape as the already-handled "Crew
// Forém" -> "for"+"m" case), direct matching against the original text can
// fail entirely with no signal that anything was lost.
//
// This is a retry-ONLY fallback: it never runs before or instead of
// recoverDescriptionByCategory, and it never modifies any of the ~70 existing
// patterns above. It generates candidate re-joined text variants (merging one
// suspicious adjacent token pair at a time) and re-tests them against the
// exact same, unmodified recovery functions. A candidate only counts if the
// resulting description is in that category's explicit multiword-anchor
// allowlist below -- built from a manual audit of every branch in the three
// recovery functions, so bare single-word aliases (e.g. "Equipment",
// "Personnel", "dozer", "supervisor", "foreman", "clerical") can never be
// reached via this path, per the false-positive lesson from Mechanism 1
// (a single common word appearing incidentally inside an unrelated
// description, like "Equipment" inside "Equipment Operator", is not a safe
// signal to rejoin-and-match on).
const TOKEN_REJOIN_ELIGIBLE_DESCRIPTIONS: Partial<Record<AllowedCategory, ReadonlySet<string>>> = {
  Personnel: new Set([
    'Truck Driver',
    'Equipment Operator',
    'Traffic Control',
    'Laborer with Chain Saw',
  ]),
  Equipment: new Set([
    '3.0 to 4.0 Cu. Yd. Articulated Loader with bucket',
    'Tub Grinder 800 to 1,000 HP',
    'Bucket Truck with 50 to 60 foot Arm',
    'Bucket Truck',
    'CAT D6 Dozer Tow',
    'CAT Front End Dozer Loader',
    'Trackhoe with Bucket and Thumb',
    'Trackhoe with debris grapple',
    'Rubber Tire Backhoe',
    'Rubber Tired Excavator with Debris Grapple',
    'Self Loader Scraper',
    'Water Truck',
    'Air-Curtain Incinerator-Self Contained System',
    'Generator with Lighting',
    'Self-loading Barge 30 to 45 ft',
    '210 Prentiss Knuckle-boom with debris grapple',
    'Marsh Buggy, Low Impact Excavator',
    'Dump Self-loading Truck',
    'Trailer Dump Truck',
    'Dump Truck, 21-40 Cu. Yd. Capacity',
    'Dump Truck',
    'Motor Grader with 12 foot Blade - CAT125 or equivalent',
    'Hydraulic Excavator',
    'Marsh Buggy',
    'Pickup Truck',
  ]),
  'Specialty Removal': new Set([
    'White Goods in ROW',
    'White Goods',
    'Snow Removal Facilities',
    'Snow Removal ROW',
    'Vehicle Removal (if applicable/allowed)',
    'Demolition of Private Structure',
  ]),
};

function tokenRejoinCandidates(rawText: string): string[] {
  const tokens = normalizedText(rawText).split(/\s+/).filter(Boolean);
  const candidates: string[] = [];
  for (let index = 0; index < tokens.length - 1; index += 1) {
    const current = tokens[index];
    const next = tokens[index + 1];
    if (
      current.length >= 3 &&
      next.length > 0 &&
      next.length <= 2 &&
      /^[a-z]+$/i.test(current) &&
      /^[a-z]+$/i.test(next)
    ) {
      const merged = [...tokens];
      merged.splice(index, 2, `${current}${next}`);
      candidates.push(merged.join(' '));
    }
  }
  return candidates;
}

function recoverDescriptionByCategoryWithFallback(params: {
  category: string | null;
  rawText: string;
  route: string | null;
  distance: string | null;
}): { description: string | null; viaTokenRejoinFallback: boolean } {
  const direct = recoverDescriptionByCategory(params);
  if (direct) return { description: direct, viaTokenRejoinFallback: false };

  const eligible = TOKEN_REJOIN_ELIGIBLE_DESCRIPTIONS[params.category as AllowedCategory];
  if (!eligible) return { description: null, viaTokenRejoinFallback: false };

  for (const candidateText of tokenRejoinCandidates(params.rawText)) {
    const retried = recoverDescriptionByCategory({ ...params, rawText: candidateText });
    if (retried && eligible.has(retried)) {
      return { description: retried, viaTokenRejoinFallback: true };
    }
  }
  return { description: null, viaTokenRejoinFallback: false };
}

function displayHasLeakedPricingTokens(value: string): boolean {
  const text = normalizedText(value);
  return (
    /\b(?:hour|cubic\s+yard|unit|tree|stump|pound)\b[\s\S]{0,24}\b\d{2,4}\s*00\b/.test(text) ||
    /\b(?:equipment|personnel|specialty\s+removal|tree\s+operations)\b/.test(text) ||
    /\bbucket\s+truck\b[\s\S]{0,80}\bbucket\s+truck\b/.test(text) ||
    /\bdump\s+dump\s+truck\b|\bdump\s+truck\b[\s\S]{0,80}\bdump\s+truck\b/.test(text)
  );
}

function stripPrimaryNoise(description: string): string {
  return normalizeOcrText(description)
    .replace(/pdf\s+text\s+block\s+on\s+page\s+\d+/gi, ' ')
    .replace(/\b(category|description|unit|rate)\b/gi, ' ')
    .replace(/\$\s*[\d,]+(?:\.\d{1,2})?/g, ' ')
    .replace(/\bCubic\s+Yard\b/gi, ' ')
    .replace(/\bYard\b/gi, ' ')
    .replace(/[|[\]_/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripLeadingCategory(description: string, category: string | null): string {
  let result = normalizeOcrText(description);
  const categories = category ? [category] : ALLOWED_CATEGORIES;
  for (const candidate of categories) {
    const pattern = new RegExp(`^${escapeRegExp(candidate).replace(/\\&/g, '(?:&|and)')}\\s*`, 'i');
    result = result.replace(pattern, '').trim();
  }
  return result;
}

function compactDescriptionFromParts(params: {
  category: string | null;
  scope: string | null;
  route: string | null;
  distance: string | null;
}): string | null {
  const parts = [params.scope, params.route, params.distance]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0);
  if (parts.length === 0) return null;

  const description = parts.join(' ').replace(/\s+/g, ' ').trim();
  const withoutCategory = stripLeadingCategory(description, params.category);
  return withoutCategory || description;
}

function displayQualityFromReadability(
  quality: ContractPricingDescriptionQuality,
): ContractRateDescriptionDisplayQuality {
  switch (quality) {
    case 'readable':
      return 'clean';
    case 'partial':
      return 'partial';
    case 'damaged':
      return 'damaged';
  }
}

function hasDisplayOcrFormattingDamage(value: string): boolean {
  return /[_~()]/.test(value) || /\b[A-Za-z]+with[A-Za-z]+\b/.test(value);
}

function descriptionStillLooksNoisy(value: string): boolean {
  const currencyMatches = value.match(/\$\s*[\d,]+(?:\.\d{1,2})?/g) ?? [];
  return (
    hasStrongDescriptionNoise(value) ||
    currencyMatches.length > 0 ||
    hasSevereOcrDamage(value) ||
    /\b(?:Cubic\s+Yard|PDF text block|OR EN|Cotte|Joo|Toe seo|applicable allowed|diameter A|Goldott|Gollodt|Rowlo|RowIo|Unf|CT1|Ipo)\b/i.test(value)
  );
}

function hasOcrTableMarkers(value: string | null): boolean {
  if (!value) return false;
  const currencyMatches = value.match(/\$\s*[\d,]+(?:\.\d{1,2})?/g) ?? [];
  return (
    value.includes('|') ||
    value.includes('[') ||
    value.includes(']') ||
    /pdf\s+(?:text\s+block|table(?:\s+row)?)\s+on\s+page\s+\d+/i.test(value) ||
    /\b(category|description|unit|rate)\b/i.test(value) ||
    /_{2,}/.test(value) ||
    currencyMatches.length > 1 ||
    /\b(?:OR\s+EN|Cotte|Toe\s+seo|po\s*\.?\s*applicable\s+allowed|diameter\s+A|Goldott|Gollodt|Rowlo|RowIo|Unf|CT1|Ipo|SER)\b/i.test(value)
  );
}

function meaningfulWordCount(value: string): number {
  return normalizeOcrText(value)
    .split(/\s+/)
    .filter((word) => /[a-z]{2,}/i.test(word) && !/^(?:row|dms|fds|to|from|and|or|the|with)$/i.test(word))
    .length;
}

function hasSevereOcrDamage(value: string | null): boolean {
  if (!value) return false;
  const normalized = normalizeOcrText(value);
  return (
    /\*\*|_{2,}|[~]{2,}/.test(value) ||
    /\b(?:Goldott|Gollodt|Rowlo|RowIo|A-Gutdin|Tolnarator|sjua|Unf|Ipo|rooemyonment|Speofatty|Domalltion|Struoture|Cotte|Joo|Toe\s+seo|ame\s+yan|SER|Equiporent|Trackhoo)\b/i.test(normalized) ||
    /\b(?:pment\s+me|ment\s+Ei\s+osing|osing\s+Durr|Quipmen|Ervice|Gradgr|uivatent|Speeialty)\b/i.test(normalized) ||
    /\b(?:applicable\s*\/\s*allowed|\$pplicable|sand\s*\/\s*myd\s*\/\s*dirt\s*\/\s*rock|oo\s+BE|Fen\s+Domalltion|dment\s+of\s+Private\s+ond)\b/i.test(value) ||
    /\b(?:WheelLoaderwithdebrisgrapple|withbucket|TireBackhoe|fromROWto|LL\s*DMS)\b/i.test(value) ||
    /\b(?:IE|Tf|CT|II)\b/i.test(normalized) ||
    /^\s*\d+\s+.*\s+[IVX]+\s*$/i.test(normalized) ||
    /\b(?:Unt|Lunt)\b/.test(normalized) ||
    /\b[A-Za-z]{2,}\d+[A-Za-z]{2,}\b/.test(value)
  );
}

function scoreDescriptionReadability(
  description: string,
  category: string | null,
): ContractPricingDescriptionQuality {
  const value = normalizeOcrText(description);
  if (!value || descriptionStillLooksNoisy(value)) return 'damaged';
  if (/\bfromROWto\b|\bROWto\b|\b[A-Za-z]{2,}\d+[A-Za-z]{2,}\b/.test(description)) return 'damaged';
  if (/[~*_]{2,}|["'][^A-Za-z0-9]*$|^[^A-Za-z0-9]+$/.test(description)) return 'damaged';
  if (/\b(?:ny\s+i|II|Tf|CT|IE)\b/i.test(value) && !/\b(?:truck|traffic|tree)\b/i.test(value)) return 'damaged';
  if (/\b(?:ROW\s+to\s+DMS|DMS\s+to\s+FDS|DMS\s+to\s+Final\s+Disposal)\b.*\b(?:\d+\s+to\s+\d+|60\+|Any\s+Distance)\s+Miles?\b/i.test(value)) {
    return 'readable';
  }

  const words = meaningfulWordCount(value);
  if (words >= 2) return 'readable';

  const simpleEquipmentOrSpecialty =
    (category === 'Equipment' || category === 'Specialty Removal')
    && words >= 1
    && value.length >= 5
    && !/\b(?:transports?|loader\s+with|removal|operations?)\b/i.test(value);
  return simpleEquipmentOrSpecialty ? 'partial' : 'damaged';
}

function isSuspiciousAssemblyRate(params: {
  row: ContractRateScheduleRow;
  rate: number | null;
  category: string | null;
  description: string;
  rawText: string;
}): boolean {
  const { row, rate, category, description, rawText } = params;
  if (rate == null) return true;
  const text = normalizeOcrText(`${description} ${rawText}`);
  const rateRaw = clean(row.rate_raw) ?? '';
  if (row.confidence === 'needs_review' && row.source_kind === 'exhibit_a_table') return true;
  if (rate === 0) return true;
  if (category === 'Equipment' && /\bcat\s*623\b/i.test(text) && rate === 623) return true;
  if (category === 'Equipment' && /\braw\s+row\s+needs\s+review\b/i.test(description) && /\b106[.,]09\b/.test(String(rate))) return true;
  if (category === 'Equipment' && /\btransports?\b/i.test(text) && rate >= 10000) return true;
  if (category === 'Equipment' && /\bloader\s+with\b/i.test(text) && rate >= 500) return true;
  if (category === 'Equipment' && /\bpickup\s+truck\b/i.test(text) && rate !== 25) return true;
  if (category === 'Equipment' && /\b(?:pment\s+me|ment\s+ei\s+osing|osing\s+durr)\b/i.test(text)) return true;
  if (category === 'Specialty Removal' && /\bvessel\b/i.test(text) && rate !== 25) return true;
  if (category === 'Tree Operations' && /\bstump\b.*\bfill\b|\bfill\b.*\bstump\b/i.test(text) && rate !== 10) return true;
  if (category === 'Tree Operations' && /\bhazardous\s+trees?\b.*\b6\s*(?:"|inch|in)?\s*(?:-|to)?\s*12\b/i.test(text) && rate !== 95) return true;
  if (category === 'Tree Operations' && (/\blimbs?\b.*\bhanging\b|\bhanging\b.*\blimbs?\b/i.test(text)) && rate !== 80) return true;
  if (category === 'Tree Operations' && rate >= 1000) return true;
  if (category !== 'Equipment' && rate < 1) return true;
  if (/\b(?:0|16|31|60)\s*(?:-|to|\+)\s*(?:15|16|30|60)?\b/.test(rateRaw) && !/[$#§]/.test(rateRaw)) {
    return true;
  }
  return false;
}

type DisplayCorrection = {
  description?: string;
  unit?: string;
  rate?: number;
  route?: string;
  preserveConfidence?: boolean;
  /**
   * Explicit assertion that the rows matching this rule are the SAME physical
   * pricing item, so assembly grain may collapse them.
   *
   * Exceptional and opt-in: almost every correction leaves this undefined, and a
   * correction that merely rewrites description, rate, unit, or category does
   * NOT imply equivalence. Equivalence must be stated, never inferred — that is
   * the whole point of the channel. Grain reads this instead of the corrected
   * display text, which is what previously leaked authored knowledge into the
   * dedupe key and made display cleanup able to move row counts.
   */
  equivalenceKey?: string;
};

/**
 * Equivalence class for Exhibit A page 9 "Hazardous Trees 6-12 inch trunk".
 *
 * The table parser and the text-recovery pipeline both extract this one cell and
 * describe it differently ('6"-12" trunk' vs '6 to 12 inch trunk'). No source
 * field distinguishes that pair from genuinely distinct rows that also share
 * rate, unit, page, and category -- the Dump Truck 16-20 / 21-40 pair is
 * identical on every one of those. The equality is authored knowledge, so it is
 * stated here explicitly rather than inferred from text.
 */
const HAZARDOUS_TREES_6_TO_12_EQUIVALENCE =
  'exhibit-a:p9:tree-operations:hazardous-trees-6-to-12-inch';

function recoverKnownExhibitADisplayCorrection(params: {
  category: string | null;
  sourceDescription: string;
  rawText: string;
  rate: number | null;
  unit: string | null;
  page: number | null;
}): DisplayCorrection | null {
  const text = normalizedText(`${params.sourceDescription} ${params.rawText}`);
  const compact = compactOcrKey(`${params.sourceDescription} ${params.rawText}`);

  if (
    params.category === 'Vegetative Collect, Remove & Haul' &&
    params.page === 8 &&
    params.rate === 18.8 &&
    // normalizedText() strips hyphens to spaces, so "0-15" becomes "0 15" — the
    // separator is optional here rather than requiring a literal "-" (which can never
    // survive normalization) or the word "to" (present in some but not all sources).
    /\b0\s*(?:to\s+)?15\b/.test(text)
  ) {
    // Page 8's Exhibit A cell for Rural Areas 0-15mi is independently re-extracted by
    // two separate pipelines (the exhibit_a_table parser and the generic
    // canonicalOperationalTableRowAssembler feeding canonicalContractRateScheduleAssembly)
    // that duplicate/garble this cell in different ways — sometimes the description
    // bleeds in from the adjacent "Unincorporated Neighborhood" row, and sometimes the
    // area qualifier is dropped entirely, leaving just "0-15 Miles from ROW to DMS" with
    // no area name at all. rate 18.80 in this exact category+page+distance slot has no
    // legitimate meaning other than a corrupted OCR reading of 13.50 (see the
    // EXHIBIT_A_TEXT_RECOVERY_SPECS pattern for this same cell in
    // contractRateScheduleRows.ts), so it's matched on the numeric signature alone.
    // route is forced to the same 'ROW to DMS' value detectRoute() assigns the already
    // -recovered exhibit_a_text_recovery row for this cell, so all variants collapse
    // onto the same dedupe key instead of surviving as separate display rows.
    return {
      description: 'from Rural Areas ROW to DMS 0 to 15 Miles',
      rate: 13.5,
      unit: 'Cubic Yard',
      route: 'ROW to DMS',
    };
  }

  if (
    params.category === 'Vegetative Collect, Remove & Haul' &&
    params.page === 8 &&
    params.rate === 6.9 &&
    /\bunincorporated\b/.test(text) &&
    (/\br\s+ow\b|\brors\b|\b-16\s+miles\b|\bneighborhoods\b/.test(text))
  ) {
    return { description: 'from Unincorporated Neighborhood ROW to DMS 0 to 15 Miles', rate: 6.9, unit: 'Cubic Yard' };
  }

  if (params.category === 'Management & Reduction' && params.page === 8) {
    if (params.rate === 2.25 && hasAny(text, [/\bgrinding\b/, /\bchipping\b/])) {
      return {
        description: 'Grinding and Chipping Vegetative Debris',
        unit: 'Cubic Yard',
        preserveConfidence: normalizedText(params.sourceDescription) === normalizedText('Grinding and Chipping Vegetative Debris'),
      };
    }
    if (params.rate === 1.5 && /\bair\s+curtain\b/.test(text)) {
      return {
        description: 'Air Curtain Burning of Vegetative Debris',
        unit: 'Cubic Yard',
        preserveConfidence: normalizedText(params.sourceDescription) === normalizedText('Air Curtain Burning of Vegetative Debris'),
      };
    }
    if (params.rate === 1.5 && hasAny(text, [/\bpreparation\b/, /\bsegregating\b/, /\bvegetative\s+management\b/])) {
      return {
        description: MANAGEMENT_PREPARATION_DESCRIPTION,
        unit: 'Cubic Yard',
        preserveConfidence: normalizedText(params.sourceDescription) === normalizedText(MANAGEMENT_PREPARATION_DESCRIPTION),
      };
    }
    if (params.rate === 1 && /\bopen\s+burning\b/.test(text)) {
      return {
        description: 'Open Burning of Vegetative Debris',
        unit: 'Cubic Yard',
        preserveConfidence: normalizedText(params.sourceDescription) === normalizedText('Open Burning of Vegetative Debris'),
      };
    }
  }

  if (params.category === 'C&D Collect, Remove & Haul' && params.page === 8) {
    if (params.rate === 10.9 && /\b60\s*\+\b/.test(text)) {
      return { description: 'ROW to DMS 60+ Miles', rate: 10.9, unit: 'Cubic Yard' };
    }
    if (params.rate === 10.9 && (/\bsingle\s+cost\b/.test(text) || /\bany\s+distance\b/.test(text))) {
      return { description: 'Single Cost from ROW to DMS - Any Distance', rate: 10.9, unit: 'Cubic Yard' };
    }
  }

  if (params.category === 'Specialty Removal' && params.page === 10) {
    if (/\bbio\b|\bpathological\b|\bblood\b/.test(text)) {
      return { description: 'Bio-waste', rate: 8, unit: 'Pound' };
    }
    if (/\bhhw\b|\bhousehold\s+hazardous\b/.test(text)) {
      return { description: 'HHW Removal and Disposal', rate: 8, unit: 'Pound' };
    }
    if (/\bsnow\s+removal\b.*\bfacilit/.test(text)) {
      return { description: 'Snow Removal Facilities', rate: 95, unit: 'Hour' };
    }
    if (/\bsnow\s+removal\b.*\brow\b/.test(text)) {
      return { description: 'Snow Removal ROW', rate: 95, unit: 'Hour' };
    }
  }

  if (params.category === 'Final Disposal' && params.page === 8) {
    if (params.rate === 8.25 && /\b0\s*(?:-|to)?\s*15\b/.test(text)) {
      return { description: 'DMS to Final Disposal 0 to 15 Miles', rate: 3.25, unit: 'Cubic Yard' };
    }
    if (params.rate === 5.4 && (/\bsingle\s+cost\b/.test(text) || /\bany\s+distance\b/.test(text))) {
      return { description: 'Single Cost - Any Distance', rate: 5.4, unit: 'Cubic Yard' };
    }
    if (params.rate === 5.4 && /\bfinal\b.*\bdisposal\b/.test(text)) {
      return { description: 'DMS to Final Disposal 60+ Miles', rate: 5.4, unit: 'Cubic Yard' };
    }
  }

  if (
    params.category === 'Tree Operations' &&
    params.page === 9 &&
    /\bhazardous\s+trees?\b/.test(text) &&
    /\b6\s*(?:"|inch|in)?\s*(?:-|to)?\s*12\b/.test(text) &&
    params.rate === 96
  ) {
    return {
      description: 'Hazardous Trees 6 to 12 inch trunk',
      rate: 95,
      unit: 'Tree',
      equivalenceKey: HAZARDOUS_TREES_6_TO_12_EQUIVALENCE,
    };
  }

  // The same physical cell as the rule above, reached through the text-recovery
  // pipeline rather than the table parser. It needs no display or value
  // correction -- it is already correct -- so it asserts ONLY the equivalence
  // class. Without this the two rows would key on their genuinely different
  // source descriptions ('6 to 12 inch trunk' vs '6"-12" trunk') and survive as
  // two rows for one item.
  if (
    params.category === 'Tree Operations' &&
    params.page === 9 &&
    /\bhazardous\s+trees?\b/.test(text) &&
    /\b6\s*(?:"|inch|in)?\s*(?:-|to)?\s*12\b/.test(text) &&
    params.rate === 95
  ) {
    return { equivalenceKey: HAZARDOUS_TREES_6_TO_12_EQUIVALENCE };
  }

  if (
    params.category === 'Tree Operations' &&
    params.page === 9 &&
    /\bhazardous\s+trees?\b/.test(text) &&
    /\b25\s*(?:"|inch|in)?\s*(?:-|to)?\s*36\b/.test(text) &&
    params.rate === 318
  ) {
    return { description: 'Hazardous Trees 25 to 36 inch trunk', rate: 315, unit: 'Tree' };
  }

  if (
    params.category === 'Tree Operations' &&
    params.page === 9 &&
    /\bhazardous\s+trees?\b/.test(text) &&
    /\b37\s*(?:"|inch|in)?\s*(?:-|to)?\s*48\b/.test(text) &&
    params.rate === 816
  ) {
    return { description: 'Hazardous Trees 37 to 48 inch trunk', rate: 315, unit: 'Tree' };
  }

  if (
    params.category === 'Tree Operations' &&
    params.page === 9 &&
    (/\blimbs?\b.*\bhanging\b|\bhanging\b.*\blimbs?\b/.test(text)) &&
    params.rate != null &&
    params.rate !== 80
  ) {
    return { description: 'Trees with Hazardous Limbs Hanging', rate: 80, unit: 'Tree' };
  }

  if (
    params.category === 'Equipment' &&
    params.page === 10 &&
    /\bbucket\s+truck\b/.test(text) &&
    params.rate === 20
  ) {
    return { description: 'Bucket Truck with 50 to 80 foot Arm', rate: 20, unit: 'Hour', preserveConfidence: true };
  }

  if (
    params.category === 'Equipment' &&
    /\bpickup\s+truck\b/.test(text) &&
    /\b25[.,\s]*00\b|\$25\b/.test(text)
  ) {
    return { description: 'Pickup Truck', rate: 25, unit: 'Hour' };
  }

  if (params.category === 'Specialty Removal' && (/carcass/.test(text) || /carcassremoval/.test(compact))) {
    return { description: 'Carcass Removal', unit: 'Pound' };
  }

  if (params.category === 'Specialty Removal' && params.page === 9 && /\bwaterways?\b/.test(text) && params.rate === 26) {
    return { description: 'Debris Removal from Waterways', rate: 25, unit: 'Cubic Yard' };
  }

  if (params.category === 'Specialty Removal' && ((/\bsoil\b|\bsand\b/.test(text)) && !/\bvehicle\b/.test(text))) {
    return { description: 'Soil or Sand Collection', unit: 'Cubic Yard' };
  }

  if (params.category === 'Specialty Removal' && (/\bwhite\s+goods?\b.*\brow\b/.test(text) || /hitegoodsinro[wi]|whitegoodsinro[wi]/.test(compact))) {
    return { description: 'White Goods in ROW', rate: params.rate === 5 ? 50 : undefined, unit: 'Unit' };
  }

  if (params.category === 'Specialty Removal' && (/freon/.test(text) || /freonanagementandrecyclin/.test(compact))) {
    return { description: 'Freon Management and Recycling', unit: 'Unit' };
  }

  if (
    params.category === 'Specialty Removal' &&
    ((/\bvehicle\b/.test(text) && /\b(?:applicable|allowed|ri|oval)\b/.test(text)) || /vehiclerioval/.test(compact))
  ) {
    return { description: 'Vehicle Removal (if applicable/allowed)', unit: 'Unit' };
  }

  return null;
}

/** Rows the structured page-priced schedule reader produced (header-role cells). */
function isPagePricedScheduleRowId(rowId: string | null | undefined): boolean {
  return typeof rowId === 'string' && rowId.startsWith('page_priced_schedule:');
}

function rowSourceKind(row: ContractRateScheduleRow): ContractPricingSourceKind {
  const rowId = clean(row.row_id) ?? '';
  if (row.source_kind === 'exhibit_a_table' || rowId.startsWith('exhibit_a_table:')) return 'exhibit_a_table';
  if (row.source_kind === 'exhibit_a_text_recovery' || rowId.startsWith('exhibit_a_text_recovery:')) {
    return 'exhibit_a_text_recovery';
  }
  if (row.source_kind === 'tdot_appendix_b_stitched_table' || rowId.startsWith('tdot_appendix_b_stitched:')) {
    return 'tdot_appendix_b_stitched_table';
  }
  if (row.source_kind === 'mdot_section_905_bid_schedule' || rowId.startsWith('mdot_section_905_bid_schedule:')) {
    return 'mdot_section_905_bid_schedule';
  }
  if (row.source_kind === 'professional_services_table' || rowId.startsWith('professional_services_table:')) {
    return 'professional_services_table';
  }
  if (rowId.startsWith('contract:')) return 'canonical';
  if (rowId.startsWith('typed_rate_table:')) return 'typed_fields';
  if (rowId.startsWith('rate_row:fallback:')) return 'fallback';
  return 'rate_schedule';
}

export function contractPricingSourceRowIdentity(
  row: ContractRateScheduleRow,
  index: number,
  scope: ContractPricingAssemblySourceScope,
  inputRole: ContractPricingAssemblyInputRole = 'authoritative_rate_schedule',
): ContractPricingSourceRowIdentity {
  const rowId = clean(row.row_id);
  const sourceAnchors = (row.source_anchor_ids ?? [])
    .map(clean)
    .filter((value): value is string => Boolean(value));
  const stableRowIdentity = rowId
    ? ['row_id', rowId]
    : sourceAnchors.length > 0
      ? ['source_anchors', sourceAnchors, row.page ?? null]
      : [
          'coordinated_ordinal',
          index,
          row.page ?? null,
          (row.geometry_refs ?? []).map((ref) => [
            ref.geometry.table_id ?? null,
            ref.geometry.row_index ?? null,
            ref.geometry.cell_index ?? null,
            ref.geometry.anchor_id ?? null,
          ]),
        ];
  return JSON.stringify([
    scope.documentId,
    scope.sourceVersionIdentity,
    rowSourceKind(row),
    inputRole,
    stableRowIdentity,
  ]) as ContractPricingSourceRowIdentity;
}

/**
 * Document-scoped semantic identity for an assembled pricing row.
 *
 * A physical row id such as `structural_table:pdf:table:p2:t3:r1` is unique
 * only within one document; the same PDF assembled from two document records
 * mints byte-identical ids. Consumers that key rows semantically — the canonical
 * adapter and the parity projection — must use this, not `row.id`.
 *
 * The original row id is preserved verbatim as the second component; nothing is
 * rewritten or discarded. Rows with no source document keep their bare id so the
 * identity stays a pure function of the row.
 */
export function contractPricingScopedRowId(
  row: Pick<ContractPricingAssemblyRow, 'id' | 'sourceDocumentId'>,
): string {
  return row.sourceDocumentId ? `${row.sourceDocumentId}:${row.id}` : row.id;
}

export function lookupContractPricingCandidates(
  candidatesBySourceRow: ReadonlyMap<
    ContractPricingSourceRowIdentity,
    readonly ContractPricingAssemblyRow[]
  >,
  params: Readonly<{
    row: ContractRateScheduleRow;
    sourceIndex: number;
    sourceScope: ContractPricingAssemblySourceScope;
    inputRole: ContractPricingRateScheduleInputRole;
  }>,
): ContractPricingCandidateLookupResult {
  const identity = contractPricingSourceRowIdentity(
    params.row,
    params.sourceIndex,
    params.sourceScope,
    params.inputRole,
  );
  const candidates = candidatesBySourceRow.get(identity);
  if (!candidates) return Object.freeze({ state: 'identity_miss' });
  if (candidates.length === 0) return Object.freeze({ state: 'no_visible_candidate' });
  return Object.freeze({ state: 'candidates', candidates });
}

export function scoreContractPricingRowSourceQuality(params: {
  description?: string | null;
  category?: string | null;
  unit?: string | null;
  rate?: number | null;
  page?: number | null;
  sourceAnchor?: string | null;
  rawText?: string | null;
}): ContractPricingSourceQuality {
  const description = clean(params.description);
  const category = clean(params.category);
  const unit = clean(params.unit);
  const rawText = clean(params.rawText);
  const combinedText = [description, category, unit, rawText].filter(Boolean).join(' ');
  const descriptionQuality = description
    ? scoreDescriptionReadability(description, category)
    : 'damaged';
  const hasDescription = Boolean(description && !hasOcrTableMarkers(description) && descriptionQuality !== 'damaged');
  const hasCategory = Boolean(category && !isNoisyCategory(category));
  const hasUnit = Boolean(unit && !/^miles?$/i.test(unit));
  const hasRate = typeof params.rate === 'number' && Number.isFinite(params.rate) && params.rate > 0;
  const hasPage = typeof params.page === 'number' && Number.isFinite(params.page);
  const hasAnchor = Boolean(params.sourceAnchor);
  const primaryText = [description, category, unit].filter(Boolean).join(' ');
  const hasMarkers = hasOcrTableMarkers(primaryText || combinedText);

  if (hasDescription && hasCategory && hasUnit && hasRate && hasPage && hasAnchor && !hasMarkers) {
    return 'clean';
  }
  if ((hasDescription || hasCategory) && hasUnit && hasRate && hasPage && hasAnchor && !hasMarkers) {
    return 'partial';
  }
  if ((hasDescription || hasCategory || hasRate) && (hasPage || hasAnchor)) {
    return 'fallback';
  }
  return 'junk';
}

function buildCleanDescription(params: {
  category: string | null;
  sourceDescription: string;
  rawText: string;
  route: string | null;
  distance: string | null;
  rate: number | null;
}): string {
  const normalizedDescription = cleanDescriptionColumn(params.sourceDescription);
  const focusedText = focusTextAroundRate(params.rawText, params.rate);
  const recoveryText = `${params.sourceDescription} ${focusedText}`;
  const scope = detectScope(recoveryText);
  const route = params.route ?? detectRoute(recoveryText);
  const distance = params.distance ?? detectDistance(recoveryText).value;
  const compactDescription = compactDescriptionFromParts({
    category: params.category,
    scope,
    route,
    distance,
  });
  if (compactDescription && (scope || hasStrongDescriptionNoise(params.sourceDescription))) {
    return compactDescription;
  }

  if (!hasStrongDescriptionNoise(params.sourceDescription)) {
    return stripLeadingCategory(normalizedDescription, params.category) || normalizedDescription;
  }

  const stripped = stripPrimaryNoise(params.sourceDescription) || stripPrimaryNoise(focusedText);
  if (stripped && !descriptionStillLooksNoisy(stripped)) {
    return stripLeadingCategory(stripped, params.category) || stripped;
  }
  return normalizedDescription;
}

export function cleanContractRateDescriptionForDisplay(params: {
  category?: string | null;
  description?: string | null;
  rawText?: string | null;
  unit?: string | null;
  rate?: number | null;
  page?: number | null;
  source_kind?: ContractPricingSourceKind | ContractRateScheduleRow['source_kind'] | null;
  rawCells?: readonly string[] | null;
}): ContractRateDescriptionDisplayCleanup {
  const category = clean(params.category);
  const sourceDescription = clean(params.description) ?? '';
  const rawText = clean(params.rawText) ?? '';
  const rawCellsText = params.rawCells?.map(clean).filter((value): value is string => Boolean(value)).join(' | ') ?? '';
  const combinedText = [sourceDescription, rawText, rawCellsText].filter(Boolean).join(' ');
  if (params.source_kind === 'exhibit_a_text_recovery' && sourceDescription) {
    return {
      displayDescription: cleanDescriptionColumn(sourceDescription),
      descriptionQuality: 'clean',
      stateHint: 'derived',
      viaTokenRejoinFallback: false,
    };
  }
  if (
    category === 'Equipment' &&
    /\bdump\s+dump\s+truck\b/i.test(combinedText) &&
    /\b(?:21\s*(?:-|to)\s*40|16\s*(?:-|to)\s*20)\b/i.test(combinedText)
  ) {
    return {
      displayDescription: 'Raw row needs review',
      descriptionQuality: 'damaged',
      stateHint: 'needs_review',
      viaTokenRejoinFallback: false,
    };
  }
  const route = categoryAllowsRouteDistance(category) ? detectRoute(combinedText) : null;
  const distance = categoryAllowsRouteDistance(category)
    ? detectDistance(combinedText).value
    : null;
  const recoveryResult = recoverDescriptionByCategoryWithFallback({
    category,
    rawText: combinedText,
    route,
    distance,
  });
  const recoveredDescription = recoveryResult.description;
  const recoveredViaTokenRejoinFallback = recoveryResult.viaTokenRejoinFallback;
  const builtDescription = buildCleanDescription({
    category,
    sourceDescription: sourceDescription || rawText,
    rawText: combinedText,
    route,
    distance,
    rate: params.rate ?? null,
  });
  // Damage is judged from the DESCRIPTION alone. `rawText` and `rawCellsText`
  // previously participated here, which let text that is not the description
  // condemn a description that reads perfectly: on the MDOT bid schedule
  // `rawText` is a page-level OCR blob of proposal boilerplate, so a clean
  // "Mobilization" was replaced by the sentinel. Surrounding text still feeds
  // RECOVERY below — that is what recovery is for — but it no longer decides
  // that the description is damaged.
  // Split by ROLE. `sourceDamaged` below is used for two different decisions,
  // and only one of them was defective.
  //
  // Condemnation ("show the sentinel") must be description-local: surrounding
  // text saying nothing about the description cannot make it unreadable. That
  // is what replaced MDOT's clean "Mobilization" with the sentinel, because
  // `rawText` there is a page-level OCR blob of proposal boilerplate.
  const descriptionDamaged =
    hasStrongDescriptionNoise(sourceDescription) ||
    hasSevereOcrDamage(sourceDescription);
  // Recovery ("try to repair from the surrounding text") legitimately keys on
  // surrounding damage: rows whose description is subtly damaged in ways the
  // description-local predicates cannot see are detected precisely because the
  // raw span around them is visibly broken. Golden's
  // "I : Specialty. val" -> "Demolition of Private Structure" depends on this.
  const surroundingDamaged =
    hasSevereOcrDamage(rawText) ||
    hasSevereOcrDamage(rawCellsText);
  const sourceDamaged = descriptionDamaged || surroundingDamaged;

  let displayDescription = builtDescription;
  let recovered = false;

  if (
    recoveredDescription &&
    (
      !displayDescription ||
      descriptionStillLooksNoisy(displayDescription) ||
      sourceDamaged ||
      (category === 'Equipment' && normalizedText(recoveredDescription) !== normalizedText(sourceDescription)) ||
      (category === 'Management & Reduction' && normalizedText(recoveredDescription) !== normalizedText(sourceDescription)) ||
      (category === 'Personnel' && normalizedText(recoveredDescription) !== normalizedText(sourceDescription)) ||
      (category === 'Equipment' && /\s*[-~_]+\s*$/i.test(sourceDescription)) ||
      (
        category === 'Vegetative Collect, Remove & Haul' &&
        /\brural\s+areas?\b/i.test(recoveredDescription) &&
        !/\brural\s+areas?\b/i.test(sourceDescription)
      ) ||
      displayHasLeakedPricingTokens(displayDescription) ||
      displayHasLeakedPricingTokens(sourceDescription) ||
      hasDisplayOcrFormattingDamage(sourceDescription) ||
      hasStrongDescriptionNoise(sourceDescription)
    )
  ) {
    displayDescription = recoveredDescription;
    recovered = true;
  }

  if (!displayDescription || descriptionStillLooksNoisy(displayDescription)) {
    return {
      displayDescription: 'Raw row needs review',
      descriptionQuality: 'damaged',
      stateHint: 'needs_review',
      viaTokenRejoinFallback: false,
    };
  }

  const descriptionQuality = displayQualityFromReadability(
    scoreDescriptionReadability(displayDescription, category),
  );

  if (descriptionQuality === 'damaged') {
    return {
      displayDescription: 'Raw row needs review',
      descriptionQuality,
      stateHint: 'needs_review',
      viaTokenRejoinFallback: false,
    };
  }

  // Description-local only: recovery already had its chance above using the
  // surrounding text, and a clean description that recovery declined to improve
  // is still a clean description.
  if (descriptionDamaged && !recovered) {
    return {
      displayDescription: 'Raw row needs review',
      descriptionQuality: 'damaged',
      stateHint: 'needs_review',
      viaTokenRejoinFallback: false,
    };
  }

  const stateHint: ContractRateDescriptionStateHint =
    recovered || descriptionQuality === 'partial'
      ? 'derived'
      : 'confirmed';

  return {
    displayDescription,
    descriptionQuality,
    stateHint,
    // Distinct from stateHint: 'needs_review' means "the description could
    // not be resolved at all, blank it out" downstream (see the call site's
    // displayCleanup.stateHint === 'needs_review' branch). This flag means
    // the opposite -- the description WAS resolved, via the token-rejoin
    // retry rather than a direct match -- so it must stay visible but the
    // row's overall confidence gets downgraded by the caller instead of the
    // description being discarded.
    viaTokenRejoinFallback: recovered && recoveredViaTokenRejoinFallback,
  };
}

function confidenceFor(params: {
  rate: number | null;
  unit: string | null;
  category: string | null;
  description: string;
  page: number | null;
  sourceAnchor: string | null;
  rawText: string;
  descriptionQuality: ContractPricingDescriptionQuality;
  suspiciousRate: boolean;
  sourceDamaged: boolean;
  sourceConfidence?: ContractRateScheduleRow['confidence'];
}): ContractPricingAssemblyConfidence {
  if (params.rate == null || !params.description || !params.unit || !params.category) {
    return 'needs_review';
  }
  if (params.descriptionQuality === 'damaged' || params.suspiciousRate || params.sourceDamaged) return 'needs_review';
  if (!params.sourceAnchor && !params.rawText) return 'needs_review';
  if (params.sourceConfidence === 'needs_review') return 'needs_review';
  if (params.descriptionQuality === 'partial' || params.sourceConfidence === 'medium') return 'medium';
  if (params.category && params.page != null) return 'high';
  return 'low';
}

function normalizeDedupeText(value: string | null): string {
  // The alphanumeric-collapse tail here is mathematically identical to
  // collapseToAlphanumericTokens (the [^a-z0-9]+ regex already collapses any
  // run of non-alphanumeric characters -- including whitespace -- to a single
  // space, so a separate \s+ collapse pass afterward is a no-op). This just
  // adds the OCR-correction pass in front, which is specific to post-assembly
  // rows and not shared with the pre-convergence pipeline-B key functions.
  return collapseToAlphanumericTokens(normalizeOcrText(value ?? ''));
}

/**
 * Document scope for every grain decision.
 *
 * Assembly runs once per eligible pricing source (C3), and rows from different
 * documents must never collapse into one observation — that is exactly the
 * multiplicity the duplicate-authority block reports on.
 */
function grainDocumentScope(row: ContractPricingAssemblyRow): string {
  return `doc:${row.sourceDocumentId ?? 'unscoped'}`;
}

/**
 * The authored-equivalence branch shared by all three grain keys.
 *
 * Returns a key only when a repository-authored correction explicitly asserted
 * that this row is the same physical item as another. Still document-scoped:
 * cross-document collapse is not something an equivalence assertion grants by
 * default.
 */
function authoredEquivalenceGrainKey(row: ContractPricingAssemblyRow): string | null {
  return row.authoredEquivalenceKey
    ? `${grainDocumentScope(row)}|authored:${row.authoredEquivalenceKey}`
    : null;
}

/**
 * Grain identity for one physical pricing observation.
 *
 * Precedence, per the grain design:
 *   1. an explicit authored equivalence assertion  → approved collapse;
 *   2. otherwise the document-scoped SOURCE observation → collapse only when
 *      every source-derived field matches;
 *   3. otherwise the rows stay distinct.
 *
 * `description` (the operator-facing display value) is deliberately absent.
 * Display cleanup rewrites it, so keying on it let a display decision determine
 * whether two physical rows collapsed — measured on Golden as ten materially
 * distinct line items merged into their neighbours, including three dozer models
 * at different rates. `sourceDescription` carries the same discriminating power
 * without being mutable.
 */
/**
 * The row's identity as a source observation, ignoring authored equivalence.
 *
 * Two rows sharing this are the same observation on the evidence alone. It is
 * also what decides whether an authored equivalence assertion was actually
 * load-bearing for a given merge, which keeps the merge diagnostic honest.
 */
/**
 * The size or diameter bands a row's own text states. Rows priced for different
 * bands are different variants even when rate and description agree.
 */
function statedSizeBands(row: ContractPricingAssemblyRow): string {
  const bands = readContractPricingSizeEvidence(row.sizeBand, row.sourceDescription, row.rawText);
  return (bands ?? [])
    .map(pricingSizeRangeKey)
    .sort()
    .join(',');
}

function sourceObservationKey(row: ContractPricingAssemblyRow): string {
  const head = [
    grainDocumentScope(row),
    row.rate == null ? 'rate:null' : `rate:${row.rate.toFixed(4)}`,
    `unit:${normalizeDedupeText(row.unit)}`,
    `page:${row.page ?? 'null'}`,
    `category:${normalizeDedupeText(row.category)}`,
    `band:${statedSizeBands(row)}`,
  ];
  // Route and distance are themselves source-derived structural dimensions, and
  // they discriminate at least as well as the description does. This branch
  // never consulted the display description, so it was never part of the
  // defect and is left exactly as it was: adding source description here split
  // rows that legitimately merged on an OCR artifact ("...ROW to DMS" against
  // "...ROW to DMS i") and undid an authored route convergence.
  if (row.route || row.distanceBand) {
    return [
      ...head,
      `route:${normalizeDedupeText(row.route)}`,
      `distance:${normalizeDedupeText(row.distanceBand)}`,
    ].join('|');
  }
  return [...head, `sourceDescription:${normalizeDedupeText(row.sourceDescription)}`].join('|');
}

function dedupeKey(row: ContractPricingAssemblyRow): string {
  if (rateWithheldByAuthority(row.rateAuthority)) {
    return [grainDocumentScope(row), row.id, row.sourceAnchor ?? ''].join('|');
  }
  return authoredEquivalenceGrainKey(row) ?? sourceObservationKey(row);
}

function coverageKey(row: ContractPricingAssemblyRow): string {
  const authored = authoredEquivalenceGrainKey(row);
  if (authored) return authored;

  // The description component was added because Personnel and Equipment
  // (Section 2 Time & Materials) are long rosters of distinct named line items
  // that routinely share an hourly rate — Operations Supervisor, Crew Foreman,
  // and Climber with gear are all $95/hr — so without it a needs_review row for
  // one role is mistaken for OCR noise duplicating an already-trusted role and
  // dropped. That intent is preserved and strengthened here: it now reads
  // SOURCE description, which display cleanup cannot rewrite, and it applies to
  // every category rather than three. Restricting it to three let rows in other
  // categories be suppressed on rate+page+category alone, which is what merged
  // Hazardous Removal 337" into 49"+.
  return [
    grainDocumentScope(row),
    row.rate == null ? 'rate:null' : `rate:${row.rate.toFixed(4)}`,
    `unit:${normalizeDedupeText(row.unit)}`,
    `page:${row.page ?? 'null'}`,
    `category:${normalizeDedupeText(row.category)}`,
    `route:${normalizeDedupeText(row.route)}`,
    `distance:${normalizeDedupeText(row.distanceBand)}`,
    `band:${statedSizeBands(row)}`,
    `sourceDescription:${normalizeDedupeText(row.sourceDescription)}`,
  ].join('|');
}

/**
 * The trusted description slot a row occupies.
 *
 * `page` and `category` are retained alongside source description: they scope
 * the slot to one table region, and dropping them would let a repeated
 * description in a different section claim the same slot. Source description
 * replaces the display value so a recovered label cannot hand two different
 * rows the same slot.
 */
function descriptionSlotKey(row: ContractPricingAssemblyRow): string {
  const authored = authoredEquivalenceGrainKey(row);
  if (authored) return authored;
  const sizeBands = statedSizeBands(row);

  return [
    grainDocumentScope(row),
    `page:${row.page ?? 'null'}`,
    `category:${normalizeDedupeText(row.category)}`,
    `sourceDescription:${normalizeDedupeText(row.sourceDescription)}`,
    // FRI V1-09: a different stated route, unit, distance band or size band is a different slot.
    ...(row.unit ? [`unit:${normalizeDedupeText(row.unit)}`] : []),
    ...(row.route ? [`route:${normalizeDedupeText(row.route)}`] : []),
    ...(row.distanceBand ? [`distance:${normalizeDedupeText(row.distanceBand)}`] : []),
    ...(sizeBands ? [`band:${sizeBands}`] : []),
  ].join('|');
}

function confidenceScore(confidence: ContractPricingAssemblyConfidence): number {
  switch (confidence) {
    case 'high':
      return 400;
    case 'medium':
      return 300;
    case 'low':
      return 200;
    case 'needs_review':
      return 0;
  }
}

function rowQualityScore(row: ContractPricingAssemblyRow): number {
  let score = confidenceScore(row.confidence);
  switch (row.sourceQuality) {
    case 'clean':
      score += 120;
      break;
    case 'partial':
      score += 80;
      break;
    case 'fallback':
      score += 20;
      break;
    case 'junk':
      score -= 120;
      break;
    default:
      break;
  }
  if (row.sourceKind === 'typed_fields') score += 60;
  if (row.sourceKind === 'exhibit_a_table') score += 80;
  if (row.sourceKind === 'exhibit_a_text_recovery') score += 50;
  if (row.sourceKind === 'canonical') score += 40;
  if (row.sourceAnchor) score += 20;
  if (row.rawText) score += 10;
  if (row.page != null && pageAllowsCategory(row.page, row.category)) score += 20;
  if (row.description !== 'Raw row needs review') score += 40;
  if (row.unit) score += 20;
  if (row.rate != null) score += 20;
  return score;
}

function isConfirmedWilliamsonTimeMaterialsRow(row: ContractPricingAssemblyRow): boolean {
  if (row.category !== 'Equipment' && row.category !== 'Personnel') return false;
  const sourceText = `${row.sourceAnchor ?? ''} ${row.rawText ?? ''}`;
  if (row.page === 10 && /\bpdf:table:p10:t36\b/.test(sourceText)) return true;
  if (row.page === 11 && /\bpdf:table:p11:t(?:37|38|39)\b/.test(sourceText)) return true;
  return false;
}

function isPassThroughAssemblyRow(row: ContractPricingAssemblyRow): boolean {
  return /\b(?:pass\s*-?\s*through|passthrough|actual\s+costs?|tipping\s+fees?|disposal\s*\/\s*tipping)\b/i
    .test(`${row.description} ${row.rawText ?? ''}`);
}

function hasUsefulPricingClue(row: ContractPricingAssemblyRow): boolean {
  return Boolean(
    row.page != null &&
    row.sourceAnchor &&
    (row.rate != null || isPassThroughAssemblyRow(row) || row.rateAuthority?.status === 'review_required') &&
    (row.category || row.unit || row.description !== 'Raw row needs review'),
  );
}

function shouldKeepOperatorRow(
  row: ContractPricingAssemblyRow,
  category: string | null = row.category,
): boolean {
  if (row.sourceQuality === 'junk') return false;
  if (!category && row.confidence !== 'needs_review') return false;
  if (
    /\bpickup\s+truck\b/i.test(`${row.description} ${row.rawText ?? ''}`) &&
    row.rate !== 25 &&
    /\b(?:crew|foreman|personnel|supervisor)\b/i.test(row.rawText ?? '')
  ) {
    return false;
  }
  if (row.confidence === 'needs_review') {
    return hasUsefulPricingClue(row) || isConfirmedWilliamsonTimeMaterialsRow(row);
  }
  if (!row.unit || row.page == null) return false;
  if (row.rate == null && !isPassThroughAssemblyRow(row)) return false;
  if (!pageAllowsCategory(row.page, category) && !isPassThroughAssemblyRow(row)) return false;
  if (descriptionStillLooksNoisy(row.description)) return false;
  if (row.unit === 'Mile' && (row.route || row.distanceBand)) return hasUsefulPricingClue(row);
  return true;
}

function isLegacySingletonVisibleCandidate(
  row: ContractPricingAssemblyRow,
  nativeCategory: string | null = row.category,
): boolean {
  if (
    row.sourceKind === 'tdot_appendix_b_stitched_table'
    || row.sourceKind === 'mdot_section_905_bid_schedule'
  ) {
    return true;
  }
  if (!shouldKeepOperatorRow(row, nativeCategory)) return false;
  return Boolean(nativeCategory) || row.sourceKind === 'canonical';
}

function selectOperatorFacingRows(rows: ContractPricingAssemblyRow[]): ContractPricingAssemblyRow[] {
  const sourceOrder = new Map(rows.map((row, index) => [row, index] as const));
  if (
    rows.length > 0
    && rows.every((row) =>
      row.sourceKind === 'tdot_appendix_b_stitched_table'
      || row.sourceKind === 'mdot_section_905_bid_schedule',
    )
  ) {
    return rows.sort(
      (left, right) => (sourceOrder.get(left) ?? Number.MAX_SAFE_INTEGER) - (sourceOrder.get(right) ?? Number.MAX_SAFE_INTEGER),
    );
  }
  // Every place below that discards a row in favor of another (the dedupeKey
  // content-key collision below, and the trusted-coverage/description-slot
  // suppressions) records why via recordDropped rather than silently
  // vanishing the loser. This is purely an audit-trail addition: it does not
  // change which row wins anywhere, so it cannot regress the existing
  // per-document fixes (e.g. the Williamson $18.80 recovery, which works by
  // forcing two OCR duplicates to converge on an identical dedupeKey
  // upstream in recoverKnownExhibitADisplayCorrection) -- those already rely
  // on dedupeKey collision + rowQualityScore tiebreak exactly as today.
  const diagnosticsByRow = new Map<ContractPricingAssemblyRow, ContractPricingRowMergeDiagnostic[]>();
  function recordDropped(
    winner: ContractPricingAssemblyRow,
    dropped: ContractPricingAssemblyRow,
    reason: ContractPricingRowMergeDiagnostic['reason'],
  ): void {
    // A merge that happened because both rows carry the same authored
    // equivalence assertion is reported as correction-authorized, not as a
    // naturally deduced duplicate. The distinction matters for audit: one is a
    // repository decision, the other is evidence.
    // Authored only when the assertion actually did the work. Two rows that
    // already share a source observation identity merge on their own evidence,
    // and reporting that as correction-authorized would overstate how much the
    // repository decided.
    const authoredEquivalence =
      winner.authoredEquivalenceKey != null
      && winner.authoredEquivalenceKey === dropped.authoredEquivalenceKey
      && sourceObservationKey(winner) !== sourceObservationKey(dropped)
        ? winner.authoredEquivalenceKey
        : null;
    const diagnostic: ContractPricingRowMergeDiagnostic = {
      droppedRowId: dropped.id,
      droppedSourceKind: dropped.sourceKind ?? null,
      droppedSourceAnchor: dropped.sourceAnchor,
      droppedRate: dropped.rate,
      droppedDescription: dropped.description,
      // The dropped row's own observed text survives the merge, so the evidence
      // that two differently-described sources were combined is not lost.
      droppedSourceDescription: dropped.sourceDescription,
      droppedQualityScore: rowQualityScore(dropped),
      winningRowId: winner.id,
      winningQualityScore: rowQualityScore(winner),
      reason: authoredEquivalence ? 'authored_equivalence_collapse' : reason,
      authoredEquivalenceKey: authoredEquivalence,
      comparisonMethod: 'content_key',
    };
    const carriedFromDropped = diagnosticsByRow.get(dropped) ?? [];
    const existingForWinner = diagnosticsByRow.get(winner) ?? [];
    diagnosticsByRow.set(winner, [...existingForWinner, ...carriedFromDropped, diagnostic]);
    diagnosticsByRow.delete(dropped);
  }

  const bestByDedupeKey = new Map<string, ContractPricingAssemblyRow>();
  const trustedCoverageRows = new Map(
    rows
      .filter((row) => row.confidence !== 'needs_review' && row.category && row.rate != null && row.page != null)
      .map((row) => [coverageKey(row), row] as const),
  );
  const trustedDescriptionSlotRows = new Map(
    rows
      .filter((row) => row.confidence !== 'needs_review' && row.category && row.page != null && row.description !== 'Raw row needs review')
      .map((row) => [descriptionSlotKey(row), row] as const),
  );
  for (const row of rows) {
    if (!shouldKeepOperatorRow(row)) continue;
    const explicitProfessionalServicesReview =
      row.confidence === 'needs_review' && row.sourceKind === 'professional_services_table';
    if (!explicitProfessionalServicesReview && !rateWithheldByAuthority(row.rateAuthority) && row.confidence === 'needs_review') {
      const trustedCoverageWinner = trustedCoverageRows.get(coverageKey(row));
      if (trustedCoverageWinner) {
        recordDropped(trustedCoverageWinner, row, 'trusted_coverage_suppression');
        continue;
      }
      const trustedDescriptionWinner = trustedDescriptionSlotRows.get(descriptionSlotKey(row));
      if (trustedDescriptionWinner) {
        recordDropped(trustedDescriptionWinner, row, 'trusted_description_slot_suppression');
        continue;
      }
    }
    const key = dedupeKey(row);
    const existing = bestByDedupeKey.get(key);
    if (!existing) {
      bestByDedupeKey.set(key, row);
    } else if (rowQualityScore(row) > rowQualityScore(existing)) {
      recordDropped(row, existing, 'dedupe_key_collision');
      bestByDedupeKey.set(key, row);
    } else {
      recordDropped(existing, row, 'dedupe_key_collision');
    }
  }

  for (const [key, row] of bestByDedupeKey) {
    const diagnostics = diagnosticsByRow.get(row);
    if (diagnostics && diagnostics.length > 0) {
      bestByDedupeKey.set(key, { ...row, mergeDiagnostics: diagnostics });
    }
  }

  const grouped = new Map<AllowedCategory, ContractPricingAssemblyRow[]>();
  const uncategorized: ContractPricingAssemblyRow[] = [];
  for (const row of bestByDedupeKey.values()) {
    if (!row.category) {
      // Preserve uncategorized canonical rows and anchored observations explicitly
      // held for review. The latter retain evidence without a comparable rate.
      if (row.sourceKind === 'canonical' || rateWithheldByAuthority(row.rateAuthority)) {
        uncategorized.push(row);
      }
      continue;
    }
    const category = row.category as AllowedCategory;
    grouped.set(category, [...(grouped.get(category) ?? []), row]);
  }

  const selected: ContractPricingAssemblyRow[] = [];
  for (const [category, categoryRows] of grouped) {
    // EXPECTED_CATEGORY_COUNTS is derived from the Williamson contract this
    // assembler was built against, not a business rule -- a category legitimately
    // having more line items than Williamson's is not garbage. Rows already
    // passed shouldKeepOperatorRow + dedupe above, so anything beyond the
    // historical count is retained, just downgraded to needs_review so the
    // operator sees and can confirm the unusually large category instead of
    // losing rows with no signal at all.
    const limit = EXPECTED_CATEGORY_COUNTS[category];
    const ranked = categoryRows.sort((left, right) => {
      const scoreDelta = rowQualityScore(right) - rowQualityScore(left);
      if (scoreDelta !== 0) return scoreDelta;
      const pageDelta = (left.page ?? 0) - (right.page ?? 0);
      if (pageDelta !== 0) return pageDelta;
      return left.id.localeCompare(right.id);
    });
    selected.push(
      ...ranked.map((row, index) =>
        index >= limit && row.confidence !== 'needs_review'
          ? { ...row, confidence: 'needs_review' as ContractPricingAssemblyConfidence }
          : row,
      ),
    );
  }

  const categorizedSorted = selected.sort((left, right) => {
    const leftCategory = left.category as AllowedCategory;
    const rightCategory = right.category as AllowedCategory;
    const categoryDelta = ALLOWED_CATEGORIES.indexOf(leftCategory) - ALLOWED_CATEGORIES.indexOf(rightCategory);
    if (categoryDelta !== 0) return categoryDelta;
    const pageDelta = (left.page ?? 0) - (right.page ?? 0);
    if (pageDelta !== 0) return pageDelta;
    return left.id.localeCompare(right.id);
  });

  const uncategorizedSorted = uncategorized.sort((left, right) => {
    const pageDelta = (left.page ?? 0) - (right.page ?? 0);
    if (pageDelta !== 0) return pageDelta;
    return left.id.localeCompare(right.id);
  });

  const retainedRows = [...categorizedSorted, ...uncategorizedSorted];
  if (retainedRows.length > 0 && retainedRows.every((row) => row.sourceKind === 'canonical')) {
    return retainedRows.sort(
      (left, right) => (sourceOrder.get(left) ?? Number.MAX_SAFE_INTEGER) - (sourceOrder.get(right) ?? Number.MAX_SAFE_INTEGER),
    );
  }
  return retainedRows;
}

function stringFromRecord(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return null;
}

function numberFromRecord(record: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = record[key];
    const parsed = parseContractPricingRate(value);
    if (parsed != null) return parsed;
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function sourceAnchorFromCanonical(record: Record<string, unknown>): string | null {
  const refs = Array.isArray(record.evidence_refs) ? record.evidence_refs : [];
  for (const ref of refs) {
    const refRecord = asRecord(ref);
    if (!refRecord) continue;
    const documentId = stringFromRecord(refRecord, ['document_id']);
    const tableKey = stringFromRecord(refRecord, ['table_key']);
    const page = numberFromRecord(refRecord, ['page_number']);
    const rowIndex = numberFromRecord(refRecord, ['row_index']);
    if (documentId && tableKey && page != null && rowIndex != null) {
      return `${tableKey}:r${rowIndex}`;
    }
  }
  return null;
}

function pageFromCanonical(record: Record<string, unknown>): number | null {
  const directPage = numberFromRecord(record, ['page', 'page_number']);
  if (directPage != null) return directPage;
  const refs = Array.isArray(record.evidence_refs) ? record.evidence_refs : [];
  for (const ref of refs) {
    const refRecord = asRecord(ref);
    if (!refRecord) continue;
    const page = numberFromRecord(refRecord, ['page_number', 'page']);
    if (page != null) return page;
  }
  return null;
}

function rawTextFromCanonical(record: Record<string, unknown>): string | null {
  const rawFragments = Array.isArray(record.raw_fragments) ? record.raw_fragments : [];
  const fragmentText = rawFragments
    .map((fragment) => asRecord(fragment))
    .map((fragment) => (fragment ? stringFromRecord(fragment, ['cell_text']) : null))
    .filter((value): value is string => Boolean(value))
    .join(' | ');
  if (fragmentText) return fragmentText;

  const evidenceRefs = Array.isArray(record.evidence_refs) ? record.evidence_refs : [];
  return evidenceRefs
    .map((ref) => asRecord(ref))
    .map((ref) => (ref ? stringFromRecord(ref, ['raw_text']) : null))
    .filter((value): value is string => Boolean(value))
    .join(' | ') || null;
}

function geometryRefsFromRecord(record: Record<string, unknown>): GeometryCellRef[] | undefined {
  const directRefs = Array.isArray(record.geometry_refs) ? record.geometry_refs : [];
  const refs: GeometryCellRef[] = directRefs
    .map((value) => asRecord(value))
    .filter((value): value is Record<string, unknown> => value != null)
    .map((value) => {
      const text = stringFromRecord(value, ['text']);
      const geometry = normalizeTableCellGeometry(value.geometry);
      return text && geometry
        ? { text, geometry }
        : null;
    })
    .filter((value): value is GeometryCellRef => value != null);

  const evidenceRefs = Array.isArray(record.evidence_refs) ? record.evidence_refs : [];
  for (const ref of evidenceRefs) {
    const refRecord = asRecord(ref);
    const geometry = normalizeTableCellGeometry(refRecord?.geometry);
    const text = refRecord ? stringFromRecord(refRecord, ['raw_text']) ?? stringFromRecord(geometry ?? {}, ['text']) : null;
    if (geometry && text) {
      refs.push({ text, geometry });
    }
  }

  return refs.length > 0 ? refs : undefined;
}

function normalizeGeometryRefs(refs: readonly GeometryCellRef[] | null | undefined): GeometryCellRef[] | undefined {
  if (!Array.isArray(refs)) return undefined;
  const normalizedRefs = refs
    .map((ref): GeometryCellRef | null => {
      const text = clean(ref.text) ?? clean(normalizeTableCellGeometry(ref.geometry)?.text);
      const geometry = normalizeTableCellGeometry(ref.geometry);
      return text && geometry ? { text, geometry } : null;
    })
    .filter((ref): ref is GeometryCellRef => ref != null);
  return normalizedRefs.length > 0 ? normalizedRefs : undefined;
}

function canonicalRowsToRateRows(rows: readonly unknown[] | null | undefined): ContractRateScheduleRow[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((value, index): ContractRateScheduleRow | null => {
      const record = asRecord(value);
      if (!record) return null;
      const page = pageFromCanonical(record);
      const sourceAnchor = sourceAnchorFromCanonical(record);
      const rawText = rawTextFromCanonical(record);
      const rowId = stringFromRecord(record, ['row_id']) ?? `contract:canonical:${index + 1}`;
      return {
        row_id: rowId.startsWith('contract:') ? rowId : `contract:${rowId}`,
        description: stringFromRecord(record, ['description', 'service_item']) ?? rawText,
        unit: stringFromRecord(record, ['unit']),
        rate: numberFromRecord(record, ['unit_price', 'rate', 'rate_amount']),
        category: stringFromRecord(record, ['category']),
        source_category: stringFromRecord(record, ['category']),
        canonical_category: null,
        category_confidence: null,
        page,
        source_anchor_ids: sourceAnchor ? [sourceAnchor] : [],
        rate_raw: rawText,
        material_type: stringFromRecord(record, ['category', 'material']),
        unit_type: stringFromRecord(record, ['unit']),
        rate_amount: numberFromRecord(record, ['unit_price', 'rate', 'rate_amount']),
        geometry_refs: geometryRefsFromRecord(record),
      };
    })
    .filter((row): row is ContractRateScheduleRow => row != null);
}

function typedRowsToRateRows(rows: readonly unknown[] | null | undefined): ContractRateScheduleRow[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((value, index): ContractRateScheduleRow | null => {
      const record = asRecord(value);
      if (!record) return null;
      const rowId = stringFromRecord(record, ['row_id', 'id']);
      const category = stringFromRecord(record, ['category', 'material_type', 'material', 'debris_type']);
      const unit = stringFromRecord(record, ['unit', 'unit_type', 'uom']);
      // A persisted rate authority survives the round trip through the typed
      // rate table, so a withheld rate stays withheld when re-read.
      const rateAuthority = parseContractRateAuthority(record.rate_authority);
      const rate = rateWithheldByAuthority(rateAuthority)
        ? null
        : numberFromRecord(record, ['rate_amount', 'rate', 'amount', 'price', 'unit_rate']);
      const rateRaw = stringFromRecord(record, ['rate_raw', 'raw_text']);
      return {
        row_id: rowId?.startsWith('typed_rate_table:')
          ? rowId
          : `typed_rate_table:${rowId ?? index + 1}`,
        description: stringFromRecord(record, ['description', 'service_item', 'name', 'item']) ?? rateRaw,
        unit,
        rate,
        category,
        source_category: category,
        canonical_category: stringFromRecord(record, ['canonical_category']),
        category_confidence: numberFromRecord(record, ['category_confidence']),
        page: numberFromRecord(record, ['page', 'page_number', 'source_page']),
        source_anchor_ids: [],
        rate_raw: rateRaw,
        material_type: category,
        unit_type: unit,
        rate_amount: rate,
        ...(rateAuthority ? { rate_authority: rateAuthority } : {}),
        geometry_refs: geometryRefsFromRecord(record),
      };
    })
    .filter((row): row is ContractRateScheduleRow => row != null);
}

class ImmutableReadonlyMap<K, V> implements ReadonlyMap<K, V> {
  readonly #values: Map<K, V>;

  constructor(entries: Iterable<readonly [K, V]>) {
    this.#values = new Map(entries);
    Object.freeze(this);
  }

  get size(): number {
    return this.#values.size;
  }

  get(key: K): V | undefined {
    return this.#values.get(key);
  }

  has(key: K): boolean {
    return this.#values.has(key);
  }

  entries(): MapIterator<[K, V]> {
    return this.#values.entries();
  }

  keys(): MapIterator<K> {
    return this.#values.keys();
  }

  values(): MapIterator<V> {
    return this.#values.values();
  }

  [Symbol.iterator](): MapIterator<[K, V]> {
    return this.#values[Symbol.iterator]();
  }

  forEach(
    callbackfn: (value: V, key: K, map: ReadonlyMap<K, V>) => void,
    thisArg?: unknown,
  ): void {
    for (const [key, value] of this.#values) {
      callbackfn.call(thisArg, value, key, this);
    }
  }
}

function freezeContractPricingAssemblyRow(
  row: ContractPricingAssemblyRow,
): ContractPricingAssemblyRow {
  if (row.pricingDimensions) Object.freeze(row.pricingDimensions);
  if (row.headerSemantics) Object.freeze(row.headerSemantics);
  if (row.pricingDimensionSources) Object.freeze(row.pricingDimensionSources);
  if (row.geometryRefs) {
    for (const ref of row.geometryRefs) {
      if (ref.geometry.diagnostics) Object.freeze(ref.geometry.diagnostics);
      Object.freeze(ref.geometry);
      Object.freeze(ref);
    }
    Object.freeze(row.geometryRefs);
  }
  if (row.mergeDiagnostics) {
    for (const diagnostic of row.mergeDiagnostics) Object.freeze(diagnostic);
    Object.freeze(row.mergeDiagnostics);
  }
  return Object.freeze(row);
}

export function assembleContractPricingRowsWithCandidates(
  rows: readonly ContractRateScheduleRow[] | null | undefined,
  scope: ContractPricingAssemblySourceScope,
  sources: ContractPricingAssemblySourceOptions = {},
  candidateOnlyRows: readonly ContractRateScheduleRow[] | null | undefined = [],
): ContractPricingAssemblyResult {
  const inputRows = [
    ...typedRowsToRateRows(sources.typedRows).map((row, sourceIndex) => ({
      row,
      sourceIndex,
      candidateOnly: false,
      inputRole: 'typed_source' as const,
    })),
    ...canonicalRowsToRateRows(sources.canonicalRows).map((row, sourceIndex) => ({
      row,
      sourceIndex,
      candidateOnly: false,
      inputRole: 'canonical_source' as const,
    })),
    ...(Array.isArray(rows) ? rows : []).map((row, sourceIndex) => ({
      row,
      sourceIndex,
      candidateOnly: false,
      inputRole: 'authoritative_rate_schedule' as const,
    })),
    ...(Array.isArray(candidateOnlyRows) ? candidateOnlyRows : []).map((row, sourceIndex) => ({
      row,
      sourceIndex,
      candidateOnly: true,
      inputRole: 'structural_candidate' as const,
    })),
  ];
  if (inputRows.length === 0) {
    return Object.freeze({
      selectedRows: Object.freeze([]),
      candidatesBySourceRow: new ImmutableReadonlyMap<
        ContractPricingSourceRowIdentity,
        readonly ContractPricingAssemblyRow[]
      >([]),
    });
  }

  const sourceIdentities = new Set<ContractPricingSourceRowIdentity>();
  const inputRowsWithIdentity = inputRows.map((entry) => {
    const sourceRowIdentity = contractPricingSourceRowIdentity(
      entry.row,
      entry.sourceIndex,
      scope,
      entry.inputRole,
    );
    if (sourceIdentities.has(sourceRowIdentity)) {
      throw new ContractPricingSourceIdentityCollisionError(sourceRowIdentity);
    }
    sourceIdentities.add(sourceRowIdentity);
    return { ...entry, sourceRowIdentity };
  });

  const assembledEntries = inputRowsWithIdentity
    .map(({ row, sourceRowIdentity, candidateOnly }, index): {
      sourceRowIdentity: ContractPricingSourceRowIdentity;
      candidateOnly: boolean;
      nativeCategory: string | null;
      candidate: ContractPricingAssemblyRow;
    } | null => {
      const id = clean(row.row_id) ?? `contract_pricing_row:${index + 1}`;
      const rawText = clean([row.rate_raw, row.raw_text].map(clean).filter(Boolean).join(' ')) ?? clean(row.description) ?? '';
      const sourceDescription = clean(row.description) ?? rawText;
      // Distinct from `sourceDescription` above, which falls back to `rawText`
      // for classification purposes. Semantic identity must not inherit that
      // fallback: `rawText` is the raw OCR blob (for MDOT, an entire page of
      // proposal boilerplate), and treating it as a description would be
      // fabricated source truth. Null here means the source published none.
      const observedSourceDescription = clean(row.description);
      const combinedText = `${sourceDescription} ${rawText}`;
      const classificationText = clean([combinedText, ...(row.raw_cells ?? [])].join(' ')) ?? combinedText;
      const sourceKind = rowSourceKind(row);
      // A row that carries a rate authority has already decided its rate. A
      // null there is a withheld or unreadable amount, never an invitation to
      // read digits back out of the raw text.
      // Older extractions persisted fallback amounts before column-role withholding existed.
      const sizeBand = clean(row.size_band ?? row.diameter_band);
      const sizeEvidence = readContractPricingSizeEvidence(sizeBand, observedSourceDescription, rawText);
      const rateAuthority: ContractRateAuthority | null = rateWithheldByAuthority(row.rate_authority)
        ? row.rate_authority ?? null
        : sizeEvidence == null || sourceKind === 'fallback'
          ? {
              status: 'review_required',
              basis: sizeEvidence == null ? 'dimensions_unverified' : 'column_roles_unverified',
              candidate_rate: row.rate_amount ?? row.rate ?? null,
              candidate_rate_raw: rawText,
            }
          : row.rate_authority ?? null;
      const rateWithheld = rateWithheldByAuthority(rateAuthority);
      let rate = rateWithheld
        ? null
        : rateAuthority != null || (sourceKind === 'tdot_appendix_b_stitched_table' && row.rate_amount == null && row.rate == null)
          ? row.rate_amount ?? row.rate ?? null
          : row.rate_amount ?? row.rate ?? parseContractPricingRate(rawText);
      const focusedText = focusTextAroundRate(classificationText, rate);
      const nativeCategory = refineCategoryByContext(row, resolveCategory(row, focusedText), classificationText);
      const category = nativeCategory ?? sources.selectedCategoryBySourceRow?.get(sourceRowIdentity) ?? null;
      const routeSourceText = sourceKind === 'exhibit_a_text_recovery' ? sourceDescription : focusedText;
      const initialDimensions = parseAuthoredPricingDimensions(routeSourceText);
      const rawRoute = detectRoute(routeSourceText);
      const rawDistance = detectDistance(routeSourceText);
      const explicitOriginDestination = clean(row.origin_destination);
      // FRI V1-09: an origin/destination cell a structured table assigned by
      // header role is the row's route, for every structured page schedule,
      // not only the stitched TDOT appendix. Two rows that differ only by that
      // cell are two contractual variants and must not merge.
      const structuredOriginDestination = sourceKind === 'tdot_appendix_b_stitched_table'
        || isPagePricedScheduleRowId(row.row_id);
      const structuredRouteDimensions = structuredOriginDestination && explicitOriginDestination
        ? parseAuthoredPricingDimensions(explicitOriginDestination)
        : null;
      let route = sourceKind === 'tdot_appendix_b_stitched_table'
        ? explicitOriginDestination
        : structuredOriginDestination && explicitOriginDestination
          ? explicitOriginDestination
          : categoryAllowsRouteDistance(category)
            ? rawRoute
            : null;
      let distance = categoryAllowsRouteDistance(category)
        ? rawDistance
        : { value: null, ocrAmbiguous: false };
      let pricingDimensions = categoryAllowsRouteDistance(category)
        ? initialDimensions
        : parseAuthoredPricingDimensions(null);
      let pricingDimensionSources: NonNullable<ContractPricingAssemblyRow['pricingDimensionSources']> = {
        route: structuredRouteDimensions?.routeKind && structuredRouteDimensions.routeKind !== 'unresolved'
          ? 'structured'
          : pricingDimensions.routeKind !== 'unresolved' ? 'source_text' : 'unresolved',
        distance: pricingDimensions.distanceBand ? 'source_text' : 'unresolved',
      };
      if (structuredRouteDimensions?.routeKind && structuredRouteDimensions.routeKind !== 'unresolved') {
        pricingDimensions = { ...pricingDimensions, routeKind: structuredRouteDimensions.routeKind, routeRawSpan: structuredRouteDimensions.routeRawSpan };
      }
      let unit = normalizeContractPricingUnit(clean(row.unit) ?? clean(row.unit_type), combinedText);
      if (sourceKind === 'tdot_appendix_b_stitched_table') {
        unit = clean(row.unit) ?? clean(row.unit_type);
      }
      const correction = recoverKnownExhibitADisplayCorrection({
        category,
        sourceDescription,
        rawText: [combinedText, row.raw_cells?.join(' ')].filter(Boolean).join(' '),
        rate,
        unit,
        page: row.page ?? null,
      });
      // An equivalence-only correction asserts GRAIN and nothing else. The three
      // checks below key on "a correction was applied" to decide confidence,
      // suspicious-rate handling, and damage assessment, so they must see only
      // corrections that actually changed a value or the display text.
      // Otherwise merely asserting that two rows are the same item would alter
      // a row's quality score and flip which of them survives the merge.
      const valueCorrection =
        correction != null
        && (correction.description != null
          || correction.rate != null
          || correction.unit != null
          || correction.route != null)
          ? correction
          : null;
      const confidencePreservingCorrection = Boolean(correction?.preserveConfidence);
      // An authored display correction cannot supply a rate the row's
      // authority withholds: only a person's reviewed value can.
      const correctedRate = !rateWithheld && correction?.rate != null && correction.rate !== rate;
      if (!rateWithheld && correction?.rate != null) rate = correction.rate;
      if (correction?.unit) unit = correction.unit;
      if (correction?.route) route = correction.route;
      if (correction?.description && clean(correction.description) !== sourceDescription && categoryAllowsRouteDistance(category)) {
        const correctedDimensions = parseAuthoredPricingDimensions(correction.description);
        const correctedLegacy = toLegacyContractPricingDimensions(correctedDimensions);
        if (pricingDimensionSources.route !== 'structured') {
          route = correctedLegacy.route;
          pricingDimensions = {
            ...pricingDimensions,
            routeKind: correctedDimensions.routeKind,
            routeRawSpan: correctedDimensions.routeRawSpan,
          };
          pricingDimensionSources = {
            ...pricingDimensionSources,
            route: correctedDimensions.routeKind === 'unresolved' ? 'unresolved' : 'authored_correction',
          };
        }
        distance = {
          value: correctedLegacy.distanceBand,
          ocrAmbiguous: correctedLegacy.ocrAmbiguous || rawDistance.ocrAmbiguous,
        };
        pricingDimensions = {
          ...pricingDimensions,
          distanceBand: correctedDimensions.distanceBand,
          distanceRawSpan: correctedDimensions.distanceRawSpan,
          parseState: correctedDimensions.parseState,
          unresolvedReason: correctedDimensions.unresolvedReason,
        };
        pricingDimensionSources = {
          ...pricingDimensionSources,
          distance: correctedDimensions.distanceBand ? 'authored_correction' : 'unresolved',
        };
      }
      const sourceAnchor = (row.source_anchor_ids ?? []).find((anchor: string) => anchor.trim().length > 0) ?? null;
      const rawSourceQuality = scoreContractPricingRowSourceQuality({
        description: sourceDescription,
        category,
        unit,
        rate,
        page: row.page,
        sourceAnchor,
        rawText,
      });
      const displayCleanup = cleanContractRateDescriptionForDisplay({
        category,
        description: correction?.description ?? sourceDescription,
        rawText: combinedText,
        unit,
        rate,
        page: row.page,
        source_kind: sourceKind,
        rawCells: row.raw_cells,
      });
      let description = correction?.description ?? displayCleanup.displayDescription;
      const recovered = (Boolean(correction?.description) && !confidencePreservingCorrection) || displayCleanup.stateHint === 'derived';
      const preserveStitchedTdotRow = sourceKind === 'tdot_appendix_b_stitched_table';
      if (preserveStitchedTdotRow) {
        description = sourceDescription;
      }

      if ((!description || descriptionStillLooksNoisy(description)) && rate == null && !rawText) return null;

      if (category === 'Tree Operations' && /\bstump\s+fill\s+dirt\b/i.test(description)) {
        unit = 'Cubic Yard';
      }
      if (correction?.unit) unit = correction.unit;
      if (sourceKind === 'tdot_appendix_b_stitched_table') {
        unit = clean(row.unit) ?? clean(row.unit_type);
      }

      const initialDescriptionQuality = scoreDescriptionReadability(description, category);
      const suspiciousRate = valueCorrection && !confidencePreservingCorrection
        ? false
        : isSuspiciousAssemblyRate({
            row,
            rate,
            category,
            description,
            rawText: combinedText,
          });
      const sourceDamaged = hasSevereOcrDamage(sourceDescription) || hasSevereOcrDamage(rawText);
      if (
        category === 'Equipment'
        && rate === 623
        && /\bcat\s*623\b/i.test(combinedText)
        && !/[$#§]/.test(rawText)
      ) {
        return null;
      }
      let confidence = confidenceFor({
        rate,
        unit,
        category,
        description,
        page: row.page,
        sourceAnchor,
        rawText,
        descriptionQuality: initialDescriptionQuality,
        suspiciousRate,
        sourceDamaged: sourceDamaged && (!valueCorrection || confidencePreservingCorrection) && displayCleanup.stateHint !== 'derived',
        sourceConfidence: valueCorrection && !confidencePreservingCorrection ? undefined : row.confidence,
      });
      if (preserveStitchedTdotRow) {
        confidence = row.confidence === 'needs_review' ? 'needs_review' : 'high';
      }

      if (!preserveStitchedTdotRow && !correction?.description && (displayCleanup.stateHint === 'needs_review' || !description || descriptionStillLooksNoisy(description))) {
        description = 'Raw row needs review';
        confidence = 'needs_review';
      } else if (unit === 'Mile' && (route || distance.value)) {
        unit = pageEightCategoryUsesCubicYard(row.page, category) ? 'Cubic Yard' : null;
        confidence = 'needs_review';
      } else if ((recovered || correctedRate) && confidence === 'high') {
        confidence = distance.ocrAmbiguous ? 'medium' : 'low';
      }
      if (correctedRate && confidence !== 'needs_review') {
        confidence = confidence === 'high' ? 'low' : confidence;
      }
      if (
        sourceKind === 'fallback' &&
        rawSourceQuality === 'fallback' &&
        hasStrongDescriptionNoise(sourceDescription) &&
        !recovered
      ) {
        description = 'Raw row needs review';
        confidence = 'needs_review';
      }
      if (
        category === 'Equipment' &&
        row.page === 11 &&
        rate === 115 &&
        /\bpdf:table:p11:t37:r5\b/.test(`${sourceAnchor ?? ''} ${rawText}`)
      ) {
        description = 'Raw row needs review';
        confidence = 'needs_review';
      }
      // Mechanism 3: the description WAS resolved (via the token-rejoin retry,
      // not a direct match), so it stays visible -- unlike the needs_review
      // branches above, this never blanks description to 'Raw row needs
      // review'. It only ever downgrades confidence, flagging the row as
      // lower-trust than a direct-match recovery.
      if (!preserveStitchedTdotRow && displayCleanup.viaTokenRejoinFallback) {
        confidence = 'needs_review';
      }
      const cleanedSourceQuality = scoreContractPricingRowSourceQuality({
        description,
        category,
        unit,
        rate,
        page: row.page,
        sourceAnchor,
        rawText,
      });
      const sourceQuality =
        confidence === 'needs_review' && rawSourceQuality !== 'clean'
          ? rawSourceQuality
          : cleanedSourceQuality;
      if (rawSourceQuality === 'junk' && sourceQuality === 'fallback' && confidence === 'needs_review') {
        return null;
      }

      return {
        sourceRowIdentity,
        candidateOnly,
        nativeCategory,
        candidate: {
          id,
          sourceDocumentId: scope.documentId,
          sourceDescription: observedSourceDescription,
          authoredEquivalenceKey: correction?.equivalenceKey ?? null,
          category,
          description,
          route,
          distanceBand: distance.value,
          ...(sizeBand ? { sizeBand } : {}),
          pricingDimensions,
          pricingDimensionSources,
          unit,
          rate,
          quantity: row.quantity ?? null,
          quantityText: clean(row.quantity_text),
          totalAmount: row.total_amount ?? null,
          page: typeof row.page === 'number' && Number.isFinite(row.page) ? row.page : null,
          sourceAnchor,
          confidence,
          sourceKind,
          sourceQuality,
          ...(row.header_semantics ? { headerSemantics: { ...row.header_semantics } } : {}),
          ...(rateAuthority ? { rateAuthority: { ...rateAuthority } } : {}),
          // `valueCorrection`, not `correction`: asserting that two rows are the
          // same item is not an authored VALUE correction and must not flag the
          // row for authored-rate quarantine.
          authoredValueCorrection: valueCorrection != null || row.authoredValueCorrection === true,
          rawText: rawText || undefined,
          geometryRefs: normalizeGeometryRefs(row.geometry_refs),
        },
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry != null);

  const selectedRows = selectOperatorFacingRows(
    assembledEntries
      .filter((entry) => !entry.candidateOnly)
      .map((entry) => entry.candidate),
  );
  const candidateBuckets = new Map<ContractPricingSourceRowIdentity, ContractPricingAssemblyRow[]>(
    [...sourceIdentities].map((identity) => [identity, []]),
  );
  for (const entry of assembledEntries) {
    freezeContractPricingAssemblyRow(entry.candidate);
    if (!isLegacySingletonVisibleCandidate(entry.candidate, entry.nativeCategory)) continue;
    const existing = candidateBuckets.get(entry.sourceRowIdentity);
    if (!existing) throw new ContractPricingSourceIdentityCollisionError(entry.sourceRowIdentity);
    if (existing.length > 0) throw new ContractPricingSourceIdentityCollisionError(entry.sourceRowIdentity);
    existing.push(entry.candidate);
  }
  for (const row of selectedRows) freezeContractPricingAssemblyRow(row);

  return Object.freeze({
    selectedRows: Object.freeze([...selectedRows]),
    candidatesBySourceRow: new ImmutableReadonlyMap(
      [...candidateBuckets].map(([identity, candidates]) => [
        identity,
        Object.freeze([...candidates]),
      ] as const),
    ),
  });
}

export function assembleContractPricingRows(
  rows: readonly ContractRateScheduleRow[] | null | undefined,
  sources: ContractPricingAssemblySourceOptions = {},
): ContractPricingAssemblyRow[] {
  // Compatibility boundary: the legacy wrapper historically returned mutable
  // rows. The dual-view result is immutable, so return deep mutable copies of
  // every nested structure exposed by ContractPricingAssemblyRow.
  return assembleContractPricingRowsWithCandidates(
      rows,
      { documentId: 'compatibility-wrapper', sourceVersionIdentity: null },
      sources,
    ).selectedRows.map((row) => ({
      ...row,
      ...(row.headerSemantics ? { headerSemantics: { ...row.headerSemantics } } : {}),
      ...(row.rateAuthority ? { rateAuthority: { ...row.rateAuthority } } : {}),
      ...(row.pricingDimensions ? { pricingDimensions: { ...row.pricingDimensions } } : {}),
      ...(row.pricingDimensionSources ? { pricingDimensionSources: { ...row.pricingDimensionSources } } : {}),
      ...(row.geometryRefs ? {
        geometryRefs: row.geometryRefs.map((ref) => ({
          ...ref,
          geometry: {
            ...ref.geometry,
            ...(ref.geometry.diagnostics ? { diagnostics: [...ref.geometry.diagnostics] } : {}),
          },
        })),
      } : {}),
      ...(row.mergeDiagnostics ? {
        mergeDiagnostics: row.mergeDiagnostics.map((diagnostic) => ({ ...diagnostic })),
      } : {}),
    }));
}

/**
 * How pricing classifies each of these authoritative rate-schedule rows, as
 * plain per-row facts: whether any of its visible candidates carries a
 * category, and whether it has a visible candidate at all. The dual-view
 * assembly and its candidates stay inside this module; callers learn only
 * these two booleans, by source index. `allowedCategoryOf` is the caller's
 * category fallback, exactly as contract intelligence supplies it.
 */
export function pricedRowCategoryCoverage(
  rows: readonly ContractRateScheduleRow[],
  scope: ContractPricingAssemblySourceScope,
  allowedCategoryOf: (row: ContractRateScheduleRow) => string | null,
): readonly Readonly<{ categorized: boolean; visible: boolean }>[] {
  const selectedCategoryBySourceRow = new Map(rows.flatMap((row, sourceIndex) => {
    const category = allowedCategoryOf(row);
    return category ? [[contractPricingSourceRowIdentity(row, sourceIndex, scope, 'authoritative_rate_schedule'), category] as const] : [];
  }));
  const assembly = assembleContractPricingRowsWithCandidates(rows, scope, { selectedCategoryBySourceRow });
  return rows.map((row, sourceIndex) => {
    const lookup = lookupContractPricingCandidates(assembly.candidatesBySourceRow,
      { row, sourceIndex, sourceScope: scope, inputRole: 'authoritative_rate_schedule' });
    const candidates = lookup.state === 'candidates' ? lookup.candidates : [];
    return { categorized: candidates.some((candidate) => Boolean(candidate.category)), visible: candidates.length > 0 };
  });
}
