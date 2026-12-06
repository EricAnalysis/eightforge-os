'use client';

import { ContractCeilingNote } from '@/components/projects/ContractCeilingNote';
import { CeilingHoldNotice } from '@/components/projects/CeilingHoldNotice';
import { A2EvidenceReviewPanel } from '@/components/projects/A2EvidenceReviewPanel';
import Link from 'next/link';
import type { MouseEvent, ReactNode } from 'react';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { inferGoverningDocumentFamily } from '@/lib/documentPrecedence';
import {
  PROJECT_TERM_AT_RISK_AMOUNT,
  PROJECT_TERM_INVOICE_BILLED_AMOUNT,
} from '@/lib/projectTerminology';
import { AskProjectSection } from '@/components/projects/AskProjectSection';
import { ProjectAskBar } from '@/components/projects/ProjectAskBar';
import { ConnectedAuthorityLineage } from '@/components/projects/ConnectedAuthorityLineage';
import { DocumentPrecedenceSection } from '@/components/projects/DocumentPrecedenceSection';
import { ProjectDecisionExecutionCard } from '@/components/projects/ProjectDecisionExecutionCard';
import { ProjectAdminControls } from '@/components/projects/ProjectAdminControls';
import { ApprovalActionTimeline } from '@/components/approval/ApprovalActionTimeline';
import { ValidationAuditEventSummary } from '@/components/validator/ValidationAuditEventSummary';
import { ValidatorStatusChip } from '@/components/validator/ValidatorStatusChip';
import { PROJECT_FORGE_TABS, projectTabFromHash, type ProjectTabKey } from '@/lib/projectForgeNavigation';
import { supabase } from '@/lib/supabaseClient';
import { useGovernedProjectAuthority } from '@/lib/useGovernedProjectAuthority';
import {
  approvalStatusLabelForProjectFacts,
  type CanonicalProjectDocumentRelationshipInput,
  type CanonicalProjectGovernedAuthorityInput,
  resolveCanonicalProjectOverviewBriefing,
  resolveCanonicalProjectTruthSections,
  type CanonicalProjectOverviewSignal,
  type CanonicalProjectOverviewSummaryItem,
  type CanonicalProjectTransactionDatasetInput,
  type CanonicalTransactionSummary,
  type CanonicalProjectTruthRow,
  type CanonicalProjectTruthSection,
  type CanonicalProjectTruthState,
} from '@/lib/projectFacts';
import { resolveProjectIssueObjects } from '@/lib/resolveProjectIssueObjects';
import { projectOverviewTruthDocuments, resolveProjectIssueObjectDecisionSummary } from '@/lib/projectOverview';
import {
  isIssueRequiringReview,
  type IssueObject,
} from '@/lib/issueObjects';
import type { ProjectExecutionItemRow } from '@/lib/executionItems';
import type { StateProjectionShadowMismatch } from '@/lib/stateProjectionShadow';
import type {
  OverviewTone,
  ProjectDecisionRow,
  ProjectDocumentRow,
  ProjectOverviewActionItem,
  ProjectOverviewAuditItem,
  ProjectOverviewInvoiceItem,
  ProjectOverviewModel,
  ProjectOverviewTag,
  ProjectActivityEventRow,
  ProjectMember,
  ProjectTaskRow,
} from '@/lib/projectOverview';
import type { ValidationEvidence, ValidationFinding } from '@/types/validator';

type ProjectOverviewProps = {
  model: ProjectOverviewModel;
  documents?: ProjectDocumentRow[];
  documentRelationships?: readonly CanonicalProjectDocumentRelationshipInput[];
  transactionDatasets?: CanonicalProjectTransactionDatasetInput[];
  transactionSummary?: CanonicalTransactionSummary | null;
  validationFindings?: readonly ValidationFinding[];
  validationEvidence?: readonly ValidationEvidence[];
  executionItems?: readonly ProjectExecutionItemRow[];
  decisions?: ProjectDecisionRow[];
  tasks?: ProjectTaskRow[];
  members?: ProjectMember[];
  activityEvents?: ProjectActivityEventRow[];
  loadIssue?: string | null;
  onProjectRefresh?: (() => void) | (() => Promise<void>);
  validatorTab?: (issueObjects: readonly IssueObject[]) => ReactNode;
  governedAuthority?: CanonicalProjectGovernedAuthorityInput | null;
};

type ProjectWorkModeKey = 'documents';
type DocumentRoleKey = 'contract' | 'invoice' | 'transaction_data' | 'support';

function readActiveTabFromLocation(): ProjectTabKey {
  if (typeof window === 'undefined') return 'overview';
  if (window.location.hash) {
    return projectTabFromHash(window.location.hash);
  }
  const activeTab = new URLSearchParams(window.location.search).get('activeTab');
  if (activeTab && PROJECT_FORGE_TABS.some((tab) => tab.key === activeTab)) {
    return activeTab as ProjectTabKey;
  }
  return projectTabFromHash(window.location.hash);
}

function isWorkModeTab(tab: ProjectTabKey): tab is ProjectWorkModeKey {
  return tab === 'documents';
}

function toneTextClass(tone: OverviewTone): string {
  switch (tone) {
    case 'info':
      return 'text-[var(--ef-rel-accent)]';
    case 'success':
      return 'text-[var(--ef-success)]';
    case 'warning':
      return 'text-[var(--ef-warning)]';
    case 'danger':
      return 'text-[var(--ef-critical)]';
    case 'muted':
      return 'text-[var(--ef-text-muted)]';
    default:
      return 'text-[var(--ef-text-primary)]';
  }
}

function toneBadgeClass(tone: OverviewTone): string {
  switch (tone) {
    case 'info':
      return 'border border-[var(--ef-rel-border)] bg-[var(--ef-rel-bg)] text-[var(--ef-rel-accent)]';
    case 'success':
      return 'border border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] text-[var(--ef-success)]';
    case 'warning':
      return 'border border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] text-[var(--ef-warning)]';
    case 'danger':
      return 'border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] text-[var(--ef-critical)]';
    case 'muted':
      return 'border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] text-[var(--ef-text-muted)]';
    default:
      return 'border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] text-[var(--ef-text-primary)]';
  }
}

function toneBorderClass(tone: OverviewTone): string {
  switch (tone) {
    case 'info':
      return 'border-l-[var(--ef-rel-accent)]';
    case 'success':
      return 'border-l-[var(--ef-success)]';
    case 'warning':
      return 'border-l-[var(--ef-warning)]';
    case 'danger':
      return 'border-l-[var(--ef-critical)]';
    case 'muted':
      return 'border-l-[var(--ef-border-strong)]';
    default:
      return 'border-l-[var(--ef-purple-primary)]';
  }
}

function toneDotClass(tone: OverviewTone): string {
  switch (tone) {
    case 'info':
      return 'bg-[var(--ef-rel-accent)]';
    case 'success':
      return 'bg-[var(--ef-success)]';
    case 'warning':
      return 'bg-[var(--ef-warning)]';
    case 'danger':
      return 'bg-[var(--ef-critical)]';
    case 'muted':
      return 'bg-[var(--ef-text-muted)]';
    default:
      return 'bg-[var(--ef-purple-primary)]';
  }
}

function relativeTime(value: string | null | undefined): string {
  if (!value) return 'No recent activity';
  const diff = Date.now() - new Date(value).getTime();
  const seconds = Math.max(0, Math.floor(diff / 1000));
  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return `${Math.floor(seconds / 604800)}w ago`;
}

function formatAuditTimestamp(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

function ProjectTagPill({ tag }: { tag: ProjectOverviewTag }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold ${toneBadgeClass(tag.tone)}`}>
      {tag.label}
    </span>
  );
}

function fmtActionMoney(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return '';
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (value >= 1_000) return `$${Math.round(value / 1_000)}k`;
  return `$${Math.round(value)}`;
}

function ActionRow({ action }: { action: ProjectOverviewActionItem }) {
  const isInvoiceAction = action.approval_status != null;
  const borderClass = isInvoiceAction
    ? action.due_tone === 'danger'
      ? 'border-l-[var(--ef-critical)]'
      : 'border-l-[var(--ef-warning)]'
    : 'border-l-[var(--ef-border-strong)]';

  const billedLabel = fmtActionMoney(action.impacted_amount);
  const atRiskLabel = fmtActionMoney(action.at_risk_amount);
  const requiresVerificationLabel = fmtActionMoney(action.requires_verification_amount);
  const blockedLabel = fmtActionMoney(action.blocked_amount);

  return (
    <Link
      href={action.href}
      className={`flex items-start gap-3 rounded-xl border border-[var(--ef-border-subtle-a80)] border-l-[3px] bg-[var(--ef-surface-elevated)] p-3.5 transition hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-hover)] ${borderClass}`}
    >
      <div className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${toneDotClass(action.due_tone)}`} />
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-semibold text-[var(--ef-text-primary)]">
          {action.title}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] font-medium">
          <span className={toneTextClass(action.due_tone)}>{action.due_label}</span>
          <span className="text-[var(--ef-text-muted)]">{action.priority_label}</span>
          <span className="text-[var(--ef-text-secondary)]">{action.status_label}</span>
        </div>

        {/* Financial impact pills — shown for invoice-level actions */}
        {isInvoiceAction && (billedLabel || atRiskLabel || requiresVerificationLabel || blockedLabel) ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            {billedLabel ? (
              <span className="ef-evidence-chip">
                {billedLabel} billed
              </span>
            ) : null}
            {requiresVerificationLabel ? (
              <span className="ef-tabular rounded-md border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ef-critical)]">
                {requiresVerificationLabel} requires verification
              </span>
            ) : null}
            {atRiskLabel ? (
              <span className="ef-tabular rounded-md border border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ef-warning)]">
                {atRiskLabel} at risk
              </span>
            ) : null}
            {blockedLabel ? (
              <span className="ef-tabular rounded-md border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ef-critical)]">
                {blockedLabel} blocked
              </span>
            ) : null}
          </div>
        ) : null}

        <p className="mt-1 text-[12px] text-[var(--ef-text-muted)]">
          {action.assignee_label}
        </p>
        {action.next_step ? (
          <p className="mt-1 text-[12px] text-[var(--ef-text-secondary)]">
            Next: {action.next_step}
          </p>
        ) : null}
        {(action.source_document_title || action.source_document_type) && (
          <p className="mt-1 text-[11px] text-[var(--ef-text-muted)]">
            Source: {action.source_document_title ?? 'Project record'}
            {action.source_document_type ? ` · ${action.source_document_type}` : ''}
          </p>
        )}
      </div>
    </Link>
  );
}

const DOCUMENT_ROLE_LABELS: Record<DocumentRoleKey, string> = {
  contract: 'Contract',
  invoice: 'Invoice',
  transaction_data: 'Transaction Data',
  support: 'Support',
};

function projectDocumentTitle(document: Pick<ProjectDocumentRow, 'title' | 'name'>): string {
  return document.title?.trim() || document.name;
}

function formatDocumentType(value: string | null | undefined): string {
  if (!value) return 'Unknown';
  return value
    .replace(/[_-]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function documentRoleKey(document: ProjectDocumentRow): DocumentRoleKey {
  const family = inferGoverningDocumentFamily({
    document_role: null,
    document_type: document.document_type,
    title: document.title,
    name: document.name,
  });

  switch (family) {
    case 'contract':
      return 'contract';
    case 'invoice':
      return 'invoice';
    case 'rate_sheet':
      return 'transaction_data';
    case 'permit':
    case 'ticket_support':
      return 'support';
    default: {
      const normalizedType = (document.document_type ?? '').trim().toLowerCase();
      if (
        normalizedType.includes('transaction') ||
        normalizedType.includes('spreadsheet') ||
        normalizedType.includes('rate')
      ) {
        return 'transaction_data';
      }
      if (normalizedType.includes('invoice')) return 'invoice';
      if (normalizedType.includes('contract')) return 'contract';
      return 'support';
    }
  }
}

function documentRoleLabel(document: ProjectDocumentRow): string {
  return DOCUMENT_ROLE_LABELS[documentRoleKey(document)];
}

function documentProcessingStatusLabel(status: string): string {
  switch (status) {
    case 'uploaded':
      return 'Uploaded';
    case 'processing':
      return 'Processing';
    case 'extracted':
      return 'Extracted';
    case 'decisioned':
      return 'Decisioned';
    case 'failed':
      return 'Failed';
    default:
      return formatDocumentType(status);
  }
}

function documentImpact(
  document: ProjectDocumentRow,
  model: ProjectOverviewModel,
): { label: string; tone: OverviewTone } {
  const status = model.document_status_by_id?.[document.id];
  if (status?.tone === 'danger') {
    return { label: status.label === 'Failed' ? 'Blocked' : 'Blocking', tone: 'danger' };
  }
  if (status?.label.toLowerCase() === 'needs review') {
    return { label: 'Needs Review', tone: 'warning' };
  }
  if (status?.label.toLowerCase() === 'warning') {
    return { label: 'Warning', tone: 'info' };
  }
  if (status?.tone === 'info') {
    return { label: status.label, tone: 'info' };
  }
  if (status?.tone === 'success') {
    return { label: status.label === 'Reviewed' ? 'Reviewed' : 'Clear', tone: 'success' };
  }
  if (document.processing_status === 'failed') {
    return { label: 'Blocked', tone: 'danger' };
  }
  const looksProcessed =
    document.processed_at != null ||
    ['extracted', 'decisioned'].includes(document.processing_status);
  if (looksProcessed) {
    return { label: 'Needs Review', tone: 'warning' };
  }
  return { label: 'Needs Review', tone: 'warning' };
}

function documentProcessedLabel(document: ProjectDocumentRow): string {
  return document.processed_at ? relativeTime(document.processed_at) : 'Not processed';
}

function DocumentListRow({
  document,
  model,
  selected,
  processing,
  reprocessDisabled,
  error,
  onSelect,
  onReprocess,
}: {
  document: ProjectDocumentRow;
  model: ProjectOverviewModel;
  selected: boolean;
  processing: boolean;
  reprocessDisabled: boolean;
  error?: string | null;
  onSelect: (documentId: string, selected: boolean) => void;
  onReprocess: (documentId: string) => void;
}) {
  const primaryLabel = projectDocumentTitle(document);
  const secondaryLabel =
    document.title && document.title.trim() && document.title.trim() !== document.name
      ? document.name
      : null;
  const impact = documentImpact(document, model);

  return (
    <div className="grid gap-3 px-4 py-3.5 transition hover:bg-[var(--ef-surface-hover)] lg:grid-cols-[minmax(0,0.28fr)_minmax(0,2.2fr)_minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] lg:items-center">
      <div>
        <label
          className="inline-flex items-center gap-2 text-[12px] text-[var(--ef-text-muted)]"
          onClick={(event) => event.stopPropagation()}
        >
          <span className="text-[11px] font-semibold lg:hidden">
            Select
          </span>
          <input
            type="checkbox"
            checked={selected}
            onChange={(event) => onSelect(document.id, event.target.checked)}
            aria-label={`Select ${primaryLabel}`}
            className="h-3.5 w-3.5 rounded border-[var(--ef-border-strong)] accent-[var(--ef-purple-primary)]"
          />
        </label>
      </div>

      <div className="min-w-0">
        <p className="text-[11px] font-semibold text-[var(--ef-text-muted)] lg:hidden">
          File Name
        </p>
        <Link
          href={`/platform/documents/${document.id}`}
          className="block truncate text-[13px] font-semibold text-[var(--ef-text-primary)] transition-colors hover:text-[var(--ef-purple-accent)]"
        >
          {primaryLabel}
        </Link>
        {secondaryLabel ? (
          <p className="mt-0.5 truncate text-[12px] text-[var(--ef-text-muted)]">
            {secondaryLabel}
          </p>
        ) : null}
      </div>

      <div>
        <p className="text-[11px] font-semibold text-[var(--ef-text-muted)] lg:hidden">
          Document Type
        </p>
        <p className="text-[12.5px] text-[var(--ef-text-secondary)]">
          {formatDocumentType(document.document_type)}
        </p>
      </div>

      <div>
        <p className="text-[11px] font-semibold text-[var(--ef-text-muted)] lg:hidden">
          Role
        </p>
        <p className="text-[12.5px] text-[var(--ef-text-secondary)]">
          {documentRoleLabel(document)}
        </p>
      </div>

      <div>
        <p className="text-[11px] font-semibold text-[var(--ef-text-muted)] lg:hidden">
          Processing Status
        </p>
        <p className="text-[12.5px] text-[var(--ef-text-secondary)]">
          {documentProcessingStatusLabel(document.processing_status)}
        </p>
      </div>

      <div>
        <p className="text-[11px] font-semibold text-[var(--ef-text-muted)] lg:hidden">
          Last Processed
        </p>
        <p className="ef-tabular text-[12.5px] text-[var(--ef-text-muted)]">
          {documentProcessedLabel(document)}
        </p>
      </div>

      <div>
        <p className="text-[11px] font-semibold text-[var(--ef-text-muted)] lg:hidden">
          Decision Impact
        </p>
        <span className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${toneBadgeClass(impact.tone)}`}>
          {impact.label}
        </span>
      </div>

      <div>
        <p className="text-[11px] font-semibold text-[var(--ef-text-muted)] lg:hidden">
          Actions
        </p>
        <button
          type="button"
          disabled={reprocessDisabled}
          onClick={(event) => {
            event.stopPropagation();
            onReprocess(document.id);
          }}
          className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--ef-text-primary)] transition hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-hover)] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {processing ? 'Reprocessing...' : 'Reprocess'}
        </button>
        {error ? (
          <p className="mt-1.5 text-[12px] text-[var(--ef-critical)]">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function AuditTimeline({ items }: { items: ProjectOverviewAuditItem[] }) {
  return (
    <div className="relative space-y-4 border-l border-[var(--ef-border-strong)] pl-5">
      {items.map((item) => {
        const cardBody = (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1.5">
                <span className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${toneBadgeClass(item.tone)}`}>
                  {item.label}
                </span>
                <p className="text-[13px] leading-relaxed text-[var(--ef-text-primary)]">
                  {item.detail}
                </p>
              </div>
              <div className="text-right">
                <p className="ef-tabular text-[12px] font-medium text-[var(--ef-text-secondary)]">
                  {formatAuditTimestamp(item.timestamp_at)}
                </p>
                <p className="mt-0.5 text-[11px] text-[var(--ef-text-muted)]">
                  {item.timestamp_label}
                </p>
              </div>
            </div>
            {item.object_label || item.source_label ? (
              <div className="mt-3 flex flex-wrap gap-2">
                {item.object_label ? (
                  <span className="ef-evidence-chip">
                    Object: {item.object_label}
                  </span>
                ) : null}
                {item.source_label ? (
                  <span className="ef-evidence-chip">
                    Source: {item.source_label}
                  </span>
                ) : null}
              </div>
            ) : null}
          </>
        );

        return (
          <div key={item.id} className="relative">
            <div
              className={`absolute -left-[25px] top-3 h-2.5 w-2.5 rounded-full border-2 border-[var(--ef-background-secondary)] ${toneDotClass(item.tone)}`}
            />
            {item.href ? (
              <Link
                href={item.href}
                className={`block rounded-xl border border-[var(--ef-border-subtle-a80)] border-l-[3px] ${toneBorderClass(item.tone)} bg-[var(--ef-surface-elevated)] p-4 transition hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-hover)]`}
              >
                {cardBody}
              </Link>
            ) : (
              <div
                className={`rounded-xl border border-[var(--ef-border-subtle-a80)] border-l-[3px] ${toneBorderClass(item.tone)} bg-[var(--ef-surface-elevated)] p-4`}
              >
                {cardBody}
              </div>
            )}
            <ValidationAuditEventSummary item={item} />
          </div>
        );
      })}
    </div>
  );
}

function SectionHeading({
  title,
  subtitle,
  id,
}: {
  title: string;
  subtitle?: string;
  id?: string;
}) {
  return (
    <div id={id} className="flex items-center justify-between gap-4">
      <div>
        <h2 className="ef-display text-[15px] font-semibold tracking-tight text-[var(--ef-text-primary)]">
          {title}
        </h2>
        {subtitle ? (
          <p className="mt-1 text-[12.5px] text-[var(--ef-text-muted)]">
            {subtitle}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function truthStateTone(state: CanonicalProjectTruthState): OverviewTone {
  switch (state) {
    case 'resolved':
      return 'success';
    case 'derived':
      return 'info';
    case 'conflicted':
      return 'danger';
    case 'requires_review':
      return 'warning';
    case 'unresolved':
      return 'muted';
    case 'missing':
    default:
      return 'muted';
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

function TruthSheetRow({ row }: { row: CanonicalProjectTruthRow }) {
  const tone = truthStateTone(row.state);

  return (
    <div className="grid gap-3 px-4 py-3.5 transition hover:bg-[var(--ef-surface-hover)] lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_minmax(0,0.9fr)_auto] lg:items-center">
      <div>
        <p className="text-[11px] font-semibold text-[var(--ef-text-muted)] lg:hidden">
          Fact
        </p>
        <p className="text-[13px] font-semibold text-[var(--ef-text-primary)]">
          {row.label}
        </p>
      </div>

      <div>
        <p className="text-[11px] font-semibold text-[var(--ef-text-muted)] lg:hidden">
          Resolved Value
        </p>
        <p className="text-[13px] text-[var(--ef-text-secondary)]">
          {row.value}
        </p>
        {row.ceilingPresentation && <ContractCeilingNote note={row.ceilingPresentation} />}{' '}
        {row.ceilingHold && <CeilingHoldNotice hold={row.ceilingHold} />}
      </div>

      <div>
        <p className="text-[11px] font-semibold text-[var(--ef-text-muted)] lg:hidden">
          Source
        </p>
        <p className="ef-evidence-chip">
          {row.source_label}
        </p>
      </div>

      <div>
        <p className="text-[11px] font-semibold text-[var(--ef-text-muted)] lg:hidden">
          State
        </p>
        <span className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${toneBadgeClass(tone)}`}>
          {truthStateLabel(row.state)}
        </span>
      </div>
    </div>
  );
}

function TruthSheetSection({ section }: { section: CanonicalProjectTruthSection }) {
  return (
    <section className="ef-precision-card overflow-hidden">
      <div className="border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-4 py-3">
        <h3 className="text-[13px] font-semibold text-[var(--ef-text-primary)]">
          {section.title}
        </h3>
      </div>

      <div className="hidden border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] px-4 py-2.5 lg:grid lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_minmax(0,0.9fr)_auto] lg:gap-3">
        {['Fact', 'Resolved Value', 'Source', 'State'].map((label) => (
          <p
            key={label}
            className="text-[11.5px] font-semibold text-[var(--ef-text-muted)]"
          >
            {label}
          </p>
        ))}
      </div>

      <div className="divide-y divide-[var(--ef-border-subtle-a60)]">
        {section.rows.map((row) => (
          <TruthSheetRow key={`${section.key}:${row.key}`} row={row} />
        ))}
      </div>
    </section>
  );
}

function signalTone(severity: CanonicalProjectOverviewSignal['severity']): OverviewTone {
  switch (severity) {
    case 'critical':
      return 'danger';
    case 'warning':
      return 'warning';
    case 'info':
    default:
      return 'info';
  }
}

function SummaryStripItem({
  item,
  validationNotReady,
  validationVerified,
}: {
  item: CanonicalProjectOverviewSummaryItem;
  validationNotReady: boolean;
  validationVerified: boolean;
}) {
  // F-15 / Req #9: Zero blockers/warnings on an unevaluated or non-validated project
  // must NOT render green "Resolved".
  const isZeroCountFindingMetric =
    (item.key === 'blockers' ||
      item.key === 'warnings' ||
      item.label.toLowerCase().includes('blocker') ||
      item.label.toLowerCase().includes('warning')) &&
    String(item.value).trim() === '0';

  const overrideNotEvaluated = validationNotReady && isZeroCountFindingMetric;
  const overrideUnvalidatedZero = !validationNotReady && !validationVerified && isZeroCountFindingMetric && item.state === 'resolved';

  const tone: OverviewTone =
    overrideNotEvaluated || overrideUnvalidatedZero ? 'muted' : truthStateTone(item.state);
  const badgeText = overrideNotEvaluated
    ? 'Not Evaluated'
    : overrideUnvalidatedZero
      ? 'None Open'
      : truthStateLabel(item.state);

  return (
    <div className={`ef-precision-card border-l-[3px] px-4 py-4 ${toneBorderClass(tone)}`}>
      <div className="flex items-start justify-between gap-3">
        <p className="text-[12px] font-medium text-[var(--ef-text-muted)]">
          {item.label}
        </p>
        <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${toneBadgeClass(tone)}`}>
          {badgeText}
        </span>
      </div>
      <p className="ef-display ef-tabular mt-2.5 text-[22px] font-bold tracking-tight text-[var(--ef-text-primary)]">
        {item.value}
      </p>
    </div>
  );
}

function CriticalSignalCard({ signal }: { signal: CanonicalProjectOverviewSignal }) {
  const tone = signalTone(signal.severity);

  return (
    <div className={`ef-precision-card border-l-[3.5px] p-5 ${toneBorderClass(tone)}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="ef-display text-[15px] font-semibold text-[var(--ef-text-primary)]">
          {signal.title}
        </h3>
        <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize ${toneBadgeClass(tone)}`}>
          {signal.severity}
        </span>
      </div>
      <p className="mt-2.5 text-[13.5px] leading-relaxed text-[var(--ef-text-secondary)]">
        {signal.description}
      </p>
      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        <div className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] px-3.5 py-3">
          <p className="text-[11.5px] font-semibold text-[var(--ef-text-muted)]">
            Gate Impact
          </p>
          <p className="mt-1.5 text-[12.5px] text-[var(--ef-text-primary)]">
            {signal.gate_impact}
          </p>
        </div>
        <div className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] px-3.5 py-3">
          <p className="text-[11.5px] font-semibold text-[var(--ef-text-muted)]">
            Next Action
          </p>
          <p className="mt-1.5 text-[12.5px] text-[var(--ef-text-primary)]">
            {signal.next_action}
          </p>
        </div>
      </div>
    </div>
  );
}

function TruthSnapshotCard({
  title,
  rows,
}: {
  title: string;
  rows: CanonicalProjectTruthRow[];
}) {
  return (
    <section className="ef-precision-card overflow-hidden">
      <div className="border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-4 py-3">
        <h3 className="text-[12.5px] font-semibold text-[var(--ef-text-primary)]">
          {title}
        </h3>
      </div>
      <div className="divide-y divide-[var(--ef-border-subtle-a60)]">
        {rows.map((row) => {
          const tone = truthStateTone(row.state);
          return (
            <div key={row.key} className="flex items-start justify-between gap-4 px-4 py-3.5">
              <div className="min-w-0">
                <p className="text-[11.5px] font-medium text-[var(--ef-text-muted)]">
                  {row.label}
                </p>
                <p className="mt-1 text-[13px] font-medium text-[var(--ef-text-primary)]">
                  {row.value}
                </p>
                {row.ceilingPresentation && <ContractCeilingNote note={row.ceilingPresentation} />}{' '}
                {row.ceilingHold && <CeilingHoldNotice hold={row.ceilingHold} />}
              </div>
              <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${toneBadgeClass(tone)}`}>
                {truthStateLabel(row.state)}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

type OverviewActionGroup = {
  key: 'approval_blockers' | 'verification' | 'workflow';
  title: string;
  subtitle: string;
  actions: ProjectOverviewActionItem[];
};

function groupOverviewActions(actions: ProjectOverviewActionItem[]): OverviewActionGroup[] {
  const approvalBlockers = actions.filter((action) =>
    action.approval_status === 'blocked' || (action.blocked_amount ?? 0) > 0,
  );
  const verification = actions.filter((action) =>
    !approvalBlockers.some((candidate) => candidate.id === action.id)
    && (
      action.approval_status === 'needs_review'
      || (action.requires_verification_amount ?? 0) > 0
      || (action.at_risk_amount ?? 0) > 0
    ),
  );
  const workflow = actions.filter((action) =>
    !approvalBlockers.some((candidate) => candidate.id === action.id)
    && !verification.some((candidate) => candidate.id === action.id),
  );

  const groups: OverviewActionGroup[] = [
    {
      key: 'approval_blockers',
      title: 'Approval Blockers',
      subtitle: 'Actions that directly stop approval movement.',
      actions: approvalBlockers,
    },
    {
      key: 'verification',
      title: 'Needs Verification',
      subtitle: 'Actions that clear at-risk or needs-review truth.',
      actions: verification,
    },
    {
      key: 'workflow',
      title: 'Workflow Queue',
      subtitle: 'Remaining operator actions in the project queue.',
      actions: workflow,
    },
  ];

  return groups.filter((group) => group.actions.length > 0);
}

const INVOICE_APPROVAL_LABEL: Record<ProjectOverviewInvoiceItem['approval_status'], string> = {
  approved: 'Approved',
  approved_with_exceptions: 'Approved w/ Exceptions',
  needs_review: 'Needs Review',
  blocked: 'Blocked',
};

const INVOICE_APPROVAL_BADGE: Record<ProjectOverviewInvoiceItem['approval_status'], string> = {
  approved: 'border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] text-[var(--ef-success)]',
  approved_with_exceptions: 'border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] text-[var(--ef-warning)]',
  needs_review: 'border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] text-[var(--ef-warning)]',
  blocked: 'border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] text-[var(--ef-critical)]',
};

function fmtMoney(value: number | null | undefined): string {
  if (value == null) return '—';
  const hasCents = Math.abs(value - Math.round(value)) >= 0.005;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: hasCents ? 2 : 0,
  }).format(value);
}

function InvoiceApprovalTable({ invoices }: { invoices: ProjectOverviewInvoiceItem[] }) {
  if (invoices.length === 0) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[12.5px]">
        <thead>
          <tr className="border-b border-[var(--ef-border-subtle-a80)] text-[11.5px] font-semibold text-[var(--ef-text-muted)]">
            <th className="pb-2 pr-4 text-left">Invoice</th>
            <th className="pb-2 pr-4 text-left">Status</th>
            <th className="pb-2 pr-4 text-right">{PROJECT_TERM_INVOICE_BILLED_AMOUNT}</th>
            <th className="pb-2 pr-4 text-right">Supported</th>
            <th className="pb-2 pr-4 text-right">{PROJECT_TERM_AT_RISK_AMOUNT}</th>
            <th className="pb-2 pr-4 text-right">Requires Verification</th>
            <th className="pb-2 text-left">Reconciliation</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--ef-border-subtle-a50)]">
          {invoices.map((inv, i) => (
            <tr key={i} className="transition hover:bg-[var(--ef-surface-hover)]">
              <td className="ef-tabular py-2.5 pr-4 text-[12px] font-medium text-[var(--ef-text-primary)]">
                {inv.invoice_number ?? <span className="italic text-[var(--ef-text-muted)]">No number</span>}
              </td>
              <td className="py-2.5 pr-4">
                <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${INVOICE_APPROVAL_BADGE[inv.approval_status]}`}>
                  {INVOICE_APPROVAL_LABEL[inv.approval_status]}
                </span>
              </td>
              <td className="ef-tabular py-2.5 pr-4 text-right text-[var(--ef-text-primary)]">
                {fmtMoney(inv.billed_amount)}
              </td>
              <td className="ef-tabular py-2.5 pr-4 text-right text-[var(--ef-text-secondary)]">
                {fmtMoney(inv.supported_amount)}
              </td>
              <td className={`ef-tabular py-2.5 pr-4 text-right font-semibold ${
                inv.at_risk_amount != null && inv.at_risk_amount > 0
                  ? 'text-[var(--ef-warning)]'
                  : 'text-[var(--ef-success)]'
              }`}>
                {fmtMoney(inv.at_risk_amount)}
              </td>
              <td className={`ef-tabular py-2.5 pr-4 text-right font-semibold ${
                inv.requires_verification_amount != null && inv.requires_verification_amount > 0
                  ? 'text-[var(--ef-critical)]'
                  : 'text-[var(--ef-success)]'
              }`}>
                {fmtMoney(inv.requires_verification_amount)}
              </td>
              <td className="ef-tabular py-2.5 text-[11.5px] text-[var(--ef-text-muted)]">
                {invoiceReconciliationDisplay(inv)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function invoiceReconciliationDisplay(invoice: ProjectOverviewInvoiceItem): string {
  const fullySupported =
    invoice.approval_status === 'approved'
    && invoice.billed_amount != null
    && invoice.supported_amount != null
    && invoice.supported_amount >= invoice.billed_amount
    && (invoice.at_risk_amount == null || invoice.at_risk_amount <= 0)
    && (invoice.requires_verification_amount == null || invoice.requires_verification_amount <= 0);
  return fullySupported ? 'MATCH' : invoice.reconciliation_status;
}

export function approvalPanelReconciliationDisplay(model: ProjectOverviewModel): string | null {
  const rawStatus = model.validator_summary.reconciliation_overall;
  switch (rawStatus) {
    case 'MATCH':
      return 'Reconciled';
    case 'PARTIAL':
      return 'Partial';
    case 'MISSING':
    case null:
      return null;
    default:
      return rawStatus;
  }
}

function ApprovalStatusPanel({ model }: { model: ProjectOverviewModel }) {
  const readiness = model.validator_summary.validator_readiness;
  const totalBilled = model.validator_summary.total_billed;
  const totalAtRisk = model.validator_summary.total_at_risk;
  const requiresVerificationAmount = model.validator_summary.requires_verification_amount;
  const requiresVerificationCount =
    model.validator_summary.approval_blocker_count
    + model.validator_summary.warning_count
    + model.validator_summary.requires_review_count;
  const blockedAmount = model.validator_summary.blocked_amount;
  const invoices = model.validator_summary.invoice_summaries;

  const hasFinancials = totalBilled != null;
  const hasInvoices = invoices.length > 0;
  const hasPanel = readiness != null || hasFinancials || hasInvoices;
  if (!hasPanel) return null;

  const approvalLabel = approvalStatusLabelForProjectFacts({
    status: model.validator_summary.status,
    validator_status: readiness,
  });

  const approvalTone: OverviewTone =
    approvalLabel === 'Approved' ? 'success'
    : approvalLabel === 'Blocked' ? 'danger'
    : approvalLabel === 'Needs Review' ? 'warning'
    : 'muted';
  const reconciliationDisplay = approvalPanelReconciliationDisplay(model);

  const panelBorder =
    approvalTone === 'danger'
      ? 'border-[var(--ef-critical-a30)] border-l-[3.5px] border-l-[var(--ef-critical)] bg-[var(--ef-background-secondary)]'
      : approvalTone === 'warning'
        ? 'border-[var(--ef-warning-a30)] border-l-[3.5px] border-l-[var(--ef-warning)] bg-[var(--ef-background-secondary)]'
        : approvalTone === 'success'
          ? 'border-[var(--ef-success-a30)] border-l-[3.5px] border-l-[var(--ef-success)] bg-[var(--ef-background-secondary)]'
          : 'border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)]';

  return (
    <div className={`mt-5 overflow-hidden rounded-2xl border shadow-[var(--ef-rim-light),var(--ef-shadow-card)] ${panelBorder}`}>
      {/* Top strip — status + financial pills */}
      <div className="flex flex-wrap items-center gap-x-8 gap-y-3 px-5 py-4">
        {/* Status */}
        <div className="flex items-center gap-3">
          <div className={`h-2.5 w-2.5 shrink-0 rounded-full ${toneDotClass(approvalTone)}`} />
          <div>
            <p className="text-[11px] font-semibold text-[var(--ef-text-muted)]">
              Approval Gate
            </p>
            <p className={`ef-display mt-0.5 text-[18px] font-bold leading-none tracking-tight ${toneTextClass(approvalTone)}`}>
              {approvalLabel}
            </p>
          </div>
        </div>

        {/* Divider */}
        {hasFinancials ? (
          <div className="hidden h-9 w-px shrink-0 bg-[var(--ef-border-subtle-a80)] sm:block" />
        ) : null}

        {/* Financial stats */}
        {hasFinancials ? (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <div>
              <p className="text-[11px] font-medium text-[var(--ef-text-muted)]">{PROJECT_TERM_INVOICE_BILLED_AMOUNT}</p>
              <p className="ef-tabular mt-0.5 text-[14px] font-semibold text-[var(--ef-text-primary)]">{fmtMoney(totalBilled)}</p>
            </div>
            {totalAtRisk != null ? (
              <div>
                <p className="text-[11px] font-medium text-[var(--ef-text-muted)]">{PROJECT_TERM_AT_RISK_AMOUNT}</p>
                <p className={`ef-tabular mt-0.5 text-[14px] font-semibold ${totalAtRisk > 0 ? 'text-[var(--ef-warning)]' : 'text-[var(--ef-success)]'}`}>
                  {fmtMoney(totalAtRisk)}
                </p>
              </div>
            ) : null}
            {requiresVerificationAmount != null ? (
              <div>
                <p className="text-[11px] font-medium text-[var(--ef-text-muted)]">Requires Verification</p>
                <p className={`ef-tabular mt-0.5 text-[14px] font-semibold ${requiresVerificationAmount > 0 ? 'text-[var(--ef-critical)]' : 'text-[var(--ef-success)]'}`}>
                  {fmtMoney(requiresVerificationAmount)}
                </p>
              </div>
            ) : requiresVerificationCount > 0 ? (
              <div>
                <p className="text-[11px] font-medium text-[var(--ef-text-muted)]">Requires Verification</p>
                <p className="ef-tabular mt-0.5 text-[14px] font-semibold text-[var(--ef-warning)]">
                  {requiresVerificationCount} finding{requiresVerificationCount === 1 ? '' : 's'}
                </p>
              </div>
            ) : null}
            {blockedAmount != null ? (
              <div>
                <p className="text-[11px] font-medium text-[var(--ef-text-muted)]">Blocked</p>
                <p className="ef-tabular mt-0.5 text-[14px] font-semibold text-[var(--ef-critical)]">{fmtMoney(blockedAmount)}</p>
              </div>
            ) : null}
            {model.exposure.percent != null ? (
              <div>
                <p className="text-[11px] font-medium text-[var(--ef-text-muted)]">NTE Used</p>
                <p className={`ef-tabular mt-0.5 text-[14px] font-semibold ${toneTextClass(model.exposure.tone)}`}>
                  {model.exposure.percent_label}
                </p>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Reconciliation pill */}
        {reconciliationDisplay ? (
          <div className="ml-auto shrink-0">
            <span className="ef-evidence-chip">
              {reconciliationDisplay}
            </span>
          </div>
        ) : null}
      </div>

      {/* Invoice table */}
      {hasInvoices ? (
        <div className="border-t border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] px-5 pb-4 pt-3">
          <p className="mb-2.5 text-[11.5px] font-semibold text-[var(--ef-purple-accent)]">
            Invoice Approval Breakdown
          </p>
          <InvoiceApprovalTable invoices={invoices} />
        </div>
      ) : null}
    </div>
  );
}

export function ProjectOverview({
  model,
  documents = [],
  documentRelationships = [],
  transactionDatasets = [],
  transactionSummary,
  validationFindings,
  validationEvidence = [],
  executionItems = [],
  decisions = [],
  tasks = [],
  members = [],
  activityEvents = [],
  loadIssue,
  onProjectRefresh,
  validatorTab,
  governedAuthority: governedAuthorityProp,
}: ProjectOverviewProps) {
  const [activeTab, setActiveTab] = useState<ProjectTabKey>(() => readActiveTabFromLocation());
  const [askMode, setAskMode] = useState<'forgewing' | 'structured'>('forgewing');
  const [selectedDocumentIds, setSelectedDocumentIds] = useState<Set<string>>(new Set());
  const [reprocessingDocumentIds, setReprocessingDocumentIds] = useState<Set<string>>(new Set());
  const [reprocessErrors, setReprocessErrors] = useState<Record<string, string>>({});
  const [bulkReprocessing, setBulkReprocessing] = useState(false);
  const [bulkMessage, setBulkMessage] = useState<string | null>(null);
  const tableReprocessInFlightRef = useRef(false);
  const shadowMismatchQueueRef = useRef<StateProjectionShadowMismatch[]>([]);

  useEffect(() => {
    const syncWithLocation = () => {
      setActiveTab(readActiveTabFromLocation());
    };

    syncWithLocation();
    window.addEventListener('hashchange', syncWithLocation);
    window.addEventListener('popstate', syncWithLocation);
    return () => {
      window.removeEventListener('hashchange', syncWithLocation);
      window.removeEventListener('popstate', syncWithLocation);
    };
  }, []);

  const issueObjects = useMemo(() => resolveProjectIssueObjects({
    projectId: model.project.id,
    findings: validationFindings ?? [],
    evidence: validationEvidence,
    decisions,
    executionItems,
    activityEvents,
    documents,
  }, {
    onMismatch: (payload) => {
      shadowMismatchQueueRef.current.push(payload);
    },
  }), [
    activityEvents,
    decisions,
    documents,
    executionItems,
    model.project.id,
    validationEvidence,
    validationFindings,
  ]);

  useEffect(() => {
    if (shadowMismatchQueueRef.current.length === 0) return;

    const payloads = shadowMismatchQueueRef.current;
    shadowMismatchQueueRef.current = [];

    void (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (session?.access_token) {
        headers.Authorization = `Bearer ${session.access_token}`;
      }

      const response = await fetch(`/api/projects/${model.project.id}/shadow-mismatches`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payloads),
      });

      if (!response.ok) {
        throw new Error(await response.text());
      }
    })().catch((error) => {
      console.error('[ProjectOverview] failed to persist state projection shadow mismatches', error);
    });
  }, [issueObjects, model.project.id]);

  const requiredReviewDecisions = useMemo(
    () => resolveProjectIssueObjectDecisionSummary(
      issueObjects,
      tasks,
      members,
      model.project.id,
      activityEvents,
    ),
    [activityEvents, issueObjects, members, model.project.id, tasks],
  );
  // Single source of truth for "requires review" across Overview and Validator:
  // the same resolveProjectIssueObjects() result the Validator Findings panel
  // renders, filtered with the same shared lifecycle predicate.
  const requiredReviewCount = issueObjects.filter(isIssueRequiringReview).length;
  const orderedDocuments = [...documents].sort((left, right) => {
    const leftTimestamp = new Date(left.processed_at ?? left.created_at).getTime();
    const rightTimestamp = new Date(right.processed_at ?? right.created_at).getTime();
    return rightTimestamp - leftTimestamp;
  });
  const selectedOrderedDocumentIds = orderedDocuments
    .map((document) => document.id)
    .filter((documentId) => selectedDocumentIds.has(documentId));
  const selectedDocumentCount = selectedOrderedDocumentIds.length;
  const allOrderedDocumentsSelected =
    orderedDocuments.length > 0 && selectedDocumentCount === orderedDocuments.length;
  const documentReprocessInProgress = reprocessingDocumentIds.size > 0 || bulkReprocessing;

  useEffect(() => {
    setSelectedDocumentIds((previous) => {
      const visibleIds = new Set(documents.map((document) => document.id));
      const next = new Set(Array.from(previous).filter((documentId) => visibleIds.has(documentId)));
      return next.size === previous.size ? previous : next;
    });
  }, [documents]);

  const clearReprocessError = useCallback((documentId: string) => {
    setReprocessErrors((previous) => {
      if (!(documentId in previous)) return previous;
      const next = { ...previous };
      delete next[documentId];
      return next;
    });
  }, []);

  const processProjectDocument = useCallback(async (documentId: string) => {
    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (!session?.access_token) {
      throw new Error('Authentication required.');
    }

    const response = await fetch('/api/documents/process', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ documentId }),
    });

    const body = await response.json().catch(() => ({}));
    if (!response.ok || body?.success === false) {
      throw new Error(body?.message ?? body?.error ?? 'Reprocess failed.');
    }
  }, []);

  const refreshProject = useCallback(async () => {
    await onProjectRefresh?.();
  }, [onProjectRefresh]);

  const handleSelectDocument = useCallback((documentId: string, selected: boolean) => {
    setSelectedDocumentIds((previous) => {
      const next = new Set(previous);
      if (selected) {
        next.add(documentId);
      } else {
        next.delete(documentId);
      }
      return next;
    });
  }, []);

  const handleSelectAllDocuments = useCallback((selected: boolean) => {
    setSelectedDocumentIds((previous) => {
      const next = new Set(previous);
      for (const document of orderedDocuments) {
        if (selected) {
          next.add(document.id);
        } else {
          next.delete(document.id);
        }
      }
      return next;
    });
  }, [orderedDocuments]);

  const handleReprocessDocument = useCallback(async (documentId: string) => {
    if (tableReprocessInFlightRef.current || bulkReprocessing) return;
    tableReprocessInFlightRef.current = true;
    setBulkMessage(null);
    clearReprocessError(documentId);
    setReprocessingDocumentIds((previous) => new Set(previous).add(documentId));

    try {
      await processProjectDocument(documentId);
      await refreshProject();
    } catch (error) {
      setReprocessErrors((previous) => ({
        ...previous,
        [documentId]: error instanceof Error ? error.message : 'Reprocess failed.',
      }));
    } finally {
      setReprocessingDocumentIds((previous) => {
        const next = new Set(previous);
        next.delete(documentId);
        return next;
      });
      tableReprocessInFlightRef.current = false;
    }
  }, [bulkReprocessing, clearReprocessError, processProjectDocument, refreshProject]);

  const handleBulkReprocess = useCallback(async () => {
    if (
      selectedOrderedDocumentIds.length === 0 ||
      bulkReprocessing ||
      reprocessingDocumentIds.size > 0 ||
      tableReprocessInFlightRef.current
    ) {
      return;
    }

    tableReprocessInFlightRef.current = true;
    setBulkReprocessing(true);
    setBulkMessage(null);
    setReprocessErrors((previous) => {
      const next = { ...previous };
      for (const documentId of selectedOrderedDocumentIds) {
        delete next[documentId];
      }
      return next;
    });

    const failures: Array<{ documentId: string; message: string }> = [];

    for (const documentId of selectedOrderedDocumentIds) {
      setReprocessingDocumentIds((previous) => new Set(previous).add(documentId));
      try {
        await processProjectDocument(documentId);
      } catch (error) {
        failures.push({
          documentId,
          message: error instanceof Error ? error.message : 'Reprocess failed.',
        });
      } finally {
        setReprocessingDocumentIds((previous) => {
          const next = new Set(previous);
          next.delete(documentId);
          return next;
        });
      }
    }

    if (failures.length > 0) {
      setReprocessErrors((previous) => {
        const next = { ...previous };
        for (const failure of failures) {
          next[failure.documentId] = failure.message;
        }
        return next;
      });
      setBulkMessage(
        `${selectedOrderedDocumentIds.length - failures.length} reprocessed, ${failures.length} failed.`,
      );
    } else {
      setSelectedDocumentIds(new Set());
      setBulkMessage(`${selectedOrderedDocumentIds.length} document${selectedOrderedDocumentIds.length === 1 ? '' : 's'} reprocessed.`);
    }

    try {
      await refreshProject();
    } catch (error) {
      setBulkMessage(
        error instanceof Error
          ? `Reprocess finished, but refresh failed: ${error.message}`
          : 'Reprocess finished, but refresh failed.',
      );
    } finally {
      setBulkReprocessing(false);
      tableReprocessInFlightRef.current = false;
    }
  }, [bulkReprocessing, processProjectDocument, refreshProject, reprocessingDocumentIds.size, selectedOrderedDocumentIds]);

  const truthDocuments = projectOverviewTruthDocuments(documents);
  const precomputedTransactionSummary = transactionSummary ?? null;
  // A-02: re-read governed authority when a document is republished, revoked
  // or re-ranked (its processing timestamp or precedence fields change).
  const governedRevision = documents.map((document) => [document.id, document.processed_at ?? '', document.processing_status ?? '',
    document.authority_status ?? '', document.precedence_rank ?? '', document.operator_override_precedence ?? '',
    document.document_role ?? '', document.authority_revision ?? ''].join(':')).join('|')
    + JSON.stringify(documentRelationships);
  const fetchedGovernedAuthority = useGovernedProjectAuthority(
    governedAuthorityProp === undefined ? model.project.id : null,
    governedRevision,
  );
  const governedAuthority =
    governedAuthorityProp === undefined ? fetchedGovernedAuthority : governedAuthorityProp;
  const truthSections = resolveCanonicalProjectTruthSections({
    validationStatus: model.project.validation_status ?? null,
    validationSummary: model.project.validation_summary_json,
    validationFindings,
    decisions,
    documents: truthDocuments,
    documentRelationships,
    transactionDatasets,
    precomputed: precomputedTransactionSummary,
    governedAuthority,
    servingMode: governedAuthority === null ? 'legacy' : 'guarded',
  });
  const overviewBriefing = resolveCanonicalProjectOverviewBriefing({
    validationStatus: model.project.validation_status ?? null,
    validationSummary: model.project.validation_summary_json,
    validationFindings,
    decisions,
    documents: truthDocuments,
    documentRelationships,
    transactionDatasets,
    precomputed: precomputedTransactionSummary,
    requiredReviewCount,
    governedAuthority,
  });

  function switchWorkMode(tab: ProjectWorkModeKey) {
    if (typeof window === 'undefined') {
      setActiveTab(tab);
      return;
    }

    const target = PROJECT_FORGE_TABS.find((candidate) => candidate.key === tab);
    const nextUrl = new URL(window.location.href);
    nextUrl.hash = target?.href.slice(1) ?? '';
    window.history.pushState(null, '', nextUrl);
    setActiveTab(tab);
  }

  function handleTabClick(
    event: MouseEvent<HTMLAnchorElement>,
    tab: { key: ProjectTabKey; href: string },
  ) {
    if (isWorkModeTab(tab.key)) {
      event.preventDefault();
      switchWorkMode(tab.key);
      return;
    }

    setActiveTab(tab.key);
  }

  const validationNotReady = model.validator_status === 'NOT_READY';
  const validationVerified = model.validator_status === 'VALIDATED';

  return (
    <div className="min-h-full bg-[var(--ef-background-primary)] text-[var(--ef-text-primary)]">
      {loadIssue ? (
        <div className="mx-4 mt-4 rounded-xl border border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] px-4 py-3 text-[12.5px] text-[var(--ef-warning)] sm:mx-6 lg:mx-8">
          {loadIssue}
        </div>
      ) : null}

      {/* Pinned Project Context Bar */}
      <nav
        aria-label="Project surfaces"
        className="sticky top-0 z-30 border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary-a80)] px-4 backdrop-blur-xl sm:px-6 lg:px-8"
      >
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 overflow-x-auto">
            {PROJECT_FORGE_TABS.map((tab) => {
              const active = activeTab === tab.key;
              return (
                <a
                  key={tab.key}
                  href={tab.href}
                  onClick={(event) => handleTabClick(event, tab)}
                  className={`relative inline-flex items-center gap-2 whitespace-nowrap px-3 py-3 text-[13px] font-medium transition ${
                    active
                      ? 'font-semibold text-[var(--ef-text-primary)]'
                      : 'text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.key === 'documents' && documents.length > 0 ? (
                    <span className="ef-tabular rounded-full border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-1.5 py-0.5 text-[11px] text-[var(--ef-text-secondary)]">
                      {documents.length}
                    </span>
                  ) : null}
                  {tab.key === 'validator' && requiredReviewCount > 0 ? (
                    <span className="ef-tabular rounded-full border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--ef-critical)]">
                      {requiredReviewCount}
                    </span>
                  ) : null}
                  {active ? (
                    <span className="absolute inset-x-2 bottom-0 h-[2px] rounded-t bg-[var(--ef-purple-grad)]" />
                  ) : null}
                </a>
              );
            })}
            <Link
              href={`/platform/projects/${model.project.id}/resolve`}
              className="inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-3 text-[13px] font-medium text-[var(--ef-purple-accent)] transition hover:underline"
            >
              Resolve Queue →
            </Link>
          </div>

          <div className="hidden items-center gap-3 text-[12px] text-[var(--ef-text-muted)] xl:flex">
            <span className="ef-tabular">
              ID: <strong className="text-[var(--ef-text-secondary)]">{model.project_id_label}</strong>
            </span>
            <span className="h-3.5 w-px bg-[var(--ef-border-strong)]" />
            <ValidatorStatusChip
              status={model.validator_status}
              criticalCount={
                model.validator_summary.approval_blocker_count > 0
                  ? model.validator_summary.approval_blocker_count
                  : undefined
              }
              warningCount={
                model.validator_summary.warning_count + model.validator_summary.requires_review_count > 0
                  ? model.validator_summary.warning_count + model.validator_summary.requires_review_count
                  : undefined
              }
              size="sm"
            />
          </div>
        </div>
      </nav>

      <div className={`mx-auto max-w-[1440px] px-4 pb-10 sm:px-6 lg:px-8 ${activeTab === 'validator' ? 'space-y-3 py-3.5' : 'space-y-6 py-5'}`}>
        {/* Project Header: Compact 1-line context on Validator; full Executive Header on Overview/Documents/Audit */}
        {activeTab === 'validator' ? (
          <div id="project-overview" className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-baseline gap-2">
              <h1 className="ef-display truncate text-[18px] font-semibold tracking-tight text-[var(--ef-text-primary)]">
                {model.title}
              </h1>
              <span className="ef-tabular text-[12px] text-[var(--ef-text-muted)]">
                {model.project_id_label}
              </span>
            </div>
            <span className="text-[12px] text-[var(--ef-text-muted)]">
              {model.context_label}
            </span>
          </div>
        ) : (
        <section id="project-overview" className="space-y-4">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--ef-text-muted)]">
                <Link
                  href="/platform/projects"
                  className="font-medium transition hover:text-[var(--ef-text-primary)]"
                >
                  Projects
                </Link>
                <span>/</span>
                <span className="font-medium text-[var(--ef-text-secondary)]">
                  {model.context_label}
                </span>
                <span className="ef-tabular text-[11.5px] text-[var(--ef-text-muted)]">
                  · {model.project_id_label}
                </span>
              </div>

              <h1 className="ef-display mt-1.5 text-[24px] font-semibold tracking-tight text-[var(--ef-text-primary)] sm:text-[28px]">
                {model.title}
              </h1>
              <p className="mt-1 max-w-3xl text-[13.5px] leading-relaxed text-[var(--ef-text-secondary)]">
                {model.status.detail}
              </p>

              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                {model.tags.map((tag) => (
                  <ProjectTagPill key={tag.label} tag={tag} />
                ))}
                <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold ${toneBadgeClass(model.status.tone)}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${toneDotClass(model.status.tone)}`} />
                  {model.status.label}
                </span>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap gap-2" aria-label="Project review actions">
              <a
                href="#project-documents"
                onClick={(event) => handleTabClick(event, { key: 'documents', href: '#project-documents' })}
                className="inline-flex items-center rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--ef-text-primary)] transition hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface-hover)]"
              >
                Documents &amp; Facts
              </a>
              <a
                href="#project-validator"
                onClick={(event) => handleTabClick(event, { key: 'validator', href: '#project-validator' })}
                className="ef-btn-primary inline-flex items-center rounded-lg px-4 py-2 text-[12.5px]"
              >
                Validator{requiredReviewCount > 0 ? ` (${requiredReviewCount})` : ''}
              </a>
            </div>
          </div>

          <ApprovalStatusPanel model={model} />
          <ApprovalActionTimeline projectId={model.project.id} />
        </section>
        )}

        {activeTab === 'documents' ? (
          <section id="project-documents" className="space-y-8">
            <section className="space-y-4">
              <SectionHeading
                title="Document List"
                subtitle={`${documents.length} linked document${documents.length === 1 ? '' : 's'} in this project workspace`}
              />
              {orderedDocuments.length === 0 ? (
                <div className="ef-precision-card p-5 text-[13.5px] text-[var(--ef-text-muted)]">
                  {model.document_empty_state}
                </div>
              ) : (
                <div className="ef-precision-card overflow-hidden">
                  {selectedDocumentCount > 0 || bulkMessage ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] px-4 py-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <p className="text-[12.5px] font-semibold text-[var(--ef-text-primary)]">
                          {selectedDocumentCount} selected
                        </p>
                        {selectedDocumentCount > 0 ? (
                          <button
                            type="button"
                            onClick={() => setSelectedDocumentIds(new Set())}
                            disabled={bulkReprocessing}
                            className="text-[12px] font-medium text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)] disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            Clear
                          </button>
                        ) : null}
                        {bulkMessage ? (
                          <p className="text-[12px] text-[var(--ef-warning)]">
                            {bulkMessage}
                          </p>
                        ) : null}
                      </div>
                      {selectedDocumentCount > 0 ? (
                        <button
                          type="button"
                          onClick={handleBulkReprocess}
                          disabled={bulkReprocessing || reprocessingDocumentIds.size > 0}
                          className="rounded-lg border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a10)] px-3 py-1.5 text-[12px] font-semibold text-[var(--ef-purple-accent)] transition hover:bg-[var(--ef-purple-primary-a18)] disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {bulkReprocessing ? 'Reprocessing selected...' : 'Reprocess selected'}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="hidden border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-4 py-3 lg:grid lg:grid-cols-[minmax(0,0.28fr)_minmax(0,2.2fr)_minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] lg:gap-3">
                    <label className="inline-flex items-center">
                      <input
                        type="checkbox"
                        checked={allOrderedDocumentsSelected}
                        onChange={(event) => handleSelectAllDocuments(event.target.checked)}
                        aria-label="Select all documents"
                        className="h-3.5 w-3.5 rounded border-[var(--ef-border-strong)] accent-[var(--ef-purple-primary)]"
                      />
                    </label>
                    {['File Name', 'Document Type', 'Role', 'Processing Status', 'Last Processed', 'Decision Impact', 'Actions'].map((label) => (
                      <p
                        key={label}
                        className="text-[12px] font-semibold text-[var(--ef-text-muted)]"
                      >
                        {label}
                      </p>
                    ))}
                  </div>
                  <div className="divide-y divide-[var(--ef-border-subtle-a60)]">
                    {orderedDocuments.map((document) => (
                      <DocumentListRow
                        key={document.id}
                        document={document}
                        model={model}
                        selected={selectedDocumentIds.has(document.id)}
                        processing={reprocessingDocumentIds.has(document.id)}
                        reprocessDisabled={documentReprocessInProgress}
                        error={reprocessErrors[document.id] ?? null}
                        onSelect={handleSelectDocument}
                        onReprocess={handleReprocessDocument}
                      />
                    ))}
                  </div>
                </div>
              )}
            </section>

            <DocumentPrecedenceSection projectId={model.project.id} />

            <section id="project-facts" className="space-y-5">
              <SectionHeading
                title="Project Facts"
                subtitle="Resolved canonical project truth across contract, invoice, transaction, and validation layers."
              />
              <div className="space-y-5">
                {truthSections.map((section) => (
                  <TruthSheetSection key={section.key} section={section} />
                ))}
              </div>
            </section>
          </section>
        ) : activeTab === 'validator' ? (
          <section id="project-validator">
            {/* Legacy deep-link anchors: Decisions was folded into this surface. */}
            <span id="project-actions" className="sr-only" aria-hidden="true" />
            <span id="project-decisions" className="sr-only" aria-hidden="true" />
            {validatorTab ? (
              validatorTab(issueObjects)
            ) : (
              <div className="ef-precision-card p-5 text-[13.5px] text-[var(--ef-text-muted)]">
                Validator details are not available for this project yet.
              </div>
            )}
          </section>
        ) : activeTab === 'audit' ? (
          <section id="project-audit" className="space-y-4">
            <SectionHeading
              title="Project Audit & Decision Journey"
              subtitle="Newest-first chronological provenance across document processing, human overrides, validation, and workflow actions."
            />
            {model.audit.length === 0 ? (
              <div className="ef-precision-card p-5 text-[13.5px] text-[var(--ef-text-muted)]">
                {model.audit_empty_state}
              </div>
            ) : (
              <div className="ef-precision-card p-5">
                <AuditTimeline items={model.audit} />
              </div>
            )}
          </section>
        ) : (
          <>
            <section className="space-y-3.5">
              <SectionHeading
                title="Project Summary"
                subtitle="Current approval posture, billed exposure, and open review count."
              />
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {overviewBriefing.summary_items.map((item) => (
                  <SummaryStripItem
                    key={item.key}
                    item={item}
                    validationNotReady={validationNotReady}
                    validationVerified={validationVerified}
                  />
                ))}
              </div>
            </section>

            {/* Connected Authority Lineage (Strictly Authoritative Documents & Relationships) */}
            <ConnectedAuthorityLineage
              projectId={model.project.id}
              documents={documents}
              documentRelationships={documentRelationships}
              model={model}
            />

            {/* Single Unified ForgeWing Project Intelligence Surface */}
            <section id="project-ask" className="ef-fw-surface p-4 sm:p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-baseline gap-2">
                  <span className="text-[13px] font-semibold text-[var(--ef-purple-accent)]">
                    ForgeWing
                  </span>
                  <span className="text-[12px] text-[var(--ef-text-muted)]">
                    Ask about project evidence, findings, or governing terms
                  </span>
                </div>
                <div
                  role="tablist"
                  aria-label="Project intelligence mode"
                  className="inline-flex rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] p-0.5"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={askMode === 'forgewing'}
                    onClick={() => setAskMode('forgewing')}
                    className={`rounded-md px-3 py-1 text-[12px] font-medium transition ${
                      askMode === 'forgewing'
                        ? 'bg-[var(--ef-surface-elevated)] font-semibold text-[var(--ef-text-primary)] shadow-[var(--ef-rim-light)]'
                        : 'text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
                    }`}
                  >
                    ForgeWing Investigation
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={askMode === 'structured'}
                    onClick={() => setAskMode('structured')}
                    className={`rounded-md px-3 py-1 text-[12px] font-medium transition ${
                      askMode === 'structured'
                        ? 'bg-[var(--ef-surface-elevated)] font-semibold text-[var(--ef-text-primary)] shadow-[var(--ef-rim-light)]'
                        : 'text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
                    }`}
                  >
                    Structured Truth Query
                  </button>
                </div>
              </div>

              {askMode === 'forgewing' ? (
                <Suspense fallback={null}>
                  <ProjectAskBar projectId={model.project.id} />
                </Suspense>
              ) : (
                <AskProjectSection
                  projectId={model.project.id}
                  validatorStatus={model.validator_status}
                  criticalFindings={model.validator_summary.approval_blocker_count ?? 0}
                  documents={documents}
                  decisions={decisions}
                  tasks={tasks}
                />
              )}
            </section>

            <section className="space-y-4">
              <SectionHeading
                title="Critical Signals"
                subtitle="High-impact truth that changes approval flow, risk, or required operator verification."
              />
              {overviewBriefing.critical_signals.length === 0 ? (
                <div className="ef-precision-card p-5 text-[13.5px] text-[var(--ef-text-muted)]">
                  No critical signals are open right now. Canonical project truth is not surfacing an approval, support, invoice, or contract risk that needs escalation.
                </div>
              ) : (
                <div className="space-y-4">
                  {overviewBriefing.critical_signals.map((signal) => (
                    <CriticalSignalCard key={signal.key} signal={signal} />
                  ))}
                </div>
              )}
            </section>

            <section className="space-y-3.5">
              <SectionHeading
                title="Project Truth"
                subtitle="Verified contract, invoice, and transaction summary."
              />
              <div className="grid gap-4 xl:grid-cols-3">
                {overviewBriefing.snapshot_sections.map((section) => (
                  <TruthSnapshotCard key={section.key} title={section.title} rows={section.rows} />
                ))}
              </div>
              <A2EvidenceReviewPanel
                authority={governedAuthority}
                documentNames={Object.fromEntries(
                  documents.map((document) => [document.id, document.title || document.name]),
                )}
              />
            </section>

            <section id="project-required-reviews" className="space-y-4">
              <SectionHeading
                title="Required Reviews"
                subtitle={
                  requiredReviewCount > 0
                    ? `${requiredReviewCount} validator-backed review${requiredReviewCount === 1 ? '' : 's'} are open and ready for operator action.`
                    : 'No validator-backed reviews are currently open.'
                }
              />
              {requiredReviewDecisions.length === 0 ? (
                <div className="ef-precision-card p-5 text-[13.5px] text-[var(--ef-text-muted)]">
                  {requiredReviewCount > 0
                    ? 'Validator findings are open, but decision execution records are not ready yet. Open the Validator tab to confirm the current blockers and review path.'
                    : model.decision_empty_state}
                </div>
              ) : (
                <div className="space-y-4">
                  {requiredReviewDecisions.map((decision) => (
                    <ProjectDecisionExecutionCard
                      key={decision.id}
                      decision={decision}
                      onProjectRefresh={onProjectRefresh}
                    />
                  ))}
                </div>
              )}
            </section>

            {/* Destructive Project Lifecycle Actions safely isolated from first-fold viewport (Fixes F-19) */}
            <details className="ef-precision-card overflow-hidden">
              <summary className="cursor-pointer list-none px-5 py-3.5 text-[12.5px] font-semibold text-[var(--ef-text-muted)] transition hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]">
                Project Administration &amp; Lifecycle Controls (Archive / Delete)
              </summary>
              <div className="border-t border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] p-4 sm:p-5">
                <ProjectAdminControls
                  project={model.project}
                  deleteRedirectHref="/platform/projects"
                  onProjectRefresh={onProjectRefresh}
                />
              </div>
            </details>
          </>
        )}
      </div>
    </div>
  );
}
