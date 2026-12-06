'use client';

import { FormEvent, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Sparkles } from 'lucide-react';
import { AskEightForgeResponsePanel } from '@/components/platform/AskEightForgeResponsePanel';
import { scopeLabel as formatScopeLabel, type AskScope } from '@/lib/ask/globalCommand';
import { useAskDispatch } from '@/lib/ask/useAskDispatch';

type AskScopeEntryProps = {
  scope: Extract<AskScope, 'portfolio' | 'intelligence'>;
  scopeLabel: string;
  placeholder: string;
  chips: string[];
  compact?: boolean;
};

export function AskScopeEntry({
  scope,
  scopeLabel,
  placeholder,
  chips,
  compact = false,
}: AskScopeEntryProps) {
  const pathname = usePathname();
  const [draft, setDraft] = useState('');
  const { contract, submit, dismiss } = useAskDispatch(pathname);
  const inputPlaceholder =
    placeholder ||
    (scope === 'portfolio'
      ? 'Ask ForgeWing across projects, approvals, exposure, and vendor risk…'
      : 'Ask ForgeWing about recurring patterns, overrides, and quality signals…');

  function submitQuestion(question: string) {
    const trimmed = question.trim();
    if (!trimmed) return;
    setDraft(trimmed);
    submit(trimmed, scope);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submitQuestion(draft);
  }

  return (
    <section className={`ef-fw-surface ${compact ? 'px-4 py-3.5' : 'p-4 sm:p-5'}`}>
      <form onSubmit={handleSubmit} className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
        <div className="flex shrink-0 items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-[var(--ef-fw-border)] bg-[var(--ef-purple-primary-a12)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--ef-purple-accent)]">
            <Sparkles className="h-3.5 w-3.5" />
            <span>ForgeWing · {scopeLabel}</span>
          </span>
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row">
          <div className="relative min-w-0 flex-1">
            <input
              type="text"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={inputPlaceholder}
              className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-inset)] py-2 pl-3.5 pr-24 text-[13px] text-[var(--ef-text-primary)] outline-none transition placeholder:text-[var(--ef-text-muted)] focus:border-[var(--ef-purple-primary)]"
            />
            <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ef-text-muted)]">
              {formatScopeLabel(scope)}
            </span>
          </div>
          <button
            type="submit"
            disabled={draft.trim().length === 0}
            className="ef-btn-primary shrink-0 rounded-lg px-4 py-2 text-[12px] disabled:cursor-not-allowed disabled:opacity-50"
          >
            Ask ForgeWing
          </button>
        </div>
      </form>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {chips.map((chip) => (
          <button
            key={chip}
            type="button"
            onClick={() => submitQuestion(chip)}
            className="rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-2.5 py-1 text-left text-[11.5px] font-medium text-[var(--ef-text-secondary)] transition hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-purple-primary-a10)] hover:text-[var(--ef-text-primary)]"
          >
            {chip}
          </button>
        ))}
      </div>

      {contract ? (
        <AskEightForgeResponsePanel
          contract={contract}
          onDismiss={dismiss}
          className="mt-3.5 shadow-none"
        />
      ) : null}
    </section>
  );
}
