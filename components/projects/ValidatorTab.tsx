'use client';

import { ContractCeilingNote } from '@/components/projects/ContractCeilingNote';
import { CeilingHoldNotice } from '@/components/projects/CeilingHoldNotice';
import { correctableFieldLabel, pausedValidationActionText } from '@/lib/validator/pausedValidationGuidance';
import Link from 'next/link';
import { buildDocumentFieldCorrectionHref, buildProjectDocumentHref } from '@/lib/documentNavigation';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ForgeMetricCard } from '@/components/forge/ForgeMetricCard';
import { ForgeSectionCard } from '@/components/forge/ForgeSectionCard';
import { ValidatorDecisionExecutionPanel } from '@/components/validator/ValidatorDecisionExecutionPanel';
import { ValidatorEvidenceDrawer } from '@/components/validator/ValidatorEvidenceDrawer';
import { ValidatorFindingsPanel } from '@/components/validator/ValidatorFindingsPanel';
import { getIssueDisplayLabel } from '@/lib/issueDisplayFormatter';
import { resolutionWorkspaceHref } from '@/lib/resolution/resolutionDeepLink';
import type { IssueObject } from '@/lib/issueObjects';
import {
  type CanonicalTransactionSummary,
  type CanonicalProjectDocumentRelationshipInput,
  type CanonicalProjectGovernedAuthorityInput,
  type CanonicalProjectTransactionDatasetInput,
  type CanonicalProjectTruthDocumentInput,
  type CanonicalProjectTruthState,
  type CanonicalProjectValidatorCoverageItem,
} from '@/lib/projectFacts';
import { supabase } from '@/lib/supabaseClient';
import {
  resolveValidatorTabSummary,
  resolveValidatorTabWorkspace,
  type ValidatorTabStoredSummary,
} from '@/lib/validator/validatorWorkspaceLoad';
import { isPersistedValidationFindingId, normalizeValidationFinding } from '@/lib/validator/findingSemantics';
import {
  latestValidationAttemptBlocksRevalidate,
  latestValidationAttemptNeedsAttention,
  resolveLatestValidationAttempt,
  resolveValidationCurrency,
  type LatestValidationAttemptFailure,
  type ValidationCurrency,
} from '@/lib/validator/latestValidationAttempt';
import type {
  ValidationEvidence,
  ValidationFinding,
  ValidationRun,
  ValidationStatus,
  ValidationSummary,
  ValidationTriggerSource,
} from '@/types/validator';

type ValidatorTabProps = {
  projectId: string;
  documents?: readonly CanonicalProjectTruthDocumentInput[];
  /**
   * V1 acceptance: the project's relationships and its governed read (null =
   * the server's explicit legacy answer). The stored summary's contract values
   * are compared with them; without them they hold.
   */
  documentRelationships?: readonly CanonicalProjectDocumentRelationshipInput[];
  governedAuthority?: CanonicalProjectGovernedAuthorityInput | null;
  transactionDatasets?: readonly CanonicalProjectTransactionDatasetInput[];
  transactionSummary?: CanonicalTransactionSummary | null;
  validationEvidence?: readonly ValidationEvidence[];
  issueObjects?: readonly IssueObject[];
  findingsEmptyState?: string;
  onProjectRefresh?: (() => void) | (() => Promise<void>);
};

type ValidatorProjectRow = {
  validation_status: ValidationStatus | null;
  validation_summary_json: unknown;
};

type ValidatorRunRow = Pick<
  ValidationRun,
  'id' | 'run_at' | 'completed_at' | 'triggered_by' | 'rules_applied' | 'status'
> & { terminal_reason?: string | null };

type RevalidateTriggerResult =
  | {
      status: 'triggered';
      mode: 'sync' | 'background';
      inputsSnapshotHash: string;
    }
  | {
      status: 'skipped';
      reason: 'in_flight' | 'unchanged';
    }
  | {
      status: 'failed';
      error: string;
      authorityFailure?: { documentId: string; authorityStatus: string; correctableFieldKeys?: readonly string[] };
    };

type GateTone = 'critical' | 'warning' | 'success';
type ApprovalGateDisplayState = 'blocked' | 'needs_review' | 'not_ready' | 'validated';

const EMPTY_SUMMARY: ValidationSummary = {
  status: 'NOT_READY',
  last_run_at: null,
  critical_count: 0,
  warning_count: 0,
  info_count: 0,
  open_count: 0,
  blocked_reasons: [],
  trigger_source: null,
  validator_status: 'NEEDS_REVIEW',
  validator_open_items: [],
  validator_blockers: [],
  contract_invoice_reconciliation: null,
  invoice_transaction_reconciliation: null,
  cross_document_rate_verification: null,
  reconciliation: null,
  exposure: null,
};

const TRIGGER_SOURCE_LABELS: Record<ValidationTriggerSource, string> = {
  document_processed: 'Document Processed',
  fact_override: 'Fact Override',
  review_confirmed: 'Review Confirmed',
  review_flagged: 'Review Flagged',
  review_corrected: 'Review Corrected',
  override_applied: 'Override Applied',
  relationship_change: 'Relationship Change',
  manual: 'Manual',
};

const COVERAGE_ITEM_CONFIG: Record<
  string,
  {
    label: string;
    order: number;
  }
> = {
  missing_supporting_data: {
    label: 'Support Coverage',
    order: 0,
  },
  incomplete_evidence: {
    label: 'Evidence Completeness',
    order: 1,
  },
  unresolved_required_fields: {
    label: 'Required Fields / Missing Data',
    order: 2,
  },
};

function isValidationStatus(value: unknown): value is ValidationStatus {
  return (
    value === 'NOT_READY'
    || value === 'BLOCKED'
    || value === 'VALIDATED'
    || value === 'FINDINGS_OPEN'
  );
}

function sortFindings(findings: ValidationFinding[]): ValidationFinding[] {
  const categoryRank: Record<ValidationFinding['category'], number> = {
    required_sources: 0,
    identity_consistency: 1,
    financial_integrity: 2,
    ticket_integrity: 3,
  };

  return [...findings].sort((left, right) => {
    const categoryDelta = categoryRank[left.category] - categoryRank[right.category];
    if (categoryDelta !== 0) {
      return categoryDelta;
    }

    const leftSeverity = normalizeValidationFinding(left).business_severity;
    const rightSeverity = normalizeValidationFinding(right).business_severity;
    const severityDelta =
      (leftSeverity === 'critical' ? 0 : leftSeverity === 'high' ? 1 : leftSeverity === 'medium' ? 2 : 3)
      - (rightSeverity === 'critical' ? 0 : rightSeverity === 'high' ? 1 : rightSeverity === 'medium' ? 2 : 3);
    if (severityDelta !== 0) {
      return severityDelta;
    }

    const ruleDelta = left.rule_id.localeCompare(right.rule_id, 'en-US');
    if (ruleDelta !== 0) {
      return ruleDelta;
    }

    return left.subject_id.localeCompare(right.subject_id, 'en-US');
  });
}

function formatTimestamp(value: string | null): string {
  if (!value) {
    return 'Not available';
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return 'Not available';
  }

  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(parsed);
}

function formatTriggerSource(source: ValidationTriggerSource | null): string {
  if (!source) {
    return 'Automatic';
  }

  return TRIGGER_SOURCE_LABELS[source];
}

function formatCurrency(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'Not available';
  }

  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 2,
  }).format(value);
}

function truthStateBadgeClass(state: CanonicalProjectTruthState): string {
  switch (state) {
    case 'resolved':
      return 'border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] text-[var(--ef-success-soft)]';
    case 'derived':
      return 'border-[var(--ef-border-subtle-a70)] bg-[var(--ef-surface-hover-a70)] text-[var(--ef-text-secondary)]';
    case 'conflicted':
    case 'requires_review':
      return 'border-[var(--ef-warning-a35)] bg-[var(--ef-warning-bg)] text-[var(--ef-warning-soft)]';
    case 'unresolved':
    case 'missing':
    default:
      return 'border-[var(--ef-critical-a40)] bg-[var(--ef-critical-bg)] text-[var(--ef-critical-soft)]';
  }
}

function truthStateLabel(state: CanonicalProjectTruthState): string {
  switch (state) {
    case 'resolved':
      return 'Resolved';
    case 'derived':
      return 'Derived';
    case 'conflicted':
      return 'Conflicted';
    case 'requires_review':
      return 'Requires Review';
    case 'unresolved':
      return 'Unresolved';
    case 'missing':
    default:
      return 'Missing';
  }
}

function statusItemValueClass(state: CanonicalProjectTruthState): string {
  switch (state) {
    case 'resolved':
      return 'text-[var(--ef-text-primary)]';
    case 'derived':
      return 'text-[var(--ef-text-primary)]';
    case 'conflicted':
    case 'requires_review':
      return 'text-[var(--ef-warning-soft)]';
    case 'unresolved':
    case 'missing':
    default:
      return 'text-[var(--ef-critical-soft)]';
  }
}

function approvalGateState(params: {
  status: ValidationStatus;
  blockerCount: number;
  openFindingCount: number;
}): ApprovalGateDisplayState {
  if (params.status === 'VALIDATED') return 'validated';
  if (params.status === 'BLOCKED' || params.blockerCount > 0) return 'blocked';
  if (params.status === 'NOT_READY' && params.openFindingCount === 0) return 'not_ready';
  return 'needs_review';
}

function approvalGateLabel(state: ApprovalGateDisplayState): string {
  switch (state) {
    case 'blocked':
      return 'Blocked';
    case 'validated':
      return 'Clear';
    case 'not_ready':
      return 'Not Ready';
    case 'needs_review':
    default:
      return 'Needs Review';
  }
}

function approvalGateTone(state: ApprovalGateDisplayState): GateTone {
  switch (state) {
    case 'blocked':
      return 'critical';
    case 'validated':
      return 'success';
    case 'needs_review':
    case 'not_ready':
    default:
      return 'warning';
  }
}

function metricToneForGate(tone: GateTone): 'critical' | 'warning' | 'success' {
  switch (tone) {
    case 'critical':
      return 'critical';
    case 'success':
      return 'success';
    case 'warning':
    default:
      return 'warning';
  }
}

function approvalGatePanelClassName(tone: GateTone): string {
  switch (tone) {
    case 'critical':
      return 'border-[var(--ef-critical-a40)] bg-[var(--ef-critical-bg)]';
    case 'success':
      return 'border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)]';
    case 'warning':
    default:
      return 'border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)]';
  }
}

function approvalGateLabelClassName(tone: GateTone): string {
  switch (tone) {
    case 'critical':
      return 'text-[var(--ef-critical-soft)]';
    case 'success':
      return 'text-[var(--ef-success-soft)]';
    case 'warning':
    default:
      return 'text-[var(--ef-warning-soft)]';
  }
}

function approvalGateExplanation(params: {
  state: ApprovalGateDisplayState;
  summary: ValidationSummary;
  criticalCount: number;
}): string {
  const blockedReason = params.summary.blocked_reasons.find(
    (reason) => typeof reason === 'string' && reason.trim().length > 0,
  );
  if (params.state === 'blocked' && blockedReason) {
    return blockedReason;
  }

  switch (params.state) {
    case 'blocked':
      return params.criticalCount === 1
        ? 'One approval blocker still prevents this project from moving forward.'
        : `${params.criticalCount} approval blockers still prevent this project from moving forward.`;
    case 'validated':
      return 'Validator is not showing any active blocker-level mismatches right now.';
    case 'not_ready':
      return 'No blockers are open, but approval readiness has not settled.';
    case 'needs_review':
    default:
      return 'Operator review is required before approval can proceed.';
  }
}

function approvalGateAmount(summary: ValidationSummary): number | null {
  return (
    summary.exposure?.total_billed_amount
    ?? summary.total_billed
    ?? summary.exposure?.invoices.find(
      (invoice) => typeof invoice.billed_amount === 'number' && Number.isFinite(invoice.billed_amount),
    )?.billed_amount
    ?? null
  );
}

function ReadinessGapCard(props: {
  item: CanonicalProjectValidatorCoverageItem;
  label: string;
}) {
  const { item, label } = props;

  return (
    <ForgeSectionCard as="section" surface="secondary" radius="sm" padding="md">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--ef-text-muted)]">
          {label}
        </p>
        <span className={`rounded-sm px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.14em] ${truthStateBadgeClass(item.state)}`}>
          {truthStateLabel(item.state)}
        </span>
      </div>
      <p className={`mt-3 text-base font-semibold tracking-tight ${statusItemValueClass(item.state)}`}>
        {item.value}
      </p>
      <p className="mt-2 text-sm leading-6 text-[var(--ef-text-secondary)]">
        {item.impact}
      </p>
    </ForgeSectionCard>
  );
}

function findComparableResolvedIssue(
  issueObjects: readonly IssueObject[],
  selectedIssue: IssueObject,
): IssueObject | null {
  const comparable = issueObjects
    .filter((issue) =>
      issue.issueId !== selectedIssue.issueId
      && issue.issueType === selectedIssue.issueType
      && issue.lifecycleState === 'resolved',
    )
    .sort((left, right) => {
      const leftTime = left.executedAt?.getTime() ?? left.decisionMadeAt?.getTime() ?? 0;
      const rightTime = right.executedAt?.getTime() ?? right.decisionMadeAt?.getTime() ?? 0;
      return rightTime - leftTime;
    });

  return comparable[0] ?? null;
}

function buildOdpNote(issueObjects: readonly IssueObject[], selectedIssue: IssueObject | null): string | null {
  if (!selectedIssue) return null;
  const comparable = findComparableResolvedIssue(issueObjects, selectedIssue);
  if (!comparable) return null;

  const when = comparable.executedAt ?? comparable.decisionMadeAt;
  const outcome = comparable.executionItem?.outcome ?? comparable.decision?.status ?? 'resolved';
  const label = getIssueDisplayLabel(comparable.issueType, comparable.title).title;

  return `A similar finding (${label}) on this project was ${outcome}${when ? ` on ${when.toLocaleDateString()}` : ' previously'}. This is context only and has not been applied to the finding you are reviewing.`;
}

export function ValidatorTab({
  projectId,
  documents = [],
  documentRelationships,
  governedAuthority,
  transactionDatasets = [],
  transactionSummary = null,
  validationEvidence = [],
  issueObjects = [],
  findingsEmptyState = 'No open or recently resolved validator findings are on record for this project.',
  onProjectRefresh,
}: ValidatorTabProps) {
  const searchParams = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // November 26 acceptance (STA-2): the stored summary as written. Both stages
  // (the summary cards and the workspace) evaluate it against the current
  // authority; neither works from the other's projection.
  const [storedSummary, setStoredSummary] = useState<ValidatorTabStoredSummary | null>(null);
  const [findings, setFindings] = useState<ValidationFinding[]>([]);
  const [latestRun, setLatestRun] = useState<ValidatorRunRow | null>(null);
  const [latestFailure, setLatestFailure] = useState<LatestValidationAttemptFailure | null>(null);
  const [validationCurrency, setValidationCurrency] = useState<ValidationCurrency>({ kind: 'unknown' });
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const [evidenceByFindingId, setEvidenceByFindingId] = useState<Record<string, ValidationEvidence[]>>(() =>
    validationEvidence.reduce<Record<string, ValidationEvidence[]>>((accumulator, evidence) => {
      const current = accumulator[evidence.finding_id] ?? [];
      current.push(evidence);
      accumulator[evidence.finding_id] = current;
      return accumulator;
    }, {}),
  );
  const [evidenceLoadingId, setEvidenceLoadingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [revalidationHold, setRevalidationHold] = useState<{
    documentId: string; authorityStatus: string; correctableFieldKeys?: readonly string[];
  } | null>(null);
  const [revalidateLoading, setRevalidateLoading] = useState(false);

  useEffect(() => {
    setEvidenceByFindingId(
      validationEvidence.reduce<Record<string, ValidationEvidence[]>>((accumulator, evidence) => {
        const current = accumulator[evidence.finding_id] ?? [];
        current.push(evidence);
        accumulator[evidence.finding_id] = current;
        return accumulator;
      }, {}),
    );
  }, [validationEvidence]);

  const loadValidatorState = useCallback(
    async (showLoading = true) => {
      if (showLoading) {
        setLoading(true);
      }
      setError(null);

      const [projectResult, findingsResult, runResult, completedRunResult] = await Promise.all([
        supabase
          .from('projects')
          .select('validation_status, validation_summary_json, authority_input_revision')
          .eq('id', projectId)
          .maybeSingle(),
        supabase
          .from('project_validation_findings')
          .select('*')
          .eq('project_id', projectId)
          .eq('status', 'open'),
        supabase
          .from('project_validation_runs')
          .select('id, run_at, completed_at, triggered_by, rules_applied, status, terminal_reason')
          .eq('project_id', projectId)
          .order('run_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
        // C-3: the revision the last completed run read, against the project's.
        supabase
          .from('project_validation_runs')
          .select('inputs_authority_revision')
          .eq('project_id', projectId)
          .eq('status', 'complete')
          .order('run_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);

      if (projectResult.error) {
        throw new Error(projectResult.error.message);
      }
      if (findingsResult.error) {
        throw new Error(findingsResult.error.message);
      }
      if (runResult.error) {
        throw new Error(runResult.error.message);
      }

      const validatorProject = (projectResult.data ?? {
        validation_status: 'NOT_READY',
        validation_summary_json: null,
      }) as ValidatorProjectRow;
      const loadedFindings = sortFindings((findingsResult.data ?? []) as ValidationFinding[]);
      const status = isValidationStatus(validatorProject.validation_status)
        ? validatorProject.validation_status
        : 'NOT_READY';
      const nextStoredSummary: ValidatorTabStoredSummary = {
        raw: validatorProject.validation_summary_json,
        status,
        findings: loadedFindings,
        transactionDatasets,
      };
      const loadedFindingIds = loadedFindings.map((finding) => finding.id);
      const evidenceByLoadedFindingId: Record<string, ValidationEvidence[]> = {};
      if (loadedFindingIds.length > 0) {
        const evidenceResult = await supabase
          .from('project_validation_evidence')
          .select('*')
          .in('finding_id', loadedFindingIds);

        if (!evidenceResult.error) {
          for (const row of (evidenceResult.data ?? []) as ValidationEvidence[]) {
            const current = evidenceByLoadedFindingId[row.finding_id] ?? [];
            current.push(row);
            evidenceByLoadedFindingId[row.finding_id] = current;
          }
        }
      }

      setStoredSummary(nextStoredSummary);
      setFindings(loadedFindings);
      setEvidenceByFindingId((current) => ({
        ...current,
        ...evidenceByLoadedFindingId,
      }));
      // The latest attempt drives the operator view (founder decision 2026-12-01).
      // A failed run's reason is the status_changed event the server recorded on it.
      const nextLatestRun = (runResult.data ?? null) as ValidatorRunRow | null;
      let nextLatestFailure: LatestValidationAttemptFailure | null = null;
      if (nextLatestRun?.status === 'failed') {
        const failureResult = await supabase
          .from('activity_events')
          .select('new_value')
          .eq('entity_type', 'project_validation_run')
          .eq('entity_id', nextLatestRun.id)
          .eq('event_type', 'status_changed')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        const value = (failureResult.data as { new_value?: Record<string, unknown> | null } | null)?.new_value ?? null;
        if (!failureResult.error && value) {
          nextLatestFailure = {
            reason_code: typeof value.reason_code === 'string' ? value.reason_code : null,
            reason: typeof value.reason === 'string' ? value.reason : null,
          };
        }
      }
      setLatestRun(nextLatestRun);
      setLatestFailure(nextLatestFailure);
      setValidationCurrency(completedRunResult.error
        ? { kind: 'unknown' }
        : resolveValidationCurrency(
          (projectResult.data as { authority_input_revision?: number | null } | null)?.authority_input_revision ?? null,
          (completedRunResult.data ?? null) as { inputs_authority_revision?: number | null } | null,
        ));
      setLoading(false);
    },
    [projectId, transactionDatasets],
  );

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        await loadValidatorState(true);
      } catch (loadError) {
        if (cancelled) {
          return;
        }

        setError(
          loadError instanceof Error
            ? loadError.message
            : 'Failed to load validator data.',
        );
        setLoading(false);
      }
    };

    void load();

    return () => {
      cancelled = true;
    };
  }, [loadValidatorState]);

  const latestAttempt = useMemo(
    () => resolveLatestValidationAttempt(latestRun, latestFailure, Date.now()),
    [latestRun, latestFailure],
  );
  // A pending/running row whose worker is gone (stalled) is not in progress:
  // it must not hold the Revalidate action or keep the tab polling.
  const validationInProgress = latestAttempt.kind === 'in_progress';
  const allowManualRevalidate = !latestValidationAttemptBlocksRevalidate(latestAttempt) && !revalidateLoading;

  const triggerManualRevalidate = useCallback(async () => {
    if (!allowManualRevalidate) return;
    setRevalidateLoading(true);
    setNotice(null);
    setError(null);
    setRevalidationHold(null);

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (!session?.access_token) {
        throw new Error('Not signed in. Please refresh and sign in again.');
      }

      const res = await fetch(`/api/projects/${projectId}/revalidate`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
        },
      });
      const body = await res.json().catch(() => null) as {
        ok?: boolean;
        code?: string;
        error?: string;
        result?: RevalidateTriggerResult;
      } | null;
      if (!res.ok || !body?.ok) {
        if (res.status === 401 || body?.code === 'UNAUTHORIZED') {
          throw new Error('Not signed in. Please refresh and sign in again.');
        }
        if (res.status === 403 || body?.code === 'PROJECT_ACCESS_DENIED') {
          throw new Error('You are not authorized to revalidate this project.');
        }
        throw new Error(body?.error ?? 'Validation failed. Please try again.');
      }

      const result = body.result;
      if (!result) {
        throw new Error('Validation response was missing a trigger result.');
      }

      if (result.status === 'failed') {
        if (result.authorityFailure) {
          setRevalidationHold(result.authorityFailure);
          return;
        }
        throw new Error(result.error || 'Validation failed. Please try again.');
      }

      await loadValidatorState(false);
      await onProjectRefresh?.();

      if (result.status === 'skipped') {
        setNotice(
          result.reason === 'unchanged'
            ? 'Validation skipped: project inputs have not changed since the last completed run.'
            : 'Validation skipped: a validation run is already in progress.',
        );
        return;
      }

      if (result.mode === 'background') {
        setNotice('Validation started in the background. Validator state will refresh as the run completes.');
        window.setTimeout(() => {
          void loadValidatorState(false).catch((refreshError) => {
            setError(refreshError instanceof Error ? refreshError.message : 'Failed to refresh validator data.');
          });
        }, 5_000);
        return;
      }

      setNotice('Validation completed and validator state refreshed.');
    } catch (revalidateError) {
      setError(revalidateError instanceof Error ? revalidateError.message : 'Failed to trigger revalidation.');
    } finally {
      setRevalidateLoading(false);
    }
  }, [allowManualRevalidate, loadValidatorState, onProjectRefresh, projectId]);

  useEffect(() => {
    if (!validationInProgress) {
      return;
    }

    let cancelled = false;
    const intervalId = window.setInterval(() => {
      void loadValidatorState(false).catch((pollError) => {
        if (cancelled) {
          return;
        }

        setError(
          pollError instanceof Error
            ? pollError.message
            : 'Failed to refresh validator data.',
        );
      });
    }, 5_000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [loadValidatorState, validationInProgress]);

  // Restore the deep-linked finding/decision/execution item selection (Ask
  // responses, execution links, prior decision context CTAs), falling back to
  // the highest-priority open finding once the project's issue objects load.
  useEffect(() => {
    if (issueObjects.length === 0) {
      setSelectedIssueId(null);
      return;
    }

    const requestedIssueId = searchParams.get('selectedIssue');
    const requestedFindingId = searchParams.get('findingId');
    const requestedDecisionId = searchParams.get('decisionId');
    const requestedExecutionItemId = searchParams.get('executionItemId');

    const requested =
      (requestedExecutionItemId
        ? issueObjects.find((issue) =>
            issue.executionItemId === requestedExecutionItemId
            || issue.issueId === `exec:${requestedExecutionItemId}`,
          )
        : null)
      ?? (requestedIssueId ? issueObjects.find((issue) => issue.issueId === requestedIssueId) : null)
      ?? (requestedFindingId ? issueObjects.find((issue) => issue.findingId === requestedFindingId) : null)
      ?? (requestedDecisionId ? issueObjects.find((issue) => issue.decisionId === requestedDecisionId) : null);

    if (requested) {
      setSelectedIssueId(requested.issueId);
      return;
    }

    setSelectedIssueId((current) => {
      if (current && issueObjects.some((issue) => issue.issueId === current)) {
        return current;
      }
      return issueObjects[0]?.issueId ?? null;
    });
  }, [issueObjects, searchParams]);

  const selectedIssue = useMemo(
    () => issueObjects.find((issue) => issue.issueId === selectedIssueId) ?? null,
    [issueObjects, selectedIssueId],
  );
  const selectedFinding = selectedIssue?.finding ?? null;
  const selectedFindingId = selectedFinding?.id ?? null;

  useEffect(() => {
    if (!selectedFindingId || evidenceByFindingId[selectedFindingId]) {
      return;
    }
    // D-4: a synthetic (decision-backed) finding has no stored evidence rows;
    // querying its non-UUID id is a 400 that surfaced as a false load error.
    if (!isPersistedValidationFindingId(selectedFindingId)) {
      setEvidenceByFindingId((current) => ({ ...current, [selectedFindingId]: [] }));
      return;
    }

    let cancelled = false;

    const loadEvidence = async () => {
      setEvidenceLoadingId(selectedFindingId);

      try {
        const { data, error: evidenceError } = await supabase
          .from('project_validation_evidence')
          .select('*')
          .eq('finding_id', selectedFindingId);

        if (cancelled) {
          return;
        }
        if (evidenceError) {
          setNotice('Evidence could not be loaded for the selected issue.');
          setEvidenceLoadingId(null);
          return;
        }

        setEvidenceByFindingId((current) => ({
          ...current,
          [selectedFindingId]: (data ?? []) as ValidationEvidence[],
        }));
        setEvidenceLoadingId(null);
      } catch {
        if (cancelled) {
          return;
        }

        setNotice('Evidence could not be loaded for the selected issue.');
        setEvidenceLoadingId(null);
      }
    };

    void loadEvidence();

    return () => {
      cancelled = true;
    };
  }, [evidenceByFindingId, selectedFindingId]);

  const currentAuthority = useMemo(
    () => ({ documents, documentRelationships, governedAuthority }),
    [documents, documentRelationships, governedAuthority],
  );
  const summary = useMemo(
    () => storedSummary ? resolveValidatorTabSummary(storedSummary, currentAuthority) : EMPTY_SUMMARY,
    [storedSummary, currentAuthority],
  );
  const status = summary.status;
  const selectedEvidence = selectedFindingId
    ? evidenceByFindingId[selectedFindingId] ?? []
    : [];
  const odpNote = useMemo(
    () => buildOdpNote(issueObjects, selectedIssue),
    [issueObjects, selectedIssue],
  );
  // These describe the published (last completed) validation shown in the gate,
  // so they fall back to the newest run only when that run is the completed one.
  const completedLatestRun = latestRun?.status === 'complete' ? latestRun : null;
  const lastRunAt = summary.last_run_at ?? completedLatestRun?.completed_at ?? completedLatestRun?.run_at ?? null;
  const triggerSource = summary.trigger_source ?? completedLatestRun?.triggered_by ?? null;
  const rulesAppliedCount = Array.isArray(completedLatestRun?.rules_applied)
    ? completedLatestRun.rules_applied.length
    : 0;
  const attemptNeedsAttention = latestValidationAttemptNeedsAttention(latestAttempt);
  const findingsWrittenByAttempt = attemptNeedsAttention
    ? findings.filter((finding) => finding.status === 'open' && finding.run_id === latestAttempt.runId).length
    : 0;
  const selectedFindingFromAttempt = attemptNeedsAttention && selectedFinding?.run_id === latestAttempt.runId;
  const validatorWorkspace = useMemo(
    // undefined governed authority (no governed read supplied) stays unknown and holds.
    () => resolveValidatorTabWorkspace(loading, storedSummary, summary, currentAuthority, {
      transactionDatasets,
      precomputed: transactionSummary,
    }),
    [currentAuthority, loading, storedSummary, summary, transactionDatasets, transactionSummary],
  );
  const readinessGaps = useMemo(
    () => [...(validatorWorkspace?.coverage_items ?? [])]
      .filter((item) => COVERAGE_ITEM_CONFIG[item.key] != null)
      .sort((left, right) => COVERAGE_ITEM_CONFIG[left.key]!.order - COVERAGE_ITEM_CONFIG[right.key]!.order)
      .slice(0, 3),
    [validatorWorkspace],
  );
  const actionableReadinessGaps = useMemo(
    () => readinessGaps.filter((item) => item.state !== 'derived'),
    [readinessGaps],
  );
  const readinessContextItems = useMemo(
    () => readinessGaps.filter((item) => item.state === 'derived'),
    [readinessGaps],
  );
  const gateAmount = approvalGateAmount(summary);
  const canonicalBlockerCount =
    summary.blocker_count
    ?? summary.critical_count
    ?? summary.validator_blockers.length;
  const openFindingCount =
    summary.open_count
    ?? summary.validator_open_items.length
    ?? findings.filter((finding) => finding.status === 'open').length;
  const gateDisplayState: ApprovalGateDisplayState = approvalGateState({
    status,
    blockerCount: canonicalBlockerCount,
    openFindingCount,
  });
  const gateTone = approvalGateTone(gateDisplayState);
  const gateExplanation = approvalGateExplanation({
    state: gateDisplayState,
    summary,
    criticalCount: canonicalBlockerCount,
  });

  if (loading) {
    return (
      <div className="space-y-6" aria-busy="true" aria-live="polite">
        <section className="ef-precision-card p-5">
          <p className="text-[11px] font-semibold text-[var(--ef-purple-accent)]">
            Validator
          </p>
          <h2 className="ef-display mt-2 text-[20px] font-bold text-[var(--ef-text-primary)]">
            Loading current validator state…
          </h2>
          <p className="mt-2 text-[13px] text-[var(--ef-text-secondary)]">
            Loading the current approval status, coverage, findings, and evidence. No provisional validator state is shown.
          </p>
          <div className="mt-5 grid gap-3 md:grid-cols-3">
            {[0, 1, 2].map((index) => (
              <div key={index} className="ef-skeleton h-24 rounded-xl" />
            ))}
          </div>
        </section>
        <section id="validator-findings" className="ef-precision-card px-5 py-5 text-[13px] text-[var(--ef-text-muted)]">
          Loading validator findings…
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {(validationCurrency.kind === 'inputs_changed' || validationCurrency.kind === 'unbound') && !validationInProgress ? (
        <section
          data-testid="validator-currency"
          className="rounded-xl border border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] p-4 text-[13px] text-[var(--ef-text-primary)]"
        >
          <p className="font-semibold text-[var(--ef-warning)]">{validationCurrency.headline}</p>
          <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--ef-text-secondary)]">{validationCurrency.detail}</p>
        </section>
      ) : null}

      {attemptNeedsAttention ? (
        <section
          data-testid="validator-latest-attempt"
          className="rounded-xl border border-[var(--ef-critical-a30)] border-l-[3.5px] border-l-[var(--ef-critical)] bg-[var(--ef-critical-bg)] p-5 text-[13px] text-[var(--ef-text-primary)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-semibold text-[var(--ef-critical)]">
              Latest Validation Attempt · Did Not Complete
            </p>
            <p className="ef-tabular text-[12px] text-[var(--ef-text-secondary)]">
              {latestAttempt.kind === 'stalled'
                ? `Started ${formatTimestamp(latestAttempt.startedAt)}`
                : `Ended ${formatTimestamp(latestAttempt.endedAt)}`}
            </p>
          </div>
          <h2 className="ef-display mt-1.5 text-[18px] font-bold text-[var(--ef-text-primary)]">{latestAttempt.headline}</h2>
          <p className="mt-2 text-[13px] text-[var(--ef-text-secondary)]">{latestAttempt.reason}</p>
          <p className="mt-1.5 font-semibold text-[var(--ef-text-primary)]">{latestAttempt.guidance}</p>
          <p className="mt-2.5 text-[12px] leading-relaxed text-[var(--ef-text-secondary)]">
            This attempt produced no validation result. The published approval gate below is from the last completed
            validation{lastRunAt ? ` (${formatTimestamp(lastRunAt)})` : ''}, not from this attempt, and a failed or
            refused attempt makes nothing eligible for approval.
            {findingsWrittenByAttempt > 0
              ? ` ${findingsWrittenByAttempt} open finding${findingsWrittenByAttempt === 1 ? ' was' : 's were'} last written by this attempt before it stopped; treat ${findingsWrittenByAttempt === 1 ? 'it' : 'them'} as diagnostic, not as a validated result, until a validation completes.`
              : ''}
          </p>
        </section>
      ) : null}

      <section className={`rounded-2xl border p-5 shadow-[var(--ef-rim-light),var(--ef-shadow-card)] ${approvalGatePanelClassName(gateTone)}`}>
        <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
          <div className="max-w-3xl">
            <p className="text-[11px] font-semibold text-[var(--ef-text-muted)]">
              Published Approval Gate
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <h2 className={`ef-display text-[28px] font-bold tracking-tight ${approvalGateLabelClassName(gateTone)}`}>
                {approvalGateLabel(gateDisplayState)}
              </h2>
              {validationInProgress ? (
                <span className="rounded-full border border-[var(--ef-purple-border)] bg-[var(--ef-surface-elevated)] px-3 py-1 text-[11px] font-semibold text-[var(--ef-purple-accent)]">
                  Validation in progress
                </span>
              ) : null}
            </div>
            <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--ef-text-secondary)]">
              {gateExplanation}
            </p>
            {summary.nte_amount != null ? (
              <p className="mt-1.5 text-[13px] text-[var(--ef-text-secondary)]">
                Contract ceiling <span className="ef-tabular font-semibold text-[var(--ef-text-primary)]">{formatCurrency(summary.nte_amount)}</span>
              </p>
            ) : null}
            {validatorWorkspace?.ceilingPresentation && <ContractCeilingNote note={validatorWorkspace.ceilingPresentation} />}
            {validatorWorkspace?.ceilingHold && <CeilingHoldNotice hold={validatorWorkspace.ceilingHold} />}
          </div>

          <div className="flex flex-wrap gap-2">
            {gateDisplayState === 'needs_review' || gateDisplayState === 'not_ready' ? null : (
              <Link
                href="#validator-findings"
                className="rounded-lg border border-[var(--ef-purple-border)] bg-[var(--ef-background-secondary)] px-3.5 py-2 text-[12px] font-semibold text-[var(--ef-text-primary)] transition hover:bg-[var(--ef-surface-hover)]"
              >
                Review Findings
              </Link>
            )}
            <button
              type="button"
              onClick={triggerManualRevalidate}
              disabled={!allowManualRevalidate}
              className={`rounded-lg border px-4 py-2 text-[12px] font-semibold transition ${
                allowManualRevalidate
                  ? 'ef-btn-primary border-transparent'
                  : 'cursor-not-allowed border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] text-[var(--ef-text-muted)]'
              }`}
            >
              {revalidateLoading ? 'Revalidating…' : 'Revalidate Project'}
            </button>
            {gateDisplayState === 'not_ready' ? (
              <p className="basis-full text-[12px] leading-relaxed text-[var(--ef-text-secondary)]">
                Approval needs a current completed validation. Check the readiness gaps and any unavailable evidence below, address the cause, then revalidate.
              </p>
            ) : null}
          </div>
        </div>

        <div className="mt-5 grid gap-3 md:grid-cols-3">
          <ForgeMetricCard
            label="Billed Exposure"
            value={formatCurrency(gateAmount)}
            supporting="Invoice billed amount currently in the approval path."
            tone={metricToneForGate(gateTone)}
            radius="lg"
            valueSize="lg"
            labelWeight="bold"
          />
          <ForgeMetricCard
            label="Critical Blockers"
            value={String(canonicalBlockerCount)}
            supporting={
              canonicalBlockerCount === 1
                ? 'One published blocker prevents approval.'
                : `${canonicalBlockerCount} published blockers prevent approval.`
            }
            tone={metricToneForGate(canonicalBlockerCount > 0 ? 'critical' : gateTone)}
            radius="lg"
            valueSize="lg"
            labelWeight="bold"
          />
          <ForgeMetricCard
            label="Open Diagnostic Findings"
            value={String(openFindingCount)}
            supporting={
              openFindingCount === 0
                ? 'No open diagnostic findings recorded.'
                : `${openFindingCount} open finding${openFindingCount === 1 ? '' : 's'} surfaced for operator review.`
            }
            tone={openFindingCount > 0 ? 'warning' : metricToneForGate(gateTone)}
            radius="lg"
            valueSize="lg"
            labelWeight="bold"
          />
        </div>

        <div className="mt-4 flex flex-wrap gap-2.5">
          <div className="rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] px-3 py-1.5 text-[12px] text-[var(--ef-text-secondary)]">
            <span className="ef-tabular font-semibold text-[var(--ef-text-primary)]">{formatTimestamp(lastRunAt)}</span> · last completed run
          </div>
          <div className="rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] px-3 py-1.5 text-[12px] text-[var(--ef-text-secondary)]">
            <span className="font-semibold text-[var(--ef-text-primary)]">{formatTriggerSource(triggerSource)}</span> · trigger
          </div>
          {rulesAppliedCount > 0 ? (
            <div className="rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] px-3 py-1.5 text-[12px] text-[var(--ef-text-secondary)]">
              <span className="ef-tabular font-semibold text-[var(--ef-text-primary)]">{rulesAppliedCount}</span> rules applied
            </div>
          ) : null}
        </div>
      </section>

      {notice ? (
        <div className="rounded-xl border border-[var(--ef-purple-border)] bg-[var(--ef-surface-elevated)] px-4 py-3 text-[13px] text-[var(--ef-text-primary)]">
          {notice}
        </div>
      ) : null}

      {error ? (
        <div className="rounded-xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-4 py-3 text-[13px] text-[var(--ef-critical)]">
          {error}
        </div>
      ) : null}

      {revalidationHold ? (
        <div className="rounded-xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-4 py-3.5 text-[13px] text-[var(--ef-text-primary)]">
          <p className="font-semibold text-[var(--ef-critical)]">Validation paused by unavailable document evidence</p>
          <p className="mt-1 text-[var(--ef-text-secondary)]">
            {documents?.find((document) => document.id === revalidationHold.documentId)?.title
              ?? documents?.find((document) => document.id === revalidationHold.documentId)?.name
              ?? 'The affected document'} has {revalidationHold.authorityStatus.replaceAll('_', ' ')} authority.
            Its facts cannot support a current validation decision.
          </p>
          <p className="mt-1 text-[var(--ef-text-secondary)]">{pausedValidationActionText(revalidationHold.correctableFieldKeys ?? null)}</p>
          {/* C-2: open the document on each field to correct, with its correction editor open. */}
          <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1">
            {(revalidationHold.correctableFieldKeys ?? []).map((fieldKey) => (
              <Link
                key={fieldKey}
                data-testid="validator-hold-correct-field"
                className="inline-block font-semibold text-[var(--ef-purple-accent)] underline underline-offset-2"
                href={buildDocumentFieldCorrectionHref(revalidationHold.documentId, fieldKey, projectId)}
              >
                Correct {correctableFieldLabel(fieldKey)} on the document
              </Link>
            ))}
            <Link className="inline-block font-semibold text-[var(--ef-purple-accent)] underline underline-offset-2" href={buildProjectDocumentHref(revalidationHold.documentId, projectId)}>
              Open affected document
            </Link>
          </div>
        </div>
      ) : null}

      <section className="space-y-3.5">
        <div>
          <p className="text-[11.5px] font-semibold text-[var(--ef-purple-accent)]">
            Approval Readiness Gaps
          </p>
          <h3 className="ef-display mt-0.5 text-[16px] font-bold text-[var(--ef-text-primary)]">
            What still needs coverage before approval can settle
          </h3>
        </div>

        {readinessGaps.length === 0 ? (
          <div className="rounded-xl border border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] px-4 py-4 text-[13px] text-[var(--ef-text-secondary)]">
            Validator is not showing a support, evidence, or missing-field readiness gap right now.
          </div>
        ) : actionableReadinessGaps.length === 0 ? (
          <div className="rounded-xl border border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] px-4 py-4 text-[13px] text-[var(--ef-text-secondary)]">
            No coverage gaps require action in this phase.
          </div>
        ) : (
          <div className="grid gap-4 xl:grid-cols-3">
            {actionableReadinessGaps.map((item) => (
              <ReadinessGapCard
                key={item.key}
                item={item}
                label={COVERAGE_ITEM_CONFIG[item.key]?.label ?? item.label}
              />
            ))}
          </div>
        )}
      </section>

      {readinessContextItems.length > 0 ? (
        <section className="space-y-3.5">
          <div>
            <p className="text-[11.5px] font-semibold text-[var(--ef-text-muted)]">
              Readiness Context
            </p>
            <h3 className="ef-display mt-0.5 text-[15px] font-semibold text-[var(--ef-text-secondary)]">
              Items not yet required for this project phase
            </h3>
          </div>

          <div className="grid gap-4 xl:grid-cols-3">
            {readinessContextItems.map((item) => (
              <ReadinessGapCard
                key={item.key}
                item={item}
                label={COVERAGE_ITEM_CONFIG[item.key]?.label ?? item.label}
              />
            ))}
          </div>
        </section>
      ) : null}

      <section id="validator-findings" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[11.5px] font-semibold text-[var(--ef-purple-accent)]">
              Findings · Evidence &amp; Truth · Decision &amp; Execution
            </p>
            <h3 className="ef-display mt-0.5 text-[17px] font-bold text-[var(--ef-text-primary)]">
              Open and recently resolved project issues
            </h3>
            <p className="mt-1 text-[12.5px] text-[var(--ef-text-muted)]">
              Findings and evidence are read-only; authorized outcomes write exclusively through Decision &amp; Execution.
            </p>
          </div>
          <Link
            href={resolutionWorkspaceHref(projectId, { findingId: selectedIssue?.findingId ?? null })}
            data-testid="validator-resolve-link"
            className="inline-flex items-center rounded-lg border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a10)] px-3.5 py-2 text-[12px] font-semibold text-[var(--ef-purple-accent)] transition hover:bg-[var(--ef-purple-primary-a18)]"
          >
            {selectedIssue?.findingId ? 'Resolve in Workspace →' : 'Open Resolution Workspace →'}
          </Link>
        </div>

        {loading ? (
          <div className="ef-precision-card px-5 py-5 text-[13px] text-[var(--ef-text-muted)]">
            Loading validator findings…
          </div>
        ) : (
          <div className="grid items-start gap-4 xl:grid-cols-[minmax(270px,0.9fr)_minmax(0,1.35fr)_minmax(290px,0.9fr)]">
            <div className="ef-precision-card h-[75vh] min-h-[440px] overflow-hidden">
              <ValidatorFindingsPanel
                issues={issueObjects}
                selectedIssueId={selectedIssueId}
                onSelect={setSelectedIssueId}
                emptyState={findingsEmptyState}
              />
            </div>

            <div className="max-h-[75vh] overflow-y-auto">
              {selectedFindingFromAttempt ? (
                <p
                  data-testid="validator-finding-from-attempt"
                  className="mb-2.5 rounded-xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-3.5 py-2.5 text-[12px] text-[var(--ef-text-primary)]"
                >
                  Last written by the latest validation attempt, which did not complete. Diagnostic only: it is not a
                  validated result.
                </p>
              ) : null}
              <ValidatorEvidenceDrawer
                finding={selectedFinding}
                evidence={selectedEvidence}
                documents={documents}
                executionItemId={selectedIssue?.executionItemId ?? null}
                odpNote={odpNote}
                loading={evidenceLoadingId === selectedFindingId}
              />
            </div>

            <div className="max-h-[75vh] overflow-y-auto">
              <ValidatorDecisionExecutionPanel
                issue={selectedIssue}
                onActionComplete={async () => {
                  await loadValidatorState(false);
                  await onProjectRefresh?.();
                }}
              />
            </div>
          </div>
        )}

        <p className="text-[11px] leading-5 text-[var(--ef-text-muted)]">
          Governance boundary: validator surfaces never mutate canonical truth directly, never finalize outcomes outside Execution, and derive findings strictly from canonical truth and prior decisions.
        </p>
      </section>
    </div>
  );
}
