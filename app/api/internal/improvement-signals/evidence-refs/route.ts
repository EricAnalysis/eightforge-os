// Engineering evidence references on an improvement submission (Phase B).
// Platform owner only, checked here, again in the service, and again in SQL by
// the sole-writer RPC. A reference names an artifact by hash; it never grants
// access to it and never becomes canonical truth.

import { getActorContext } from '@/lib/server/getActorContext';
import {
  attachImprovementEngineeringEvidence,
  readImprovementEngineeringEvidence,
} from '@/lib/server/improvementEngineeringEvidence';
import { resolveWorkflowPlatformReviewAccess } from '@/lib/server/workflowPlatformReviewAccess';

export const runtime = 'nodejs';
export const maxDuration = 30;

const STATUS: Readonly<Record<string, number>> = {
  not_platform_owner: 403, invalid_input: 400, not_configured: 503, submission_not_found: 404,
  digest_conflict: 409, persist_failed: 500, read_failed: 500,
};

async function reviewer(request: Request) {
  const actor = await getActorContext(request);
  if (!actor.ok) return { ok: false, response: Response.json({ ok: false, error: 'unauthorized' }, { status: actor.status }) } as const;
  const access = resolveWorkflowPlatformReviewAccess(actor.actor);
  if (!access.allowed) {
    return { ok: false, response: Response.json({ ok: false, error: 'reviewer_not_eligible', reason: access.reason }, { status: 403 }) } as const;
  }
  return { ok: true, reviewer: { actorId: actor.actor.actorId, email: actor.actor.email, role: actor.actor.role, platformOwner: actor.actor.platformOwner } } as const;
}

export async function GET(request: Request): Promise<Response> {
  const who = await reviewer(request);
  if (!who.ok) return who.response;
  const submissionId = new URL(request.url).searchParams.get('submissionId');
  const result = await readImprovementEngineeringEvidence(submissionId, who.reviewer);
  if (result.status === 'ok') return Response.json({ ok: true, ...result });
  return Response.json({ ok: false, error: result.status }, { status: STATUS[result.status] ?? 500 });
}

export async function POST(request: Request): Promise<Response> {
  const who = await reviewer(request);
  if (!who.ok) return who.response;
  const result = await attachImprovementEngineeringEvidence(await request.json().catch(() => null), who.reviewer);
  if (result.status === 'attached' || result.status === 'already_attached') {
    return Response.json({ ok: true, ...result }, { status: result.status === 'attached' ? 201 : 200 });
  }
  return Response.json({ ok: false, error: result.status }, { status: STATUS[result.status] ?? 500 });
}
