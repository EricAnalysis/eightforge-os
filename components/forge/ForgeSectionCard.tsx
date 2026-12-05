'use client';

import type { ElementType, ReactNode } from 'react';

type ForgeSectionSurface =
  | 'primary'
  | 'secondary'
  | 'elevated'
  | 'critical'
  | 'warning'
  | 'intelligence'
  | 'forgewing';
type ForgeSectionRadius = 'sm' | 'lg' | 'xl';
type ForgeSectionPadding = 'none' | 'sm' | 'md' | 'lg';

function joinClasses(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

function surfaceClass(surface: ForgeSectionSurface): string {
  switch (surface) {
    case 'secondary':
      return 'border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] shadow-[var(--ef-rim-light),var(--ef-shadow-card)]';
    case 'elevated':
      return 'border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] shadow-[var(--ef-rim-light),var(--ef-shadow-card)]';
    case 'critical':
      return 'border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)]';
    case 'warning':
      return 'border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)]';
    case 'intelligence':
      return 'ef-intel-hero';
    case 'forgewing':
      return 'ef-fw-surface';
    case 'primary':
    default:
      return 'border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] shadow-[var(--ef-rim-light),var(--ef-shadow-card)]';
  }
}

function radiusClass(radius: ForgeSectionRadius): string {
  switch (radius) {
    case 'sm':
      return 'rounded-xl';
    case 'xl':
      return 'rounded-2xl';
    case 'lg':
    default:
      return 'rounded-[13px]';
  }
}

function paddingClass(padding: ForgeSectionPadding): string {
  switch (padding) {
    case 'none':
      return '';
    case 'sm':
      return 'p-3.5';
    case 'lg':
      return 'p-5 sm:p-6';
    case 'md':
    default:
      return 'p-4 sm:p-5';
  }
}

export function ForgeSectionCard(props: {
  as?: ElementType;
  children: ReactNode;
  surface?: ForgeSectionSurface;
  radius?: ForgeSectionRadius;
  padding?: ForgeSectionPadding;
  dashed?: boolean;
  className?: string;
}) {
  const {
    as: Component = 'section',
    children,
    surface = 'primary',
    radius = 'lg',
    padding = 'md',
    dashed = false,
    className,
  } = props;

  return (
    <Component
      className={joinClasses(
        surface === 'intelligence' || surface === 'forgewing' ? '' : 'border',
        dashed && 'border-dashed',
        surfaceClass(surface),
        radiusClass(radius),
        paddingClass(padding),
        className,
      )}
    >
      {children}
    </Component>
  );
}
