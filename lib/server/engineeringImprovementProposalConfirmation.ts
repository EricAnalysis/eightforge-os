import { z } from 'zod';

import {
  TRIAGE_CAPABILITY_SCOPES,
  TRIAGE_DISPOSITIONS,
  TRIAGE_PLAN_CLASSIFICATIONS,
  TRIAGE_SEMANTICS_DEFECT_CLASSES,
} from '@/lib/improvementSignalTriageContract';
import { ENGINEERING_PLANNING_ENTRY_POINT } from '@/lib/server/engineeringInvestigationFinding';
import { attachImprovementEngineeringEvidence } from '@/lib/server/improvementEngineeringEvidence';
import { recordImprovementSignalTriage } from '@/lib/server/improvementSignalTriage';
import { resolveWorkflowPlatformReviewAccess } from '@/lib/server/workflowPlatformReviewAccess';

/**
 * The human confirmation step for a ForgeWing engineering improvement
 * proposal. Nothing is written until the platform owner sends
 * `confirmed: true` with the triage fields they chose; every field that
 * becomes durable comes from this confirmation, not from the model:
 * - the rationale and (for an operator request) the reviewed summary are
 *   typed by the reviewer (D-1: never generated);
 * - the evidence references are rebuilt from identities by the existing
 *   platform-owner attach service (sole-writer RPC);
 * - the triage is the existing versioned, append-only triage service, which
 *   re-checks the platform owner, the disclosure binding and the shape.
 * The investigation request id and proposal digest are appended to the
 * rationale so the planning request traces back to this investigation. The
 * next step, Plan V2 generation, stays a separate human action at the
 * existing repository-plan route.
 */

export const EngineeringProposalConfirmationSchema = z.object({
  confirmed: z.literal(true),
  investigationRequestId: z.string().uuid(),
  proposalDigestSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  submissionId: z.string().uuid(),
  expectedTriageVersion: z.number().int().min(0).max(2_147_483_646),
  disposition: z.enum(TRIAGE_DISPOSITIONS),
  capabilityScope: z.enum(TRIAGE_CAPABILITY_SCOPES).nullable().default(null),
  semanticsDefectClass: z.enum(TRIAGE_SEMANTICS_DEFECT_CLASSES).nullable().default(null),
  planClassification: z.enum(TRIAGE_PLAN_CLASSIFICATIONS).nullable().default(null),
  rationale: z.string().trim().min(1).max(3_800),
  reviewedSummary: z.string().max(2_000).nullable().default(null),
  reviewedDisclosureDigestSha256: z.string().max(64).nullable().default(null),
  evidence: z.array(z.object({ kind: z.string().min(1).max(64), identity: z.record(z.unknown()) }).strict()).max(12).default([]),
}).strict();

export type ProposalConfirmationReviewer = Readonly<{
  actorId: string; email: string | null; role: string | null; platformOwner?: boolean | null;
}>;

export type ProposalConfirmationResult = Readonly<{ status: number; body: Record<string, unknown> }>;

export async function confirmEngineeringImprovementProposal(
  rawBody: unknown,
  reviewer: ProposalConfirmationReviewer,
  deps: Readonly<{
    attach?: typeof attachImprovementEngineeringEvidence;
    triage?: typeof recordImprovementSignalTriage;
  }> = {},
): Promise<ProposalConfirmationResult> {
  if (!resolveWorkflowPlatformReviewAccess(reviewer).allowed) {
    return { status: 403, body: { ok: false, error: 'not_platform_owner' } };
  }
  if (!rawBody || typeof rawBody !== 'object' || (rawBody as Record<string, unknown>).confirmed !== true) {
    return { status: 400, body: { ok: false, error: 'confirmation_required' } };
  }
  const parsed = EngineeringProposalConfirmationSchema.safeParse(rawBody);
  if (!parsed.success) {
    return { status: 400, body: { ok: false, error: 'invalid_input', issues: parsed.error.issues.map((i) => i.path.join('.') || 'body') } };
  }
  const input = parsed.data;

  const attached: Array<Record<string, unknown>> = [];
  for (const [index, item] of input.evidence.entries()) {
    const result = await (deps.attach ?? attachImprovementEngineeringEvidence)(
      { submissionId: input.submissionId, kind: item.kind, identity: item.identity }, reviewer);
    if (result.status !== 'attached' && result.status !== 'already_attached') {
      const status = result.status === 'not_platform_owner' ? 403 : result.status === 'submission_not_found' ? 404
        : result.status === 'invalid_input' ? 400 : result.status === 'digest_conflict' ? 409 : 503;
      return { status, body: { ok: false, error: `evidence_${result.status}`, index, attached } };
    }
    attached.push({ refId: result.refId, refDigestSha256: result.ref.refDigestSha256, status: result.status });
  }

  const trace = `\n\n[ForgeWing engineering investigation ${input.investigationRequestId}; proposal ${input.proposalDigestSha256}]`;
  const triage = await (deps.triage ?? recordImprovementSignalTriage)({
    submissionId: input.submissionId, expectedTriageVersion: input.expectedTriageVersion,
    disposition: input.disposition, capabilityScope: input.capabilityScope,
    semanticsDefectClass: input.semanticsDefectClass, planClassification: input.planClassification,
    rationale: `${input.rationale}${trace}`, reviewedSummary: input.reviewedSummary,
    reviewedDisclosureDigestSha256: input.reviewedDisclosureDigestSha256,
  }, reviewer);
  if (triage.status !== 'triage_recorded') {
    const status = triage.status === 'version_conflict' ? 409 : triage.status === 'submission_not_found' ? 404
      : triage.status === 'reviewer_not_eligible' || triage.status === 'reviewer_unresolved' ? 403
        : triage.status === 'input_invalid' ? 400 : 503;
    return { status, body: { ok: false, error: `triage_${triage.status}`, triage, attached } };
  }
  return {
    status: 201,
    body: {
      ok: true, attached, triage,
      next: triage.disposition === 'route_to_engineering'
        ? { action: 'generate_plan', entryPoint: ENGINEERING_PLANNING_ENTRY_POINT, triageId: triage.triageId,
          requiresSeparateConfirmation: true }
        : { action: 'none', reason: `disposition_${triage.disposition}` },
    },
  };
}
