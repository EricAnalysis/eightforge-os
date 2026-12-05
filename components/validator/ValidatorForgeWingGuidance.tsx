'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Loader2, Sparkles } from 'lucide-react';
import { OperatorGuidanceCard } from '@/components/projects/OperatorGuidanceCard';
import type { OperatorRecommendation } from '@/lib/projectIntelligence/operatorRecommendation';
import type { CanonicalProjectTruthDocumentInput } from '@/lib/projectFacts';
import { supabase } from '@/lib/supabaseClient';
import { isApprovalBlocker } from '@/lib/validator/findingSemantics';
import type { ValidationEvidence, ValidationFinding } from '@/types/validator';

type ValidatorForgeWingGuidanceProps = {
  projectId: string;
  finding: ValidationFinding;
  evidence: readonly ValidationEvidence[];
  documents: readonly CanonicalProjectTruthDocumentInput[];
  hasExecutionItem: boolean;
  hasLinkedDecision: boolean;
  isDiagnosticFromAttempt: boolean;
  requiresSourceUpload: boolean;
  askHref: string;
};

const QUICK_PROMPTS = [
  'Why is this flagged and what am I missing?',
  'Which document governs this check?',
  'What must happen before approval clears?',
] as const;

function buildDeterministicGuidanceSummary(params: {
  finding: ValidationFinding;
  evidence: readonly ValidationEvidence[];
  documents: readonly CanonicalProjectTruthDocumentInput[];
  hasExecutionItem: boolean;
  hasLinkedDecision: boolean;
  isDiagnosticFromAttempt: boolean;
  requiresSourceUpload: boolean;
}): {
  evidenceStatus: string;
  sourceActionRequired: string;
  approvalPrerequisite: string;
} {
  const {
    finding,
    evidence,
    documents,
    hasExecutionItem,
    hasLinkedDecision,
    isDiagnosticFromAttempt,
    requiresSourceUpload,
  } = params;

  const docIds = new Set(
    evidence.map((entry) => entry.source_document_id).filter((id): id is string => Boolean(id)),
  );
  const evidenceStatus =
    evidence.length === 0
      ? 'No finding-level document or row evidence was persisted for this check. Inspect the project source documents below before making a decision.'
      : `${evidence.length} structured evidence record${evidence.length === 1 ? '' : 's'} linked across ${Math.max(1, docIds.size)} source reference${docIds.size === 1 ? '' : 's'}.`;

  let sourceActionRequired: string;
  if (isDiagnosticFromAttempt) {
    sourceActionRequired =
      'Resolve the underlying document authority or extraction blocker first — repeating Revalidate without changing source inputs will produce the same refusal.';
  } else if (requiresSourceUpload) {
    sourceActionRequired =
      documents.length > 0
        ? 'Confirm whether the required source document is already linked under Project Documents or upload the missing governing document directly from the panel.'
        : 'Upload the required source document directly from Validator, wait for extraction, and then revalidate.';
  } else if (finding.rule_id === 'FINANCIAL_RATE_CODE_MISSING') {
    sourceActionRequired =
      'Link the invoice line to the matching contract rate code in the Decision & Execution panel, or correct the source invoice/rate schedule.';
  } else if (hasExecutionItem) {
    sourceActionRequired =
      'Review the governing contract and actual value below. Use Confirm or Override directly in Execution, or correct the source document before finalizing Correct.';
  } else if (hasLinkedDecision) {
    sourceActionRequired =
      'Record your review disposition (Hold, Escalate, or Review Feedback) directly in the panel, or resolve the underlying source document so a completed validation run can sync an authoritative execution item.';
  } else {
    sourceActionRequired =
      'Inspect the source documents tied to this subject and update canonical truth if needed before revalidating.';
  }

  const approvalPrerequisite = isDiagnosticFromAttempt
    ? 'A completed validation run (not a failed or refused diagnostic attempt) is required before approval eligibility can settle.'
    : isApprovalBlocker(finding)
      ? 'Blocks project approval until the underlying source truth is corrected and revalidated, or an authorized Execution outcome is recorded.'
      : 'Review-level check — confirm whether source adjustment or review disposition is needed before final sign-off.';

  return { evidenceStatus, sourceActionRequired, approvalPrerequisite };
}

/**
 * Contextual ForgeWing investigation and guidance embedded directly inside
 * the Validator Investigation pane. Provides instant deterministic guidance
 * and on-demand calls to the existing /api/projects/[id]/ask operator_guidance endpoint.
 */
export function ValidatorForgeWingGuidance({
  projectId,
  finding,
  evidence,
  documents,
  hasExecutionItem,
  hasLinkedDecision,
  isDiagnosticFromAttempt,
  requiresSourceUpload,
  askHref,
}: ValidatorForgeWingGuidanceProps) {
  const [loading, setLoading] = useState(false);
  const [activePrompt, setActivePrompt] = useState<string | null>(null);
  const [recommendation, setRecommendation] = useState<OperatorRecommendation | null>(null);
  const [fallbackAnswer, setFallbackAnswer] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(false);
    setActivePrompt(null);
    setRecommendation(null);
    setFallbackAnswer(null);
    setError(null);
  }, [finding.id]);

  const summary = buildDeterministicGuidanceSummary({
    finding,
    evidence,
    documents,
    hasExecutionItem,
    hasLinkedDecision,
    isDiagnosticFromAttempt,
    requiresSourceUpload,
  });

  async function askForgeWing(question: string) {
    setLoading(true);
    setActivePrompt(question);
    setError(null);
    setRecommendation(null);
    setFallbackAnswer(null);

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) {
        setError('Sign in to request live ForgeWing guidance.');
        return;
      }

      const res = await fetch(`/api/projects/${projectId}/ask`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          question,
          mode: 'operator_guidance',
          findingId: finding.id,
        }),
      });
      const body = await res.json().catch(() => null) as {
        recommendation?: OperatorRecommendation | null;
        answer?: string;
        error?: string;
      } | null;

      if (!res.ok) {
        setError(body?.error ?? 'ForgeWing guidance is unavailable right now. Use the structured guidance above.');
        return;
      }

      if (body?.recommendation) {
        setRecommendation(body.recommendation);
      } else if (typeof body?.answer === 'string' && body.answer.trim()) {
        setFallbackAnswer(body.answer.trim());
      } else {
        setError('ForgeWing returned no additional guidance beyond the deterministic checklist above.');
      }
    } catch {
      setError('Could not reach ForgeWing guidance service.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <section
      data-testid="validator-forgewing-guidance"
      className="rounded-xl border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a10)] p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg border border-[var(--ef-purple-border)] bg-[var(--ef-background-secondary)] text-[var(--ef-purple-accent)]">
            <Sparkles className="h-3.5 w-3.5" />
          </span>
          <div>
            <p className="text-[11.5px] font-semibold text-[var(--ef-text-primary)]">
              ForgeWing · Resolution Guidance
            </p>
            <p className="text-[11px] text-[var(--ef-text-muted)]">
              Advisory only — never changes canonical truth or approves automatically
            </p>
          </div>
        </div>
        <Link
          href={askHref}
          className="text-[11.5px] font-semibold text-[var(--ef-purple-accent)] underline underline-offset-2 hover:text-[var(--ef-text-primary)]"
        >
          Open in ForgeWing →
        </Link>
      </div>

      <dl className="mt-3 grid gap-2 text-[12px] leading-relaxed">
        <div className="rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] px-3 py-2">
          <dt className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">
            Evidence Readiness
          </dt>
          <dd className="mt-0.5 text-[var(--ef-text-secondary)]">{summary.evidenceStatus}</dd>
        </div>
        <div className="rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] px-3 py-2">
          <dt className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">
            Recommended Resolution Path
          </dt>
          <dd className="mt-0.5 text-[var(--ef-text-primary)]">{summary.sourceActionRequired}</dd>
        </div>
        <div className="rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] px-3 py-2">
          <dt className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">
            Approval Prerequisite
          </dt>
          <dd className="mt-0.5 text-[var(--ef-text-secondary)]">{summary.approvalPrerequisite}</dd>
        </div>
      </dl>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        {QUICK_PROMPTS.map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => void askForgeWing(prompt)}
            disabled={loading}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
              activePrompt === prompt && loading
                ? 'border-[var(--ef-purple-primary)] bg-[var(--ef-purple-primary-a18)] text-[var(--ef-text-primary)]'
                : 'border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] text-[var(--ef-text-secondary)] hover:border-[var(--ef-purple-border)] hover:text-[var(--ef-text-primary)]'
            }`}
          >
            {activePrompt === prompt && loading ? (
              <Loader2 className="h-3 w-3 animate-spin text-[var(--ef-purple-accent)]" />
            ) : (
              <Sparkles className="h-3 w-3 text-[var(--ef-purple-accent)]" />
            )}
            <span>{prompt}</span>
          </button>
        ))}
      </div>

      {error ? (
        <p className="mt-2.5 rounded-lg border border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] px-3 py-2 text-[12px] text-[var(--ef-warning)]">
          {error}
        </p>
      ) : null}

      {recommendation ? (
        <div className="mt-3">
          <OperatorGuidanceCard recommendation={recommendation} />
        </div>
      ) : fallbackAnswer ? (
        <div className="mt-3 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--ef-text-primary)]">
          {fallbackAnswer}
        </div>
      ) : null}
    </section>
  );
}
