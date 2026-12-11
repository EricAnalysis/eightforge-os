import type { SupabaseClient } from '@supabase/supabase-js';
import {
  isDocumentFactAnchorsTableUnavailableError,
  mapDocumentFactAnchorRow,
  type DocumentFactAnchorRecord,
  type DocumentFactAnchorRow,
  type DocumentFactAnchorType,
} from '@/lib/documentFactAnchors';

// Project truth review ENG-5 / item 6 (2026-12-04): a fact anchor is recorded
// through one database transaction (record_document_fact_anchor, migration
// 20261205010000): document and override scope, demotion of the prior primary
// anchor, insertion of the new one and its activity_events row commit or roll
// back together. A failure keeps the prior primary anchor and reports no
// success.

export type RecordDocumentFactAnchorInput = Readonly<{
  organizationId: string;
  documentId: string;
  actorId: string;
  fieldKey: string;
  overrideId: string | null;
  anchorType: DocumentFactAnchorType;
  startPage: number;
  endPage: number;
  snippet: string | null;
  quoteText: string | null;
  rectJson: Record<string, unknown> | null;
  anchorJson: Record<string, unknown> | null;
  /** Demote only prior primaries of these anchor types; null demotes any type. */
  resetAnchorTypes: readonly DocumentFactAnchorType[] | null;
}>;

export type RecordDocumentFactAnchorResult =
  | { ok: true; anchor: DocumentFactAnchorRecord }
  | { ok: false; status: number; error: string };

export async function recordDocumentFactAnchor(
  admin: SupabaseClient,
  input: RecordDocumentFactAnchorInput,
  unavailableMessage: string,
): Promise<RecordDocumentFactAnchorResult> {
  const { data, error } = await admin.rpc('record_document_fact_anchor', {
    p_organization_id: input.organizationId,
    p_document_id: input.documentId,
    p_actor_id: input.actorId,
    p_field_key: input.fieldKey,
    p_override_id: input.overrideId,
    p_anchor_type: input.anchorType,
    p_start_page: input.startPage,
    p_end_page: input.endPage,
    p_snippet: input.snippet,
    p_quote_text: input.quoteText,
    p_rect_json: input.rectJson,
    p_anchor_json: input.anchorJson,
    p_reset_anchor_types: input.resetAnchorTypes ? [...input.resetAnchorTypes] : null,
  });

  if (error) {
    if (isDocumentFactAnchorsTableUnavailableError(error) || error.code === 'PGRST202') {
      return { ok: false, status: 503, error: unavailableMessage };
    }
    if (error.code === '42501') return { ok: false, status: 404, error: 'Document or override not found' };
    if (error.code === '22023') return { ok: false, status: 400, error: 'Invalid anchor request' };
    return { ok: false, status: 500, error: error.message };
  }

  const row = (Array.isArray(data) ? data[0] : data) as DocumentFactAnchorRow | null | undefined;
  if (!row || typeof row.id !== 'string') {
    return { ok: false, status: 500, error: 'Anchor was not recorded' };
  }
  return { ok: true, anchor: mapDocumentFactAnchorRow(row) };
}
