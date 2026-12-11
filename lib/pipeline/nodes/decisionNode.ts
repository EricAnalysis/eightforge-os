import { buildDocumentQualifiedEvidenceIndex } from '@/lib/extraction/claimEvidence/evidenceIdentity';
import { contractSkill } from '@/lib/skills/contractSkill';
import { CORRESPONDENCE_REVIEW_DECISION_ID, correspondenceAmendmentReview } from '@/lib/skills/correspondenceReview';
import { invoiceSkill } from '@/lib/skills/invoiceSkill';
import { paymentRecommendationSkill } from '@/lib/skills/paymentRecommendationSkill';
import { ticketSkill } from '@/lib/skills/ticketSkill';
import type { AnchoredInvoiceOverride } from '@/lib/invoices/invoiceFactOverrides';
import type {
  DecisionNodeOutput,
  DocumentFamilySkill,
  NormalizeNodeOutput,
  PipelineDecision,
} from '@/lib/pipeline/types';

const SKILLS: Partial<Record<NormalizeNodeOutput['primaryDocument']['family'], DocumentFamilySkill>> = {
  contract: contractSkill,
  invoice: invoiceSkill,
  payment_recommendation: paymentRecommendationSkill,
  ticket: ticketSkill,
};

export function finalizePipelineDecision(decision: PipelineDecision): PipelineDecision {
  const evidence_objects = decision.evidence_objects ?? [];
  const source_refs =
    decision.source_refs && decision.source_refs.length > 0
      ? decision.source_refs
      : evidence_objects.map((evidence) => evidence.id);

  if (decision.reason && decision.reason.trim().length > 0) {
    return { ...decision, source_refs };
  }

  const cite = source_refs.length > 0 ? source_refs.join(', ') : 'none';
  const gaps =
    (decision.missing_source_context ?? []).filter((line) => line.trim().length > 0).join('; ') || 'none';

  if (decision.family === 'confirmed') {
    return {
      ...decision,
      source_refs,
      reason: `${decision.detail} Sources cited: ${cite}.`,
    };
  }

  return {
    ...decision,
    source_refs,
    reason:
      `${decision.detail} Evidence ids: ${cite}. Open gaps: ${gaps}. `
      + `Rule ${decision.rule_id ?? decision.id}; confidence ${Math.round(decision.confidence * 100)}%.`,
  };
}

export function decisionNode(input: NormalizeNodeOutput, invoiceOverrides?: readonly AnchoredInvoiceOverride[]): DecisionNodeOutput {
  const skill = SKILLS[input.primaryDocument.family] ?? null;
  if (!skill) {
    // V1-13: correspondence proposing a contract change is reviewed whatever
    // family it was filed under; no family skill does not mean no decision.
    const correspondence = correspondenceAmendmentReview(input.primaryDocument, input.relatedDocuments);
    return {
      ...input,
      skill: null,
      decisions: correspondence.decisions.map(finalizePipelineDecision),
      actions: correspondence.actions,
      audit_notes: [
        {
          id: 'audit:no_skill',
          stage: 'decision',
          status: 'info',
          message: `No deterministic skill is registered for the ${input.primaryDocument.family} family yet.`,
        },
      ],
    };
  }

  const execution = skill.run({
    primaryDocument: input.primaryDocument,
    relatedDocuments: input.relatedDocuments,
    projectName: null,
    // Evidence ids repeat across documents; index them document-qualified so a
    // related document's evidence never stands in for the primary's.
    allEvidenceById: buildDocumentQualifiedEvidenceIndex(input.evidence, input.primaryDocument.document_id),
    contractAnalysis: input.contractAnalysis ?? null,
    invoiceOverrides,
  });
  // V1-13: a family skill other than the contract skill does not read
  // correspondence; add the shared review when it has not.
  const correspondence = execution.decisions.some((decision) => decision.id === CORRESPONDENCE_REVIEW_DECISION_ID)
    ? { decisions: [], actions: [] }
    : correspondenceAmendmentReview(input.primaryDocument, input.relatedDocuments);

  return {
    ...input,
    skill,
    decisions: [...execution.decisions, ...correspondence.decisions].map(finalizePipelineDecision),
    actions: [...execution.actions, ...correspondence.actions],
    audit_notes: execution.audit_notes,
  };
}
