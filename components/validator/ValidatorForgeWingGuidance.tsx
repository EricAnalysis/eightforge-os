'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Loader2, Sparkles } from 'lucide-react';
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
  'What am I missing?',
  'Which document governs this?',
  'What clears approval?',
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
  established: string;
  recommended: string;
  prerequisite: string;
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
  const established =
    evidence.length === 0
      ? 'No finding-level document or row anchor was saved with this check. Verify against the project source documents before deciding.'
      : `${evidence.length} structured evidence record${evidence.length === 1 ? '' : 's'} linked across ${Math.max(1, docIds.size)} source reference${docIds.size === 1 ? '' : 's'}.`;

  let recommended: string;
  if (isDiagnosticFromAttempt) {
    recommended =
      'Resolve the underlying document authority or extraction blocker first—revalidating without changing source inputs will produce the same refusal.';
  } else if (requiresSourceUpload) {
    recommended =
      documents.length > 0
        ? 'Confirm whether the required source document is already linked to this project, or attach the missing document and revalidate.'
        : 'Attach the required source document directly from Validator, wait for extraction, and revalidate.';
  } else if (finding.rule_id === 'FINANCIAL_RATE_CODE_MISSING') {
    recommended =
      'Link this invoice line to the matching contract rate code below, or correct the source invoice or rate schedule.';
  } else if (hasExecutionItem) {
    recommended =
      'Confirm or Override directly below, or update the governing source document before finalizing Correct.';
  } else if (hasLinkedDecision) {
    recommended =
      'Hold, escalate, or record your review rationale below; approval-impacting finalization completes once a clean validation run syncs an execution item.';
  } else {
    recommended =
      'Inspect the linked source documents and update source facts if needed before revalidating.';
  }

  const prerequisite = isDiagnosticFromAttempt
    ? 'Requires a completed validation run before approval eligibility can settle.'
    : isApprovalBlocker(finding)
      ? 'Blocks project approval until corrected and revalidated, or resolved through an authorized Execution outcome.'
      : 'Advisory review item—confirm whether source correction or disposition is needed before sign-off.';

  return { established, recommended, prerequisite };
}

/**
 * Restrained, naturally integrated ForgeWing guidance inside Validator.
 * Uses clean left-accented typography rather than nested cards, clearly
 * distinguishing AI advisory guidance from verified truth and human authority.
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
        setError(body?.error ?? 'Live ForgeWing guidance is currently unavailable.');
        return;
      }

      if (body?.recommendation) {
        setRecommendation(body.recommendation);
      } else if (typeof body?.answer === 'string' && body.answer.trim()) {
        setFallbackAnswer(body.answer.trim());
      } else {
        setError('No additional guidance beyond the summary above.');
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
      className="border-l-2 border-[var(--ef-purple-primary)] pl-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-[var(--ef-purple-accent)]" />
          <p className="text-[12px] font-semibold text-[var(--ef-text-primary)]">
            ForgeWing Guidance
          </p>
          <span className="text-[11px] text-[var(--ef-text-muted)]">· Advisory</span>
        </div>
        <Link
          href={askHref}
          className="inline-flex items-center gap-0.5 text-[11.5px] font-medium text-[var(--ef-purple-accent)] transition hover:text-[var(--ef-text-primary)]"
        >
          <span>Ask ForgeWing</span>
          <ArrowUpRight className="h-3 w-3" />
        </Link>
      </div>

      <dl className="mt-2.5 space-y-1.5 text-[12.5px] leading-relaxed">
        <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-2">
          <dt className="shrink-0 font-medium text-[var(--ef-text-muted)] sm:w-28">Next step</dt>
          <dd className="text-[var(--ef-text-primary)]">{summary.recommended}</dd>
        </div>
        <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-2">
          <dt className="shrink-0 font-medium text-[var(--ef-text-muted)] sm:w-28">Evidence state</dt>
          <dd className="text-[var(--ef-text-secondary)]">{summary.established}</dd>
        </div>
        <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-2">
          <dt className="shrink-0 font-medium text-[var(--ef-text-muted)] sm:w-28">Approval impact</dt>
          <dd className="text-[var(--ef-text-secondary)]">{summary.prerequisite}</dd>
        </div>
      </dl>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {QUICK_PROMPTS.map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => void askForgeWing(prompt)}
            disabled={loading}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition ${
              activePrompt === prompt && loading
                ? 'border-[var(--ef-purple-primary)] bg-[var(--ef-purple-primary-a15)] text-[var(--ef-text-primary)]'
                : 'border-[var(--ef-border-subtle-a80)] bg-transparent text-[var(--ef-text-secondary)] hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]'
            }`}
          >
            {activePrompt === prompt && loading ? (
              <Loader2 className="h-3 w-3 animate-spin text-[var(--ef-purple-accent)]" />
            ) : null}
            <span>{prompt}</span>
          </button>
        ))}
      </div>

      {error ? (
        <p className="mt-2 text-[12px] text-[var(--ef-warning)]">{error}</p>
      ) : null}

      {recommendation ? (
        <div className="mt-3">
          <OperatorGuidanceCard recommendation={recommendation} />
        </div>
      ) : fallbackAnswer ? (
        <p className="mt-2.5 rounded-lg bg-[var(--ef-background-inset)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--ef-text-primary)]">
          {fallbackAnswer}
        </p>
      ) : null}
    </section>
  );
}
