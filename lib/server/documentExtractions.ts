// lib/server/documentExtractions.ts
// Safe extraction persistence helper for normalized fact rows.
// Supports the deterministic rule engine without breaking existing blob-oriented
// document_extractions usage (data jsonb, payload jsonb).
//
// Production schema columns used:
//   id, document_id, organization_id, data, status, confidence, source,
//   field_key, field_value_text, field_value_number, field_value_date,
//   field_value_boolean, field_type, created_by

import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import type { Facts } from '@/lib/types/rules';
import { resolveActiveExtractionFacts, type ActiveExtractionFactConflict } from '@/lib/extraction/activeFactConflicts';
import { guardedA2ServingEnabled, readGuardedA2DocumentFacts } from '@/lib/server/guardedA2FactRead';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ExtractionFactInput = {
  document_id: string;
  organization_id?: string;
  field_key: string;
  field_type: 'text' | 'number' | 'date' | 'boolean';
  value: string | number | boolean | Date | null;
  source?: string;
  confidence?: number;
  data?: Record<string, unknown>;
  created_by?: string;
};

export type ExtractionRow = {
  document_id: string;
  organization_id: string | null;
  field_key: string;
  field_type: string;
  field_value_text: string | null;
  field_value_number: number | null;
  field_value_date: string | null;
  field_value_boolean: boolean | null;
  source: string | null;
  confidence: number | null;
  status: string;
  data: Record<string, unknown> | null;
  created_by: string | null;
};

/** Row shape returned from DB for rule/derived-fact use (active, field_key not null). */
export type ExtractionRowForFacts = {
  id?: string;
  document_id?: string;
  source?: string | null;
  status?: string;
  field_key: string;
  field_value_text: string | null;
  field_value_number: number | null;
  field_value_date: string | null;
  field_value_boolean: boolean | null;
  field_type: string;
};

// ---------------------------------------------------------------------------
// Value Normalization
// ---------------------------------------------------------------------------

/** Existing fact serialization shared by legacy and source-bound publication. */
export function normalizeToRow(input: ExtractionFactInput, orgId: string | null): ExtractionRow {
  const row: ExtractionRow = {
    document_id: input.document_id,
    organization_id: input.organization_id ?? orgId,
    field_key: input.field_key,
    field_type: input.field_type,
    field_value_text: null,
    field_value_number: null,
    field_value_date: null,
    field_value_boolean: null,
    source: input.source ?? null,
    confidence: input.confidence ?? null,
    status: 'active',
    data: input.data ?? null,
    created_by: input.created_by ?? null,
  };

  if (input.value === null || input.value === undefined) return row;

  switch (input.field_type) {
    case 'text':
      row.field_value_text = String(input.value);
      break;
    case 'number':
      row.field_value_number = typeof input.value === 'number' ? input.value : Number(input.value);
      break;
    case 'date':
      row.field_value_date =
        input.value instanceof Date
          ? input.value.toISOString().split('T')[0]
          : String(input.value);
      break;
    case 'boolean':
      row.field_value_boolean = Boolean(input.value);
      break;
  }

  return row;
}

// ---------------------------------------------------------------------------
// Fact writes
// ---------------------------------------------------------------------------
// There is deliberately no direct fact writer here. Normalized fact rows are
// published only through promote_source_bound_normalized_facts, bound to the
// A1-preferred blob (see lib/server/sourceBoundNormalizationPublication.ts).

// ---------------------------------------------------------------------------
// Facts Conversion (single source of truth for rule engine)
// ---------------------------------------------------------------------------

/**
 * Load active extraction rows for a document and convert to a Facts map.
 *
 * Value priority (highest wins, regardless of field_type label):
 *   1. field_value_number  — if non-null, use it
 *   2. field_value_boolean — if non-null, use it
 *   3. field_value_date    — if non-null, use it as Date
 *   4. field_value_text    — fallback
 *
 * This priority order ensures that a row stored with a numeric value is
 * always read back as a number even if field_type metadata is wrong.
 */
export async function loadFactsFromExtractions(documentId: string): Promise<Facts> {
  return (await loadExtractionFactResolution(documentId)).facts;
}

export async function loadExtractionFactResolution(documentId: string): Promise<{
  facts: Facts;
  conflicts: ActiveExtractionFactConflict[];
  rows: ExtractionRowForFacts[];
}> {
  const rows = await loadExtractionRows(documentId);
  return { ...resolveActiveExtractionFacts(rows), rows };
}

/**
 * Load active extraction rows for a document (raw rows, not collapsed to facts).
 * Used by the derived-facts layer to compute duplicates, row counts, parse errors.
 */
export async function loadExtractionRows(
  documentId: string,
): Promise<ExtractionRowForFacts[]> {
  if (guardedA2ServingEnabled()) {
    return await readGuardedA2DocumentFacts(documentId);
  }
  const admin = getSupabaseAdmin();
  if (!admin) return [];

  const { data, error } = await admin
    .from('document_extractions')
    .select(
      'id, document_id, source, status, field_key, field_value_text, field_value_number, field_value_date, field_value_boolean, field_type',
    )
    .eq('document_id', documentId)
    .eq('status', 'active')
    .not('field_key', 'is', null);

  if (error) throw new Error(`Failed to load active extraction observations: ${error.message}`);
  if (!data) return [];
  if (data.length >= 1000) throw new Error('Active extraction observation read reached the row bound; complete conflict verification requires review.');
  return data as ExtractionRowForFacts[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export async function loadCanonicalInspectionSnapshots(
  documentId: string,
): Promise<{
  canonicalContractRateScheduleAssembly?: unknown;
  canonicalOperationalTableRowAssembly?: unknown;
  canonicalOperationalRateDiff?: unknown;
  inspection_snapshot_shape?: unknown;
} | null> {
  const admin = getSupabaseAdmin();
  if (!admin) return null;

  const { data, error } = await admin
    .from('document_extractions')
    .select('data, created_at')
    .eq('document_id', documentId)
    .is('field_key', null)
    .order('created_at', { ascending: false })
    .limit(5);

  if (error || !data) return null;

  for (const row of data as Array<{ data?: unknown }>) {
    const extraction = asRecord(asRecord(row.data)?.extraction);
    const diagnostics = asRecord(extraction?.diagnostics);
    if (!diagnostics) continue;
    const contract = diagnostics.canonicalContractRateScheduleAssembly;
    const invoice = diagnostics.canonicalOperationalTableRowAssembly;
    const diff = diagnostics.canonicalOperationalRateDiff;
    if (contract == null && invoice == null && diff == null) continue;
    return {
      canonicalContractRateScheduleAssembly: contract,
      canonicalOperationalTableRowAssembly: invoice,
      canonicalOperationalRateDiff: diff,
      inspection_snapshot_shape: diagnostics.inspection_snapshot_shape,
    };
  }

  return null;
}
