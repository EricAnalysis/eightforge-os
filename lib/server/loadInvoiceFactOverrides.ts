import type { SupabaseClient } from '@supabase/supabase-js';
import { isDocumentFactAnchorsTableUnavailableError } from '@/lib/documentFactAnchors';
import { isDocumentFactOverridesTableUnavailableError, type DocumentFactOverrideRow } from '@/lib/documentFactOverrides';
import { canonicalEffectiveFactKey } from '@/lib/effectiveFacts';
import { isInvoiceLedgerOverrideKey, type InvoiceOverrideAnchor } from '@/lib/invoices/invoiceFactOverrides';

export async function loadInvoiceFactOverrideAnchors(
  admin: SupabaseClient,
  organizationId: string,
  overrides: readonly DocumentFactOverrideRow[],
): Promise<InvoiceOverrideAnchor[]> {
  const ids = overrides.filter((row) => row.organization_id === organizationId && row.is_active
    && isInvoiceLedgerOverrideKey(canonicalEffectiveFactKey(row.field_key))).map((row) => row.id);
  const rows: InvoiceOverrideAnchor[] = [];
  for (let start = 0; start < ids.length; start += 100) {
    const { data, error } = await admin.from('document_fact_anchors')
      .select('id, organization_id, document_id, field_key, override_id, page_number, quote_text, snippet, is_primary')
      .eq('organization_id', organizationId)
      .eq('is_primary', true)
      .in('override_id', ids.slice(start, start + 100));
    if (isDocumentFactAnchorsTableUnavailableError(error)) return [];
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []) as InvoiceOverrideAnchor[]);
  }
  return rows;
}

export async function loadActiveInvoiceFactOverrides(admin: SupabaseClient, organizationId: string, documentId: string) {
  const { data, error } = await admin.from('document_fact_overrides')
    .select('id, organization_id, document_id, field_key, value_json, raw_value, action_type, reason, created_by, created_at, is_active, supersedes_override_id')
    .eq('organization_id', organizationId)
    .eq('document_id', documentId)
    .eq('is_active', true);
  if (isDocumentFactOverridesTableUnavailableError(error)) return [];
  if (error) throw new Error(error.message);
  return (data ?? []) as DocumentFactOverrideRow[];
}
