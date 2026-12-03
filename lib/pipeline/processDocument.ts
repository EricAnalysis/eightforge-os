// lib/pipeline/processDocument.ts
// Main orchestrator: download → extract → enrich → persist → decide → workflow.
//
// Status lifecycle enforced here:
//   uploaded → processing → extracted → decisioned  (happy path)
//                                    ↘ failed        (any error)

import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import {
  createAnalysisJob,
  updateJobStatus,
  setDocumentStatus,
} from '@/lib/server/analysisJobService';
import { extractDocument } from '@/lib/server/documentExtraction';
import { loadActiveCustomerHeaderMappings } from '@/lib/server/customerHeaderMappingLifecycle';
import {
  hasConfirmedRecoverySelections,
  loadConfirmedRecoverySelections,
} from '@/lib/server/effectiveRecoveryConfirmations';
import { runAiEnrichment } from '@/lib/server/documentAiEnrichment';
import { persistAiEnrichmentDecisions } from '@/lib/server/aiDecisionPersistence';
import { generateAndPersistDecisions } from '@/lib/pipeline/decisionEngine';
import { orchestrateWorkflows } from '@/lib/pipeline/workflowOrchestrator';
import { evaluateDocument } from '@/lib/server/ruleEngine';
import { createDecisionsFromRules } from '@/lib/server/decisionEngine';
import { createTasksFromDecisions } from '@/lib/server/workflowEngine';
import { logActivityEvent } from '@/lib/server/activity/logActivityEvent';
import { generateAndPersistCanonicalIntelligence } from '@/lib/server/intelligencePersistence';
import { getProjectRerunStoredDocTypes } from '@/lib/pipeline/projectRerun';
import { isContractInvoicePrimaryDocumentType } from '@/lib/contractInvoicePrimary';
import { triggerProjectValidation } from '@/lib/validator/triggerProjectValidation';
import { withStageTimeout as sharedWithStageTimeout } from '@/lib/server/stageTimeout';
import {
  admitDocumentProcessing,
  closeDocumentProcessingAdmission,
} from '@/lib/server/documentProcessingHold';
import {
  assertNoDocumentProcessingFenceRefusal,
  documentProcessingFenceRefusals,
  runWithDocumentProcessingAdmission,
} from '@/lib/server/documentProcessingAdmissionContext';
import type { ExtractionPayload } from '@/lib/server/documentExtraction';
import type { JobTrigger } from '@/lib/types/analysisJob';
import {
  captureStorageObjectVersion,
  scheduleExtractionComplianceShadow,
} from '@/lib/extraction/persistence/complianceShadow';
import { getLocatedOcrObservations } from '@/lib/extraction/ocrObservationSidecar';
import { buildStep3SemanticInterpretation } from '@/lib/interpretation/step3ShadowBridge';
import { loadExtractionPageGuidance } from '@/lib/contracts/contractUploadGuidance';
import { persistUploadedSourceArtifactIdentity } from '@/lib/extraction/persistence/sourceArtifactIdentity';
import { publishProcessedBlobExtraction, replaceShadowLegacyFacts } from '@/lib/server/blobExtractionPublication';
import { publishSpreadsheetGenerationFromProcessing } from '@/lib/server/spreadsheetGenerationProcessing';

const BUCKET = process.env.NEXT_PUBLIC_SUPABASE_DOCS_BUCKET || 'documents';

export type ProcessDocumentResult = {
  success: boolean;
  extraction?: { id: string; data: Record<string, unknown>; created_at: string };
  jobId?: string;
  processing_status?: string;
  error?: string;
};

const withStageTimeout = sharedWithStageTimeout;

// Canonical persistence does multiple database round-trips (transaction data,
// execution trace, decisions, tasks). Budget it generously but still bound.
const CANONICAL_PERSISTENCE_TIMEOUT_MS = 300_000;

function sanitizeProcessingErrorMessage(rawMessage: string): string {
  const message = rawMessage.trim();
  if (/<\/?(?:html|body|head|title|div|script)\b/i.test(message)) {
    if (/error code 520/i.test(message) || /\b520:\s*web server is returning an unknown error/i.test(message)) {
      return 'Upstream database service returned HTTP 520 while persisting processing results. Please retry.';
    }
    return 'Upstream database service returned an unexpected HTML error response while processing.';
  }
  const maxLength = 1200;
  return message.length > maxLength ? `${message.slice(0, maxLength)}...` : message;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function jsonByteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function compactSpreadsheetExtractionPayloadForInsert(
  payload: ExtractionPayload & { ai_enrichment?: unknown },
): Record<string, unknown> {
  const root = payload as unknown as Record<string, unknown>;
  const extraction = asRecord(root.extraction);
  if (!extraction || extraction.mode !== 'spreadsheet') return root;

  const evidence = asRecord(extraction.evidence_v1);
  const structuredFields = asRecord(evidence?.structured_fields);
  const compactStructuredFields: Record<string, unknown> = {};
  if (typeof structuredFields?.source_type === 'string') {
    compactStructuredFields.source_type = structuredFields.source_type;
  }
  if (typeof structuredFields?.row_count === 'number') {
    compactStructuredFields.row_count = structuredFields.row_count;
  }
  if (typeof structuredFields?.row_limit_reached === 'boolean') {
    compactStructuredFields.row_limit_reached = structuredFields.row_limit_reached;
  }
  if (structuredFields?.transaction_data_summary != null) {
    compactStructuredFields.transaction_data_summary = structuredFields.transaction_data_summary;
  }
  if (structuredFields?.transaction_data_rollups != null) {
    compactStructuredFields.transaction_data_rollups = structuredFields.transaction_data_rollups;
  }

  const contentLayers = asRecord(extraction.content_layers_v1);
  const spreadsheetLayer = asRecord(contentLayers?.spreadsheet);
  const normalizedTransactionData = asRecord(spreadsheetLayer?.normalized_transaction_data);
  const compactNormalizedTransactionData: Record<string, unknown> = {};
  if (typeof normalizedTransactionData?.source_type === 'string') {
    compactNormalizedTransactionData.source_type = normalizedTransactionData.source_type;
  }
  if (typeof normalizedTransactionData?.row_count === 'number') {
    compactNormalizedTransactionData.row_count = normalizedTransactionData.row_count;
  }
  if (typeof normalizedTransactionData?.row_limit_reached === 'boolean') {
    compactNormalizedTransactionData.row_limit_reached = normalizedTransactionData.row_limit_reached;
  }
  if (normalizedTransactionData?.summary != null) {
    compactNormalizedTransactionData.summary = normalizedTransactionData.summary;
  }
  if (normalizedTransactionData?.rollups != null) {
    compactNormalizedTransactionData.rollups = normalizedTransactionData.rollups;
  }

  const compactPayload: Record<string, unknown> = {
    ...root,
    extraction: {
      ...extraction,
      evidence_v1: evidence
        ? {
            ...evidence,
            structured_fields: compactStructuredFields,
          }
        : extraction.evidence_v1,
      content_layers_v1: contentLayers
        ? {
            ...contentLayers,
            spreadsheet: spreadsheetLayer
              ? {
                  normalized_transaction_data: compactNormalizedTransactionData,
                }
              : contentLayers.spreadsheet,
          }
        : extraction.content_layers_v1,
    },
  };

  return compactPayload;
}

async function markFailed(
  jobId: string,
  documentId: string,
  errorMessage: string,
): Promise<void> {
  const normalizedErrorMessage = sanitizeProcessingErrorMessage(errorMessage);
  console.error('[documents/process] failure path start', {
    jobId,
    documentId,
    errorMessage: normalizedErrorMessage,
  });
  await updateJobStatus({ jobId, status: 'failed', errorMessage: normalizedErrorMessage });
  await setDocumentStatus({
    documentId,
    status: 'failed',
    processingError: normalizedErrorMessage,
    processedAt: null,
  });
  console.error('[documents/process] failure path persisted', {
    jobId,
    documentId,
    errorMessage: normalizedErrorMessage,
  });
}

async function markExtractedFailure(
  jobId: string,
  documentId: string,
  errorMessage: string,
  resultExtractionId?: string | null,
): Promise<void> {
  const normalizedErrorMessage = sanitizeProcessingErrorMessage(errorMessage);
  console.error('[documents/process] failure path start', {
    jobId,
    documentId,
    errorMessage: normalizedErrorMessage,
    resultExtractionId: resultExtractionId ?? null,
    terminalStatus: 'extracted',
  });
  await updateJobStatus({
    jobId,
    status: 'failed',
    completedAt: new Date().toISOString(),
    errorMessage: normalizedErrorMessage,
    resultExtractionId: resultExtractionId ?? null,
  });
  await setDocumentStatus({
    documentId,
    status: 'extracted',
    processingError: normalizedErrorMessage,
    processedAt: null,
  });
  console.error('[documents/process] failure path persisted', {
    jobId,
    documentId,
    errorMessage: normalizedErrorMessage,
    resultExtractionId: resultExtractionId ?? null,
    terminalStatus: 'extracted',
  });
}

async function markCompletedFailure(
  jobId: string,
  documentId: string,
  errorMessage: string,
  resultExtractionId?: string | null,
): Promise<void> {
  const normalizedErrorMessage = sanitizeProcessingErrorMessage(errorMessage);
  const completedAt = new Date().toISOString();
  console.error('[documents/process] failure path start', {
    jobId,
    documentId,
    errorMessage: normalizedErrorMessage,
    resultExtractionId: resultExtractionId ?? null,
    terminalStatus: 'failed',
  });
  await updateJobStatus({
    jobId,
    status: 'failed',
    completedAt,
    errorMessage: normalizedErrorMessage,
    resultExtractionId: resultExtractionId ?? null,
  });
  await setDocumentStatus({
    documentId,
    status: 'failed',
    processingError: normalizedErrorMessage,
    processedAt: completedAt,
  });
  console.error('[documents/process] failure path persisted', {
    jobId,
    documentId,
    errorMessage: normalizedErrorMessage,
    resultExtractionId: resultExtractionId ?? null,
    terminalStatus: 'failed',
  });
}

export async function processDocument(params: {
  documentId: string;
  organizationId: string;
  analysisMode: string;
  triggeredBy: JobTrigger;
  registerBackgroundTask?: (task: Promise<unknown>) => void;
  processingPurpose?: 'standard' | 'recovery_reprocess';
  /** Granted by admitDocumentProcessing before this call; the job records it. */
  admissionId: string;
}): Promise<ProcessDocumentResult> {
  const admin = getSupabaseAdmin();
  if (!admin) return { success: false, error: 'Server not configured' };

  const job = await createAnalysisJob({
    documentId: params.documentId,
    organizationId: params.organizationId,
    analysisMode: params.analysisMode,
    triggeredBy: params.triggeredBy,
    admissionId: params.admissionId,
  });
  if (!job) return { success: false, error: 'Failed to create analysis job' };

  try {
    // ── 1. Load document row (include domain for deterministic engine) ───────
    const { data: docRow, error: docError } = await admin
      .from('documents')
      .select('id, title, name, document_type, domain, status, storage_path, organization_id, project_id')
      .eq('id', params.documentId)
      .eq('organization_id', params.organizationId)
      .single();

    if (docError || !docRow) {
      await markFailed(job.id, params.documentId, 'Document not found');
      return { success: false, error: 'Document not found', jobId: job.id };
    }

    const storagePath = docRow.storage_path as string | null;
    const documentType = (docRow.document_type as string | null) ?? null;
    const projectId = (docRow.project_id as string | null) ?? null;
    const canonicalPersistenceRequired = isContractInvoicePrimaryDocumentType(documentType);
    if (!storagePath) {
      await markFailed(job.id, params.documentId, 'storage_path missing');
      return { success: false, error: 'Storage path missing', jobId: job.id };
    }

    // ── 2. Mark processing ───────────────────────────────────────────────────
    await updateJobStatus({ jobId: job.id, status: 'running', startedAt: new Date().toISOString() });
    console.log('[documents/process] document status set to processing', {
      documentId: params.documentId,
      jobId: job.id,
    });
    await setDocumentStatus({
      documentId: params.documentId,
      status: 'processing',
      clearProcessingError: true,
      processedAt: null,
    });

    // ── 3. Download file ─────────────────────────────────────────────────────
    const extractionShadowObservedAt = new Date().toISOString();
    const storageVersionBeforeDownload = await captureStorageObjectVersion(
      admin,
      BUCKET,
      storagePath,
    );
    const { data: fileData, error: downloadError } = await admin.storage
      .from(BUCKET)
      .download(storagePath);

    if (downloadError || !fileData) {
      await markFailed(job.id, params.documentId, 'Unable to download file from storage');
      return { success: false, error: 'Unable to download file', jobId: job.id };
    }

    const bytes = await fileData.arrayBuffer();
    const fileName = (docRow.name as string) ?? storagePath.split('/').pop() ?? 'file';
    const mimeType = (fileData as Blob & { type?: string }).type ?? null;
    const pageGuidance = await loadExtractionPageGuidance(admin, params.documentId);
    const metadata = {
      id: docRow.id as string,
      title: (docRow.title as string | null) ?? null,
      name: (docRow.name as string) ?? fileName,
      document_type: (docRow.document_type as string | null) ?? null,
      storage_path: storagePath,
      ...pageGuidance,
    };

    const storageVersionAfterDownload = await captureStorageObjectVersion(
      admin,
      BUCKET,
      storagePath,
    );
    const processingIdentity = await persistUploadedSourceArtifactIdentity({
      admin,
      organizationId: params.organizationId,
      sourceDocumentId: params.documentId,
      sourceBytes: bytes,
      storageBucket: BUCKET,
      storagePath,
      storageObjectVersion: storageVersionBeforeDownload === storageVersionAfterDownload
        ? storageVersionBeforeDownload
        : null,
      mediaType: mimeType,
      identityOrigin: 'processing',
    });

    // ── 4. Extract text and fields ───────────────────────────────────────────
    const recoverySelections = processingIdentity.status === 'persisted'
      ? await loadConfirmedRecoverySelections({
          organizationId: params.organizationId,
          sourceDocumentId: params.documentId,
          sourceArtifactId: processingIdentity.sourceArtifactId,
        })
      : null;
    const hasConfirmedRecovery = hasConfirmedRecoverySelections(recoverySelections);
    if (params.processingPurpose === 'recovery_reprocess' && !hasConfirmedRecovery) {
      await markFailed(job.id, params.documentId, 'No effective recovery confirmation was available');
      return {
        success: false,
        error: 'No effective recovery confirmation was available',
        jobId: job.id,
      };
    }
    // Server-derived from the request's purpose, not from whether confirmations
    // exist. Gating on their existence would be wrong in both directions: an
    // ordinary reprocess of a document that once had a recovery confirmed would
    // silently lose enrichment, and -- worse -- proposals are generated from the
    // spines that are STILL withheld, so confirming one of a page's abstentions
    // would permanently stop Forgewing ever proposing for the rest of them.
    //
    // The browser can only ever send 'recovery_reprocess', which removes
    // capability; there is no value it can send that adds any.
    const providerWorkAllowed = params.processingPurpose !== 'recovery_reprocess';
    const customerHeaderMappings = processingIdentity.status === 'persisted' && metadata.document_type
      ? await loadActiveCustomerHeaderMappings({ organizationId: params.organizationId, documentType: metadata.document_type }, admin)
      : null;
    const payload = (await extractDocument(
      metadata,
      bytes,
      mimeType,
      fileName,
      processingIdentity.status === 'persisted'
        ? {
            sourceArtifactId: processingIdentity.sourceArtifactId,
            sourceDocumentId: params.documentId,
          }
        : null,
      // Human-confirmed recovery selections, resolved once, server-side, from
      // exact accepted or modified reviews. Empty unless a human authorized a
      // re-entry, so ordinary processing is unchanged.
      processingIdentity.status === 'persisted' ? recoverySelections : null,
      customerHeaderMappings,
    )) as ExtractionPayload & { ai_enrichment?: unknown };

    if (providerWorkAllowed) {
      const complianceShadowTask = scheduleExtractionComplianceShadow({
        admin,
        organizationId: params.organizationId,
        sourceDocumentId: params.documentId,
        sourceBytes: bytes,
        storageBucket: BUCKET,
        storagePath,
        storageVersionBeforeDownload,
        mediaType: mimeType,
        legacyExtractionPayload: payload as unknown as Record<string, unknown>,
        locatedObservations: getLocatedOcrObservations(payload),
        step3InterpretationBridge: buildStep3SemanticInterpretation,
        observedAt: extractionShadowObservedAt,
        analysisJobId: job.id,
        analysisMode: params.analysisMode,
      });
      if (params.registerBackgroundTask) {
        params.registerBackgroundTask(complianceShadowTask);
      } else {
        void complianceShadowTask;
      }
    }

    if (providerWorkAllowed && params.analysisMode === 'ai_enriched') {
      const aiResult = await runAiEnrichment({
        organizationId: params.organizationId,
        documentMetadata: {
          id: metadata.id,
          title: metadata.title,
          name: metadata.name,
          document_type: metadata.document_type,
        },
        extractedText: payload.extraction?.text_preview ?? null,
        heuristicFields: (payload.fields ?? {}) as Record<string, unknown>,
      });
      payload.ai_enrichment = aiResult;

      await persistAiEnrichmentDecisions({
        supabase: admin,
        organizationId: params.organizationId,
        documentId: params.documentId,
        jobId: job.id,
        enrichment: { ...aiResult, confidence_note: aiResult.confidence_note ?? null },
      });
    }

    const extractionDebug =
      process.env.EIGHTFORGE_PDF_EXTRACT_DEBUG === '1' ||
      process.env.EIGHTFORGE_OCR_DEBUG === '1' ||
      process.env.EIGHTFORGE_EVIDENCE_DEBUG === '1';
    if (extractionDebug) {
      const extraction = (payload.extraction ?? {}) as Record<string, unknown>;
      const evidence = (extraction.evidence_v1 ?? {}) as Record<string, unknown>;
      const contentLayers = (extraction.content_layers_v1 ?? {}) as Record<string, unknown>;
      const pdfLayers = (contentLayers.pdf ?? {}) as Record<string, unknown>;
      const pageText =
        Array.isArray(evidence.page_text) ? evidence.page_text as Array<Record<string, unknown>> : [];
      const pdfText = (pdfLayers.text ?? {}) as Record<string, unknown>;
      const pdfTables = (pdfLayers.tables ?? {}) as Record<string, unknown>;
      const pdfForms = (pdfLayers.forms ?? {}) as Record<string, unknown>;
      console.log('[processDocument][extraction-ready]', {
        documentId: params.documentId,
        organizationId: params.organizationId,
        projectId: (docRow.project_id as string | null) ?? null,
        extraction_mode: extraction.mode ?? null,
        text_preview_length:
          typeof extraction.text_preview === 'string' ? extraction.text_preview.length : 0,
        evidence_page_count: pageText.length,
        pdf_text_page_count: Array.isArray(pdfText.pages) ? pdfText.pages.length : 0,
        pdf_table_count: Array.isArray(pdfTables.tables) ? pdfTables.tables.length : 0,
        pdf_form_count: Array.isArray(pdfForms.fields) ? pdfForms.fields.length : 0,
      });
    }

    // ── 5. Persist raw extraction row (non-spreadsheet docs only) ───────────
    const isSpreadsheetTransactionDataDocument =
      payload.extraction?.mode === 'spreadsheet' &&
      (documentType ?? '').toLowerCase().includes('transaction_data');
    let inserted: ProcessDocumentResult['extraction'] | undefined;

    if (isSpreadsheetTransactionDataDocument) {
      console.log('[documents/process] skipped document_extractions insert for spreadsheet', {
        documentId: params.documentId,
        jobId: job.id,
        documentType,
        extractionMode: payload.extraction?.mode ?? null,
      });
    } else {
      const payloadForInsert = compactSpreadsheetExtractionPayloadForInsert(payload);
      console.log('[documents/process] document_extractions publication start', {
        documentId: params.documentId,
        jobId: job.id,
        extractionMode: payload.extraction?.mode ?? null,
        payloadBytesBefore: jsonByteLength(payload),
        payloadBytesAfter: jsonByteLength(payloadForInsert),
      });
      try {
        const published = await withStageTimeout(
          publishProcessedBlobExtraction(admin, {
            documentId: params.documentId,
            organizationId: params.organizationId,
            data: payloadForInsert,
            // The existing writer normalized the full payload (step 6).
            legacyFactPayload: payload as unknown as Record<string, unknown>,
            verifiedSource: processingIdentity.status === 'persisted' ? {
              sourceArtifactId: processingIdentity.sourceArtifactId,
              sourceSha256: processingIdentity.sourceSha256,
              storageObjectVersion: processingIdentity.storageObjectVersion,
            } : null,
            unverifiedSource: processingIdentity.status === 'persisted' ? undefined : {
              code: processingIdentity.failure.code,
              safeMessage: processingIdentity.failure.safeMessage,
            },
            requestId: job.id,
          }),
          'document_extractions publication',
        );
        inserted = published.extraction as ProcessDocumentResult['extraction'];
        if (published.mode === 'shadow') {
          console.log('[documents/process] shadow-only: existing extraction write, A2 diagnostics recorded', {
            documentId: params.documentId,
            jobId: job.id,
            factsReplaced: published.factsReplaced,
            shadowGenerationId: published.shadowGenerationId,
            shadowStatus: published.shadowStatus,
          });
        } else {
          console.log('[documents/process] normalized facts bound to published authority', {
            documentId: params.documentId,
            jobId: job.id,
            authorityVersion: published.authorityVersion,
            preferredExtractionId: published.preferredExtractionId,
            normalizationGenerationId: published.normalization?.generationId ?? null,
          });
        }
      } catch (insertError) {
        // Includes NormalizationBindingFailure: the blob committed but its facts
        // did not bind, so the job must not report extraction as complete.
        const message = insertError instanceof Error ? insertError.message : 'Extraction publication failed';
        if (extractionDebug) {
          console.error('[processDocument][extraction-persist-failed]', {
            documentId: params.documentId,
            organizationId: params.organizationId,
            projectId: (docRow.project_id as string | null) ?? null,
            message,
          });
        }
        await markFailed(job.id, params.documentId, message);
        return { success: false, error: 'Failed to persist extraction', jobId: job.id };
      }
      console.log('[documents/process] document_extractions publication complete', {
        documentId: params.documentId,
        jobId: job.id,
        extractionId: inserted?.id ?? null,
      });
    }

    // ── 6. Normalized fact rows ───────────────────────────────────────────────
    // Bound inside step 5's A1 publication (A2): facts are derived from the
    // A1-preferred blob and promoted atomically at the published authority
    // version, or the job failed above. A spreadsheet transaction-data document
    // publishes no blob, so it has no A1 source to bind facts to; its
    // transaction rows are persisted by canonical intelligence below.
    // While shadow-only, the existing production behavior is kept: the full
    // payload is still normalized into the document's facts even though no
    // blob is written for it.
    // As before Gate 3, a failed fact write here is logged, not fatal.
    if (isSpreadsheetTransactionDataDocument) {
      try {
        const shadowFacts = await replaceShadowLegacyFacts(admin, {
          documentId: params.documentId,
          organizationId: params.organizationId,
          legacyFactPayload: payload as unknown as Record<string, unknown>,
        });
        console.log(shadowFacts === null
          ? '[documents/process] normalized facts not applicable without a blob source'
          : '[documents/process] shadow-only: existing fact replacement for spreadsheet', {
          documentId: params.documentId,
          jobId: job.id,
          factsReplaced: shadowFacts,
        });
      } catch (factError) {
        console.error('[documents/process] shadow-only fact replacement failed', {
          documentId: params.documentId,
          jobId: job.id,
          message: factError instanceof Error ? factError.message : String(factError),
        });
      }
    }

    // ── 7. Mark extracted — extraction is complete, decisioning starts next ──
    await setDocumentStatus({ documentId: params.documentId, status: 'extracted' });

    let canonicalResult: Awaited<ReturnType<typeof generateAndPersistCanonicalIntelligence>> | null = null;
    let canonicalPersistenceError: string | null = null;

    console.log('[processDocument] canonical persistence start', {
      documentId: params.documentId,
      organizationId: params.organizationId,
      projectId,
      documentType,
      extractionMode: payload.extraction?.mode ?? null,
    });

    try {
      canonicalResult = await withStageTimeout(
        generateAndPersistCanonicalIntelligence({
          admin,
          documentId: params.documentId,
          organizationId: params.organizationId,
          projectId,
          extractionData: payload as unknown as Record<string, unknown>,
          extractionSource: processingIdentity.status === 'persisted' ? processingIdentity : null,
          providerWorkAllowed,
        }),
        'generateAndPersistCanonicalIntelligence',
        CANONICAL_PERSISTENCE_TIMEOUT_MS,
      );

      console.log('[processDocument] canonical persistence complete', {
        documentId: params.documentId,
        organizationId: params.organizationId,
        projectId,
        documentType,
        extractionMode: payload.extraction?.mode ?? null,
        handled: canonicalResult.handled,
        family: canonicalResult.family,
        executionTracePersisted: canonicalResult.execution_trace_persisted,
      });
    } catch (canonicalErr) {
      canonicalPersistenceError =
        canonicalErr instanceof Error ? canonicalErr.message : String(canonicalErr);
      console.error('[processDocument] canonical intelligence persistence failed', {
        documentId: params.documentId,
        organizationId: params.organizationId,
        projectId,
        documentType,
        extractionMode: payload.extraction?.mode ?? null,
        error: canonicalPersistenceError,
      });
    }

    const canonicalPersistenceHealthy =
      canonicalResult?.handled === true &&
      canonicalResult.execution_trace_persisted === true;
    const spreadsheetCanonicalPersistenceHealthy =
      canonicalResult?.handled === true &&
      canonicalResult.execution_trace_persisted === true &&
      canonicalResult.transaction_data_persisted === true &&
      canonicalResult.canonical_persistence_error == null;

    if (canonicalPersistenceRequired && !canonicalPersistenceHealthy) {
      const errorMessage =
        canonicalPersistenceError ??
        canonicalResult?.canonical_persistence_error ??
        (canonicalResult?.handled !== true
          ? `Canonical intelligence did not complete for ${documentType ?? 'document'} ${params.documentId}.`
          : `Canonical intelligence trace did not persist for ${documentType ?? 'document'} ${params.documentId}.`);

      console.error('[processDocument] blocking decisioned status after canonical persistence failure', {
        documentId: params.documentId,
        organizationId: params.organizationId,
        projectId,
        documentType,
        extractionMode: payload.extraction?.mode ?? null,
        handled: canonicalResult?.handled ?? false,
        family: canonicalResult?.family ?? null,
        executionTracePersisted: canonicalResult?.execution_trace_persisted ?? false,
      });

      await markExtractedFailure(
        job.id,
        params.documentId,
        errorMessage,
        inserted?.id ?? null,
      );

      return {
        success: false,
        extraction: inserted,
        jobId: job.id,
        processing_status: 'extracted',
        error: errorMessage,
      };
    }

    if (isSpreadsheetTransactionDataDocument && !spreadsheetCanonicalPersistenceHealthy) {
      const errorMessage =
        canonicalPersistenceError ??
        canonicalResult?.canonical_persistence_error ??
        (canonicalResult?.transaction_data_persisted !== true
          ? `Transaction data persistence did not complete for ${documentType ?? 'document'} ${params.documentId}.`
          : canonicalResult?.handled !== true
            ? `Canonical intelligence did not complete for ${documentType ?? 'document'} ${params.documentId}.`
            : `Canonical intelligence trace did not persist for ${documentType ?? 'document'} ${params.documentId}.`);

      console.error('[processDocument] blocking decisioned status after spreadsheet canonical persistence failure', {
        documentId: params.documentId,
        organizationId: params.organizationId,
        projectId,
        documentType,
        extractionMode: payload.extraction?.mode ?? null,
        handled: canonicalResult?.handled ?? false,
        family: canonicalResult?.family ?? null,
        executionTracePersisted: canonicalResult?.execution_trace_persisted ?? false,
        transactionDataPersisted: canonicalResult?.transaction_data_persisted ?? null,
      });

      await markCompletedFailure(
        job.id,
        params.documentId,
        errorMessage,
        inserted?.id ?? null,
      );

      return {
        success: false,
        extraction: inserted,
        jobId: job.id,
        processing_status: 'failed',
        error: errorMessage,
      };
    }

    if (isSpreadsheetTransactionDataDocument && projectId) {
      // A2-S2 is a default-off evidence publication beside the existing writer.
      // Its outcome cannot claim contribution, reconciliation, or a new document status.
      try {
        await publishSpreadsheetGenerationFromProcessing({
          admin,
          organizationId: params.organizationId,
          projectId,
          documentId: params.documentId,
          storageBucket: BUCKET,
          storagePath,
          storageVersionBeforeDownload,
          storageVersionAfterDownload,
          sourceBytes: bytes,
          processingIdentity,
          processingAttemptId: job.id,
          extractionPayload: payload as unknown as Record<string, unknown>,
        });
      } catch (publicationError) {
        console.error('[processDocument] source-bound spreadsheet generation unavailable', {
          documentId: params.documentId,
          jobId: job.id,
          error: publicationError instanceof Error ? publicationError.message : String(publicationError),
        });
      }
    }

    if (canonicalResult?.handled) {
      // ── 7b. Project-context rerun targeting (supported families only) ───────
      // MVP: rerun only when we have a project_id and a recognized document_type.
      // This is synchronous, deterministic, and reuses the canonical persistence path.
      const changedDocType = documentType;
      if (changedDocType && projectId) {
        try {
          // Current pipeline only has coarse triggers (upload/manual/system). For MVP, treat
          // successful processing as an "uploaded/updated" context-change event.
          const targetTypes = getProjectRerunStoredDocTypes({
            changedDocumentType: changedDocType,
            trigger: 'document_uploaded',
          });

          if (targetTypes.length > 0) {
            const { data: siblings } = await admin
              .from('documents')
              .select('id, document_type')
              .eq('organization_id', params.organizationId)
              .eq('project_id', projectId)
              .in('document_type', targetTypes)
              .neq('id', params.documentId);

            for (const s of siblings ?? []) {
              const siblingId = (s as { id: string }).id;
              // A rerun rewrites the sibling's own extraction snapshot, so it
              // needs its own admission; while held it is skipped.
              const siblingAdmission = await admitDocumentProcessing(admin, {
                entryPoint: 'project_rerun',
                organizationId: params.organizationId,
                documentId: siblingId,
              });
              if (siblingAdmission.status !== 'admitted') {
                console.warn('[processDocument] project rerun not admitted', {
                  documentId: params.documentId,
                  siblingId,
                  admission: siblingAdmission,
                });
                continue;
              }
              let siblingOutcome: 'completed' | 'failed' = 'failed';
              try {
                await runWithDocumentProcessingAdmission(siblingAdmission.admissionId, async () => {
                  await generateAndPersistCanonicalIntelligence({
                    admin,
                    documentId: siblingId,
                    organizationId: params.organizationId,
                    projectId,
                    providerWorkAllowed,
                  });
                  if (documentProcessingFenceRefusals().length === 0) siblingOutcome = 'completed';
                });
              } finally {
                await closeDocumentProcessingAdmission(admin, siblingAdmission.admissionId, siblingOutcome);
              }
            }
          }
        } catch {
          // Best-effort: never fail the main document pipeline on rerun issues.
        }
      }

      try {
        await logActivityEvent({
          organization_id: params.organizationId,
          project_id: projectId,
          entity_type: 'document',
          entity_id: params.documentId,
          event_type: 'updated',
          changed_by: null,
          new_value: {
            action: 'pipeline_processing_canonical_intelligence',
            document_id: params.documentId,
            project_id: projectId,
            family: canonicalResult.family,
            decisions_created: canonicalResult.decisions_created,
            decisions_updated: canonicalResult.decisions_updated,
            decisions_preserved: canonicalResult.decisions_preserved,
            tasks_created: canonicalResult.tasks_created,
            tasks_updated: canonicalResult.tasks_updated,
            tasks_preserved: canonicalResult.tasks_preserved,
            validation_refresh_requested: Boolean(projectId),
          },
        });
      } catch {
        // Activity logging is best-effort â€” never fail the pipeline
      }

      // A run whose protected writes the database refused is not a success.
      assertNoDocumentProcessingFenceRefusal();
      await updateJobStatus({
        jobId: job.id,
        status: 'completed',
        completedAt: new Date().toISOString(),
        resultExtractionId: inserted?.id ?? null,
      });
      console.log('[documents/process] final status update start', {
        documentId: params.documentId,
        jobId: job.id,
        status: 'decisioned',
      });
      await setDocumentStatus({
        documentId: params.documentId,
        status: 'decisioned',
        clearProcessingError: true,
        processedAt: new Date().toISOString(),
      });
      console.log('[documents/process] final status update complete', {
        documentId: params.documentId,
        jobId: job.id,
        status: 'decisioned',
      });
      if (projectId) {
        // Fire-and-forget so project validation never blocks document processing.
        void triggerProjectValidation(projectId, 'document_processed');
      }

      return {
        success: true,
        extraction: inserted,
        jobId: job.id,
        processing_status: 'decisioned',
      };
    }

    // ── 8. Run deterministic rule engine (if domain + document_type are set) ─
    console.log('[processDocument] continuing after canonical persistence', {
      documentId: params.documentId,
      organizationId: params.organizationId,
      handled: canonicalResult?.handled ?? false,
    });

    const domain = (docRow.domain as string | null) ?? null;

    if (domain && documentType) {
      try {
        const { matched, facts } = await evaluateDocument({
          documentId: params.documentId,
          organizationId: params.organizationId,
          domain,
          documentType,
        });

        if (matched.length > 0) {
          const deterministicResult = await createDecisionsFromRules({
            documentId: params.documentId,
            organizationId: params.organizationId,
            projectId,
            matchedResults: matched,
            facts,
          });

          // Create workflow tasks for newly detected decisions
          let tasksCreated = 0;
          if (deterministicResult.decisions.length > 0) {
            const taskResult = await createTasksFromDecisions({
              organizationId: params.organizationId,
              projectId,
              decisions: deterministicResult.decisions,
            });
            tasksCreated = taskResult?.created ?? 0;
          }

          // Audit trail — one activity event per processing run (best-effort)
          try {
            await logActivityEvent({
              organization_id: params.organizationId,
              project_id: projectId,
              entity_type: 'document',
              entity_id: params.documentId,
              event_type: 'updated',
              changed_by: null,
              new_value: {
                action: 'pipeline_processing',
                document_id: params.documentId,
                project_id: projectId,
                domain,
                document_type: documentType,
                rules_matched: matched.length,
                decisions_created: deterministicResult.created,
                decisions_updated: deterministicResult.updated,
                tasks_created: tasksCreated,
                validation_refresh_requested: Boolean(projectId),
              },
            });
          } catch {
            // Activity logging is best-effort — never fail the pipeline
          }

          console.log('[processDocument] deterministic engine:', {
            rulesMatched: matched.length,
            decisionsCreated: deterministicResult.created,
            decisionsUpdated: deterministicResult.updated,
            tasksCreated,
          });
        }
      } catch (ruleErr) {
        // Rule engine failure is non-fatal — log and continue to heuristic fallback
        console.error('[processDocument] deterministic engine error (non-fatal):', ruleErr);
      }
    }

    // ── 9. Heuristic decision engine (runs for all documents as supplement) ──
    const heuristicDecisions = await generateAndPersistDecisions({
      admin,
      documentId: params.documentId,
      organizationId: params.organizationId,
      projectId,
      documentType,
      extraction: payload as unknown as {
        fields: Record<string, unknown>;
        extraction?: { mode: string; text_preview: string | null };
        ai_enrichment?: Record<string, unknown>;
      },
    });

    // ── 10. Orchestrate workflows for heuristic decisions ────────────────────
    await orchestrateWorkflows({
      admin,
      documentId: params.documentId,
      organizationId: params.organizationId,
      projectId,
      decisions: heuristicDecisions,
    });

    // ── 11. Finalize ─────────────────────────────────────────────────────────
    assertNoDocumentProcessingFenceRefusal();
    await updateJobStatus({
      jobId: job.id,
      status: 'completed',
      completedAt: new Date().toISOString(),
      resultExtractionId: inserted?.id ?? null,
    });
    console.log('[documents/process] final status update start', {
      documentId: params.documentId,
      jobId: job.id,
      status: 'decisioned',
    });
    await setDocumentStatus({
      documentId: params.documentId,
      status: 'decisioned',
      clearProcessingError: true,
      processedAt: new Date().toISOString(),
    });
    console.log('[documents/process] final status update complete', {
      documentId: params.documentId,
      jobId: job.id,
      status: 'decisioned',
    });
    if (projectId) {
      // Fire-and-forget so project validation never blocks document processing.
      void triggerProjectValidation(projectId, 'document_processed');
    }

    return {
      success: true,
      extraction: inserted,
      jobId: job.id,
      processing_status: 'decisioned',
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Processing failed';
    console.error('[documents/process] failure path start', {
      documentId: params.documentId,
      jobId: job.id,
      error: message,
    });
    await markFailed(job.id, params.documentId, message);
    return { success: false, error: message, jobId: job.id };
  }
}
