'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  ArrowRight,
  Compass,
  FileText,
  FolderKanban,
  Gavel,
  History,
  LayoutDashboard,
  Moon,
  PanelLeft,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Workflow,
  X,
} from 'lucide-react';
import { detectAskScope, scopeLabel } from '@/lib/ask/globalCommand';
import { useAskDispatch } from '@/lib/ask/useAskDispatch';
import { AskEightForgeResponsePanel } from '@/components/platform/AskEightForgeResponsePanel';
import { useUiPreferences } from '@/components/platform/UiPreferencesContext';

type PaletteItem = {
  id: string;
  group: 'Navigation' | 'Intelligence & Workflows' | 'Workspace Controls';
  label: string;
  hint: string;
  keywords: string;
  href?: string;
  action?: () => void;
  icon: React.ReactNode;
};

export function CommandPalette() {
  const router = useRouter();
  const pathname = usePathname();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    theme,
    toggleTheme,
    density,
    toggleDensity,
    toggleRail,
    isMac,
    isPlatformOwner,
  } = useUiPreferences();

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const { contract, submit, dismiss } = useAskDispatch(pathname);

  const detectedScope = useMemo(
    () => detectAskScope(pathname, query),
    [pathname, query],
  );

  const items = useMemo<PaletteItem[]>(
    () => [
      {
        id: 'nav-command',
        group: 'Navigation',
        label: 'Command Center',
        hint: '/platform',
        keywords: 'home dashboard command center overview executive',
        href: '/platform',
        icon: <LayoutDashboard className="h-4 w-4" />,
      },
      {
        id: 'nav-portfolio',
        group: 'Navigation',
        label: 'Portfolio Risk & Exposure',
        hint: '/platform/portfolio',
        keywords: 'portfolio vendors risk exposure rollup',
        href: '/platform/portfolio',
        icon: <Compass className="h-4 w-4" />,
      },
      {
        id: 'nav-projects',
        group: 'Navigation',
        label: 'Projects Directory',
        hint: '/platform/projects',
        keywords: 'projects workspace contracts truth',
        href: '/platform/projects',
        icon: <FolderKanban className="h-4 w-4" />,
      },
      {
        id: 'nav-decisions',
        group: 'Navigation',
        label: 'Decision Queue',
        hint: '/platform/decisions',
        keywords: 'decisions approvals blockers actions queue',
        href: '/platform/decisions',
        icon: <Gavel className="h-4 w-4" />,
      },
      {
        id: 'nav-documents',
        group: 'Navigation',
        label: 'Document Intelligence Corpus',
        hint: '/platform/documents',
        keywords: 'documents pdf invoice contract upload spreadsheet',
        href: '/platform/documents',
        icon: <FileText className="h-4 w-4" />,
      },
      {
        id: 'nav-reviews',
        group: 'Intelligence & Workflows',
        label: 'ForgeWing Intelligence & Reviews',
        hint: '/platform/reviews',
        keywords: 'intelligence forgewing reviews signals',
        href: '/platform/reviews',
        icon: <Sparkles className="h-4 w-4" />,
      },
      {
        id: 'nav-workflows',
        group: 'Intelligence & Workflows',
        label: 'Workflow Discovery & FDE Assessment',
        hint: '/platform/workflows',
        keywords: 'workflows fde assessment intake discovery',
        href: '/platform/workflows',
        icon: <Workflow className="h-4 w-4" />,
      },
      ...(isPlatformOwner
        ? [
            {
              id: 'nav-signals',
              group: 'Intelligence & Workflows' as const,
              label: 'Engineering Improvement Signals',
              hint: '/platform/workflows/improvement-signals',
              keywords: 'engineering improvement signals triage repository plan',
              href: '/platform/workflows/improvement-signals',
              icon: <Sparkles className="h-4 w-4" />,
            },
          ]
        : []),
      {
        id: 'nav-audit',
        group: 'Intelligence & Workflows',
        label: 'Operational Audit History',
        hint: '/platform/agents',
        keywords: 'audit history agents timeline provenance',
        href: '/platform/agents',
        icon: <History className="h-4 w-4" />,
      },
      {
        id: 'nav-settings',
        group: 'Navigation',
        label: 'Organization & Workspace Settings',
        hint: '/platform/settings',
        keywords: 'settings preferences profile organization',
        href: '/platform/settings',
        icon: <Settings className="h-4 w-4" />,
      },
      {
        id: 'ctrl-theme',
        group: 'Workspace Controls',
        label: theme === 'dark' ? 'Switch to Precision Light Theme' : 'Switch to Signature Dark Theme',
        hint: theme === 'dark' ? 'Light' : 'Dark',
        keywords: 'theme dark light polarity appearance',
        action: () => toggleTheme(),
        icon: theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />,
      },
      {
        id: 'ctrl-density',
        group: 'Workspace Controls',
        label: density === 'comfortable' ? 'Switch to Compact Analytical Density' : 'Switch to Comfortable Density',
        hint: density === 'comfortable' ? 'Compact' : 'Comfort',
        keywords: 'density compact comfortable spacing table rows',
        action: () => toggleDensity(),
        icon: <SlidersHorizontal className="h-4 w-4" />,
      },
      {
        id: 'ctrl-rail',
        group: 'Workspace Controls',
        label: 'Toggle Navigation Sidebar',
        hint: '[',
        keywords: 'sidebar rail collapse expand navigation',
        action: () => toggleRail(),
        icon: <PanelLeft className="h-4 w-4" />,
      },
    ],
    [theme, toggleTheme, density, toggleDensity, toggleRail, isPlatformOwner],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.hint.toLowerCase().includes(q) ||
        item.keywords.includes(q),
    );
  }, [items, query]);

  useEffect(() => {
    if (commandPaletteOpen) {
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    } else {
      setQuery('');
      dismiss();
    }
  }, [commandPaletteOpen, dismiss]);

  if (!commandPaletteOpen) return null;

  const trimmedQuery = query.trim();

  function runItem(item: PaletteItem) {
    if (item.href) {
      setCommandPaletteOpen(false);
      router.push(item.href);
      return;
    }
    if (item.action) {
      item.action();
      setCommandPaletteOpen(false);
    }
  }

  function handleAskSubmit() {
    if (!trimmedQuery) return;
    submit(trimmedQuery);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    const totalCount = filtered.length + (trimmedQuery ? 1 : 0);
    if (event.key === 'ArrowDown' && totalCount > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % totalCount);
    } else if (event.key === 'ArrowUp' && totalCount > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + totalCount) % totalCount);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (trimmedQuery && (filtered.length === 0 || activeIndex === 0)) {
        handleAskSubmit();
        return;
      }
      const itemIndex = trimmedQuery ? activeIndex - 1 : activeIndex;
      const item = filtered[itemIndex];
      if (item) runItem(item);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setCommandPaletteOpen(false);
    }
  }

  const grouped = (['Navigation', 'Intelligence & Workflows', 'Workspace Controls'] as const)
    .map((group) => ({
      group,
      entries: filtered.filter((item) => item.group === group),
    }))
    .filter((section) => section.entries.length > 0);

  let runningIndex = trimmedQuery ? 1 : 0;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center bg-[var(--ef-backdrop)] px-4 pt-[10vh] backdrop-blur-[4px]"
      role="dialog"
      aria-modal="true"
      aria-label="EightForge Command Palette and ForgeWing Search"
      onClick={(event) => {
        if (event.target === event.currentTarget) setCommandPaletteOpen(false);
      }}
    >
      <div className="w-full max-w-[640px] overflow-hidden rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] shadow-[0_28px_72px_var(--ef-shadow-overlay)]">
        <div className="flex items-center gap-3 border-b border-[var(--ef-border-subtle-a80)] px-4 py-3.5">
          <Search className="h-4 w-4 shrink-0 text-[var(--ef-purple-primary)]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Jump to a surface, toggle theme, or ask ForgeWing..."
            className="flex-1 bg-transparent text-[14px] text-[var(--ef-text-primary)] outline-none placeholder:text-[var(--ef-text-muted)]"
          />
          <span className="hidden rounded-full border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--ef-purple-accent)] sm:inline-flex">
            {scopeLabel(detectedScope)}
          </span>
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(false)}
            aria-label="Close command palette"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--ef-text-muted)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[420px] overflow-y-auto p-2.5">
          {trimmedQuery ? (
            <button
              type="button"
              onClick={handleAskSubmit}
              className={`mb-2 flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
                activeIndex === 0
                  ? 'border-[var(--ef-fw-border)] bg-[var(--ef-purple-primary-a12)] text-[var(--ef-text-primary)]'
                  : 'border-dashed border-[var(--ef-fw-border)] bg-[var(--ef-surface-elevated)] text-[var(--ef-text-secondary)] hover:bg-[var(--ef-purple-primary-a12)]'
              }`}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Sparkles className="h-4 w-4 shrink-0 text-[var(--ef-purple-accent)]" />
                <span className="truncate text-[13px] font-medium">
                  Ask ForgeWing ({scopeLabel(detectedScope)}): &ldquo;{trimmedQuery}&rdquo;
                </span>
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-semibold text-[var(--ef-purple-accent)]">
                Investigate <ArrowRight className="h-3.5 w-3.5" />
              </span>
            </button>
          ) : null}

          {contract ? (
            <div className="mb-3">
              <AskEightForgeResponsePanel contract={contract} onDismiss={dismiss} />
            </div>
          ) : null}

          {grouped.map((section) => (
            <div key={section.group} className="mb-2 last:mb-0">
              <p className="px-2.5 py-1.5 text-[11px] font-semibold tracking-[0.04em] text-[var(--ef-text-muted)]">
                {section.group}
              </p>
              <div className="space-y-0.5">
                {section.entries.map((item) => {
                  const idx = runningIndex;
                  runningIndex += 1;
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => runItem(item)}
                      onMouseEnter={() => setActiveIndex(idx)}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-[13px] transition ${
                        isActive
                          ? 'bg-[var(--ef-purple-primary-a12)] text-[var(--ef-text-primary)]'
                          : 'text-[var(--ef-text-secondary)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span className={isActive ? 'text-[var(--ef-purple-accent)]' : 'text-[var(--ef-text-muted)]'}>
                          {item.icon}
                        </span>
                        <span className="truncate font-medium">{item.label}</span>
                      </span>
                      <span className="ef-tabular shrink-0 text-[11.5px] text-[var(--ef-text-muted)]">
                        {item.hint}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-4 py-2.5 text-[11.5px] text-[var(--ef-text-muted)]">
          <div className="flex items-center gap-3">
            <span>↑↓ Navigate</span>
            <span>↵ Open / Ask</span>
            <span>Esc Close</span>
          </div>
          <span className="ef-tabular">
            Shortcut: {isMac ? '⌘K' : 'Ctrl+K'} · Sidebar: [
          </span>
        </div>
      </div>
    </div>
  );
}
