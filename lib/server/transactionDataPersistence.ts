import type { SupabaseClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';

import type {
  ProjectTransactionSummaries,
  TransactionDatasetSummary,
  TransactionReviewBucketSummary,
} from '@/lib/projectIntelligence/transactionContext';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { withStageTimeout } from '@/lib/server/stageTimeout';

const TRANSACTION_DATA_DELETE_TIMEOUT_MS = 60_000;
const TRANSACTION_DATA_DATASET_INSERT_TIMEOUT_MS = 60_000;
const TRANSACTION_DATA_ROW_BATCH_TIMEOUT_MS = 60_000;
const TRANSACTION_DATA_ROW_INSERT_BATCH_SIZE = 150;

type TableError = {
  code?: string | null;
  message?: string | null;
} | null | undefined;

type PersistableTransactionData = {
  rowCount: number;
  totalExtendedCost: number;
  totalTransactionQuantity: number;
  totalCydTicketGrain: number;
  totalCydTicketGrainFull: number;
  totalMileageTicketGrain: number;
  totalMileageTicketGrainFull: number;
  totalDiameter: number;
  totalDiameterFull: number;
  totalNetTonnage: number;
  totalNetTonnageFull: number;
  dateRangeStart: string | null;
  dateRangeEnd: string | null;
  summaryJson: Record<string, unknown>;
  records: Array<Record<string, unknown>>;
};

export type PersistTransactionDataResult = {
  persisted: boolean;
  skipped: boolean;
  reason?: 'missing_admin' | 'missing_project_id' | 'not_transaction_data' | 'missing_table';
  rowCount: number;
};

export type PersistedTransactionDataDataset = {
  id: string;
  document_id: string;
  project_id: string;
  row_count: number;
  total_extended_cost: number;
  total_transaction_quantity: number;
  total_cyd_ticket_grain: number;
  total_cyd_ticket_grain_full: number;
  total_mileage_ticket_grain: number;
  total_mileage_ticket_grain_full: number;
  total_diameter: number;
  total_diameter_full: number;
  total_net_tonnage: number;
  total_net_tonnage_full: number;
  date_range_start: string | null;
  date_range_end: string | null;
  summary_json: Record<string, unknown>;
  created_at: string;
};

export type PersistedTransactionDataRow = {
  id: string;
  document_id: string;
  project_id: string;
  invoice_number: string | null;
  transaction_number: string | null;
  rate_code: string | null;
  billing_rate_key: string | null;
  description_match_key: string | null;
  site_material_key: string | null;
  invoice_rate_key: string | null;
  transaction_quantity: number | null;
  extended_cost: number | null;
  invoice_date: string | null;
  source_sheet_name: string;
  source_row_number: number;
  record_json: Record<string, unknown>;
  raw_row_json: Record<string, unknown>;
  created_at: string;
};

export type ProjectTransactionData = {
  datasets: PersistedTransactionDataDataset[];
  rows: PersistedTransactionDataRow[];
};

const TRANSACTION_DATASET_SELECT =
  'id, document_id, project_id, row_count, total_extended_cost, total_transaction_quantity, total_cyd_ticket_grain, total_cyd_ticket_grain_full, total_mileage_ticket_grain, total_mileage_ticket_grain_full, total_diameter, total_diameter_full, total_net_tonnage, total_net_tonnage_full, date_range_start, date_range_end, summary_json, created_at';
// Named paths into summary_json, so a context read never carries its grouped rollups.
const TRANSACTION_REVIEW_BUCKET_KEYS = [
  'boundary_location_review',
  'distance_from_feature_review',
  'debris_class_at_disposal_site_review',
  'mileage_review',
  'load_call_review',
  'linked_mobile_load_consistency_review',
  'truck_trip_time_review',
] as const;
const TRANSACTION_SUMMARY_SCALAR_KEYS = [
  'total_tickets',
  'distinct_invoice_count',
  'uninvoiced_line_count',
  'rows_with_missing_rate_code',
  'rows_with_missing_invoice_number',
  'rows_with_missing_quantity',
  'rows_with_missing_extended_cost',
  'rows_with_zero_cost',
  'rows_with_extreme_unit_rate',
] as const;
const TRANSACTION_SUMMARY_SELECT = [
  'id, document_id, project_id, row_count, total_extended_cost, total_cyd_ticket_grain, total_cyd_ticket_grain_full, total_mileage_ticket_grain, total_mileage_ticket_grain_full, total_diameter, total_diameter_full, total_net_tonnage, total_net_tonnage_full, date_range_start, date_range_end, created_at',
  'overview_total_tickets:summary_json->project_operations_overview->total_tickets',
  ...TRANSACTION_SUMMARY_SCALAR_KEYS.map((key) => `${key}:summary_json->${key}`),
  ...TRANSACTION_REVIEW_BUCKET_KEYS.map((key) => `${key}:summary_json->${key}`),
].join(', ');

const TRANSACTION_DATA_ROW_SELECT =
  'id, document_id, project_id, invoice_number, transaction_number, rate_code, billing_rate_key, description_match_key, site_material_key, invoice_rate_key, transaction_quantity, extended_cost, invoice_date, source_sheet_name, source_row_number, record_json, raw_row_json, created_at';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asRecordArray(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value
      .map((entry) => asRecord(entry))
      .filter((entry): entry is Record<string, unknown> => entry != null)
    : [];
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

function asInteger(value: unknown): number | null {
  const parsed = asNumber(value);
  return parsed != null ? Math.trunc(parsed) : null;
}

function asDateString(value: unknown): string | null {
  const text = asString(value);
  return text && /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

function firstNumber(...values: unknown[]): number | null {
  for (const value of values) {
    const parsed = asNumber(value);
    if (parsed != null) return parsed;
  }
  return null;
}

function firstInteger(...values: unknown[]): number | null {
  for (const value of values) {
    const parsed = asInteger(value);
    if (parsed != null) return parsed;
  }
  return null;
}

function firstDate(...values: unknown[]): string | null {
  for (const value of values) {
    const parsed = asDateString(value);
    if (parsed != null) return parsed;
  }
  return null;
}

export function isTransactionDataTableUnavailableError(error: TableError): boolean {
  if (!error) return false;

  const code = error.code ?? '';
  const message = (error.message ?? '').toLowerCase();

  if (code === '42P01' || code === 'PGRST205') {
    return true;
  }

  return (
    message.includes('could not find the table') ||
    /(?:relation|table)\s+"?(?:public\.)?(transaction_data_datasets|transaction_data_rows)"?\s+does not exist/.test(message)
  );
}

function isMissingColumnError(error: TableError, columnName: string): boolean {
  if (!error) return false;

  const message = (error.message ?? '').toLowerCase();
  const normalizedColumn = columnName.toLowerCase();

  return (
    error.code === '42703' ||
    error.code === 'PGRST204' ||
    message.includes(`'${normalizedColumn}'`) ||
    message.includes(normalizedColumn)
  );
}

function chunk<T>(values: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    out.push(values.slice(index, index + size));
  }
  return out;
}

function coercePersistableTransactionData(
  value: Record<string, unknown> | null | undefined,
): PersistableTransactionData | null {
  const extracted = asRecord(value);
  if (!extracted) return null;

  const sourceType = asString(extracted.sourceType) ?? asString(extracted.source_type);
  if (sourceType !== 'transaction_data') return null;

  const summary = asRecord(extracted.summary) ?? {};
  const rollups = asRecord(extracted.rollups) ?? {};
  const inferredDateRange =
    asRecord(extracted.inferredDateRange) ??
    asRecord(extracted.inferred_date_range);
  const records = asRecordArray(extracted.records);

  return {
    rowCount:
      firstInteger(extracted.rowCount, extracted.row_count, summary.row_count) ?? records.length,
    totalExtendedCost:
      firstNumber(summary.total_extended_cost, rollups.totalExtendedCost, rollups.total_extended_cost) ?? 0,
    totalTransactionQuantity:
      firstNumber(summary.total_transaction_quantity, rollups.totalTransactionQuantity, rollups.total_transaction_quantity) ?? 0,
    totalCydTicketGrain:
      firstNumber(summary.total_cyd_ticket_grain, summary.total_cyd, rollups.total_cyd_ticket_grain, rollups.totalCydTicketGrain, rollups.total_cyd, rollups.totalCyd) ?? 0,
    totalCydTicketGrainFull:
      firstNumber(summary.total_cyd_ticket_grain_full, rollups.total_cyd_ticket_grain_full, rollups.totalCydTicketGrainFull) ?? 0,
    totalMileageTicketGrain:
      firstNumber(summary.total_mileage_ticket_grain, rollups.total_mileage_ticket_grain, rollups.totalMileageTicketGrain) ?? 0,
    totalMileageTicketGrainFull:
      firstNumber(summary.total_mileage_ticket_grain_full, rollups.total_mileage_ticket_grain_full, rollups.totalMileageTicketGrainFull) ?? 0,
    totalDiameter:
      firstNumber(summary.total_diameter, rollups.total_diameter, rollups.totalDiameter) ?? 0,
    totalDiameterFull:
      firstNumber(summary.total_diameter_full, rollups.total_diameter_full, rollups.totalDiameterFull) ?? 0,
    totalNetTonnage:
      firstNumber(summary.total_net_tonnage, rollups.total_net_tonnage, rollups.totalNetTonnage) ?? 0,
    totalNetTonnageFull:
      firstNumber(summary.total_net_tonnage_full, rollups.total_net_tonnage_full, rollups.totalNetTonnageFull) ?? 0,
    dateRangeStart: firstDate(summary.inferred_date_range_start, inferredDateRange?.start),
    dateRangeEnd: firstDate(summary.inferred_date_range_end, inferredDateRange?.end),
    summaryJson: summary,
    records,
  };
}

function mapDatasetInsert(
  documentId: string,
  projectId: string,
  data: PersistableTransactionData,
): Record<string, unknown> {
  const summaryJson = {
    ...data.summaryJson,
    total_cyd_ticket_grain: data.totalCydTicketGrain,
    total_cyd_ticket_grain_full: data.totalCydTicketGrainFull,
    total_mileage_ticket_grain: data.totalMileageTicketGrain,
    total_mileage_ticket_grain_full: data.totalMileageTicketGrainFull,
    total_diameter: data.totalDiameter,
    total_diameter_full: data.totalDiameterFull,
    total_net_tonnage: data.totalNetTonnage,
    total_net_tonnage_full: data.totalNetTonnageFull,
  };

  return {
    document_id: documentId,
    project_id: projectId,
    row_count: data.rowCount,
    total_extended_cost: data.totalExtendedCost,
    total_transaction_quantity: data.totalTransactionQuantity,
    total_cyd_ticket_grain: data.totalCydTicketGrain,
    total_cyd_ticket_grain_full: data.totalCydTicketGrainFull,
    total_mileage_ticket_grain: data.totalMileageTicketGrain,
    total_mileage_ticket_grain_full: data.totalMileageTicketGrainFull,
    total_diameter: data.totalDiameter,
    total_diameter_full: data.totalDiameterFull,
    total_net_tonnage: data.totalNetTonnage,
    total_net_tonnage_full: data.totalNetTonnageFull,
    date_range_start: data.dateRangeStart,
    date_range_end: data.dateRangeEnd,
    summary_json: summaryJson,
  };
}

function mapRowInsert(
  documentId: string,
  projectId: string,
  organizationId: string | null | undefined,
  record: Record<string, unknown>,
): Record<string, unknown> {
  const row: Record<string, unknown> = {
    document_id: documentId,
    project_id: projectId,
    invoice_number: asString(record.invoice_number),
    transaction_number: asString(record.transaction_number),
    rate_code: asString(record.rate_code),
    billing_rate_key: asString(record.billing_rate_key),
    description_match_key: asString(record.description_match_key),
    site_material_key: asString(record.site_material_key),
    invoice_rate_key: asString(record.invoice_rate_key),
    transaction_quantity: asNumber(record.transaction_quantity),
    extended_cost: asNumber(record.extended_cost),
    invoice_date: asDateString(record.invoice_date),
    source_sheet_name: asString(record.source_sheet_name) ?? 'unknown',
    source_row_number: firstInteger(record.source_row_number) ?? 0,
    record_json: record,
    raw_row_json: asRecord(record.raw_row) ?? {},
  };

  if (organizationId) {
    row.organization_id = organizationId;
  }

  return row;
}

async function deleteExistingTransactionData(
  admin: SupabaseClient,
  documentId: string,
): Promise<{ skipped: boolean }> {
  const { error: rowsDeleteError } = await withStageTimeout(
    admin
      .from('transaction_data_rows')
      .delete()
      .eq('document_id', documentId),
    'transaction_data_rows delete',
    TRANSACTION_DATA_DELETE_TIMEOUT_MS,
  );

  if (isTransactionDataTableUnavailableError(rowsDeleteError)) {
    return { skipped: true };
  }
  if (rowsDeleteError) {
    throw new Error(`Failed to delete transaction_data_rows for ${documentId}: ${rowsDeleteError.message}`);
  }

  const { error: datasetsDeleteError } = await withStageTimeout(
    admin
      .from('transaction_data_datasets')
      .delete()
      .eq('document_id', documentId),
    'transaction_data_datasets delete',
    TRANSACTION_DATA_DELETE_TIMEOUT_MS,
  );

  if (isTransactionDataTableUnavailableError(datasetsDeleteError)) {
    return { skipped: true };
  }
  if (datasetsDeleteError) {
    throw new Error(`Failed to delete transaction_data_datasets for ${documentId}: ${datasetsDeleteError.message}`);
  }

  return { skipped: false };
}

async function cleanupOnInsertFailure(
  admin: SupabaseClient,
  documentId: string,
): Promise<void> {
  try {
    await withStageTimeout(
      admin.from('transaction_data_rows').delete().eq('document_id', documentId),
      'transaction_data_rows cleanup',
      TRANSACTION_DATA_DELETE_TIMEOUT_MS,
    );
  } catch (err) {
    console.error('[documents/process][spreadsheet] transaction_data_rows cleanup failed', {
      documentId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  try {
    await withStageTimeout(
      admin.from('transaction_data_datasets').delete().eq('document_id', documentId),
      'transaction_data_datasets cleanup',
      TRANSACTION_DATA_DELETE_TIMEOUT_MS,
    );
  } catch (err) {
    console.error('[documents/process][spreadsheet] transaction_data_datasets cleanup failed', {
      documentId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function persistTransactionDataForDocument(params: {
  admin?: SupabaseClient | null;
  documentId: string;
  projectId?: string | null;
  organizationId?: string | null;
  extracted: Record<string, unknown> | null | undefined;
}): Promise<PersistTransactionDataResult> {
  console.log('[documents/process][spreadsheet] transaction_data persistence start', {
    documentId: params.documentId,
    projectId: params.projectId ?? null,
  });
  const admin = params.admin ?? getSupabaseAdmin();
  if (!admin) {
    return { persisted: false, skipped: true, reason: 'missing_admin', rowCount: 0 };
  }

  if (!params.projectId) {
    return { persisted: false, skipped: true, reason: 'missing_project_id', rowCount: 0 };
  }

  const persistable = coercePersistableTransactionData(params.extracted);
  if (!persistable) {
    return { persisted: false, skipped: true, reason: 'not_transaction_data', rowCount: 0 };
  }

  const deleted = await deleteExistingTransactionData(admin, params.documentId);
  if (deleted.skipped) {
    return { persisted: false, skipped: true, reason: 'missing_table', rowCount: 0 };
  }

  console.log('[documents/process][spreadsheet] transaction_data_datasets persistence start', {
    documentId: params.documentId,
    projectId: params.projectId ?? null,
    rowCount: persistable.rowCount,
  });
  const { error: datasetInsertError } = await withStageTimeout(
    admin
      .from('transaction_data_datasets')
      .insert(mapDatasetInsert(params.documentId, params.projectId, persistable)),
    'transaction_data_datasets insert',
    TRANSACTION_DATA_DATASET_INSERT_TIMEOUT_MS,
  );

  if (isTransactionDataTableUnavailableError(datasetInsertError)) {
    return { persisted: false, skipped: true, reason: 'missing_table', rowCount: 0 };
  }
  if (datasetInsertError) {
    throw new Error(`Failed to insert transaction_data_datasets for ${params.documentId}: ${datasetInsertError.message}`);
  }
  console.log('[documents/process][spreadsheet] transaction_data_datasets persistence complete', {
    documentId: params.documentId,
    projectId: params.projectId ?? null,
  });

  const rowInserts = persistable.records.map((record) =>
    mapRowInsert(params.documentId, params.projectId as string, params.organizationId, record),
  );
  const rowInsertBatches = chunk(rowInserts, TRANSACTION_DATA_ROW_INSERT_BATCH_SIZE);

  console.log('[documents/process][spreadsheet] transaction_data_rows persistence start', {
    documentId: params.documentId,
    projectId: params.projectId ?? null,
    rowInsertCount: rowInserts.length,
    batchSize: TRANSACTION_DATA_ROW_INSERT_BATCH_SIZE,
    batchCount: rowInsertBatches.length,
  });
  try {
    let batchIndex = 0;
    for (const batch of rowInsertBatches) {
      if (batch.length === 0) continue;
      console.log('[documents/process][spreadsheet] transaction_data_rows batch insert start', {
        documentId: params.documentId,
        projectId: params.projectId ?? null,
        batchIndex,
        batchNumber: batchIndex + 1,
        batchCount: rowInsertBatches.length,
        batchSize: batch.length,
      });
      const { error } = await withStageTimeout(
        admin
          .from('transaction_data_rows')
          .insert(batch),
        `transaction_data_rows insert batch ${batchIndex}`,
        TRANSACTION_DATA_ROW_BATCH_TIMEOUT_MS,
      );

      if (isTransactionDataTableUnavailableError(error)) {
        await cleanupOnInsertFailure(admin, params.documentId);
        return { persisted: false, skipped: true, reason: 'missing_table', rowCount: 0 };
      }
      if (error) {
        throw new Error(`Failed to insert transaction_data_rows for ${params.documentId}: ${error.message}`);
      }
      console.log('[documents/process][spreadsheet] transaction_data_rows batch insert complete', {
        documentId: params.documentId,
        projectId: params.projectId ?? null,
        batchIndex,
        batchNumber: batchIndex + 1,
        batchCount: rowInsertBatches.length,
        batchSize: batch.length,
      });
      batchIndex += 1;
    }
  } catch (error) {
    await cleanupOnInsertFailure(admin, params.documentId);
    throw error;
  }
  console.log('[documents/process][spreadsheet] transaction_data_rows persistence complete', {
    documentId: params.documentId,
    projectId: params.projectId ?? null,
    rowInsertCount: rowInserts.length,
  });

  console.log('[documents/process][spreadsheet] transaction_data persistence complete', {
    documentId: params.documentId,
    projectId: params.projectId ?? null,
    rowCount: rowInserts.length,
  });

  return {
    persisted: true,
    skipped: false,
    rowCount: rowInserts.length,
  };
}

/**
 * Source-bound publication entry point for the existing transaction normalizer.
 * Deliberately not called by the legacy persistence path: its current readers
 * still consume the replace-by-document tables until a separate serving cutover.
 */
export async function publishTransactionGenerationForDocument(params: {
  admin: SupabaseClient;
  organizationId: string;
  projectId: string;
  documentId: string;
  sourceArtifactId: string;
  sourceAuthorityVersion: number | string;
  requestKey: string;
  extracted: Record<string, unknown>;
}): Promise<{ generationId: string; rowCount: number }> {
  const normalized = coercePersistableTransactionData(params.extracted);
  if (!normalized || normalized.rowCount !== normalized.records.length) {
    throw new Error('Complete normalized transaction records required for generation publication');
  }
  const seen = new Set<string>();
  for (const record of normalized.records) {
    const id = asString(record.id);
    if (!id || seen.has(id) || !asString(record.evidence_ref)
      || !asString(record.source_sheet_name) || asInteger(record.source_row_number) == null
      || !asRecord(record.raw_row)) {
      throw new Error('Unique source-row identity and evidence required for generation publication');
    }
    seen.add(id);
  }
  const batches = chunk(normalized.records, TRANSACTION_DATA_ROW_INSERT_BATCH_SIZE)
    .map((records) => {
      const payload = JSON.stringify(records);
      const digest = createHash('sha256').update(payload, 'utf8').digest('hex');
      return { payload, digest };
    });
  const manifest = createHash('sha256')
    .update(batches.map((batch) => batch.digest).join('\n'), 'utf8').digest('hex');
  const { data: begun, error: beginError } = await withStageTimeout(
    params.admin.rpc('begin_spreadsheet_transaction_generation', {
      p_organization_id: params.organizationId,
      p_project_id: params.projectId,
      p_document_id: params.documentId,
      p_source_artifact_id: params.sourceArtifactId,
      p_source_authority_version: params.sourceAuthorityVersion,
      p_expected_row_count: normalized.records.length,
      p_expected_batch_count: batches.length,
      p_expected_manifest_sha256: manifest,
      p_request_key: params.requestKey,
    }), 'spreadsheet generation begin', TRANSACTION_DATA_ROW_BATCH_TIMEOUT_MS,
  );
  const generationId = asString(asRecord(Array.isArray(begun) ? begun[0] : begun)?.generation_id);
  if (beginError || !generationId) {
    throw new Error(`Failed to begin transaction generation: ${beginError?.message ?? 'missing generation ID'}`);
  }
  let failureReason = 'batch_staging_failed';
  try {
    for (const [index, batch] of batches.entries()) {
      const { error } = await withStageTimeout(
        params.admin.rpc('stage_spreadsheet_transaction_batch', {
          p_generation_id: generationId,
          p_batch_index: index,
          p_rows_text: batch.payload,
          p_payload_sha256: batch.digest,
        }), `spreadsheet generation batch ${index}`, TRANSACTION_DATA_ROW_BATCH_TIMEOUT_MS,
      );
      if (error) throw new Error(`Failed to stage transaction batch ${index}: ${error.message}`);
    }
    failureReason = 'finalization_failed';
    const { error: completionError } = await withStageTimeout(
      params.admin.rpc('complete_spreadsheet_transaction_generation', {
        p_generation_id: generationId,
        p_expected_manifest_sha256: manifest,
      }), 'spreadsheet generation completion', TRANSACTION_DATA_ROW_BATCH_TIMEOUT_MS,
    );
    if (completionError) {
      throw new Error(`Failed to complete transaction generation: ${completionError.message}`);
    }
  } catch (error) {
    // If completion succeeded but its response was lost, the database refuses
    // this failure transition and retains the completed generation. Never
    // rewrite an uncertain outcome or silently leave a known staging failure.
    try {
      const failed = await withStageTimeout(
        params.admin.rpc('fail_spreadsheet_transaction_generation', {
          p_generation_id: generationId,
          p_reason: failureReason,
        }), 'spreadsheet generation failure evidence', TRANSACTION_DATA_ROW_BATCH_TIMEOUT_MS,
      );
      if (failed.error) throw new Error(failed.error.message);
    } catch (failureError) {
      throw new Error(`Transaction publication outcome requires inspection: ${failureError instanceof Error ? failureError.message : String(failureError)}`, { cause: error });
    }
    throw error;
  }
  return { generationId, rowCount: normalized.records.length };
}

function mapPersistedDataset(row: Record<string, unknown>): PersistedTransactionDataDataset {
  const baseSummaryJson = asRecord(row.summary_json) ?? {};
  const summaryJson = {
    ...baseSummaryJson,
    total_cyd_ticket_grain: firstNumber(baseSummaryJson.total_cyd_ticket_grain, row.total_cyd_ticket_grain) ?? 0,
    total_cyd_ticket_grain_full: firstNumber(baseSummaryJson.total_cyd_ticket_grain_full, row.total_cyd_ticket_grain_full) ?? 0,
    total_mileage_ticket_grain: firstNumber(baseSummaryJson.total_mileage_ticket_grain, row.total_mileage_ticket_grain) ?? 0,
    total_mileage_ticket_grain_full: firstNumber(baseSummaryJson.total_mileage_ticket_grain_full, row.total_mileage_ticket_grain_full) ?? 0,
    total_diameter: firstNumber(baseSummaryJson.total_diameter, row.total_diameter) ?? 0,
    total_diameter_full: firstNumber(baseSummaryJson.total_diameter_full, row.total_diameter_full) ?? 0,
    total_net_tonnage: firstNumber(baseSummaryJson.total_net_tonnage, row.total_net_tonnage) ?? 0,
    total_net_tonnage_full: firstNumber(baseSummaryJson.total_net_tonnage_full, row.total_net_tonnage_full) ?? 0,
  };

  return {
    id: asString(row.id) ?? '',
    document_id: asString(row.document_id) ?? '',
    project_id: asString(row.project_id) ?? '',
    row_count: firstInteger(row.row_count) ?? 0,
    total_extended_cost: firstNumber(row.total_extended_cost) ?? 0,
    total_transaction_quantity: firstNumber(row.total_transaction_quantity) ?? 0,
    total_cyd_ticket_grain: firstNumber(row.total_cyd_ticket_grain) ?? 0,
    total_cyd_ticket_grain_full: firstNumber(row.total_cyd_ticket_grain_full) ?? 0,
    total_mileage_ticket_grain: firstNumber(row.total_mileage_ticket_grain) ?? 0,
    total_mileage_ticket_grain_full: firstNumber(row.total_mileage_ticket_grain_full) ?? 0,
    total_diameter: firstNumber(row.total_diameter) ?? 0,
    total_diameter_full: firstNumber(row.total_diameter_full) ?? 0,
    total_net_tonnage: firstNumber(row.total_net_tonnage) ?? 0,
    total_net_tonnage_full: firstNumber(row.total_net_tonnage_full) ?? 0,
    date_range_start: firstDate(row.date_range_start),
    date_range_end: firstDate(row.date_range_end),
    summary_json: summaryJson,
    created_at: asString(row.created_at) ?? '',
  };
}

function mapPersistedRow(row: Record<string, unknown>): PersistedTransactionDataRow {
  return {
    id: asString(row.id) ?? '',
    document_id: asString(row.document_id) ?? '',
    project_id: asString(row.project_id) ?? '',
    invoice_number: asString(row.invoice_number),
    transaction_number: asString(row.transaction_number),
    rate_code: asString(row.rate_code),
    billing_rate_key: asString(row.billing_rate_key),
    description_match_key: asString(row.description_match_key),
    site_material_key: asString(row.site_material_key),
    invoice_rate_key: asString(row.invoice_rate_key),
    transaction_quantity: asNumber(row.transaction_quantity),
    extended_cost: asNumber(row.extended_cost),
    invoice_date: asDateString(row.invoice_date),
    source_sheet_name: asString(row.source_sheet_name) ?? 'unknown',
    source_row_number: firstInteger(row.source_row_number) ?? 0,
    record_json: asRecord(row.record_json) ?? {},
    raw_row_json: asRecord(row.raw_row_json) ?? {},
    created_at: asString(row.created_at) ?? '',
  };
}

async function loadDatasetsByDocumentIds(
  admin: SupabaseClient,
  documentIds: readonly string[],
): Promise<{ data: unknown; error: TableError }> {
  if (documentIds.length === 0) {
    return { data: [], error: null };
  }

  return admin
    .from('transaction_data_datasets')
    .select(TRANSACTION_DATASET_SELECT)
    .in('document_id', [...documentIds])
    .order('created_at', { ascending: false });
}

const TRANSACTION_DATA_ROW_PAGE_SIZE = 1000;

async function loadTransactionRowsPaginated(
  fetchPage: (from: number, to: number) => Promise<{ data: unknown; error: TableError }>,
): Promise<{ data: Record<string, unknown>[]; error: TableError }> {
  const rows: Record<string, unknown>[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await fetchPage(
      offset,
      offset + TRANSACTION_DATA_ROW_PAGE_SIZE - 1,
    );
    if (error) {
      return { data: rows, error };
    }

    const batch = asRecordArray(data);
    rows.push(...batch);
    if (batch.length < TRANSACTION_DATA_ROW_PAGE_SIZE) {
      break;
    }
    offset += TRANSACTION_DATA_ROW_PAGE_SIZE;
  }

  return { data: rows, error: null };
}

async function loadTransactionRowsForProject(
  admin: SupabaseClient,
  projectId: string,
): Promise<{ data: Record<string, unknown>[]; error: TableError }> {
  return loadTransactionRowsPaginated(async (from, to) =>
    await admin
      .from('transaction_data_rows')
      .select(TRANSACTION_DATA_ROW_SELECT)
      .eq('project_id', projectId)
      .order('invoice_date', { ascending: true })
      .order('source_sheet_name', { ascending: true })
      .order('source_row_number', { ascending: true })
      .range(from, to),
  );
}

async function loadRowsByDocumentIds(
  admin: SupabaseClient,
  documentIds: readonly string[],
): Promise<{ data: Record<string, unknown>[]; error: TableError }> {
  if (documentIds.length === 0) {
    return { data: [], error: null };
  }

  return loadTransactionRowsPaginated(async (from, to) =>
    await admin
      .from('transaction_data_rows')
      .select(TRANSACTION_DATA_ROW_SELECT)
      .in('document_id', [...documentIds])
      .order('invoice_date', { ascending: true })
      .order('source_sheet_name', { ascending: true })
      .order('source_row_number', { ascending: true })
      .range(from, to),
  );
}

export async function getCanonicalTransactionDataForProject(params: {
  projectId: string;
  documentIds?: readonly string[];
  admin?: SupabaseClient | null;
}): Promise<ProjectTransactionData> {
  const admin = params.admin ?? getSupabaseAdmin();
  if (!admin) {
    return { datasets: [], rows: [] };
  }

  const documentIds = params.documentIds ?? [];

  const [projectDatasetsResult, projectRowsResult] = await Promise.all([
    admin
      .from('transaction_data_datasets')
      .select(TRANSACTION_DATASET_SELECT)
      .eq('project_id', params.projectId)
      .order('created_at', { ascending: false }),
    loadTransactionRowsForProject(admin, params.projectId),
  ]);

  if (
    isTransactionDataTableUnavailableError(projectDatasetsResult.error) ||
    isTransactionDataTableUnavailableError(projectRowsResult.error)
  ) {
    return { datasets: [], rows: [] };
  }

  const shouldFallbackDatasets =
    documentIds.length > 0 &&
    (
      (
        projectDatasetsResult.error != null &&
        isMissingColumnError(projectDatasetsResult.error, 'project_id')
      ) ||
      (
        projectDatasetsResult.error == null &&
        asRecordArray(projectDatasetsResult.data).length === 0
      )
    );
  const shouldFallbackRows =
    documentIds.length > 0 &&
    (
      (
        projectRowsResult.error != null &&
        isMissingColumnError(projectRowsResult.error, 'project_id')
      ) ||
      (
        projectRowsResult.error == null &&
        projectRowsResult.data.length === 0
      )
    );

  const [datasetsResult, rowsResult] = await Promise.all([
    shouldFallbackDatasets
      ? loadDatasetsByDocumentIds(admin, documentIds)
      : Promise.resolve(projectDatasetsResult),
    shouldFallbackRows
      ? loadRowsByDocumentIds(admin, documentIds)
      : Promise.resolve(projectRowsResult),
  ]);

  if (datasetsResult.error && isTransactionDataTableUnavailableError(datasetsResult.error)) {
    return { datasets: [], rows: [] };
  }
  if (rowsResult.error && isTransactionDataTableUnavailableError(rowsResult.error)) {
    return { datasets: [], rows: [] };
  }

  if (datasetsResult.error) {
    throw new Error(`Failed to load transaction_data_datasets for ${params.projectId}: ${datasetsResult.error.message}`);
  }
  if (rowsResult.error) {
    throw new Error(`Failed to load transaction_data_rows for ${params.projectId}: ${rowsResult.error.message}`);
  }

  return {
    datasets: asRecordArray(datasetsResult.data).map(mapPersistedDataset),
    rows: rowsResult.data.map(mapPersistedRow),
  };
}

function transactionReviewBucket(value: unknown, fallbackKey: string): TransactionReviewBucketSummary | null {
  const bucket = asRecord(value);
  const flaggedRowCount = asInteger(bucket?.flagged_row_count) ?? 0;
  if (!bucket || bucket.available !== true || flaggedRowCount <= 0) return null;
  return {
    reviewKey: asString(bucket.review_key) ?? fallbackKey,
    label: asString(bucket.label) ?? fallbackKey,
    status: asString(bucket.status),
    reviewedRowCount: asInteger(bucket.reviewed_row_count),
    flaggedRowCount,
    summary: asString(bucket.summary),
    flaggedRecordIds: Array.isArray(bucket.flagged_record_ids)
      ? bucket.flagged_record_ids.flatMap((entry) => asString(entry) ?? [])
      : [],
  };
}

function mapTransactionSummary(row: Record<string, unknown>): TransactionDatasetSummary {
  return {
    id: String(row.id),
    documentId: String(row.document_id),
    projectId: String(row.project_id),
    rowCount: asInteger(row.row_count),
    totalExtendedCost: asNumber(row.total_extended_cost),
    tickets: {
      count: firstInteger(row.overview_total_tickets, row.total_tickets),
      cyd: { invoiced: asNumber(row.total_cyd_ticket_grain), all: asNumber(row.total_cyd_ticket_grain_full) },
      mileage: { invoiced: asNumber(row.total_mileage_ticket_grain), all: asNumber(row.total_mileage_ticket_grain_full) },
      netTonnage: { invoiced: asNumber(row.total_net_tonnage), all: asNumber(row.total_net_tonnage_full) },
      diameter: { invoiced: asNumber(row.total_diameter), all: asNumber(row.total_diameter_full) },
    },
    dateRangeStart: asDateString(row.date_range_start),
    dateRangeEnd: asDateString(row.date_range_end),
    distinctInvoiceCount: asInteger(row.distinct_invoice_count),
    uninvoicedLineCount: asInteger(row.uninvoiced_line_count),
    missingFields: {
      rateCode: asInteger(row.rows_with_missing_rate_code),
      invoiceNumber: asInteger(row.rows_with_missing_invoice_number),
      quantity: asInteger(row.rows_with_missing_quantity),
      extendedCost: asInteger(row.rows_with_missing_extended_cost),
    },
    zeroCostRowCount: asInteger(row.rows_with_zero_cost),
    extremeUnitRateRowCount: asInteger(row.rows_with_extreme_unit_rate),
    flaggedReviews: TRANSACTION_REVIEW_BUCKET_KEYS.flatMap((key) => transactionReviewBucket(row[key], key) ?? []),
    createdAt: asString(row.created_at),
  };
}

/**
 * The newest uploads' persisted aggregates, without a single transaction row or
 * grouped rollup. Any error throws, including a missing table: "could not read"
 * must never look like "this project has no tickets".
 */
export async function readTransactionSummariesForProject(params: {
  admin: SupabaseClient;
  projectId: string;
  limit: number;
}): Promise<ProjectTransactionSummaries> {
  const { data, error, count } = await params.admin
    .from('transaction_data_datasets')
    .select(TRANSACTION_SUMMARY_SELECT, { count: 'exact' })
    .eq('project_id', params.projectId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: true })
    .limit(params.limit);
  if (error) throw new Error('Failed to load transaction summaries.');
  const datasets = asRecordArray(data).map(mapTransactionSummary);
  return { totalDatasetCount: count ?? datasets.length, datasets };
}

export async function getTransactionDataForProject(
  projectId: string,
  adminParam?: SupabaseClient | null,
): Promise<ProjectTransactionData> {
  return getCanonicalTransactionDataForProject({
    projectId,
    admin: adminParam,
  });
}
