'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Columns3,
  FileUp,
  Flag,
  PauseCircle,
  RefreshCw,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import { buildProjectDocumentHref } from '@/lib/documentNavigation';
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
  /** 'panel' renders for the 3-pane right column; 'inline' renders seamlessly below Focused investigation. */
  layout?: 'panel' | 'inline';
  /** Optional shortcut in Focused mode to pin this panel into the 3-pane workbench. */
  onSwitchToThreePane?: () => void;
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
    return 'border-[var(--ef-warning-a35)] bg-transparent text-[var(--ef-warning)] hover:bg-[var(--ef-warning-bg)]';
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

/**
 * Clean, frameless Decision & Execution action workspace.
 * Works identically in both Focused mode (embedded below Investigation) and
 * the Expanded 3-Pane Analytical Workbench without nested card chrome.
 */
export function ValidatorDecisionExecutionPanel({
  issue,
  onActionComplete,
  isDiagnosticFromAttempt = false,
  matchedResolutionCase = null,
  onOpenUpload,
  onRevalidate,
  allowManualRevalidate = false,
  revalidateLoading = false,
  layout = 'panel',
  onSwitchToThreePane,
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

  if (issue && validatorPrimaryResolutionWorkflow(issue.finding.rule_id) === 'manual_rate_link') {
    return (
      <div className={layout === 'inline' ? 'border-t border-[var(--ef-border-subtle-a80)] px-5 py-5 sm:px-6' : 'p-4'}>
        <ManualRateLinkResolutionPanel
          issue={issue}
          onActionComplete={onActionComplete}
        />
      </div>
    );
  }

  const containerClass =
    layout === 'inline'
      ? 'border-t border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)]/45 px-5 py-5 sm:px-6'
      : 'px-4 py-5 sm:px-5';

  const statusTag = issue?.executionItem
    ? executionItemStatusLabel(issue.executionItem.status)
    : issue?.decision
      ? `Decision · ${humanizeTruthToken(issue.decision.status)}`
      : isDiagnosticFromAttempt
        ? 'Diagnostic only'
        : null;

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2">
        <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">
          {layout === 'inline' ? 'Next Action · Decision & Execution' : 'Decision & Execution'}
        </p>
        {statusTag ? (
          <span className="text-[11.5px] font-medium text-[var(--ef-purple-accent)]">
            · {statusTag}
          </span>
        ) : null}
      </div>
      {layout === 'inline' && onSwitchToThreePane ? (
        <button
          type="button"
          onClick={onSwitchToThreePane}
          className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--ef-text-muted)] transition hover:text-[var(--ef-text-primary)]"
        >
          <Columns3 className="h-3.5 w-3.5" />
          <span>Pin side-by-side</span>
        </button>
      ) : null}
      <p className="basis-full text-[11.5px] text-[var(--ef-text-muted)]">
        Every action here creates an Execution record. Validator never changes canonical truth directly.
      </p>
    </div>
  );

  if (!issue) {
    return (
      <div className={containerClass}>
        {header}
        <p className="mt-3 text-[13px] leading-relaxed text-[var(--ef-text-muted)]">
          Select a finding to confirm, correct, override, hold, escalate, or attach missing source evidence.
        </p>
      </div>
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
    field: issue.finding.field,
    evidence: [],
  });
  const requiresUploadAction = ruleActions.some((action) => action.kind === 'upload_document');
  const linkedDocsAction = ruleActions.find((action) => action.kind === 'open_linked_documents') ?? null;
  const primaryEvidenceDocId =
    (issue.evidenceTargets ?? []).find((target) => target.documentId)?.documentId ?? null;
  const primaryEvidenceHref = primaryEvidenceDocId
    ? buildProjectDocumentHref(primaryEvidenceDocId, issue.projectId)
    : (issue.evidenceTargets ?? []).find((target) => target.pdfAnchor?.url)?.pdfAnchor?.url ?? null;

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

        setMessage('Decision placed in review (Hold).');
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
          ? 'Finding escalated on the linked decision.'
          : action === 'confirm_feedback'
            ? 'Review confirmation recorded.'
            : 'Finding flagged as incorrect.';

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
    <div className={containerClass}>
      {header}

      {/* Execution Item Present: Authoritative Execution Actions */}
      {executionItemId ? (
        alreadyResolved ? (
          <div className="mt-3 border-l-2 border-[var(--ef-success)] pl-3.5">
            <p className="text-[11.5px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-success)]">
              Resolved &mdash; history record
            </p>
            <p className="mt-1 text-[13px] leading-relaxed text-[var(--ef-text-secondary)]">
              {[
                executionItemStatusLabel(executionItem.status),
                executionItemOutcomeLabel(executionItem.outcome),
                executionItem.override_reason ? `Reason: ${executionItem.override_reason}` : null,
              ].filter(Boolean).join(' / ')}
            </p>
          </div>
        ) : (
          <div className="mt-3.5 space-y-3">
            <div>
              <label
                htmlFor={`validator-execution-rationale-${layout}`}
                className="block text-[11.5px] font-medium text-[var(--ef-text-secondary)]"
              >
                Decision rationale <span className="text-[var(--ef-text-muted)]">(required)</span>
              </label>
              <textarea
                id={`validator-execution-rationale-${layout}`}
                value={justification}
                onChange={(event) => setJustification(event.target.value)}
                rows={3}
                placeholder="Explain the basis for this decision..."
                className="mt-1.5 w-full rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-primary)] px-3 py-2 text-[13px] text-[var(--ef-text-primary)] placeholder:text-[var(--ef-text-muted)] outline-none transition focus:border-[var(--ef-purple-primary)]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {ACTIONS.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  title={entry.hint}
                  onClick={() => void runAction(entry.key)}
                  disabled={busy || justification.trim().length === 0}
                  className={`rounded-lg border px-3.5 py-2 text-[12px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${buttonToneClassName(entry.key)}`}
                >
                  {savingAction === entry.key ? 'Recording...' : entry.label}
                </button>
              ))}

              {decisionId ? (
                <>
                  <button
                    type="button"
                    onClick={() => void runDecisionAction('hold')}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-subtle-a80)] bg-transparent px-3 py-2 text-[12px] font-medium text-[var(--ef-text-secondary)] transition hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-text-primary)] disabled:opacity-45"
                  >
                    <PauseCircle className="h-3.5 w-3.5" />
                    <span>{savingDecisionAction === 'hold' ? 'Holding...' : 'Hold'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void runDecisionAction('escalate')}
                    disabled={busy || justification.trim().length === 0}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-subtle-a80)] bg-transparent px-3 py-2 text-[12px] font-medium text-[var(--ef-warning)] transition hover:border-[var(--ef-warning-a35)] hover:bg-[var(--ef-warning-bg)] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Flag className="h-3.5 w-3.5" />
                    <span>{savingDecisionAction === 'escalate' ? 'Escalating...' : 'Escalate'}</span>
                  </button>
                </>
              ) : null}
            </div>

            {message ? <p className="text-[12px] font-medium text-[var(--ef-success)]">{message}</p> : null}
            {error ? <p className="text-[12px] font-medium text-[var(--ef-critical)]">{error}</p> : null}
          </div>
        )
      ) : isDiagnosticFromAttempt ? (
        /* Branch A: Diagnostic Finding from a Failed / Refused Attempt */
        <div className="mt-3.5 space-y-3" data-testid="validator-diagnostic-recovery">
          <div className="border-l-2 border-[var(--ef-critical)] pl-3.5">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--ef-text-primary)]">
              <ShieldAlert className="h-3.5 w-3.5 text-[var(--ef-critical)]" />
              <span>Diagnostic finding — execution held</span>
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--ef-text-secondary)]">
              Produced by an incomplete validation attempt. Fix the underlying source issue and run a clean validation before approval-impacting execution can finalize.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onOpenUpload ? (
              <button
                type="button"
                onClick={() => onOpenUpload(null)}
                className="ef-btn-primary inline-flex items-center gap-1.5 rounded-lg border border-transparent px-3.5 py-2 text-[12px] font-semibold transition"
              >
                <FileUp className="h-3.5 w-3.5" />
                <span>Upload Missing Source Document</span>
              </button>
            ) : null}
            <Link
              href={primaryEvidenceHref ?? `/platform/projects/${issue.projectId}#project-documents`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3 py-2 text-[12px] font-medium text-[var(--ef-text-primary)] transition hover:border-[var(--ef-purple-border)]"
            >
              <Wrench className="h-3.5 w-3.5 text-[var(--ef-purple-accent)]" />
              <span>{primaryEvidenceHref ? 'Inspect & Correct Source Document' : 'Review Project Documents'}</span>
            </Link>
            {onRevalidate ? (
              <button
                type="button"
                onClick={() => void onRevalidate()}
                disabled={!allowManualRevalidate || revalidateLoading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-subtle-a80)] bg-transparent px-3 py-2 text-[12px] font-medium text-[var(--ef-text-secondary)] transition hover:border-[var(--ef-purple-border)] hover:text-[var(--ef-text-primary)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${revalidateLoading ? 'animate-spin' : ''}`} />
                <span>{revalidateLoading ? 'Revalidating...' : 'Revalidate After Source Fix'}</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : decisionId ? (
        /* Branch B: Linked Decision Present — Embedded Review & Disposition Controls */
        <div className="mt-3.5 space-y-3" data-testid="validator-decision-controls">
          <p className="text-[12px] leading-relaxed text-[var(--ef-text-secondary)]">
            Hold, escalate, or record your review disposition directly below. Approval-impacting finalization completes in Execution once synced by a completed validation run.
          </p>

          <div>
            <label
              htmlFor={`validator-decision-rationale-${layout}`}
              className="block text-[11.5px] font-medium text-[var(--ef-text-secondary)]"
            >
              Review notes <span className="text-[var(--ef-text-muted)]">(logged to audit trail)</span>
            </label>
            <textarea
              id={`validator-decision-rationale-${layout}`}
              value={justification}
              onChange={(event) => setJustification(event.target.value)}
              rows={3}
              placeholder="Note what you verified, what evidence is missing, or why this is held or escalated..."
              className="mt-1.5 w-full rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-primary)] px-3 py-2 text-[13px] text-[var(--ef-text-primary)] placeholder:text-[var(--ef-text-muted)] outline-none transition focus:border-[var(--ef-purple-primary)]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void runDecisionAction('hold')}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3 py-2 text-[12px] font-semibold text-[var(--ef-text-primary)] transition hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-hover)] disabled:opacity-45"
            >
              <PauseCircle className="h-3.5 w-3.5 text-[var(--ef-purple-accent)]" />
              <span>{savingDecisionAction === 'hold' ? 'Updating...' : 'Hold / In Review'}</span>
            </button>

            <button
              type="button"
              onClick={() => void runDecisionAction('escalate')}
              disabled={busy || justification.trim().length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-warning-a35)] bg-transparent px-3 py-2 text-[12px] font-semibold text-[var(--ef-warning)] transition hover:bg-[var(--ef-warning-bg)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Flag className="h-3.5 w-3.5" />
              <span>{savingDecisionAction === 'escalate' ? 'Escalating...' : 'Escalate'}</span>
            </button>

            <button
              type="button"
              onClick={() => void runDecisionAction('confirm_feedback')}
              disabled={busy || justification.trim().length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-success-a30)] bg-transparent px-3 py-2 text-[12px] font-semibold text-[var(--ef-success)] transition hover:bg-[var(--ef-success-bg)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{savingDecisionAction === 'confirm_feedback' ? 'Saving...' : 'Confirm Valid'}</span>
            </button>

            <button
              type="button"
              onClick={() => void runDecisionAction('flag_incorrect')}
              disabled={busy || justification.trim().length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-critical-a30)] bg-transparent px-3 py-2 text-[12px] font-semibold text-[var(--ef-critical)] transition hover:bg-[var(--ef-critical-bg)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>{savingDecisionAction === 'flag_incorrect' ? 'Flagging...' : 'Flag Incorrect'}</span>
            </button>
          </div>

          {message ? <p className="text-[12px] font-medium text-[var(--ef-success)]">{message}</p> : null}
          {error ? <p className="text-[12px] font-medium text-[var(--ef-critical)]">{error}</p> : null}
        </div>
      ) : (
        /* Branch C: No Execution Item & No Linked Decision (Advisory / Missing-Source / Unsynced) */
        <div className="mt-3.5 space-y-3" data-testid="validator-no-execution-recovery">
          <p className="text-[12.5px] leading-relaxed text-[var(--ef-text-secondary)]">
            {requiresUploadAction
              ? 'A required governing or supporting document is missing from project truth. Attach it below and revalidate.'
              : isBlocking
                ? 'Execution items sync automatically for action-eligible blockers after a completed validation run. Inspect source evidence or revalidate.'
                : 'Non-blocking advisory check. Inspect linked source documents and update canonical truth if needed.'}
          </p>

          <div className="flex flex-wrap items-center gap-2">
            {onOpenUpload ? (
              <button
                type="button"
                onClick={() => onOpenUpload(null)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-[12px] font-semibold transition ${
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
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3 py-2 text-[12px] font-medium text-[var(--ef-text-primary)] transition hover:border-[var(--ef-purple-border)]"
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
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-subtle-a80)] bg-transparent px-3 py-2 text-[12px] font-medium text-[var(--ef-text-secondary)] transition hover:border-[var(--ef-purple-border)] hover:text-[var(--ef-text-primary)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${revalidateLoading ? 'animate-spin' : ''}`} />
                <span>{revalidateLoading ? 'Revalidating...' : 'Revalidate Project'}</span>
              </button>
            ) : null}
          </div>
        </div>
      )}

      {/* Server-Derived Resolution Case Context (clean hairline section, no heavy box) */}
      {matchedResolutionCase ? (
        <div
          data-testid="validator-resolution-case-bridge"
          className="mt-4 border-t border-[var(--ef-border-subtle-a80)] pt-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span className="font-semibold text-[var(--ef-text-primary)]">
              Resolution Case · <span className="text-[var(--ef-purple-accent)]">{formatImpactTier(matchedResolutionCase.tier)}</span>
            </span>
            <Link
              href={resolveHref}
              className="inline-flex items-center gap-0.5 font-medium text-[var(--ef-purple-accent)] transition hover:text-[var(--ef-text-primary)]"
            >
              <span>Open case</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <p className="mt-1 text-[12px] leading-relaxed text-[var(--ef-text-muted)]">
            {matchedResolutionCase.problem}
          </p>
          {matchedResolutionCase.actions.length > 0 ? (
            <p className="mt-1.5 text-[11.5px] text-[var(--ef-text-secondary)]">
              Available in workspace: {matchedResolutionCase.actions.slice(0, 3).map((a) => formatResolutionActionLabel(a.kind)).join(' · ')}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* Secondary Manual Rate Link */}
      {secondaryRateLink ? (
        <div className="mt-4 space-y-2.5 border-t border-[var(--ef-border-subtle-a80)] pt-3.5" data-testid="secondary-rate-link">
          <button
            type="button"
            onClick={() => setRateLinkOpen((open) => !open)}
            aria-expanded={rateLinkOpen}
            className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--ef-text-primary)] transition hover:border-[var(--ef-purple-border)]"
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

      {/* Quiet Footer: Supporting Shortcuts + Restrained Governance Micro-Copy */}
      <div className="mt-4 space-y-2 border-t border-[var(--ef-border-subtle-a80)] pt-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
          {onOpenUpload && (executionItemId || decisionId) ? (
            <button
              type="button"
              onClick={() => onOpenUpload(null)}
              className="inline-flex items-center gap-1 font-medium text-[var(--ef-text-secondary)] transition hover:text-[var(--ef-text-primary)]"
            >
              <FileUp className="h-3.5 w-3.5 text-[var(--ef-purple-accent)]" />
              <span>Upload source</span>
            </button>
          ) : null}
          {decisionId ? (
            <Link
              href={`/platform/decisions/${decisionId}`}
              className="inline-flex items-center gap-0.5 font-medium text-[var(--ef-text-secondary)] transition hover:text-[var(--ef-text-primary)]"
            >
              <span>Full decision</span>
              <ArrowUpRight className="h-3 w-3" />
            </Link>
          ) : null}
          <Link
            href={resolveHref}
            className="inline-flex items-center gap-0.5 font-medium text-[var(--ef-text-secondary)] transition hover:text-[var(--ef-text-primary)]"
          >
            <span>Resolution workspace</span>
            <ArrowUpRight className="h-3 w-3" />
          </Link>
        </div>

        <p className="text-[11px] leading-relaxed text-[var(--ef-text-muted)]">
          Confirm, Correct, and Override record a finding outcome in Execution. They do not change a source fact or governing authority.
        </p>
      </div>
    </div>
  );
}
