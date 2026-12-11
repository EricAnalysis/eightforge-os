import { NextRequest, NextResponse } from 'next/server';
import { getActorContext } from '@/lib/server/getActorContext';
import { recordDocumentFactAnchor } from '@/lib/server/recordDocumentFactAnchor';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

/** Reject JSON/string noise so Postgres uuid columns never receive the literal "null". */
function parseOptionalUuid(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return null;
  const t = value.trim();
  if (t.length === 0) return null;
  const lower = t.toLowerCase();
  if (lower === 'null' || lower === 'undefined') return null;
  return t;
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: documentId } = await params;

  const ctx = await getActorContext(req);
  if (!ctx.ok) return jsonError(ctx.error, ctx.status);
  const { actorId, organizationId } = ctx.actor;

  const admin = getSupabaseAdmin();
  if (!admin) return jsonError('Server not configured', 503);

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return jsonError('Invalid request body', 400);
  }

  const fieldKey =
    typeof body.fieldKey === 'string' && body.fieldKey.trim().length > 0
      ? body.fieldKey.trim()
      : null;
  if (!fieldKey) return jsonError('fieldKey is required', 400);

  const anchorType = body.anchorType;
  if (anchorType !== 'text' && anchorType !== 'region') {
    return jsonError('anchorType must be text or region', 400);
  }

  const pageNumber =
    typeof body.pageNumber === 'number' &&
    Number.isInteger(body.pageNumber) &&
    body.pageNumber >= 1
      ? body.pageNumber
      : null;
  if (!pageNumber) return jsonError('pageNumber must be a positive integer', 400);

  const overrideId = parseOptionalUuid(
    Object.prototype.hasOwnProperty.call(body, 'overrideId')
      ? (body as { overrideId?: unknown }).overrideId
      : undefined,
  );
  const snippet =
    typeof body.snippet === 'string' && body.snippet.trim().length > 0
      ? body.snippet.trim()
      : null;
  const quoteText =
    typeof body.quoteText === 'string' && body.quoteText.trim().length > 0
      ? body.quoteText.trim()
      : null;
  const rectJson =
    body.rectJson && typeof body.rectJson === 'object'
      ? (body.rectJson as Record<string, unknown>)
      : null;
  const anchorJson =
    body.anchorJson && typeof body.anchorJson === 'object'
      ? (body.anchorJson as Record<string, unknown>)
      : null;

  // Project truth review ENG-5: document/override scope, demotion of the prior
  // primary anchor, the new anchor and its activity record commit in one
  // transaction (record_document_fact_anchor). A failure keeps the prior
  // primary anchor and reports no success.
  const recorded = await recordDocumentFactAnchor(admin, {
    organizationId,
    documentId,
    actorId,
    fieldKey,
    overrideId,
    anchorType,
    startPage: pageNumber,
    endPage: pageNumber,
    snippet,
    quoteText,
    rectJson,
    anchorJson,
    resetAnchorTypes: null,
  }, 'Fact anchors are not available yet (table or record_document_fact_anchor missing from the PostgREST schema cache). Apply the document_fact_anchors migrations and reload the API schema.');
  if (!recorded.ok) return jsonError(recorded.error, recorded.status);

  return NextResponse.json({ ok: true, anchor: recorded.anchor });
}
