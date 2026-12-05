'use client';

import { use, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { DecisionDetailView } from '@/components/decision-detail/DecisionDetailView';
import type {
  DecisionQueueFindingActionContext,
  DecisionWorkflowExecutionLogEntry,
  DecisionWorkflowExecutionStatus,
} from '@/lib/decisionContext';
import {
  type DecisionDetailDocumentRef,
  type DecisionDetailFeedback,
  type DecisionDetailTask,
  resolveDecisionEvidence,
  resolveDecisionExecutiveSummary,
  resolveDecisionMetrics,
  resolveDecisionProcessState,
} from '@/lib/decisionDetail';
import {
  resolveDecisionPrimaryAction,
  resolveDecisionProjectContext,
  resolveDecisionReason,
  resolveDecisionSuggestedActions,
} from '@/lib/decisionActions';
import { resolveDecisionExecutionStatus } from '@/lib/decisionContext';
import { redirectIfUnauthorized } from '@/lib/redirectIfUnauthorized';
import { supabase } from '@/lib/supabaseClient';
import type { ReviewErrorType } from '@/lib/types/documentIntelligence';
import { useCurrentOrg } from '@/lib/useCurrentOrg';
import { useOrgMembers } from '@/lib/useOrgMembers';
import { buildValidatorFindingAction } from '@/lib/validator/queueFindingActions';
import type { ValidationEvidence, ValidationFinding } from '@/types/validator';
import { canonicalSummaryEvidence } from '@/lib/projectFacts';
import { useGovernedProjectAuthority } from '@/lib/useGovernedProjectAuthority';

type DecisionDetail = {
  id: string;
  document_id: string | null;
  project_id: string | null;
  decision_type: string;
  title: string;
  summary: string | null;
  severity: string;
  status: string;
  confidence: number | null;
  source: string;
  created_at: string;
  first_detected_at: string | null;
  last_detected_at: string | null;
  resolved_at: string | null;
  due_at: string | null;
  assigned_to: string | null;
  assigned_at: string | null;
  assigned_by: string | null;
  details: Record<string, unknown> | null;
  documents?: DecisionDetailDocumentRef | DecisionDetailDocumentRef[];
};

type DecisionProjectValidationRow = {
  id: string;
  validation_status: string | null;
  validation_summary_json: unknown;
  /** The project's documents and relationships as read (null: the read failed, so stored values hold). */
  current_documents?: unknown[] | null;
  current_relationships?: unknown[] | null;
} | null;

type WorkflowOutcomesResponse = {
  approval_engine_actions?: Array<{
    task_id: string | null;
    task_outcome: string;
  }>;
};

// 'suppressed' is a system outcome, so it is not offered as a choice.
const STATUS_OPTIONS = ['open', 'in_review', 'resolved', 'dismissed'] as const;

function priorHumanStatus(details: unknown): string | null {
  const prior = (details as { prior_human_disposition?: { status?: unknown } } | null | undefined)?.prior_human_disposition;
  return typeof prior?.status === 'string' ? prior.status : null;
}

function systemDispositionReason(details: unknown): string | null {
  const disposition = (details as { system_disposition?: { reason?: unknown } } | null | undefined)?.system_disposition;
  return typeof disposition?.reason === 'string' ? disposition.reason : null;
}

function documentRefFromDecision(
  documentValue: DecisionDetail['documents'],
): DecisionDetailDocumentRef {
  if (Array.isArray(documentValue)) return documentValue[0] ?? null;
  return documentValue ?? null;
}

function isNotFoundError(error: { code?: string; details?: string } | null): boolean {
  if (!error) return false;
  if (error.code === 'PGRST116') return true;
  return typeof error.details === 'string' && error.details.includes('0 rows');
}

function stringArrayValue(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0,
  );
}

export default function DecisionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();
  const { organization, loading: orgLoading } = useCurrentOrg();
  const organizationId = organization?.id ?? null;
  const { members } = useOrgMembers(organizationId);

  const [decision, setDecision] = useState<DecisionDetail | null>(null);
  const [projectValidation, setProjectValidation] = useState<DecisionProjectValidationRow>(null);
  // V1 acceptance: the governed read states the serving mode (null = the
  // server's explicit legacy answer) and the current generations; pending or
  // failed reads are guarded without generations, so stored values hold.
  const governedAuthority = useGovernedProjectAuthority(projectValidation?.id ?? null);
  const [queueFindingAction, setQueueFindingAction] = useState<DecisionQueueFindingActionContext | null>(null);
  const [validatorEvidence, setValidatorEvidence] = useState<ValidationEvidence[]>([]);
  const [relatedTasks, setRelatedTasks] = useState<DecisionDetailTask[]>([]);
  const [executionStatus, setExecutionStatus] = useState<DecisionWorkflowExecutionStatus | null>(null);
  const [feedback, setFeedback] = useState<DecisionDetailFeedback[]>([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [updateError, setUpdateError] = useState(false);
  const [statusSaved, setStatusSaved] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [assignError, setAssignError] = useState(false);
  const [assignSaved, setAssignSaved] = useState(false);
  const [updatingDueDate, setUpdatingDueDate] = useState(false);
  const [dueDateError, setDueDateError] = useState(false);
  const [dueDateSaved, setDueDateSaved] = useState(false);
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const [feedbackSubmitError, setFeedbackSubmitError] = useState<string | null>(null);
  const [feedbackSaved, setFeedbackSaved] = useState(false);
  const [activityKey, setActivityKey] = useState(0);

  const statusTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const assignTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const dueDateTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const feedbackTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    return () => {
      clearTimeout(statusTimer.current);
      clearTimeout(assignTimer.current);
      clearTimeout(dueDateTimer.current);
      clearTimeout(feedbackTimer.current);
    };
  }, []);

  const loadFeedbackHistory = async (decisionId: string) => {
    const { data } = await supabase
      .from('decision_feedback')
      .select('id, created_at, is_correct, feedback_type, disposition, decision_status_at_feedback, created_by, review_error_type, metadata')
      .eq('decision_id', decisionId)
      .order('created_at', { ascending: false });

    setFeedback((data ?? []) as DecisionDetailFeedback[]);
  };

  useEffect(() => {
    if (orgLoading) return;

    if (!organizationId) {
      setLoading(false);
      setLoadError('Organization context is unavailable.');
      return;
    }

    const load = async () => {
      setLoading(true);
      setNotFound(false);
      setLoadError(null);
      setDecision(null);
      setProjectValidation(null);
      setQueueFindingAction(null);
      setValidatorEvidence([]);
      setRelatedTasks([]);
      setExecutionStatus(null);
      setFeedback([]);

      const { data: decisionData, error: decisionError } = await supabase
        .from('decisions')
        .select(
          'id, document_id, project_id, decision_type, title, summary, severity, status, confidence, source, created_at, first_detected_at, last_detected_at, resolved_at, due_at, assigned_to, assigned_at, assigned_by, details, documents(id, title, name, processing_status, processed_at)'
        )
        .eq('id', id)
        .eq('organization_id', organizationId)
        .maybeSingle();

      if (decisionError) {
        if (isNotFoundError(decisionError)) {
          setNotFound(true);
        } else {
          setLoadError('Failed to load the decision detail experience.');
        }
        setLoading(false);
        return;
      }

      if (!decisionData) {
        setNotFound(true);
        setLoading(false);
        return;
      }

      setDecision(decisionData as DecisionDetail);

      const decisionProjectId =
        typeof (decisionData as { project_id?: unknown }).project_id === 'string'
          ? (decisionData as { project_id: string }).project_id
          : null;
      const decisionDetails =
        decisionData.details && typeof decisionData.details === 'object' && !Array.isArray(decisionData.details)
          ? decisionData.details as Record<string, unknown>
          : null;
      const validatorFindingIds = stringArrayValue(decisionDetails?.validator_finding_ids);
      const fallbackValidatorFindingId =
        typeof decisionDetails?.validator_finding_id === 'string'
          ? decisionDetails.validator_finding_id
          : null;
      const linkedValidatorFindingIds =
        validatorFindingIds.length > 0
          ? validatorFindingIds
          : fallbackValidatorFindingId
            ? [fallbackValidatorFindingId]
            : [];

      if (decisionProjectId) {
        const [{ data: projectData }, { data: sourceRows, error: sourceError },
          { data: relationshipRows, error: relationshipError }] = await Promise.all([
          supabase
            .from('projects')
            .select('id, validation_status, validation_summary_json')
            .eq('organization_id', organizationId)
            .eq('id', decisionProjectId)
            .maybeSingle(),
          // V1 final closure (Codex G-01) and acceptance (V1-A1/A3): the stored
          // ceiling is shown only while the evidence its run recorded is current
          // (same governor, contributors, relationships and sources).
          supabase
            .from('documents')
            .select('id, project_id, title, name, document_type, created_at, document_role, document_subtype, authority_status, effective_date, precedence_rank, operator_override_precedence, current_source_sha256, authority_revision')
            .eq('organization_id', organizationId)
            .eq('project_id', decisionProjectId)
            .is('deleted_at', null)
            .limit(1000),
          supabase
            .from('document_relationships')
            .select('id, project_id, source_document_id, target_document_id, relationship_type, created_by, created_at')
            .eq('organization_id', organizationId)
            .eq('project_id', decisionProjectId),
        ]);

        setProjectValidation(projectData
          ? { ...(projectData as Exclude<DecisionProjectValidationRow, null>),
            current_documents: sourceError || relationshipError ? null : (sourceRows ?? []) as unknown[],
            current_relationships: sourceError || relationshipError ? null : (relationshipRows ?? []) as unknown[] }
          : null);
      }

      if (linkedValidatorFindingIds.length > 0) {
        const [findingResult, evidenceResult] = await Promise.all([
          supabase
            .from('project_validation_findings')
            .select('*')
            .in('id', linkedValidatorFindingIds),
          supabase
            .from('project_validation_evidence')
            .select('id, finding_id, evidence_type, source_document_id, source_page, fact_id, record_id, field_name, field_value, note, created_at')
            .in('finding_id', linkedValidatorFindingIds),
        ]);

        const findings = (findingResult.data ?? []) as ValidationFinding[];
        const evidence = (evidenceResult.data ?? []) as ValidationEvidence[];
        setValidatorEvidence(evidence);

        const primaryFinding = findings.find(
          (finding) => finding.id === linkedValidatorFindingIds[0],
        ) ?? findings[0] ?? null;
        const primaryEvidence = primaryFinding
          ? evidence.filter((item) => item.finding_id === primaryFinding.id)
          : [];

        if (primaryFinding) {
          const action = buildValidatorFindingAction({
            finding: primaryFinding,
            evidence: primaryEvidence,
          });

          setQueueFindingAction(
            action
              ? {
                  title: action.title,
                  approvalStatus: action.approval_status ?? null,
                  nextStep: action.next_step ?? null,
                  impactedAmount: action.impacted_amount ?? null,
                  atRiskAmount: action.at_risk_amount ?? null,
                  requiresVerificationAmount: action.requires_verification_amount ?? null,
                }
              : null,
          );
        }
      }

      const { data: taskData } = await supabase
        .from('workflow_tasks')
        .select('id, document_id, task_type, title, description, priority, status, due_at, assigned_to, source_metadata, details, created_at, updated_at')
        .eq('decision_id', id)
        .order('created_at', { ascending: false })
        .limit(20);

      setRelatedTasks((taskData ?? []) as DecisionDetailTask[]);
      const relatedTaskSummaries = ((taskData ?? []) as DecisionDetailTask[]).map((task) => ({
        id: task.id,
        status: task.status,
        title: task.title,
      }));

      if (relatedTaskSummaries.length > 0) {
        const { data: { session } } = await supabase.auth.getSession();
        const token = session?.access_token;
        let executionLogs: DecisionWorkflowExecutionLogEntry[] = [];

        if (token) {
          const workflowOutcomesResponse = await fetch(`/api/decisions/${id}/workflow-outcomes`, {
            headers: {
              Authorization: `Bearer ${token}`,
            },
          });

          if (workflowOutcomesResponse.ok) {
            const workflowOutcomes = await workflowOutcomesResponse.json() as WorkflowOutcomesResponse;
            executionLogs = (workflowOutcomes.approval_engine_actions ?? []).map((entry) => ({
              taskId: entry.task_id,
              taskOutcome: entry.task_outcome,
            }));
          }
        }

        setExecutionStatus(resolveDecisionExecutionStatus({
          tasks: relatedTaskSummaries,
          logs: executionLogs,
        }));
      }

      await loadFeedbackHistory(id);
      setLoading(false);
    };

    load();
  }, [id, organizationId, orgLoading]);

  const updateStatus = async (newStatus: string) => {
    if (!organizationId || !decision) return;
    setUpdateError(false);
    setStatusSaved(false);
    setUpdatingStatus(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) {
        setUpdateError(true);
        return;
      }

      const response = await fetch(`/api/decisions/${decision.id}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: newStatus }),
      });

      if (redirectIfUnauthorized(response, router.replace)) return;
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        setUpdateError(true);
        return;
      }

      setDecision((current) => current ? { ...current, ...body, documents: current.documents } : null);
      clearTimeout(statusTimer.current);
      setStatusSaved(true);
      statusTimer.current = setTimeout(() => setStatusSaved(false), 2000);
      setActivityKey((current) => current + 1);
      await loadFeedbackHistory(decision.id);
    } finally {
      setUpdatingStatus(false);
    }
  };

  const submitFeedback = async (isCorrect: boolean, reviewErrorType?: ReviewErrorType) => {
    if (!organizationId || !decision) return;
    setFeedbackSubmitError(null);
    setFeedbackSaved(false);
    setSubmittingFeedback(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) {
        setFeedbackSubmitError('Authentication required.');
        return;
      }

      const response = await fetch(`/api/decisions/${decision.id}/feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          is_correct: isCorrect,
          review_error_type: isCorrect ? null : reviewErrorType,
        }),
      });

      if (redirectIfUnauthorized(response, router.replace)) return;
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        setFeedbackSubmitError((body as { error?: string }).error ?? 'Failed to save feedback.');
        return;
      }

      await loadFeedbackHistory(decision.id);
      clearTimeout(feedbackTimer.current);
      setFeedbackSaved(true);
      feedbackTimer.current = setTimeout(() => setFeedbackSaved(false), 2000);
      setActivityKey((current) => current + 1);
    } finally {
      setSubmittingFeedback(false);
    }
  };

  const assignDecision = async (assignedTo: string | null) => {
    if (!organizationId || !decision) return;
    setAssignError(false);
    setAssignSaved(false);
    setAssigning(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) {
        setAssignError(true);
        return;
      }

      const response = await fetch(`/api/decisions/${decision.id}/assign`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ assigned_to: assignedTo }),
      });

      if (redirectIfUnauthorized(response, router.replace)) return;
      if (!response.ok) {
        setAssignError(true);
        return;
      }

      const body = await response.json().catch(() => ({}));
      setDecision((current) => current ? { ...current, ...body, documents: current.documents } : null);
      clearTimeout(assignTimer.current);
      setAssignSaved(true);
      assignTimer.current = setTimeout(() => setAssignSaved(false), 2000);
      setActivityKey((current) => current + 1);
    } finally {
      setAssigning(false);
    }
  };

  const updateDueDate = async (dueAt: string | null) => {
    if (!organizationId || !decision) return;
    setDueDateError(false);
    setDueDateSaved(false);
    setUpdatingDueDate(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) {
        setDueDateError(true);
        return;
      }

      const response = await fetch(`/api/decisions/${decision.id}/due-date`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ due_at: dueAt }),
      });

      if (redirectIfUnauthorized(response, router.replace)) return;
      if (!response.ok) {
        setDueDateError(true);
        return;
      }

      const body = await response.json().catch(() => ({}));
      setDecision((current) => current ? { ...current, ...body, documents: current.documents } : null);
      clearTimeout(dueDateTimer.current);
      setDueDateSaved(true);
      dueDateTimer.current = setTimeout(() => setDueDateSaved(false), 2000);
      setActivityKey((current) => current + 1);
    } finally {
      setUpdatingDueDate(false);
    }
  };

  if (loading || orgLoading) {
    return (
      <div className="p-8">
        <Link href="/platform/decisions" className="text-sm text-[var(--ef-purple-primary)] hover:underline">
          Back to decisions
        </Link>
        <p className="mt-3 text-sm text-[var(--ef-text-muted)]">Loading decision detail...</p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="p-8">
        <Link href="/platform/decisions" className="text-sm text-[var(--ef-purple-primary)] hover:underline">
          Back to decisions
        </Link>
        <div className="mt-4 rounded-2xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-a10)] p-6">
          <p className="text-sm font-medium text-[var(--ef-critical)]">Fetch failure</p>
          <p className="mt-2 text-sm text-[var(--ef-text-primary)]">{loadError}</p>
        </div>
      </div>
    );
  }

  if (notFound || !decision) {
    return (
      <div className="p-8">
        <Link href="/platform/decisions" className="text-sm text-[var(--ef-purple-primary)] hover:underline">
          Back to decisions
        </Link>
        <div className="mt-4 rounded-2xl border border-[var(--ef-border-subtle)] bg-[var(--ef-background-secondary)] p-6">
          <p className="text-sm font-medium text-[var(--ef-text-primary)]">No decision found</p>
          <p className="mt-2 text-sm text-[var(--ef-text-muted)]">
            The requested decision does not exist in the active organization context.
          </p>
        </div>
      </div>
    );
  }

  const documentRef = documentRefFromDecision(decision.documents);
  const documentLabel = documentRef?.title ?? documentRef?.name ?? 'Source document unavailable';
  const documentHref = decision.document_id ? `/platform/documents/${decision.document_id}` : null;
  const reason = resolveDecisionReason(decision.details ?? null, decision.summary);
  const primaryAction = resolveDecisionPrimaryAction(decision.details ?? null);
  const suggestedActions = resolveDecisionSuggestedActions(decision.details ?? null);
  const projectContext = resolveDecisionProjectContext(decision.details ?? null);
  const openTaskCount = relatedTasks.filter(
    (task) => task.status !== 'resolved' && task.status !== 'cancelled',
  ).length;

  const evidence = resolveDecisionEvidence({
    details: decision.details ?? null,
    confidence: decision.confidence,
    severity: decision.severity,
    source: decision.source,
    documentLabel: documentRef ? documentLabel : null,
    projectId: decision.project_id,
    decisionId: decision.id,
    validatorEvidence,
  });

  const summary = resolveDecisionExecutiveSummary({
    decisionTitle: decision.title,
    documentLabel: documentRef ? documentLabel : null,
    projectContextLabel: projectContext?.label ?? null,
    reason,
    impact: typeof decision.details?.impact === 'string' ? decision.details.impact : null,
    primaryAction,
    hasStructuredEvidence: evidence.hasStructuredEvidence,
    relatedTaskCount: openTaskCount,
    details: decision.details ?? null,
  });

  const processState = resolveDecisionProcessState({
    decisionStatus: decision.status,
    documentProcessingStatus: documentRef?.processing_status ?? null,
    hasDocument: Boolean(documentRef),
    relatedTaskCount: openTaskCount,
    feedbackCount: feedback.length,
    systemDispositionReason: systemDispositionReason(decision.details),
    resolvedBySystem: decision.details?.resolution_origin === 'system',
    priorHumanStatus: priorHumanStatus(decision.details),
  });

  const metrics = resolveDecisionMetrics({
    confidence: decision.confidence,
    severity: decision.severity,
    relatedTaskCount: openTaskCount,
    feedbackCount: feedback.length,
    hasPrimaryAction: Boolean(primaryAction),
    detectedAt: decision.last_detected_at ?? decision.first_detected_at ?? decision.created_at,
  });

  return (
    <DecisionDetailView
      decision={decision}
      documentRef={documentRef}
      documentLabel={documentLabel}
      documentHref={documentHref}
      projectContextLabel={projectContext?.label ?? null}
      reason={reason}
      primaryAction={primaryAction}
      suggestedActions={suggestedActions}
      summary={summary}
      evidence={evidence}
      projectValidation={
        projectValidation
          ? {
              validationStatus: projectValidation.validation_status,
              validationSummary: projectValidation.validation_summary_json,
              currentEvidence: projectValidation.current_documents && projectValidation.current_relationships
                ? canonicalSummaryEvidence({
                  documents: projectValidation.current_documents as never,
                  documentRelationships: projectValidation.current_relationships as never,
                  governedAuthority,
                  servingMode: governedAuthority === null ? 'legacy' : 'guarded',
                })
                : null,
            }
          : null
      }
      queueFindingAction={queueFindingAction}
      executionStatus={executionStatus}
      processState={processState}
      metrics={metrics}
      relatedTasks={relatedTasks}
      feedback={feedback}
      members={members}
      organizationId={organizationId}
      activityRefreshKey={activityKey}
      statusControl={{
        options: STATUS_OPTIONS,
        updating: updatingStatus,
        saved: statusSaved,
        error: updateError,
        onChange: updateStatus,
      }}
      assignmentControl={{
        saving: assigning,
        saved: assignSaved,
        error: assignError,
        onChange: assignDecision,
      }}
      dueDateControl={{
        saving: updatingDueDate,
        saved: dueDateSaved,
        error: dueDateError,
        onChange: updateDueDate,
      }}
      feedbackControl={{
        saving: submittingFeedback,
        saved: feedbackSaved,
        error: feedbackSubmitError,
        onSubmit: submitFeedback,
      }}
    />
  );
}
