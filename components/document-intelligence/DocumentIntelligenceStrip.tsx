'use client';

import type { DocumentIntelligenceStripItem } from '@/lib/documentIntelligenceViewModel';

function valueToneClass(tone: DocumentIntelligenceStripItem['tone']): string {
  switch (tone) {
    case 'good':
      return 'text-[var(--ef-success)]';
    case 'warning':
      return 'text-[var(--ef-warning)]';
    case 'danger':
      return 'text-[var(--ef-critical)]';
    case 'accent':
      return 'text-[var(--ef-purple-accent)]';
    default:
      return 'text-[var(--ef-text-primary)]';
  }
}

export function DocumentIntelligenceStrip({
  items,
}: {
  items: DocumentIntelligenceStripItem[];
}) {
  if (items.length === 0) return null;

  return (
    <section className="overflow-hidden rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)]">
      <div className="grid divide-y divide-[var(--ef-border-subtle-a80)] sm:grid-cols-2 sm:divide-x sm:divide-y-0 xl:grid-cols-4 2xl:grid-cols-7">
        {items.map((item) => (
          <div key={item.key} className="px-4 py-3">
            <p className="text-[11px] font-medium text-[var(--ef-text-muted)]">
              {item.label}
            </p>
            <p className={`ef-tabular mt-1.5 text-[14px] font-semibold ${valueToneClass(item.tone)}`}>
              {item.value}
            </p>
            {item.detail ? (
              <p className="mt-1 text-[11.5px] leading-snug text-[var(--ef-text-muted)]">{item.detail}</p>
            ) : null}
          </div>
        ))}
      </div>
    </section>
  );
}
