import { NextRequest, NextResponse } from 'next/server';
import { resolveActiveExtractionFacts, type ActiveExtractionFactRow } from '@/lib/extraction/activeFactConflicts';
import { randomUUID } from 'node:crypto';
import { canonicalEffectiveFactKey, effectiveFactKeyAliases } from '@/lib/effectiveFacts';
import {
  CONTRACT_CEILING_CORRECTION_KEY,
  CONTRACT_CEILING_FIELD_KEYS,
  isContractCeilingFieldKey,
  isDocumentFactOverrideActionType,
  mapDocumentFactOverrideRow,
  validateCorrectionValue,
  type DocumentFactOverrideRow,
} from '@/lib/documentFactOverrides';
import { buildDocumentOverrideActivityInput } from '@/lib/documentFactActivity';
import { readPublishedMachineFactValue } from '@/lib/server/publishedMachineFactValue';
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

  // V1 final closure (Codex B-01): the source SHA-256 the operator reviewed.
  // The database commits only against that source; the current source is
  // never substituted for it.
  const reviewedSourceSha256 = typeof body.reviewedSourceSha256 === 'string' && /^[0-9a-f]{64}$/.test(body.reviewedSourceSha256)
    ? body.reviewedSourceSha256 : null;
  if (!reviewedSourceSha256) {
    return jsonError('reviewedSourceSha256 (the source SHA-256 the value was reviewed on) is required', 400);
  }

  // V1 final closure: `reapprove: true` re-binds the active correction's value
  // to the document's current source (explicit revalidation after a source
  // change); no new value is supplied then.
  const reapprove = body.reapprove === true;
  if (!reapprove && (!('valueJson' in body) || body.valueJson === undefined || body.valueJson === null)) {
    return jsonError('valueJson is required', 400);
  }

  const actionType = body.actionType;
  if (!isDocumentFactOverrideActionType(actionType)) {
    return jsonError('actionType must be add or correct', 400);
  }

  // A-05: a governed field's correction must carry a value valid for that
  // field, checked before any write.
  const valueCheck = reapprove ? { ok: true as const } : validateCorrectionValue(fieldKey, body.valueJson);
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

  // V1 final closure (Audits B and D): the predecessors are every active
  // correction across the field's aliases. The write itself is one database
  // transaction (apply_document_fact_correction): it locks the document, binds
  // the correction to the document's current verified source, refuses a
  // changed predecessor set (a concurrent replacement), and appends the
  // journal with the mutation. Retries with the same requestId are idempotent.
  // V1 operator authority integrity (S1): the contract ceiling is one field
  // under both of its keys. Its predecessors are every active ceiling
  // correction on the document, whichever key they were saved under, so one
  // correction supersedes them all; it is stored under the canonical key.
  const ceilingField = isContractCeilingFieldKey(fieldKey);
  const storedFieldKey = ceilingField ? CONTRACT_CEILING_CORRECTION_KEY : fieldKey;
  const aliasKeys = ceilingField ? [...CONTRACT_CEILING_FIELD_KEYS] : effectiveFactKeyAliases(fieldKey);
  const { data: activeOverrides, error: activeOverridesError } = await admin
    .from('document_fact_overrides')
    .select('id, field_key, value_json, raw_value, action_type, reason, created_at')
    .eq('organization_id', organizationId)
    .eq('document_id', documentId)
    .in('field_key', aliasKeys)
    .eq('is_active', true)
    .order('created_at', { ascending: false });

  if (activeOverridesError) return jsonError(activeOverridesError.message, 500);

  type ActiveOverride = Pick<DocumentFactOverrideRow, 'id' | 'field_key' | 'value_json' | 'raw_value' | 'action_type' | 'reason'>;
  const activeRows = (activeOverrides ?? []) as ActiveOverride[];
  const previousOverride = activeRows[0] ?? null;
  if (reapprove && !previousOverride) return jsonError('There is no active correction to re-approve', 409);
  // Re-approval carries the prior value onto the current source, so that value
  // must pass the same typed check a new correction does (it may predate A-05).
  if (reapprove) {
    const priorCheck = validateCorrectionValue(fieldKey, previousOverride!.value_json);
    if (!priorCheck.ok) {
      return jsonError(`The active correction cannot be re-approved: ${priorCheck.error}. Submit a corrected value.`, 409);
    }
  }
  const { data: machineExtractions, error: machineExtractionsError } = await admin
    .from('document_extractions')
    .select('id, document_id, source, field_key, field_value_text, field_value_number, field_value_date, field_value_boolean, confidence')
    .eq('organization_id', organizationId)
    .eq('document_id', documentId)
    .not('field_key', 'is', null)
    .eq('status', 'active');
  if (machineExtractionsError) return jsonError(machineExtractionsError.message, 500);
  if ((machineExtractions?.length ?? 0) >= 1000) return jsonError('Complete machine observation history is required before recording a review.', 409);
  const machineRows = ((machineExtractions ?? []) as ActiveExtractionFactRow[])
    .filter(row => ceilingField ? isContractCeilingFieldKey(row.field_key)
      : canonicalEffectiveFactKey(row.field_key) === canonicalEffectiveFactKey(fieldKey));
  const machineResolution = resolveActiveExtractionFacts(machineRows);
  const machineExtraction = machineResolution.conflicts.length > 0
    ? null : machineRows[0] ?? null;
  // F-1: under authoritative extraction the machine's reading of this field is
  // an A2 candidate of the current publication, not a fact row; journal it
  // (with its proof state) instead of recording no machine value.
  const publishedMachine = machineRows.length === 0
    ? await readPublishedMachineFactValue(admin, { documentId, fieldKeys: aliasKeys })
    : null;

  const overrideId = randomUUID();
  const requestId = typeof body.requestId === 'string' && body.requestId.trim().length > 0
    ? body.requestId.trim().slice(0, 200)
    : overrideId;
  const effectiveValue = reapprove ? previousOverride!.value_json : body.valueJson;
  const projectId = typeof document.project_id === 'string' ? document.project_id : null;
  const activity = buildDocumentOverrideActivityInput({
    organizationId,
    actorId,
    projectId: projectId ?? '',
    document: { id: documentId, title: document.title, name: document.name },
    previousOverride,
    insertedOverride: {
      id: overrideId,
      field_key: storedFieldKey,
      value_json: effectiveValue,
      raw_value: reapprove ? previousOverride!.raw_value : rawValue,
      action_type: actionType,
      reason,
      supersedes_override_id: previousOverride?.id ?? null,
    },
    originalMachineValue: machineResolution.conflicts.length > 0
      ? { value: null, extraction_conflict: machineResolution.conflicts[0], source_label: 'document_extractions', field_key: storedFieldKey }
      : machineExtraction
      ? {
          value: extractionValue(machineExtraction as Record<string, unknown>),
          confidence: typeof machineExtraction.confidence === 'number' ? machineExtraction.confidence : null,
          // document_extractions fact rows carry no page (V1 S2: the route
          // selected a column the schema never had, failing every correction).
          page: null,
          source_label: 'document_extractions',
          field_key: storedFieldKey,
        }
      : publishedMachine
      ? { ...publishedMachine, page: null }
      : null,
  });

  const { data: applied, error: applyError } = await admin.rpc('apply_document_fact_correction', {
    p_organization_id: organizationId,
    p_document_id: documentId,
    p_actor_id: actorId,
    p_override_id: overrideId,
    p_request_id: requestId,
    p_field_key: storedFieldKey,
    p_alias_keys: aliasKeys,
    p_value_json: effectiveValue,
    p_raw_value: rawValue,
    p_action_type: actionType,
    p_reason: reason,
    p_reapprove: reapprove,
    p_expected_active_ids: activeRows.map((row) => row.id),
    p_old_value: activity.old_value ?? null,
    p_new_value: activity.new_value ?? null,
    p_reviewed_source_sha256: reviewedSourceSha256,
  });
  if (applyError) {
    const status = applyError.code === '55000' ? 409 : applyError.code === '42501' ? 404 : applyError.code === '22023' ? 400 : 500;
    const message = applyError.code === '55000'
      ? applyError.message.includes('reviewed source changed')
        ? 'The document\'s source changed after this value was reviewed. Reload and review the current source.'
        : (applyError.message.includes('verified source')
        ? 'A correction needs a current verified source document; process the document first.'
        : 'The correction changed concurrently or the request was already used with a different value. Reload and retry.')
      : applyError.message;
    return jsonError(message, status);
  }
  const result = (Array.isArray(applied) ? applied[0] : applied) as {
    override_id: string; replayed: boolean; reviewed_source_sha256: string | null;
    supersedes_override_id: string | null; value_json: unknown; created_at: string;
  } | null;
  if (!result?.override_id) return jsonError('Correction was not recorded', 500);

  if (projectId && !result.replayed) {
    // Revalidation is requested only after the correction and its journal committed.
    void requestFactOverrideRevalidation({
      projectId,
      actorId,
      factId: result.override_id,
    });
  }

  const inserted = {
    id: result.override_id,
    organization_id: organizationId,
    document_id: documentId,
    field_key: storedFieldKey,
    value_json: result.value_json,
    raw_value: reapprove ? previousOverride!.raw_value : rawValue,
    action_type: actionType,
    reason,
    created_by: actorId,
    created_at: result.created_at,
    is_active: true,
    supersedes_override_id: result.supersedes_override_id,
    reviewed_source_sha256: result.reviewed_source_sha256,
  };

  return NextResponse.json({
    ok: true,
    replayed: result.replayed,
    reviewedSourceSha256: result.reviewed_source_sha256,
    override: mapDocumentFactOverrideRow(inserted as DocumentFactOverrideRow),
  });
}
