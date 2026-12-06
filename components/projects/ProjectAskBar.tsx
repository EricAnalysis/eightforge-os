'use client';

import { startTransition, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { OperatorGuidanceCard } from '@/components/projects/OperatorGuidanceCard';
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

      const response = await fetch(`/api/projects/${projectId}/ask`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(projectAskRequestBody(trimmed, focusFindingId)),
      });
      const payload = (await response.json().catch(() => ({}))) as ProjectAskResponse;
      if (!response.ok) {
        throw new Error(getProjectAskErrorMessage(payload));
      }

      if (payload.recommendation) setRecommendation(payload.recommendation);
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
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12.5px] text-[var(--ef-text-secondary)]">
          Read-only ForgeWing explanation from scoped canonical project context.
        </p>
        {model ? (
          <span className="ef-evidence-chip">
            {model}
          </span>
        ) : null}
      </div>

      {focusFindingId ? (
        <p className="text-[12px] font-medium text-[var(--ef-purple-accent)]">
          Asking about the finding you opened.
        </p>
      ) : null}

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

      <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row">
        <input
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          maxLength={1200}
          placeholder="Ask for a read-only explanation of the current project truth"
          className="min-w-0 flex-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-inset)] px-3.5 py-2 text-[13.5px] text-[var(--ef-text-primary)] outline-none placeholder:text-[var(--ef-text-muted)] focus:border-[var(--ef-purple-primary)]"
        />
        <button
          type="submit"
          disabled={pending || question.trim().length === 0}
          className="ef-btn-primary rounded-lg px-4 py-2 text-[12.5px] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending ? 'Asking…' : 'Ask'}
        </button>
      </form>

      {error ? (
        <div className="rounded-xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--ef-critical)]">
          {error}
        </div>
      ) : null}

      {recommendation ? <OperatorGuidanceCard recommendation={recommendation} /> : null}

      {answer ? (
        <div className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] px-4 py-3.5">
          <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-[var(--ef-text-primary)]">
            {answer}
          </p>
        </div>
      ) : null}
    </div>
  );
}
