'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Activity,
  Bell,
  ChevronDown,
  ChevronRight,
  Compass,
  FileText,
  FolderKanban,
  Gavel,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Upload,
  Workflow,
  X,
} from 'lucide-react';
import { EightForgeLogo } from '@/components/ui/EightForgeLogo';
import { useUiPreferences } from '@/components/platform/UiPreferencesContext';

type PlatformTopNavProps = {
  workspaceName: string;
  onSignOut: () => void;
};

type PlatformSideRailProps = {
  workspaceName: string;
  onSignOut: () => void;
};

type NavKey =
  | 'command'
  | 'portfolio'
  | 'projects'
  | 'decisions'
  | 'actions'
  | 'intelligence'
  | 'documents'
  | 'workflows'
  | 'signals'
  | 'audit'
  | 'settings';

type SideNavItem = {
  href: string;
  label: string;
  key: NavKey;
  icon: React.ComponentType<{ className?: string }>;
  aiAccent?: boolean;
  platformOwnerOnly?: boolean;
};

type SideNavGroup = {
  label: string;
  items: SideNavItem[];
};

const SIDE_NAV_GROUPS: SideNavGroup[] = [
  {
    label: 'Executive',
    items: [
      { href: '/platform', label: 'Command Center', key: 'command', icon: LayoutDashboard },
      { href: '/platform/portfolio', label: 'Portfolio', key: 'portfolio', icon: Compass },
    ],
  },
  {
    label: 'Operations',
    items: [
      { href: '/platform/projects', label: 'Projects', key: 'projects', icon: FolderKanban },
      { href: '/platform/decisions', label: 'Decision Queue', key: 'decisions', icon: Gavel },
      { href: '/platform/documents', label: 'Documents', key: 'documents', icon: FileText },
    ],
  },
  {
    label: 'ForgeWing & Platform',
    items: [
      { href: '/platform/reviews', label: 'Intelligence', key: 'intelligence', icon: Sparkles, aiAccent: true },
      { href: '/platform/workflows', label: 'Workflows & FDE', key: 'workflows', icon: Workflow, aiAccent: true },
      {
        href: '/platform/workflows/improvement-signals',
        label: 'Eng. Signals',
        key: 'signals',
        icon: Activity,
        platformOwnerOnly: true,
      },
      { href: '/platform/agents', label: 'Audit History', key: 'audit', icon: History },
      { href: '/platform/settings', label: 'Settings', key: 'settings', icon: Settings },
    ],
  },
];

function normalizeWorkspaceName(workspaceName: string): string {
  const trimmed = workspaceName.trim();
  return trimmed.length > 0 ? trimmed : 'Operational Workspace';
}

export function getActiveSideNavKey(pathname: string): NavKey | null {
  if (pathname === '/platform' || pathname === '/platform/dashboard') return 'command';
  if (pathname.startsWith('/platform/portfolio')) return 'portfolio';
  if (pathname.startsWith('/platform/projects') || pathname.startsWith('/platform/workspace')) return 'projects';
  if (pathname.startsWith('/platform/decisions')) return 'decisions';
  if (pathname.startsWith('/platform/documents')) return 'documents';
  if (pathname.startsWith('/platform/workflows/improvement-signals')) return 'signals';
  if (pathname.startsWith('/platform/workflows')) return 'workflows';
  if (pathname.startsWith('/platform/agents')) return 'audit';
  if (pathname.startsWith('/platform/settings')) return 'settings';
  if (
    pathname.startsWith('/platform/reviews') ||
    pathname.startsWith('/platform/issues') ||
    pathname.startsWith('/platform/rules')
  ) {
    return 'intelligence';
  }
  return null;
}

function getRouteContextLabel(pathname: string): { section: string; page: string } {
  if (pathname === '/platform' || pathname === '/platform/dashboard') {
    return { section: 'Executive', page: 'Command Center' };
  }
  if (pathname.startsWith('/platform/portfolio')) {
    return { section: 'Executive', page: 'Portfolio Risk & Exposure' };
  }
  if (pathname.startsWith('/platform/projects/') && pathname.endsWith('/resolve')) {
    return { section: 'Project', page: 'Resolution Workspace' };
  }
  if (pathname.startsWith('/platform/projects/')) {
    return { section: 'Projects', page: 'Project Operational Workspace' };
  }
  if (pathname === '/platform/projects') {
    return { section: 'Operations', page: 'Projects Directory' };
  }
  if (pathname.startsWith('/platform/decisions/')) {
    return { section: 'Decisions', page: 'Decision Detail' };
  }
  if (pathname.startsWith('/platform/decisions')) {
    return { section: 'Operations', page: 'Decision Queue' };
  }
  if (pathname.startsWith('/platform/documents/')) {
    return { section: 'Documents', page: 'Document Intelligence' };
  }
  if (pathname.startsWith('/platform/documents')) {
    return { section: 'Operations', page: 'Document Corpus' };
  }
  if (pathname.startsWith('/platform/workflows/improvement-signals')) {
    return { section: 'ForgeWing', page: 'Engineering Improvement Signals' };
  }
  if (pathname.startsWith('/platform/workflows/assessment')) {
    return { section: 'ForgeWing FDE', page: 'Workflow Assessment' };
  }
  if (pathname.startsWith('/platform/workflows/fde-plans')) {
    return { section: 'ForgeWing FDE', page: 'FDE Plan & Evidence Waivers' };
  }
  if (pathname.startsWith('/platform/workflows')) {
    return { section: 'ForgeWing', page: 'Workflows & Discovery' };
  }
  if (pathname.startsWith('/platform/reviews')) {
    return { section: 'ForgeWing', page: 'Operational Intelligence' };
  }
  if (pathname.startsWith('/platform/issues')) {
    return { section: 'Intelligence', page: 'Signals & Issues' };
  }
  if (pathname.startsWith('/platform/agents')) {
    return { section: 'Audit', page: 'Activity & Provenance History' };
  }
  if (pathname.startsWith('/platform/settings')) {
    return { section: 'Platform', page: 'Workspace Settings' };
  }
  return { section: 'EightForge', page: 'Operational Intelligence' };
}

function initialsFromWorkspace(workspaceName: string): string {
  return normalizeWorkspaceName(workspaceName)
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

export function PlatformTopNav({ workspaceName, onSignOut }: PlatformTopNavProps) {
  const pathname = usePathname();
  const normalizedWorkspace = normalizeWorkspaceName(workspaceName);
  const {
    theme,
    setTheme,
    density,
    setDensity,
    setMobileNavOpen,
    setCommandPaletteOpen,
    isMac,
  } = useUiPreferences();

  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    function handleOutsideClick(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const context = getRouteContextLabel(pathname);

  return (
    <header className="fixed inset-x-0 top-0 z-50 h-14 border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary-a80)] backdrop-blur-xl">
      <div className="flex h-full items-center justify-between gap-3 px-3.5 sm:px-5">
        {/* Left: Mobile Drawer Button + Brand (Mobile) + Contextual Breadcrumb */}
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            aria-label="Open navigation menu"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] text-[var(--ef-text-primary)] transition hover:bg-[var(--ef-surface-hover)] lg:hidden"
          >
            <Menu className="h-4 w-4" />
          </button>

          <Link href="/platform" className="flex shrink-0 items-center gap-2.5 lg:hidden">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)]">
              <EightForgeLogo size={18} />
            </span>
            <span className="ef-display text-[14px] font-bold tracking-tight text-[var(--ef-text-primary)]">
              EightForge
            </span>
          </Link>

          <nav
            aria-label="Current location"
            className="hidden min-w-0 items-center gap-2 text-[13px] lg:flex"
          >
            <Link
              href="/platform"
              className="text-[var(--ef-text-muted)] transition hover:text-[var(--ef-text-primary)]"
            >
              {context.section}
            </Link>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--ef-text-ghost)]" />
            <span className="truncate font-semibold text-[var(--ef-text-primary)]">
              {context.page}
            </span>
          </nav>
        </div>

        {/* Right: Focused Global Controls (Command Palette + Upload + Signals + Workspace/Preferences Menu) */}
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            aria-label="Open Command Palette or Ask ForgeWing"
            className="inline-flex h-8.5 items-center justify-between gap-3 rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] px-2.5 text-[12.5px] text-[var(--ef-text-muted)] transition hover:border-[var(--ef-border-strong)] hover:text-[var(--ef-text-secondary)] sm:min-w-[220px] xl:min-w-[260px]"
          >
            <span className="flex items-center gap-2">
              <Search className="h-3.5 w-3.5 text-[var(--ef-purple-primary)]" />
              <span className="hidden sm:inline">Jump or ask ForgeWing…</span>
            </span>
            <kbd className="ef-tabular hidden rounded border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-1.5 py-0.5 text-[10.5px] text-[var(--ef-text-secondary)] sm:inline">
              {isMac ? '⌘K' : 'Ctrl+K'}
            </kbd>
          </button>

          <Link
            href="/platform/documents"
            className="ef-btn-primary hidden h-8.5 items-center gap-1.5 rounded-lg px-3 text-[12px] sm:inline-flex"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Upload</span>
          </Link>

          <Link
            href="/platform/issues"
            aria-label="Signals and issues"
            title="Signals & Issues"
            className="inline-flex h-8.5 w-8.5 items-center justify-center rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] text-[var(--ef-text-secondary)] transition hover:border-[var(--ef-purple-border)] hover:text-[var(--ef-text-primary)]"
          >
            <Bell className="h-4 w-4" />
          </Link>

          {/* Consolidated Appearance, Density & Account Menu */}
          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              aria-label="Workspace preferences and account menu"
              title="Appearance, density, and account"
              className="inline-flex h-8.5 items-center gap-2 rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-2 text-[12px] font-medium text-[var(--ef-text-primary)] transition hover:border-[var(--ef-border-strong)] hover:bg-[var(--ef-surface-hover)]"
            >
              <span className="flex h-5.5 w-5.5 items-center justify-center rounded-md bg-[var(--ef-purple-grad)] text-[10px] font-bold text-white">
                {initialsFromWorkspace(normalizedWorkspace) || 'EF'}
              </span>
              <span className="hidden max-w-[120px] truncate text-[12px] text-[var(--ef-text-secondary)] xl:inline">
                {normalizedWorkspace}
              </span>
              <ChevronDown className={`h-3.5 w-3.5 text-[var(--ef-text-muted)] transition-transform ${menuOpen ? 'rotate-180' : ''}`} />
            </button>

            {menuOpen ? (
              <div
                role="menu"
                aria-label="Workspace preferences and account"
                className="absolute right-0 top-11 z-[70] w-68 rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] p-3 shadow-[0_24px_64px_var(--ef-shadow-overlay)]"
              >
                <div className="border-b border-[var(--ef-border-subtle-a80)] pb-2.5">
                  <p className="truncate text-[13px] font-semibold text-[var(--ef-text-primary)]">
                    {normalizedWorkspace}
                  </p>
                  <p className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-[var(--ef-text-muted)]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--ef-success)]" />
                    Active Workspace
                  </p>
                </div>

                {/* Appearance */}
                <div className="mt-3 space-y-1.5">
                  <p className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--ef-text-muted)]">
                    {theme === 'dark' ? <Moon className="h-3 w-3" /> : <Sun className="h-3 w-3" />}
                    Appearance
                  </p>
                  <div
                    role="group"
                    aria-label="Color theme"
                    className="grid grid-cols-2 gap-1 rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] p-0.5"
                  >
                    <button
                      type="button"
                      onClick={() => setTheme('dark')}
                      aria-pressed={theme === 'dark'}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 text-[11.5px] font-medium transition ${
                        theme === 'dark'
                          ? 'bg-[var(--ef-surface-elevated)] font-semibold text-[var(--ef-text-primary)] shadow-[var(--ef-rim-light)]'
                          : 'text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
                      }`}
                    >
                      <Moon className="h-3 w-3" />
                      Dark
                    </button>
                    <button
                      type="button"
                      onClick={() => setTheme('light')}
                      aria-pressed={theme === 'light'}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 text-[11.5px] font-medium transition ${
                        theme === 'light'
                          ? 'bg-[var(--ef-surface-elevated)] font-semibold text-[var(--ef-text-primary)] shadow-[var(--ef-rim-light)]'
                          : 'text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
                      }`}
                    >
                      <Sun className="h-3 w-3" />
                      Light
                    </button>
                  </div>
                </div>

                {/* Density */}
                <div className="mt-3 space-y-1.5">
                  <p className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--ef-text-muted)]">
                    <SlidersHorizontal className="h-3 w-3" />
                    Workspace Density
                  </p>
                  <div
                    role="group"
                    aria-label="Workspace density"
                    className="grid grid-cols-2 gap-1 rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] p-0.5"
                  >
                    <button
                      type="button"
                      onClick={() => setDensity('comfortable')}
                      aria-pressed={density === 'comfortable'}
                      className={`rounded-md py-1.5 text-[11.5px] font-medium transition ${
                        density === 'comfortable'
                          ? 'bg-[var(--ef-surface-elevated)] font-semibold text-[var(--ef-text-primary)] shadow-[var(--ef-rim-light)]'
                          : 'text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
                      }`}
                    >
                      Comfort
                    </button>
                    <button
                      type="button"
                      onClick={() => setDensity('compact')}
                      aria-pressed={density === 'compact'}
                      className={`rounded-md py-1.5 text-[11.5px] font-medium transition ${
                        density === 'compact'
                          ? 'bg-[var(--ef-surface-elevated)] font-semibold text-[var(--ef-text-primary)] shadow-[var(--ef-rim-light)]'
                          : 'text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]'
                      }`}
                    >
                      Compact
                    </button>
                  </div>
                </div>

                <div className="mt-3 space-y-0.5 border-t border-[var(--ef-border-subtle-a80)] pt-2.5">
                  <Link
                    href="/platform/settings"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[12.5px] font-medium text-[var(--ef-text-secondary)] transition hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]"
                  >
                    <Settings className="h-3.5 w-3.5 text-[var(--ef-text-muted)]" />
                    Workspace Settings
                  </Link>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onSignOut();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[12.5px] font-medium text-[var(--ef-text-secondary)] transition hover:bg-[var(--ef-critical-bg)] hover:text-[var(--ef-critical)]"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    Sign out
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </header>
  );
}

function RailNavContent({
  workspaceName,
  onSignOut,
  collapsed,
  onNavigate,
  showCollapseToggle,
  onToggleCollapse,
}: {
  workspaceName: string;
  onSignOut: () => void;
  collapsed: boolean;
  onNavigate?: () => void;
  showCollapseToggle?: boolean;
  onToggleCollapse?: () => void;
}) {
  const pathname = usePathname();
  const activeKey = getActiveSideNavKey(pathname);
  const normalizedWorkspace = normalizeWorkspaceName(workspaceName);
  const { isPlatformOwner } = useUiPreferences();

  const visibleGroups = SIDE_NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => !item.platformOwnerOnly || isPlatformOwner),
  })).filter((group) => group.items.length > 0);

  return (
    <div className="flex h-full flex-col px-2.5 py-3">
      {/* Brand Lockup */}
      <div className="mb-2 flex items-center justify-between gap-2 px-1.5 pb-2">
        <Link
          href="/platform"
          onClick={onNavigate}
          className="flex min-w-0 items-center gap-2.5"
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] shadow-[var(--ef-rim-light)]">
            <EightForgeLogo size={18} />
          </span>
          {!collapsed ? (
            <span className="ef-display truncate text-[15px] font-bold tracking-tight text-[var(--ef-text-primary)]">
              EightForge
            </span>
          ) : null}
        </Link>

        {showCollapseToggle && onToggleCollapse ? (
          <button
            type="button"
            onClick={onToggleCollapse}
            title={collapsed ? 'Expand sidebar ([)' : 'Collapse sidebar ([)'}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ef-text-muted)] transition hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]"
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        ) : null}
      </div>

      {/* Grouped Navigation */}
      <nav aria-label="Primary navigation" className="flex-1 space-y-4 overflow-y-auto py-1">
        {visibleGroups.map((group) => (
          <div key={group.label}>
            {!collapsed ? (
              <p className="px-2.5 pb-1.5 text-[11px] font-semibold tracking-[0.04em] text-[var(--ef-text-muted)]">
                {group.label}
              </p>
            ) : (
              <div className="mx-2 my-1.5 h-px bg-[var(--ef-border-subtle)]" />
            )}

            <div className="space-y-0.5">
              {group.items.map((item) => {
                const active = activeKey === item.key;
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={onNavigate}
                    title={collapsed ? item.label : undefined}
                    className={`group flex items-center gap-2.5 rounded-lg border px-2.5 py-2 text-[13px] font-medium transition ${
                      collapsed ? 'justify-center px-0' : ''
                    } ${
                      active
                        ? 'border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] font-semibold text-[var(--ef-text-primary)] shadow-[var(--ef-rim-light)]'
                        : 'border-transparent text-[var(--ef-text-secondary)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]'
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 transition ${
                        active
                          ? 'text-[var(--ef-purple-primary)]'
                          : item.aiAccent
                            ? 'text-[var(--ef-purple-accent)] opacity-80 group-hover:opacity-100'
                            : 'text-[var(--ef-text-muted)] group-hover:text-[var(--ef-text-primary)]'
                      }`}
                    />
                    {!collapsed ? <span className="truncate">{item.label}</span> : null}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Workspace Footer */}
      <div className="mt-auto border-t border-[var(--ef-border-subtle-a80)] pt-3">
        <Link
          href="/platform/settings"
          onClick={onNavigate}
          title={collapsed ? `${normalizedWorkspace} · Settings` : undefined}
          className={`flex items-center gap-2.5 rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-secondary)] p-2 shadow-[var(--ef-rim-light)] transition hover:border-[var(--ef-purple-border)] ${
            collapsed ? 'justify-center' : ''
          }`}
        >
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--ef-purple-grad)] text-[11px] font-bold text-white">
            {initialsFromWorkspace(normalizedWorkspace) || 'EF'}
          </div>
          {!collapsed ? (
            <div className="min-w-0 flex-1">
              <p className="truncate text-[12.5px] font-semibold text-[var(--ef-text-primary)]">
                {normalizedWorkspace}
              </p>
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--ef-text-muted)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--ef-success)]" />
                <span className="truncate">Active Workspace</span>
              </div>
            </div>
          ) : null}
        </Link>
        {!collapsed ? (
          <button
            type="button"
            onClick={onSignOut}
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-transparent px-2.5 py-1.5 text-[12px] font-medium text-[var(--ef-text-muted)] transition hover:border-[var(--ef-border-subtle-a80)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)] lg:hidden"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign out</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function PlatformSideRail({ workspaceName, onSignOut }: PlatformSideRailProps) {
  const { railCollapsed, toggleRail } = useUiPreferences();

  return (
    <aside
      className={`hidden shrink-0 border-r border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-rail)] transition-[width] duration-200 ease-out lg:flex ${
        railCollapsed ? 'w-[62px]' : 'w-[228px]'
      }`}
    >
      <div className="sticky top-14 h-[calc(100vh-3.5rem)] w-full">
        <RailNavContent
          workspaceName={workspaceName}
          onSignOut={onSignOut}
          collapsed={railCollapsed}
          showCollapseToggle
          onToggleCollapse={toggleRail}
        />
      </div>
    </aside>
  );
}

export function PlatformMobileNavDrawer({ workspaceName, onSignOut }: PlatformSideRailProps) {
  const { mobileNavOpen, setMobileNavOpen, theme, setTheme, density, setDensity } =
    useUiPreferences();

  if (!mobileNavOpen) return null;

  return (
    <div className="fixed inset-0 z-[75] flex lg:hidden">
      <div
        className="fixed inset-0 bg-[var(--ef-backdrop)] backdrop-blur-[3px]"
        onClick={() => setMobileNavOpen(false)}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Mobile navigation"
        className="relative z-10 flex h-full w-[280px] max-w-[85vw] flex-col border-r border-[var(--ef-border-strong)] bg-[var(--ef-background-rail)] shadow-[0_24px_64px_var(--ef-shadow-overlay)]"
      >
        <div className="flex items-center justify-between border-b border-[var(--ef-border-subtle-a80)] px-4 py-3">
          <span className="text-[12px] font-semibold text-[var(--ef-text-muted)]">
            Navigation
          </span>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation menu"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--ef-border-subtle-a80)] text-[var(--ef-text-secondary)] hover:bg-[var(--ef-surface-hover)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          <RailNavContent
            workspaceName={workspaceName}
            onSignOut={() => {
              setMobileNavOpen(false);
              onSignOut();
            }}
            collapsed={false}
            onNavigate={() => setMobileNavOpen(false)}
          />
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-3 py-2.5">
          <button
            type="button"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            className="flex-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--ef-text-primary)]"
          >
            {theme === 'dark' ? 'Light Mode' : 'Dark Mode'}
          </button>
          <button
            type="button"
            onClick={() => setDensity(density === 'comfortable' ? 'compact' : 'comfortable')}
            className="flex-1 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--ef-text-primary)]"
          >
            {density === 'comfortable' ? 'Compact' : 'Comfort'}
          </button>
        </div>
      </aside>
    </div>
  );
}
