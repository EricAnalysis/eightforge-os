import { NextRequest, NextResponse } from 'next/server';
import {
  isDocumentFactReviewStatus,
  isDocumentFactReviewsTableUnavailableError,
  mapDocumentFactReviewRow,
  type DocumentFactReviewRow,
} from '@/lib/documentFactReviews';
import { randomUUID } from 'node:crypto';
import { getActorContext } from '@/lib/server/getActorContext';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { requestFactReviewRevalidation } from '@/lib/validator/revalidationRequests';
import type { ValidationTriggerSource } from '@/types/validator';

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

function documentLabel(document: { title?: string | null; name?: string | null }): string {
  return document.title?.trim() || document.name || 'Document';
}

function validationTriggerSourceForReviewStatus(
  reviewStatus: DocumentFactReviewRow['review_status'],
): ValidationTriggerSource {
  switch (reviewStatus) {
    case 'confirmed':
    case 'missing_confirmed':
      return 'review_confirmed';
    case 'needs_followup':
      return 'review_flagged';
    case 'corrected':
      return 'review_corrected';
    default:
      return 'fact_override';
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: documentId } = await params;

  const ctx = await getActorContext(req);
  if (!ctx.ok) return jsonError(ctx.error, ctx.status);
  const { actorId, organizationId } = ctx.actor;

  const admin = getSupabaseAdmin();
  if (!admin) return jsonError('Server not configured', 503);

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return jsonError('Invalid request body', 400);
  }

  const fieldKey =
    typeof body.fieldKey === 'string' && body.fieldKey.trim().length > 0
      ? body.fieldKey.trim()
      : null;
  if (!fieldKey) return jsonError('fieldKey is required', 400);

  // V1 final closure (Codex B-01): the source SHA-256 the operator reviewed.
  // The database commits only against that source; the current source is
  // never substituted for it.
  const reviewedSourceSha256 = typeof body.reviewedSourceSha256 === 'string' && /^[0-9a-f]{64}$/.test(body.reviewedSourceSha256)
    ? body.reviewedSourceSha256 : null;
  if (!reviewedSourceSha256) {
    return jsonError('reviewedSourceSha256 (the source SHA-256 the value was reviewed on) is required', 400);
  }

  const reviewStatus = body.reviewStatus;
  if (!isDocumentFactReviewStatus(reviewStatus)) {
    return jsonError(
      'reviewStatus must be confirmed, corrected, needs_followup, or missing_confirmed',
      400,
    );
  }

  const reviewedValueJson =
    Object.prototype.hasOwnProperty.call(body, 'reviewedValueJson')
      ? body.reviewedValueJson
      : null;
  if (reviewStatus === 'corrected' && reviewedValueJson == null) {
    return jsonError('reviewedValueJson is required when reviewStatus is corrected', 400);
  }

  const notes =
    typeof body.notes === 'string' && body.notes.trim().length > 0
      ? body.notes.trim()
      : null;

  const { data: document, error: documentError } = await admin
    .from('documents')
    .select('id, organization_id, project_id, title, name')
    .eq('id', documentId)
    .maybeSingle();

  if (documentError) return jsonError(documentError.message, 500);
  if (!document || document.organization_id !== organizationId) {
    return jsonError('Document not found', 404);
  }

  const { data: previousReviews, error: previousReviewsError } = await admin
    .from('document_fact_reviews')
    .select('id, field_key, review_status, reviewed_value_json, notes, reviewed_at')
    .eq('organization_id', organizationId)
    .eq('document_id', documentId)
    .eq('field_key', fieldKey)
    .order('reviewed_at', { ascending: false })
    .limit(1);

  if (previousReviewsError) return jsonError(previousReviewsError.message, 500);
  const previousReview =
    (previousReviews as Array<Pick<DocumentFactReviewRow, 'id' | 'field_key' | 'review_status' | 'reviewed_value_json' | 'notes' | 'reviewed_at'>> | null)?.[0]
    ?? null;

  // V1 final closure (Audits B and D): the review is recorded, bound to the
  // document's current verified source and journaled in one transaction
  // (record_document_fact_review); a review recorded concurrently after the
  // one read above is refused, and a retry with the same requestId is
  // idempotent.
  const reviewId = randomUUID();
  const requestId = typeof body.requestId === 'string' && body.requestId.trim().length > 0
    ? body.requestId.trim().slice(0, 200)
    : reviewId;
  const projectId = typeof document.project_id === 'string' ? document.project_id : null;
  const oldValue = previousReview
    ? {
        review_id: previousReview.id,
        field_key: previousReview.field_key,
        review_status: previousReview.review_status,
        previous_status: previousReview.review_status,
        reviewed_value_json: previousReview.reviewed_value_json,
        notes: previousReview.notes,
        reviewed_at: previousReview.reviewed_at,
        document_id: documentId,
        document_title: documentLabel(document),
      }
    : null;
  const newValue = {
    review_id: reviewId,
    field_key: fieldKey,
    review_status: reviewStatus,
    new_status: reviewStatus,
    reviewed_value_json: reviewedValueJson,
    effective_value: reviewedValueJson,
    notes,
    document_id: documentId,
    document_title: documentLabel(document),
    evidence: { document_id: documentId, field_key: fieldKey, source_label: 'fact_ledger_review' },
  };
  const { data: recorded, error: recordError } = await admin.rpc('record_document_fact_review', {
    p_organization_id: organizationId,
    p_document_id: documentId,
    p_actor_id: actorId,
    p_review_id: reviewId,
    p_request_id: requestId,
    p_field_key: fieldKey,
    p_review_status: reviewStatus,
    p_reviewed_value_json: reviewedValueJson,
    p_notes: notes,
    p_expected_latest_review_id: previousReview?.id ?? null,
    p_event_type: reviewStatus === 'corrected' ? 'review_correction_applied' : 'review_recorded',
    p_old_value: oldValue,
    p_new_value: newValue,
    p_reviewed_source_sha256: reviewedSourceSha256,
  });
  if (recordError) {
    if (isDocumentFactReviewsTableUnavailableError(recordError)) {
      return jsonError(
        'Fact reviews are not available yet (table missing or not exposed in PostgREST schema cache). Apply the document_fact_reviews migration and reload the API schema.',
        503,
      );
    }
    const status = recordError.code === '55000' ? 409 : recordError.code === '42501' ? 404 : recordError.code === '22023' ? 400 : 500;
    const message = recordError.code === '55000'
      ? recordError.message.includes('reviewed source changed')
        ? 'The document\'s source changed after this value was reviewed. Reload and review the current source.'
        : (recordError.message.includes('verified source')
        ? 'A review needs a current verified source document; process the document first.'
        : 'The review changed concurrently or the request was already used. Reload and retry.')
      : recordError.message;
    return jsonError(message, status);
  }
  const result = (Array.isArray(recorded) ? recorded[0] : recorded) as {
    review_id: string; replayed: boolean; reviewed_source_sha256: string | null; reviewed_at: string;
  } | null;
  if (!result?.review_id) return jsonError('Review was not recorded', 500);
  const inserted = {
    id: result.review_id,
    organization_id: organizationId,
    document_id: documentId,
    field_key: fieldKey,
    review_status: reviewStatus,
    reviewed_value_json: reviewedValueJson,
    reviewed_by: actorId,
    reviewed_at: result.reviewed_at,
    notes,
    reviewed_source_sha256: result.reviewed_source_sha256,
  };

  if (projectId && !result.replayed) {
    // Revalidation is requested only after the review and its journal committed.
    void requestFactReviewRevalidation({
      projectId,
      actorId,
      triggerSource: validationTriggerSourceForReviewStatus(reviewStatus),
    });
  }

  return NextResponse.json({
    ok: true,
    review: mapDocumentFactReviewRow(inserted as DocumentFactReviewRow),
  });
}
