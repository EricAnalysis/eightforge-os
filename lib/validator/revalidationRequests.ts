import type { TriggerProjectValidationResult } from '@/lib/validator/triggerProjectValidation';
import { retainPrecedenceValidation, triggerProjectValidation } from '@/lib/validator/triggerProjectValidation';
import type { ValidationTriggerSource } from '@/types/validator';
import type { ValidationTriggerEntity } from '@/lib/validator/validationTriggerAttribution';

function triggerEntityOptions(triggerEntity: ValidationTriggerEntity) {
  return { triggerEntity };
}

export async function requestDecisionStatusRevalidation(params: {
  projectId: string | null;
  actorId?: string;
  newStatus: string;
  decisionId: string;
}): Promise<TriggerProjectValidationResult | null> {
  if (!params.projectId) return null;
  if (params.newStatus !== 'resolved' && params.newStatus !== 'dismissed') {
    return null;
  }

  return triggerProjectValidation(
    params.projectId,
    'manual',
    params.actorId,
    triggerEntityOptions({ trigger_entity_type: 'decision', trigger_entity_id: params.decisionId }),
  );
}

export async function requestDecisionFeedbackRevalidation(params: {
  projectId: string | null;
  actorId?: string;
  feedbackType?: 'correct' | 'incorrect' | 'needs_review' | 'override' | null;
}): Promise<TriggerProjectValidationResult | null> {
  if (!params.projectId) return null;

  let triggerSource: ValidationTriggerSource = 'review_confirmed';
  if (params.feedbackType === 'override') {
    triggerSource = 'review_corrected';
  } else if (params.feedbackType === 'incorrect' || params.feedbackType === 'needs_review') {
    triggerSource = 'review_flagged';
  }

  return triggerProjectValidation(params.projectId, triggerSource, params.actorId);
}

/**
 * C-3 (2026-12-01): a correction route answers before its revalidation ends.
 * The request is retained in the request lifecycle (as precedence's already
 * is), so the platform does not drop it once the response is sent. A run that
 * does not start (skipped because another run is in flight, or failed) is
 * logged; the Validator never shows a stale result as current, because it
 * compares the last completed run's inputs revision with the project's
 * (`resolveValidationCurrency`), and the correction already moved that revision.
 */
function retainRevalidationRequest(
  kind: string,
  projectId: string,
  task: Promise<TriggerProjectValidationResult>,
): Promise<TriggerProjectValidationResult> {
  const observed = task.then((result) => {
    if (result.status !== 'triggered') {
      console.warn('[revalidationRequests] revalidation did not start', {
        kind, projectId, status: result.status,
        reason: result.status === 'skipped' ? result.reason : result.error,
      });
    }
    return result;
  });
  retainPrecedenceValidation(observed);
  return observed;
}

export async function requestFactOverrideRevalidation(params: {
  projectId: string | null;
  actorId?: string;
  factId: string;
}): Promise<TriggerProjectValidationResult | null> {
  if (!params.projectId) return null;
  return retainRevalidationRequest('fact_correction', params.projectId, triggerProjectValidation(
    params.projectId,
    'override_applied',
    params.actorId,
    triggerEntityOptions({ trigger_entity_type: 'fact', trigger_entity_id: params.factId }),
  ));
}

/**
 * Project truth review item 7 (2026-12-04): a fact review (confirmed,
 * missing confirmed, needs follow-up, corrected) requests revalidation the
 * same way a correction does: retained in the request lifecycle and logged
 * when it does not start. The review route previously fired it unretained.
 */
export async function requestFactReviewRevalidation(params: {
  projectId: string | null;
  actorId?: string;
  triggerSource: ValidationTriggerSource;
}): Promise<TriggerProjectValidationResult | null> {
  if (!params.projectId) return null;
  return retainRevalidationRequest('fact_review', params.projectId, triggerProjectValidation(
    params.projectId,
    params.triggerSource,
    params.actorId,
  ));
}

export async function requestDocumentPrecedenceRevalidation(params: {
  projectId: string | null;
  actorId?: string;
}): Promise<TriggerProjectValidationResult | null> {
  if (!params.projectId) return null;
  const task = triggerProjectValidation(params.projectId, 'relationship_change', params.actorId, {
    admitPrecedenceRun: true,
  });
  retainPrecedenceValidation(task);
  return task;
}

export async function requestManualRateLinkRevalidation(params: {
  projectId: string | null;
  actorId?: string;
  linkId: string;
}): Promise<TriggerProjectValidationResult | null> {
  if (!params.projectId) return null;
  return retainRevalidationRequest('rate_link', params.projectId, triggerProjectValidation(
    params.projectId,
    'relationship_change',
    params.actorId,
    triggerEntityOptions({
      trigger_entity_type: 'invoice_line_rate_link',
      trigger_entity_id: params.linkId,
    }),
  ));
}
