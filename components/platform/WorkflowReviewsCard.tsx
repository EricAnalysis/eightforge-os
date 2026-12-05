'use client';

// Entry point to the Workflow Assessment review queue, shown on the workflows
// hub.
//
// Deliberately a separate card rather than rows merged into the task list.
// A task is operational work to perform; an assessment review is a
// system-design decision to make. Mixing them would blur two different objects
// the moment either one grows.
//
// The card hides itself for anyone who cannot review. Eligibility is decided by
// the server on every request — hiding an entry point is a courtesy, not a
// control — so there is no reason to advertise a queue the operator would be
// refused at.

import { useEffect, useState } from 'react';
import Link from 'next/link';

import { supabase } from '@/lib/supabaseClient';
import { useUiPreferences } from '@/components/platform/UiPreferencesContext';

type CardState =
  | { kind: 'hidden' }
  | { kind: 'ready'; pending: number };

export function WorkflowReviewsCard() {
  const { isPlatformOwner } = useUiPreferences();
  const [state, setState] = useState<CardState>({ kind: 'hidden' });

  useEffect(() => {
    if (!isPlatformOwner) {
      setState({ kind: 'hidden' });
      return;
    }
    let cancelled = false;

    void (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) return;

      try {
        const response = await fetch('/api/internal/workflow-assessments/review-queue', {
          headers: { authorization: `Bearer ${token}` },
        });
        // 403 means this operator is not a reviewer; stay hidden rather than
        // offering a link that would refuse them.
        if (!response.ok || cancelled) return;
        const body = await response.json() as { rows?: unknown[] };
        if (!cancelled) {
          setState({ kind: 'ready', pending: body.rows?.length ?? 0 });
        }
      } catch {
        // A queue that cannot be reached is not worth an error on someone
        // else's page; the reviews surface reports its own failures.
      }
    })();

    return () => { cancelled = true; };
  }, [isPlatformOwner]);

  if (state.kind === 'hidden') return null;

  return (
    <section className="ef-intel-hero flex flex-wrap items-center justify-between gap-4 p-5">
      <div className="min-w-0">
        <div className="mb-1.5 flex items-center gap-2">
          <span className="inline-flex rounded-full border border-dashed border-[var(--ef-fw-border)] bg-[var(--ef-purple-primary-a12)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--ef-purple-accent)]">
            ForgeWing FDE &amp; Engineering
          </span>
        </div>
        <h2 className="ef-display text-[15.5px] font-semibold text-[var(--ef-text-primary)]">
          Workflow Reviews
        </h2>
        <p className="mt-0.5 text-[13px] font-medium text-[var(--ef-text-primary)]">
          {state.pending === 0
            ? 'No assessments waiting for review'
            : `${state.pending} assessment${state.pending === 1 ? '' : 's'} waiting for review`}
        </p>
        <p className="mt-0.5 text-[12px] text-[var(--ef-text-muted)]">
          Review ForgeWing-generated workflow specifications and platform-owner improvement signals.
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <Link
          href="/platform/workflows/reviews"
          className="ef-btn-primary rounded-lg px-3.5 py-2 text-[12.5px]"
        >
          Review assessments →
        </Link>
        {/* Same platform-review authority (B8.3c). */}
        <Link
          href="/platform/workflows/improvement-signals"
          className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--ef-text-primary)] transition hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-hover)]"
        >
          Triage improvement signals →
        </Link>
      </div>
    </section>
  );
}
