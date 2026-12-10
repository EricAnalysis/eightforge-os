import type { DocumentFactAnchorRow } from '@/lib/documentFactAnchors';
import type { DocumentFactOverrideRow } from '@/lib/documentFactOverrides';
import { canonicalEffectiveFactKey } from '@/lib/effectiveFacts';
import { collectValueNeedles, wholeValueOccurrences } from '@/lib/extraction/evidenceValueMatch';
import { INVOICE_ADJUSTMENT_FACT_KEY, ledgerAmount } from '@/lib/invoices/invoiceReconciliation';

export const INVOICE_LEDGER_OVERRIDE_KEYS = [
  'billed_amount', 'subtotal_amount', 'tax_amount', 'retainage_amount', INVOICE_ADJUSTMENT_FACT_KEY,
] as const;
export type InvoiceLedgerOverrideKey = (typeof INVOICE_LEDGER_OVERRIDE_KEYS)[number];

export type InvoiceOverrideAnchor = Pick<DocumentFactAnchorRow,
  'id' | 'organization_id' | 'document_id' | 'field_key' | 'override_id' | 'page_number' | 'quote_text' | 'snippet' | 'is_primary'>;

export type AnchoredInvoiceOverride = {
  key: InvoiceLedgerOverrideKey;
  value: number;
  reason: string;
  overrideId: string;
  anchorId: string;
  documentId: string;
  page: number;
  quote: string;
};

export function isInvoiceLedgerOverrideKey(key: string): key is InvoiceLedgerOverrideKey {
  return INVOICE_LEDGER_OVERRIDE_KEYS.some((field) => field === key);
}

/** Use the current override and its own cited location. A prior override's quote cannot ground a new value. */
export function resolveAnchoredInvoiceOverrides(
  overrides: readonly DocumentFactOverrideRow[],
  anchors: readonly InvoiceOverrideAnchor[],
): AnchoredInvoiceOverride[] {
  const active = overrides.filter((row) => row.is_active).sort((a, b) =>
    b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  const primaryAnchors = new Map(anchors.filter((row) => row.is_primary).map((row) => [row.override_id, row]));
  const seen = new Set<string>();
  const resolved: AnchoredInvoiceOverride[] = [];
  for (const row of active) {
    const key = canonicalEffectiveFactKey(row.field_key);
    if (!isInvoiceLedgerOverrideKey(key)) continue;
    const identity = `${row.organization_id}:${row.document_id}:${key}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const anchor = primaryAnchors.get(row.id);
    const value = ledgerAmount(row.value_json);
    const reason = row.reason?.trim();
    const quote = anchor?.quote_text?.trim() || anchor?.snippet?.trim();
    if (!anchor || anchor.organization_id !== row.organization_id || anchor.document_id !== row.document_id
      || canonicalEffectiveFactKey(anchor.field_key) !== key || !Number.isInteger(anchor.page_number) || anchor.page_number < 1
      || value == null || !reason || !quote) continue;
    if (key === 'tax_amount' && !/\btax(?:es)?\b/i.test(quote)) continue;
    if (key === 'retainage_amount' && !/\b(?:retainage|retention|holdback|held back)\b/i.test(quote)) continue;
    const signedDeduction = key === 'retainage_amount' || key === INVOICE_ADJUSTMENT_FACT_KEY;
    const needles = collectValueNeedles(value).concat(signedDeduction ? collectValueNeedles(-value) : []);
    if (!needles.some((needle) => wholeValueOccurrences(quote, needle).some((offset) =>
      !/^(?:\.00)?\s*%/.test(quote.slice(offset + needle.length))))) continue;
    resolved.push({
      key, value, reason, overrideId: row.id, anchorId: anchor.id,
      documentId: row.document_id, page: anchor.page_number, quote,
    });
  }
  return resolved;
}
