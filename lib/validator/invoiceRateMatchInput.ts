import { deriveBillingKeysForInvoiceLine, readInvoiceLineMatchDimensions } from '@/lib/validator/billingKeys';
import { resolveCanonicalRateCategory } from '@/lib/validator/rateTaxonomy';
import { readRowNumber, readRowString, type RateScheduleItem } from '@/lib/validator/shared';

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

/** The invoice-side identity and dimensions shared by every rate lookup. */
export function readInvoiceRateMatchInput(row: Record<string, unknown>) {
  const rate_code = readRowString(row, INVOICE_LINE_RATE_CODE_KEYS);
  const description = readRowString(row, INVOICE_LINE_DESCRIPTION_KEYS);
  const service_item = readRowString(row, INVOICE_LINE_SERVICE_ITEM_KEYS);
  const material = readRowString(row, INVOICE_LINE_MATERIAL_KEYS);
  const identity = { rate_code, description, service_item, material };
  const keys = deriveBillingKeysForInvoiceLine(identity);
  const category = resolveCanonicalRateCategory({
    sourceCategory: material,
    sourceDescriptors: [service_item, description, rate_code],
    existingCanonicalCategory: readRowString(row, ['canonical_category']),
    existingConfidence: readRowNumber(row, ['category_confidence']),
  });

  return {
    ...identity,
    ...keys,
    ...readInvoiceLineMatchDimensions(row),
    canonical_category: category.canonical_category,
    category_confidence: category.category_confidence,
    category_basis: category.basis,
  };
}

export function resolveManualRateLinkOverride(
  lineId: string,
  manualRateLinkOverrides: ReadonlyMap<string, RateScheduleItem> | undefined,
): RateScheduleItem | null {
  const exact = manualRateLinkOverrides?.get(lineId);
  if (exact) return exact;

  const synthesizedLegacyMatch = /^typed:(.+):invoice:line:(\d+)$/u.exec(lineId);
  if (!synthesizedLegacyMatch) return null;

  return manualRateLinkOverrides?.get(`fact:${synthesizedLegacyMatch[1]}:line:${synthesizedLegacyMatch[2]}`) ?? null;
}
