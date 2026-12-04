// ForgeWing controlled engineering investigation (platform owner only).
// Customer project conversations have no route, tool or capability that
// reaches this path; a non-owner request is refused and journaled.

import { getActorContext } from '@/lib/server/getActorContext';
import { handleEngineeringInvestigationRequest } from '@/lib/server/engineeringInvestigationRequest';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function POST(request: Request): Promise<Response> {
  const actor = await getActorContext(request);
  if (!actor.ok) return Response.json({ ok: false, error: actor.error }, { status: actor.status });
  const admin = getSupabaseAdmin();
  if (!admin) return Response.json({ ok: false, error: 'not_configured' }, { status: 503 });
  const result = await handleEngineeringInvestigationRequest(admin, {
    actorId: actor.actor.actorId, organizationId: actor.actor.organizationId, email: actor.actor.email,
    role: actor.actor.role, platformOwner: actor.actor.platformOwner,
  }, await request.json().catch(() => null));
  return Response.json(result.body, { status: result.status });
}
