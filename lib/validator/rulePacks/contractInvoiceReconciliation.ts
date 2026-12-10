import {
  describeInvoiceReconciliation,
  findHumanInvoiceAmount,
  INVOICE_ADJUSTMENT_FACT_KEY,
  INVOICE_BILLED_AMOUNT_BASIS_FACT_KEY,
  invoiceLedgerLineIdentity,
  invoiceTotalIsSourceStated,
  ledgerAmount,
  reconcileInvoiceLedger,
  reviewedInvoiceAdjustment,
} from '@/lib/invoices/invoiceReconciliation';
import {
  deriveBillingKeysForInvoiceLine,
  deriveInvoiceRateKey,
  indexRateScheduleItemsByCanonicalKeys,
  matchRateScheduleItemForInvoiceLine,
  readInvoiceLineMatchDimensions,
} from '@/lib/validator/billingKeys';
import {
  collectRowIdentityKeys,
  findFactRecords,
  isRuleEnabled,
  makeEvidenceInput,
  makeFinding,
  normalizeVendorName,
  normalizeCode,
  partiesClearlyDifferent,
  readRowNumber,
  readRowString,
  rowIdentifier,
  structuredRowEvidenceInput,
  toNumber,
  type InvoiceLineRow,
  type InvoiceRow,
  type ProjectValidatorInput,
  type RateScheduleItem,
  type ValidatorFactRecord,
  type ValidatorFindingResult,
} from '@/lib/validator/shared';
import type {
  ContractInvoiceReconciliationStatus,
  ContractInvoiceReconciliationSummary,
} from '@/types/validator';

const CATEGORY = 'financial_integrity';

const CONTRACTOR_FACT_KEYS = ['contractor_name', 'vendor_name'] as const;
const CLIENT_FACT_KEYS = ['owner_name', 'client_name', 'customer_name'] as const;
const CONTRACT_TERM_START_FACT_KEYS = ['term_start_date', 'effective_date'] as const;
const CONTRACT_TERM_END_FACT_KEYS = ['term_end_date', 'expiration_date'] as const;

const INVOICE_IDENTITY_KEYS = [
  'id',
  'invoice_id',
  'source_document_id',
  'document_id',
  'invoice_number',
  'invoice_no',
  'number',
] as const;
const INVOICE_CONTRACTOR_KEYS = [
  'contractor_name',
  'vendor_name',
  'invoice_vendor',
  'vendor',
  'contractor',
  'payee_name',
] as const;
const INVOICE_CLIENT_KEYS = [
  'client_name',
  'owner_name',
  'customer_name',
  'bill_to_name',
  'bill_to',
  'recipient_name',
  'invoice_recipient',
  'applicant_name',
] as const;
const INVOICE_TOTAL_KEYS = [
  'total_amount',
  'invoice_total',
  'billed_amount',
  'current_amount_due',
  'amount_due',
  'subtotal',
  'net_amount',
  'currentPaymentDue',
  'total',
  'amount',
] as const;
const INVOICE_PERIOD_START_KEYS = [
  'period_start',
  'service_period_start',
  'service_start',
  'service_start_date',
  'work_start_date',
  'from_date',
  'start_date',
  'service_date',
  'work_date',
  'date_of_service',
] as const;
const INVOICE_PERIOD_END_KEYS = [
  'period_end',
  'service_period_end',
  'service_end',
  'service_end_date',
  'work_end_date',
  'to_date',
  'end_date',
  'service_date',
  'work_date',
  'date_of_service',
] as const;

const INVOICE_LINE_ID_KEYS = ['id', 'invoice_line_id', 'line_id'] as const;
const INVOICE_LINE_RATE_CODE_KEYS = [
  'rate_code',
  'contract_rate_code',
  'item_code',
  'service_code',
  'code',
  'line_code',
  'clin',
  'rate_item_code',
  'service_item_code',
  'line_item_code',
] as const;
const INVOICE_LINE_DESCRIPTION_KEYS = [
  'description',
  'rate_description',
  'item_description',
  'line_description',
  'service_item',
  'service_description',
  'name',
  'item',
  'rate_raw',
] as const;
const INVOICE_LINE_RATE_KEYS = [
  'billed_rate',
  'unit_rate',
  'rate',
  'price',
  'contract_rate',
  'unit_price',
  'bill_rate',
  'amount_per_unit',
  'unit_cost',
  'uom_rate',
  'rate_raw',
] as const;
const EXPLICIT_INVOICE_LINE_RATE_KEYS = new Set<string>([
  'billed_rate',
  'unit_rate',
  'rate',
  'price',
  'contract_rate',
  'unit_price',
  'bill_rate',
  'amount_per_unit',
  'unit_cost',
  'uom_rate',
]);
const INVOICE_LINE_QUANTITY_KEYS = [
  'quantity',
  'qty',
  'units',
  'volume',
  'cubic_yards',
  'tons',
] as const;
const INVOICE_LINE_MATERIAL_KEYS = ['material', 'material_type', 'debris_type'] as const;
const INVOICE_LINE_SERVICE_ITEM_KEYS = [
  'service_item',
  'service_item_code',
  'line_service_item',
] as const;
const INVOICE_LINE_TOTAL_KEYS = [
  'line_total',
  'extended_amount',
  'total_amount',
  'amount',
  'total',
  'extended_cost',
  'line_amount',
  'net_amount',
] as const;

type InvoiceMetadata = {
  key: string;
  subject_id: string;
  source_document_id: string | null;
  invoice_number: string | null;
  vendor_name: string | null;
  vendor_name_source: ResolvedVendorSource;
  client_name: string | null;
  period_start: string | null;
  period_end: string | null;
  total_amount: number | null;
  /** Ledger inputs (lib/invoices/invoiceReconciliation.ts): stated subtotal, tax and retainage. */
  subtotal_amount: number | null;
  tax_amount: number | null;
  retainage_amount: number | null;
  /** An operator's source-bound deduction (never an extracted value). */
  reviewed_adjustment_amount: number | null;
  /** Fact records that say whether the total is source-stated (lib/invoices/invoiceReconciliation.ts). */
  total_basis_records: ValidatorFactRecord[];
  row: InvoiceRow | null;
  line_items: CanonicalInvoiceLine[];
  vendor_facts: ValidatorFactRecord[];
  client_facts: ValidatorFactRecord[];
  period_start_facts: ValidatorFactRecord[];
  period_end_facts: ValidatorFactRecord[];
  total_facts: ValidatorFactRecord[];
  component_facts: ValidatorFactRecord[];
};

type ResolvedVendorSource =
  | 'human_override'
  | 'human_review'
  | 'canonical_fact'
  | 'machine_fallback'
  | null;

type CanonicalInvoiceLine = {
  line_id: string;
  source_document_id: string | null;
  invoice_number: string | null;
  rate_code: string | null;
  description: string | null;
  service_item: string | null;
  material: string | null;
  unit_price: number | null;
  rejected_unit_price: number | null;
  quantity: number | null;
  line_total: number | null;
  /** Stated haul route and unit: independent dimensions the matcher discriminates on. */
  route: string | null;
  unit_type: string | null;
  row: InvoiceLineRow;
  billing_rate_key: string | null;
  description_match_key: string | null;
  site_material_key: string | null;
  invoice_rate_key: string | null;
};

export type ContractInvoiceReconciliationResult = {
  findings: ValidatorFindingResult[];
  summary: ContractInvoiceReconciliationSummary;
};

function uniqueStrings(values: Array<string | null | undefined>): string[] {
  return Array.from(
    new Set(
      values.filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0,
      ),
    ),
  );
}

function factStringValue(facts: readonly ValidatorFactRecord[]): string | null {
  if (facts.some(fact => fact.extractionConflict?.state === 'extraction_conflict')) return null;
  for (const fact of facts) {
    if (typeof fact.value === 'string' && fact.value.trim().length > 0) {
      return fact.value.trim();
    }
  }

  return null;
}

function vendorSourceLabel(source: ResolvedVendorSource): string {
  switch (source) {
    case 'human_override':
      return 'human override';
    case 'human_review':
      return 'human reviewed';
    case 'canonical_fact':
      return 'canonical fact';
    case 'machine_fallback':
      return 'machine fallback';
    default:
      return 'unresolved';
  }
}

function resolvedVendorSource(fact: ValidatorFactRecord | null): ResolvedVendorSource {
  if (!fact) return null;
  if (fact.source === 'human_override') return 'human_override';
  if (fact.source === 'human_review') return 'human_review';
  if (
    fact.source === 'canonical_contract_intelligence'
    || fact.source === 'normalized_row'
  ) {
    return 'canonical_fact';
  }
  return 'machine_fallback';
}

function resolvedVendorValue(facts: readonly ValidatorFactRecord[]): {
  value: string | null;
  source: ResolvedVendorSource;
} {
  if (facts.some(fact => fact.extractionConflict?.state === 'extraction_conflict')) {
    return { value: null, source: null };
  }
  for (const fact of facts) {
    if (typeof fact.value === 'string' && fact.value.trim().length > 0) {
      return {
        value: fact.value.trim(),
        source: resolvedVendorSource(fact),
      };
    }
  }

  return { value: null, source: null };
}

function vendorNamesMatch(
  actual: string | null | undefined,
  expected: string | null | undefined,
): boolean {
  const normalizedActual = normalizeVendorName(actual);
  const normalizedExpected = normalizeVendorName(expected);
  return !!normalizedActual && !!normalizedExpected && normalizedActual === normalizedExpected;
}

function factNumberValue(facts: readonly ValidatorFactRecord[]): number | null {
  if (facts.some(fact => fact.extractionConflict?.state === 'extraction_conflict')) return null;
  for (const fact of facts) {
    const value = toNumber(fact.value);
    if (value != null) return value;
  }

  return null;
}

function readSemanticInvoiceUnitPrice(row: InvoiceLineRow): number | null {
  let candidate: number | null = null;
  let sourceKey: string | null = null;
  for (const key of INVOICE_LINE_RATE_KEYS) {
    candidate = readRowNumber(row, [key]);
    if (candidate != null) {
      sourceKey = key;
      break;
    }
  }
  if (candidate == null) return null;

  const quantity = readRowNumber(row, INVOICE_LINE_QUANTITY_KEYS);
  const lineTotal = readRowNumber(row, INVOICE_LINE_TOTAL_KEYS);
  const explicitRateField = sourceKey != null && EXPLICIT_INVOICE_LINE_RATE_KEYS.has(sourceKey);
  if (!explicitRateField && lineTotal != null && Math.abs(candidate - lineTotal) <= 0.01) return null;

  if (!explicitRateField && quantity != null && Math.abs(candidate - quantity) <= 0.01) {
    const derivedRate =
      quantity > 0 && lineTotal != null
        ? lineTotal / quantity
        : null;
    if (derivedRate == null || Math.abs(derivedRate - candidate) > 0.01) {
      return null;
    }
  }

  return candidate;
}

function evidenceFromFacts(
  facts: readonly ValidatorFactRecord[],
  limit = 12,
) {
  return facts
    .flatMap((fact) => fact.evidence.map((evidence) => makeEvidenceInput(evidence)))
    .slice(0, limit);
}

function parseDateValue(value: string | null | undefined): number | null {
  if (!value) return null;

  const trimmed = value.trim();
  if (!trimmed) return null;

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const parsed = Date.parse(`${trimmed}T00:00:00Z`);
    return Number.isFinite(parsed) ? parsed : null;
  }

  const slashMatch = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (slashMatch) {
    const month = Number(slashMatch[1]);
    const day = Number(slashMatch[2]);
    const rawYear = Number(slashMatch[3]);
    const year = rawYear < 100 ? 2000 + rawYear : rawYear;
    const parsed = Date.UTC(year, month - 1, day);
    return Number.isFinite(parsed) ? parsed : null;
  }

  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function overlapsDateRange(params: {
  leftStart: number;
  leftEnd: number;
  rightStart: number;
  rightEnd: number;
}): boolean {
  return params.leftStart <= params.rightEnd && params.leftEnd >= params.rightStart;
}

function reduceStatus(
  statuses: ContractInvoiceReconciliationStatus[],
): ContractInvoiceReconciliationStatus {
  if (statuses.length === 0) return 'MISSING';
  if (statuses.includes('MISMATCH')) return 'MISMATCH';
  if (statuses.every((status) => status === 'MISSING')) return 'MISSING';
  if (statuses.includes('MISSING')) return 'PARTIAL';
  return 'MATCH';
}

function rowFactIdentifiers(row: InvoiceRow): string[] {
  return collectRowIdentityKeys(row, INVOICE_IDENTITY_KEYS);
}

function createInvoiceMetadata(params: {
  key: string;
  subjectId: string;
  sourceDocumentId?: string | null;
  invoiceNumber?: string | null;
}): InvoiceMetadata {
  return {
    key: params.key,
    subject_id: params.subjectId,
    source_document_id: params.sourceDocumentId ?? null,
    invoice_number: params.invoiceNumber ?? null,
    vendor_name: null,
    vendor_name_source: null,
    client_name: null,
    period_start: null,
    period_end: null,
    total_amount: null,
    subtotal_amount: null,
    tax_amount: null,
    retainage_amount: null,
    reviewed_adjustment_amount: null,
    total_basis_records: [],
    row: null,
    line_items: [],
    vendor_facts: [],
    client_facts: [],
    period_start_facts: [],
    period_end_facts: [],
    total_facts: [],
    component_facts: [],
  };
}

function pickInvoiceMetadata(
  line: InvoiceLineRow,
  indexes: {
    byDocumentId: Map<string, InvoiceMetadata>;
    byInvoiceRowId: Map<string, InvoiceMetadata>;
    byInvoiceNumber: Map<string, InvoiceMetadata>;
    byKey: Map<string, InvoiceMetadata>;
  },
): InvoiceMetadata {
  const sourceDocumentId = readRowString(line, ['source_document_id', 'document_id']);
  if (sourceDocumentId && indexes.byDocumentId.has(sourceDocumentId)) {
    return indexes.byDocumentId.get(sourceDocumentId)!;
  }

  const invoiceRowId = readRowString(line, ['invoice_id', 'source_invoice_id']);
  if (invoiceRowId && indexes.byInvoiceRowId.has(invoiceRowId)) {
    return indexes.byInvoiceRowId.get(invoiceRowId)!;
  }

  const invoiceNumber = normalizeCode(
    readRowString(line, ['invoice_number', 'invoice_no']),
  );
  if (invoiceNumber && indexes.byInvoiceNumber.has(invoiceNumber)) {
    return indexes.byInvoiceNumber.get(invoiceNumber)!;
  }

  const lineId = rowIdentifier(line, INVOICE_LINE_ID_KEYS, 'invoice_line');
  const key = sourceDocumentId
    ? `document:${sourceDocumentId}`
    : invoiceNumber
      ? `invoice:${invoiceNumber}`
      : `orphan:${lineId}`;
  const subjectId = readRowString(line, ['invoice_number', 'invoice_no'])
    ?? sourceDocumentId
    ?? lineId;
  const metadata = createInvoiceMetadata({
    key,
    subjectId,
    sourceDocumentId,
    invoiceNumber: readRowString(line, ['invoice_number', 'invoice_no']),
  });
  indexes.byKey.set(key, metadata);
  if (sourceDocumentId) indexes.byDocumentId.set(sourceDocumentId, metadata);
  if (invoiceNumber) indexes.byInvoiceNumber.set(invoiceNumber, metadata);
  return metadata;
}

function buildInvoiceMetadata(input: ProjectValidatorInput): InvoiceMetadata[] {
  const byKey = new Map<string, InvoiceMetadata>();
  const byDocumentId = new Map<string, InvoiceMetadata>();
  const byInvoiceNumber = new Map<string, InvoiceMetadata>();
  const byInvoiceRowId = new Map<string, InvoiceMetadata>();
  const invoiceDocumentIds = Array.from(
    new Set([
      ...input.governingDocumentIds.invoice,
      ...input.familyDocumentIds.invoice,
    ]),
  );

  for (const documentId of invoiceDocumentIds) {
    const invoiceNumberFacts = findFactRecords(
      input.factsByDocumentId,
      [documentId],
      ['invoice_number'],
    );
    const vendorFacts = findFactRecords(
      input.factsByDocumentId,
      [documentId],
      CONTRACTOR_FACT_KEYS,
    );
    const clientFacts = findFactRecords(
      input.factsByDocumentId,
      [documentId],
      INVOICE_CLIENT_KEYS,
    );
    const periodStartFacts = findFactRecords(
      input.factsByDocumentId,
      [documentId],
      INVOICE_PERIOD_START_KEYS,
    );
    const periodEndFacts = findFactRecords(
      input.factsByDocumentId,
      [documentId],
      INVOICE_PERIOD_END_KEYS,
    );
    const totalFacts = findFactRecords(
      input.factsByDocumentId,
      [documentId],
      INVOICE_TOTAL_KEYS,
    );
    const invoiceNumber = factStringValue(invoiceNumberFacts);
    const metadata = createInvoiceMetadata({
      key: `document:${documentId}`,
      subjectId: invoiceNumber ?? documentId,
      sourceDocumentId: documentId,
      invoiceNumber,
    });

    const resolvedVendor = resolvedVendorValue(vendorFacts);
    metadata.vendor_name = resolvedVendor.value;
    metadata.vendor_name_source = resolvedVendor.source;
    metadata.client_name = factStringValue(clientFacts);
    metadata.period_start = factStringValue(periodStartFacts);
    metadata.period_end = factStringValue(periodEndFacts);
    metadata.total_amount = factNumberValue(totalFacts);
    metadata.component_facts = findFactRecords(input.factsByDocumentId, [documentId],
      ['subtotal_amount', 'tax_amount', 'retainage_amount', INVOICE_ADJUSTMENT_FACT_KEY]);
    const ledgerFact = (key: string) => factNumberValue(metadata.component_facts.filter((fact) => fact.key === key));
    metadata.subtotal_amount = ledgerFact('subtotal_amount');
    metadata.tax_amount = ledgerFact('tax_amount');
    metadata.retainage_amount = ledgerFact('retainage_amount');
    metadata.reviewed_adjustment_amount = reviewedInvoiceAdjustment(
      metadata.component_facts.filter((fact) => fact.key === INVOICE_ADJUSTMENT_FACT_KEY));
    metadata.total_basis_records = findFactRecords(
      input.factsByDocumentId, [documentId], [INVOICE_BILLED_AMOUNT_BASIS_FACT_KEY, ...INVOICE_TOTAL_KEYS]);
    metadata.vendor_facts = vendorFacts;
    metadata.client_facts = clientFacts;
    metadata.period_start_facts = periodStartFacts;
    metadata.period_end_facts = periodEndFacts;
    metadata.total_facts = totalFacts;

    byKey.set(metadata.key, metadata);
    byDocumentId.set(documentId, metadata);

    const normalizedInvoiceNumber = normalizeCode(invoiceNumber);
    if (normalizedInvoiceNumber) {
      byInvoiceNumber.set(normalizedInvoiceNumber, metadata);
    }
  }

  for (const row of input.invoices) {
    const sourceDocumentId = readRowString(row, ['source_document_id', 'document_id']);
    const invoiceNumber = readRowString(row, ['invoice_number', 'invoice_no', 'number']);
    const normalizedInvoiceNumber = normalizeCode(invoiceNumber);
    const invoiceRowId = readRowString(row, ['id', 'invoice_id']);

    let metadata =
      (sourceDocumentId ? byDocumentId.get(sourceDocumentId) ?? null : null)
      ?? (normalizedInvoiceNumber ? byInvoiceNumber.get(normalizedInvoiceNumber) ?? null : null);

    if (!metadata) {
      metadata = createInvoiceMetadata({
        key: sourceDocumentId
          ? `document:${sourceDocumentId}`
          : normalizedInvoiceNumber
            ? `invoice:${normalizedInvoiceNumber}`
            : `row:${invoiceRowId ?? byKey.size + 1}`,
        subjectId: invoiceNumber ?? sourceDocumentId ?? invoiceRowId ?? `invoice:${byKey.size + 1}`,
        sourceDocumentId,
        invoiceNumber,
      });
      byKey.set(metadata.key, metadata);
      if (sourceDocumentId) byDocumentId.set(sourceDocumentId, metadata);
      if (normalizedInvoiceNumber) byInvoiceNumber.set(normalizedInvoiceNumber, metadata);
    }

    metadata.row = row;
    metadata.subject_id = invoiceNumber ?? metadata.subject_id;
    metadata.source_document_id = sourceDocumentId ?? metadata.source_document_id;
    metadata.invoice_number = invoiceNumber ?? metadata.invoice_number;
    if (!metadata.vendor_name) {
      metadata.vendor_name = readRowString(row, INVOICE_CONTRACTOR_KEYS);
      metadata.vendor_name_source = metadata.vendor_name ? 'machine_fallback' : null;
    }
    metadata.client_name = readRowString(row, INVOICE_CLIENT_KEYS) ?? metadata.client_name;
    metadata.period_start =
      readRowString(row, INVOICE_PERIOD_START_KEYS) ?? metadata.period_start;
    metadata.period_end =
      readRowString(row, INVOICE_PERIOD_END_KEYS) ?? metadata.period_end;
    const reviewedAmount = (key: string) => ledgerAmount(findHumanInvoiceAmount(
      metadata.component_facts.filter((fact) => fact.key === key))?.value);
    metadata.total_amount = ledgerAmount(findHumanInvoiceAmount(metadata.total_facts)?.value)
      ?? readRowNumber(row, INVOICE_TOTAL_KEYS) ?? metadata.total_amount;
    metadata.subtotal_amount = reviewedAmount('subtotal_amount') ?? readRowNumber(row, ['subtotal_amount']) ?? metadata.subtotal_amount;
    metadata.tax_amount = reviewedAmount('tax_amount') ?? readRowNumber(row, ['tax_amount']) ?? metadata.tax_amount;
    metadata.retainage_amount = reviewedAmount('retainage_amount') ?? readRowNumber(row, ['retainage_amount']) ?? metadata.retainage_amount;

    const rowIdentifiers = rowFactIdentifiers(row);
    for (const identifier of rowIdentifiers) {
      byInvoiceRowId.set(identifier, metadata);
    }
    if (sourceDocumentId) byDocumentId.set(sourceDocumentId, metadata);
    if (normalizedInvoiceNumber) byInvoiceNumber.set(normalizedInvoiceNumber, metadata);
  }

  const indexes = {
    byDocumentId,
    byInvoiceRowId,
    byInvoiceNumber,
    byKey,
  };

  for (const row of input.invoiceLines) {
    const metadata = pickInvoiceMetadata(row, indexes);
    const rateCodeRaw = readRowString(row, INVOICE_LINE_RATE_CODE_KEYS);
    const descriptionRaw = readRowString(row, INVOICE_LINE_DESCRIPTION_KEYS);
    const serviceItemRaw = readRowString(row, INVOICE_LINE_SERVICE_ITEM_KEYS);
    const materialRaw = readRowString(row, INVOICE_LINE_MATERIAL_KEYS);
    const keys = deriveBillingKeysForInvoiceLine({
      rate_code: rateCodeRaw,
      description: descriptionRaw,
      service_item: serviceItemRaw,
      material: materialRaw,
    });
    const invoiceNoForKey =
      readRowString(row, ['invoice_number', 'invoice_no']) ?? metadata.invoice_number;

    metadata.line_items.push({
      line_id: rowIdentifier(row, INVOICE_LINE_ID_KEYS, 'invoice_line'),
      source_document_id:
        readRowString(row, ['source_document_id', 'document_id'])
        ?? metadata.source_document_id,
      invoice_number:
        readRowString(row, ['invoice_number', 'invoice_no'])
        ?? metadata.invoice_number,
      rate_code: rateCodeRaw,
      description: descriptionRaw,
      service_item: serviceItemRaw,
      material: materialRaw,
      unit_price: readSemanticInvoiceUnitPrice(row),
      rejected_unit_price: readRowNumber(row, ['rejected_unit_price']),
      quantity: readRowNumber(row, INVOICE_LINE_QUANTITY_KEYS),
      line_total: readRowNumber(row, INVOICE_LINE_TOTAL_KEYS),
      ...readInvoiceLineMatchDimensions(row),
      row,
      billing_rate_key: keys.billing_rate_key,
      description_match_key: keys.description_match_key,
      site_material_key: keys.site_material_key,
      invoice_rate_key: deriveInvoiceRateKey(invoiceNoForKey, keys.billing_rate_key),
    });
  }

  return [...byKey.values()];
}

function contractRateEvidence(
  item: RateScheduleItem | null,
  input: ProjectValidatorInput,
) {
  if (item) {
    const rawValue =
      item.raw_value != null
      && typeof item.raw_value === 'object'
      && !Array.isArray(item.raw_value)
        ? item.raw_value as Record<string, unknown>
        : null;

    return [
      makeEvidenceInput({
        evidence_type: 'rate_schedule',
        source_document_id: item.source_document_id,
        source_page:
          typeof rawValue?.source_page === 'number'
            ? rawValue.source_page
            : typeof rawValue?.page === 'number'
              ? rawValue.page
              : null,
        record_id: item.record_id,
        field_name: 'rate_amount',
        field_value: item.rate_amount,
        note: 'Matched governing contract schedule line.',
      }),
    ];
  }

  return input.factLookups.rateScheduleFacts
    .slice(0, 3)
    .map((fact) => makeEvidenceInput({
      evidence_type: 'rate_schedule',
      source_document_id: fact.document_id,
      fact_id: fact.id,
      record_id: fact.id,
      field_name: fact.key,
      field_value: fact.value,
      note: 'Extracted governing contract schedule fact used for invoice reconciliation.',
    }));
}

export function evaluateContractInvoiceReconciliation(
  input: ProjectValidatorInput,
): ContractInvoiceReconciliationResult {
  const findings: ValidatorFindingResult[] = [];
  const invoices = buildInvoiceMetadata(input);
  const scheduleIndex = indexRateScheduleItemsByCanonicalKeys(
    input.factLookups.rateScheduleItems,
  );

  const contractDocumentIds = uniqueStrings([
    ...input.governingDocumentIds.contract,
    ...input.familyDocumentIds.contract,
  ]);
  const contractVendorFacts = findFactRecords(
    input.factsByDocumentId,
    contractDocumentIds,
    CONTRACTOR_FACT_KEYS,
  );
  const contractClientFacts = findFactRecords(
    input.factsByDocumentId,
    contractDocumentIds,
    CLIENT_FACT_KEYS,
  );
  const contractTermStartFacts = findFactRecords(
    input.factsByDocumentId,
    contractDocumentIds,
    CONTRACT_TERM_START_FACT_KEYS,
  );
  const contractTermEndFacts = findFactRecords(
    input.factsByDocumentId,
    contractDocumentIds,
    CONTRACT_TERM_END_FACT_KEYS,
  );

  const contractVendor =
    contractVendorFacts.some(fact => fact.extractionConflict) ? null :
    factStringValue(contractVendorFacts)
    ?? (
      typeof input.contractValidationContext?.analysis.contract_identity.contractor_name?.value === 'string'
        ? input.contractValidationContext.analysis.contract_identity.contractor_name.value
        : null
    );
  const contractClient =
    contractClientFacts.some(fact => fact.extractionConflict) ? null :
    factStringValue(contractClientFacts)
    ?? (
      typeof input.contractValidationContext?.analysis.contract_identity.owner_name?.value === 'string'
        ? input.contractValidationContext.analysis.contract_identity.owner_name.value
        : null
    );
  const contractStartRaw =
    contractTermStartFacts.some(fact => fact.extractionConflict) ? null :
    factStringValue(contractTermStartFacts)
    ?? (
      typeof input.contractValidationContext?.analysis.contract_identity.effective_date?.value === 'string'
        ? input.contractValidationContext.analysis.contract_identity.effective_date.value
        : null
    );
  const contractEndRaw =
    contractTermEndFacts.some(fact => fact.extractionConflict) ? null :
    factStringValue(contractTermEndFacts)
    ?? (
      typeof input.contractValidationContext?.analysis.term_model.expiration_date?.value === 'string'
        ? input.contractValidationContext.analysis.term_model.expiration_date.value
        : null
    );
  const contractStart = parseDateValue(contractStartRaw);
  const contractEnd = parseDateValue(contractEndRaw);

  let matchedInvoiceLines = 0;
  let unmatchedInvoiceLines = 0;
  let rateMismatches = 0;
  const vendorStatuses: ContractInvoiceReconciliationStatus[] = [];
  const clientStatuses: ContractInvoiceReconciliationStatus[] = [];
  const serviceStatuses: ContractInvoiceReconciliationStatus[] = [];
  const totalStatuses: ContractInvoiceReconciliationStatus[] = [];

  for (const invoice of invoices) {
    if (!contractVendor || !invoice.vendor_name) {
      vendorStatuses.push('MISSING');
    } else if (!vendorNamesMatch(invoice.vendor_name, contractVendor)) {
      vendorStatuses.push('MISMATCH');
      if (
        isRuleEnabled(
          input.ruleStateByRuleId,
          'FINANCIAL_INVOICE_VENDOR_MATCHES_CONTRACT_CONTRACTOR',
        )
      ) {
        findings.push(
          makeFinding({
            projectId: input.project.id,
            ruleId: 'FINANCIAL_INVOICE_VENDOR_MATCHES_CONTRACT_CONTRACTOR',
            category: CATEGORY,
            severity: 'critical',
            subjectType: 'invoice',
            subjectId: invoice.subject_id,
            field: 'contractor_name',
            expected: contractVendor,
            actual: invoice.vendor_name,
            evidence: [
              ...(invoice.row
                ? [
                  structuredRowEvidenceInput({
                    evidenceType: 'invoice',
                    row: invoice.row,
                    fieldName: 'contractor_name',
                    fieldValue: invoice.vendor_name,
                    note: `Invoice contractor resolved for governing contract comparison from ${vendorSourceLabel(invoice.vendor_name_source)}.`,
                  }),
                ]
                : evidenceFromFacts(invoice.vendor_facts)),
              makeEvidenceInput({
                evidence_type: 'fact',
                source_document_id: invoice.source_document_id,
                record_id: invoice.source_document_id,
                field_name: 'contractor_name_source',
                field_value: vendorSourceLabel(invoice.vendor_name_source),
                note: 'Resolved invoice contractor source used for contractor identity comparison.',
              }),
              ...evidenceFromFacts(contractVendorFacts),
            ],
          }),
        );
      }
    } else {
      vendorStatuses.push('MATCH');
    }

    if (!contractClient || !invoice.client_name) {
      clientStatuses.push('MISSING');
      if (
        !invoice.client_name &&
        isRuleEnabled(
          input.ruleStateByRuleId,
          'FINANCIAL_INVOICE_CLIENT_MISSING_FOR_CONTRACT_COMPARISON',
        )
      ) {
        findings.push(
          makeFinding({
            projectId: input.project.id,
            ruleId: 'FINANCIAL_INVOICE_CLIENT_MISSING_FOR_CONTRACT_COMPARISON',
            category: CATEGORY,
            severity: 'warning',
            subjectType: 'invoice',
            subjectId: invoice.subject_id,
            field: 'client_name',
            expected: contractClient ?? 'extractable invoice client',
            actual: 'missing',
            evidence: [
              ...(invoice.row
                ? [
                  structuredRowEvidenceInput({
                    evidenceType: 'invoice',
                    row: invoice.row,
                    fieldName: 'client_name',
                    fieldValue: null,
                    note: 'Invoice client could not be extracted for governing contract comparison.',
                  }),
                ]
                : []),
              ...evidenceFromFacts(contractClientFacts),
            ],
          }),
        );
      }
    } else if (partiesClearlyDifferent(invoice.client_name, contractClient)) {
      clientStatuses.push('MISMATCH');
      if (
        isRuleEnabled(
          input.ruleStateByRuleId,
          'FINANCIAL_INVOICE_CLIENT_MATCHES_CONTRACT_CLIENT',
        )
      ) {
        findings.push(
          makeFinding({
            projectId: input.project.id,
            ruleId: 'FINANCIAL_INVOICE_CLIENT_MATCHES_CONTRACT_CLIENT',
            category: CATEGORY,
            severity: 'critical',
            subjectType: 'invoice',
            subjectId: invoice.subject_id,
            field: 'client_name',
            expected: contractClient,
            actual: invoice.client_name,
            evidence: [
              ...(invoice.row
                ? [
                  structuredRowEvidenceInput({
                    evidenceType: 'invoice',
                    row: invoice.row,
                    fieldName: 'client_name',
                    fieldValue: invoice.client_name,
                    note: 'Invoice client extracted for governing contract comparison.',
                  }),
                ]
                : evidenceFromFacts(invoice.client_facts)),
              ...evidenceFromFacts(contractClientFacts),
            ],
          }),
        );
      }
    } else {
      clientStatuses.push('MATCH');
    }

    const invoicePeriodStart = parseDateValue(invoice.period_start);
    const invoicePeriodEnd = parseDateValue(invoice.period_end);
    if (
      contractStart == null
      || contractEnd == null
      || invoicePeriodStart == null
      || invoicePeriodEnd == null
    ) {
      serviceStatuses.push('MISSING');
      if (
        (invoicePeriodStart == null || invoicePeriodEnd == null) &&
        isRuleEnabled(
          input.ruleStateByRuleId,
          'FINANCIAL_INVOICE_SERVICE_PERIOD_MISSING',
        )
      ) {
        findings.push(
          makeFinding({
            projectId: input.project.id,
            ruleId: 'FINANCIAL_INVOICE_SERVICE_PERIOD_MISSING',
            category: CATEGORY,
            severity: 'warning',
            subjectType: 'invoice',
            subjectId: invoice.subject_id,
            field: 'service_period',
            expected: 'extractable invoice service period',
            actual: 'missing',
            evidence: [
              ...(invoice.row
                ? [
                  structuredRowEvidenceInput({
                    evidenceType: 'invoice',
                    row: invoice.row,
                    fieldName: 'service_period',
                    fieldValue:
                      invoice.period_start && invoice.period_end
                        ? `${invoice.period_start} - ${invoice.period_end}`
                        : null,
                    note: 'Invoice service period could not be fully extracted for contract term comparison.',
                  }),
                ]
                : [
                  ...evidenceFromFacts(invoice.period_start_facts, 6),
                  ...evidenceFromFacts(invoice.period_end_facts, 6),
                ]),
              ...evidenceFromFacts(contractTermStartFacts, 6),
              ...evidenceFromFacts(contractTermEndFacts, 6),
            ],
          }),
        );
      }
    } else if (
      !overlapsDateRange({
        leftStart: invoicePeriodStart,
        leftEnd: invoicePeriodEnd,
        rightStart: contractStart,
        rightEnd: contractEnd,
      })
    ) {
      serviceStatuses.push('MISMATCH');
      if (
        isRuleEnabled(
          input.ruleStateByRuleId,
          'FINANCIAL_INVOICE_SERVICE_PERIOD_WITHIN_CONTRACT_TERM',
        )
      ) {
        findings.push(
          makeFinding({
            projectId: input.project.id,
            ruleId: 'FINANCIAL_INVOICE_SERVICE_PERIOD_WITHIN_CONTRACT_TERM',
            category: CATEGORY,
            severity: 'critical',
            subjectType: 'invoice',
            subjectId: invoice.subject_id,
            field: 'service_period',
            expected: `${contractStartRaw ?? ''} - ${contractEndRaw ?? ''}`.trim(),
            actual: `${invoice.period_start ?? ''} - ${invoice.period_end ?? ''}`.trim(),
            evidence: [
              ...(invoice.row
                ? [
                  structuredRowEvidenceInput({
                    evidenceType: 'invoice',
                    row: invoice.row,
                    fieldName: 'service_period',
                    fieldValue: `${invoice.period_start ?? ''} - ${invoice.period_end ?? ''}`.trim(),
                    note: 'Invoice service period falls outside the governing contract term.',
                  }),
                ]
                : [
                  ...evidenceFromFacts(invoice.period_start_facts, 6),
                  ...evidenceFromFacts(invoice.period_end_facts, 6),
                ]),
              ...evidenceFromFacts(contractTermStartFacts, 6),
              ...evidenceFromFacts(contractTermEndFacts, 6),
            ],
          }),
        );
      }
    } else {
      serviceStatuses.push('MATCH');
    }

    // One cent-exact ledger shared with the document invoice decision
    // (lib/invoices/invoiceReconciliation.ts). A missing line amount or a
    // line-less invoice is incomplete, never a MATCH.
    const ledger = reconcileInvoiceLedger({
      total: invoiceTotalIsSourceStated({
        records: invoice.total_basis_records,
        totalKeys: INVOICE_TOTAL_KEYS,
        row: invoice.row,
      }) ? invoice.total_amount : null,
      subtotal: invoice.subtotal_amount,
      tax: invoice.tax_amount,
      retainage: invoice.retainage_amount,
      reviewedAdjustment: invoice.reviewed_adjustment_amount,
      lines: invoice.line_items.map((line) => ({
        line_id: invoiceLedgerLineIdentity(line.row),
        line_total: line.line_total,
        quantity: line.quantity,
        unit_price: line.unit_price,
        rejected_unit_price: line.rejected_unit_price,
      })),
    });
    const ledgerDetail = describeInvoiceReconciliation(ledger, (value) => `$${value.toFixed(2)}`);
    const ledgerLineEvidence = (lines: readonly CanonicalInvoiceLine[], note: string) => lines.slice(0, 12).map((line) => (
      structuredRowEvidenceInput({
        evidenceType: 'invoice_line',
        row: line.row,
        fieldName: 'line_total',
        fieldValue: line.line_total,
        note,
      })
    ));
    const linesAt = (indexes: readonly number[]) =>
      indexes.map((index) => invoice.line_items[index]).filter((line): line is CanonicalInvoiceLine => line != null);
    const reviewedTotal = findHumanInvoiceAmount(invoice.total_facts);
    const invoiceTotalEvidence = reviewedTotal ? evidenceFromFacts([reviewedTotal]) : invoice.row
      ? [
        structuredRowEvidenceInput({
          evidenceType: 'invoice',
          row: invoice.row,
          fieldName: 'total_amount',
          fieldValue: invoice.total_amount,
          note: 'Invoice total compared against billed line item math.',
        }),
      ]
      : evidenceFromFacts(invoice.total_facts);
    const totalRuleEnabled = isRuleEnabled(input.ruleStateByRuleId, 'FINANCIAL_INVOICE_TOTAL_RECONCILES_TO_LINE_ITEMS');

    if (ledger.status === 'reconciled') {
      totalStatuses.push('MATCH');
    } else if (ledger.status === 'incomplete') {
      totalStatuses.push('MISSING');
      // A stated total whose lines were not (fully) read is surfaced, so the
      // invoice neither passes nor drops out of reconciliation silently.
      if ((ledger.reason === 'no_lines' || ledger.reason === 'line_amount_missing') && totalRuleEnabled) {
        findings.push(
          makeFinding({
            projectId: input.project.id,
            ruleId: 'FINANCIAL_INVOICE_TOTAL_RECONCILES_TO_LINE_ITEMS',
            category: CATEGORY,
            severity: 'warning',
            subjectType: 'invoice',
            subjectId: invoice.subject_id,
            field: 'line_items',
            expected: `Line items supporting ${invoice.total_amount}`,
            actual: ledger.reason === 'no_lines'
              ? 'No line items read'
              : `${ledger.lines_without_amount.length} of ${ledger.line_count} line(s) without an amount`,
            evidence: [
              ...invoiceTotalEvidence,
              ...ledgerLineEvidence(
                linesAt(ledger.lines_without_amount),
                'Invoice line with no amount; the total cannot be reconciled until it is read.',
              ),
            ],
          }),
        );
      }
    } else {
      totalStatuses.push('MISMATCH');
      if (totalRuleEnabled) {
        const lineLevel = ledger.reason === 'line_arithmetic_inconsistent' || ledger.reason === 'duplicate_line_conflict';
        const offendingLines = ledger.reason === 'line_arithmetic_inconsistent'
          ? linesAt(ledger.lines_arithmetic_inconsistent)
          : ledger.reason === 'duplicate_line_conflict'
            ? linesAt(ledger.conflicting_line_indexes)
            : invoice.line_items;
        findings.push(
          makeFinding({
            projectId: input.project.id,
            ruleId: 'FINANCIAL_INVOICE_TOTAL_RECONCILES_TO_LINE_ITEMS',
            category: CATEGORY,
            severity: 'critical',
            subjectType: 'invoice',
            subjectId: invoice.subject_id,
            field: lineLevel ? 'line_items' : ledger.reason === 'subtotal_mismatch' ? 'subtotal_amount' : 'total_amount',
            expected: ledger.reason === 'line_arithmetic_inconsistent'
              ? 'Quantity × unit price = extension on every line'
              : ledger.reason === 'duplicate_line_conflict'
                ? 'One value per invoice line'
                : ledger.reason === 'subtotal_mismatch' ? invoice.subtotal_amount : invoice.total_amount,
            actual: lineLevel ? ledgerDetail : ledger.reason === 'subtotal_mismatch' ? ledger.line_sum : ledger.calculated_total,
            variance: lineLevel ? null : Math.abs(ledger.variance ?? 0),
            varianceUnit: lineLevel ? null : 'USD',
            evidence: [
              ...ledgerLineEvidence(
                offendingLines,
                ledger.reason === 'line_arithmetic_inconsistent'
                  ? 'Invoice line whose extension is not quantity × unit price.'
                  : ledger.reason === 'duplicate_line_conflict'
                    ? 'Invoice line row repeating another line id with different values.'
                    : 'Invoice line total used in billed total reconciliation.',
              ),
              ...invoiceTotalEvidence,
              ...evidenceFromFacts(invoice.component_facts),
            ],
          }),
        );
      }
    }

    for (const line of invoice.line_items) {
      const { candidates: scheduleCandidates, match: scheduleItem } =
        matchRateScheduleItemForInvoiceLine(line, scheduleIndex);

      // Only a selected row is a match; unseparated candidates are not.
      if (scheduleItem) {
        matchedInvoiceLines += 1;
      } else {
        unmatchedInvoiceLines += 1;
      }

      if (
        normalizeCode(line.rate_code) &&
        scheduleCandidates.length === 0 &&
        isRuleEnabled(
          input.ruleStateByRuleId,
          'FINANCIAL_INVOICE_LINE_CODE_EXISTS_IN_CONTRACT',
        )
      ) {
        findings.push(
          makeFinding({
            projectId: input.project.id,
            ruleId: 'FINANCIAL_INVOICE_LINE_CODE_EXISTS_IN_CONTRACT',
            category: CATEGORY,
            severity: 'critical',
            subjectType: 'invoice_line',
            subjectId: line.line_id,
            field: 'rate_code',
            expected: 'governing contract schedule code',
            actual: line.rate_code,
            evidence: [
              structuredRowEvidenceInput({
                evidenceType: 'invoice_line',
                row: line.row,
                fieldName: 'invoice_number',
                fieldValue: line.invoice_number,
                note: 'Invoice number linked to the unmatched contract rate code.',
              }),
              structuredRowEvidenceInput({
                evidenceType: 'invoice_line',
                row: line.row,
                fieldName: 'rate_code',
                fieldValue: line.rate_code,
                note: 'Invoice line code was compared against the governing contract schedule codes.',
              }),
              ...contractRateEvidence(null, input),
            ],
          }),
        );
      }

      if (
        scheduleItem &&
        line.unit_price != null &&
        scheduleItem.rate_amount != null &&
        Math.abs(line.unit_price - scheduleItem.rate_amount) > 0.01
      ) {
        rateMismatches += 1;
        if (
          isRuleEnabled(
            input.ruleStateByRuleId,
            'FINANCIAL_INVOICE_UNIT_PRICE_MATCHES_CONTRACT_RATE',
          )
        ) {
          findings.push(
            makeFinding({
              projectId: input.project.id,
              ruleId: 'FINANCIAL_INVOICE_UNIT_PRICE_MATCHES_CONTRACT_RATE',
              category: CATEGORY,
              severity: 'critical',
              subjectType: 'invoice_line',
              subjectId: line.line_id,
              field: 'unit_price',
              expected: scheduleItem.rate_amount,
              actual: line.unit_price,
              variance: Math.abs(line.unit_price - scheduleItem.rate_amount),
              varianceUnit: 'USD',
              evidence: [
                structuredRowEvidenceInput({
                  evidenceType: 'invoice_line',
                  row: line.row,
                  fieldName: 'invoice_number',
                  fieldValue: line.invoice_number,
                  note: 'Invoice number linked to the billed rate mismatch.',
                }),
                structuredRowEvidenceInput({
                  evidenceType: 'invoice_line',
                  row: line.row,
                  fieldName: 'rate_code',
                  fieldValue: line.rate_code,
                  note: 'Invoice rate code compared against the governing contract schedule.',
                }),
                structuredRowEvidenceInput({
                  evidenceType: 'invoice_line',
                  row: line.row,
                  fieldName: 'unit_price',
                  fieldValue: line.unit_price,
                  note: 'Invoice unit price compared against the governing contract schedule rate.',
                }),
                ...contractRateEvidence(scheduleItem, input),
              ],
            }),
          );
        }
      }
    }
  }

  return {
    findings,
    summary: {
      matched_invoice_lines: matchedInvoiceLines,
      unmatched_invoice_lines: unmatchedInvoiceLines,
      rate_mismatches: rateMismatches,
      vendor_identity_status: reduceStatus(vendorStatuses),
      client_identity_status: reduceStatus(clientStatuses),
      service_period_status: reduceStatus(serviceStatuses),
      invoice_total_status: reduceStatus(totalStatuses),
    },
  };
}
