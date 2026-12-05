import { NextResponse } from 'next/server';
import { resolveProjectAskModel } from '@/lib/server/ai/askModel';
import { isForgewingModelAvailable } from '@/lib/server/ai/forgewingModelAvailability';
import { runForgewingGeneralConversation, ForgewingGeneralUnavailable,
  type ForgewingTurn } from '@/lib/server/ai/forgewingGeneralConversation';
import { forgewingGeneralActivation, FORGEWING_GENERAL_COMPATIBLE_MODELS }
  from '@/lib/server/ai/forgewingGeneralPolicy';
import { getActorContext } from '@/lib/server/getActorContext';
import { resolveForgewingWorkflowEligibility } from '@/lib/server/forgewingGates';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';

// Hosting limit for one AI request under the 180 s ForgeWing ceiling.
export const maxDuration = 300;

export const runtime = 'nodejs';

function validHistory(value: unknown): ForgewingTurn[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 8) return null;
  const turns: ForgewingTurn[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const turn = item as Record<string, unknown>;
    if ((turn.role !== 'user' && turn.role !== 'assistant')
      || typeof turn.text !== 'string' || turn.text.length > 1200) return null;
    turns.push({ role: turn.role, text: turn.text });
  }
  return turns;
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await getActorContext(request);
  if (!actor.ok) return NextResponse.json({ error: actor.error }, { status: actor.status });
  const body = await request.json().catch(() => null);
  const requestedModel = body?.requestedModel;
  if (requestedModel !== undefined && (typeof requestedModel !== 'string'
    || !/^claude-[a-z0-9-]{1,80}$/u.test(requestedModel))) {
    return NextResponse.json({ error: 'The selected model is invalid.', code: 'invalid_model_selection' }, { status: 400 });
  }
  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  const history = validHistory(body?.history);
  if (!question || question.length > 1200 || !history) {
    return NextResponse.json({ error: 'A question and up to eight bounded turns are required.' }, { status: 400 });
  }
  const { id: projectId } = await params;
  const admin = getSupabaseAdmin();
  if (!admin) return NextResponse.json({ error: 'Server not configured.' }, { status: 503 });
  const { data: project, error } = await admin.from('projects').select('id')
    .eq('organization_id', actor.actor.organizationId).eq('id', projectId).maybeSingle();
  if (error) return NextResponse.json({ error: 'Project access could not be checked.' }, { status: 503 });
  if (!project) return NextResponse.json({ error: 'Project not found.' }, { status: 404 });

  // This request shape is not covered by project_ask_v1 qualification. Check
  // its own code ceiling before any internal retrieval, budget or provider call.
  if (forgewingGeneralActivation() !== 'enabled') {
    return NextResponse.json({ error: 'General investigation is awaiting qualification.',
      code: 'general_investigation_unqualified' }, { status: 503 });
  }
  const model = resolveProjectAskModel(process.env, requestedModel);
  if (!isForgewingModelAvailable(model.model, FORGEWING_GENERAL_COMPATIBLE_MODELS)) {
    return NextResponse.json({ error: requestedModel
      ? `The selected model is not approved for general investigation: ${model.model}.`
      : 'No model is qualified for general investigation.',
      code: 'general_model_unqualified' }, { status: 503 });
  }
  const eligibility = await resolveForgewingWorkflowEligibility(admin, {
    organizationId: actor.actor.organizationId, workflow: 'project_ask',
    contentClasses: ['text_excerpts'],
  });
  if (!eligibility.eligible) {
    return NextResponse.json({ error: 'AI investigation is not enabled for this organization.',
      code: 'forgewing_not_permitted', reason: eligibility.reason }, { status: 403 });
  }
  if (!process.env.ANTHROPIC_API_KEY?.trim()) {
    return NextResponse.json({ error: 'AI assistance is not configured.', code: 'ai_not_configured' },
      { status: 503 });
  }
  try {
    const answer = await runForgewingGeneralConversation({ admin,
      organizationId: actor.actor.organizationId, actorId: actor.actor.actorId,
      projectId, question, history, model: model.model, dailyCap: eligibility.dailyCap });
    return NextResponse.json(answer);
  } catch (caught) {
    if (caught instanceof ForgewingGeneralUnavailable && caught.reason === 'budget_exhausted') {
      return NextResponse.json({ error: 'The daily AI budget is used up.', code: caught.reason }, { status: 429 });
    }
    console.error('[forgewingGeneral] investigation_failed', {
      errorClass: caught instanceof Error ? caught.name : typeof caught,
    });
    return NextResponse.json({ error: 'General investigation is temporarily unavailable.',
      code: 'general_investigation_failed' }, { status: 503 });
  }
}
