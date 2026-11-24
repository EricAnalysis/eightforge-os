import { NextRequest, NextResponse } from 'next/server';
import { resolveActiveExtractionFacts, type ActiveExtractionFactRow } from '@/lib/extraction/activeFactConflicts';
import { canonicalEffectiveFactKey } from '@/lib/effectiveFacts';
import {
  isDocumentFactOverrideActionType,
  mapDocumentFactOverrideRow,
  validateCorrectionValue,
  type DocumentFactOverrideRow,
} from '@/lib/documentFactOverrides';
import { buildDocumentOverrideActivityInput } from '@/lib/documentFactActivity';
import { logActivityEvent } from '@/lib/server/activity/logActivityEvent';
import { enforceRequiredActivityEvent } from '@/lib/server/activity/requiredActivityEvent';
import { getActorContext } from '@/lib/server/getActorContext';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { requestFactOverrideRevalidation } from '@/lib/validator/revalidationRequests';

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

function extractionValue(row: Record<string, unknown> | null): unknown {
  if (!row) return null;
  return row.field_value_text
    ?? row.field_value_number
    ?? row.field_value_date
    ?? row.field_value_boolean
    ?? null;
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
  if (!fieldKey) {
    return jsonError('fieldKey is required', 400);
  }

  if (!('valueJson' in body) || body.valueJson === undefined || body.valueJson === null) {
    return jsonError('valueJson is required', 400);
  }

  const actionType = body.actionType;
  if (!isDocumentFactOverrideActionType(actionType)) {
    return jsonError('actionType must be add or correct', 400);
  }

  // A-05: a governed field's correction must carry a value valid for that
  // field, checked before any write.
  const valueCheck = validateCorrectionValue(fieldKey, body.valueJson);
  if (!valueCheck.ok) return jsonError(valueCheck.error, 400);

  const rawValue =
    typeof body.rawValue === 'string' && body.rawValue.trim().length > 0
      ? body.rawValue.trim()
      : null;
  const reason =
    typeof body.reason === 'string' && body.reason.trim().length > 0
      ? body.reason.trim()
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

  const { data: activeOverrides, error: activeOverridesError } = await admin
    .from('document_fact_overrides')
    .select('id, field_key, value_json, raw_value, action_type, reason')
    .eq('organization_id', organizationId)
    .eq('document_id', documentId)
    .eq('field_key', fieldKey)
    .eq('is_active', true)
    .order('created_at', { ascending: false });

  if (activeOverridesError) return jsonError(activeOverridesError.message, 500);

  const supersedesOverrideId =
    (activeOverrides as Array<Pick<DocumentFactOverrideRow, 'id' | 'field_key' | 'value_json' | 'raw_value' | 'action_type' | 'reason'>> | null)?.[0]?.id ?? null;
  const previousOverride =
    (activeOverrides as Array<Pick<DocumentFactOverrideRow, 'id' | 'field_key' | 'value_json' | 'raw_value' | 'action_type' | 'reason'>> | null)?.[0] ?? null;
  const { data: machineExtractions, error: machineExtractionsError } = await admin
    .from('document_extractions')
    .select('id, document_id, source, field_key, field_value_text, field_value_number, field_value_date, field_value_boolean, confidence, page_number')
    .eq('organization_id', organizationId)
    .eq('document_id', documentId)
    .not('field_key', 'is', null)
    .eq('status', 'active');
  if (machineExtractionsError) return jsonError(machineExtractionsError.message, 500);
  if ((machineExtractions?.length ?? 0) >= 1000) return jsonError('Complete machine observation history is required before recording a review.', 409);
  const machineRows = ((machineExtractions ?? []) as ActiveExtractionFactRow[])
    .filter(row => canonicalEffectiveFactKey(row.field_key) === canonicalEffectiveFactKey(fieldKey));
  const machineResolution = resolveActiveExtractionFacts(machineRows);
  const machineExtraction = machineResolution.conflicts.length > 0
    ? null : machineRows[0] ?? null;

  // A-05: replacement never leaves the field without its active assertion.
  // One active row per (org, document, field) is a unique index, so the old
  // row is deactivated first; if the replacement or its required audit event
  // then fails, this request's own row is removed and the rows it deactivated
  // are reactivated by id. Compensation, not one transaction (an RPC would be
  // a schema change). Superseded rows are never deleted.
  const deactivatedOverrideIds = ((activeOverrides ?? []) as Array<{ id: string }>).map((row) => row.id);
  const restorePrevious = async (insertedId: string | null): Promise<{ error: { message: string } | null }> => {
    if (insertedId) {
      const { error } = await admin
        .from('document_fact_overrides')
        .delete()
        .eq('id', insertedId)
        .eq('organization_id', organizationId);
      if (error) return { error: { message: error.message } };
    }
    if (deactivatedOverrideIds.length === 0) return { error: null };
    const { error } = await admin
      .from('document_fact_overrides')
      .update({ is_active: true })
      .eq('organization_id', organizationId)
      .in('id', deactivatedOverrideIds);
    return { error: error ? { message: error.message } : null };
  };

  if (deactivatedOverrideIds.length > 0) {
    const { error: deactivateError } = await admin
      .from('document_fact_overrides')
      .update({ is_active: false })
      .eq('organization_id', organizationId)
      .in('id', deactivatedOverrideIds)
      .eq('is_active', true);

    if (deactivateError) return jsonError(deactivateError.message, 500);
  }

  const { data: inserted, error: insertError } = await admin
    .from('document_fact_overrides')
    .insert({
      organization_id: organizationId,
      document_id: documentId,
      field_key: fieldKey,
      value_json: body.valueJson,
      raw_value: rawValue,
      action_type: actionType,
      reason,
      created_by: actorId,
      is_active: true,
      supersedes_override_id: supersedesOverrideId,
    })
    .select(
      'id, organization_id, document_id, field_key, value_json, raw_value, action_type, reason, created_by, created_at, is_active, supersedes_override_id',
    )
    .single();

  if (insertError) {
    const restored = await restorePrevious(null);
    if (restored.error) {
      return jsonError(`Correction was not saved and the previous correction could not be restored: ${restored.error.message}`, 500);
    }
    return jsonError(insertError.message, 500);
  }

  const projectId =
    document && typeof document.project_id === 'string'
      ? document.project_id
      : null;
  if (projectId) {
    const activityResult = await logActivityEvent(
      buildDocumentOverrideActivityInput({
        organizationId,
        actorId,
        projectId,
        document: {
          id: documentId,
          title: document.title,
          name: document.name,
        },
        previousOverride,
        insertedOverride: {
          id: inserted.id,
          field_key: inserted.field_key,
          value_json: inserted.value_json,
          raw_value: inserted.raw_value,
          action_type: inserted.action_type,
          reason: inserted.reason,
          supersedes_override_id: inserted.supersedes_override_id,
        },
        originalMachineValue: machineResolution.conflicts.length > 0
          ? { value: null, extraction_conflict: machineResolution.conflicts[0], source_label: 'document_extractions', field_key: fieldKey }
          : machineExtraction
          ? {
              value: extractionValue(machineExtraction as Record<string, unknown>),
              confidence:
                typeof machineExtraction.confidence === 'number'
                  ? machineExtraction.confidence
                  : null,
              page:
                typeof machineExtraction.page_number === 'number'
                  ? machineExtraction.page_number
                  : null,
              source_label: 'document_extractions',
              field_key: fieldKey,
            }
          : null,
      }),
    );

    if (!activityResult.ok) {
      console.error('[document-fact-override] failed to log activity event', {
        documentId,
        projectId,
        fieldKey,
        error: activityResult.error,
      });
    }
    // A-05: a correction stands only with its audit event.
    const requiredAudit = await enforceRequiredActivityEvent({
      activityResult,
      rollback: () => restorePrevious(inserted.id),
      auditFailureMessage: 'Correction was not saved because its audit event could not be retained',
      rollbackFailurePrefix: 'Correction audit failed and rollback failed',
    });
    if (!requiredAudit.ok) return jsonError(requiredAudit.error, requiredAudit.status);
  }

  if (projectId) {
    // Fire-and-forget so validation never blocks fact override saves.
    void requestFactOverrideRevalidation({
      projectId,
      actorId,
      factId: inserted.id,
    });
  }

  return NextResponse.json({
    ok: true,
    override: mapDocumentFactOverrideRow(inserted as DocumentFactOverrideRow),
  });
}
