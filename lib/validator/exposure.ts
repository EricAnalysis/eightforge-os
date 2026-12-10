import {
  deriveBillingKeysForInvoiceLine,
  deriveBillingKeysForTransactionRecord,
  deriveInvoiceRateKey,
  matchTransactionRowsForInvoiceGroup,
  normalizeInvoiceNumber,
} from '@/lib/validator/billingKeys';
import {
  INVOICE_BILLED_AMOUNT_BASIS_FACT_KEY,
  findHumanInvoiceAmount,
  invoiceLedgerLineIdentity,
  invoiceTotalIsSourceStated,
  ledgerAmount,
  reconcileInvoiceLedger,
  type InvoiceLedgerLine,
} from '@/lib/invoices/invoiceReconciliation';
import {
  findFactRecords,
  findFirstNumberFact,
  makeEvidenceInput,
  makeFinding,
  readRowNumber,
  readRowString,
  resolveRuleTolerance,
  structuredRowEvidenceInput,
  type InvoiceLineRow,
  type InvoiceRow,
  type ProjectValidatorInput,
  type RateScheduleItem,
  type ValidatorFindingResult,
  type ValidatorTransactionDataRow,
} from '@/lib/validator/shared';
import type {
  ContractInvoiceReconciliationStatus,
  InvoiceExposureSummary,
  ProjectExposureSummary,
} from '@/types/validator';

const CATEGORY = 'financial_integrity';

const INVOICE_ID_KEYS = ['id', 'invoice_id'] as const;
const INVOICE_NUMBER_KEYS = ['invoice_number', 'invoice_no', 'number'] as const;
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
const INVOICE_LINE_INVOICE_NUMBER_KEYS = ['invoice_number', 'invoice_no', 'number'] as const;
const INVOICE_LINE_RATE_CODE_KEYS = [
  'rate_code',
  'contract_rate_code',
  'item_code',
  'service_code',
  'line_code',
  'service_item_code',
  'code',
  'clin',
  'rate_item_code',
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
const INVOICE_LINE_SERVICE_ITEM_KEYS = [
  'service_item',
  'service_item_code',
  'line_service_item',
] as const;
const INVOICE_LINE_MATERIAL_KEYS = ['material', 'material_type', 'debris_type'] as const;
const INVOICE_LINE_RATE_KEYS = [
  'billed_rate',
  'unit_rate',
  'rate',
  'price',
  'contract_rate',
  'unit_price',
  'bill_rate',
  'rate_amount',
  'amount_per_unit',
  'unit_cost',
  'uom_rate',
  'rate_raw',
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
const INVOICE_LINE_QUANTITY_KEYS = [
  'quantity',
  'qty',
  'billed_quantity',
  'line_quantity',
  'units',
  'unit_count',
  'hours',
  'tons',
  'tonnage',
  'cyd',
] as const;

const PROJECT_EXPOSURE_SUPPORTED_RULE_ID = 'PROJECT_EXPOSURE_SUPPORTED_AMOUNT_MATCHES_BILLED';
const PROJECT_EXPOSURE_AT_RISK_RULE_ID = 'PROJECT_EXPOSURE_AT_RISK_AMOUNT_ZERO';
const INVOICE_EXPOSURE_SUPPORTED_RULE_ID = 'INVOICE_EXPOSURE_SUPPORTED_AMOUNT_MATCHES_BILLED';
const INVOICE_EXPOSURE_AT_RISK_RULE_ID = 'INVOICE_EXPOSURE_AT_RISK_AMOUNT_ZERO';
const INVOICE_BILLED_TOTAL_PRESENT_RULE_ID = 'INVOICE_BILLED_TOTAL_PRESENT_FOR_EXPOSURE';

type InvoiceLookup = {
  byDocumentId: Map<string, string>;
  byInvoiceId: Map<string, string>;
};

type InvoiceContext = {
  invoice_key: string;
  invoice_number: string | null;
  normalized_invoice_number: string | null;
  row: InvoiceRow | null;
  billed_amount: number | null;
  billed_amount_source: InvoiceExposureSummary['billed_amount_source'];
  ledger_lines: InvoiceLedgerLine[];
  ledger_line_ids: Set<string>;
  aliases: Set<string>;
  line_ids: Set<string>;
  group_internal_keys: Set<string>;
};

type LineContext = {
  line_id: string;
  invoice_key: string;
  invoice_number: string | null;
  line_total: number | null;
  quantity: number | null;
  quantity_inferred: boolean;
  unit_price: number | null;
  billing_rate_key: string | null;
  invoice_rate_key: string | null;
  group_subject_id: string;
  internal_group_key: string;
  contract_supported: boolean;
  schedule_item: RateScheduleItem | null;
  row: InvoiceLineRow;
};

function resolveInvoiceSourceDocumentId(
  invoice: InvoiceContext,
  lineContexts: Map<string, LineContext>,
): string | null {
  if (invoice.row) {
    const id = readRowString(invoice.row, ['source_document_id', 'document_id']);
    if (id) return id;
  }
  for (const lineId of invoice.line_ids) {
    const line = lineContexts.get(lineId);
    if (!line?.row) continue;
    const id = readRowString(line.row, ['source_document_id', 'document_id']);
    if (id) return id;
  }
  return null;
}

type GroupContext = {
  internal_key: string;
  subject_id: string;
  invoice_key: string;
  invoice_number: string | null;
  normalized_invoice_number: string | null;
  billing_rate_key: string | null;
  invoice_rate_key: string | null;
  amount: number;
  quantity: number | null;
  line_ids: string[];
  transaction_supported: boolean;
  contract_supported_amount: number;
  transaction_supported_amount: number;
  fully_reconciled_amount: number;
};

type CanonicalTransactionRow = {
  row_id: string;
  invoice_number: string | null;
  normalized_invoice_number: string | null;
  billing_rate_key: string | null;
  invoice_rate_key: string | null;
  transaction_quantity: number | null;
  extended_cost: number | null;
  meaningful_data: boolean;
};

export type CeilingBilling = Readonly<{
  entries: readonly { id: string; row: ProjectValidatorInput['invoices'][number] | null; amount: number | null }[];
  conflictingInvoiceIds: ReadonlySet<string>;
}>;

type ExposureAssessment = {
  ceilingBilling: CeilingBilling;
  summary: ProjectExposureSummary | null;
  findings: ValidatorFindingResult[];
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function asString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function roundCurrency(value: number): number {
  return Number(value.toFixed(2));
}

function roundQuantity(value: number): number {
  return Number(value.toFixed(4));
}

function sumNumbers(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0);
}

function uniqueStrings(values: Array<string | null | undefined>): string[] {
  return Array.from(
    new Set(
      values.filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0,
      ),
    ),
  );
}

function buildInvoiceLookup(invoices: readonly InvoiceRow[]): InvoiceLookup {
  const byDocumentId = new Map<string, string>();
  const byInvoiceId = new Map<string, string>();

  for (const invoice of invoices) {
    const invoiceNumber = readRowString(invoice, INVOICE_NUMBER_KEYS);
    if (!invoiceNumber) continue;

    const sourceDocumentId = readRowString(invoice, ['source_document_id', 'document_id']);
    const invoiceId = readRowString(invoice, INVOICE_ID_KEYS);
    if (sourceDocumentId) byDocumentId.set(sourceDocumentId, invoiceNumber);
    if (invoiceId) byInvoiceId.set(invoiceId, invoiceNumber);
  }

  return { byDocumentId, byInvoiceId };
}

function invoiceKeyFor(params: {
  invoiceNumber?: string | null;
  sourceDocumentId?: string | null;
  invoiceId?: string | null;
  fallback: string;
}): string {
  const normalizedInvoiceNumber = normalizeInvoiceNumber(params.invoiceNumber ?? null);
  if (normalizedInvoiceNumber) return `invoice:${normalizedInvoiceNumber}`;
  if (params.sourceDocumentId) return `document:${params.sourceDocumentId}`;
  if (params.invoiceId) return `row:${params.invoiceId}`;
  return params.fallback;
}

function ensureInvoiceContext(
  contexts: Map<string, InvoiceContext>,
  params: {
    invoiceKey: string;
    invoiceNumber?: string | null;
    row?: InvoiceRow | null;
  },
): InvoiceContext {
  const existing = contexts.get(params.invoiceKey);
  if (existing) return existing;

  const created: InvoiceContext = {
    invoice_key: params.invoiceKey,
    invoice_number: params.invoiceNumber ?? null,
    normalized_invoice_number: normalizeInvoiceNumber(params.invoiceNumber ?? null),
    row: params.row ?? null,
    billed_amount: null,
    billed_amount_source: 'missing',
    ledger_lines: [],
    ledger_line_ids: new Set(),
    aliases: new Set<string>(),
    line_ids: new Set<string>(),
    group_internal_keys: new Set<string>(),
  };
  contexts.set(params.invoiceKey, created);
  return created;
}

function addInvoiceAliases(
  context: InvoiceContext,
  aliasMap: Map<string, string>,
  aliases: Array<string | null | undefined>,
) {
  for (const alias of uniqueStrings(aliases)) {
    context.aliases.add(alias);
    aliasMap.set(alias, context.invoice_key);
    const normalized = normalizeInvoiceNumber(alias);
    if (normalized) {
      context.aliases.add(normalized);
      aliasMap.set(normalized, context.invoice_key);
    }
  }
}

function deriveInvoiceLineQuantity(
  row: InvoiceLineRow,
  unitPrice: number | null,
  lineTotal: number | null,
): { quantity: number | null; inferred: boolean } {
  const explicitQuantity = readRowNumber(row, INVOICE_LINE_QUANTITY_KEYS);
  if (explicitQuantity != null) {
    return { quantity: explicitQuantity, inferred: false };
  }

  if (
    unitPrice != null
    && Math.abs(unitPrice) > 0.000001
    && lineTotal != null
  ) {
    return {
      quantity: roundQuantity(lineTotal / unitPrice),
      inferred: true,
    };
  }

  return { quantity: null, inferred: false };
}

function buildCanonicalTransactionRows(
  rows: readonly ValidatorTransactionDataRow[],
): Map<string, CanonicalTransactionRow> {
  const mapped = new Map<string, CanonicalTransactionRow>();

  for (const row of rows) {
    const recordJson = asRecord(row.record_json) ?? {};
    const invoiceNumber = asString(recordJson.invoice_number) ?? row.invoice_number;
    const derived = deriveBillingKeysForTransactionRecord({
      invoice_number: invoiceNumber,
      rate_code: asString(recordJson.rate_code) ?? row.rate_code,
      rate_description: asString(recordJson.rate_description),
      service_item: asString(recordJson.service_item),
      material: asString(recordJson.material),
      disposal_site: asString(recordJson.disposal_site),
      site_type: asString(recordJson.site_type),
    });
    const billingRateKey = row.billing_rate_key ?? derived.billing_rate_key;
    const invoiceRateKey =
      asString(recordJson.invoice_rate_key)
      ?? deriveInvoiceRateKey(invoiceNumber, billingRateKey)
      ?? derived.invoice_rate_key;
    const transactionQuantity =
      asNumber(recordJson.transaction_quantity) ?? row.transaction_quantity;
    const extendedCost =
      asNumber(recordJson.extended_cost) ?? row.extended_cost;
    const meaningfulData =
      billingRateKey != null
      || invoiceRateKey != null
      || asString(recordJson.transaction_number) != null
      || row.transaction_number != null
      || transactionQuantity != null
      || extendedCost != null;

    mapped.set(row.id, {
      row_id: row.id,
      invoice_number: invoiceNumber,
      normalized_invoice_number: normalizeInvoiceNumber(invoiceNumber),
      billing_rate_key: billingRateKey,
      invoice_rate_key: invoiceRateKey,
      transaction_quantity: transactionQuantity,
      extended_cost: extendedCost,
      meaningful_data: meaningfulData,
    });
  }

  return mapped;
}

function transactionTotals(rows: readonly CanonicalTransactionRow[]): {
  totalCost: number | null;
  totalQuantity: number | null;
  hasAnyQuantity: boolean;
} {
  const presentCosts = rows
    .map((row) => row.extended_cost)
    .filter((value): value is number => value != null);
  const presentQuantities = rows
    .map((row) => row.transaction_quantity)
    .filter((value): value is number => value != null);

  return {
    totalCost:
      presentCosts.length > 0
        ? roundCurrency(sumNumbers(presentCosts))
        : null,
    totalQuantity:
      presentQuantities.length > 0
        ? roundQuantity(sumNumbers(presentQuantities))
        : null,
    hasAnyQuantity: presentQuantities.length > 0,
  };
}

function lineContractSupportedAmount(line: LineContext): number {
  if (line.schedule_item?.rate_amount != null && line.quantity != null) {
    return roundCurrency(Math.max(0, line.schedule_item.rate_amount * line.quantity));
  }

  if (line.contract_supported && line.line_total != null) {
    return roundCurrency(Math.max(0, line.line_total));
  }

  // Manual-link path: operator explicitly confirmed this line maps to a contract rate item.
  // When quantity/unit-price are absent (e.g. a lump-sum line), the full line_total is
  // contract-supported — no rate-tolerance check is required for an operator-confirmed link.
  if (line.schedule_item?.match_source_kind === 'manual_link' && line.line_total != null) {
    return roundCurrency(Math.max(0, line.line_total));
  }

  return 0;
}

function groupScheduleRate(
  group: GroupContext,
  lineContexts: ReadonlyMap<string, LineContext>,
): number | null {
  for (const lineId of group.line_ids) {
    const rate = lineContexts.get(lineId)?.schedule_item?.rate_amount;
    if (rate != null && Number.isFinite(rate)) return rate;
  }

  return null;
}

function capGroupSupportedAmount(groupAmount: number, amount: number): number {
  const normalizedAmount = roundCurrency(Math.max(0, amount));
  return groupAmount > 0
    ? roundCurrency(Math.min(groupAmount, normalizedAmount))
    : normalizedAmount;
}

function statusForInvoiceExposure(params: {
  billedAmount: number | null;
  supportedAmount: number;
  atRiskAmount: number;
  supportGapTolerance: number;
  atRiskTolerance: number;
}): ContractInvoiceReconciliationStatus {
  if (params.billedAmount == null) return 'MISSING';

  const unreconciled = Math.max(0, params.billedAmount - params.supportedAmount);
  if (params.atRiskAmount > params.atRiskTolerance) return 'MISMATCH';
  if (unreconciled <= params.supportGapTolerance) return 'MATCH';
  if (params.supportedAmount > params.supportGapTolerance) return 'PARTIAL';
  return 'MISSING';
}

function invoiceRowEvidence(invoice: InvoiceContext | null) {
  return invoice?.row
    ? [
      structuredRowEvidenceInput({
        evidenceType: 'invoice',
        row: invoice.row,
        fieldName: 'billed_amount',
        fieldValue: invoice.billed_amount,
        note: 'Invoice billed amount used for project exposure math.',
      }),
    ]
    : [];
}

function lineEvidence(
  lines: readonly LineContext[],
  note: string,
) {
  return lines.slice(0, 8).map((line) => structuredRowEvidenceInput({
    evidenceType: 'invoice_line',
    row: line.row,
    fieldName: 'line_total',
    fieldValue: line.line_total,
    note,
  }));
}

export function evaluateProjectExposure(
  input: ProjectValidatorInput,
  findings: readonly ValidatorFindingResult[],
): ExposureAssessment {
  void findings;

  const contractRateTolerance = resolveRuleTolerance(
    input.ruleStateByRuleId,
    'FINANCIAL_INVOICE_UNIT_PRICE_MATCHES_CONTRACT_RATE',
    0.01,
  );
  const transactionCostTolerance = resolveRuleTolerance(
    input.ruleStateByRuleId,
    'TRANSACTION_TOTAL_MATCHES_INVOICE_LINE',
    0.01,
  );
  const transactionQuantityTolerance = resolveRuleTolerance(
    input.ruleStateByRuleId,
    'TRANSACTION_QUANTITY_MATCHES_INVOICE',
    0.001,
  );
  const supportGapTolerance = resolveRuleTolerance(
    input.ruleStateByRuleId,
    PROJECT_EXPOSURE_SUPPORTED_RULE_ID,
    0.01,
  );
  const atRiskTolerance = resolveRuleTolerance(
    input.ruleStateByRuleId,
    PROJECT_EXPOSURE_AT_RISK_RULE_ID,
    0.01,
  );

  const invoiceLookup = buildInvoiceLookup(input.invoices);
  const invoiceContexts = new Map<string, InvoiceContext>();
  const invoiceAliasMap = new Map<string, string>();
  const conflictingInvoiceIds = new Set<string>();

  for (let index = 0; index < input.invoices.length; index += 1) {
    const row = input.invoices[index]!;
    const invoiceNumber = readRowString(row, INVOICE_NUMBER_KEYS);
    const sourceDocumentId = readRowString(row, ['source_document_id', 'document_id']);
    const invoiceId = readRowString(row, INVOICE_ID_KEYS);
    const invoiceKey = invoiceKeyFor({
      invoiceNumber,
      sourceDocumentId,
      invoiceId,
      fallback: `invoice:${index + 1}`,
    });
    const previous = invoiceContexts.get(invoiceKey)?.row;
    if (previous && (
      readRowString(previous, ['source_document_id', 'document_id']) !== sourceDocumentId
      || readRowString(previous, ['invoice_date', 'date']) !== readRowString(row, ['invoice_date', 'date'])
      || readRowNumber(previous, INVOICE_TOTAL_KEYS) !== readRowNumber(row, INVOICE_TOTAL_KEYS)
    )) conflictingInvoiceIds.add(invoiceKey);
    const context = ensureInvoiceContext(invoiceContexts, {
      invoiceKey,
      invoiceNumber,
      row,
    });
    context.row = row;
    context.invoice_number = invoiceNumber ?? context.invoice_number;
    context.normalized_invoice_number =
      normalizeInvoiceNumber(context.invoice_number) ?? context.normalized_invoice_number;

    addInvoiceAliases(context, invoiceAliasMap, [
      invoiceNumber,
      sourceDocumentId,
      invoiceId,
      context.normalized_invoice_number,
    ]);
  }

  const lineContexts = new Map<string, LineContext>();
  const groupContexts = new Map<string, GroupContext>();

  for (let index = 0; index < input.invoiceLines.length; index += 1) {
    const row = input.invoiceLines[index]!;
    const lineId = readRowString(row, ['id', 'invoice_line_id', 'line_id']) ?? `invoice_line:${index + 1}`;
    const sourceDocumentId = readRowString(row, ['source_document_id', 'document_id']);
    const invoiceId = readRowString(row, ['invoice_id', 'source_invoice_id']);
    const invoiceNumber =
      readRowString(row, INVOICE_LINE_INVOICE_NUMBER_KEYS)
      ?? (sourceDocumentId ? invoiceLookup.byDocumentId.get(sourceDocumentId) ?? null : null)
      ?? (invoiceId ? invoiceLookup.byInvoiceId.get(invoiceId) ?? null : null);
    const invoiceKey = invoiceKeyFor({
      invoiceNumber,
      sourceDocumentId,
      invoiceId,
      fallback: `line:${index + 1}`,
    });
    const invoiceContext = ensureInvoiceContext(invoiceContexts, {
      invoiceKey,
      invoiceNumber,
      row: null,
    });
    invoiceContext.invoice_number = invoiceNumber ?? invoiceContext.invoice_number;
    invoiceContext.normalized_invoice_number =
      normalizeInvoiceNumber(invoiceContext.invoice_number) ?? invoiceContext.normalized_invoice_number;
    addInvoiceAliases(invoiceContext, invoiceAliasMap, [
      invoiceNumber,
      sourceDocumentId,
      invoiceId,
      invoiceContext.normalized_invoice_number,
    ]);

    const rateCode = readRowString(row, INVOICE_LINE_RATE_CODE_KEYS);
    const description = readRowString(row, INVOICE_LINE_DESCRIPTION_KEYS);
    const serviceItem = readRowString(row, INVOICE_LINE_SERVICE_ITEM_KEYS);
    const material = readRowString(row, INVOICE_LINE_MATERIAL_KEYS);
    const unitPrice = readRowNumber(row, INVOICE_LINE_RATE_KEYS);
    const lineTotal = readRowNumber(row, INVOICE_LINE_TOTAL_KEYS);
    const ledgerLine = {
      line_id: invoiceLedgerLineIdentity(row),
      line_total: lineTotal,
      quantity: readRowNumber(row, ['quantity', 'qty']),
      unit_price: unitPrice,
      rejected_unit_price: readRowNumber(row, ['rejected_unit_price']),
    };
    invoiceContext.ledger_lines.push(ledgerLine);
    if (ledgerLine.line_id != null) {
      if (invoiceContext.ledger_line_ids.has(ledgerLine.line_id)) continue;
      invoiceContext.ledger_line_ids.add(ledgerLine.line_id);
    }
    invoiceContext.line_ids.add(lineId);
    const quantity = deriveInvoiceLineQuantity(row, unitPrice, lineTotal);
    const keys = deriveBillingKeysForInvoiceLine({
      rate_code: rateCode,
      description,
      service_item: serviceItem,
      material,
    });
    const invoiceRateKey = deriveInvoiceRateKey(invoiceNumber, keys.billing_rate_key);
    const groupSubjectId = invoiceRateKey ?? keys.billing_rate_key ?? lineId;
    const internalGroupKey = `${invoiceKey}::${groupSubjectId}`;
    const scheduleItem = input.invoiceLineToRateMap.get(lineId) ?? null;
    const contractSupported =
      lineTotal != null
      && scheduleItem != null
      && unitPrice != null
      && scheduleItem.rate_amount != null
      && Math.abs(unitPrice - scheduleItem.rate_amount) <= contractRateTolerance;

    lineContexts.set(lineId, {
      line_id: lineId,
      invoice_key: invoiceKey,
      invoice_number: invoiceNumber,
      line_total: lineTotal,
      quantity: quantity.quantity,
      quantity_inferred: quantity.inferred,
      unit_price: unitPrice,
      billing_rate_key: keys.billing_rate_key,
      invoice_rate_key: invoiceRateKey,
      group_subject_id: groupSubjectId,
      internal_group_key: internalGroupKey,
      contract_supported: contractSupported,
      schedule_item: scheduleItem,
      row,
    });

    invoiceContext.group_internal_keys.add(internalGroupKey);

    const existingGroup = groupContexts.get(internalGroupKey) ?? {
      internal_key: internalGroupKey,
      subject_id: groupSubjectId,
      invoice_key: invoiceKey,
      invoice_number: invoiceNumber,
      normalized_invoice_number: normalizeInvoiceNumber(invoiceNumber),
      billing_rate_key: keys.billing_rate_key,
      invoice_rate_key: invoiceRateKey,
      amount: 0,
      quantity: 0,
      line_ids: [] as string[],
      transaction_supported: false,
      contract_supported_amount: 0,
      transaction_supported_amount: 0,
      fully_reconciled_amount: 0,
    };
    existingGroup.line_ids.push(lineId);
    if (lineTotal != null) {
      existingGroup.amount = roundCurrency(existingGroup.amount + lineTotal);
    }
    if (quantity.quantity != null) {
      existingGroup.quantity = roundQuantity((existingGroup.quantity ?? 0) + quantity.quantity);
    } else if (existingGroup.quantity === 0 && existingGroup.line_ids.length === 1) {
      existingGroup.quantity = null;
    }
    groupContexts.set(internalGroupKey, existingGroup);

  }

  for (const invoice of invoiceContexts.values()) {
    const invoiceDocId = resolveInvoiceSourceDocumentId(invoice, lineContexts);
    // A billed amount the invoice does not state as a total (normalizeNode's
    // billed_amount_basis, or the parser's subtotal copy on the canonical row)
    // is not an invoice total; an operator's entered total outranks both. The
    // same reading the shared invoice ledger uses. It falls through to the
    // line-total fallback.
    const totalRecords = invoiceDocId != null
      ? findFactRecords(input.factsByDocumentId, [invoiceDocId], [INVOICE_BILLED_AMOUNT_BASIS_FACT_KEY, ...INVOICE_TOTAL_KEYS])
      : [];
    const totalNotStated = !invoiceTotalIsSourceStated({
      records: totalRecords,
      totalKeys: INVOICE_TOTAL_KEYS,
      row: invoice.row,
    });

    if (!totalNotStated) {
      const reviewed = findHumanInvoiceAmount(totalRecords.filter((record) =>
        INVOICE_TOTAL_KEYS.some((key) => key === record.key)));
      const billedAmount = ledgerAmount(reviewed?.value) ?? readRowNumber(invoice.row ?? {}, INVOICE_TOTAL_KEYS);
      if (billedAmount != null) {
        invoice.billed_amount = billedAmount;
        invoice.billed_amount_source = 'invoice_total';
        continue;
      }
    }

    if (invoiceDocId && !totalNotStated) {
      const fromFacts = findFirstNumberFact(
        input.factsByDocumentId,
        [invoiceDocId],
        [...INVOICE_TOTAL_KEYS],
      );
      if (fromFacts != null) {
        invoice.billed_amount = fromFacts;
        invoice.billed_amount_source = 'invoice_total';
        continue;
      }
    }

    const fallback = reconcileInvoiceLedger({ total: null, lines: invoice.ledger_lines }).line_sum;
    if (fallback != null) {
      invoice.billed_amount = fallback;
      invoice.billed_amount_source = 'line_total_fallback';
    } else {
      invoice.billed_amount = null;
      invoice.billed_amount_source = 'missing';
    }
  }

  const canonicalTransactionRows = buildCanonicalTransactionRows(input.transactionData?.rows ?? []);
  const transactionByInvoiceRateKey = new Map<string, CanonicalTransactionRow[]>();
  const transactionByBillingRateKey = new Map<string, CanonicalTransactionRow[]>();

  for (const row of canonicalTransactionRows.values()) {
    if (row.invoice_rate_key) {
      const existing = transactionByInvoiceRateKey.get(row.invoice_rate_key) ?? [];
      existing.push(row);
      transactionByInvoiceRateKey.set(row.invoice_rate_key, existing);
    }
    if (row.billing_rate_key) {
      const existing = transactionByBillingRateKey.get(row.billing_rate_key) ?? [];
      existing.push(row);
      transactionByBillingRateKey.set(row.billing_rate_key, existing);
    }
  }

  for (const group of groupContexts.values()) {
    const scheduleRate = groupScheduleRate(group, lineContexts);
    const contractSupportedAmount = capGroupSupportedAmount(
      group.amount,
      sumNumbers(
        group.line_ids.map((lineId) => {
          const line = lineContexts.get(lineId);
          return line ? lineContractSupportedAmount(line) : 0;
        }),
      ),
    );
    const matchedRows = matchTransactionRowsForInvoiceGroup(
      {
        invoice_rate_key: group.invoice_rate_key,
        billing_rate_key: group.billing_rate_key,
        normalized_invoice_number: group.normalized_invoice_number,
      },
      {
        byInvoiceRateKey: transactionByInvoiceRateKey,
        byBillingRateKey: transactionByBillingRateKey,
      },
    );
    if (matchedRows.length === 0 || !(group.amount > 0)) {
      group.transaction_supported = false;
      group.contract_supported_amount = contractSupportedAmount;
      group.transaction_supported_amount = 0;
      group.fully_reconciled_amount = 0;
      continue;
    }

    const totals = transactionTotals(matchedRows);
    const transactionSupportedAmount = capGroupSupportedAmount(
      group.amount,
      scheduleRate != null && totals.totalQuantity != null
        ? scheduleRate * totals.totalQuantity
        : totals.totalCost ?? 0,
    );
    const costSupported =
      totals.totalCost != null
      && Math.abs(group.amount - totals.totalCost) <= transactionCostTolerance;
    const quantitySupported =
      group.quantity == null
      || (
        totals.hasAnyQuantity
        && totals.totalQuantity != null
        && Math.abs(group.quantity - totals.totalQuantity) <= transactionQuantityTolerance
      );
    group.transaction_supported = costSupported && quantitySupported;
    group.contract_supported_amount = contractSupportedAmount;
    group.transaction_supported_amount = transactionSupportedAmount;
    group.fully_reconciled_amount = capGroupSupportedAmount(
      group.amount,
      Math.min(contractSupportedAmount, transactionSupportedAmount),
    );
  }

  const invoiceSummaries: InvoiceExposureSummary[] = [...invoiceContexts.values()]
    .map((invoice) => {
      const invoiceGroups = [...invoice.group_internal_keys]
        .map((groupKey) => groupContexts.get(groupKey))
        .filter((group): group is GroupContext => group != null);
      const contractSupportedAmount = roundCurrency(sumNumbers(
        invoiceGroups.map((group) => group.contract_supported_amount),
      ));
      const transactionSupportedAmount = roundCurrency(sumNumbers(
        invoiceGroups.map((group) => group.transaction_supported_amount),
      ));
      const fullyReconciledAmount = roundCurrency(sumNumbers(
        invoiceGroups.map((group) => group.fully_reconciled_amount),
      ));
      const cappedContractSupported =
        invoice.billed_amount != null
          ? Math.min(Math.max(0, invoice.billed_amount), contractSupportedAmount)
          : contractSupportedAmount;
      const cappedTransactionSupported =
        invoice.billed_amount != null
          ? Math.min(Math.max(0, invoice.billed_amount), transactionSupportedAmount)
          : transactionSupportedAmount;
      const cappedFullyReconciled =
        invoice.billed_amount != null
          ? Math.min(Math.max(0, invoice.billed_amount), fullyReconciledAmount)
          : fullyReconciledAmount;
      const unreconciledAmount =
        invoice.billed_amount != null
          ? roundCurrency(Math.max(0, invoice.billed_amount - cappedFullyReconciled))
          : null;
      const atRiskAmount = unreconciledAmount ?? 0;

      return {
        invoice_number: invoice.invoice_number,
        billed_amount: invoice.billed_amount,
        billed_amount_source: invoice.billed_amount_source,
        contract_supported_amount: roundCurrency(cappedContractSupported),
        transaction_supported_amount: roundCurrency(cappedTransactionSupported),
        fully_reconciled_amount: roundCurrency(cappedFullyReconciled),
        supported_amount: roundCurrency(cappedFullyReconciled),
        unreconciled_amount: unreconciledAmount,
        at_risk_amount: roundCurrency(atRiskAmount),
        requires_verification_amount: roundCurrency(atRiskAmount),
        reconciliation_status: statusForInvoiceExposure({
          billedAmount: invoice.billed_amount,
          supportedAmount: cappedFullyReconciled,
          atRiskAmount,
          supportGapTolerance,
          atRiskTolerance,
        }),
      };
    })
    .sort((left, right) => (
      (left.invoice_number ?? '').localeCompare(right.invoice_number ?? '', 'en-US')
    ));

  const ceilingBilling = {
    entries: [...invoiceContexts.entries()].map(([id, context]) =>
      ({ id, row: context.row, amount: context.billed_amount })),
    conflictingInvoiceIds,
  };
  if (invoiceSummaries.length === 0) {
    return { summary: null, findings: [], ceilingBilling };
  }

  const summary: ProjectExposureSummary = {
    total_billed_amount: roundCurrency(sumNumbers(
      invoiceSummaries
        .map((invoice) => invoice.billed_amount)
        .filter((value): value is number => value != null),
    )),
    total_contract_supported_amount: roundCurrency(sumNumbers(
      invoiceSummaries.map((invoice) => invoice.contract_supported_amount),
    )),
    total_transaction_supported_amount: roundCurrency(sumNumbers(
      invoiceSummaries.map((invoice) => invoice.transaction_supported_amount),
    )),
    total_fully_reconciled_amount: roundCurrency(sumNumbers(
      invoiceSummaries.map((invoice) => invoice.fully_reconciled_amount),
    )),
    total_unreconciled_amount: roundCurrency(sumNumbers(
      invoiceSummaries
        .map((invoice) => invoice.unreconciled_amount)
        .filter((value): value is number => value != null),
    )),
    total_at_risk_amount: roundCurrency(sumNumbers(
      invoiceSummaries.map((invoice) => invoice.at_risk_amount),
    )),
    total_requires_verification_amount: roundCurrency(sumNumbers(
      invoiceSummaries.map((invoice) => invoice.requires_verification_amount ?? 0),
    )),
    support_gap_tolerance_amount: supportGapTolerance,
    at_risk_tolerance_amount: atRiskTolerance,
    moderate_severity: 'warning',
    invoices: invoiceSummaries,
  };

  const exposureFindings: ValidatorFindingResult[] = [];
  const findInvoiceContext = (invoiceNumber: string | null) => {
    if (!invoiceNumber) return null;
    const invoiceKey =
      invoiceAliasMap.get(invoiceNumber)
      ?? invoiceAliasMap.get(normalizeInvoiceNumber(invoiceNumber) ?? '');
    return invoiceKey ? invoiceContexts.get(invoiceKey) ?? null : null;
  };

  for (const invoiceSummary of invoiceSummaries) {
    const invoiceContext = findInvoiceContext(invoiceSummary.invoice_number);
    const invoiceLines = invoiceContext
      ? [...invoiceContext.line_ids]
        .map((lineId) => lineContexts.get(lineId))
        .filter((line): line is LineContext => line != null)
      : [];

    if (invoiceSummary.billed_amount_source !== 'invoice_total') {
      exposureFindings.push(
        makeFinding({
          projectId: input.project.id,
          ruleId: INVOICE_BILLED_TOTAL_PRESENT_RULE_ID,
          category: CATEGORY,
          severity: 'warning',
          subjectType: 'invoice',
          subjectId: invoiceSummary.invoice_number ?? invoiceContext?.invoice_key ?? 'unknown_invoice',
          field: 'billed_amount',
          expected: 'invoice billed total',
          actual:
            invoiceSummary.billed_amount_source === 'line_total_fallback'
              ? 'line total fallback'
              : 'missing',
          evidence: [
            ...invoiceRowEvidence(invoiceContext),
            ...lineEvidence(
              invoiceLines,
              'Invoice line totals were used while evaluating billed amount exposure fallback.',
            ),
            makeEvidenceInput({
              evidence_type: 'summary',
              record_id: invoiceSummary.invoice_number ?? invoiceContext?.invoice_key ?? 'unknown_invoice',
              field_name: 'billed_amount_source',
              field_value: invoiceSummary.billed_amount_source,
              note: 'Exposure math records whether billed dollars came from the invoice total or a line-total fallback.',
            }),
          ],
        }),
      );
    }

    if (
      invoiceSummary.billed_amount != null
      && invoiceSummary.unreconciled_amount != null
      && invoiceSummary.unreconciled_amount > supportGapTolerance
    ) {
      const unsupportedGroupKeys = new Set(
        [...invoiceContext?.group_internal_keys ?? []].filter((groupKey) => {
          const group = groupContexts.get(groupKey);
          if (!group) return false;
          return roundCurrency(Math.max(0, group.amount - group.fully_reconciled_amount)) > supportGapTolerance;
        }),
      );
      const unsupportedLines = invoiceLines.filter((line) => unsupportedGroupKeys.has(line.internal_group_key));
      exposureFindings.push(
        makeFinding({
          projectId: input.project.id,
          ruleId: INVOICE_EXPOSURE_SUPPORTED_RULE_ID,
          category: CATEGORY,
          severity: 'warning',
          subjectType: 'invoice',
          subjectId: invoiceSummary.invoice_number ?? invoiceContext?.invoice_key ?? 'unknown_invoice',
          field: 'supported_amount',
          expected: invoiceSummary.billed_amount,
          actual: invoiceSummary.supported_amount,
          variance: invoiceSummary.unreconciled_amount,
          varianceUnit: 'USD',
          evidence: [
            ...invoiceRowEvidence(invoiceContext),
            ...lineEvidence(
              unsupportedLines,
              'This invoice line contributes to billed dollars that are not fully reconciled.',
            ),
            makeEvidenceInput({
              evidence_type: 'summary',
              record_id: invoiceSummary.invoice_number ?? invoiceContext?.invoice_key ?? 'unknown_invoice',
              field_name: 'unreconciled_amount',
              field_value: invoiceSummary.unreconciled_amount,
              note: 'Invoice exposure math compared billed dollars against fully reconciled dollars.',
            }),
          ],
        }),
      );
    }

    if (invoiceSummary.at_risk_amount > atRiskTolerance) {
      const riskGroupKeys = new Set(
        [...invoiceContext?.group_internal_keys ?? []].filter((groupKey) => {
          const group = groupContexts.get(groupKey);
          if (!group) return false;
          return roundCurrency(Math.max(0, group.amount - group.fully_reconciled_amount)) > atRiskTolerance;
        }),
      );
      const riskLines = invoiceLines.filter((line) => riskGroupKeys.has(line.internal_group_key));
      exposureFindings.push(
        makeFinding({
          projectId: input.project.id,
          ruleId: INVOICE_EXPOSURE_AT_RISK_RULE_ID,
          category: CATEGORY,
          severity: 'warning',
          subjectType: 'invoice',
          subjectId: invoiceSummary.invoice_number ?? invoiceContext?.invoice_key ?? 'unknown_invoice',
          field: 'at_risk_amount',
          expected: 0,
          actual: invoiceSummary.at_risk_amount,
          variance: invoiceSummary.at_risk_amount,
          varianceUnit: 'USD',
          evidence: [
            ...invoiceRowEvidence(invoiceContext),
            ...lineEvidence(
              riskLines,
              'This invoice line contributes to financially at-risk billed dollars that are not fully reconciled.',
            ),
            makeEvidenceInput({
              evidence_type: 'summary',
              record_id: invoiceSummary.invoice_number ?? invoiceContext?.invoice_key ?? 'unknown_invoice',
              field_name: 'at_risk_amount',
              field_value: invoiceSummary.at_risk_amount,
              note: 'At-risk dollars are derived from unreconciled billed dollars, not diagnostic warning presence.',
            }),
          ],
        }),
      );
    }
  }

  if (summary.total_unreconciled_amount > supportGapTolerance) {
    exposureFindings.push(
      makeFinding({
        projectId: input.project.id,
        ruleId: PROJECT_EXPOSURE_SUPPORTED_RULE_ID,
        category: CATEGORY,
        severity: 'warning',
        subjectType: 'project',
        subjectId: input.project.id,
        field: 'total_fully_reconciled_amount',
        expected: summary.total_billed_amount,
        actual: summary.total_fully_reconciled_amount,
        variance: summary.total_unreconciled_amount,
        varianceUnit: 'USD',
        evidence: [
          ...invoiceSummaries
            .filter((invoice) => (invoice.unreconciled_amount ?? 0) > supportGapTolerance)
            .slice(0, 6)
            .flatMap((invoice) => invoiceRowEvidence(findInvoiceContext(invoice.invoice_number))),
          makeEvidenceInput({
            evidence_type: 'summary',
            record_id: input.project.id,
            field_name: 'total_unreconciled_amount',
            field_value: summary.total_unreconciled_amount,
            note: 'Project exposure math compares total billed dollars against fully reconciled dollars.',
          }),
        ],
      }),
    );
  }

  if (summary.total_at_risk_amount > atRiskTolerance) {
    exposureFindings.push(
      makeFinding({
        projectId: input.project.id,
        ruleId: PROJECT_EXPOSURE_AT_RISK_RULE_ID,
        category: CATEGORY,
        severity: 'warning',
        subjectType: 'project',
        subjectId: input.project.id,
        field: 'total_at_risk_amount',
        expected: 0,
        actual: summary.total_at_risk_amount,
        variance: summary.total_at_risk_amount,
        varianceUnit: 'USD',
        evidence: [
          ...invoiceSummaries
            .filter((invoice) => invoice.at_risk_amount > atRiskTolerance)
            .slice(0, 6)
            .flatMap((invoice) => invoiceRowEvidence(findInvoiceContext(invoice.invoice_number))),
          makeEvidenceInput({
            evidence_type: 'summary',
            record_id: input.project.id,
            field_name: 'total_at_risk_amount',
            field_value: summary.total_at_risk_amount,
            note: 'Project at-risk dollars aggregate unreconciled invoice dollars.',
          }),
        ],
      }),
    );
  }

  return {
    summary,
    findings: exposureFindings,
    ceilingBilling,
  };
}
