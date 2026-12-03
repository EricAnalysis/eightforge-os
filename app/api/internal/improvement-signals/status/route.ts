import { getActorContext } from '@/lib/server/getActorContext';
import { readImprovementSubmissionStatus } from '@/lib/server/improvementSubmissionStatusRead';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function response(value: unknown, status: number): Response {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** Local progress for a submission in the authenticated operator's organization. */
export async function GET(request: Request): Promise<Response> {
  const actor = await getActorContext(request);
  if (!actor.ok) return response({ ok: false, error: 'unauthorized' }, actor.status);

  const parameters = new URL(request.url).searchParams;
  if (parameters.size !== 1 || !parameters.has('submissionId')) {
    return response({ ok: false, error: 'invalid_input' }, 400);
  }
  const result = await readImprovementSubmissionStatus({
    submissionId: parameters.get('submissionId'),
    organizationId: actor.actor.organizationId,
  });
  if (result.status === 'ok') return response({ ok: true, ...result.view }, 200);
  const status = {
    invalid_input: 400,
    not_found: 404,
    not_configured: 503,
    read_failed: 502,
  }[result.status];
  return response({ ok: false, error: result.status }, status);
}
