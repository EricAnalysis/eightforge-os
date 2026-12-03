'use client';

import { startTransition, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { OperatorGuidanceCard } from '@/components/projects/OperatorGuidanceCard';
import { ForgewingImprovementPanel } from '@/components/projects/ForgewingImprovementPanel';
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
  const [investigationTurns, setInvestigationTurns] = useState<InvestigationTurn[]>([]);

  async function submitAsk(asked: string = question) {
    const trimmed = asked.trim();
    if (!trimmed) return;

    setPending(true);
    setError(null);
    setAnswer(null);
    setRecommendation(null);
    setModel(null);

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) throw new Error('Authentication required.');

      const response = await fetch(generalMode
        ? `/api/projects/${projectId}/forgewing` : `/api/projects/${projectId}/ask`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(generalMode
          ? { question: trimmed, history: investigationTurns.slice(-8) }
          : projectAskRequestBody(trimmed, focusFindingId)),
      });
      const payload = (await response.json().catch(() => ({}))) as ProjectAskResponse;
      if (!response.ok) {
        throw new Error(getProjectAskErrorMessage(payload));
      }

      if (generalMode) {
        setInvestigationTurns((prior) => [...prior,
          { role: 'user' as const, text: trimmed },
          { role: 'assistant' as const, text: payload.answer ?? '' },
        ].slice(-8));
        setQuestion('');
      } else if (payload.recommendation) setRecommendation(payload.recommendation);
      else setAnswer(payload.answer ?? '');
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

        {!generalMode && recommendation ? <OperatorGuidanceCard recommendation={recommendation} /> : null}

        {!generalMode && answer ? (
          <div className="rounded-sm border border-[#2F3B52]/70 bg-[#0B1020]/70 px-4 py-3">
            <p className="whitespace-pre-wrap text-sm leading-6 text-[#DCE6F2]">{answer}</p>
          </div>
        ) : null}

        <ForgewingImprovementPanel projectId={projectId} />
      </div>
    </div>
  );
}
