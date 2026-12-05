// app/api/documents/process/route.ts
// Unified POST endpoint that triggers the full document processing pipeline.
// Org is taken only from authenticated actor context; body orgId is ignored.

import { after, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { getActorContext } from '@/lib/server/getActorContext';
import { processDocument } from '@/lib/pipeline/processDocument';
import {
  admitDocumentProcessing,
  closeDocumentProcessingAdmission,
  documentProcessingRefusalResponse,
} from '@/lib/server/documentProcessingHold';
import { runWithDocumentProcessingAdmission } from '@/lib/server/documentProcessingAdmissionContext';

// Hosting limit for one AI request under the 180 s ForgeWing ceiling.
export const maxDuration = 300;

function jsonError(
  message: string,
  code: string,
  status: number,
  extra?: Record<string, unknown>,
) {
  return NextResponse.json(
    { success: false, code, message, ...extra },
    { status },
  );
}

export async function POST(req: Request) {
  try {
    console.log('[documents/process] reprocess request received');
    const actorResult = await getActorContext(req);
    if (!actorResult.ok) {
      return NextResponse.json(
        { success: false, code: 'UNAUTHORIZED', message: actorResult.error },
        { status: actorResult.status },
      );
    }
    const organizationId = actorResult.actor.organizationId;

    const body = await req.json().catch(() => null);
    const documentId = body?.documentId;
    const processingPurpose = body?.processingPurpose;

    if (!documentId || typeof documentId !== 'string') {
      return jsonError('documentId is required', 'MISSING_DOCUMENT_ID', 400);
    }
    if (processingPurpose !== undefined && processingPurpose !== 'recovery_reprocess') {
      return jsonError('processingPurpose is invalid', 'INVALID_PROCESSING_PURPOSE', 400);
    }

    const admin = getSupabaseAdmin();
    if (!admin) {
      return jsonError('Server not configured', 'SERVER_NOT_CONFIGURED', 503);
    }

    console.log('[documents/process] resolving org', {
      documentId,
      organizationId,
    });

    // --- Verify document exists under the resolved org ---
    const { data: docCheck, error: docCheckError } = await admin
      .from('documents')
      .select('id')
      .eq('id', documentId)
      .eq('organization_id', organizationId)
      .maybeSingle();

    console.log('[documents/process] document lookup', {
      documentId,
      organizationId,
      found: !!docCheck,
      error: docCheckError?.message ?? null,
    });

    if (!docCheck) {
      return jsonError('Document not found', 'DOCUMENT_NOT_FOUND', 404, {
        documentId,
        organizationId,
      });
    }

    // --- Fetch org analysis mode ---
    const { data: orgRow } = await admin
      .from('organizations')
      .select('analysis_mode')
      .eq('id', organizationId)
      .maybeSingle();

    const analysisMode = (orgRow?.analysis_mode as string) ?? 'deterministic';
    if (analysisMode === 'disabled') {
      return jsonError(
        'Document analysis is disabled for this organization',
        'ANALYSIS_DISABLED',
        422,
      );
    }

    // --- Processing hold: admission is decided by the database, before the
    // pipeline creates a job row or writes anything. Refusal touches nothing.
    const admission = await admitDocumentProcessing(admin, {
      entryPoint: 'documents_process',
      organizationId,
      documentId,
    });
    if (admission.status !== 'admitted') {
      console.warn('[documents/process] not admitted', { documentId, admission });
      return documentProcessingRefusalResponse(admission);
    }

    console.log('[documents/process] starting pipeline', {
      documentId,
      organizationId,
      analysisMode,
      admissionId: admission.admissionId,
    });

    let result: Awaited<ReturnType<typeof processDocument>> | null = null;
    try {
      // Everything the pipeline starts, after() tasks and abandoned stages
      // included, writes under this admission; the database fences it.
      result = await runWithDocumentProcessingAdmission(admission.admissionId, () => processDocument({
        documentId,
        organizationId,
        analysisMode,
        triggeredBy: 'manual',
        registerBackgroundTask: (task) => after(task),
        admissionId: admission.admissionId,
        ...(processingPurpose === 'recovery_reprocess' ? { processingPurpose } : {}),
      }));
    } finally {
      await closeDocumentProcessingAdmission(
        admin,
        admission.admissionId,
        result?.success ? 'completed' : 'failed',
      );
    }

    console.log('[documents/process] pipeline result', {
      documentId,
      success: result.success,
      jobId: result.jobId ?? null,
      extractionId: result.extraction?.id ?? null,
      error: result.error ?? null,
    });

    if (!result.success) {
      return NextResponse.json(
        { success: false, code: 'PROCESSING_FAILED', message: result.error, jobId: result.jobId },
        { status: 500 },
      );
    }

    return NextResponse.json({ ...result, success: true });
  } catch (err) {
    console.error('[documents/process] unhandled error:', err);
    return jsonError('Processing failed', 'INTERNAL_ERROR', 500);
  }
}
