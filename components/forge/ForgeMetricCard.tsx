'use client';

import type { ReactNode } from 'react';

export type ForgeMetricTone = 'critical' | 'warning' | 'success' | 'interactive' | 'neutral';

type ForgeMetricRadius = 'sm' | 'lg';
type ForgeMetricValueSize = 'md' | 'lg';
type ForgeMetricLabelWeight = 'semibold' | 'bold';
type ForgeMetricAccent = 'dot' | 'none';

function joinClasses(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

function valueToneClass(tone: ForgeMetricTone): string {
  switch (tone) {
    case 'critical':
      return 'text-[var(--ef-critical)]';
    case 'warning':
      return 'text-[var(--ef-warning)]';
    case 'success':
      return 'text-[var(--ef-success)]';
    case 'interactive':
      return 'text-[var(--ef-purple-accent)]';
    case 'neutral':
    default:
      return 'text-[var(--ef-text-primary)]';
  }
}

function accentDotClass(tone: ForgeMetricTone): string {
  switch (tone) {
    case 'critical':
      return 'bg-[var(--ef-critical)]';
    case 'warning':
      return 'bg-[var(--ef-warning)]';
    case 'success':
      return 'bg-[var(--ef-success)]';
    case 'interactive':
      return 'bg-[var(--ef-purple-primary)]';
    case 'neutral':
    default:
      return 'bg-[var(--ef-border-strong)]';
  }
}

function radiusClass(radius: ForgeMetricRadius): string {
  return radius === 'sm' ? 'rounded-xl' : 'rounded-2xl';
}

function valueSizeClass(valueSize: ForgeMetricValueSize): string {
  return valueSize === 'lg'
    ? 'ef-display ef-tabular mt-2.5 text-[26px] font-bold tracking-tight leading-tight'
    : 'ef-display ef-tabular mt-2.5 text-[22px] font-semibold tracking-tight leading-tight';
}

function labelWeightClass(labelWeight: ForgeMetricLabelWeight): string {
  return labelWeight === 'bold' ? 'font-semibold' : 'font-medium';
}

export function ForgeMetricCard(props: {
  label: string;
  value: ReactNode;
  supporting?: ReactNode;
  tone?: ForgeMetricTone;
  accent?: ForgeMetricAccent;
  radius?: ForgeMetricRadius;
  valueSize?: ForgeMetricValueSize;
  labelWeight?: ForgeMetricLabelWeight;
  className?: string;
}) {
  const {
    label,
    value,
    supporting,
    tone = 'neutral',
    accent = 'none',
    radius = 'lg',
    valueSize = 'md',
    labelWeight = 'semibold',
    className,
  } = props;

  return (
    <div
      className={joinClasses(
        radiusClass(radius),
        'border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] px-4 py-4 shadow-[var(--ef-rim-light),var(--ef-shadow-card)] transition-colors',
        className,
      )}
    >
      {accent === 'dot' ? (
        <div className="flex items-center gap-2">
          <span className={joinClasses('h-2 w-2 shrink-0 rounded-full', accentDotClass(tone))} />
          <p
            className={joinClasses(
              'text-[12px] tracking-[0.01em] text-[var(--ef-text-muted)]',
              labelWeightClass(labelWeight),
            )}
          >
            {label}
          </p>
        </div>
      ) : (
        <p
          className={joinClasses(
            'text-[12px] tracking-[0.01em] text-[var(--ef-text-muted)]',
            labelWeightClass(labelWeight),
          )}
        >
          {label}
        </p>
      )}

      <p className={joinClasses(valueSizeClass(valueSize), valueToneClass(tone))}>{value}</p>

      {supporting ? (
        <p className="mt-2 text-[12px] leading-relaxed text-[var(--ef-text-muted)]">
          {supporting}
        </p>
      ) : null}
    </div>
  );
}
