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
// The ForgeWing conversation API route (an HTTP path, not a module import).
function forgewingApiRoute(projectId: string): string {
  return `/api/projects/${projectId}/forgewing`;
}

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
      return { url: forgewingApiRoute(projectId), body: { question, history: history.slice(-8), ...selection }, kind: 'investigation' };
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
  // Empty = the capability's configured default (Sonnet 5.5). Any other value is an
  // explicit selection; the capability route checks its own approved list again.
  const [requestedModel, setRequestedModel] = useState('');
  const [approvedModels, setApprovedModels] = useState<ApprovedModelOption[]>([]);
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [investigationTurns, setInvestigationTurns] = useState<InvestigationTurn[]>([]);
  const [decision, setDecision] = useState<CoordinationDecision | null>(null);
  const [improvementDraft, setImprovementDraft] = useState<ImprovementDraft | null>(null);
  const [lastStatement, setLastStatement] = useState('');

  useEffect(() => {
    let active = true;
    void (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) return;
      const response = await fetch(`${forgewingApiRoute(projectId)}/models`, {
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
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12.5px] text-[var(--ef-text-secondary)]">
          {generalMode
            ? 'Multi-step project investigation across accessible evidence. Qualification status follows server policy.'
            : 'Scoped ForgeWing explanation, guidance, and next-action recommendations grounded in canonical project truth.'}
        </p>
        {model ? (
          <span className="ef-evidence-chip">
            {model}
          </span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div
          className="inline-flex rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] p-0.5"
          role="group"
          aria-label="ForgeWing Ask mode"
        >
          <button
            type="button"
            onClick={() => {
              setGeneralMode(false);
              setError(null);
            }}
            aria-pressed={!generalMode}
            className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition ${
              !generalMode
                ? 'bg-[var(--ef-surface-elevated)] font-semibold text-[var(--ef-text-primary)] shadow-[var(--ef-rim-light)]'
                : 'text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
            }`}
          >
            Project Ask
          </button>
          <button
            type="button"
            onClick={() => {
              setGeneralMode(true);
              setError(null);
            }}
            aria-pressed={generalMode}
            className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition ${
              generalMode
                ? 'bg-[var(--ef-surface-elevated)] font-semibold text-[var(--ef-text-primary)] shadow-[var(--ef-rim-light)]'
                : 'text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
            }`}
          >
            General investigation
          </button>
        </div>

        {approvedModels.length > 1 ? (
          <div className="flex items-center gap-2">
            <label htmlFor="forgewing-model" className="text-[12px] font-medium text-[var(--ef-text-muted)]">
              Model
            </label>
            <select
              id="forgewing-model"
              value={requestedModel}
              onChange={(event) => setRequestedModel(event.target.value)}
              disabled={pending}
              className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-inset)] px-2.5 py-1 text-[12px] text-[var(--ef-text-primary)] outline-none focus:border-[var(--ef-purple-primary)]"
            >
              <option value="">
                {defaultModel
                  ? `${approvedModels.find((option) => option.id === defaultModel)?.label ?? defaultModel} — default`
                  : 'Current configured model'}
              </option>
              {approvedModels
                .filter((option) => option.id !== defaultModel)
                .map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
            </select>
          </div>
        ) : null}
      </div>

      {generalMode ? (
        <div className="space-y-2" aria-live="polite">
          {investigationTurns.map((turn, index) => (
            <div
              key={index}
              className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] px-3.5 py-2.5"
            >
              <p className="text-[11px] font-semibold text-[var(--ef-purple-accent)]">
                {turn.role === 'user' ? 'Operator' : 'ForgeWing'}
              </p>
              <p className="mt-1 whitespace-pre-wrap text-[13.5px] leading-relaxed text-[var(--ef-text-primary)]">
                {turn.text}
              </p>
            </div>
          ))}
          <p className="text-[12px] text-[var(--ef-text-muted)]">
            General investigation is unavailable until its new request contract is qualified.
          </p>
        </div>
      ) : null}

      {focusFindingId ? (
        <p className="text-[12px] font-medium text-[var(--ef-purple-accent)]">
          Asking about the finding you opened.
        </p>
      ) : null}

      {!generalMode ? (
        <div className="flex flex-wrap gap-1.5">
          {SUGGESTED_OPERATOR_QUESTIONS.map((suggested) => (
            <button
              key={suggested}
              type="button"
              disabled={pending}
              onClick={() => askSuggested(suggested)}
              className="rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-2.5 py-1 text-[12px] text-[var(--ef-text-secondary)] transition hover:border-[var(--ef-purple-border)] hover:text-[var(--ef-text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {suggested}
            </button>
          ))}
        </div>
      ) : null}

      <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row">
        <input
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          maxLength={1200}
          placeholder={
            generalMode
              ? 'Ask ForgeWing to investigate across accessible evidence...'
              : 'Ask ForgeWing to explain blockers, contract authority, or next operator steps...'
          }
          className="min-w-0 flex-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-inset)] px-3.5 py-2 text-[13.5px] text-[var(--ef-text-primary)] outline-none placeholder:text-[var(--ef-text-muted)] focus:border-[var(--ef-purple-primary)]"
        />
        <button
          type="submit"
          disabled={pending || question.trim().length === 0}
          className="ef-btn-primary rounded-lg px-4 py-2 text-[12.5px] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending ? 'Investigating…' : 'Ask ForgeWing'}
        </button>
      </form>

      {error ? (
        <div className="rounded-xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--ef-critical)]">
          {error}
        </div>
      ) : null}

      {decision && coordinationNoticeLabel(decision) ? (
        <div
          role="status"
          className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-3.5 py-2.5 text-[12.5px] text-[var(--ef-text-secondary)]"
        >
          <p className="font-semibold text-[var(--ef-text-primary)]">{coordinationNoticeLabel(decision)}</p>
          <p className="mt-0.5">{decision.nextAction}</p>
        </div>
      ) : null}

      {!generalMode && recommendation ? <OperatorGuidanceCard recommendation={recommendation} /> : null}

      {improvementOffer(decision) === 'offer' ? (
        <button
          type="button"
          onClick={() => draftImprovement(lastStatement, decision?.improvement ?? null)}
          className="rounded-lg border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a10)] px-3 py-1.5 text-[12px] font-semibold text-[var(--ef-purple-accent)] transition hover:bg-[var(--ef-purple-primary-a18)]"
        >
          Report this as a product issue
        </button>
      ) : null}

      {!generalMode && answer ? (
        <div className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] px-4 py-3.5">
          <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-[var(--ef-text-primary)]">
            {answer}
          </p>
        </div>
      ) : null}

      <ImprovementRequestPanel projectId={projectId} draft={improvementDraft} />
    </div>
  );
}
