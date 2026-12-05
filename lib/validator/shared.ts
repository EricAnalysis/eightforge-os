import type { HumanReviewReceipt } from '@/lib/humanFactAssertions/humanReviewReceipt';
import type {
  GovernedRatePageReference,
  GuardedRateRowWithheld,
  GuardedRateScheduleAuthority,
} from '@/lib/validator/guardedContractRateRows';
import type { HumanReviewWithheldRow } from '@/lib/humanFactAssertions/humanReviewSupersession';
import type { HeldRegionAssertion } from '@/lib/humanFactAssertions/regionBoundAssertions';
import type {
  DocumentRelationshipRecord,
  ResolvedDocumentPrecedenceFamily,
} from '@/lib/documentPrecedence';
import type { CanonicalProjectTruthExecutionContext } from '@/lib/canonical/authority/canonicalExecutionContext';
import type { SourceIdentityReadFailure } from '@/lib/sourceIdentityReadFailure';
import type { ContractAnalysisResult } from '@/lib/contracts/types';
import type { ContractPricingAssemblyRow } from '@/lib/contracts/contractPricingAssembly';
import type { AuthoredRateRowQuarantine } from '@/lib/contracts/authoredRowQuarantine';
import type { EvidenceObject } from '@/lib/extraction/types';
import type {
  TransactionDataInvoiceGroup,
  TransactionDataRateCodeGroup,
  TransactionDataSiteMaterialGroup,
} from '@/lib/types/transactionData';
import type { DocumentExecutionTrace } from '@/lib/types/documentIntelligence';
import {
  blockerFindingCount,
  infoFindingCount,
  isBlockingFinding,
  normalizeValidationFinding,
  requiresReviewFindingCount,
  severityRankForFinding,
  warningFindingCount,
} from '@/lib/validator/findingSemantics';
import {
  normalizeCurrency,
  normalizeString,
} from '@/lib/validation/normalizeValidationValues';
import type {
  ContractInvoiceReconciliationSummary,
  CrossDocumentRateVerificationSummary,
  FirstDocumentToInspect,
  InvoiceExceptionEligibility,
  InvoiceTransactionReconciliationSummary,
  ProjectValidationPhase,
  ProjectExposureSummary,
  ProjectReconciliationSummary,
  ReviewedDocumentWithWarnings,
  ValidationEvidence,
  ValidationFinding,
  ValidationRuleState,
  ValidationSummary,
  ValidationCategory,
  ValidationSeverity,
  ValidationStatus,
  ValidatorStatus,
  ValidatorSummaryItem,
} from '@/types/validator';
import type { ValidationSummaryEvidenceSet, ValidationSummarySourceIdentity } from '@/lib/validationSummarySource';

export const PURE_VALIDATOR_RUN_ID = 'pure-validator';
export const PURE_VALIDATOR_TIMESTAMP = '1970-01-01T00:00:00.000Z';

export type ValidatorProjectRow = {
  id: string;
  organization_id: string;
  name: string;
  code: string | null;
  validation_status?: string | null;
  validation_summary_json?: unknown;
  validation_phase?: ProjectValidationPhase | null;
  /**
   * V1 R-3: the project's authority-input revision, read FIRST by the strict
   * loader (before any other input), so a run can record the revision its
   * inputs were read at. Any later input change bumps it.
   */
  authority_input_revision?: number | null;
};

export type ValidatorDocumentRow = {
  /** V1 final closure: documents.current_source_sha256 / current_source_artifact_id (publication first). */
  current_source_sha256?: string | null;
  current_source_artifact_id?: string | null;
  /** V1 acceptance: the effective authority revision (public.authority_revision), read before the facts. */
  authority_revision?: string | null;
  /** V1 operational continuity (D-2): soft-deleted documents are history, never current inputs. */
  deleted_at?: string | null;
  id: string;
  project_id: string | null;
  organization_id: string;
  title: string | null;
  name: string;
  document_type: string | null;
  document_role?: string | null;
  document_subtype?: string | null;
  storage_path?: string | null;
  created_at: string;
  processing_status?: string | null;
  operational_status?: string | null;
  processed_at?: string | null;
  intelligence_trace?: DocumentExecutionTrace | Record<string, unknown> | null;
};

export type ValidatorSourceArtifactSnapshotEntry = {
  readonly documentId: string;
  readonly documentType: string | null;
  readonly documentRole: string | null;
  readonly storagePath: string | null;
  readonly sourceArtifactId: string | null;
  readonly sourceSha256: string | null;
  /** Content-addressed identity shared by byte-identical physical uploads. */
  readonly logicalSourceIdentity?: string | null;
  readonly storageObjectVersion: string | null;
  readonly storageBucket?: string | null;
  readonly storageObjectPath?: string | null;
  readonly identityOrigin?: string | null;
  readonly mediaTypeSniffed: string | null;
  readonly byteLength: number | null;
  readonly artifactCreatedAt: string | null;
  readonly exactSourceIdentity: string | null;
};

/**
 * Whether the immutable source-identity store could be read at all.
 *
 * `read` means the store answered; a document with no artifact genuinely has no
 * recorded source identity. `unreadable` means the store could not be consulted
 * — missing table, query error, permission failure, schema mismatch — and says
 * nothing about whether identity exists.
 *
 * The two states are kept distinct because source identity is load-bearing for
 * a blocking duplicate-authority decision: an unreadable store must never be
 * reported as "no identity recorded".
 */
export type ValidatorSourceIdentityStoreState = 'read' | 'unreadable';

export type ValidatorSourceArtifactSnapshotResult = {
  readonly storeState: ValidatorSourceIdentityStoreState;
  /** Sanitized store failure when `storeState` is `unreadable`; null otherwise. */
  readonly readError: SourceIdentityReadFailure | null;
  readonly entries: readonly ValidatorSourceArtifactSnapshotEntry[];
};

export type ValidatorExtractionFactRow = {
  source_generation_id?: string | null;
  id?: string;
  status?: string;
  document_id: string;
  field_key: string;
  field_type: string | null;
  field_value_text: string | null;
  field_value_number: number | null;
  field_value_date: string | null;
  field_value_boolean: boolean | null;
  source?: string | null;
  confidence?: number | null;
};

export type ValidatorLegacyExtractionRow = {
  document_id: string;
  created_at?: string | null;
  data?: Record<string, unknown> | null;
};

export type StructuredRow = Record<string, unknown>;
export type MobileTicketRow = StructuredRow;
export type LoadTicketRow = StructuredRow;
export type InvoiceRow = StructuredRow;
export type InvoiceLineRow = StructuredRow;

export type ValidatorDocumentIdsByFamily = {
  contract: string[];
  rate_sheet: string[];
  permit: string[];
  invoice: string[];
  ticket_support: string[];
};

export type ValidatorTruthCategoryDocumentIds = {
  contract_identity: string[];
  pricing: string[];
  compliance: string[];
  amendments: string[];
};

export type ValidatorFactSource =
  | 'human_override'
  | 'human_assertion'
  | 'human_review'
  | 'canonical_contract_intelligence'
  | 'normalized_row'
  | 'legacy_typed_field'
  | 'legacy_structured_field'
  | 'legacy_section_signal';

export type ValidatorFactRecord = {
  id: string;
  document_id: string;
  key: string;
  value: unknown;
  source: ValidatorFactSource;
  field_type: string | null;
  evidence: ValidationEvidence[];
  extractionConflict?: import('@/lib/effectiveFacts').ActiveFactConflictDiagnostic;
  conflictingObservations?: readonly ValidatorFactRecord[];
};

export type ValidatorEvidenceResult = ValidationEvidence;

/** Rate rows: raw fields preserved; canonical billing keys live in `@/lib/validator/billingKeys`. */
export type RateScheduleItem = {
  source_document_id: string;
  record_id: string;
  rate_code: string | null;
  unit_type: string | null;
  rate_amount: number | null;
  material_type: string | null;
  /** Operator-facing text; may be the `Raw row needs review` display sentinel. */
  description: string | null;
  /**
   * The description the source actually published, before display cleanup.
   * Billing and description-match keys are derived from this, so two unreadable
   * rows never collapse onto one shared key. `null` when the source published
   * none — never backfilled from `description`.
   */
  source_description?: string | null;
  service_item?: string | null;
  source_category?: string | null;
  canonical_category?: string | null;
  category_confidence?: number | null;
  source_kind?: string | null;
  source_quality?: string | null;
  confidence?: string | null;
  authoredValueCorrection?: boolean;
  authored_unverified?: boolean;
  authored_quarantine?: AuthoredRateRowQuarantine | null;
  raw_value: unknown;
  /** Derived: canonical pricing key for reconciliation (see billingKeys). */
  billing_rate_key?: string | null;
  /** Derived: normalized description for fallback matching. */
  description_match_key?: string | null;
  /** Derived: site/facility + material when available. */
  site_material_key?: string | null;
  /** Provenance for validator-time matching decisions. */
  match_source_kind?: 'manual_link' | null;
  manual_link_resolution?: 'record_id_match' | 'operator_supplied' | null;
  manual_rate_link_id?: string | null;
  manual_rate_link_invoice_line_subject_id?: string | null;
  manual_rate_link_contract_rate_row_id?: string | null;
  manual_rate_link_reason?: string | null;
  manual_rate_link_created_at?: string | null;
  /** Present only on a row whose authority is a human-reviewed region assertion (B3). */
  human_review?: HumanReviewReceipt | null;
};

export type ProjectTotals = {
  billed_total: number | null;
  invoice_count: number;
  invoice_line_count: number;
  mobile_ticket_count: number;
  load_ticket_count: number;
};

export type ValidatorTransactionDataDataset = {
  id: string;
  document_id: string;
  project_id: string;
  row_count: number;
  total_extended_cost: number;
  total_transaction_quantity: number;
  date_range_start: string | null;
  date_range_end: string | null;
  summary_json: Record<string, unknown>;
  created_at: string;
};

export type ValidatorTransactionDataRow = {
  id: string;
  document_id: string;
  project_id: string;
  invoice_number: string | null;
  transaction_number: string | null;
  rate_code: string | null;
  billing_rate_key: string | null;
  description_match_key?: string | null;
  site_material_key: string | null;
  invoice_rate_key?: string | null;
  transaction_quantity: number | null;
  extended_cost: number | null;
  invoice_date: string | null;
  source_sheet_name: string;
  source_row_number: number;
  record_json: Record<string, unknown>;
  raw_row_json: Record<string, unknown>;
  created_at: string;
};

export type ValidatorProjectTransactionData = {
  datasets: ValidatorTransactionDataDataset[];
  rows: ValidatorTransactionDataRow[];
  rollups?: ValidatorTransactionRollups;
};

export type ValidatorTransactionRollups = {
  grouped_by_rate_code: TransactionDataRateCodeGroup[];
  grouped_by_invoice: TransactionDataInvoiceGroup[];
  grouped_by_site_material: TransactionDataSiteMaterialGroup[];
};

export type ValidatorContractReconciliationSource = {
  governing_document_ids: string[];
  intelligence: ValidatorContractAnalysisContext | null;
  rate_schedule_items: RateScheduleItem[];
};

export type ValidatorInvoiceReconciliationSource = {
  invoices: InvoiceRow[];
  line_items: InvoiceLineRow[];
};

export type ValidatorTransactionReconciliationSource = {
  datasets: ValidatorTransactionDataDataset[];
  rows: ValidatorTransactionDataRow[];
  rollups: ValidatorTransactionRollups;
};

export type ValidatorBillingGroup = {
  billing_group_id: string;
  billing_rate_key: string;
  description_match_key: string | null;
  site_material_keys: string[];
  invoice_rate_keys: string[];
  contract_rate_schedule_items: RateScheduleItem[];
  invoice_lines: InvoiceLineRow[];
  transaction_rows: ValidatorTransactionDataRow[];
  transaction_rate_groups: TransactionDataRateCodeGroup[];
  transaction_invoice_groups: TransactionDataInvoiceGroup[];
  transaction_site_material_groups: TransactionDataSiteMaterialGroup[];
};

export type ValidatorReconciliationContext = {
  contract: ValidatorContractReconciliationSource;
  invoice: ValidatorInvoiceReconciliationSource;
  transaction: ValidatorTransactionReconciliationSource;
  billing_groups: ValidatorBillingGroup[];
};

export type ValidatorContractAnalysisContext = {
  document_id: string;
  analysis: ContractAnalysisResult;
  evidence_by_id: Map<string, EvidenceObject>;
  relationship_context?: {
    pricing_document_ids: string[];
    compliance_document_ids: string[];
    amendment_document_ids: string[];
  };
};

export type ValidatorFactLookups = {
  /**
   * V1 operational continuity (C-2): when the ceiling resolver returned no
   * ceiling because governing sources hold it, those sources (deciding first).
   */
  ceilingHold?: Readonly<{ kind: 'unavailable' | 'conflict' | 'unresolved';
    sources: readonly Readonly<{ documentId: string; documentName: string | null; reason: string }>[] }> | null;
  contractProjectCodeFacts: ValidatorFactRecord[];
  invoiceProjectCodeFacts: ValidatorFactRecord[];
  contractPartyNameFacts: ValidatorFactRecord[];
  contractIdentityDocumentIds: string[];
  pricingContextDocumentIds: string[];
  complianceContextDocumentIds: string[];
  amendmentContextDocumentIds: string[];
  nteFact: ValidatorFactRecord | null;
  contractDocumentId: string | null;
  contractCeilingTypeFact: ValidatorFactRecord | null;
  contractCeilingType: string | null;
  rateSchedulePresentFact: ValidatorFactRecord | null;
  rateSchedulePresent: boolean | null;
  rateRowCountFact: ValidatorFactRecord | null;
  rateRowCount: number | null;
  contractUploadGuidanceRateScheduleIncluded?: string | null;
  rateSchedulePagesFact: ValidatorFactRecord | null;
  rateSchedulePagesDisplay: string | null;
  rateUnitsDetectedFact: ValidatorFactRecord | null;
  rateUnitsDetected: string[];
  timeAndMaterialsPresentFact: ValidatorFactRecord | null;
  timeAndMaterialsPresent: boolean;
  rateScheduleFacts: ValidatorFactRecord[];
  rateScheduleItems: RateScheduleItem[];
  hasRateScheduleFacts: boolean;
  /**
   * Guarded serving only (absent in legacy mode): the rate-schedule state
   * projected from the governed rate-row reads and the pricing gate. Only
   * 'missing' is an evidence-qualified absence (P-A).
   */
  rateScheduleAuthority?: GuardedRateScheduleAuthority;
  /** Guarded serving only: source-qualified references for the verified rate pages of a governing schedule. */
  governedRatePages?: readonly GovernedRatePageReference[];
  /** Legacy fallback rows withheld because they cannot be proven distinct from a human-reviewed row (B3.1). */
  humanReviewFallbackWithheldRows?: readonly HumanReviewWithheldRow[];
};

/**
 * F-3: one withheld field an admitted document leaves without a value because
 * the operator confirmed it missing, with the review's source and provenance.
 */
export type OperatorConfirmedMissingField = Readonly<{
  documentId: string;
  /** Business-field key (provenance and alias keys resolved; a ceiling is `nte_amount`). */
  fieldKey: string;
  reviewId: string;
  reviewedBy: string;
  reviewedAt: string;
  reviewedSourceSha256: string | null;
  publicationId: string | null;
  generationId: string | null;
}>;

/** Human-review authority diagnostics for one execution (B3.1). */
export type HumanReviewDiagnostics = {
  /** Machine rows withheld from the pricing that governs this run. */
  withheldRows: readonly HumanReviewWithheldRow[];
  /** Reviewed values held fail-closed (stale page, ambiguity, unbound). */
  heldAssertions: readonly HeldRegionAssertion[];
};

export type ProjectValidatorInput = {
  project: ValidatorProjectRow;
  validationPhase: ProjectValidationPhase;
  documents: ValidatorDocumentRow[];
  assembledContractPricingRows: readonly ContractPricingAssemblyRow[];
  sourceArtifactSnapshot: readonly ValidatorSourceArtifactSnapshotEntry[];
  documentRelationships: DocumentRelationshipRecord[];
  precedenceFamilies: ResolvedDocumentPrecedenceFamily[];
  familyDocumentIds: ValidatorDocumentIdsByFamily;
  governingDocumentIds: ValidatorDocumentIdsByFamily;
  truthCategoryDocumentIds: ValidatorTruthCategoryDocumentIds;
  ruleStateByRuleId: Map<string, ValidationRuleState>;
  factsByDocumentId: Map<string, ValidatorFactRecord[]>;
  allFacts: ValidatorFactRecord[];
  mobileTickets: MobileTicketRow[];
  loadTickets: LoadTicketRow[];
  invoices: InvoiceRow[];
  invoiceLines: InvoiceLineRow[];
  mobileToLoadsMap: Map<string, LoadTicketRow[]>;
  invoiceLineToRateMap: Map<string, RateScheduleItem | null>;
  manualRateLinkOverrides?: Map<string, RateScheduleItem>;
  projectTotals: ProjectTotals;
  factLookups: ValidatorFactLookups;
  contractValidationContext: ValidatorContractAnalysisContext | null;
  transactionData?: ValidatorProjectTransactionData;
  reconciliationContext?: ValidatorReconciliationContext | null;
  /**
   * The single frozen canonical execution context for this run, assembled once
   * at validator-input construction. Rule packs must not read it to branch on
   * authority: their inputs are already normalized. It flows onward so findings,
   * exposure, clearance, persistence metadata, and optional publication all
   * identify the same authority mode and the same exact registry.
   */
  projectTruthAuthority?: CanonicalProjectTruthExecutionContext;
  humanReviewDiagnostics?: HumanReviewDiagnostics;
  /** Machine rate rows withheld by guarded rate-row authority (Gate 3); absent when guarded serving is off. */
  guardedRateRowWithheld?: readonly GuardedRateRowWithheld[];
  /**
   * F-3: withheld fields an operator confirmed missing on a document admitted to
   * this run. No value exists for them; checks needing them keep their own
   * semantics, and each is reported as an open finding (never a clean result).
   */
  operatorConfirmedMissing?: readonly OperatorConfirmedMissingField[];
  /**
   * Page text per document, from the extraction this execution already loaded
   * (B7.1). Read only by the document-reference pack; absent when no page text
   * was persisted.
   */
  documentPageText?: ReadonlyMap<string, readonly ValidatorDocumentPageText[]>;
  /** V1 acceptance: the publication/generation each guarded fact read pinned; null/absent outside guarded serving. */
  a2Generations?: ReadonlyMap<string, { publicationId: string | null; generationId: string | null }> | null;
};

export type ValidatorDocumentPageText = Readonly<{ page: number; text: string }>;

export type FindingEvidenceInput = {
  evidence_type: string;
  source_document_id?: string | null;
  source_page?: number | null;
  fact_id?: string | null;
  record_id?: string | null;
  field_name?: string | null;
  field_value?: unknown;
  note?: string | null;
};

export type ValidatorFindingResult = ValidationFinding & {
  evidence: ValidationEvidence[];
};

const PARTY_ABBREVIATIONS: Array<[RegExp, string]> = [
  [/\bCO\b/g, 'COMPANY'],
  [/\bCO\.\b/g, 'COMPANY'],
  [/\bCOMPANIES\b/g, 'COMPANY'],
  [/\bINCORPORATED\b/g, 'INC'],
  [/\bCORPORATION\b/g, 'CORP'],
  [/\bLIMITED\b/g, 'LTD'],
  [/\bL\.L\.C\b/g, 'LLC'],
  [/\bL L C\b/g, 'LLC'],
  [/\bAND\b/g, '&'],
];

const PARTY_SUFFIX_TOKENS = new Set([
  'INC',
  'LLC',
  'LTD',
  'CORP',
  'COMPANY',
  '&',
]);

function sortUnknown(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => sortUnknown(entry));
  }

  if (value != null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right, 'en-US'))
        .map(([key, entry]) => [key, sortUnknown(entry)]),
    );
  }

  return value;
}

export function stringifyValue(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  const serialized = JSON.stringify(sortUnknown(value));
  return typeof serialized === 'string' && serialized.length > 0
    ? serialized
    : null;
}

export function toNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === 'string') {
    const currency = normalizeCurrency(value);
    if (currency != null) return currency;

    const cleaned = value.replace(/,/g, '').trim();
    if (!cleaned) return null;

    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

export function toBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;

  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
    return null;
  }

  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', 'yes', 'y', '1'].includes(normalized)) return true;
    if (['false', 'no', 'n', '0'].includes(normalized)) return false;
  }

  return null;
}

export function normalizeCode(value: string | null | undefined): string | null {
  if (!value) return null;

  const normalized = value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '');

  return normalized.length > 0 ? normalized : null;
}

export function normalizePartyName(value: string | null | undefined): string | null {
  if (!value) return null;

  let normalized = value
    .toUpperCase()
    .replace(/[^A-Z0-9&\s.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  for (const [pattern, replacement] of PARTY_ABBREVIATIONS) {
    normalized = normalized.replace(pattern, replacement);
  }

  normalized = normalized
    .replace(/\bTHE\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return normalized.length > 0 ? normalized : null;
}

export function normalizeVendorName(value: string | null | undefined): string | null {
  const normalized = normalizePartyName(value);
  if (!normalized) return null;

  const tokens = normalized
    .replace(/[^A-Z0-9&\s]+/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 0 && !PARTY_SUFFIX_TOKENS.has(token));

  return tokens.length > 0 ? tokens.join(' ') : null;
}

export function partiesClearlyDifferent(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const normalizedLeft = normalizePartyName(left);
  const normalizedRight = normalizePartyName(right);

  if (!normalizedLeft || !normalizedRight) return false;
  if (normalizedLeft === normalizedRight) return false;

  const leftCore = normalizedLeft
    .split(' ')
    .filter((token) => token.length > 0 && !PARTY_SUFFIX_TOKENS.has(token));
  const rightCore = normalizedRight
    .split(' ')
    .filter((token) => token.length > 0 && !PARTY_SUFFIX_TOKENS.has(token));

  if (leftCore.length === 0 || rightCore.length === 0) {
    return normalizedLeft !== normalizedRight;
  }

  if (leftCore.join(' ') === rightCore.join(' ')) return false;

  const leftInsideRight = leftCore.every((token) => rightCore.includes(token));
  const rightInsideLeft = rightCore.every((token) => leftCore.includes(token));

  return !leftInsideRight && !rightInsideLeft;
}

export function uniqueStrings(values: Array<string | null | undefined>): string[] {
  return Array.from(
    new Set(
      values
        .map((value) => value?.trim())
        .filter((value): value is string => typeof value === 'string' && value.length > 0),
    ),
  );
}

export function readRowValue(
  row: StructuredRow,
  keys: readonly string[],
): unknown {
  for (const key of keys) {
    if (key in row && row[key] != null) return row[key];
  }

  return null;
}

export function readRowString(
  row: StructuredRow,
  keys: readonly string[],
): string | null {
  const value = readRowValue(row, keys);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  return null;
}

export function readRowNumber(
  row: StructuredRow,
  keys: readonly string[],
): number | null {
  return toNumber(readRowValue(row, keys));
}

export function collectRowIdentityKeys(
  row: StructuredRow,
  keys: readonly string[],
  options: { includeRowId?: boolean } = {},
): string[] {
  const values = uniqueStrings([
    readRowString(row, keys),
    options.includeRowId === false ? null : readRowString(row, ['id']),
  ]);

  return values.flatMap((value) => {
    const normalizedCode = normalizeCode(value);
    if (!normalizedCode || normalizedCode === value) return [value];
    return [value, normalizedCode];
  });
}

export function rowIdentifier(
  row: StructuredRow,
  preferredKeys: readonly string[],
  fallbackPrefix: string,
): string {
  return readRowString(row, preferredKeys)
    ?? readRowString(row, ['id'])
    ?? `${fallbackPrefix}:unknown`;
}

export function findFactRecords(
  factsByDocumentId: Map<string, ValidatorFactRecord[]>,
  documentIds: readonly string[],
  keys: readonly string[],
): ValidatorFactRecord[] {
  const wantedKeys = new Set(keys);
  const records: ValidatorFactRecord[] = [];

  for (const documentId of documentIds) {
    const docFacts = factsByDocumentId.get(documentId) ?? [];
    for (const fact of docFacts) {
      if (wantedKeys.has(fact.key)) {
        records.push(fact);
      }
    }
  }

  return records.sort(compareFactPriority);
}

export function findFirstFactRecord(
  factsByDocumentId: Map<string, ValidatorFactRecord[]>,
  documentIds: readonly string[],
  keys: readonly string[],
): ValidatorFactRecord | null {
  return findFactRecords(factsByDocumentId, documentIds, keys)[0] ?? null;
}

export function findFirstStringFact(
  factsByDocumentId: Map<string, ValidatorFactRecord[]>,
  documentIds: readonly string[],
  keys: readonly string[],
): string | null {
  const records = findFactRecords(factsByDocumentId, documentIds, keys);
  if (records.some(fact => fact.extractionConflict?.state === 'extraction_conflict')) return null;
  for (const fact of records) {
    const value = stringifyValue(fact.value);
    if (value) return value;
  }

  return null;
}

export function findFirstNumberFact(
  factsByDocumentId: Map<string, ValidatorFactRecord[]>,
  documentIds: readonly string[],
  keys: readonly string[],
): number | null {
  const records = findFactRecords(factsByDocumentId, documentIds, keys);
  if (records.some(fact => fact.extractionConflict?.state === 'extraction_conflict')) return null;
  for (const fact of records) {
    const value = toNumber(fact.value);
    if (value != null) return value;
  }

  return null;
}

export function isRuleEnabled(
  ruleStateByRuleId: Map<string, ValidationRuleState>,
  ruleId: string,
): boolean {
  const state = ruleStateByRuleId.get(ruleId);
  if (!state) return true;
  if (!state.enabled) return false;
  if (!state.muted_until) return true;

  return new Date(state.muted_until).getTime() <= Date.now();
}

export function resolveRuleTolerance(
  ruleStateByRuleId: Map<string, ValidationRuleState>,
  ruleId: string,
  defaultValue: number,
): number {
  const state = ruleStateByRuleId.get(ruleId);
  const override = state?.tolerance_override;

  if (typeof override === 'number' && Number.isFinite(override)) {
    return override;
  }

  if (override != null && typeof override === 'object' && !Array.isArray(override)) {
    const candidate = override as Record<string, unknown>;
    for (const key of ['value', 'tolerance', 'absolute', 'amount']) {
      const parsed = toNumber(candidate[key]);
      if (parsed != null) return parsed;
    }
  }

  return defaultValue;
}

export function makeEvidenceInput(params: FindingEvidenceInput): FindingEvidenceInput {
  return params;
}

export function structuredRowEvidenceInput(params: {
  evidenceType: string;
  row: StructuredRow;
  fieldName?: string | null;
  fieldValue?: unknown;
  note?: string | null;
}): FindingEvidenceInput {
  return {
    evidence_type: params.evidenceType,
    source_document_id:
      readRowString(params.row, ['source_document_id', 'document_id']) ?? null,
    record_id:
      readRowString(params.row, ['id', 'invoice_line_id', 'mobile_ticket_id', 'load_ticket_id'])
      ?? null,
    field_name: params.fieldName ?? null,
    field_value: params.fieldValue,
    note: params.note ?? null,
  };
}

export function makeFinding(params: {
  projectId: string;
  ruleId: string;
  category: ValidationCategory;
  severity: ValidationSeverity;
  subjectType: string;
  subjectId: string;
  status?: ValidationFinding['status'];
  field?: string | null;
  expected?: unknown;
  actual?: unknown;
  variance?: number | null;
  varianceUnit?: string | null;
  blockedReason?: string | null;
  decisionEligible?: boolean;
  actionEligible?: boolean;
  evidence?: FindingEvidenceInput[];
}): ValidatorFindingResult {
  const checkKey = `${params.ruleId}:${params.subjectId}`;
  const id = [checkKey, params.field ?? null]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join(':');

  const evidence = (params.evidence ?? []).map((entry, index) => ({
    id: `${id}:evidence:${index + 1}`,
    finding_id: id,
    evidence_type: entry.evidence_type,
    source_document_id: entry.source_document_id ?? null,
    source_page: entry.source_page ?? null,
    fact_id: entry.fact_id ?? null,
    record_id: entry.record_id ?? null,
    field_name: entry.field_name ?? null,
    field_value: stringifyValue(entry.field_value),
    note: entry.note ?? null,
    created_at: PURE_VALIDATOR_TIMESTAMP,
  }));

  return {
    ...normalizeValidationFinding({
      id,
      run_id: PURE_VALIDATOR_RUN_ID,
      project_id: params.projectId,
      rule_id: params.ruleId,
      check_key: checkKey,
      category: params.category,
      severity: params.severity,
      status: params.status ?? 'open',
      subject_type: params.subjectType,
      subject_id: params.subjectId,
      field: params.field ?? null,
      expected: stringifyValue(params.expected),
      actual: stringifyValue(params.actual),
      variance: params.variance ?? null,
      variance_unit: params.varianceUnit ?? null,
      blocked_reason: params.blockedReason ?? null,
      evidence_refs: evidence.map((entry) => (
        [
          entry.evidence_type,
          entry.source_document_id ?? 'no-document',
          entry.record_id ?? entry.field_name ?? 'no-record',
        ].join(':')
      )),
      decision_eligible: params.decisionEligible ?? false,
      action_eligible: params.actionEligible ?? false,
      linked_decision_id: null,
      linked_action_id: null,
      resolved_by_user_id: null,
      resolved_at: null,
      created_at: PURE_VALIDATOR_TIMESTAMP,
      updated_at: PURE_VALIDATOR_TIMESTAMP,
    }),
    id,
    evidence,
  };
}

function isBlockingFindingsOpenOrRelevant(finding: ValidationFinding): boolean {
  return finding.status === 'open' && isBlockingFinding(finding);
}

function unsupportedAmountFromExposure(
  exposure: ProjectExposureSummary | null | undefined,
): number | null {
  if (!exposure) return null;

  const unsupported = exposure.total_billed_amount - exposure.total_fully_reconciled_amount;
  return Number.isFinite(unsupported) ? Math.max(0, unsupported) : null;
}

export function blockingReasons(findings: readonly ValidationFinding[]): string[] {
  return uniqueStrings(
    findings
      .filter((finding) => isBlockingFindingsOpenOrRelevant(finding))
      .map((finding) => normalizeValidationFinding(finding).problem ?? finding.blocked_reason),
  );
}

export function hasBlockingFindings(findings: readonly ValidationFinding[]): boolean {
  return findings.some((finding) => isBlockingFindingsOpenOrRelevant(finding));
}

export function sortFindings<T extends ValidationFinding>(findings: readonly T[]): T[] {
  const categoryRank: Record<ValidationCategory, number> = {
    required_sources: 0,
    identity_consistency: 1,
    financial_integrity: 2,
    ticket_integrity: 3,
  };

  return [...findings].sort((left, right) => {
    const categoryDelta = categoryRank[left.category] - categoryRank[right.category];
    if (categoryDelta !== 0) return categoryDelta;

    const severityDelta = severityRankForFinding(left) - severityRankForFinding(right);
    if (severityDelta !== 0) return severityDelta;

    const ruleDelta = left.rule_id.localeCompare(right.rule_id, 'en-US');
    if (ruleDelta !== 0) return ruleDelta;

    return left.subject_id.localeCompare(right.subject_id, 'en-US');
  });
}

const FINDING_FACT_KEYS_BY_RULE_ID: Record<string, string[]> = {
  FINANCIAL_RATE_BASED_SCHEDULE_REQUIRED: ['rate_schedule_present'],
  FINANCIAL_RATE_BASED_ROWS_REQUIRED: ['rate_row_count'],
  FINANCIAL_RATE_BASED_PAGES_REQUIRED: ['rate_schedule_pages'],
  FINANCIAL_RATE_BASED_PRICING_APPLICABILITY_UNCLEAR: [
    'rate_schedule_present',
    'pricing_applicability',
    'disposal_fee_treatment',
    'fema_eligibility_gate',
  ],
  FINANCIAL_RATE_BASED_UNIT_COVERAGE_INCOMPLETE: [
    'rate_units_detected',
    'time_and_materials_present',
  ],
  FINANCIAL_RATE_BASED_ACTIVATION_GATE_UNRESOLVED: [
    'activation_trigger_type',
    'authorization_required',
    'performance_start_basis',
  ],
  CONTRACT_RATE_SCHEDULE_HINT_MISMATCH: ['rate_row_count', 'rate_schedule_present'],
  FINANCIAL_INVOICE_LINE_CODE_EXISTS_IN_CONTRACT: [
    'rate_code',
    'rate_table',
    'hauling_rates',
    'tipping_fees',
  ],
  FINANCIAL_INVOICE_UNIT_PRICE_MATCHES_CONTRACT_RATE: [
    'rate_code',
    'unit_price',
    'rate_table',
    'hauling_rates',
    'tipping_fees',
  ],
  FINANCIAL_INVOICE_VENDOR_MATCHES_CONTRACT_CONTRACTOR: [
    'contractor_name',
    'vendor_name',
  ],
  FINANCIAL_INVOICE_CLIENT_MATCHES_CONTRACT_CLIENT: [
    'owner_name',
    'client_name',
    'bill_to_name',
  ],
  FINANCIAL_INVOICE_CLIENT_MISSING_FOR_CONTRACT_COMPARISON: [
    'owner_name',
    'client_name',
    'bill_to_name',
  ],
  FINANCIAL_INVOICE_SERVICE_PERIOD_WITHIN_CONTRACT_TERM: [
    'period_start',
    'period_end',
    'term_start_date',
    'term_end_date',
    'effective_date',
    'expiration_date',
  ],
  FINANCIAL_INVOICE_SERVICE_PERIOD_MISSING: [
    'period_start',
    'period_end',
  ],
  FINANCIAL_INVOICE_TOTAL_RECONCILES_TO_LINE_ITEMS: [
    'line_total',
    'total_amount',
    'invoice_total',
    'billed_amount',
  ],
  INVOICE_DUPLICATE_BILLED_LINE: ['invoice_number', 'rate_code', 'line_total'],
  INVOICE_LINE_REQUIRES_BILLING_KEY: ['invoice_number', 'rate_code', 'description', 'line_total'],
  FINANCIAL_NTE_FACT_MISSING: ['nte_amount', 'contract_ceiling'],
  FINANCIAL_NTE_EXCEEDED: ['billed_total', 'nte_amount', 'contract_ceiling'],
  FINANCIAL_NTE_APPROACHING: ['billed_total', 'nte_amount', 'contract_ceiling'],
  SOURCES_NO_CONTRACT: ['contract_document'],
  SOURCES_NO_RATE_SCHEDULE: ['rate_schedule'],
  SOURCES_NO_INVOICE_DATA: ['invoice_data'],
  SOURCES_NO_TICKET_DATA: ['ticket_data', 'transaction_data'],
};

const FINDING_MESSAGE_BY_RULE_ID: Record<string, string> = {
  FINANCIAL_RATE_BASED_SCHEDULE_REQUIRED: 'Rate-based contract has no valid rate schedule',
  FINANCIAL_RATE_BASED_ROWS_REQUIRED:
    'Rate schedule present but insufficient rows to support operations',
  FINANCIAL_RATE_BASED_PAGES_REQUIRED:
    'Rate schedule pages could not be confidently identified',
  FINANCIAL_RATE_BASED_PRICING_APPLICABILITY_UNCLEAR:
    'Pricing schedule present but applicability is unresolved',
  FINANCIAL_RATE_BASED_UNIT_COVERAGE_INCOMPLETE:
    'Rate schedule detected but unit coverage may be incomplete',
  FINANCIAL_RATE_BASED_ACTIVATION_GATE_UNRESOLVED:
    'Activation trigger detected but status unresolved',
  CONTRACT_RATE_SCHEDULE_HINT_MISMATCH:
    'Operator indicated a rate schedule was included, but none was extracted',
  FINANCIAL_INVOICE_LINE_CODE_EXISTS_IN_CONTRACT:
    'Invoice line code is not found in governing contract schedule',
  FINANCIAL_INVOICE_UNIT_PRICE_MATCHES_CONTRACT_RATE:
    'Invoice unit price does not match governing contract rate',
  FINANCIAL_INVOICE_VENDOR_MATCHES_CONTRACT_CONTRACTOR:
    'Invoice contractor does not match contract contractor',
  FINANCIAL_INVOICE_CLIENT_MATCHES_CONTRACT_CLIENT:
    'Invoice client does not match governing contract client',
  FINANCIAL_INVOICE_CLIENT_MISSING_FOR_CONTRACT_COMPARISON:
    'Invoice client could not be extracted for governing contract comparison',
  FINANCIAL_INVOICE_SERVICE_PERIOD_WITHIN_CONTRACT_TERM:
    'Invoice service period falls outside governing contract term',
  FINANCIAL_INVOICE_SERVICE_PERIOD_MISSING:
    'Invoice service period could not be extracted for governing contract comparison',
  SOURCES_NO_INVOICE_DATA:
    'Invoice data is required for the current validation phase',
  FINANCIAL_INVOICE_TOTAL_RECONCILES_TO_LINE_ITEMS:
    'Invoice totals do not reconcile to billed line items',
  INVOICE_DUPLICATE_BILLED_LINE:
    'Duplicate billed line appears more than once on the invoice',
  INVOICE_LINE_REQUIRES_BILLING_KEY:
    'Invoice line is missing the billing key required for validation',
};

function humanizeRuleId(ruleId: string): string {
  return ruleId
    .toLowerCase()
    .split(/[_:]+/g)
    .filter((token) => token.length > 0)
    .map((token, index) => (
      index === 0 ? token[0]?.toUpperCase() + token.slice(1) : token
    ))
    .join(' ');
}

export function messageForFinding(finding: ValidationFinding): string {
  const normalized = normalizeValidationFinding(finding);
  if (normalized.problem) return normalized.problem;

  const explicit = FINDING_MESSAGE_BY_RULE_ID[finding.rule_id];
  if (explicit) return explicit;

  if (finding.blocked_reason) return finding.blocked_reason;

  if (finding.field && finding.expected && finding.actual) {
    return `${finding.field} expected ${finding.expected} but found ${finding.actual}`;
  }

  if (finding.field && finding.actual) {
    return `${finding.field} found ${finding.actual}`;
  }

  if (finding.field && finding.expected) {
    return `${finding.field} expected ${finding.expected}`;
  }

  return humanizeRuleId(finding.rule_id);
}

export function factKeysForFinding(finding: ValidationFinding): string[] {
  const explicit = FINDING_FACT_KEYS_BY_RULE_ID[finding.rule_id];
  if (explicit) return explicit;

  return finding.field ? [finding.field] : [];
}

export function toValidatorSummaryItem(
  finding: ValidationFinding,
): ValidatorSummaryItem {
  const normalized = normalizeValidationFinding(finding);
  return {
    rule_id: finding.rule_id,
    severity: finding.severity,
    subject_type: finding.subject_type,
    subject_id: finding.subject_id,
    field: finding.field,
    fact_keys: factKeysForFinding(finding),
    message: messageForFinding(finding),
    finding_disposition: normalized.finding_disposition ?? null,
    business_severity: normalized.business_severity ?? null,
    problem: normalized.problem ?? null,
    impact: normalized.impact ?? null,
    required_action: normalized.required_action ?? null,
    evidence_refs: normalized.evidence_refs ?? [],
    source_family: normalized.source_family ?? null,
    affected_amount: normalized.affected_amount ?? null,
    approval_gate_effect: normalized.approval_gate_effect ?? null,
  };
}

function findingDocumentId(finding: ValidationFinding): string | null {
  if (finding.subject_type === 'document' && finding.subject_id.trim().length > 0) {
    return finding.subject_id;
  }

  return null;
}

function findingEvidenceDocumentId(finding: ValidationFinding): string | null {
  const withEvidence = finding as ValidationFinding & {
    evidence?: Array<{ source_document_id?: string | null }>;
  };
  return withEvidence.evidence?.find((entry) => entry.source_document_id)?.source_document_id ?? null;
}

function findingSourceDocumentId(finding: ValidationFinding): string | null {
  return findingDocumentId(finding) ?? findingEvidenceDocumentId(finding);
}

function findingPriorityRank(finding: ValidationFinding): number {
  if (isBlockingFinding(finding)) return 0;
  if (finding.severity === 'warning') return 1;
  if (finding.severity === 'critical') return 2;
  return 3;
}

function deriveInvoiceExceptionEligibility(
  openFindings: readonly ValidationFinding[],
): InvoiceExceptionEligibility {
  const ticketFindings = openFindings.filter((finding) => {
    const normalized = normalizeValidationFinding(finding);
    const searchable = [
      finding.rule_id,
      finding.check_key,
      finding.category,
      finding.subject_type,
      normalized.source_family,
      normalized.problem,
      normalized.required_action,
    ].filter(Boolean).join(' ').toLowerCase();
    return searchable.includes('ticket');
  });
  const basisFinding = ticketFindings[0] ?? openFindings[0] ?? null;
  const hasBlocker = openFindings.some((finding) => isBlockingFinding(finding));
  const hasTicketGaps = ticketFindings.length > 0;

  return {
    open_ticket_count: ticketFindings.length,
    approval_gate_basis: basisFinding
      ? [
          messageForFinding(basisFinding),
          basisFinding.linked_action_id ? `linked action ${basisFinding.linked_action_id}` : null,
        ].filter(Boolean).join('; ')
      : 'No open validator ticket exception basis.',
    exception_type: hasBlocker
      ? 'blocking_validator_exception'
      : hasTicketGaps
        ? 'ticket_support_exception'
        : openFindings.length > 0
          ? 'validator_warning_exception'
          : 'none',
    required_approval_condition: hasBlocker
      ? 'Resolve blocking validator findings before approval can clear.'
      : openFindings.length > 0
        ? 'Operator exception approval is required while open validator findings remain.'
        : 'No exception approval condition required.',
  };
}

function deriveReviewedDocumentsWithWarnings(
  openFindings: readonly ValidationFinding[],
): ReviewedDocumentWithWarnings[] {
  const warningCountsByDocumentId = new Map<string, { count: number; source: string }>();

  for (const finding of openFindings) {
    if (finding.severity !== 'warning') continue;
    const documentId = findingSourceDocumentId(finding);
    if (!documentId) continue;

    const current = warningCountsByDocumentId.get(documentId);
    warningCountsByDocumentId.set(documentId, {
      count: (current?.count ?? 0) + 1,
      source: current?.source ?? `validator_finding:${finding.id}`,
    });
  }

  return [...warningCountsByDocumentId.entries()]
    .map(([document_id, entry]) => ({
      document_id,
      warning_count: entry.count,
      review_event_source: entry.source,
    }))
    .sort((left, right) =>
      right.warning_count - left.warning_count
      || left.document_id.localeCompare(right.document_id, 'en-US'),
    );
}

function deriveFirstDocumentToInspect(
  openFindings: readonly ValidationFinding[],
): FirstDocumentToInspect | null {
  const candidate = [...openFindings]
    .filter((finding) => findingSourceDocumentId(finding) != null)
    .sort((left, right) => {
      const priorityDelta = findingPriorityRank(left) - findingPriorityRank(right);
      if (priorityDelta !== 0) return priorityDelta;
      return left.created_at.localeCompare(right.created_at, 'en-US');
    })[0] ?? null;
  const documentId = candidate ? findingSourceDocumentId(candidate) : null;
  if (!candidate || !documentId) return null;

  return {
    document_id: documentId,
    risk_reason: messageForFinding(candidate),
    linked_action_id: candidate.linked_action_id ?? null,
    priority_source: `validator_finding:${candidate.id}`,
  };
}

export function deriveValidatorStatus(
  findings: readonly ValidationFinding[],
): ValidatorStatus {
  const openFindings = findings.filter((finding) => finding.status === 'open');
  if (openFindings.some((finding) => isBlockingFinding(finding))) {
    return 'BLOCKED';
  }
  if (openFindings.length === 0) {
    return 'READY';
  }
  return 'NEEDS_REVIEW';
}

export function buildValidationSummary(
  findings: readonly ValidationFinding[],
  status: ValidationStatus,
  options: {
    contractInvoiceReconciliation?: ContractInvoiceReconciliationSummary | null;
    invoiceTransactionReconciliation?: InvoiceTransactionReconciliationSummary | null;
    crossDocumentRateVerification?: CrossDocumentRateVerificationSummary | null;
    reconciliation?: ProjectReconciliationSummary | null;
    exposure?: ProjectExposureSummary | null;
    nte_amount?: number | null;
    total_billed?: number | null;
    contractDocumentId?: string | null;
    contractValidationContext?: ValidatorContractAnalysisContext | null;
    validationPhase?: ProjectValidationPhase | null;
    /** V1 final closure: the source each document was on when this run read it. */
    sourceIdentity?: ValidationSummarySourceIdentity | null;
    /** V1 final authority acceptance: the evidence its contract-derived values depend on. */
    evidenceSet?: ValidationSummaryEvidenceSet | null;
  } = {},
): ValidationSummary {
  const normalizedFindings = findings.map((finding) => normalizeValidationFinding(finding));
  const criticalCount = blockerFindingCount(normalizedFindings);
  const warningCount = warningFindingCount(normalizedFindings);
  const requiresReviewCount = requiresReviewFindingCount(normalizedFindings);
  const infoCount = infoFindingCount(normalizedFindings);
  const openFindings = findings.filter((finding) => finding.status === 'open');
  const validatorOpenItems = openFindings.map(toValidatorSummaryItem);
  const validatorBlockers = openFindings
    .filter((finding) => isBlockingFinding(finding))
    .map(toValidatorSummaryItem);
  const invoiceExceptionEligibility = deriveInvoiceExceptionEligibility(openFindings);
  const reviewedDocumentsWithWarnings = deriveReviewedDocumentsWithWarnings(openFindings);
  const firstDocumentToInspect = deriveFirstDocumentToInspect(openFindings);
  const unsupportedAmount = unsupportedAmountFromExposure(options.exposure ?? null);
  const atRiskAmount =
    options.exposure != null && Number.isFinite(options.exposure.total_at_risk_amount)
      ? options.exposure.total_at_risk_amount
      : null;
  const requiresVerificationAmount =
    options.exposure?.total_requires_verification_amount ?? null;
  const contractExecutedDate =
    options.contractValidationContext?.analysis.contract_identity?.executed_date;
  const governingContractFullyExecuted =
    contractExecutedDate?.value != null
    && String(contractExecutedDate.value).trim().length > 0
    && (contractExecutedDate.state === 'explicit' || contractExecutedDate.state === 'derived');
  const activationInReview = openFindings.some(
    (finding) => finding.rule_id === 'FINANCIAL_RATE_BASED_ACTIVATION_GATE_UNRESOLVED',
  );
  const pricingInReview = openFindings.some(
    (finding) => finding.rule_id === 'FINANCIAL_RATE_BASED_PRICING_APPLICABILITY_UNCLEAR',
  );
  const allRateUnitsMatched =
    options.crossDocumentRateVerification != null
    && options.crossDocumentRateVerification.comparable_units > 0
    && options.crossDocumentRateVerification.matched_units === options.crossDocumentRateVerification.comparable_units
    && options.crossDocumentRateVerification.missing_contract_rate_units === 0
    && options.crossDocumentRateVerification.category_mismatch_units === 0
    && options.crossDocumentRateVerification.rate_mismatch_units === 0
    && options.crossDocumentRateVerification.unsupported_work_units === 0;
  const activationGateStatus =
    activationInReview
      ? 'in_review'
      : governingContractFullyExecuted
        ? 'satisfied'
        : 'unknown';
  const pricingApplicabilityStatus =
    pricingInReview
      ? 'in_review'
      : governingContractFullyExecuted && activationGateStatus === 'satisfied' && allRateUnitsMatched
        ? 'confirmed'
        : 'unknown';

  return {
    status,
    last_run_at: null,
    critical_count: criticalCount,
    warning_count: warningCount,
    info_count: infoCount,
    blocker_count: criticalCount,
    requires_review_count: requiresReviewCount,
    open_count: openFindings.length,
    blocked_reasons: blockingReasons(findings),
    trigger_source: null,
    validator_status: deriveValidatorStatus(findings),
    readiness:
      status === 'NOT_READY'
        ? 'NOT_READY'
        : deriveValidatorStatus(findings),
    validation_phase: options.validationPhase ?? 'contract_setup',
    validator_open_items: validatorOpenItems,
    validator_blockers: validatorBlockers,
    contract_invoice_reconciliation:
      options.contractInvoiceReconciliation ?? null,
    invoice_transaction_reconciliation:
      options.invoiceTransactionReconciliation ?? null,
    cross_document_rate_verification:
      options.crossDocumentRateVerification ?? null,
    reconciliation:
      options.reconciliation ?? null,
    exposure:
      options.exposure ?? null,
    nte_amount: options.nte_amount ?? null,
    total_billed: options.total_billed ?? null,
    requires_verification_amount: requiresVerificationAmount,
    requires_verification:
      requiresVerificationAmount == null
        ? null
        : requiresVerificationAmount > 0,
    at_risk_amount: atRiskAmount,
    unsupported_amount: unsupportedAmount,
    invoice_exception_eligibility: invoiceExceptionEligibility,
    reviewed_documents_with_warnings: reviewedDocumentsWithWarnings,
    first_document_to_inspect: firstDocumentToInspect,
    contract_document_id:
      options.contractDocumentId
      ?? options.contractValidationContext?.document_id
      ?? null,
    source_identity: options.sourceIdentity ?? null,
    evidence_set: options.evidenceSet ?? null,
    contract_validation_context: options.contractValidationContext
      ? {
        document_id: options.contractValidationContext.document_id,
        analysis: options.contractValidationContext.analysis,
        relationship_context: options.contractValidationContext.relationship_context ?? null,
      }
      : null,
    activation_gate_status: activationGateStatus,
    activation_gate_status_reason:
      activationGateStatus === 'satisfied'
        ? 'Governing contract treated as active because it is fully executed and no inactive override was found.'
        : null,
    pricing_applicability_status: pricingApplicabilityStatus,
  };
}

function compareFactPriority(left: ValidatorFactRecord, right: ValidatorFactRecord): number {
  const priority: Record<ValidatorFactSource, number> = {
    human_override: 0,
    human_assertion: 0.5,
    human_review: 1,
    canonical_contract_intelligence: 2,
    normalized_row: 3,
    legacy_structured_field: 4,
    legacy_typed_field: 5,
    legacy_section_signal: 6,
  };

  const priorityDelta = priority[left.source] - priority[right.source];
  if (priorityDelta !== 0) return priorityDelta;

  return left.key.localeCompare(right.key, 'en-US');
}

export function normalizeLooseText(value: string | null | undefined): string | null {
  return normalizeString(value)?.toUpperCase() ?? null;
}
