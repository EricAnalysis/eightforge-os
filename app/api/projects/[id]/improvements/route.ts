import { NextRequest, NextResponse } from 'next/server';

import { getActorContext } from '@/lib/server/getActorContext';
import { submitOperatorImprovementRequest } from '@/lib/server/operatorImprovementRequests';
import { requireProjectAdminRole } from '@/lib/server/projectAdmin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Durable submission of an operator-reported improvement for this project.
 * Organization owners and admins only, and only after explicit confirmation
 * (`"confirmed": true`). The operator's statement is kept tenant-local; the
 * triage ledger receives only the text-free projection. This endpoint creates
 * no project fact, correction, approval, engineering change, or external ticket.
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
  if (body.confirmed !== true) {
    return NextResponse.json({ error: 'Explicit confirmation is required', code: 'confirmation_required' }, { status: 400 });
  }
  const documentIds = body.documentIds === undefined ? undefined
    : Array.isArray(body.documentIds) ? body.documentIds : null;
  if (documentIds === null) {
    return NextResponse.json({ error: 'documentIds must be an array', code: 'invalid_input' }, { status: 400 });
  }

  // G-5: a shareable proposal is optional, but when present it must carry its
  // own explicit approval for EightForge platform staff.
  const disclosureBody = body.disclosure;
  let disclosure: { approvedText: unknown; approvedTextDigestSha256: unknown } | undefined;
  if (disclosureBody !== undefined && disclosureBody !== null) {
    if (typeof disclosureBody !== 'object' || Array.isArray(disclosureBody)) {
      return NextResponse.json({ error: 'disclosure must be an object', code: 'invalid_input' }, { status: 400 });
    }
    const candidate = disclosureBody as Record<string, unknown>;
    if (candidate.approvedForPlatformStaff !== true) {
      return NextResponse.json({ error: 'Explicit approval to share the proposal is required', code: 'disclosure_approval_required' }, { status: 400 });
    }
    disclosure = { approvedText: candidate.approvedText, approvedTextDigestSha256: candidate.approvedTextDigestSha256 };
  }

  const result = await submitOperatorImprovementRequest({
    organizationId: ctx.actor.organizationId,
    actorId: ctx.actor.actorId,
    projectId,
    statement: body.statement,
    requestKind: body.requestKind,
    documentIds,
    idempotencyKey: body.idempotencyKey,
    ...(disclosure ? { disclosure } : {}),
  });

  switch (result.status) {
    case 'disclosure_conflict':
      return NextResponse.json({ error: 'A different proposal was already approved for this request', code: result.status,
        requestId: result.requestId, submissionId: result.submissionId }, { status: 409 });
    case 'disclosure_invalid':
      return NextResponse.json({ error: 'The approved proposal did not match the text shown; review it again', code: result.status,
        requestId: result.requestId, submissionId: result.submissionId }, { status: 400 });
    case 'submitted':
      return NextResponse.json(result, { status: 201 });
    case 'already_submitted':
    case 'already_reported':
      // G-4: a same-key replay, or an equivalent request already active in this
      // project. Either way nothing new was written; the body says which.
      return NextResponse.json(result, { status: 200 });
    case 'invalid_input':
      return NextResponse.json({ error: 'Improvement request was not valid', code: result.status }, { status: 400 });
    case 'scope_unavailable':
      return NextResponse.json({ error: 'That project or document is not available to your organization', code: result.status }, { status: 403 });
    case 'replay_conflict':
      return NextResponse.json({ error: 'A different request already used that submission key', code: result.status }, { status: 409 });
    case 'retryable':
      return NextResponse.json({ error: 'The request could not be completed; retry', code: result.status }, { status: 503 });
    case 'not_configured':
      return NextResponse.json({ error: 'Server not configured' }, { status: 503 });
    default:
      return NextResponse.json({ error: 'Improvement request could not be submitted', code: result.reason }, { status: 500 });
  }
}
