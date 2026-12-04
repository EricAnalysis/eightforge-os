// Human confirmation of a ForgeWing engineering improvement proposal
// (platform owner only). Writes go through the existing evidence-attach and
// triage services; plan generation stays a separate action.

import { getActorContext } from '@/lib/server/getActorContext';
import { confirmEngineeringImprovementProposal } from '@/lib/server/engineeringImprovementProposalConfirmation';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function POST(request: Request): Promise<Response> {
  const actor = await getActorContext(request);
  if (!actor.ok) return Response.json({ ok: false, error: actor.error }, { status: actor.status });
  const result = await confirmEngineeringImprovementProposal(await request.json().catch(() => null), {
    actorId: actor.actor.actorId, email: actor.actor.email ?? null, role: actor.actor.role ?? null,
    platformOwner: actor.actor.platformOwner,
  });
  return Response.json(result.body, { status: result.status });
}
