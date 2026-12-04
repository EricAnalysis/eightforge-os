import { approvedForgewingModelOptions } from '@/lib/server/ai/forgewingModelOptions';
import { getActorContext } from '@/lib/server/getActorContext';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const actor = await getActorContext(request);
  if (!actor.ok) return Response.json({ error: actor.error }, { status: actor.status });
  const admin = getSupabaseAdmin();
  if (!admin) return Response.json({ error: 'Server not configured.' }, { status: 503 });
  const { id } = await params;
  const { data, error } = await admin.from('projects').select('id')
    .eq('organization_id', actor.actor.organizationId).eq('id', id).maybeSingle();
  if (error) return Response.json({ error: 'Project access could not be checked.' }, { status: 503 });
  if (!data) return Response.json({ error: 'Project not found.' }, { status: 404 });
  return Response.json(approvedForgewingModelOptions());
}
