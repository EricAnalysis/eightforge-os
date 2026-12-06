'use client';

import { useEffect, useMemo, useState } from 'react';
import { PanelLeftClose, Search, X } from 'lucide-react';
import { getIssueDisplayLabel } from '@/lib/issueDisplayFormatter';
import {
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
  /** Optional collapse handler for Focused mode. */
  onCollapse?: () => void;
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

/**
 * Clean, hairline-divided Finding Queue inspired by Linear's focused list density.
 * Eliminates nested cards and badge clutter while preserving full filtering,
 * resolution progress, diagnostic vs. authoritative separation, and J/K navigation.
 */
export function ValidatorFindingsPanel({
  issues,
  selectedIssueId,
  onSelect,
  emptyState,
  diagnosticRunId = null,
  onCollapse,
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
    <div className="flex h-full min-h-0 flex-col bg-[var(--ef-background-secondary)]" data-testid="validator-finding-queue">
      <div className="shrink-0 space-y-2.5 border-b border-[var(--ef-border-subtle-a80)] px-3.5 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <p className="text-[12.5px] font-semibold text-[var(--ef-text-primary)]">
              Findings
            </p>
            <span className="ef-tabular text-[11px] text-[var(--ef-text-muted)]">
              {counts.active} open · {counts.historical}/{counts.total} resolved
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <kbd
              title="Press J or K to navigate findings"
              className="ef-tabular rounded border border-[var(--ef-border-subtle-a80)] px-1.5 py-0.5 text-[10px] text-[var(--ef-text-muted)]"
            >
              J/K
            </kbd>
            {onCollapse ? (
              <button
                type="button"
                onClick={onCollapse}
                title="Collapse finding queue"
                aria-label="Collapse finding queue"
                className="hidden h-6 w-6 items-center justify-center rounded text-[var(--ef-text-muted)] transition hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)] lg:inline-flex"
              >
                <PanelLeftClose className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
        </div>

        {counts.total > 0 ? (
          <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--ef-background-inset)]">
            <div
              className="h-full rounded-full bg-[var(--ef-purple-primary)] transition-all duration-300"
              style={{ width: `${counts.progressPct}%` }}
            />
          </div>
        ) : null}

        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ef-text-muted)]" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter findings..."
            aria-label="Filter findings"
            className="w-full rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] py-1.5 pl-8 pr-7 text-[12px] text-[var(--ef-text-primary)] placeholder:text-[var(--ef-text-muted)] outline-none transition focus:border-[var(--ef-purple-primary)]"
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

        <div className="flex flex-wrap items-center gap-1 text-[11px]">
          {([
            { id: 'all', label: `All (${counts.total})` },
            { id: 'active', label: `Active (${counts.active})` },
            { id: 'historical', label: `Resolved (${counts.historical})` },
          ] as const).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setScope(item.id)}
              className={`ef-tabular rounded-md px-2 py-0.5 font-medium transition ${
                scope === item.id
                  ? 'bg-[var(--ef-purple-primary-a15)] text-[var(--ef-purple-accent)]'
                  : 'text-[var(--ef-text-muted)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]'
              }`}
            >
              {item.label}
            </button>
          ))}

          {counts.critical > 0 ? (
            <>
              <span className="mx-0.5 h-3 w-px bg-[var(--ef-border-subtle-a80)]" aria-hidden="true" />
              <button
                type="button"
                onClick={() => setSeverityFilter((prev) => (prev === 'critical' ? 'all' : 'critical'))}
                className={`ef-tabular rounded-md px-1.5 py-0.5 font-medium transition ${
                  severityFilter === 'critical'
                    ? 'bg-[var(--ef-critical-bg)] text-[var(--ef-critical)]'
                    : 'text-[var(--ef-text-muted)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]'
                }`}
              >
                Critical ({counts.critical})
              </button>
            </>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 divide-y divide-[var(--ef-border-subtle-a80)] overflow-y-auto">
        {issues.length === 0 ? (
          <div className="px-4 py-6 text-[12.5px] leading-relaxed text-[var(--ef-text-muted)]">
            {emptyState}
          </div>
        ) : filteredIssues.length === 0 ? (
          <div className="px-4 py-6 text-center text-[12.5px] text-[var(--ef-text-muted)]">
            <p>No findings match the current filter.</p>
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setScope('all');
                  setSeverityFilter('all');
                }}
                className="mt-2 text-[11.5px] font-medium text-[var(--ef-purple-accent)] underline underline-offset-2"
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

            const statusDescriptor = isDiagnostic
              ? 'Diagnostic'
              : blocksApproval
                ? 'Blocker'
                : getIssueLifecycleLabel(issue.lifecycleState);

            return (
              <button
                key={issue.issueId}
                type="button"
                onClick={() => onSelect(issue.issueId)}
                title={issue.finding.rule_id}
                className={`group relative flex w-full flex-col gap-1 border-l-[2.5px] px-3.5 py-3 text-left transition ${
                  selected
                    ? 'border-l-[var(--ef-purple-primary)] bg-[var(--ef-purple-primary-a10)]'
                    : 'border-l-transparent bg-transparent hover:bg-[var(--ef-surface-hover)]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        historical ? 'bg-[var(--ef-success)]' : severityDotClassName(issue.severity)
                      }`}
                      aria-hidden="true"
                    />
                    <p
                      className={`min-w-0 truncate text-[13px] ${
                        selected
                          ? 'font-semibold text-[var(--ef-text-primary)]'
                          : isSystemSuppressed || historical
                            ? 'font-medium text-[var(--ef-text-muted)]'
                            : 'font-medium text-[var(--ef-text-primary)]'
                      }`}
                    >
                      {display.title}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pl-4 text-[11.5px]">
                  <span className="min-w-0 truncate text-[var(--ef-text-muted)]">
                    {findingSourceContext(issue)}
                  </span>
                  <span
                    className={`shrink-0 font-medium ${
                      isDiagnostic || blocksApproval
                        ? 'text-[var(--ef-critical)]'
                        : historical
                          ? 'text-[var(--ef-success)]'
                          : issue.executionItemId
                            ? 'text-[var(--ef-purple-accent)]'
                            : 'text-[var(--ef-text-secondary)]'
                    }`}
                  >
                    {statusDescriptor}
                  </span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
