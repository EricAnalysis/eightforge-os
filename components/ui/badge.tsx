import type { HTMLAttributes } from 'react';

type BadgeVariant =
  | 'default'
  | 'destructive'
  | 'secondary'
  | 'outline'
  | 'success'
  | 'info'
  | 'ai';

interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

const variantClasses: Record<BadgeVariant, string> = {
  default:
    'border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] text-[var(--ef-purple-accent)]',
  destructive:
    'border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] text-[var(--ef-critical)]',
  secondary:
    'border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] text-[var(--ef-warning)]',
  outline:
    'border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] text-[var(--ef-text-secondary)]',
  success:
    'border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] text-[var(--ef-success)]',
  info:
    'border-[var(--ef-rel-border)] bg-[var(--ef-rel-bg)] text-[var(--ef-rel-accent)]',
  ai:
    'border-dashed border-[var(--ef-fw-border)] bg-[var(--ef-purple-primary-a12)] text-[var(--ef-purple-accent)]',
};

export function Badge({ variant = 'default', className, ...props }: BadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold leading-tight tracking-[0.01em] ${variantClasses[variant]} ${className ?? ''}`}
      {...props}
    />
  );
}
