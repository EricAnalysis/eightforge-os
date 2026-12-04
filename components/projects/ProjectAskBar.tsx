'use client';

import { startTransition, useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { OperatorGuidanceCard } from '@/components/projects/OperatorGuidanceCard';
import { ImprovementRequestPanel, type ImprovementDraft } from '@/components/projects/ImprovementRequestPanel';
import { classifyOperatorIntent } from '@/lib/projectIntelligence/contextPlan';
import type { OperatorRecommendation } from '@/lib/projectIntelligence/operatorRecommendation';
import { SUGGESTED_OPERATOR_QUESTIONS } from '@/lib/projectIntelligence/presentation';
import { supabase } from '@/lib/supabaseClient';

type ProjectAskBarProps = {
  projectId: string;
};

type ProjectAskResponse = {
  answer?: string;
  recommendation?: OperatorRecommendation;
  model?: string | null;
  error?: string;
  code?: string;
};

type InvestigationTurn = { role: 'user' | 'assistant'; text: string };
type ApprovedModelOption = { id: string; label: string; capabilities: string[] };

/** What the coordination route returns: a routing decision, never authority. */
export type CoordinationDecision = Readonly<{
  situation: string;
  action: 'invoke' | 'blocked' | 'clarify';
  pathway: string | null;
  capabilityId: string | null;
  blockedReason: string | null;
  nextAction: string;
  improvement: Readonly<{ kind: 'suspected_system_defect' | 'potential_capability_request'; availability: 'available' | 'blocked'; reason: string | null }> | null;
}>;

const SITUATION_LABELS: Readonly<Record<string, string>> = {
  evidence_missing: 'A source document is missing',
  evidence_incomplete: 'The evidence is incomplete',
  evidence_conflicting: 'The records do not line up',
  unsupported_request: 'Not something the assistant does',
  missing_permission: 'Not available from this account',
  capability_disabled: 'Not turned on here',
  human_resolvable: 'Needs a decision from your team',
  existing_workflow_limitation: 'Not available in the current workflow',
  suspected_system_defect: 'Possible EightForge issue',
  potential_capability_request: 'Possible new capability',
};

/** The heading for a decision worth showing; null when the answer speaks for itself. */
export function coordinationNoticeLabel(decision: CoordinationDecision): string | null {
  return Object.hasOwn(SITUATION_LABELS, decision.situation) ? SITUATION_LABELS[decision.situation] : null;
}

/** An improvement offered beside an answer (never the answer itself). */
export function improvementOffer(decision: CoordinationDecision | null): 'offer' | null {
  if (!decision?.improvement || decision.pathway === 'propose_improvement') return null;
  return decision.improvement.availability === 'available' ? 'offer' : null;
}

export function improvementDraftKind(kind: 'suspected_system_defect' | 'potential_capability_request'): ImprovementDraft['kind'] {
  return kind === 'suspected_system_defect' ? 'defect' : 'feature';
}

/** Which existing entry point a decision dispatches to, and with what body. Null: nothing to call. */
export function dispatchFor(
  decision: CoordinationDecision,
  projectId: string,
  question: string,
  focusFindingId: string | null,
  history: readonly InvestigationTurn[],
  requestedModel?: string,
): Readonly<{ url: string; body: Record<string, unknown>; kind: 'guidance' | 'ask' | 'investigation' }> | null {
  if (decision.action !== 'invoke') return null;
  const selection = requestedModel ? { requestedModel } : {};
  switch (decision.capabilityId) {
    case 'operator_guidance':
      return { url: `/api/projects/${projectId}/ask`, body: { ...projectAskRequestBody(question, focusFindingId), ...selection }, kind: 'guidance' };
    case 'project_ask':
    case 'contract_ceiling_answer':
      return { url: `/api/projects/${projectId}/ask`, body: { question, ...selection }, kind: 'ask' };
    case 'general_investigation':
      return { url: `/api/projects/${projectId}/forgewing`, body: { question, history: history.slice(-8), ...selection }, kind: 'investigation' };
    default:
      return null;
  }
}

const AI_NOT_CONFIGURED_CODE = 'ai_not_configured';
const AI_NOT_CONFIGURED_MESSAGE = 'AI assistance is not configured for this environment.';

export function getProjectAskErrorMessage(payload: ProjectAskResponse): string {
  if (payload.code === AI_NOT_CONFIGURED_CODE) {
    return AI_NOT_CONFIGURED_MESSAGE;
  }

  return payload.error ?? 'Ask failed';
}

/**
 * A question guidance can place gets the structured answer; anything else, such
 * as a fact lookup, stays on plain Ask. A finding the operator came from focuses
 * the question on it.
 */
export function projectAskRequestBody(question: string, focusFindingId: string | null): Record<string, string> {
  const guidance = classifyOperatorIntent(question, { hasFocusFinding: focusFindingId != null }) != null;
  return {
    question,
    ...(guidance ? { mode: 'operator_guidance' } : {}),
    ...(guidance && focusFindingId ? { findingId: focusFindingId } : {}),
  };
}

export function ProjectAskBar({ projectId }: ProjectAskBarProps) {
  const focusFindingId = useSearchParams()?.get('askFinding') ?? null;
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<string | null>(null);
  const [recommendation, setRecommendation] = useState<OperatorRecommendation | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [generalMode, setGeneralMode] = useState(false);
  const [requestedModel, setRequestedModel] = useState(
    process.env.NODE_ENV === 'production' ? '' : 'claude-sonnet-5-5');
  const [approvedModels, setApprovedModels] = useState<ApprovedModelOption[]>([]);
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [investigationTurns, setInvestigationTurns] = useState<InvestigationTurn[]>([]);
  const [decision, setDecision] = useState<CoordinationDecision | null>(null);
  const [improvementDraft, setImprovementDraft] = useState<ImprovementDraft | null>(null);
  const [lastStatement, setLastStatement] = useState('');

  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;
    let active = true;
    void (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) return;
      const response = await fetch(`/api/projects/${projectId}/forgewing/models`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!response.ok || !active) return;
      const payload = await response.json() as { options?: ApprovedModelOption[]; defaultModel?: string | null };
      if (active && Array.isArray(payload.options)) {
        setApprovedModels(payload.options);
        setDefaultModel(typeof payload.defaultModel === 'string' ? payload.defaultModel : null);
      }
    })().catch(() => undefined);
    return () => { active = false; };
  }, [projectId]);

  function draftImprovement(statement: string, kind: CoordinationDecision['improvement']) {
    if (!kind) return;
    setImprovementDraft({ statement, kind: improvementDraftKind(kind.kind), nonce: Date.now() });
  }

  async function submitAsk(asked: string = question) {
    const trimmed = asked.trim();
    if (!trimmed) return;

    setPending(true);
    setError(null);
    setAnswer(null);
    setRecommendation(null);
    setModel(null);

    setDecision(null);
    setLastStatement(trimmed);

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) throw new Error('Authentication required.');
      const post = async (url: string, body: Record<string, unknown>) => {
        const response = await fetch(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const payload = (await response.json().catch(() => ({}))) as ProjectAskResponse & { selection?: CoordinationDecision };
        if (!response.ok) throw new Error(getProjectAskErrorMessage(payload));
        return payload;
      };

      // ForgeWing decides the pathway first; the entry point it picks re-checks everything.
      const coordinate = (extra: Record<string, unknown>) => post(`/api/projects/${projectId}/coordinate`, {
        statement: trimmed, ...(focusFindingId ? { findingId: focusFindingId } : {}), ...extra,
      });
      const first = (await coordinate(generalMode ? { requestedCapabilityId: 'general_investigation' } : {})).selection;
      if (!first) throw new Error('Ask failed');
      setDecision(first);
      if (first.action === 'invoke' && first.capabilityId === 'improvement_request') {
        draftImprovement(trimmed, first.improvement);
        return;
      }
      const dispatch = dispatchFor(first, projectId, trimmed, focusFindingId, investigationTurns, requestedModel);
      if (!dispatch) return;

      const payload = await post(dispatch.url, dispatch.body);
      if (dispatch.kind === 'investigation') {
        setInvestigationTurns((prior) => [...prior,
          { role: 'user' as const, text: trimmed },
          { role: 'assistant' as const, text: payload.answer ?? '' },
        ].slice(-8));
        setQuestion('');
      } else if (payload.recommendation) {
        setRecommendation(payload.recommendation);
        // Stage 2, best effort: the same decision refined by what the guidance answer
        // found. If it fails, the answer stands with the stage-1 decision.
        const refined = await coordinate({ reportedEvidenceState: payload.recommendation.evidenceState })
          .then((result) => result.selection ?? null, () => null);
        if (refined) setDecision(refined);
      } else setAnswer(payload.answer ?? '');
      setModel(payload.model ?? null);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Ask failed');
    } finally {
      setPending(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    startTransition(() => {
      void submitAsk();
    });
  }

  function askSuggested(suggested: string) {
    setQuestion(suggested);
    startTransition(() => {
      void submitAsk(suggested);
    });
  }

  return (
    <div className="rounded-sm border border-[#2F3B52]/70 bg-[#111827]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2F3B52]/70 px-4 py-3">
        <div>
          <h3 className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#E5EDF7]">
            Ask This Project
          </h3>
          <p className="mt-1 text-[11px] text-[#94A3B8]">
            {generalMode ? 'Read-only, multi-step investigation. Qualification is pending.'
              : 'Read-only Claude explanation from scoped canonical project context.'}
          </p>
        </div>
        {model ? (
          <span className="rounded-sm border border-[#2F3B52]/70 px-2 py-1 text-[10px] uppercase tracking-[0.14em] text-[#94A3B8]">
            {model}
          </span>
        ) : null}
      </div>

      <div className="space-y-3 px-4 py-4">
        {(process.env.NODE_ENV !== 'production' || approvedModels.length > 1) ? (
          <div className="space-y-1">
            <label htmlFor="forgewing-model" className="text-[11px] text-[#CBD5E1]">
              {process.env.NODE_ENV === 'production' ? 'Model' : 'Model (local qualification preview)'}
            </label>
            <select id="forgewing-model" value={requestedModel} onChange={(event) => setRequestedModel(event.target.value)}
              disabled={pending} className="block rounded-sm border border-[#2F3B52]/70 bg-[#0B1020] px-2 py-1 text-xs text-[#E5EDF7]">
              <option value="">{defaultModel
                ? `${approvedModels.find((option) => option.id === defaultModel)?.label ?? defaultModel} — default`
                : 'Current configured model'}</option>
              {process.env.NODE_ENV === 'production'
                ? approvedModels.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)
                : <>
                  <option value="claude-sonnet-5-5">Sonnet 5.5 — intended default candidate</option>
                  <option value="claude-opus-5-5">Opus 5.5 — advanced reasoning candidate</option>
                </>}
            </select>
            {process.env.NODE_ENV !== 'production' && requestedModel
              ? <p className="text-[11px] text-[#94A3B8]">Qualification preview only. The capability will refuse this model until it is approved.</p> : null}
          </div>
        ) : null}
        <div className="flex gap-2" role="group" aria-label="ForgeWing Ask mode">
          <button type="button" onClick={() => { setGeneralMode(false); setError(null); }}
            aria-pressed={!generalMode}
            className="rounded-sm border border-[#2F3B52]/70 px-2 py-1 text-[11px] text-[#CBD5E1]">
            Project Ask
          </button>
          <button type="button" onClick={() => { setGeneralMode(true); setError(null); }}
            aria-pressed={generalMode}
            className="rounded-sm border border-[#2F3B52]/70 px-2 py-1 text-[11px] text-[#CBD5E1]">
            General investigation
          </button>
        </div>
        {generalMode ? (
          <div className="space-y-2" aria-live="polite">
            {investigationTurns.map((turn, index) => (
              <div key={index} className="rounded-sm border border-[#2F3B52]/70 bg-[#0B1020]/70 px-3 py-2">
                <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#94A3B8]">
                  {turn.role === 'user' ? 'You' : 'ForgeWing'}
                </p>
                <p className="whitespace-pre-wrap text-sm leading-6 text-[#DCE6F2]">{turn.text}</p>
              </div>
            ))}
            <p className="text-[11px] text-[#94A3B8]">
              General investigation is unavailable until its new request contract is qualified.
            </p>
          </div>
        ) : null}
        {focusFindingId ? (
          <p className="text-[11px] text-[#94A3B8]">Asking about the finding you opened.</p>
        ) : null}
        {!generalMode ? <div className="flex flex-wrap gap-2">
          {SUGGESTED_OPERATOR_QUESTIONS.map((suggested) => (
            <button
              key={suggested}
              type="button"
              disabled={pending}
              onClick={() => askSuggested(suggested)}
              className="rounded-sm border border-[#2F3B52]/70 px-2 py-1 text-[11px] text-[#CBD5E1] transition hover:border-[#3B82F6]/70 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {suggested}
            </button>
          ))}
        </div> : null}
        <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row">
          <input
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            maxLength={1200}
            placeholder={generalMode ? 'Ask ForgeWing to investigate across accessible evidence'
              : 'Ask for a read-only explanation of the current project truth'}
            className="min-w-0 flex-1 rounded-sm border border-[#2F3B52]/70 bg-[#0B1020] px-3 py-2 text-sm text-[#E5EDF7] outline-none placeholder:text-[#64748B] focus:border-[#3B82F6]/70"
          />
          <button
            type="submit"
            disabled={pending || question.trim().length === 0}
            className="rounded-sm border border-[#3B82F6]/40 bg-[#3B82F6]/10 px-4 py-2 text-[11px] font-bold uppercase tracking-[0.16em] text-[#93C5FD] transition hover:border-[#3B82F6]/70 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending ? 'Asking' : 'Ask'}
          </button>
        </form>

        {error ? (
          <div className="rounded-sm border border-[#EF4444]/40 bg-[#7F1D1D]/20 px-3 py-2 text-[11px] text-[#FCA5A5]">
            {error}
          </div>
        ) : null}

        {decision && coordinationNoticeLabel(decision) ? (
          <div role="status" className="rounded-sm border border-[#2F3B52]/70 bg-[#0B1020]/70 px-3 py-2 text-[11px] text-[#CBD5E1]">
            <p className="font-semibold text-[#E5EDF7]">{coordinationNoticeLabel(decision)}</p>
            <p>{decision.nextAction}</p>
          </div>
        ) : null}

        {!generalMode && recommendation ? <OperatorGuidanceCard recommendation={recommendation} /> : null}

        {improvementOffer(decision) === 'offer' ? (
          <button type="button" onClick={() => draftImprovement(lastStatement, decision?.improvement ?? null)}
            className="rounded-sm border border-[#2F3B52] px-2 py-1 text-[11px] text-[#C4B5FD]">
            Report this as a product issue
          </button>
        ) : null}

        {!generalMode && answer ? (
          <div className="rounded-sm border border-[#2F3B52]/70 bg-[#0B1020]/70 px-4 py-3">
            <p className="whitespace-pre-wrap text-sm leading-6 text-[#DCE6F2]">{answer}</p>
          </div>
        ) : null}

        <ImprovementRequestPanel projectId={projectId} draft={improvementDraft} />
      </div>
    </div>
  );
}
