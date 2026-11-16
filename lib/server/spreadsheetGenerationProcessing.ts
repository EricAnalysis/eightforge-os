import type { SupabaseClient } from '@supabase/supabase-js';

import { sha256Hex } from '@/lib/extraction/domain/hash';
import type { UploadedSourceArtifactIdentityResult } from '@/lib/extraction/persistence/sourceArtifactIdentity';
import { canonicalAuthorityVersion } from '@/lib/sourceVersionContract';
import { publishTransactionGenerationForDocument } from '@/lib/server/transactionDataPersistence';

/** A2-S2 publishes evidence only. It does not change the legacy serving tables. */
export const spreadsheetGenerationProcessingEnabled = () =>
  process.env.EIGHTFORGE_A2_S2_SHADOW_PUBLICATION_ENABLED === '1';

// The shadow path is synchronous with the existing job. Keep its extra RPC
// round trips finite until larger workbooks have an explicit runtime budget.
const MAX_SHADOW_PUBLICATION_ROWS = 3000;

export type VerifiedSpreadsheetProcessingSource = Readonly<{
  organizationId: string;
  projectId: string;
  documentId: string;
  sourceArtifactId: string;
  storageBucket: string;
  storagePath: string;
  storageObjectVersion: string;
  sourceSha256: string;
  authorityVersion: string;
  processingAttemptId: string;
}>;

type ProcessingInput = Readonly<{
  admin: SupabaseClient;
  organizationId: string;
  projectId: string;
  documentId: string;
  storageBucket: string;
  storagePath: string;
  storageVersionBeforeDownload: string | null;
  storageVersionAfterDownload: string | null;
  sourceBytes: ArrayBuffer;
  processingIdentity: UploadedSourceArtifactIdentityResult;
  processingAttemptId: string;
  extractionPayload: Record<string, unknown>;
}>;

function record(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/** Only the server's downloaded bytes and immutable artifact record can establish this context. */
export async function resolveSpreadsheetProcessingSource(
  input: ProcessingInput,
): Promise<VerifiedSpreadsheetProcessingSource> {
  const identity = input.processingIdentity;
  if (identity.status !== 'persisted'
    || !input.storageVersionBeforeDownload
    || input.storageVersionBeforeDownload !== input.storageVersionAfterDownload
    || identity.storageObjectVersion !== input.storageVersionBeforeDownload
    || identity.sourceSha256 !== sha256Hex(input.sourceBytes)) {
    throw new Error('Spreadsheet processing source identity is unverified');
  }

  const { data: artifact, error: artifactError } = await input.admin
    .from('extraction_source_artifacts')
    .select('id, organization_id, source_document_id, source_sha256, storage_object_version, storage_bucket, storage_path, byte_length')
    .eq('id', identity.sourceArtifactId)
    .eq('organization_id', input.organizationId)
    .eq('source_document_id', input.documentId)
    .single();
  if (artifactError || !artifact
    || artifact.id !== identity.sourceArtifactId
    || artifact.organization_id !== input.organizationId
    || artifact.source_document_id !== input.documentId
    || artifact.source_sha256 !== identity.sourceSha256
    || artifact.storage_object_version !== identity.storageObjectVersion
    || artifact.storage_bucket !== input.storageBucket
    || artifact.storage_path !== input.storagePath
    || Number(artifact.byte_length) !== input.sourceBytes.byteLength) {
    throw new Error('Spreadsheet source artifact does not match processed bytes');
  }

  const { data: authority, error: authorityError } = await input.admin
    .from('spreadsheet_source_authority')
    .select('selected_source_artifact_id, authority_version')
    .eq('organization_id', input.organizationId)
    .eq('document_id', input.documentId)
    .single();
  const authorityVersion = canonicalAuthorityVersion(authority?.authority_version);
  if (authorityError || authority?.selected_source_artifact_id !== identity.sourceArtifactId
    || authorityVersion === null || authorityVersion === '0') {
    throw new Error('Processed spreadsheet is not the selected source');
  }
  if (!input.processingAttemptId.trim() || input.processingAttemptId.length > 128) {
    throw new Error('Processing attempt identity is unavailable');
  }
  return Object.freeze({
    organizationId: input.organizationId,
    projectId: input.projectId,
    documentId: input.documentId,
    sourceArtifactId: identity.sourceArtifactId,
    storageBucket: input.storageBucket,
    storagePath: input.storagePath,
    storageObjectVersion: identity.storageObjectVersion,
    sourceSha256: identity.sourceSha256,
    authorityVersion,
    processingAttemptId: input.processingAttemptId,
  });
}

/** Called only by the established transaction-data document processing job. */
export async function publishSpreadsheetGenerationFromProcessing(
  input: ProcessingInput,
): Promise<{ generationId: string; rowCount: number } | null> {
  if (!spreadsheetGenerationProcessingEnabled()) return null;
  const source = await resolveSpreadsheetProcessingSource(input);
  const extraction = record(input.extractionPayload.extraction);
  const layers = record(extraction?.content_layers_v1);
  const spreadsheet = record(layers?.spreadsheet);
  const workbook = record(spreadsheet?.workbook);
  const normalized = record(spreadsheet?.normalized_transaction_data);
  const sheetCoverageIncomplete = Array.isArray(workbook?.gaps)
    && workbook.gaps.some((gap) => record(gap)?.category === 'sheet_limit_applied');
  if (extraction?.mode !== 'spreadsheet' || workbook?.row_limit_reached === true
    || sheetCoverageIncomplete
    || normalized?.source_type !== 'transaction_data'
    || !Array.isArray(normalized.records)
    || normalized.records.length > MAX_SHADOW_PUBLICATION_ROWS) {
    throw new Error('Complete normalized spreadsheet evidence is unavailable');
  }
  return publishTransactionGenerationForDocument({
    admin: input.admin,
    organizationId: source.organizationId,
    projectId: source.projectId,
    documentId: source.documentId,
    sourceArtifactId: source.sourceArtifactId,
    sourceAuthorityVersion: source.authorityVersion,
    requestKey: source.processingAttemptId,
    extracted: normalized,
  });
}
