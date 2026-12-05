import type { ReactNode } from 'react';

type ForgeSurfaceStateKind = 'loading' | 'empty' | 'error';
type ForgeSurfaceStateTone = 'neutral' | 'success' | 'warning' | 'critical';

type ForgeSurfaceStateProps = {
  state: ForgeSurfaceStateKind;
  title: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  tone?: ForgeSurfaceStateTone;
  className?: string;
  children?: ReactNode;
};

const toneClass: Record<ForgeSurfaceStateTone, string> = {
  neutral:
    'border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] text-[var(--ef-text-secondary)] shadow-[var(--ef-rim-light),var(--ef-shadow-card)]',
  success:
    'border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] text-[var(--ef-text-primary)]',
  warning:
    'border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] text-[var(--ef-text-primary)]',
  critical:
    'border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] text-[var(--ef-critical)]',
};

const markerClass: Record<ForgeSurfaceStateKind, string> = {
  loading: 'border-[var(--ef-purple-primary)] border-t-transparent animate-spin',
  empty: 'border-[var(--ef-text-muted)]',
  error: 'border-[var(--ef-critical)]',
};

export function ForgeSurfaceState({
  state,
  title,
  message,
  actionLabel,
  onAction,
  tone,
  className = '',
  children,
}: ForgeSurfaceStateProps) {
  const resolvedTone = tone ?? (state === 'error' ? 'critical' : 'neutral');

  return (
    <div className={`rounded-xl border px-5 py-5 ${toneClass[resolvedTone]} ${className}`}>
      <div className="flex items-start gap-3.5">
        <div
          className={`mt-1 h-3.5 w-3.5 shrink-0 rounded-full border-2 ${markerClass[state]}`}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-semibold tracking-[0.02em] text-[var(--ef-text-primary)]">
            {title}
          </p>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-[var(--ef-text-secondary)]">
            {message}
          </p>
          {state === 'loading' ? (
            <div className="mt-3.5 space-y-2" aria-hidden="true">
              <div className="ef-skeleton h-2.5 w-2/3" />
              <div className="ef-skeleton h-2.5 w-2/5" />
            </div>
          ) : null}
          {children ? <div className="mt-3.5">{children}</div> : null}
          {actionLabel && onAction ? (
            <button
              type="button"
              onClick={onAction}
              className="mt-4 inline-flex items-center rounded-lg border border-current px-3.5 py-1.5 text-[12px] font-semibold transition-colors hover:bg-[var(--ef-surface-hover)]"
            >
              {actionLabel}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
