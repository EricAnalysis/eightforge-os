import { NextRequest, NextResponse } from 'next/server';

import { getActorContext } from '@/lib/server/getActorContext';
import { replaceOperatorImprovementProposal } from '@/lib/server/operatorImprovementRequests';
import { requireProjectAdminRole } from '@/lib/server/projectAdmin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * G-4 (D-G4-2): replace the current approved proposal of an active improvement
 * request with new text the actor explicitly approves for EightForge platform
 * staff (`"approvedForPlatformStaff": true`). The earlier approval stays
 * immutable; the new revision names the one it supersedes and never inherits
 * approval. The request, its original statement and every earlier triage or
 * plan stay bound to what they were bound to. No other write happens here.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const ctx = await getActorContext(req);
  if (!ctx.ok) return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  const permission = requireProjectAdminRole(ctx.actor.role);
  if (!permission.ok) return NextResponse.json({ error: permission.error }, { status: permission.status });

  const { id: projectId } = await params;
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Body must be a JSON object', code: 'invalid_input' }, { status: 400 });
  }
  if (body.approvedForPlatformStaff !== true) {
    return NextResponse.json({ error: 'Explicit approval to share the revised proposal is required',
      code: 'disclosure_approval_required' }, { status: 400 });
  }

  const result = await replaceOperatorImprovementProposal({
    organizationId: ctx.actor.organizationId,
    actorId: ctx.actor.actorId,
    projectId,
    requestId: body.requestId,
    supersedesDisclosureId: body.supersedesDisclosureId,
    approvedText: body.approvedText,
    approvedTextDigestSha256: body.approvedTextDigestSha256,
  });

  switch (result.status) {
    case 'replaced':
      return NextResponse.json(result, { status: 201 });
    case 'already_replaced':
      return NextResponse.json(result, { status: 200 });
    case 'invalid_input':
      return NextResponse.json({ error: 'The revised proposal was not valid', code: result.status }, { status: 400 });
    case 'unchanged_or_mismatch':
      return NextResponse.json({ error: 'The revised proposal is unchanged or did not match the text shown; review it again',
        code: result.status }, { status: 400 });
    case 'stale_or_conflict':
      return NextResponse.json({ error: 'The proposal changed since you opened it; refresh and review it again',
        code: result.status }, { status: 409 });
    case 'request_not_active':
      return NextResponse.json({ error: 'This report is closed; report the issue again to open a new request',
        code: result.status }, { status: 409 });
    case 'scope_unavailable':
      return NextResponse.json({ error: 'That request is not available in this project', code: result.status }, { status: 403 });
    case 'not_configured':
      return NextResponse.json({ error: 'Server not configured' }, { status: 503 });
    default:
      return NextResponse.json({ error: 'The revised proposal could not be recorded', code: result.reason }, { status: 500 });
  }
}
