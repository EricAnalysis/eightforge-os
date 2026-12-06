'use client';

import { useEffect, type ReactNode } from 'react';
import Link from 'next/link';
import { ExternalLink, X } from 'lucide-react';

export type EvidencePeekDrawerProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string | null;
  badgeLabel?: string | null;
  sourceHref?: string | null;
  sourceLinkLabel?: string;
  footerLeft?: ReactNode;
  footerRight?: ReactNode;
  children: ReactNode;
};

/**
 * Slide-Over Evidence Peek Drawer
 * Lets operators inspect anchored source clauses, document relationships, or
 * transaction rollups without losing their active project or validator context.
 */
export function EvidencePeekDrawer({
  open,
  onClose,
  title,
  subtitle,
  badgeLabel,
  sourceHref,
  sourceLinkLabel = 'Open full source',
  footerLeft,
  footerRight,
  children,
}: EvidencePeekDrawerProps) {
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] flex justify-end">
      <div
        className="fixed inset-0 bg-[var(--ef-backdrop)] backdrop-blur-[3px] transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="relative z-10 m-2.5 flex w-[min(520px,calc(100vw-20px))] flex-col overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] shadow-[0_28px_72px_var(--ef-shadow-overlay)]"
      >
        <header className="flex items-start justify-between gap-3 border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] px-4 py-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-[14px] font-semibold text-[var(--ef-text-primary)]">
                {title}
              </h2>
              {badgeLabel ? (
                <span className="inline-flex items-center rounded-full border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ef-purple-accent)]">
                  {badgeLabel}
                </span>
              ) : null}
            </div>
            {subtitle ? (
              <p className="mt-0.5 truncate text-[12px] text-[var(--ef-text-muted)]">
                {subtitle}
              </p>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {sourceHref ? (
              <Link
                href={sourceHref}
                onClick={onClose}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--ef-text-primary)] transition hover:bg-[var(--ef-surface-hover)]"
              >
                <span>{sourceLinkLabel}</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </Link>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close evidence peek"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] text-[var(--ef-text-secondary)] transition hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto bg-[var(--ef-background-inset)] p-4">
          {children}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-4 py-2.5 text-[12px] text-[var(--ef-text-muted)]">
          <div>
            {footerLeft ?? (
              <span>
                Press{' '}
                <kbd className="ef-tabular rounded border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-1.5 py-0.5 text-[11px] text-[var(--ef-text-secondary)]">
                  Esc
                </kbd>{' '}
                to return to context
              </span>
            )}
          </div>
          {footerRight ? <div>{footerRight}</div> : null}
        </footer>
      </aside>
    </div>
  );
}
