import { xrefRelatedDocumentFact } from '@/lib/intelligence/groundingRefs';
import type { NormalizedNodeDocument, SkillExecutionOutput } from '@/lib/pipeline/types';
import { classifyContractualAuthority } from '@/lib/contracts/instrumentAuthority';
import { makeDecision, makeTask, primaryActionOnDocument } from '@/lib/skills/shared';

export const CORRESPONDENCE_REVIEW_DECISION_ID = 'contract:correspondence_amendment_review';
export const CORRESPONDENCE_REVIEW_TASK_ID = 'task:correspondence_amendment_review';
export const CORRESPONDENCE_GAP_CATEGORY = 'correspondence_amendment_unconfirmed';

/**
 * V1-13: correspondence that proposes a contract change is a human decision,
 * never a ceiling or rate change, on every route a document takes. Shared by
 * the contract skill and the decision node (for a correspondence document no
 * family skill reads), so an ordinary upload is never a gap with zero
 * decisions.
 *
 * The decision cites what the source says: the page evidence that carries the
 * proposing sentence, the exact observation and character range
 * (`email_observations_v1:obs-1:sig-2@120-260`), the sections it names and the
 * amounts as stated. It names the contract it would affect when exactly one
 * related contract-family document can carry contractual authority
 * (affectedContract), and cites that contract's ceiling fact for comparison.
 * Nothing here establishes authority: the operator attaches the executed
 * amendment or records a decision.
 */
/**
 * The contract a correspondence document would change, for orientation only:
 * the one related contract-family document that is a binding base contract
 * (lib/contracts/instrumentAuthority.ts), not an amendment, change order, MOU
 * or correspondence. Several, or none, name nothing; the operator decides.
 */
function affectedContract(related: readonly NormalizedNodeDocument[]): NormalizedNodeDocument | null {
  // The base contract a change would modify: binding and not itself a
  // dependent instrument (amendment, change order, MOU).
  const bases = related.filter((document) => {
    if (document.family !== 'contract') return false;
    const authority = classifyContractualAuthority({
      title: document.document_title, name: document.document_name, document_type: document.document_type,
    });
    return authority.binding && !authority.dependent;
  });
  return bases.length === 1 ? bases[0]! : null;
}

export function correspondenceAmendmentReview(
  primaryDocument: NormalizedNodeDocument,
  relatedDocuments: NormalizedNodeDocument[],
): Pick<SkillExecutionOutput, 'decisions' | 'actions'> {
  const gap = primaryDocument.gaps.find((entry) => entry.category === CORRESPONDENCE_GAP_CATEGORY);
  if (!gap) return { decisions: [], actions: [] };
  const affected = affectedContract(relatedDocuments);
  const page = gap.page ?? null;
  const evidence = (primaryDocument.evidence ?? [])
    .filter((entry) => page == null || entry.location?.page === page)
    .slice(0, 3);
  const missing = ['No executed amendment corresponds to the change this message proposes.'];
  if (evidence.length === 0) missing.push('The page text carrying the proposing sentence is not available as evidence.');
  if (!affected) missing.push('No single contract in the project could be identified as the one this message would change.');
  const decision = makeDecision({
    id: CORRESPONDENCE_REVIEW_DECISION_ID,
    family: 'risk',
    severity: 'warning',
    title: 'Correspondence proposes a contract change',
    detail: gap.message,
    reason:
      'Rule contract_correspondence_amendment_review: correspondence governs nothing; the contract ceiling and rates require an executed instrument with verified applicability. Record the review decision if the instrument is still missing.',
    confidence: 0.5,
    fact_refs: [],
    evidence_objects: evidence,
    extra_source_refs: [
      ...(gap.evidence_refs ?? []),
      ...(affected ? [xrefRelatedDocumentFact(affected.document_id, 'contract_ceiling')] : []),
    ],
    missing_source_context: missing,
    rule_id: 'contract_correspondence_amendment_review',
    field_key: 'contract_ceiling',
    observed_value: gap.nearby_text ?? null,
    expected_location: affected
      ? `${gap.section ? `${gap.section} of ` : 'governing terms of '}${affected.document_title ?? affected.document_name}`
      : gap.section ? `${gap.section} of the contract this message refers to` : 'the contract this message refers to',
    reconciliation_scope: 'cross_document',
    primary_action: primaryActionOnDocument(primaryDocument, {
      id: 'action:correspondence_amendment_review',
      type: 'confirm',
      target_object_type: 'contract',
      description: 'Compare the message with the contract section it changes, then attach the executed amendment or record the decision.',
      expected_outcome: 'The reviewer identifies the executed amendment or records the unresolved proposal.',
    }),
  });
  return {
    decisions: [decision],
    actions: [makeTask({
      id: CORRESPONDENCE_REVIEW_TASK_ID,
      title: 'Review a contract change proposed by correspondence',
      priority: 'high',
      verb: 'confirm',
      entity_type: 'contract',
      flow_type: 'validation',
      expected_outcome: 'Executed amendment identified or unresolved proposal recorded.',
      source_decision_ids: [CORRESPONDENCE_REVIEW_DECISION_ID],
    })],
  };
}
