// app/api/jobs/process/[jobId]/route.ts
// Processes a single document analysis job: download, extract, optional AI enrich, persist.
// Auth required: only the organization that owns the job can trigger processing.

import { after, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { getActorContext } from '@/lib/server/getActorContext';
import {
  claimQueuedJob,
  getJob,
  updateJobStatus,
  setDocumentStatus,
} from '@/lib/server/analysisJobService';
import { extractDocument } from '@/lib/server/documentExtraction';
import { loadActiveCustomerHeaderMappings } from '@/lib/server/customerHeaderMappingLifecycle';
import { loadConfirmedRecoverySelections } from '@/lib/server/effectiveRecoveryConfirmations';
import { runAiEnrichment } from '@/lib/server/documentAiEnrichment';
import { persistAiEnrichmentDecisions } from '@/lib/server/aiDecisionPersistence';
import { runDecisionEngine } from '@/lib/server/heuristicDecisionEngine';
import { deterministicDecisionsOnly } from '@/lib/pipeline/decisionEngine';
import { persistDecisions, documentDecisionsToPersisted } from '@/lib/server/decisionPersistence';
import { runWorkflowEngine } from '@/lib/server/legacyWorkflowEngine';
import { createWorkflowTasksFromDecisions } from '@/lib/server/workflowTasks';
import { triggerProjectValidation } from '@/lib/validator/triggerProjectValidation';
import type { ExtractionPayload } from '@/lib/server/documentExtraction';
import {
  captureStorageObjectVersion,
  scheduleExtractionComplianceShadow,
} from '@/lib/extraction/persistence/complianceShadow';
import { getLocatedOcrObservations } from '@/lib/extraction/ocrObservationSidecar';
import { buildStep3SemanticInterpretation } from '@/lib/interpretation/step3ShadowBridge';
import { persistUploadedSourceArtifactIdentity } from '@/lib/extraction/persistence/sourceArtifactIdentity';
import { loadExtractionPageGuidance } from '@/lib/contracts/contractUploadGuidance';
import { preserveUnboundExtractionCandidate, publishNewBlobExtraction } from '@/lib/server/blobExtractionPublication';
import {
  admitDocumentProcessing,
  closeDocumentProcessingAdmission,
  documentProcessingRefusalResponse,
} from '@/lib/server/documentProcessingHold';
import { runWithDocumentProcessingAdmission } from '@/lib/server/documentProcessingAdmissionContext';

const BUCKET = process.env.NEXT_PUBLIC_SUPABASE_DOCS_BUCKET || 'documents';

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

async function markJobFailed(jobId: string, documentId: string, errorMessage: string): Promise<void> {
  await updateJobStatus({
    jobId,
    status: 'failed',
    errorMessage,
  });
  await setDocumentStatus({ documentId, status: 'failed' });
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ jobId: string }> }
) {
  const actorResult = await getActorContext(req);
  if (!actorResult.ok) {
    return NextResponse.json({ error: actorResult.error }, { status: actorResult.status });
  }
  const { organizationId: actorOrgId } = actorResult.actor;

  let jobId: string | null = null;
  let job: Awaited<ReturnType<typeof getJob>> = null;
  let admissionId: string | null = null;
  let admissionOutcome: 'completed' | 'failed' = 'failed';
  try {
    const resolved = await params;
    jobId = resolved.jobId ?? null;
    if (!jobId) {
      return jsonError('Job not found', 404);
    }

    job = await getJob(jobId);
    if (!job) {
      return jsonError('Job not found', 404);
    }
    if (job.status !== 'queued') {
      return NextResponse.json(
        { error: 'Job is not in queued state' },
        { status: 409 }
      );
    }

    if (job.organization_id !== actorOrgId) {
      return jsonError('Forbidden', 403);
    }

    const admin = getSupabaseAdmin();
    if (!admin) {
      return jsonError('Server not configured', 503);
    }

    // Processing hold: decided by the database before this dispatch touches
    // the job or the document. A refused dispatch leaves the job queued.
    const admission = await admitDocumentProcessing(admin, {
      entryPoint: 'job_process',
      organizationId: job.organization_id,
      documentId: job.document_id,
      jobId,
    });
    if (admission.status !== 'admitted') {
      return documentProcessingRefusalResponse(admission);
    }
    admissionId = admission.admissionId;

    const { data: docRow, error: docError } = await admin
      .from('documents')
      .select('id, title, name, document_type, status, storage_path, organization_id, project_id')
      .eq('id', job.document_id)
      .single();

    if (docError || !docRow) {
      await markJobFailed(jobId, job.document_id, 'Document not found');
      return jsonError('Document not found', 404);
    }

    const storagePath = docRow.storage_path;
    if (!storagePath || typeof storagePath !== 'string') {
      await markJobFailed(jobId, job.document_id, 'storage_path missing');
      return jsonError('storage_path missing', 400);
    }

    let claimed: boolean;
    try {
      claimed = await claimQueuedJob({
        jobId,
        attemptCount: job.attempt_count ?? 0,
        startedAt: new Date().toISOString(),
        claimAdmissionId: admission.admissionId,
      });
    } catch (claimError) {
      // The claim outcome is unknown, so another dispatch may own the job:
      // never mark it failed from here.
      console.error('[jobs/process] job claim error:', claimError);
      return jsonError('Job could not be claimed. Please try again.', 503);
    }
    if (!claimed) {
      // Another dispatch claimed this job first; it owns the job's outcome.
      return NextResponse.json(
        { error: 'Job is not in queued state' },
        { status: 409 }
      );
    }
    await setDocumentStatus({ documentId: job.document_id, status: 'processing' });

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
      await markJobFailed(jobId, job.document_id, 'Unable to download file from storage');
      await setDocumentStatus({ documentId: job.document_id, status: 'failed' });
      return jsonError('Unable to download file from storage', 502);
    }

    const bytes = await fileData.arrayBuffer();
    const fileName = docRow.name ?? storagePath.split('/').pop() ?? 'file';
    const mimeType = (fileData as Blob & { type?: string }).type ?? null;
    const pageGuidance = await loadExtractionPageGuidance(admin, job.document_id);
    const metadata = {
      id: docRow.id,
      title: docRow.title ?? null,
      name: docRow.name ?? fileName,
      document_type: docRow.document_type ?? null,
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
      organizationId: job.organization_id,
      sourceDocumentId: job.document_id,
      sourceBytes: bytes,
      storageBucket: BUCKET,
      storagePath,
      storageObjectVersion: storageVersionBeforeDownload === storageVersionAfterDownload
        ? storageVersionBeforeDownload
        : null,
      mediaType: mimeType,
      identityOrigin: 'processing',
    });

    const recoverySelections = processingIdentity.status === 'persisted'
      ? await loadConfirmedRecoverySelections({
          organizationId: job.organization_id,
          sourceDocumentId: job.document_id,
          sourceArtifactId: processingIdentity.sourceArtifactId,
        })
      : null;
    const customerHeaderMappings = processingIdentity.status === 'persisted' && metadata.document_type
      ? await loadActiveCustomerHeaderMappings({ organizationId: job.organization_id, documentType: metadata.document_type }, admin)
      : null;
    const payload = (await extractDocument(
      metadata,
      bytes,
      mimeType,
      fileName,
      processingIdentity.status === 'persisted'
        ? {
            sourceArtifactId: processingIdentity.sourceArtifactId,
            sourceDocumentId: job.document_id,
          }
        : null,
      // Human-confirmed recovery selections, resolved once, server-side, from
      // exact accepted or modified reviews. Empty unless a human authorized a
      // re-entry, so ordinary processing is unchanged.
      processingIdentity.status === 'persisted' ? recoverySelections : null,
      customerHeaderMappings,
    )) as ExtractionPayload & { ai_enrichment?: unknown };

    after(scheduleExtractionComplianceShadow({
      admin,
      organizationId: job.organization_id,
      sourceDocumentId: job.document_id,
      sourceBytes: bytes,
      storageBucket: BUCKET,
      storagePath,
      storageVersionBeforeDownload,
      mediaType: mimeType,
      legacyExtractionPayload: payload as unknown as Record<string, unknown>,
      locatedObservations: getLocatedOcrObservations(payload),
      step3InterpretationBridge: buildStep3SemanticInterpretation,
      observedAt: extractionShadowObservedAt,
      analysisJobId: jobId,
      analysisMode: job.analysis_mode,
    }));

    if (job.analysis_mode === 'ai_enriched') {
      const aiResult = await runAiEnrichment({
        organizationId: job.organization_id,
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

      const aiDecisionResult = await persistAiEnrichmentDecisions({
        supabase: admin,
        organizationId: job.organization_id,
        documentId: job.document_id,
        jobId,
        enrichment: {
          ...aiResult,
          confidence_note: aiResult.confidence_note ?? null,
        },
      });
      console.log('AI decision persistence result', aiDecisionResult);
    }

    let inserted: { id: string; data: Record<string, unknown> | null; created_at: string | null };
    if (!job || !jobId) throw new Error('Claimed job identity unavailable');
    const publicationJob = job;
    const publicationJobId = jobId;
    try {
      if (processingIdentity.status !== 'persisted') {
        await runWithDocumentProcessingAdmission(admission.admissionId, async () =>
          preserveUnboundExtractionCandidate(admin, {
            organizationId: publicationJob.organization_id,
            documentId: publicationJob.document_id,
            requestId: publicationJobId,
            data: payload as unknown as Record<string, unknown>,
            reason: processingIdentity.failure.code,
          }));
        throw new Error(`Extraction source identity is unavailable: ${processingIdentity.failure.safeMessage}`);
      }
      const published = await runWithDocumentProcessingAdmission(admission.admissionId, async () => publishNewBlobExtraction(admin, {
        documentId: publicationJob.document_id,
        organizationId: publicationJob.organization_id,
        data: payload as unknown as Record<string, unknown>,
        verifiedSource: {
          sourceArtifactId: processingIdentity.sourceArtifactId,
          sourceSha256: processingIdentity.sourceSha256,
          storageObjectVersion: processingIdentity.storageObjectVersion,
        },
        requestId: publicationJobId,
      }));
      inserted = published.extraction;
    } catch (insertError) {
      await markJobFailed(jobId, job.document_id,
        insertError instanceof Error ? insertError.message : 'Extraction publication failed');
      return jsonError('Analysis failed. Please try again.', 500);
    }

    try {
      const decisions = deterministicDecisionsOnly(await runDecisionEngine({
        documentId: job.document_id,
        organizationId: job.organization_id,
        extraction: payload as unknown as {
          fields: Record<string, unknown>;
          extraction?: { mode: string; text_preview: string | null };
          ai_enrichment?: Record<string, unknown>;
        },
      }));

      if (decisions.length) {
        const toPersist = documentDecisionsToPersisted(decisions, {
          document_type: docRow.document_type ?? null,
        });
        await persistDecisions(admin, {
          organization_id: job.organization_id,
          document_id: job.document_id,
          decisions: toPersist,
          source: 'system',
        });

        try {
          const { data: openDecisions } = await admin
            .from('decisions')
            .select('id, decision_type, severity, status, title, summary')
            .eq('organization_id', job.organization_id)
            .eq('document_id', job.document_id)
            .eq('status', 'open');
          if (openDecisions?.length) {
            await createWorkflowTasksFromDecisions(
              admin,
              job.organization_id,
              job.document_id,
              openDecisions
            );
          }
        } catch (workflowErr) {
          console.error('[jobs/process] workflow tasks from decisions:', workflowErr);
        }
      }

      try {
        await runWorkflowEngine({
          documentId: job.document_id,
          organizationId: job.organization_id,
          decisions: decisions.map((d) => ({
            decision_type: d.decision_type,
            decision_value: d.decision_value,
          })),
        });
      } catch (e) {
        console.error('[jobs/process] workflow engine error:', e);
      }
    } catch (e) {
      console.error('[jobs/process] decision engine error:', e);
    }

    await updateJobStatus({
      jobId,
      status: 'completed',
      completedAt: new Date().toISOString(),
      resultExtractionId: inserted?.id ?? null,
    });
    await setDocumentStatus({ documentId: job.document_id, status: 'decisioned' });
    if (typeof docRow.project_id === 'string' && docRow.project_id.length > 0) {
      // Fire-and-forget so project validation never blocks document processing.
      void triggerProjectValidation(docRow.project_id, 'document_processed');
    }

    admissionOutcome = 'completed';
    return NextResponse.json({
      success: true,
      extraction: inserted,
      jobId,
    });
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);

    if (job?.document_id) {
      await setDocumentStatus({ documentId: job.document_id, status: 'failed' });
    }
    if (jobId) {
      await updateJobStatus({
        jobId,
        status: 'failed',
        errorMessage,
      });
    }

    return NextResponse.json({ error: 'Job processing failed' }, { status: 500 });
  } finally {
    if (admissionId) {
      await closeDocumentProcessingAdmission(getSupabaseAdmin(), admissionId, admissionOutcome);
    }
  }
}
