'use client';

import { useEffect, useMemo, useState } from 'react';
import { Search, ShieldAlert, X } from 'lucide-react';
import { getIssueDisplayLabel } from '@/lib/issueDisplayFormatter';
import {
  getIssueLifecycleColor,
  getIssueLifecycleLabel,
  type IssueObject,
} from '@/lib/issueObjects';
import { humanizeTruthToken } from '@/lib/truthToAction';
import { isApprovalBlocker } from '@/lib/validator/findingSemantics';

type ScopeFilter = 'all' | 'active' | 'historical';
type SeverityFilter = 'all' | 'critical' | 'high_medium';

type ValidatorFindingsPanelProps = {
  issues: readonly IssueObject[];
  selectedIssueId: string | null;
  onSelect: (issueId: string) => void;
  emptyState: string;
  /** Run ID of a failed/stalled latest attempt so diagnostic findings are visibly distinguished. */
  diagnosticRunId?: string | null;
};

function isHistoricalIssue(issue: IssueObject): boolean {
  const status = String(issue.finding.status ?? '');
  return (
    issue.lifecycleState === 'resolved'
    || status === 'resolved'
    || status === 'suppressed'
    || status === 'muted'
  );
}

function pillClassName(lifecycle: IssueObject['lifecycleState'], isSystemSuppressed: boolean): string {
  if (isSystemSuppressed) {
    return 'border-dashed border-[var(--ef-border-strong)] bg-transparent text-[var(--ef-text-muted)]';
  }
  switch (getIssueLifecycleColor(lifecycle)) {
    case 'critical':
    case 'danger':
      return 'border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] text-[var(--ef-critical)]';
    case 'warning':
      return 'border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] text-[var(--ef-warning)]';
    case 'success':
      return 'border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] text-[var(--ef-success)]';
    case 'info':
      return 'border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] text-[var(--ef-purple-accent)]';
    case 'muted':
    default:
      return 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] text-[var(--ef-text-secondary)]';
  }
}

function severityDotClassName(severity: IssueObject['severity']): string {
  switch (severity) {
    case 'critical':
      return 'bg-[var(--ef-critical)]';
    case 'high':
    case 'medium':
      return 'bg-[var(--ef-warning)]';
    case 'low':
    default:
      return 'bg-[var(--ef-text-muted)]';
  }
}

function findingSourceContext(issue: IssueObject): string {
  const documentLabel = issue.evidenceTargets.find((target) => target.sourceName)?.sourceName;
  const subjectLabel = humanizeTruthToken(issue.finding.subject_type);
  return documentLabel ? `${subjectLabel} · ${documentLabel}` : subjectLabel;
}

export function ValidatorFindingsPanel({
  issues,
  selectedIssueId,
  onSelect,
  emptyState,
  diagnosticRunId = null,
}: ValidatorFindingsPanelProps) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<ScopeFilter>('all');
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all');

  const counts = useMemo(() => {
    let active = 0;
    let historical = 0;
    let critical = 0;
    let elevated = 0;

    for (const issue of issues) {
      if (isHistoricalIssue(issue)) {
        historical += 1;
      } else {
        active += 1;
      }
      if (issue.severity === 'critical') critical += 1;
      else if (issue.severity === 'high' || issue.severity === 'medium') elevated += 1;
    }

    return {
      total: issues.length,
      active,
      historical,
      critical,
      elevated,
      progressPct: issues.length > 0 ? Math.round((historical / issues.length) * 100) : 0,
    };
  }, [issues]);

  const filteredIssues = useMemo(() => {
    const q = query.trim().toLowerCase();
    return issues.filter((issue) => {
      const historical = isHistoricalIssue(issue);
      if (scope === 'active' && historical) return false;
      if (scope === 'historical' && !historical) return false;
      if (severityFilter === 'critical' && issue.severity !== 'critical') return false;
      if (
        severityFilter === 'high_medium'
        && issue.severity !== 'high'
        && issue.severity !== 'medium'
      ) return false;

      if (!q) return true;
      const display = getIssueDisplayLabel(issue.issueType, issue.title);
      const haystack = [
        display.title,
        issue.title,
        issue.finding.rule_id,
        issue.finding.subject_type,
        issue.finding.blocked_reason,
        ...issue.evidenceTargets.map((target) => target.sourceName),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [issues, query, scope, severityFilter]);

  // Keyboard-first J / K navigation across the visible queue
  useEffect(() => {
    if (filteredIssues.length === 0) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement
        && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key !== 'j' && key !== 'k') return;
      event.preventDefault();
      const currentIdx = filteredIssues.findIndex((item) => item.issueId === selectedIssueId);
      const nextIdx =
        key === 'j'
          ? Math.min(filteredIssues.length - 1, currentIdx < 0 ? 0 : currentIdx + 1)
          : Math.max(0, currentIdx < 0 ? 0 : currentIdx - 1);
      const next = filteredIssues[nextIdx];
      if (next) onSelect(next.issueId);
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [filteredIssues, selectedIssueId, onSelect]);

  const hasActiveFilters = query.trim().length > 0 || scope !== 'all' || severityFilter !== 'all';

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="validator-finding-queue">
      <div className="shrink-0 space-y-2.5 border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-3.5 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <p className="truncate text-[13px] font-semibold text-[var(--ef-text-primary)]">
              Finding Queue
            </p>
            <span className="ef-tabular rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--ef-text-secondary)]">
              {counts.active} active
            </span>
          </div>
          <kbd
            title="Press J or K to move through findings"
            className="ef-tabular shrink-0 rounded border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-1.5 py-0.5 text-[10px] text-[var(--ef-text-muted)]"
          >
            J / K
          </kbd>
        </div>

        {/* Resolution progress bar */}
        {counts.total > 0 ? (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-[var(--ef-text-muted)]">
              <span>Resolution progress</span>
              <span className="ef-tabular font-medium text-[var(--ef-text-secondary)]">
                {counts.historical} of {counts.total} resolved
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--ef-background-inset)]">
              <div
                className="h-full rounded-full bg-[var(--ef-purple-primary)] transition-all duration-300"
                style={{ width: `${counts.progressPct}%` }}
              />
            </div>
          </div>
        ) : null}

        {/* Inline search */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ef-text-muted)]" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter findings or documents..."
            aria-label="Filter findings"
            className="w-full rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] py-1.5 pl-8 pr-7 text-[12px] text-[var(--ef-text-primary)] placeholder:text-[var(--ef-text-muted)] outline-none transition focus:border-[var(--ef-purple-primary)]"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear filter"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>

        {/* Compact scope & severity filter strip */}
        <div className="flex flex-wrap items-center gap-1">
          {([
            { id: 'all', label: `All (${counts.total})` },
            { id: 'active', label: `Active (${counts.active})` },
            { id: 'historical', label: `Resolved (${counts.historical})` },
          ] as const).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setScope(item.id)}
              className={`ef-tabular rounded-md border px-2 py-0.5 text-[10.5px] font-semibold transition ${
                scope === item.id
                  ? 'border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a15)] text-[var(--ef-purple-accent)]'
                  : 'border-transparent bg-transparent text-[var(--ef-text-muted)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]'
              }`}
            >
              {item.label}
            </button>
          ))}

          <span className="mx-0.5 h-3 w-px bg-[var(--ef-border-subtle-a80)]" aria-hidden="true" />

          {([
            { id: 'all', label: 'Any' },
            { id: 'critical', label: `Crit${counts.critical > 0 ? ` (${counts.critical})` : ''}` },
            { id: 'high_medium', label: `Warn${counts.elevated > 0 ? ` (${counts.elevated})` : ''}` },
          ] as const).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSeverityFilter(item.id)}
              className={`ef-tabular rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold transition ${
                severityFilter === item.id
                  ? 'border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] text-[var(--ef-text-primary)]'
                  : 'border-transparent bg-transparent text-[var(--ef-text-muted)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2.5">
        {issues.length === 0 ? (
          <div className="rounded-xl border border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] px-4 py-5 text-[12.5px] text-[var(--ef-text-primary)]">
            {emptyState}
          </div>
        ) : filteredIssues.length === 0 ? (
          <div className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] px-4 py-5 text-center text-[12.5px] text-[var(--ef-text-muted)]">
            <p>No findings match the current filter.</p>
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setScope('all');
                  setSeverityFilter('all');
                }}
                className="mt-2 text-[11.5px] font-semibold text-[var(--ef-purple-accent)] underline underline-offset-2"
              >
                Reset filters
              </button>
            ) : null}
          </div>
        ) : (
          filteredIssues.map((issue) => {
            const display = getIssueDisplayLabel(issue.issueType, issue.title);
            const selected = issue.issueId === selectedIssueId;
            const findingStatus = String(issue.finding.status ?? '');
            const isSystemSuppressed =
              findingStatus === 'suppressed' || findingStatus === 'muted';
            const historical = isHistoricalIssue(issue);
            const isDiagnostic = Boolean(diagnosticRunId && issue.finding.run_id === diagnosticRunId);
            const blocksApproval = !historical && !isDiagnostic && isApprovalBlocker(issue.finding);

            return (
              <button
                key={issue.issueId}
                type="button"
                onClick={() => onSelect(issue.issueId)}
                title={issue.finding.rule_id}
                className={`w-full rounded-xl border border-l-[3px] px-3 py-2.5 text-left transition ${
                  selected
                    ? 'border-[var(--ef-purple-border)] border-l-[var(--ef-purple-primary)] bg-[var(--ef-purple-primary-a12)] shadow-[var(--ef-rim-light)]'
                    : isSystemSuppressed || historical
                      ? 'border-dashed border-[var(--ef-border-subtle-a80)] border-l-transparent bg-[var(--ef-background-inset)] hover:border-[var(--ef-border-strong)]'
                      : 'border-[var(--ef-border-subtle-a80)] border-l-transparent bg-[var(--ef-background-secondary)] hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface-hover)]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`mt-0.5 h-2 w-2 shrink-0 rounded-full ${
                        historical ? 'bg-[var(--ef-success)]' : severityDotClassName(issue.severity)
                      }`}
                      aria-hidden="true"
                    />
                    <p
                      className={`min-w-0 truncate text-[12.5px] font-semibold ${
                        isSystemSuppressed || historical
                          ? 'text-[var(--ef-text-muted)]'
                          : 'text-[var(--ef-text-primary)]'
                      }`}
                    >
                      {display.title}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${pillClassName(issue.lifecycleState, isSystemSuppressed)}`}
                  >
                    {getIssueLifecycleLabel(issue.lifecycleState)}
                  </span>
                </div>

                <p className="mt-1 truncate pl-4 text-[11.5px] text-[var(--ef-text-muted)]">
                  {findingSourceContext(issue)}
                </p>

                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-4">
                  {isDiagnostic ? (
                    <span className="inline-flex items-center gap-1 rounded border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-[0.08em] text-[var(--ef-critical)]">
                      Diagnostic attempt
                    </span>
                  ) : blocksApproval ? (
                    <span className="inline-flex items-center gap-1 rounded border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--ef-critical)]">
                      <ShieldAlert className="h-2.5 w-2.5" />
                      Blocks approval
                    </span>
                  ) : historical ? (
                    <span className="inline-flex items-center rounded border border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--ef-success)]">
                      Historical
                    </span>
                  ) : null}

                  {issue.executionItemId ? (
                    <span className="rounded border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a10)] px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--ef-purple-accent)]">
                      Execution ready
                    </span>
                  ) : issue.decisionId ? (
                    <span className="rounded border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--ef-text-secondary)]">
                      Decision linked
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
