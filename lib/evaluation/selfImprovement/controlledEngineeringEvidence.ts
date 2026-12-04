import { artifactMatchesRef, verifyQualificationEvidenceRef,
  type QualificationEvidenceRef } from '@/lib/server/qualificationEvidenceRef';
import { resolveWorkflowPlatformReviewAccess,
  type WorkflowPlatformReviewer } from '@/lib/server/workflowPlatformReviewAccess';

export type EngineeringEvidenceDecision = Readonly<{
  executionContext: 'controlled_engineering_qualification';
  requestId: string;
  actorId: string;
  refDigestSha256: string | null;
  providerId: string | null;
  authorization: 'allowed' | 'denied';
  retrieval: 'verified' | 'not_attempted' | 'invalid_reference' | 'digest_mismatch';
  providerDisclosure: 'approved' | 'withheld';
}>;

/**
 * Local qualification boundary around an existing content-addressed reference.
 * The caller supplies already located bytes; a reference cannot select a file
 * or grant access. Every decision must be recorded before verified bytes return.
 */
export async function inspectControlledEngineeringEvidence(params: Readonly<{
  executionContext: 'controlled_engineering_qualification';
  requestId: string;
  actor: WorkflowPlatformReviewer & { actorId: string };
  reference: unknown;
  artifactBytes: Uint8Array | null;
  providerId: string | null;
  approvedProviderId: string | null;
  recordDecision: (decision: EngineeringEvidenceDecision) => Promise<void>;
}>): Promise<Readonly<{
  status: 'verified' | 'blocked';
  reason?: 'not_platform_owner' | 'invalid_reference' | 'artifact_unavailable' | 'digest_mismatch';
  reference?: QualificationEvidenceRef;
  inspectionBytes?: Uint8Array;
  providerBytes?: Uint8Array;
}>> {
  if (!params.requestId.trim() || !params.actor.actorId.trim()) throw new Error('engineering_request_identity_missing');
  const access = resolveWorkflowPlatformReviewAccess(params.actor);
  const checked = verifyQualificationEvidenceRef(params.reference);
  const refDigestSha256 = checked.ok ? checked.ref.refDigestSha256 : null;
  const authorized = access.allowed && checked.ok;
  const retrieval = !authorized ? checked.ok ? 'not_attempted' : 'invalid_reference'
    : params.artifactBytes === null ? 'not_attempted'
      : artifactMatchesRef(checked.ref, params.artifactBytes) ? 'verified' : 'digest_mismatch';
  const providerDisclosure = authorized && retrieval === 'verified' && params.providerId !== null
    && params.providerId === params.approvedProviderId
    ? 'approved' : 'withheld';
  await params.recordDecision({ executionContext: params.executionContext,
    requestId: params.requestId, actorId: params.actor.actorId, refDigestSha256, providerId: params.providerId,
    authorization: authorized ? 'allowed' : 'denied', retrieval, providerDisclosure });
  if (!authorized) return { status: 'blocked', reason: checked.ok ? 'not_platform_owner' : 'invalid_reference' };
  if (retrieval !== 'verified') return { status: 'blocked', reason: retrieval === 'digest_mismatch'
    ? 'digest_mismatch' : 'artifact_unavailable' };
  return { status: 'verified', reference: checked.ref, inspectionBytes: params.artifactBytes!,
    ...(providerDisclosure === 'approved' ? { providerBytes: params.artifactBytes! } : {}) };
}
