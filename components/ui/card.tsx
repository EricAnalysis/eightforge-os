import type { HTMLAttributes } from 'react';

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={`ef-precision-card text-[var(--ef-text-primary)] ${className ?? ''}`}
      {...props}
    />
  );
}

export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`p-4 sm:p-5 ${className ?? ''}`} {...props} />;
}

export function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`p-4 pb-0 sm:p-5 sm:pb-0 ${className ?? ''}`} {...props} />;
}

export function CardTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h3
      className={`ef-display text-[15px] font-semibold tracking-tight text-[var(--ef-text-primary)] ${className ?? ''}`}
      {...props}
    />
  );
}
