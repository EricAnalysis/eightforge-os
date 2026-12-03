import { NextResponse } from 'next/server';
import { isContractCeilingQuestion } from '@/lib/contracts/contractCeilingPresentation';
import { getActorContext } from '@/lib/server/getActorContext';
import { guardedA2ServingEnabled } from '@/lib/server/guardedA2FactRead';
import {
  selectionEvidenceFromReportedState,
  selectResolutionPathway,
} from '@/lib/server/operatorResolutionSelector';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';

export const runtime = 'nodejs';

/** Same bound as the Ask entry point, so coordination never accepts what Ask would refuse. */
const MAX_STATEMENT_LENGTH = 1200;
const MAX_ID_LENGTH = 200;

function optionalId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH ? value : null;
}

/**
 * G-1.3: ForgeWing's routing step for the project conversation. It decides
 * which existing entry point should handle what the operator said, or why
 * none can, and returns that decision only.
 *
 * Deterministic and read-only: no provider, no model, no write, and the
 * statement is never echoed. The decision is not authority: the entry point
 * the client is routed to re-checks role, ceilings, entitlement, data policy
 * and budget. A reported evidence state (from a guidance answer) only shapes
 * the wording and whether an improvement report is offered.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const actor = await getActorContext(request);
  if (!actor.ok) {
    return NextResponse.json({ error: actor.error }, { status: actor.status });
  }

  const body = await request.json().catch(() => ({}));
  const statement = typeof body?.statement === 'string' ? body.statement.replace(/\s+/g, ' ').trim() : '';
  if (!statement) return NextResponse.json({ error: 'statement is required' }, { status: 400 });
  if (statement.length > MAX_STATEMENT_LENGTH) return NextResponse.json({ error: 'statement is too long' }, { status: 400 });

  const { id: projectId } = await params;
  if (!projectId) return NextResponse.json({ error: 'project id is required' }, { status: 400 });

  const admin = getSupabaseAdmin();
  if (!admin) return NextResponse.json({ error: 'Server not configured' }, { status: 503 });

  const { data, error } = await admin
    .from('projects')
    .select('id')
    .eq('organization_id', actor.actor.organizationId)
    .eq('id', projectId)
    .maybeSingle();
  if (error || !data || (data as { id: string }).id !== projectId) {
    return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  }

  const selection = selectResolutionPathway({
    statement,
    contractCeilingQuestion: guardedA2ServingEnabled() && isContractCeilingQuestion(statement),
    context: {
      focusFindingId: optionalId(body?.findingId),
      documentId: optionalId(body?.documentId),
      resolutionCaseId: optionalId(body?.resolutionCaseId),
      requestedCapabilityId: optionalId(body?.requestedCapabilityId),
    },
    evidence: selectionEvidenceFromReportedState(body?.reportedEvidenceState),
    actor: { role: actor.actor.role, platformOwner: actor.actor.platformOwner === true },
  });

  return NextResponse.json({ selection });
}
