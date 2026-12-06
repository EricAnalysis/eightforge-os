'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { AskScopeEntry } from '@/components/platform/AskScopeEntry';
import {
  summarizeFeedbackReasons,
  summarizeLowTrustModes,
  summarizeReviewDocumentTypes,
  type AggregateCount,
} from '@/lib/ask/aggregateSummaries';
import { useCurrentOrg } from '@/lib/useCurrentOrg';
import { useOperationalModel } from '@/lib/useOperationalModel';

export default function ReviewsPage() {
  const { organization, loading: orgLoading } = useCurrentOrg();
  const { data: operationalModel, loading, error } =
    useOperationalModel(!orgLoading && !!organization?.id);

  const lowTrustModes = useMemo(
    () => summarizeLowTrustModes(operationalModel?.intelligence.low_trust_documents ?? []),
    [operationalModel],
  );

  const feedbackReasons = useMemo(
    () => summarizeFeedbackReasons(operationalModel?.intelligence.recent_feedback_exceptions ?? []),
    [operationalModel],
  );

  const documentTypesNeedingReview = useMemo(
    () => summarizeReviewDocumentTypes(operationalModel?.intelligence.needs_review_documents ?? []),
    [operationalModel],
  );

  return (
    <div className="mx-auto max-w-[1440px] space-y-6 px-4 py-6 pb-12 sm:px-6 lg:px-8">
      <section className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-3xl">
          <p className="text-[12px] font-semibold text-[var(--ef-purple-accent)]">
            ForgeWing · Operational Intelligence
          </p>
          <h1 className="ef-display mt-1 text-[26px] font-bold tracking-tight text-[var(--ef-text-primary)]">
            Operational Intelligence
          </h1>
          <p className="mt-1 text-[13.5px] text-[var(--ef-text-secondary)]">
            Cross-project pattern, extraction quality, human override, and improvement signals derived strictly from persisted operational records.
          </p>
        </div>

        <Link
          href="/platform/portfolio#portfolio-diagnostics-heading"
          className="inline-flex items-center rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--ef-text-primary)] transition hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-hover)]"
        >
          Open Portfolio Diagnostics →
        </Link>
      </section>

      <AskScopeEntry
        scope="intelligence"
        scopeLabel="Intelligence"
        placeholder="Ask ForgeWing about recurring patterns, extraction quality, overrides, and improvement signals..."
        chips={[
          'What issues keep recurring?',
          'Which rule fails most often?',
          'Which document type needs the most review?',
          'Where are humans overriding facts?',
          'What extraction mode is least reliable?',
          'What should we improve first?',
        ]}
      />

      {error ? (
        <div className="rounded-xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-4 py-3">
          <p className="text-[12.5px] font-medium text-[var(--ef-critical)]">{error}</p>
        </div>
      ) : null}

      <section className="space-y-3">
        <div>
          <h2 className="ef-display text-[15px] font-semibold text-[var(--ef-text-primary)]">
            Live Operational Aggregates
          </h2>
          <p className="mt-0.5 text-[12.5px] text-[var(--ef-text-muted)]">
            Deterministic counts sourced from the current operational model.
          </p>
        </div>

        <div className="grid gap-4 lg:grid-cols-3">
          <PatternSection
            title="Review Bottlenecks by Document Type"
            description="Current document types represented in records waiting for review."
            loading={loading}
            items={documentTypesNeedingReview}
            emptyCopy="No document-type review bottleneck can be calculated yet because no linked documents currently need review."
          />

          <PatternSection
            title="Document Extraction Quality Signals"
            description="Current low-trust extraction modes flagged by the operational model."
            loading={loading}
            items={lowTrustModes}
            emptyCopy="No extraction reliability trend is available yet because extraction confidence history is incomplete."
          />

          <PatternSection
            title="Human Override & Feedback Patterns"
            description="Recent correction, escalation, and review-error categories from persisted feedback."
            loading={loading}
            items={feedbackReasons}
            emptyCopy="No human override trend is available yet because no override or correction events were found."
          />
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="ef-display text-[15px] font-semibold text-[var(--ef-text-secondary)]">
            Additional Signal Feeds (Not Yet Wired to This View)
          </h2>
          <p className="mt-0.5 text-[12.5px] text-[var(--ef-text-muted)]">
            Historical trend series remain intentionally blank until authoritative telemetry snapshots are connected.
          </p>
        </div>

        <div className="grid gap-4 lg:grid-cols-3">
          <EmptyPatternSection
            title="Rule Failure Leaderboard"
            description="No recurring validation pattern can be calculated yet because validator history is unavailable to this page."
          />

          <EmptyPatternSection
            title="Project Trend Signals"
            description="No project trend signal is shown because historical validation or readiness snapshots are not wired here."
          />

          <EmptyPatternSection
            title="Audit-Driven Operational Recommendations"
            description="No recommendation is generated because this pass does not derive recommendations beyond deterministic exposed aggregates."
          />
        </div>
      </section>
    </div>
  );
}

function PatternSection({
  title,
  description,
  loading,
  items,
  emptyCopy,
}: {
  title: string;
  description: string;
  loading: boolean;
  items: AggregateCount[];
  emptyCopy: string;
}) {
  return (
    <section className="ef-precision-card flex flex-col p-5">
      <div className="mb-3.5 border-b border-[var(--ef-border-subtle-a80)] pb-3">
        <h3 className="ef-display text-[14.5px] font-semibold text-[var(--ef-text-primary)]">{title}</h3>
        <p className="mt-1 text-[12px] leading-relaxed text-[var(--ef-text-muted)]">{description}</p>
      </div>

      {loading ? (
        <div className="space-y-2">
          <div className="ef-skeleton h-9 w-full" />
          <div className="ef-skeleton h-9 w-3/4" />
        </div>
      ) : items.length === 0 ? (
        <p className="text-[12.5px] leading-relaxed text-[var(--ef-text-muted)]">{emptyCopy}</p>
      ) : (
        <div className="space-y-2">
          {items.map((item) => (
            <div
              key={item.label}
              className="flex items-center justify-between gap-3 rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] px-3.5 py-2.5"
            >
              <span className="text-[13px] font-medium capitalize text-[var(--ef-text-primary)]">{item.label}</span>
              <span className="ef-tabular rounded-full border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] px-2.5 py-0.5 text-[11.5px] font-semibold text-[var(--ef-purple-accent)]">
                {item.value}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function EmptyPatternSection({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <section className="rounded-xl border border-dashed border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)]/70 p-4">
      <h3 className="text-[13.5px] font-semibold text-[var(--ef-text-secondary)]">{title}</h3>
      <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--ef-text-muted)]">{description}</p>
    </section>
  );
}
