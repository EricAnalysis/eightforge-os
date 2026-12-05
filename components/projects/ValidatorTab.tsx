'use client';

import { ContractCeilingNote } from '@/components/projects/ContractCeilingNote';
import { CeilingHoldNotice } from '@/components/projects/CeilingHoldNotice';
import { correctableFieldLabel, pausedValidationActionText } from '@/lib/validator/pausedValidationGuidance';
import Link from 'next/link';
import { buildDocumentFieldCorrectionHref, buildProjectDocumentHref } from '@/lib/documentNavigation';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  FileText,
  FileUp,
  GitBranch,
  HelpCircle,
  RefreshCw,
} from 'lucide-react';
import { ForgeSectionCard } from '@/components/forge/ForgeSectionCard';
import { EvidencePeekDrawer } from '@/components/ui/EvidencePeekDrawer';
import { ValidatorDecisionExecutionPanel } from '@/components/validator/ValidatorDecisionExecutionPanel';
import {
  suggestUploadDocumentTypeForFinding,
  ValidatorDocumentUploadModal,
} from '@/components/validator/ValidatorDocumentUploadModal';
import { ValidatorEvidenceDrawer } from '@/components/validator/ValidatorEvidenceDrawer';
import { ValidatorFindingsPanel } from '@/components/validator/ValidatorFindingsPanel';
import { getIssueDisplayLabel } from '@/lib/issueDisplayFormatter';
import { resolutionWorkspaceHref } from '@/lib/resolution/resolutionDeepLink';
import type { ResolutionCase } from '@/lib/resolution/resolutionCases';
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
import { humanizeTruthToken } from '@/lib/truthToAction';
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

const PANE_WIDTHS_STORAGE_KEY = 'ef_validator_pane_widths_v1';
const DEFAULT_LEFT_PCT = 26;
const DEFAULT_RIGHT_PCT = 30;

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
    return '—';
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

function approvalGateBadgeClassName(tone: GateTone): string {
  switch (tone) {
    case 'critical':
      return 'border-[var(--ef-critical-a40)] bg-[var(--ef-critical-bg)] text-[var(--ef-critical)]';
    case 'success':
      return 'border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] text-[var(--ef-success)]';
    case 'warning':
    default:
      return 'border-[var(--ef-warning-a35)] bg-[var(--ef-warning-bg)] text-[var(--ef-warning)]';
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
        ? 'One published blocker prevents project approval.'
        : `${params.criticalCount} published blockers prevent project approval.`;
    case 'validated':
      return 'No active blocker-level mismatches in the last published validation.';
    case 'not_ready':
      return 'Approval readiness has not settled yet.';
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
      <div className="flex items-start justify-between gap-2">
        <p className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-[var(--ef-text-muted)]">
          {label}
        </p>
        <span className={`rounded-full border px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.1em] ${truthStateBadgeClass(item.state)}`}>
          {truthStateLabel(item.state)}
        </span>
      </div>
      <p className={`mt-2 text-[14px] font-semibold tracking-tight ${statusItemValueClass(item.state)}`}>
        {item.value}
      </p>
      <p className="mt-1 text-[12px] leading-relaxed text-[var(--ef-text-secondary)]">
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

function matchResolutionCaseForIssue(
  cases: readonly ResolutionCase[],
  issue: IssueObject | null,
): ResolutionCase | null {
  if (!issue || cases.length === 0) return null;
  return (
    cases.find((item) => item.sourceRefs.findingId && item.sourceRefs.findingId === issue.findingId)
    ?? cases.find((item) => item.finding?.checkKey && item.finding.checkKey === issue.finding.check_key)
    ?? (issue.executionItemId
      ? cases.find((item) =>
          item.actions.some(
            (action) =>
              action.kind === 'resolve_execution_item'
              && action.endpoint.includes(issue.executionItemId!),
          ),
        )
      : null)
    ?? null
  );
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
  const workbenchRef = useRef<HTMLDivElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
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

  // Embedded operator workbench UI states
  const [readinessOpen, setReadinessOpen] = useState(false);
  const [attemptDetailsOpen, setAttemptDetailsOpen] = useState(false);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadDefaultDocType, setUploadDefaultDocType] = useState<string | null>(null);
  const [peekDocument, setPeekDocument] = useState<CanonicalProjectTruthDocumentInput | null>(null);
  const [resolutionCases, setResolutionCases] = useState<ResolutionCase[]>([]);

  // Resizable 3-pane widths (desktop xl+)
  const [leftPct, setLeftPct] = useState<number>(DEFAULT_LEFT_PCT);
  const [rightPct, setRightPct] = useState<number>(DEFAULT_RIGHT_PCT);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(PANE_WIDTHS_STORAGE_KEY);
      if (!saved) return;
      const parsed = JSON.parse(saved) as { left?: number; right?: number };
      if (typeof parsed.left === 'number' && parsed.left >= 20 && parsed.left <= 36) {
        setLeftPct(parsed.left);
      }
      if (typeof parsed.right === 'number' && parsed.right >= 24 && parsed.right <= 40) {
        setRightPct(parsed.right);
      }
    } catch {
      // Ignore storage read errors
    }
  }, []);

  const persistPaneWidths = useCallback((nextLeft: number, nextRight: number) => {
    try {
      window.localStorage.setItem(
        PANE_WIDTHS_STORAGE_KEY,
        JSON.stringify({ left: Math.round(nextLeft * 10) / 10, right: Math.round(nextRight * 10) / 10 }),
      );
    } catch {
      // Ignore storage write errors
    }
  }, []);

  const startPaneResize = useCallback(
    (side: 'left' | 'right', startEvent: React.PointerEvent<HTMLDivElement>) => {
      const container = workbenchRef.current;
      if (!container) return;
      startEvent.preventDefault();
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;

      const initialX = startEvent.clientX;
      const initialLeft = leftPct;
      const initialRight = rightPct;
      let latestLeft = initialLeft;
      let latestRight = initialRight;

      function handlePointerMove(moveEvent: PointerEvent) {
        const deltaPct = ((moveEvent.clientX - initialX) / rect.width) * 100;
        if (side === 'left') {
          latestLeft = Math.min(36, Math.max(20, initialLeft + deltaPct));
          setLeftPct(latestLeft);
        } else {
          latestRight = Math.min(40, Math.max(24, initialRight - deltaPct));
          setRightPct(latestRight);
        }
      }

      function handlePointerUp() {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
        persistPaneWidths(latestLeft, latestRight);
      }

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp);
    },
    [leftPct, rightPct, persistPaneWidths],
  );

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

  const loadResolutionCases = useCallback(async () => {
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) return;
      const res = await fetch(`/api/projects/${projectId}/resolution-cases`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const payload = await res.json().catch(() => null) as { cases?: ResolutionCase[] } | null;
      if (Array.isArray(payload?.cases)) {
        setResolutionCases(payload.cases);
      }
    } catch {
      // Non-blocking: resolution cases enrich Validator context when available
    }
  }, [projectId]);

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
      void loadResolutionCases();
    },
    [projectId, transactionDatasets, loadResolutionCases],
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
  const matchedResolutionCase = useMemo(
    () => matchResolutionCaseForIssue(resolutionCases, selectedIssue),
    [resolutionCases, selectedIssue],
  );

  const completedLatestRun = latestRun?.status === 'complete' ? latestRun : null;
  const lastRunAt = summary.last_run_at ?? completedLatestRun?.completed_at ?? completedLatestRun?.run_at ?? null;
  const triggerSource = summary.trigger_source ?? completedLatestRun?.triggered_by ?? null;
  const rulesAppliedCount = Array.isArray(completedLatestRun?.rules_applied)
    ? completedLatestRun.rules_applied.length
    : 0;
  const attemptNeedsAttention = latestValidationAttemptNeedsAttention(latestAttempt);
  const diagnosticRunId = attemptNeedsAttention ? latestAttempt.runId : null;
  const findingsWrittenByAttempt = attemptNeedsAttention
    ? findings.filter((finding) => finding.status === 'open' && finding.run_id === latestAttempt.runId).length
    : 0;
  const selectedFindingFromAttempt = attemptNeedsAttention && selectedFinding?.run_id === latestAttempt.runId;

  const validatorWorkspace = useMemo(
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
  const unresolvedDecisionCount = useMemo(
    () => issueObjects.filter((issue) => Boolean(issue.decisionId) && issue.lifecycleState !== 'resolved').length,
    [issueObjects],
  );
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

  const openUploadForSelected = useCallback(
    (explicitType?: string | null) => {
      const suggested =
        explicitType
        ?? suggestUploadDocumentTypeForFinding(
          selectedFinding?.rule_id ?? null,
          selectedFinding?.subject_type ?? null,
        );
      setUploadDefaultDocType(suggested);
      setUploadModalOpen(true);
    },
    [selectedFinding],
  );

  const peekDocumentRelationships = useMemo(() => {
    if (!peekDocument || !documentRelationships) return [];
    return documentRelationships.filter(
      (rel) =>
        rel.source_document_id === peekDocument.id || rel.target_document_id === peekDocument.id,
    );
  }, [peekDocument, documentRelationships]);

  const peekDocumentEvidence = useMemo(() => {
    if (!peekDocument) return [];
    return selectedEvidence.filter((item) => item.source_document_id === peekDocument.id);
  }, [peekDocument, selectedEvidence]);

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true" aria-live="polite">
        <section className="ef-precision-card p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold text-[var(--ef-purple-accent)]">Validator</p>
              <h2 className="ef-display mt-1 text-[17px] font-bold text-[var(--ef-text-primary)]">
                Loading authoritative validator workspace...
              </h2>
            </div>
            <div className="ef-skeleton h-9 w-36 rounded-lg" />
          </div>
        </section>
        <div className="grid gap-4 xl:grid-cols-3">
          {[0, 1, 2].map((index) => (
            <div key={index} className="ef-skeleton h-[520px] rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3.5">
      {/* Compact Persistent Approval & Validation Status Strip */}
      <section
        data-testid="validator-status-strip"
        className="ef-precision-card overflow-hidden px-4 py-3"
      >
        {/* Row 1: Published Approval Gate + Primary Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-[var(--ef-text-muted)]">
                Published Approval Gate
              </span>
              <span
                className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${approvalGateBadgeClassName(gateTone)}`}
              >
                {approvalGateLabel(gateDisplayState)}
              </span>
              {validationInProgress ? (
                <span className="rounded-full border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] px-2.5 py-0.5 text-[10.5px] font-semibold text-[var(--ef-purple-accent)]">
                  Validation in progress
                </span>
              ) : null}
              {attemptNeedsAttention ? (
                <button
                  type="button"
                  onClick={() => setAttemptDetailsOpen((prev) => !prev)}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--ef-critical-a40)] bg-[var(--ef-critical-bg)] px-2.5 py-0.5 text-[10.5px] font-semibold text-[var(--ef-critical)] transition hover:brightness-110"
                >
                  <AlertTriangle className="h-3 w-3" />
                  <span>Latest attempt did not complete</span>
                  {attemptDetailsOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                </button>
              ) : null}
            </div>
            <p className="mt-1 text-[12px] leading-snug text-[var(--ef-text-secondary)]">
              {gateExplanation}
              {summary.nte_amount != null ? (
                <span className="ml-2 text-[var(--ef-text-muted)]">
                  · Ceiling <strong className="ef-tabular text-[var(--ef-text-primary)]">{formatCurrency(summary.nte_amount)}</strong>
                </span>
              ) : null}
            </p>
            {validatorWorkspace?.ceilingPresentation ? (
              <ContractCeilingNote note={validatorWorkspace.ceilingPresentation} />
            ) : null}
            {validatorWorkspace?.ceilingHold ? (
              <CeilingHoldNotice hold={validatorWorkspace.ceilingHold} />
            ) : null}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => openUploadForSelected(null)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3 py-1.5 text-[12px] font-semibold text-[var(--ef-text-primary)] transition hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-hover)]"
            >
              <FileUp className="h-3.5 w-3.5 text-[var(--ef-purple-accent)]" />
              <span>Upload</span>
            </button>
            <button
              type="button"
              onClick={triggerManualRevalidate}
              disabled={!allowManualRevalidate}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-semibold transition ${
                allowManualRevalidate
                  ? 'ef-btn-primary border-transparent'
                  : 'cursor-not-allowed border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] text-[var(--ef-text-muted)]'
              }`}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${revalidateLoading ? 'animate-spin' : ''}`} />
              <span>{revalidateLoading ? 'Revalidating...' : 'Revalidate Project'}</span>
            </button>
            <Link
              href={resolutionWorkspaceHref(projectId, { findingId: selectedIssue?.findingId ?? null })}
              data-testid="validator-resolve-link"
              className="inline-flex items-center rounded-lg border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a10)] px-3 py-1.5 text-[12px] font-semibold text-[var(--ef-purple-accent)] transition hover:bg-[var(--ef-purple-primary-a18)]"
            >
              Resolve Workspace →
            </Link>
          </div>
        </div>

        {/* Row 2: Compact Inline KPIs + Provenance + Readiness/Governance Disclosures */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ef-border-subtle-a80)] pt-2.5 text-[11.5px] text-[var(--ef-text-muted)]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>
              Billed{' '}
              <strong className="ef-tabular font-semibold text-[var(--ef-text-primary)]">
                {formatCurrency(gateAmount)}
              </strong>
            </span>
            <span>
              Blockers{' '}
              <strong
                className={`ef-tabular font-semibold ${
                  canonicalBlockerCount > 0 ? 'text-[var(--ef-critical)]' : 'text-[var(--ef-text-primary)]'
                }`}
              >
                {canonicalBlockerCount}
              </strong>
            </span>
            <span>
              Open Findings{' '}
              <strong className="ef-tabular font-semibold text-[var(--ef-text-primary)]">
                {openFindingCount}
              </strong>
              {findingsWrittenByAttempt > 0 ? (
                <span className="ml-1 text-[10.5px] font-medium text-[var(--ef-critical)]">
                  ({findingsWrittenByAttempt} diag.)
                </span>
              ) : null}
            </span>
            <span>
              Unresolved Decisions{' '}
              <strong className="ef-tabular font-semibold text-[var(--ef-text-primary)]">
                {unresolvedDecisionCount}
              </strong>
            </span>
            <span className="hidden sm:inline text-[var(--ef-border-strong)]">|</span>
            <span>
              Published:{' '}
              <strong className="ef-tabular font-medium text-[var(--ef-text-secondary)]">
                {formatTimestamp(lastRunAt)}
              </strong>
              {' · '}
              <strong className="font-medium text-[var(--ef-text-secondary)]">
                {formatTriggerSource(triggerSource)}
              </strong>
              {rulesAppliedCount > 0 ? ` · ${rulesAppliedCount} rules` : ''}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setReadinessOpen((prev) => !prev)}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold transition ${
                actionableReadinessGaps.length > 0
                  ? 'border-[var(--ef-warning-a35)] bg-[var(--ef-warning-bg)] text-[var(--ef-warning)]'
                  : 'border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] text-[var(--ef-text-secondary)] hover:text-[var(--ef-text-primary)]'
              }`}
            >
              <span>Readiness Gaps ({actionableReadinessGaps.length})</span>
              {readinessOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>

            <details className="relative">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-md border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] px-2 py-0.5 text-[11px] font-medium text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]">
                <HelpCircle className="h-3 w-3" />
                <span>Governance</span>
              </summary>
              <div className="absolute right-0 z-30 mt-1.5 w-80 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] p-3 text-[11.5px] leading-relaxed text-[var(--ef-text-secondary)] shadow-[0_18px_40px_var(--ef-shadow-overlay)]">
                Governance boundary: validator surfaces never mutate canonical truth directly, never finalize approval-impacting outcomes outside Execution, and derive findings strictly from canonical truth and prior decisions.
              </div>
            </details>
          </div>
        </div>

        {/* Collapsible Readiness Gaps Panel */}
        {readinessOpen ? (
          <div className="mt-3 space-y-3 border-t border-[var(--ef-border-subtle-a80)] pt-3">
            {actionableReadinessGaps.length === 0 ? (
              <p className="rounded-lg border border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] px-3 py-2 text-[12px] text-[var(--ef-text-secondary)]">
                No support, evidence, or required-field readiness gaps require action right now.
              </p>
            ) : (
              <div className="grid gap-3 xl:grid-cols-3">
                {actionableReadinessGaps.map((item) => (
                  <ReadinessGapCard
                    key={item.key}
                    item={item}
                    label={COVERAGE_ITEM_CONFIG[item.key]?.label ?? item.label}
                  />
                ))}
              </div>
            )}
            {readinessContextItems.length > 0 ? (
              <div className="grid gap-3 xl:grid-cols-3">
                {readinessContextItems.map((item) => (
                  <ReadinessGapCard
                    key={item.key}
                    item={item}
                    label={COVERAGE_ITEM_CONFIG[item.key]?.label ?? item.label}
                  />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Compact Currency / Failed Attempt / Notice / Hold Banners */}
      {(validationCurrency.kind === 'inputs_changed' || validationCurrency.kind === 'unbound') && !validationInProgress ? (
        <section
          data-testid="validator-currency"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] px-4 py-2.5 text-[12.5px] text-[var(--ef-text-primary)]"
        >
          <div>
            <span className="font-semibold text-[var(--ef-warning)]">{validationCurrency.headline}: </span>
            <span className="text-[var(--ef-text-secondary)]">{validationCurrency.detail}</span>
          </div>
        </section>
      ) : null}

      {attemptNeedsAttention ? (
        <section
          data-testid="validator-latest-attempt"
          className="rounded-xl border border-[var(--ef-critical-a30)] border-l-[3.5px] border-l-[var(--ef-critical)] bg-[var(--ef-critical-bg)] px-4 py-3 text-[12.5px] text-[var(--ef-text-primary)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="font-semibold text-[var(--ef-text-primary)]">
                <span className="text-[var(--ef-critical)]">Latest Attempt Did Not Complete: </span>
                {latestAttempt.headline}
              </p>
              <p className="mt-0.5 text-[12px] text-[var(--ef-text-secondary)]">
                {latestAttempt.guidance}
                {findingsWrittenByAttempt > 0
                  ? ` (${findingsWrittenByAttempt} diagnostic finding${findingsWrittenByAttempt === 1 ? '' : 's'} marked below — previous published gate preserved.)`
                  : ' (Previous published gate preserved; failed attempts never grant approval eligibility.)'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setAttemptDetailsOpen((prev) => !prev)}
              className="shrink-0 rounded-lg border border-[var(--ef-critical-a30)] bg-[var(--ef-background-secondary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ef-text-primary)] transition hover:bg-[var(--ef-surface-hover)]"
            >
              {attemptDetailsOpen ? 'Hide diagnostic details' : 'View diagnostic details'}
            </button>
          </div>
          {attemptDetailsOpen ? (
            <div className="mt-2.5 space-y-1 border-t border-[var(--ef-critical-a30)] pt-2.5 text-[12px] text-[var(--ef-text-secondary)]">
              <p>{latestAttempt.reason}</p>
              <p className="ef-tabular text-[11.5px] text-[var(--ef-text-muted)]">
                {latestAttempt.kind === 'stalled'
                  ? `Started ${formatTimestamp(latestAttempt.startedAt)}`
                  : `Ended ${formatTimestamp(latestAttempt.endedAt)}`}
                {lastRunAt ? ` · Last published validation: ${formatTimestamp(lastRunAt)}` : ''}
              </p>
            </div>
          ) : null}
        </section>
      ) : null}

      {notice ? (
        <div className="rounded-xl border border-[var(--ef-purple-border)] bg-[var(--ef-surface-elevated)] px-4 py-2.5 text-[12.5px] text-[var(--ef-text-primary)]">
          {notice}
        </div>
      ) : null}

      {error ? (
        <div className="rounded-xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-4 py-2.5 text-[12.5px] text-[var(--ef-critical)]">
          {error}
        </div>
      ) : null}

      {revalidationHold ? (
        <div className="rounded-xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-4 py-3 text-[12.5px] text-[var(--ef-text-primary)]">
          <p className="font-semibold text-[var(--ef-critical)]">Validation paused by unavailable document evidence</p>
          <p className="mt-1 text-[var(--ef-text-secondary)]">
            {documents?.find((document) => document.id === revalidationHold.documentId)?.title
              ?? documents?.find((document) => document.id === revalidationHold.documentId)?.name
              ?? 'The affected document'} has {revalidationHold.authorityStatus.replaceAll('_', ' ')} authority.
            Its facts cannot support a current validation decision.
          </p>
          <p className="mt-1 text-[var(--ef-text-secondary)]">{pausedValidationActionText(revalidationHold.correctableFieldKeys ?? null)}</p>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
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

      {/* Resizable Three-Pane Analytical Validator Workbench */}
      <section id="validator-findings" data-testid="validator-workbench">
        <div
          ref={workbenchRef}
          className="flex flex-col gap-3 lg:flex-row lg:items-stretch lg:gap-0"
        >
          {/* Left Pane: Finding Queue */}
          <div
            className="ef-precision-card h-[480px] overflow-hidden lg:h-[calc(100vh-235px)] lg:min-h-[540px] lg:shrink-0"
            style={{ flexBasis: `${leftPct}%` }}
          >
            <ValidatorFindingsPanel
              issues={issueObjects}
              selectedIssueId={selectedIssueId}
              onSelect={setSelectedIssueId}
              emptyState={findingsEmptyState}
              diagnosticRunId={diagnosticRunId}
            />
          </div>

          {/* Left Resize Handle (Desktop xl+) */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize Finding Queue and Investigation panes"
            tabIndex={0}
            title="Drag to resize panes (double-click to reset)"
            onPointerDown={(event) => startPaneResize('left', event)}
            onDoubleClick={() => {
              setLeftPct(DEFAULT_LEFT_PCT);
              setRightPct(DEFAULT_RIGHT_PCT);
              persistPaneWidths(DEFAULT_LEFT_PCT, DEFAULT_RIGHT_PCT);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft') {
                const next = Math.max(20, leftPct - 2);
                setLeftPct(next);
                persistPaneWidths(next, rightPct);
              } else if (event.key === 'ArrowRight') {
                const next = Math.min(36, leftPct + 2);
                setLeftPct(next);
                persistPaneWidths(next, rightPct);
              }
            }}
            className="group hidden w-3 shrink-0 cursor-col-resize items-center justify-center lg:flex"
          >
            <div className="h-14 w-1 rounded-full bg-[var(--ef-border-subtle-a80)] transition group-hover:h-24 group-hover:bg-[var(--ef-purple-primary)]" />
          </div>

          {/* Center Pane: Investigation, Evidence & Contextual ForgeWing */}
          <div className="min-w-0 flex-1 overflow-y-auto lg:h-[calc(100vh-235px)] lg:min-h-[540px] lg:pr-0.5">
            {selectedFindingFromAttempt ? (
              <p
                data-testid="validator-finding-from-attempt"
                className="mb-2.5 rounded-xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-3.5 py-2 text-[12px] text-[var(--ef-text-primary)]"
              >
                Last written by the latest validation attempt, which did not complete. Diagnostic only: it is not a validated result.
              </p>
            ) : null}
            <ValidatorEvidenceDrawer
              finding={selectedFinding}
              evidence={selectedEvidence}
              documents={documents}
              documentRelationships={documentRelationships}
              executionItemId={selectedIssue?.executionItemId ?? null}
              decisionId={selectedIssue?.decisionId ?? null}
              isDiagnosticFromAttempt={selectedFindingFromAttempt}
              odpNote={odpNote}
              loading={evidenceLoadingId === selectedFindingId}
              onInspectDocument={setPeekDocument}
              onOpenUpload={openUploadForSelected}
            />
          </div>

          {/* Right Resize Handle (Desktop xl+) */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize Investigation and Decision Execution panes"
            tabIndex={0}
            title="Drag to resize panes (double-click to reset)"
            onPointerDown={(event) => startPaneResize('right', event)}
            onDoubleClick={() => {
              setLeftPct(DEFAULT_LEFT_PCT);
              setRightPct(DEFAULT_RIGHT_PCT);
              persistPaneWidths(DEFAULT_LEFT_PCT, DEFAULT_RIGHT_PCT);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft') {
                const next = Math.min(40, rightPct + 2);
                setRightPct(next);
                persistPaneWidths(leftPct, next);
              } else if (event.key === 'ArrowRight') {
                const next = Math.max(24, rightPct - 2);
                setRightPct(next);
                persistPaneWidths(leftPct, next);
              }
            }}
            className="group hidden w-3 shrink-0 cursor-col-resize items-center justify-center lg:flex"
          >
            <div className="h-14 w-1 rounded-full bg-[var(--ef-border-subtle-a80)] transition group-hover:h-24 group-hover:bg-[var(--ef-purple-primary)]" />
          </div>

          {/* Right Pane: Embedded Decision & Execution Workspace */}
          <div
            className="overflow-y-auto lg:h-[calc(100vh-235px)] lg:min-h-[540px] lg:shrink-0"
            style={{ flexBasis: `${rightPct}%` }}
          >
            <ValidatorDecisionExecutionPanel
              issue={selectedIssue}
              isDiagnosticFromAttempt={selectedFindingFromAttempt}
              matchedResolutionCase={matchedResolutionCase}
              onOpenUpload={openUploadForSelected}
              onRevalidate={triggerManualRevalidate}
              allowManualRevalidate={allowManualRevalidate}
              revalidateLoading={revalidateLoading}
              onActionComplete={async () => {
                await loadValidatorState(false);
                await onProjectRefresh?.();
              }}
            />
          </div>
        </div>
      </section>

      {/* Inline Slide-Over Evidence Peek Drawer */}
      <EvidencePeekDrawer
        open={peekDocument != null}
        onClose={() => setPeekDocument(null)}
        title={peekDocument ? (peekDocument.title?.trim() || peekDocument.name) : ''}
        subtitle={
          peekDocument
            ? [
                peekDocument.document_type ? humanizeTruthToken(peekDocument.document_type) : null,
                peekDocument.document_role ? humanizeTruthToken(peekDocument.document_role) : null,
                peekDocument.effective_date ? `Effective ${peekDocument.effective_date}` : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : null
        }
        badgeLabel={
          peekDocument?.authority_status ? humanizeTruthToken(peekDocument.authority_status) : null
        }
        sourceHref={
          peekDocument ? buildProjectDocumentHref(peekDocument.id, projectId) : null
        }
        sourceLinkLabel="Open full document"
      >
        {peekDocument ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] p-3.5">
              <div className="flex items-center gap-2 text-[11px] font-semibold text-[var(--ef-purple-accent)]">
                <FileText className="h-3.5 w-3.5" />
                <span>Document Authority Metadata</span>
              </div>
              <dl className="mt-2.5 grid gap-2 sm:grid-cols-2 text-[12px]">
                <div>
                  <dt className="text-[10.5px] uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">File name</dt>
                  <dd className="mt-0.5 font-medium text-[var(--ef-text-primary)]">{peekDocument.name}</dd>
                </div>
                <div>
                  <dt className="text-[10.5px] uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">Authority status</dt>
                  <dd className="mt-0.5 font-medium text-[var(--ef-text-primary)]">
                    {peekDocument.authority_status ? humanizeTruthToken(peekDocument.authority_status) : 'Not specified'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10.5px] uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">Document role</dt>
                  <dd className="mt-0.5 font-medium text-[var(--ef-text-primary)]">
                    {peekDocument.document_role ? humanizeTruthToken(peekDocument.document_role) : 'Standard'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10.5px] uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">Precedence rank</dt>
                  <dd className="ef-tabular mt-0.5 font-medium text-[var(--ef-text-primary)]">
                    {peekDocument.precedence_rank != null ? `#${peekDocument.precedence_rank}` : 'Unranked'}
                  </dd>
                </div>
              </dl>
            </div>

            {peekDocumentRelationships.length > 0 ? (
              <div className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] p-3.5">
                <div className="flex items-center gap-2 text-[11px] font-semibold text-[var(--ef-purple-accent)]">
                  <GitBranch className="h-3.5 w-3.5" />
                  <span>Linked Document Relationships ({peekDocumentRelationships.length})</span>
                </div>
                <ul className="mt-2.5 space-y-2 text-[12px]">
                  {peekDocumentRelationships.map((rel, index) => {
                    const otherId =
                      rel.source_document_id === peekDocument.id
                        ? rel.target_document_id
                        : rel.source_document_id;
                    const otherDoc = documents.find((doc) => doc.id === otherId);
                    const otherLabel = otherDoc?.title?.trim() || otherDoc?.name || otherId.slice(0, 8);
                    return (
                      <li
                        key={rel.id ?? `${rel.source_document_id}-${rel.target_document_id}-${index}`}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] px-3 py-2"
                      >
                        <span className="truncate font-medium text-[var(--ef-text-primary)]">{otherLabel}</span>
                        <span className="shrink-0 rounded-full border border-[var(--ef-border-strong)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--ef-text-secondary)]">
                          {humanizeTruthToken(rel.relationship_type)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            <div className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] p-3.5">
              <p className="text-[11px] font-semibold text-[var(--ef-text-secondary)]">
                Finding Evidence Anchors on This Document
              </p>
              {peekDocumentEvidence.length === 0 ? (
                <p className="mt-1.5 text-[12px] text-[var(--ef-text-muted)]">
                  No specific page or row anchors were persisted for the currently selected finding on this document. Open the full document to inspect clauses or submit a source-bound field correction.
                </p>
              ) : (
                <ul className="mt-2 space-y-2 text-[12px]">
                  {peekDocumentEvidence.map((entry) => (
                    <li
                      key={entry.id}
                      className="rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] px-3 py-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--ef-text-primary)]">
                          {entry.field_name ? humanizeTruthToken(entry.field_name) : humanizeTruthToken(entry.evidence_type)}
                        </span>
                        {entry.source_page != null ? (
                          <span className="ef-tabular text-[11px] text-[var(--ef-purple-accent)]">
                            Page {entry.source_page}
                          </span>
                        ) : null}
                      </div>
                      {entry.field_value ? (
                        <p className="mt-1 text-[var(--ef-text-secondary)]">{entry.field_value}</p>
                      ) : null}
                      {entry.note ? (
                        <p className="mt-1 text-[11.5px] text-[var(--ef-text-muted)]">{entry.note}</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : null}
      </EvidencePeekDrawer>

      {/* Inline Project-Scoped Document Upload Dialog */}
      <ValidatorDocumentUploadModal
        open={uploadModalOpen}
        projectId={projectId}
        defaultDocumentType={uploadDefaultDocType}
        contextHint={
          selectedFinding
            ? `Attaching evidence for "${getIssueDisplayLabel(selectedFinding.rule_id, null).title}". Once uploaded and extracted, revalidate the project so canonical truth updates.`
            : null
        }
        onClose={() => setUploadModalOpen(false)}
        onUploaded={async (doc) => {
          setNotice(
            doc.processed
              ? `Uploaded "${doc.title}" and started extraction. Revalidate once extraction completes to update findings.`
              : `Uploaded "${doc.title}" to this project. Process the document and revalidate to update findings.`,
          );
          await loadValidatorState(false);
          await onProjectRefresh?.();
        }}
      />
    </div>
  );
}
