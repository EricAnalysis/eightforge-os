import { randomUUID } from 'node:crypto';
import { getActorContext } from '@/lib/server/getActorContext';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { readControlledRun4Evidence } from '@/lib/server/controlledEngineeringEvidenceAccess';

export const runtime = 'nodejs';

/** Local qualification inspection only. Customer project conversations have no path to this reader. */
export async function POST(request: Request): Promise<Response> {
  if (process.env.NODE_ENV === 'production') return new Response(null, { status: 404 });
  const actor = await getActorContext(request);
  if (!actor.ok) return Response.json({ error: actor.error }, { status: actor.status });
  const admin = getSupabaseAdmin();
  if (!admin) return Response.json({ error: 'Server not configured.' }, { status: 503 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body) || !('reference' in body)) {
    return Response.json({ error: 'Invalid engineering evidence request.' }, { status: 400 });
  }
  const requestId = randomUUID();
  try {
    const result = await readControlledRun4Evidence({ admin,
      actor: { actorId: actor.actor.actorId, platformOwner: actor.actor.platformOwner,
        email: actor.actor.email, role: actor.actor.role },
      requestId, reference: body.reference,
      providerId: null, approvedProviderId: null,
    });
    if (result.status === 'blocked') return Response.json({ ...result, requestId }, { status: 403 });
    return Response.json({ ...result, requestId });
  } catch {
    return Response.json({ error: 'Engineering evidence access could not be audited.' }, { status: 503 });
  }
}
