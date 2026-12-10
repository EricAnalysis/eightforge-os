'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Columns2,
  Columns3,
  FileText,
  FileUp,
  GitBranch,
  HelpCircle,
  PanelLeftOpen,
  RefreshCw,
} from 'lucide-react';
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
  resolveValidationSummaryFromProjectFacts,
  type CanonicalTransactionSummary,
  type CanonicalProjectDocumentRelationshipInput,
  type CanonicalProjectTransactionDatasetInput,
  type CanonicalProjectTruthDocumentInput,
  type CanonicalProjectTruthState,
  type CanonicalProjectValidatorCoverageItem,
} from '@/lib/projectFacts';
import { supabase } from '@/lib/supabaseClient';
import { humanizeTruthToken } from '@/lib/truthToAction';
import { buildProjectDocumentHref } from '@/lib/documentNavigation';
import { resolveLoadedValidatorWorkspace } from '@/lib/validator/validatorWorkspaceLoad';
import { normalizeValidationFinding } from '@/lib/validator/findingSemantics';
import type {
  ValidationEvidence,
  ValidationFinding,
  ValidationRun,
  ValidationStatus,
  ValidationSummary,
  ValidationTriggerSource,
} from '@/types/validator';

type ValidatorTabProps = {
  contractualCeiling?: import('@/lib/contracts/contractCeilingApplicability').ProjectContractCeiling | null;
  projectId: string;
  documents?: readonly CanonicalProjectTruthDocumentInput[];
  documentRelationships?: readonly CanonicalProjectDocumentRelationshipInput[];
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
>;

type RevalidateTriggerResult =
  | { status: 'triggered'; mode: 'sync' | 'background'; inputsSnapshotHash: string }
  | { status: 'skipped'; reason: 'in_flight' | 'unchanged' }
  | {
      status: 'failed';
      error: string;
    };

type GateTone = 'critical' | 'warning' | 'success';
type ApprovalGateDisplayState = 'blocked' | 'needs_review' | 'not_ready' | 'validated';
type ValidatorLayoutMode = 'focused' | 'workbench';

const PANE_WIDTHS_STORAGE_KEY = 'ef_validator_pane_widths_v1';
const LAYOUT_MODE_STORAGE_KEY = 'ef_validator_layout_mode_v1';
const DEFAULT_LEFT_PCT = 25;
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

const COVERAGE_ITEM_CONFIG: Record<string, { label: string; order: number }> = {
  missing_supporting_data: { label: 'Support Coverage', order: 0 },
  incomplete_evidence: { label: 'Evidence Completeness', order: 1 },
  unresolved_required_fields: { label: 'Required Fields', order: 2 },
};

function isValidationStatus(value: unknown): value is ValidationStatus {
  return (
    value === 'NOT_READY'
    || value === 'BLOCKED'
    || value === 'VALIDATED'
    || value === 'FINDINGS_OPEN'
  );
}

function parseSummary(
  raw: unknown,
  fallbackStatus: ValidationStatus,
  findings: ValidationFinding[],
  transactionDatasets: readonly CanonicalProjectTransactionDatasetInput[],
): ValidationSummary {
  return resolveValidationSummaryFromProjectFacts({
    validationStatus: fallbackStatus,
    validationSummary: raw,
    validationFindings: findings,
    transactionDatasets,
  });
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
    if (categoryDelta !== 0) return categoryDelta;

    const leftSeverity = normalizeValidationFinding(left).business_severity;
    const rightSeverity = normalizeValidationFinding(right).business_severity;
    const severityDelta =
      (leftSeverity === 'critical' ? 0 : leftSeverity === 'high' ? 1 : leftSeverity === 'medium' ? 2 : 3)
      - (rightSeverity === 'critical' ? 0 : rightSeverity === 'high' ? 1 : rightSeverity === 'medium' ? 2 : 3);
    if (severityDelta !== 0) return severityDelta;

    const ruleDelta = left.rule_id.localeCompare(right.rule_id, 'en-US');
    if (ruleDelta !== 0) return ruleDelta;

    return left.subject_id.localeCompare(right.subject_id, 'en-US');
  });
}

function formatTimestamp(value: string | null): string {
  if (!value) return 'Not available';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return 'Not available';
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(parsed);
}

function formatTriggerSource(source: ValidationTriggerSource | null): string {
  return source ? TRIGGER_SOURCE_LABELS[source] : 'Automatic';
}

function formatCurrency(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 2,
  }).format(value);
}

function isRunInProgress(status: string | null | undefined): boolean {
  return status === 'pending' || status === 'running';
}

function truthStateTextClass(state: CanonicalProjectTruthState): string {
  switch (state) {
    case 'resolved':
      return 'text-[var(--ef-success)]';
    case 'derived':
      return 'text-[var(--ef-text-secondary)]';
    case 'conflicted':
    case 'requires_review':
      return 'text-[var(--ef-warning)]';
    case 'unresolved':
    case 'missing':
    default:
      return 'text-[var(--ef-critical)]';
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
      return 'Needs review';
    case 'unresolved':
      return 'Unresolved';
    case 'missing':
    default:
      return 'Missing';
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

function approvalGateDotClassName(tone: GateTone): string {
  switch (tone) {
    case 'critical':
      return 'bg-[var(--ef-critical)]';
    case 'success':
      return 'bg-[var(--ef-success)]';
    case 'warning':
    default:
      return 'bg-[var(--ef-warning)]';
  }
}

function approvalGateTextClassName(tone: GateTone): string {
  switch (tone) {
    case 'critical':
      return 'text-[var(--ef-critical)]';
    case 'success':
      return 'text-[var(--ef-success)]';
    case 'warning':
    default:
      return 'text-[var(--ef-warning)]';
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

  return `A similar finding (${label}) on this project was ${outcome}${when ? ` on ${when.toLocaleDateString()}` : ' previously'}. Context only — not applied automatically.`;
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

function ReadinessSummaryRow(props: {
  item: CanonicalProjectValidatorCoverageItem;
  label: string;
}) {
  const { item, label } = props;
  return (
    <div className="flex flex-col gap-0.5 py-2 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <span className="text-[12px] font-semibold text-[var(--ef-text-primary)]">{label}</span>
        <span className={`ml-2 text-[11px] font-medium ${truthStateTextClass(item.state)}`}>
          {truthStateLabel(item.state)}
        </span>
        <p className="text-[12px] text-[var(--ef-text-muted)]">{item.impact}</p>
      </div>
      <span className="shrink-0 text-[12px] font-medium text-[var(--ef-text-secondary)]">
        {item.value}
      </span>
    </div>
  );
}

export function ValidatorTab({
  projectId,
  contractualCeiling,
  documents = [],
  documentRelationships = [],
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
  const [summary, setSummary] = useState<ValidationSummary>(EMPTY_SUMMARY);
  const [findings, setFindings] = useState<ValidationFinding[]>([]);
  const [latestRun, setLatestRun] = useState<ValidatorRunRow | null>(null);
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
  const [revalidateLoading, setRevalidateLoading] = useState(false);

  // Presentation state: Focused (default) vs Expanded 3-Pane Workbench
  const [layoutMode, setLayoutMode] = useState<ValidatorLayoutMode>('focused');
  const [queueCollapsed, setQueueCollapsed] = useState(false);
  const [readinessOpen, setReadinessOpen] = useState(false);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadDefaultDocType, setUploadDefaultDocType] = useState<string | null>(null);
  const [peekDocument, setPeekDocument] = useState<CanonicalProjectTruthDocumentInput | null>(null);
  const [resolutionCases, setResolutionCases] = useState<ResolutionCase[]>([]);

  // Resizable 3-pane widths
  const [leftPct, setLeftPct] = useState<number>(DEFAULT_LEFT_PCT);
  const [rightPct, setRightPct] = useState<number>(DEFAULT_RIGHT_PCT);

  useEffect(() => {
    try {
      const savedMode = window.localStorage.getItem(LAYOUT_MODE_STORAGE_KEY);
      if (savedMode === 'focused' || savedMode === 'workbench') {
        setLayoutMode(savedMode);
      }
      const saved = window.localStorage.getItem(PANE_WIDTHS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as { left?: number; right?: number };
        if (typeof parsed.left === 'number' && parsed.left >= 20 && parsed.left <= 36) {
          setLeftPct(parsed.left);
        }
        if (typeof parsed.right === 'number' && parsed.right >= 24 && parsed.right <= 40) {
          setRightPct(parsed.right);
        }
      }
    } catch {
      // Ignore storage read errors
    }
  }, []);

  const updateLayoutMode = useCallback((nextMode: ValidatorLayoutMode) => {
    setLayoutMode(nextMode);
    if (nextMode === 'workbench') {
      setQueueCollapsed(false);
    }
    try {
      window.localStorage.setItem(LAYOUT_MODE_STORAGE_KEY, nextMode);
    } catch {
      // Ignore storage write errors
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
      // Non-blocking enrichment
    }
  }, [projectId]);

  const loadValidatorState = useCallback(
    async (showLoading = true) => {
      if (showLoading) setLoading(true);
      setError(null);

      const [projectResult, findingsResult, runResult] = await Promise.all([
        supabase
          .from('projects')
          .select('validation_status, validation_summary_json')
          .eq('id', projectId)
          .maybeSingle(),
        supabase
          .from('project_validation_findings')
          .select('*')
          .eq('project_id', projectId)
          .eq('status', 'open'),
        supabase
          .from('project_validation_runs')
          .select('id, run_at, completed_at, triggered_by, rules_applied, status')
          .eq('project_id', projectId)
          .order('run_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);

      if (projectResult.error) throw new Error(projectResult.error.message);
      if (findingsResult.error) throw new Error(findingsResult.error.message);
      if (runResult.error) throw new Error(runResult.error.message);

      const validatorProject = (projectResult.data ?? {
        validation_status: 'NOT_READY',
        validation_summary_json: null,
      }) as ValidatorProjectRow;
      const loadedFindings = sortFindings((findingsResult.data ?? []) as ValidationFinding[]);
      const status = isValidationStatus(validatorProject.validation_status)
        ? validatorProject.validation_status
        : 'NOT_READY';
      const nextSummary = parseSummary(
        validatorProject.validation_summary_json,
        status,
        loadedFindings,
        transactionDatasets,
      );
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

      setSummary(nextSummary);
      setFindings(loadedFindings);
      setEvidenceByFindingId((current) => ({
        ...current,
        ...evidenceByLoadedFindingId,
      }));
      setLatestRun((runResult.data ?? null) as ValidatorRunRow | null);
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
        if (cancelled) return;
        setError(loadError instanceof Error ? loadError.message : 'Failed to load validator data.');
        setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [loadValidatorState]);

  const validationInProgress = isRunInProgress(latestRun?.status);
  const allowManualRevalidate = !validationInProgress && !revalidateLoading;

  const triggerManualRevalidate = useCallback(async () => {
    if (!allowManualRevalidate) return;
    setRevalidateLoading(true);
    setNotice(null);
    setError(null);

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        throw new Error('Not signed in. Please refresh and sign in again.');
      }

      const res = await fetch(`/api/projects/${projectId}/revalidate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}` },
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
      if (!result) throw new Error('Validation response was missing a trigger result.');

      if (result.status === 'failed') {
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
    if (!validationInProgress) return;
    let cancelled = false;
    const intervalId = window.setInterval(() => {
      void loadValidatorState(false).catch((pollError) => {
        if (cancelled) return;
        setError(pollError instanceof Error ? pollError.message : 'Failed to refresh validator data.');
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
      ?? (requestedDecisionId ? issueObjects.find((issue) => issue.decisionId === requestedDecisionId) : null);

    if (requested) {
      setSelectedIssueId(requested.issueId);
      return;
    }

    setSelectedIssueId((current) => {
      if (current && issueObjects.some((issue) => issue.issueId === current)) return current;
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

    let cancelled = false;
    const loadEvidence = async () => {
      setEvidenceLoadingId(selectedFindingId);
      try {
        const { data, error: evidenceError } = await supabase
          .from('project_validation_evidence')
          .select('*')
          .eq('finding_id', selectedFindingId);

        if (cancelled) return;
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
        if (cancelled) return;
        setNotice('Evidence could not be loaded for the selected issue.');
        setEvidenceLoadingId(null);
      }
    };

    void loadEvidence();
    return () => {
      cancelled = true;
    };
  }, [evidenceByFindingId, selectedFindingId]);

  const status = summary.status;
  const selectedEvidence = selectedFindingId ? evidenceByFindingId[selectedFindingId] ?? [] : [];
  const odpNote = useMemo(() => buildOdpNote(issueObjects, selectedIssue), [issueObjects, selectedIssue]);
  const matchedResolutionCase = useMemo(
    () => matchResolutionCaseForIssue(resolutionCases, selectedIssue),
    [resolutionCases, selectedIssue],
  );
  const lastRunAt = summary.last_run_at ?? latestRun?.completed_at ?? latestRun?.run_at ?? null;
  const triggerSource = summary.trigger_source ?? latestRun?.triggered_by ?? null;
  const rulesAppliedCount = Array.isArray(latestRun?.rules_applied)
    ? latestRun.rules_applied.length
    : 0;
  const validatorWorkspace = useMemo(
    () => resolveLoadedValidatorWorkspace(loading, {
      validationStatus: summary.status,
      validationSummary: summary,
      documents,
      transactionDatasets,
      precomputed: transactionSummary,
    }),
    [documents, loading, summary, transactionDatasets, transactionSummary],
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

  const gateAmount = approvalGateAmount(summary);
  const canonicalBlockerCount =
    summary.blocker_count ?? summary.critical_count ?? summary.validator_blockers.length;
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
      (rel) => rel.source_document_id === peekDocument.id || rel.target_document_id === peekDocument.id,
    );
  }, [peekDocument, documentRelationships]);

  const peekDocumentEvidence = useMemo(() => {
    if (!peekDocument) return [];
    return selectedEvidence.filter((item) => item.source_document_id === peekDocument.id);
  }, [peekDocument, selectedEvidence]);

  if (loading) {
    return (
      <div className="space-y-3" aria-busy="true" aria-live="polite">
        <div className="ef-skeleton h-12 w-full rounded-xl" />
        <div className="ef-skeleton h-[560px] w-full rounded-xl" />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Slim Unified Validator Toolbar (replaces stacked multi-card header bloat) */}
      <section
        data-testid="validator-status-strip"
        className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] px-4 py-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {/* Left: Gate Status + Compact Inline Metrics */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px]">
            <div className="flex items-center gap-2">
              <span className={`h-2 w-2 rounded-full ${approvalGateDotClassName(gateTone)}`} />
              <span className="font-semibold text-[var(--ef-text-primary)]">Gate:</span>
              <span className={`font-semibold ${approvalGateTextClassName(gateTone)}`}>
                {approvalGateLabel(gateDisplayState)}
              </span>
            </div>

            <span className="hidden h-3.5 w-px bg-[var(--ef-border-subtle-a80)] sm:inline-block" />

            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[var(--ef-text-muted)]">
              <span>
                <strong className={`ef-tabular font-semibold ${canonicalBlockerCount > 0 ? 'text-[var(--ef-critical)]' : 'text-[var(--ef-text-primary)]'}`}>
                  {canonicalBlockerCount}
                </strong>{' '}
                blockers
              </span>
              <span>
                <strong className="ef-tabular font-semibold text-[var(--ef-text-primary)]">
                  {openFindingCount}
                </strong>{' '}
                open
              </span>
              <span>
                <strong className="ef-tabular font-semibold text-[var(--ef-text-primary)]">
                  {unresolvedDecisionCount}
                </strong>{' '}
                decisions
              </span>
              <span>
                Billed{' '}
                <strong className="ef-tabular font-semibold text-[var(--ef-text-primary)]">
                  {formatCurrency(gateAmount)}
                </strong>
              </span>
              {contractualCeiling?.status === 'selected' && contractualCeiling.amount != null ? (
                <span>
                  Ceiling{' '}
                  <strong className="ef-tabular font-semibold text-[var(--ef-text-primary)]">
                    {formatCurrency(contractualCeiling.amount)}
                  </strong>
                </span>
              ) : null}
            </div>

            {validationInProgress ? (
              <span className="text-[11.5px] font-medium text-[var(--ef-purple-accent)]">
                · Validating…
              </span>
            ) : null}
            {gateDisplayState === 'not_ready' && !validationInProgress ? (
              <span className="text-[11.5px] text-[var(--ef-text-secondary)]">
                · No blockers are open. Revalidate the project to refresh the approval state.
              </span>
            ) : null}
          </div>

          {/* Right: Presentation Switcher (Focused vs 3-Pane) + Quiet Secondary Controls + Primary Action */}
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {/* Focused / 3-Pane Workbench Mode Switcher */}
            <div
              role="group"
              aria-label="Validator layout mode"
              data-testid="validator-layout-switcher"
              className="hidden items-center rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] p-0.5 lg:inline-flex"
            >
              <button
                type="button"
                onClick={() => updateLayoutMode('focused')}
                aria-pressed={layoutMode === 'focused'}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition ${
                  layoutMode === 'focused'
                    ? 'bg-[var(--ef-surface-elevated)] font-semibold text-[var(--ef-text-primary)] shadow-[var(--ef-rim-light)]'
                    : 'text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
                }`}
              >
                <Columns2 className="h-3.5 w-3.5" />
                <span>Focused</span>
              </button>
              <button
                type="button"
                onClick={() => updateLayoutMode('workbench')}
                aria-pressed={layoutMode === 'workbench'}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition ${
                  layoutMode === 'workbench'
                    ? 'bg-[var(--ef-surface-elevated)] font-semibold text-[var(--ef-text-primary)] shadow-[var(--ef-rim-light)]'
                    : 'text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
                }`}
              >
                <Columns3 className="h-3.5 w-3.5" />
                <span>3-Pane</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setReadinessOpen((prev) => !prev)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium transition ${
                actionableReadinessGaps.length > 0
                  ? 'border-[var(--ef-warning-a35)] bg-transparent text-[var(--ef-warning)] hover:bg-[var(--ef-warning-bg)]'
                  : 'border-[var(--ef-border-subtle-a80)] bg-transparent text-[var(--ef-text-secondary)] hover:text-[var(--ef-text-primary)]'
              }`}
            >
              <span>Readiness ({actionableReadinessGaps.length})</span>
              {readinessOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>

            <button
              type="button"
              onClick={() => openUploadForSelected(null)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-subtle-a80)] bg-transparent px-2.5 py-1.5 text-[12px] font-medium text-[var(--ef-text-secondary)] transition hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-text-primary)]"
            >
              <FileUp className="h-3.5 w-3.5 text-[var(--ef-purple-accent)]" />
              <span>Upload</span>
            </button>

            <Link
              href={resolutionWorkspaceHref(projectId, { findingId: selectedIssue?.findingId ?? null })}
              data-testid="validator-resolve-link"
              className="inline-flex items-center rounded-lg border border-[var(--ef-border-subtle-a80)] bg-transparent px-2.5 py-1.5 text-[12px] font-medium text-[var(--ef-text-secondary)] transition hover:border-[var(--ef-purple-border)] hover:text-[var(--ef-text-primary)]"
            >
              Resolve →
            </Link>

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
              <span>{revalidateLoading ? 'Revalidating…' : 'Revalidate'}</span>
            </button>

            <details className="relative">
              <summary
                aria-label="Validation provenance and governance"
                className="inline-flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-lg border border-[var(--ef-border-subtle-a80)] text-[var(--ef-text-muted)] transition hover:text-[var(--ef-text-primary)]"
              >
                <HelpCircle className="h-3.5 w-3.5" />
              </summary>
              <div className="absolute right-0 z-30 mt-1.5 w-80 space-y-2 rounded-xl border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] p-3.5 text-[11.5px] leading-relaxed text-[var(--ef-text-secondary)] shadow-[0_18px_40px_var(--ef-shadow-overlay)]">
                <p>
                  <strong className="text-[var(--ef-text-primary)]">Last published:</strong>{' '}
                  {formatTimestamp(lastRunAt)} ({formatTriggerSource(triggerSource)})
                </p>
                <p>
                  Validator derives findings deterministically from canonical truth. Approval-impacting outcomes write exclusively through Execution.
                </p>
              </div>
            </details>
          </div>
        </div>

        {/* Collapsible Readiness Gaps List */}
        {readinessOpen ? (
          <div className="mt-2.5 divide-y divide-[var(--ef-border-subtle-a80)] border-t border-[var(--ef-border-subtle-a80)] pt-1">
            {readinessGaps.length === 0 || actionableReadinessGaps.length === 0 ? (
              <p className="py-2 text-[12px] text-[var(--ef-success)]">
                No support, evidence, or required-field readiness gaps require action right now.
              </p>
            ) : (
              actionableReadinessGaps.map((item) => (
                <ReadinessSummaryRow
                  key={item.key}
                  item={item}
                  label={COVERAGE_ITEM_CONFIG[item.key]?.label ?? item.label}
                />
              ))
            )}
          </div>
        ) : null}
      </section>

      {/* Single-Line Diagnostic / Currency / Feedback Strips (only rendered when active) */}
      {notice ? (
        <div className="rounded-lg border-l-2 border-[var(--ef-purple-primary)] bg-[var(--ef-surface-elevated)] px-3.5 py-2 text-[12.5px] text-[var(--ef-text-primary)]">
          {notice}
        </div>
      ) : null}

      {error ? (
        <div className="rounded-lg border-l-2 border-[var(--ef-critical)] bg-[var(--ef-critical-bg)] px-3.5 py-2 text-[12.5px] text-[var(--ef-critical)]">
          {error}
        </div>
      ) : null}

      {/* Unified Continuous Validator Workspace Surface (Focused Default | Expanded 3-Pane Workbench) */}
      <section
        id="validator-findings"
        data-testid="validator-workbench"
        data-layout-mode={layoutMode}
        aria-labelledby="validator-workbench-heading"
        className="overflow-hidden rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)]"
      >
        <h2 id="validator-workbench-heading" className="sr-only">
          Findings / Evidence &amp; Truth / Decision &amp; Execution
        </h2>
        <div
          ref={workbenchRef}
          className="flex flex-col lg:flex-row lg:items-stretch"
        >
          {/* Left Rail: Finding Queue (Collapsible in Focused mode) */}
          {layoutMode === 'focused' && queueCollapsed ? (
            <div className="hidden shrink-0 flex-col items-center border-r border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)]/40 py-3 px-1.5 lg:flex">
              <button
                type="button"
                onClick={() => setQueueCollapsed(false)}
                title="Show finding queue"
                aria-label="Show finding queue"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ef-text-secondary)] transition hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <div
              className={`relative h-[420px] overflow-hidden border-b border-[var(--ef-border-subtle-a80)] lg:h-[calc(100vh-195px)] lg:min-h-[560px] lg:shrink-0 lg:border-b-0 ${
                layoutMode === 'focused' ? 'lg:w-[295px] lg:border-r' : ''
              }`}
              style={layoutMode === 'workbench' ? { flexBasis: `${leftPct}%` } : undefined}
            >
              <ValidatorFindingsPanel
                issues={issueObjects}
                selectedIssueId={selectedIssueId}
                onSelect={setSelectedIssueId}
                emptyState={findingsEmptyState}
                diagnosticRunId={null}
                onCollapse={layoutMode === 'focused' ? () => setQueueCollapsed(true) : undefined}
              />
            </div>
          )}

          {/* Left Resize Hairline (3-Pane Workbench Mode) */}
          {layoutMode === 'workbench' ? (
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
              className="group hidden w-1.5 shrink-0 cursor-col-resize items-center justify-center border-r border-[var(--ef-border-subtle-a80)] bg-transparent transition hover:bg-[var(--ef-purple-primary-a15)] lg:flex"
            />
          ) : null}

          {/* Primary Investigation Canvas (and Inline Actions in Focused Mode) */}
          <div className="min-w-0 flex-1 overflow-y-auto lg:h-[calc(100vh-195px)] lg:min-h-[560px]">
            <div className={layoutMode === 'focused' ? 'mx-auto max-w-[860px]' : ''}>
              <ValidatorEvidenceDrawer
                finding={selectedFinding}
                evidence={selectedEvidence}
                documents={documents}
                documentRelationships={documentRelationships}
                executionItemId={selectedIssue?.executionItemId ?? null}
                decisionId={selectedIssue?.decisionId ?? null}
                isDiagnosticFromAttempt={false}
                odpNote={odpNote}
                loading={evidenceLoadingId === selectedFindingId}
                onInspectDocument={setPeekDocument}
                onOpenUpload={openUploadForSelected}
              />

              {/* In Focused Mode, embed contextual Decision & Execution seamlessly below Investigation */}
              {layoutMode === 'focused' ? (
                <ValidatorDecisionExecutionPanel
                  issue={selectedIssue}
                  layout="inline"
                  isDiagnosticFromAttempt={false}
                  matchedResolutionCase={matchedResolutionCase}
                  onOpenUpload={openUploadForSelected}
                  onRevalidate={triggerManualRevalidate}
                  allowManualRevalidate={allowManualRevalidate}
                  revalidateLoading={revalidateLoading}
                  onSwitchToThreePane={() => updateLayoutMode('workbench')}
                  onActionComplete={async () => {
                    await loadValidatorState(false);
                    await onProjectRefresh?.();
                  }}
                />
              ) : null}
            </div>
          </div>

          {/* Right Resize Hairline + Pinned Execution Pane (3-Pane Workbench Mode) */}
          {layoutMode === 'workbench' ? (
            <>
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
                className="group hidden w-1.5 shrink-0 cursor-col-resize items-center justify-center border-l border-[var(--ef-border-subtle-a80)] bg-transparent transition hover:bg-[var(--ef-purple-primary-a15)] lg:flex"
              />
              <div
                className="border-t border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)]/35 overflow-y-auto lg:h-[calc(100vh-195px)] lg:min-h-[560px] lg:shrink-0 lg:border-t-0"
                style={{ flexBasis: `${rightPct}%` }}
              >
                <ValidatorDecisionExecutionPanel
                  issue={selectedIssue}
                  layout="panel"
                  isDiagnosticFromAttempt={false}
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
            </>
          ) : null}
        </div>
      </section>

      {/* Slide-Over Evidence Peek Drawer */}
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
        sourceHref={peekDocument ? buildProjectDocumentHref(peekDocument.id, projectId) : null}
        sourceLinkLabel="Open full document"
      >
        {peekDocument ? (
          <div className="space-y-5">
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">
                <FileText className="h-3.5 w-3.5 text-[var(--ef-purple-accent)]" />
                <span>Document Authority</span>
              </div>
              <dl className="grid gap-3 rounded-lg bg-[var(--ef-background-secondary)] p-3.5 sm:grid-cols-2 text-[12.5px]">
                <div>
                  <dt className="text-[11px] text-[var(--ef-text-muted)]">File name</dt>
                  <dd className="mt-0.5 font-medium text-[var(--ef-text-primary)]">{peekDocument.name}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--ef-text-muted)]">Authority status</dt>
                  <dd className="mt-0.5 font-medium text-[var(--ef-text-primary)]">
                    {peekDocument.authority_status ? humanizeTruthToken(peekDocument.authority_status) : 'Not specified'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--ef-text-muted)]">Document role</dt>
                  <dd className="mt-0.5 font-medium text-[var(--ef-text-primary)]">
                    {peekDocument.document_role ? humanizeTruthToken(peekDocument.document_role) : 'Standard'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--ef-text-muted)]">Precedence rank</dt>
                  <dd className="ef-tabular mt-0.5 font-medium text-[var(--ef-text-primary)]">
                    {peekDocument.precedence_rank != null ? `#${peekDocument.precedence_rank}` : 'Unranked'}
                  </dd>
                </div>
              </dl>
            </div>

            {peekDocumentRelationships.length > 0 ? (
              <div className="space-y-2 border-t border-[var(--ef-border-subtle-a80)] pt-4">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">
                  <GitBranch className="h-3.5 w-3.5 text-[var(--ef-purple-accent)]" />
                  <span>Linked Relationships ({peekDocumentRelationships.length})</span>
                </div>
                <ul className="divide-y divide-[var(--ef-border-subtle-a80)] text-[12.5px]">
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
                        className="flex items-center justify-between gap-2 py-2"
                      >
                        <span className="truncate font-medium text-[var(--ef-text-primary)]">{otherLabel}</span>
                        <span className="shrink-0 text-[11.5px] text-[var(--ef-text-muted)]">
                          {humanizeTruthToken(rel.relationship_type)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            <div className="space-y-2 border-t border-[var(--ef-border-subtle-a80)] pt-4">
              <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ef-text-muted)]">
                Finding Evidence Anchors
              </p>
              {peekDocumentEvidence.length === 0 ? (
                <p className="text-[12.5px] leading-relaxed text-[var(--ef-text-muted)]">
                  No specific page or row anchors were persisted for the selected finding on this document. Open the full document to inspect clauses or submit a source-bound correction.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--ef-border-subtle-a80)] text-[12.5px]">
                  {peekDocumentEvidence.map((entry) => (
                    <li key={entry.id} className="py-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[var(--ef-text-primary)]">
                          {entry.field_name ? humanizeTruthToken(entry.field_name) : humanizeTruthToken(entry.evidence_type)}
                        </span>
                        {entry.source_page != null ? (
                          <span className="ef-tabular text-[11.5px] text-[var(--ef-purple-accent)]">
                            Page {entry.source_page}
                          </span>
                        ) : null}
                      </div>
                      {entry.field_value ? (
                        <p className="mt-0.5 text-[var(--ef-text-secondary)]">{entry.field_value}</p>
                      ) : null}
                      {entry.note ? (
                        <p className="mt-0.5 text-[11.5px] text-[var(--ef-text-muted)]">{entry.note}</p>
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
            ? `Attaching evidence for "${getIssueDisplayLabel(selectedFinding.rule_id, null).title}". Once uploaded and extracted, revalidate the project.`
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
