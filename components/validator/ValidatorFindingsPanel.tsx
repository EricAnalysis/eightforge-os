'use client';

import { useEffect } from 'react';
import { getIssueDisplayLabel } from '@/lib/issueDisplayFormatter';
import { getIssueLifecycleColor, getIssueLifecycleLabel, type IssueObject } from '@/lib/issueObjects';
import { humanizeTruthToken } from '@/lib/truthToAction';

type ValidatorFindingsPanelProps = {
  issues: readonly IssueObject[];
  selectedIssueId: string | null;
  onSelect: (issueId: string) => void;
  emptyState: string;
};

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
}: ValidatorFindingsPanelProps) {
  // Keyboard-first J / K navigation across findings
  useEffect(() => {
    if (issues.length === 0) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key !== 'j' && key !== 'k') return;
      event.preventDefault();
      const currentIdx = issues.findIndex((item) => item.issueId === selectedIssueId);
      const nextIdx =
        key === 'j'
          ? Math.min(issues.length - 1, currentIdx < 0 ? 0 : currentIdx + 1)
          : Math.max(0, currentIdx < 0 ? 0 : currentIdx - 1);
      const next = issues[nextIdx];
      if (next) onSelect(next.issueId);
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [issues, selectedIssueId, onSelect]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[13px] font-semibold text-[var(--ef-text-primary)]">
            Validation Findings
          </p>
          <kbd className="ef-tabular rounded border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-1.5 py-0.5 text-[10.5px] text-[var(--ef-text-muted)]">
            J / K
          </kbd>
        </div>
        <p className="mt-1 text-[12px] text-[var(--ef-text-muted)]">
          Prioritized by gate impact. Select a finding to inspect evidence and act.
        </p>
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
        {issues.length === 0 ? (
          <div className="rounded-xl border border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] px-4 py-5 text-[13px] text-[var(--ef-text-primary)]">
            {emptyState}
          </div>
        ) : (
          issues.map((issue) => {
            const display = getIssueDisplayLabel(issue.issueType, issue.title);
            const selected = issue.issueId === selectedIssueId;
            const findingStatus = String(issue.finding.status ?? '');
            const isSystemSuppressed =
              findingStatus === 'suppressed' || findingStatus === 'muted';

            return (
              <button
                key={issue.issueId}
                type="button"
                onClick={() => onSelect(issue.issueId)}
                className={`w-full rounded-xl border border-l-[3px] px-3.5 py-3 text-left transition ${
                  selected
                    ? 'border-[var(--ef-purple-border)] border-l-[var(--ef-purple-primary)] bg-[var(--ef-purple-primary-a12)] shadow-[var(--ef-rim-light)]'
                    : isSystemSuppressed
                      ? 'border-dashed border-[var(--ef-border-subtle-a80)] border-l-transparent bg-[var(--ef-background-inset)] hover:border-[var(--ef-border-strong)]'
                      : 'border-[var(--ef-border-subtle-a80)] border-l-transparent bg-[var(--ef-background-secondary)] hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface-hover)]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <p
                    className={`min-w-0 truncate text-[13px] font-semibold ${
                      isSystemSuppressed
                        ? 'text-[var(--ef-text-muted)]'
                        : 'text-[var(--ef-text-primary)]'
                    }`}
                  >
                    {display.title}
                  </p>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${pillClassName(issue.lifecycleState, isSystemSuppressed)}`}
                  >
                    {getIssueLifecycleLabel(issue.lifecycleState)}
                  </span>
                </div>
                <p className="mt-1.5 text-[12px] text-[var(--ef-text-muted)]">
                  {findingSourceContext(issue)}
                </p>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
