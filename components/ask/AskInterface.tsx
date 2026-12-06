'use client';

import { startTransition, useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { AskResponsePanel } from '@/components/ask/AskResponsePanel';
import type { ProjectQueryContext } from '@/lib/projectQuery/executeProjectQuery';
import { decodePortfolioHandoffContext, type PortfolioHandoffContext } from '@/lib/ask/portfolioHandoffContext';
import type { AskResponse } from '@/lib/ask/types';
import { supabase } from '@/lib/supabaseClient';

type AskInterfaceProps = {
  projectId: string;
  title?: string;
  context?: ProjectQueryContext;
};

export function AskInterface({
  projectId,
  title = 'Structured Truth Query',
}: AskInterfaceProps) {
  const [draft, setDraft] = useState('');
  const searchParams = useSearchParams();
  const [handoffContext, setHandoffContext] = useState<PortfolioHandoffContext | null>(null);
  const [response, setResponse] = useState<AskResponse | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const decoded = decodePortfolioHandoffContext(searchParams.get('portfolioHandoff'));
    if (!decoded || decoded.projectId !== projectId) return;
    setHandoffContext(decoded);
    setDraft(decoded.suggestedProjectQuery);
  }, [projectId, searchParams]);

  async function submitQuestion(question: string) {
    const trimmed = question.trim();
    if (!trimmed) return;

    setPending(true);
    setError(null);
    setResponse(null);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) throw new Error('Authentication required.');

      const result = await fetch('/api/ask/project', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          projectId,
          question: trimmed,
          handoffContext,
        }),
      });
      const payload = await result.json().catch(() => ({}));
      if (!result.ok) {
        throw new Error((payload as { error?: string }).error ?? 'Query failed');
      }
      setResponse(payload as AskResponse);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Query failed');
    } finally {
      setPending(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    startTransition(() => {
      void submitQuestion(draft);
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12.5px] text-[var(--ef-text-secondary)]">
          Deterministic single-shot lookup across extracted facts, validator findings, decisions, and governing documents.
        </p>
        <span className="ef-evidence-chip">
          {title}
        </span>
      </div>

      {handoffContext ? (
        <div className="rounded-xl border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a10)] px-3.5 py-2.5">
          <p className="text-[11px] font-semibold text-[var(--ef-purple-accent)]">
            Opened from Portfolio: {handoffContext.signalReason}
          </p>
          <p className="mt-1 text-[12px] text-[var(--ef-text-secondary)]">
            Suggested query: {handoffContext.suggestedProjectQuery}
          </p>
        </div>
      ) : null}

      <form onSubmit={handleSubmit} className="space-y-2.5">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="contract ceiling · invoice 2026-003 · rate 6A · /signal blockers"
            className="min-w-0 flex-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-inset)] px-3.5 py-2 text-[13.5px] text-[var(--ef-text-primary)] outline-none placeholder:text-[var(--ef-text-muted)] focus:border-[var(--ef-purple-primary)]"
          />
          <button
            type="submit"
            disabled={pending || draft.trim().length === 0}
            className="ef-btn-primary shrink-0 rounded-lg px-4 py-2 text-[12.5px] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending ? 'Querying…' : 'Run Query'}
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(['contract ceiling', '/signal blockers', 'list blocked documents'] as const).map((example) => (
            <button
              key={example}
              type="button"
              disabled={pending}
              onClick={() => {
                setDraft(example);
                startTransition(() => {
                  void submitQuestion(example);
                });
              }}
              className="rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-2.5 py-1 font-mono text-[11px] text-[var(--ef-text-secondary)] transition hover:border-[var(--ef-purple-border)] hover:text-[var(--ef-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {example}
            </button>
          ))}
        </div>
        <p className="text-[11.5px] text-[var(--ef-text-muted)]">
          Precedence applied across extracted facts, validator findings, decisions, and project documents.
        </p>
      </form>

      {error ? (
        <div className="rounded-xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--ef-critical)]">
          {error}
        </div>
      ) : null}

      {response ? (
        <AskResponsePanel
          response={response}
          projectId={projectId}
          pending={pending}
          onSelectFollowup={(question) => {
            setDraft(question);
            startTransition(() => {
              void submitQuestion(question);
            });
          }}
        />
      ) : null}
    </div>
  );
}
