import { NextRequest, NextResponse } from 'next/server';
import { getActorContext } from '@/lib/server/getActorContext';
import { recordDocumentFactAnchor } from '@/lib/server/recordDocumentFactAnchor';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

function rateScheduleSnippet(startPage: number, endPage: number, hasRegion: boolean): string {
  const pageLabel =
    startPage === endPage ? `page ${startPage}` : `pages ${startPage}-${endPage}`;
  return hasRegion
    ? `Rate schedule table region marked for ${pageLabel}.`
    : `Rate schedule marked for ${pageLabel}.`;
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

  const startPage =
    typeof body.startPage === 'number' &&
    Number.isInteger(body.startPage) &&
    body.startPage >= 1
      ? body.startPage
      : null;
  const endPage =
    typeof body.endPage === 'number' &&
    Number.isInteger(body.endPage) &&
    body.endPage >= 1
      ? body.endPage
      : null;

  if (!startPage) return jsonError('startPage must be a positive integer', 400);
  if (!endPage) return jsonError('endPage must be a positive integer', 400);
  if (endPage < startPage) {
    return jsonError('endPage must be greater than or equal to startPage', 400);
  }

  const rectJson =
    body.rectJson && typeof body.rectJson === 'object'
      ? (body.rectJson as Record<string, unknown>)
      : null;

  const anchorType = rectJson ? 'table_region' : 'page_range';

  // Project truth review ENG-5: one transaction for scope, demotion of the
  // prior rate-schedule anchor, the new anchor and its activity record.
  const recorded = await recordDocumentFactAnchor(admin, {
    organizationId,
    documentId,
    actorId,
    fieldKey: 'rate_schedule_pages',
    overrideId: null,
    anchorType,
    startPage,
    endPage,
    snippet: rateScheduleSnippet(startPage, endPage, Boolean(rectJson)),
    quoteText: null,
    rectJson,
    anchorJson: {
      source: 'rate_schedule_control',
      startPage,
      endPage,
      hasRegion: Boolean(rectJson),
    },
    resetAnchorTypes: ['page_range', 'table_region'],
  }, 'Rate schedule anchors require document_fact_anchors and record_document_fact_anchor (missing from the PostgREST schema cache). Apply migrations and reload the API schema.');
  if (!recorded.ok) return jsonError(recorded.error, recorded.status);

  return NextResponse.json({ ok: true, anchor: recorded.anchor });
}
