import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';

import {
  investigationExistingValue, investigationFieldValueType, isSupportedInvestigationFieldKey,
  verifyDocumentInvestigation,
  type DocumentInvestigationResult,
} from '@/lib/documentInvestigation';
import { resolveForgewingModel } from '@/lib/forgewing/runtime/modelConfig';
import { getClaudeClient } from '@/lib/server/ai/claudeClient';
import { classifyProviderFailure, providerTransportErrorCode } from '@/lib/server/ai/providerFailure';
import { CLAUDE_REQUEST_OPTIONS } from '@/lib/server/ai/claudeRequestOptions';
import { readDocumentInvestigationSource, type InvestigationSource } from '@/lib/server/documentInvestigationRead';
import { extractionInvestigationActivation, resolveForgewingWorkflowEligibility, reserveForgewingProviderCall } from '@/lib/server/forgewingGates';
import { recordForgewingProviderCallObservation } from '@/lib/server/forgewingProviderTelemetry';
import { getActorContext } from '@/lib/server/getActorContext';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { loadCurrentSourceIdentityByDocumentId } from '@/lib/server/currentSourceIdentity';

export const runtime = 'nodejs';

import {
  buildDocumentInvestigationRequestBody,
  DOCUMENT_INVESTIGATION_CONTRACT_VERSION as CONTRACT_VERSION,
  DOCUMENT_INVESTIGATION_SYSTEM_PROMPT as SYSTEM_PROMPT,
} from '@/lib/server/documentInvestigationRequest';
import { claudeResponseIncompleteness } from '@/lib/server/ai/claudeResponseCompleteness';

// Hosting limit for one AI request under the 180 s ForgeWing ceiling.
export const maxDuration = 300;

function unavailable(fieldKey: string, reason: string, source?: InvestigationSource): DocumentInvestigationResult {
  return {
    status: 'UNAVAILABLE_OR_INCOMPLETE', fieldKey, candidates: [], explanation: reason,
    recommendedAction: source?.heldCorrectionReasons.length ? 'review_reapproval' : 'continue_manual_review',
    coverage: { inspectedPages: [], limitations: source
      ? `${reason} Page text available for ${source.coverage.suppliedPages.length} of ${source.coverage.totalPages ?? 'unknown'} physical pages${source.coverage.limited ? '; coverage is bounded' : ''}.`
      : reason },
    sourceSha256: source?.sourceSha256 ?? '', sourceArtifactId: source?.sourceArtifactId ?? null,
    sourceIsCurrent: Boolean(source),
  };
}

function response(result: DocumentInvestigationResult) {
  return NextResponse.json({ result }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest, { params }: {
  params: Promise<{ id: string; documentId: string }>;
}) {
  const actor = await getActorContext(req);
  if (!actor.ok) return NextResponse.json({ error: actor.error }, { status: actor.status });
  const { id: projectId, documentId } = await params;
  const body = await req.json().catch(() => null);
  const fieldKey = body && typeof body === 'object' ? (body as { fieldKey?: unknown }).fieldKey : null;
  if (!isSupportedInvestigationFieldKey(fieldKey)) {
    return NextResponse.json({ error: 'Unsupported investigation field.' }, { status: 400 });
  }
  const admin = getSupabaseAdmin();
  if (!admin) return response(unavailable(fieldKey, 'The document service is unavailable. Use manual review.'));
  const read = await readDocumentInvestigationSource(admin, {
    organizationId: actor.actor.organizationId, projectId, documentId, fieldKey,
  });
  if (read.status === 'not_found') return NextResponse.json({ error: 'Document not found in this project.' }, { status: 404 });
  if (read.status !== 'ok') return response(unavailable(fieldKey, read.reason));
  const source = read.source;
  if (extractionInvestigationActivation() !== 'enabled') {
    return response(unavailable(fieldKey,
      'ForgeWing source investigation is not independently qualified yet. Review the source and use the manual correction workflow.', source));
  }
  const eligibility = await resolveForgewingWorkflowEligibility(admin, {
    organizationId: actor.actor.organizationId, workflow: 'extraction_investigation', contentClasses: ['text_excerpts'],
  });
  if (!eligibility.eligible) {
    return response(unavailable(fieldKey,
      'ForgeWing source investigation is not qualified for provider use yet. Review the cited source pages and use the manual correction workflow.', source));
  }
  const model = resolveForgewingModel(process.env, 'extraction_investigation');
  if (!model.qualified || !process.env.ANTHROPIC_API_KEY?.trim()) {
    return response(unavailable(fieldKey, 'The investigation model is unavailable. Use manual review.', source));
  }
  const scope = {
    projectId, documentId, fieldKey, sourceSha256: source.sourceSha256,
    sourceArtifactId: source.sourceArtifactId, sourceIsCurrent: true,
    valueType: investigationFieldValueType(fieldKey), machineValue: source.machineValue,
    effectiveCorrection: source.effectiveCorrection, pages: source.pages,
  } as const;
  const context = {
    contractVersion: CONTRACT_VERSION, projectId, documentId, fieldKey,
    sourceSha256: source.sourceSha256, sourceArtifactId: source.sourceArtifactId,
    valueType: scope.valueType, machineValue: source.machineValue,
    machineEvidenceVerdict: source.machineEvidenceVerdict,
    machineWithholdingReason: source.machineWithholdingReason,
    effectiveCorrection: source.effectiveCorrection,
    existingValue: investigationExistingValue(scope),
    heldCorrectionReasons: source.heldCorrectionReasons, diagnostics: source.diagnostics,
    coverage: source.coverage,
    pages: source.pages,
  };
  const requestDigestSha256 = createHash('sha256')
    .update(JSON.stringify([CONTRACT_VERSION, model.model, SYSTEM_PROMPT, context])).digest('hex');
  const reservation = await reserveForgewingProviderCall(admin, {
    organizationId: actor.actor.organizationId, requestDigestSha256,
    reservedBy: actor.actor.actorId, dailyCap: eligibility.dailyCap, workflow: 'extraction_investigation',
    model: model.model,
  });
  if (reservation.status !== 'reserved') {
    return response(unavailable(fieldKey, reservation.status === 'budget_exhausted'
      ? 'The daily investigation limit has been reached. Use manual review.'
      : 'The investigation budget could not be reserved. Use manual review.', source));
  }
  const started = performance.now();
  try {
    const requestBody = buildDocumentInvestigationRequestBody(model.model, context);
    // SDK 0.78 typings predate provider-supported between_tools. The same
    // narrow wire-shape cast is used by the existing qualified v4 clients.
    const message = await getClaudeClient().messages.create(requestBody as never,
      { ...CLAUDE_REQUEST_OPTIONS.budgeted });
    const raw = message.content.filter((entry) => entry.type === 'text').map((entry) => entry.text).join('\n');
    // The shared completeness rule: a truncated, refused, unfinished, unmetered
    // or empty response is never parsed or verified.
    const parsed = claudeResponseIncompleteness(message, raw) !== null
      ? null : JSON.parse(raw) as unknown;
    const verified = parsed === null || message.model !== model.model
      ? { ok: false as const, reason: 'provider_incomplete_or_model_mismatch' }
      : verifyDocumentInvestigation(parsed, scope);
    await recordForgewingProviderCallObservation(admin, {
      workflow: 'extraction_investigation', organizationId: actor.actor.organizationId,
      reservationId: reservation.reservationId, requestDigestSha256, model: model.model,
      returnedModel: message.model, providerRequestId: (message as { _request_id?: string })._request_id,
      outcome: verified.ok ? 'succeeded' : message.stop_reason === 'max_tokens' ? 'output_truncated' : 'output_invalid',
      stopReason: message.stop_reason, inputTokens: message.usage?.input_tokens,
      outputTokens: message.usage?.output_tokens, latencyMs: performance.now() - started,
    });
    if (!verified.ok) {
      return response(unavailable(fieldKey, 'ForgeWing could not verify the suggested evidence. Use manual review.', source));
    }
    const current = await loadCurrentSourceIdentityByDocumentId(admin, actor.actor.organizationId, [documentId]);
    if (current?.get(documentId)?.sha256 !== source.sourceSha256
      || current.get(documentId)?.artifactId !== source.sourceArtifactId) {
      return response({ ...unavailable(fieldKey,
        'The document source changed during investigation. Reopen the current source before correcting it.', source),
      sourceIsCurrent: false, recommendedAction: 'review_source' });
    }
    const result = verified.investigation.result;
    const boundedLimit = source.coverage.limited
      ? `Only ${source.coverage.suppliedPages.length} page excerpts were supplied; some page text or pages were outside the investigation limit.`
      : null;
    return response({ ...result, coverage: {
      ...result.coverage,
      limitations: [result.coverage.limitations, boundedLimit].filter(Boolean).join(' ') || null,
    } });
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      console.warn('[forgewing] provider_call_failed', { workflow: 'extraction_investigation',
        outcome: classifyProviderFailure(error), code: providerTransportErrorCode(error) });
    }
    await recordForgewingProviderCallObservation(admin, {
      workflow: 'extraction_investigation', organizationId: actor.actor.organizationId,
      reservationId: reservation.reservationId, requestDigestSha256, model: model.model,
      outcome: error instanceof SyntaxError ? 'output_invalid' : classifyProviderFailure(error),
      latencyMs: performance.now() - started,
    });
    return response(unavailable(fieldKey, 'The investigation could not be completed. Use manual review.', source));
  }
}
