'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  FileUp,
  Flag,
  PauseCircle,
  RefreshCw,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import { buildProjectDocumentHref } from '@/lib/documentNavigation';
import { ForgeDetailPanel } from '@/components/forge/ForgeDetailPanel';
import { ForgeSectionCard } from '@/components/forge/ForgeSectionCard';
import { ManualRateLinkResolutionPanel } from '@/components/validator/ManualRateLinkResolutionPanel';
import { executionItemOutcomeLabel, executionItemStatusLabel } from '@/lib/executionItems';
import type { IssueObject } from '@/lib/issueObjects';
import {
  executeProjectExecutionResolution,
  type ProjectExecutionResolutionAction,
} from '@/lib/projectExecutionResolution';
import { redirectIfUnauthorized } from '@/lib/redirectIfUnauthorized';
import { resolutionWorkspaceHref } from '@/lib/resolution/resolutionDeepLink';
import type { ResolutionCase } from '@/lib/resolution/resolutionCases';
import { supabase } from '@/lib/supabaseClient';
import { humanizeTruthToken } from '@/lib/truthToAction';
import { isBlockingFinding } from '@/lib/validator/findingSemantics';
import { resolveValidatorRuleActions, validatorPrimaryResolutionWorkflow } from '@/lib/validator/ruleActions';

type ValidatorDecisionExecutionPanelProps = {
  issue: IssueObject | null;
  onActionComplete: () => void | Promise<void>;
  /** True when the selected finding was written by a failed or stalled validation attempt. */
  isDiagnosticFromAttempt?: boolean;
  /** Live server-derived ResolutionCase matching this finding, when present. */
  matchedResolutionCase?: ResolutionCase | null;
  /** Opens the project-scoped inline document upload dialog inside Validator. */
  onOpenUpload?: (defaultDocType?: string | null) => void;
  /** Triggers authoritative project revalidation via POST /api/projects/[id]/revalidate. */
  onRevalidate?: () => void | Promise<void>;
  allowManualRevalidate?: boolean;
  revalidateLoading?: boolean;
};

type DecisionReviewAction = 'hold' | 'escalate' | 'confirm_feedback' | 'flag_incorrect';

const ACTIONS: Array<{ key: ProjectExecutionResolutionAction; label: string; hint: string }> = [
  { key: 'approve', label: 'Confirm', hint: 'Accept finding outcome in Execution' },
  { key: 'correct', label: 'Correct', hint: 'Finalize after source-bound correction' },
  { key: 'override', label: 'Override', hint: 'Authorized exception with audit trail' },
];

function buttonToneClassName(action: ProjectExecutionResolutionAction): string {
  if (action === 'approve') {
    return 'ef-btn-primary border-transparent';
  }
  if (action === 'override') {
    return 'border-[var(--ef-warning-a35)] bg-[var(--ef-background-primary)] text-[var(--ef-warning)] hover:bg-[var(--ef-warning-bg)]';
  }
  return 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] text-[var(--ef-text-primary)] hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-hover)]';
}

function formatImpactTier(tier: ResolutionCase['tier']): string {
  switch (tier) {
    case 'blocks_approval':
      return 'Blocks approval';
    case 'missing_authoritative_value':
      return 'Missing authoritative value';
    case 'missing_document_or_link':
      return 'Missing document or link';
    case 'affects_pricing':
      return 'Affects pricing';
    case 'structural':
      return 'Structural';
    case 'informational':
    default:
      return 'Informational';
  }
}

function formatResolutionActionLabel(kind: ResolutionCase['actions'][number]['kind']): string {
  switch (kind) {
    case 'enter_reviewed_value':
      return 'Enter reviewed value';
    case 'record_disposition':
      return 'Record disposition';
    case 'request_value_reading':
      return 'Request value reading';
    case 'review_value_reading':
      return 'Review value reading';
    case 'withdraw_reviewed_value':
      return 'Withdraw reviewed value';
    case 'review_recovery_proposal':
      return 'Review recovery proposal';
    case 'link_invoice_line_rate':
      return 'Link invoice line rate';
    case 'resolve_execution_item':
      return 'Resolve in Execution';
    case 'upload_document':
      return 'Upload document';
    case 'open_linked_documents':
      return 'Open linked documents';
    case 'open_document':
      return 'Open document';
    case 'open_in_validator':
    default:
      return humanizeTruthToken(kind);
  }
}

export function ValidatorDecisionExecutionPanel({
  issue,
  onActionComplete,
  isDiagnosticFromAttempt = false,
  matchedResolutionCase = null,
  onOpenUpload,
  onRevalidate,
  allowManualRevalidate = false,
  revalidateLoading = false,
}: ValidatorDecisionExecutionPanelProps) {
  const router = useRouter();
  const [justification, setJustification] = useState('');
  const [savingAction, setSavingAction] = useState<ProjectExecutionResolutionAction | null>(null);
  const [savingDecisionAction, setSavingDecisionAction] = useState<DecisionReviewAction | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rateLinkOpen, setRateLinkOpen] = useState(false);

  useEffect(() => {
    setJustification('');
    setMessage(null);
    setError(null);
    setSavingAction(null);
    setSavingDecisionAction(null);
    setRateLinkOpen(false);
  }, [issue?.issueId]);

  // Closure capability does not imply primary UX ownership: only rules whose primary
  // workflow is the rate link replace this panel (see validatorPrimaryResolutionWorkflow).
  if (issue && validatorPrimaryResolutionWorkflow(issue.finding.rule_id) === 'manual_rate_link') {
    return (
      <ManualRateLinkResolutionPanel
        issue={issue}
        onActionComplete={onActionComplete}
      />
    );
  }

  const header = (
    <div className="space-y-2 border-b border-[var(--ef-border-subtle-a80)] pb-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11.5px] font-semibold text-[var(--ef-purple-accent)]">
          Decision &amp; Execution
        </p>
        {issue?.executionItem ? (
          <span className="rounded-full border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ef-purple-accent)]">
            {executionItemStatusLabel(issue.executionItem.status)}
          </span>
        ) : issue?.decision ? (
          <span className="rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ef-text-secondary)]">
            Decision: {humanizeTruthToken(issue.decision.status)}
          </span>
        ) : isDiagnosticFromAttempt ? (
          <span className="rounded-full border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ef-critical)]">
            Diagnostic only
          </span>
        ) : null}
      </div>
      <p className="rounded-lg border border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] px-3 py-2 text-[11.5px] leading-relaxed text-[var(--ef-warning)]">
        Confirm, Correct, and Override record a finding outcome in Execution. They do not change a source fact or governing authority. To correct a fact, open its document evidence and revalidate.
      </p>
    </div>
  );

  if (!issue) {
    return (
      <ForgeDetailPanel surface="subtle" radius="sm" padding="md">
        {header}
        <p className="mt-4 text-[13px] leading-relaxed text-[var(--ef-text-muted)]">
          Select a finding to review available Execution, Decision, Upload, or Source Correction actions.
        </p>
      </ForgeDetailPanel>
    );
  }

  const executionItem = issue.executionItem;
  const executionItemId = issue.executionItemId;
  const decisionId = issue.decisionId;
  const alreadyResolved = executionItem?.status === 'resolved';

  const ruleActions = resolveValidatorRuleActions({
    ruleId: issue.finding.rule_id,
    projectId: issue.projectId,
    findingId: issue.finding.id,
    subjectId: issue.finding.subject_id,
    evidence: [],
  });
  const requiresUploadAction = ruleActions.some((action) => action.kind === 'upload_document');
  const linkedDocsAction = ruleActions.find((action) => action.kind === 'open_linked_documents') ?? null;
  const primaryEvidenceDocId =
    (issue.evidenceTargets ?? []).find((target) => target.documentId)?.documentId ?? null;
  const primaryEvidenceHref = primaryEvidenceDocId
    ? buildProjectDocumentHref(primaryEvidenceDocId, issue.projectId)
    : (issue.evidenceTargets ?? []).find((target) => target.pdfAnchor?.url)?.pdfAnchor?.url ?? null;

  // A valid manual rate link stays available as a secondary action, never the primary panel.
  const secondaryRateLink = alreadyResolved
    ? null
    : ruleActions.flatMap((action) => (action.kind === 'open_manual_rate_link' ? [action] : []))[0] ?? null;

  const resolveHref = resolutionWorkspaceHref(issue.projectId, {
    findingId: issue.findingId,
    caseId: matchedResolutionCase?.caseId ?? null,
  });

  async function runAction(action: ProjectExecutionResolutionAction) {
    if (!executionItemId) return;
    setSavingAction(action);
    setMessage(null);
    setError(null);

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) {
        setError('Authentication required.');
        return;
      }

      const result = await executeProjectExecutionResolution({
        executionItemId,
        action,
        reason: justification,
        accessToken: token,
      });

      if (redirectIfUnauthorized(result.response as Response, router.replace)) return;

      const body = await result.response.json().catch(() => ({}));
      if (!result.response.ok) {
        const messageText =
          typeof (body as { error?: unknown }).error === 'string'
            ? (body as { error: string }).error
            : 'Execution update failed.';
        setError(messageText);
        return;
      }

      setMessage(result.successMessage);
      setJustification('');
      await onActionComplete();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Execution update failed.');
    } finally {
      setSavingAction(null);
    }
  }

  async function runDecisionAction(action: DecisionReviewAction) {
    if (!decisionId) return;
    const trimmedNotes = justification.trim();
    if (!trimmedNotes && action !== 'hold') {
      setError('Add a concise rationale before recording this review action.');
      return;
    }

    setSavingDecisionAction(action);
    setMessage(null);
    setError(null);

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) {
        setError('Authentication required.');
        return;
      }

      if (action === 'hold') {
        const statusRes = await fetch(`/api/decisions/${decisionId}/status`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ status: 'in_review' }),
        });
        if (redirectIfUnauthorized(statusRes, router.replace)) return;
        const statusBody = await statusRes.json().catch(() => ({}));
        if (!statusRes.ok) {
          setError(
            typeof (statusBody as { error?: unknown }).error === 'string'
              ? (statusBody as { error: string }).error
              : 'Could not place decision in review.',
          );
          return;
        }

        if (trimmedNotes) {
          await fetch(`/api/decisions/${decisionId}/feedback`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              is_correct: true,
              feedback_type: 'needs_review',
              disposition: 'accept',
              notes: trimmedNotes,
              operator_action: 'validator_hold_in_review',
            }),
          });
        }

        setMessage('Decision placed in review (Hold). Authoritative workspace refreshed.');
        setJustification('');
        await onActionComplete();
        return;
      }

      const payload =
        action === 'escalate'
          ? {
              is_correct: false,
              feedback_type: 'needs_review',
              disposition: 'escalate',
              notes: trimmedNotes,
              operator_action: 'validator_escalate',
            }
          : action === 'confirm_feedback'
            ? {
                is_correct: true,
                feedback_type: 'correct',
                disposition: 'accept',
                notes: trimmedNotes,
                operator_action: 'validator_confirm_feedback',
              }
            : {
                is_correct: false,
                feedback_type: 'incorrect',
                disposition: 'reject',
                notes: trimmedNotes,
                operator_action: 'validator_flag_incorrect',
              };

      const feedbackRes = await fetch(`/api/decisions/${decisionId}/feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
      if (redirectIfUnauthorized(feedbackRes, router.replace)) return;

      const feedbackBody = await feedbackRes.json().catch(() => ({}));
      if (!feedbackRes.ok) {
        setError(
          typeof (feedbackBody as { error?: unknown }).error === 'string'
            ? (feedbackBody as { error: string }).error
            : 'Could not record decision feedback.',
        );
        return;
      }

      const successText =
        action === 'escalate'
          ? 'Finding escalated on the linked decision with audit trail.'
          : action === 'confirm_feedback'
            ? 'Review confirmation recorded on the linked decision.'
            : 'Finding flagged as incorrect on the linked decision.';

      setMessage(successText);
      setJustification('');
      await onActionComplete();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Decision action failed.');
    } finally {
      setSavingDecisionAction(null);
    }
  }

  const busy = savingAction != null || savingDecisionAction != null;
  const isBlocking = isBlockingFinding(issue.finding);

  return (
    <ForgeDetailPanel surface="subtle" radius="sm" padding="md">
      {header}

      {/* Execution Item Present: Authoritative Execution Actions */}
      {executionItemId ? (
        alreadyResolved ? (
          <ForgeSectionCard as="div" surface="primary" radius="sm" padding="md" className="mt-4">
            <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[var(--ef-success-soft)]">
              Resolved &mdash; history record
            </p>
            <p className="mt-2 text-[13px] leading-6 text-[var(--ef-text-secondary)]">
              {[
                executionItemStatusLabel(executionItem.status),
                executionItemOutcomeLabel(executionItem.outcome),
                executionItem.override_reason ? `Reason: ${executionItem.override_reason}` : null,
              ].filter(Boolean).join(' / ')}
            </p>
          </ForgeSectionCard>
        ) : (
          <div className="mt-4 space-y-3">
            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="validator-execution-rationale"
                  className="text-[10.5px] font-bold uppercase tracking-[0.16em] text-[var(--ef-text-muted)]"
                >
                  Decision Rationale
                </label>
                <span className="text-[10.5px] text-[var(--ef-text-muted)]">Required for audit</span>
              </div>
              <textarea
                id="validator-execution-rationale"
                value={justification}
                onChange={(event) => setJustification(event.target.value)}
                rows={3}
                placeholder="Explain the basis for this action before it can be submitted."
                className="mt-1.5 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-primary)] px-3 py-2 text-[13px] text-[var(--ef-text-primary)] outline-none focus:border-[var(--ef-purple-primary)]"
              />
            </div>

            <div className="grid gap-2 sm:grid-cols-3">
              {ACTIONS.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  title={entry.hint}
                  onClick={() => void runAction(entry.key)}
                  disabled={busy || justification.trim().length === 0}
                  className={`rounded-lg border px-3 py-2 text-[11px] font-bold uppercase tracking-[0.12em] transition-colors disabled:cursor-not-allowed disabled:border-[var(--ef-border-subtle-a70)] disabled:bg-[var(--ef-background-primary)] disabled:text-[var(--ef-text-soft)] ${buttonToneClassName(entry.key)}`}
                >
                  {savingAction === entry.key ? 'Recording...' : entry.label}
                </button>
              ))}
            </div>

            {decisionId ? (
              <div className="flex flex-wrap items-center gap-2 border-t border-[var(--ef-border-subtle-a80)] pt-2.5">
                <button
                  type="button"
                  onClick={() => void runDecisionAction('hold')}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-2.5 py-1.5 text-[11.5px] font-semibold text-[var(--ef-text-secondary)] transition hover:border-[var(--ef-purple-border)] hover:text-[var(--ef-text-primary)] disabled:opacity-50"
                >
                  <PauseCircle className="h-3.5 w-3.5" />
                  <span>{savingDecisionAction === 'hold' ? 'Holding...' : 'Hold / In Review'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void runDecisionAction('escalate')}
                  disabled={busy || justification.trim().length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-warning-a35)] bg-[var(--ef-background-primary)] px-2.5 py-1.5 text-[11.5px] font-semibold text-[var(--ef-warning)] transition hover:bg-[var(--ef-warning-bg)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Flag className="h-3.5 w-3.5" />
                  <span>{savingDecisionAction === 'escalate' ? 'Escalating...' : 'Escalate'}</span>
                </button>
              </div>
            ) : null}

            {message ? (
              <p className="rounded-lg border border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] px-3 py-2 text-[12px] text-[var(--ef-success-soft)]">
                {message}
              </p>
            ) : null}
            {error ? (
              <p className="rounded-lg border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-3 py-2 text-[12px] text-[var(--ef-critical-soft)]">
                {error}
              </p>
            ) : null}
          </div>
        )
      ) : isDiagnosticFromAttempt ? (
        /* Branch A: Diagnostic Finding from a Failed / Refused Attempt */
        <div className="mt-4 space-y-3" data-testid="validator-diagnostic-recovery">
          <div className="rounded-xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] p-3.5">
            <div className="flex items-start gap-2">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ef-critical)]" />
              <div>
                <p className="text-[12.5px] font-semibold text-[var(--ef-text-primary)]">
                  Diagnostic finding — execution cannot finalize
                </p>
                <p className="mt-1 text-[12px] leading-relaxed text-[var(--ef-text-secondary)]">
                  The latest validation attempt did not complete, so no authoritative execution item was synced. Approval-impacting execution is held until the underlying source issue is resolved and a validation run completes cleanly.
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-[10.5px] font-bold uppercase tracking-[0.16em] text-[var(--ef-text-muted)]">
              Authorized Recovery Pathways
            </p>
            {onOpenUpload ? (
              <button
                type="button"
                onClick={() => onOpenUpload(null)}
                className="ef-btn-primary flex w-full items-center justify-center gap-2 rounded-lg border border-transparent px-3.5 py-2 text-[12px] font-semibold transition"
              >
                <FileUp className="h-3.5 w-3.5" />
                <span>Upload Missing Source Document</span>
              </button>
            ) : null}
            {primaryEvidenceHref ? (
              <Link
                href={primaryEvidenceHref}
                className="flex w-full items-center justify-between rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3 py-2 text-[12px] font-semibold text-[var(--ef-text-primary)] transition hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-hover)]"
              >
                <span className="inline-flex items-center gap-2">
                  <Wrench className="h-3.5 w-3.5 text-[var(--ef-purple-accent)]" />
                  Inspect &amp; Correct Source Document
                </span>
                <ArrowUpRight className="h-3.5 w-3.5 text-[var(--ef-text-muted)]" />
              </Link>
            ) : (
              <Link
                href={`/platform/projects/${issue.projectId}#project-documents`}
                className="flex w-full items-center justify-between rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3 py-2 text-[12px] font-semibold text-[var(--ef-text-primary)] transition hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-hover)]"
              >
                <span className="inline-flex items-center gap-2">
                  <Wrench className="h-3.5 w-3.5 text-[var(--ef-purple-accent)]" />
                  Review Project Documents &amp; Authority
                </span>
                <ArrowUpRight className="h-3.5 w-3.5 text-[var(--ef-text-muted)]" />
              </Link>
            )}
            {onRevalidate ? (
              <button
                type="button"
                onClick={() => void onRevalidate()}
                disabled={!allowManualRevalidate || revalidateLoading}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-3 py-2 text-[12px] font-semibold text-[var(--ef-text-secondary)] transition hover:border-[var(--ef-purple-border)] hover:text-[var(--ef-text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${revalidateLoading ? 'animate-spin' : ''}`} />
                <span>{revalidateLoading ? 'Revalidating...' : 'Revalidate After Source Fix'}</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : decisionId ? (
        /* Branch B: Linked Decision Present — Embed Authorized Decision Review & Disposition Controls */
        <div className="mt-4 space-y-3" data-testid="validator-decision-controls">
          <div className="rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3.5 py-2.5">
            <p className="text-[12px] font-semibold text-[var(--ef-text-primary)]">
              Linked Project Decision — Direct Review Available
            </p>
            <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--ef-text-muted)]">
              No execution item is synced for this finding yet. You can hold, escalate, or record auditable review feedback directly here; approval-impacting finalization completes through Execution once a completed validation run syncs this item.
            </p>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="validator-decision-rationale"
                className="text-[10.5px] font-bold uppercase tracking-[0.16em] text-[var(--ef-text-muted)]"
              >
                Review Rationale / Disposition Notes
              </label>
              <span className="text-[10.5px] text-[var(--ef-text-muted)]">Logged to audit trail</span>
            </div>
            <textarea
              id="validator-decision-rationale"
              value={justification}
              onChange={(event) => setJustification(event.target.value)}
              rows={3}
              placeholder="Document what you verified, what evidence is missing, or why this finding is held or escalated..."
              className="mt-1.5 w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-primary)] px-3 py-2 text-[13px] text-[var(--ef-text-primary)] outline-none focus:border-[var(--ef-purple-primary)]"
            />
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => void runDecisionAction('hold')}
              disabled={busy}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3 py-2 text-[11.5px] font-semibold text-[var(--ef-text-primary)] transition hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
            >
              <PauseCircle className="h-3.5 w-3.5 text-[var(--ef-purple-accent)]" />
              <span>{savingDecisionAction === 'hold' ? 'Updating...' : 'Hold / In Review'}</span>
            </button>

            <button
              type="button"
              onClick={() => void runDecisionAction('escalate')}
              disabled={busy || justification.trim().length === 0}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--ef-warning-a35)] bg-[var(--ef-warning-bg)] px-3 py-2 text-[11.5px] font-semibold text-[var(--ef-warning)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Flag className="h-3.5 w-3.5" />
              <span>{savingDecisionAction === 'escalate' ? 'Escalating...' : 'Escalate'}</span>
            </button>

            <button
              type="button"
              onClick={() => void runDecisionAction('confirm_feedback')}
              disabled={busy || justification.trim().length === 0}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] px-3 py-2 text-[11.5px] font-semibold text-[var(--ef-success-soft)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{savingDecisionAction === 'confirm_feedback' ? 'Saving...' : 'Confirm Valid'}</span>
            </button>

            <button
              type="button"
              onClick={() => void runDecisionAction('flag_incorrect')}
              disabled={busy || justification.trim().length === 0}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-3 py-2 text-[11.5px] font-semibold text-[var(--ef-critical-soft)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>{savingDecisionAction === 'flag_incorrect' ? 'Flagging...' : 'Flag Incorrect'}</span>
            </button>
          </div>

          {message ? (
            <p className="rounded-lg border border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] px-3 py-2 text-[12px] text-[var(--ef-success-soft)]">
              {message}
            </p>
          ) : null}
          {error ? (
            <p className="rounded-lg border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-3 py-2 text-[12px] text-[var(--ef-critical-soft)]">
              {error}
            </p>
          ) : null}
        </div>
      ) : (
        /* Branch C: No Execution Item & No Linked Decision (Advisory / Missing-Source / Unsynced) */
        <div className="mt-4 space-y-3" data-testid="validator-no-execution-recovery">
          <ForgeSectionCard as="div" surface="primary" radius="sm" padding="md">
            <p className="text-[12.5px] font-semibold text-[var(--ef-text-primary)]">
              {requiresUploadAction
                ? 'Source document required before execution'
                : isBlocking
                  ? 'Execution item pending clean validation sync'
                  : 'Advisory finding — source review pathway'}
            </p>
            <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--ef-text-muted)]">
              {requiresUploadAction
                ? 'This check fails because a required governing or supporting document is missing from canonical truth. Attach the missing document below and revalidate.'
                : isBlocking
                  ? 'Execution items are synced automatically for action-eligible blocking findings when a validation run completes cleanly. Address source evidence below or revalidate to establish the execution item.'
                  : 'This non-blocking finding does not create a blocking execution item. Inspect the linked source documents and correct canonical truth if needed.'}
            </p>
          </ForgeSectionCard>

          <div className="space-y-2">
            {onOpenUpload ? (
              <button
                type="button"
                onClick={() => onOpenUpload(null)}
                className={`flex w-full items-center justify-center gap-2 rounded-lg border px-3.5 py-2 text-[12px] font-semibold transition ${
                  requiresUploadAction
                    ? 'ef-btn-primary border-transparent'
                    : 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] text-[var(--ef-text-primary)] hover:border-[var(--ef-purple-border)]'
                }`}
              >
                <FileUp className="h-3.5 w-3.5" />
                <span>Upload Missing Document</span>
              </button>
            ) : null}

            {linkedDocsAction ? (
              <Link
                href={linkedDocsAction.href}
                className="flex w-full items-center justify-between rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3 py-2 text-[12px] font-semibold text-[var(--ef-text-primary)] transition hover:border-[var(--ef-purple-border)]"
              >
                <span>Open Linked Project Documents</span>
                <ArrowUpRight className="h-3.5 w-3.5 text-[var(--ef-text-muted)]" />
              </Link>
            ) : null}

            {onRevalidate ? (
              <button
                type="button"
                onClick={() => void onRevalidate()}
                disabled={!allowManualRevalidate || revalidateLoading}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-3 py-2 text-[12px] font-semibold text-[var(--ef-text-secondary)] transition hover:border-[var(--ef-purple-border)] hover:text-[var(--ef-text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${revalidateLoading ? 'animate-spin' : ''}`} />
                <span>{revalidateLoading ? 'Revalidating...' : 'Revalidate Project'}</span>
              </button>
            ) : null}
          </div>
        </div>
      )}

      {/* Server-Derived Resolution Case Bridge (when /api/projects/[id]/resolution-cases matches this finding) */}
      {matchedResolutionCase ? (
        <div
          data-testid="validator-resolution-case-bridge"
          className="mt-4 rounded-xl border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a10)] p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-[var(--ef-purple-accent)]">
              Resolution Case Active
            </p>
            <span className="rounded-full border border-[var(--ef-purple-border)] bg-[var(--ef-background-secondary)] px-2 py-0.5 text-[10px] font-semibold text-[var(--ef-text-primary)]">
              {formatImpactTier(matchedResolutionCase.tier)}
            </span>
          </div>
          <p className="mt-1 text-[12px] leading-relaxed text-[var(--ef-text-secondary)]">
            {matchedResolutionCase.problem}
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {matchedResolutionCase.actions.slice(0, 3).map((caseAction, idx) => (
              <span
                key={`${caseAction.kind}-${idx}`}
                className="rounded-md border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--ef-text-secondary)]"
              >
                {formatResolutionActionLabel(caseAction.kind)}
              </span>
            ))}
          </div>
          <Link
            href={resolveHref}
            className="mt-2.5 inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--ef-purple-accent)] underline underline-offset-2 hover:text-[var(--ef-text-primary)]"
          >
            <span>Launch case in Resolution Workspace</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      ) : null}

      {/* Secondary Manual Rate Link (Preserved for CROSS_DOCUMENT_CONTRACT_RATE_EXISTS test contract) */}
      {secondaryRateLink ? (
        <div className="mt-4 space-y-3 border-t border-[var(--ef-border-subtle)] pt-4" data-testid="secondary-rate-link">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--ef-text-muted)]">
            Other Available Action
          </p>
          <button
            type="button"
            onClick={() => setRateLinkOpen((open) => !open)}
            aria-expanded={rateLinkOpen}
            className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3 py-2 text-[11.5px] font-semibold text-[var(--ef-text-primary)] transition hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-hover)]"
          >
            {rateLinkOpen ? 'Hide Manual Rate Link' : 'Link Rate Manually'}
          </button>
          {rateLinkOpen ? (
            <ManualRateLinkResolutionPanel
              issue={{ projectId: issue.projectId, finding: { subject_id: secondaryRateLink.invoiceLineSubjectId } }}
              onActionComplete={onActionComplete}
            />
          ) : null}
        </div>
      ) : null}

      {/* Compact Supporting Operator Utilities (inline upload, decision detail, source correction) */}
      <div className="mt-4 space-y-1.5 border-t border-[var(--ef-border-subtle-a80)] pt-3.5">
        <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[var(--ef-text-muted)]">
          Supporting Workflows
        </p>
        <div className="flex flex-wrap gap-1.5">
          {onOpenUpload && (executionItemId || decisionId) ? (
            <button
              type="button"
              onClick={() => onOpenUpload(null)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ef-text-secondary)] transition hover:border-[var(--ef-purple-border)] hover:text-[var(--ef-text-primary)]"
            >
              <FileUp className="h-3 w-3 text-[var(--ef-purple-accent)]" />
              <span>Upload Source</span>
            </button>
          ) : null}
          {decisionId ? (
            <Link
              href={`/platform/decisions/${decisionId}`}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ef-text-secondary)] transition hover:border-[var(--ef-purple-border)] hover:text-[var(--ef-text-primary)]"
            >
              <span>Full Decision</span>
              <ArrowUpRight className="h-3 w-3" />
            </Link>
          ) : null}
          <Link
            href={resolveHref}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ef-text-secondary)] transition hover:border-[var(--ef-purple-border)] hover:text-[var(--ef-text-primary)]"
          >
            <span>Resolution Workspace</span>
            <ArrowUpRight className="h-3 w-3" />
          </Link>
        </div>
      </div>
    </ForgeDetailPanel>
  );
}
