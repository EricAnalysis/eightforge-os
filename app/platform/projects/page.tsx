'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState, FormEvent } from 'react';
import { ArrowRight, FolderPlus, Search, X } from 'lucide-react';
import { supabase } from '@/lib/supabaseClient';
import { useCurrentOrg } from '@/lib/useCurrentOrg';
import { ForgeSurfaceState } from '@/components/forge/ForgeSurfaceState';

type ProjectRow = {
  id: string;
  name: string;
  code: string | null;
  status: string;
  created_at: string;
};

const STATUS_STYLES: Record<string, string> = {
  active:
    'border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] text-[var(--ef-success)]',
  inactive:
    'border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] text-[var(--ef-warning)]',
  draft:
    'border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] text-[var(--ef-text-secondary)]',
  archived:
    'border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] text-[var(--ef-text-muted)]',
  paused:
    'border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] text-[var(--ef-warning)]',
};

function NewProjectModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (project: ProjectRow) => void;
}) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleNameChange = (val: string) => {
    setName(val);
    if (!code) {
      const derived = val.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      setCode(derived);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError('Project name is required.');
      return;
    }
    if (!code.trim()) {
      setError('Project code is required.');
      return;
    }
    setSubmitting(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session?.access_token
            ? { Authorization: `Bearer ${session.access_token}` }
            : {}),
        },
        body: JSON.stringify({ name: name.trim(), code: code.trim() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body?.error ?? `Failed (${res.status})`);
        return;
      }
      onCreated(body.project as ProjectRow);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unexpected error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center bg-[var(--ef-backdrop)] px-4 backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-label="Create new project"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ef-precision-card w-full max-w-md p-6 shadow-[0_28px_72px_var(--ef-shadow-overlay)]">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h3 className="ef-display text-[16px] font-bold text-[var(--ef-text-primary)]">
              Create New Project
            </h3>
            <p className="mt-0.5 text-[12px] text-[var(--ef-text-muted)]">
              Establish a dedicated workspace for governing contracts, invoices, and validation.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ef-text-muted)] hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-[12px] font-semibold text-[var(--ef-text-secondary)]">
              Project Name <span className="text-[var(--ef-critical)]">*</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder="e.g. Williamson County Debris Recovery"
              className="block w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-inset)] px-3.5 py-2 text-[13px] text-[var(--ef-text-primary)] placeholder:text-[var(--ef-text-muted)] outline-none focus:border-[var(--ef-purple-primary)]"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] font-semibold text-[var(--ef-text-secondary)]">
              Project Code <span className="text-[var(--ef-critical)]">*</span>{' '}
              <span className="font-normal text-[var(--ef-text-muted)]">(max 12 chars)</span>
            </label>
            <input
              type="text"
              value={code}
              onChange={(e) =>
                setCode(
                  e.target.value
                    .toUpperCase()
                    .replace(/[^A-Z0-9\-_]/g, '')
                    .slice(0, 12),
                )
              }
              placeholder="e.g. WCD-2026"
              className="ef-tabular block w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-inset)] px-3.5 py-2 text-[13px] text-[var(--ef-text-primary)] placeholder:text-[var(--ef-text-muted)] outline-none focus:border-[var(--ef-purple-primary)]"
            />
          </div>
          {error ? (
            <p className="rounded-lg border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-3 py-2 text-[12px] text-[var(--ef-critical)]">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--ef-text-secondary)] transition hover:bg-[var(--ef-surface-hover)] hover:text-[var(--ef-text-primary)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="ef-btn-primary rounded-lg px-4 py-2 text-[12.5px] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? 'Creating…' : 'Create Project'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function ProjectsPage() {
  const { organization, loading: orgLoading } = useCurrentOrg();
  const organizationId = organization?.id ?? null;
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (orgLoading || !organizationId) return;
    const load = async () => {
      setProjectsLoading(true);
      setError(null);
      const { data, error: fetchError } = await supabase
        .from('projects')
        .select('id, name, code, status, created_at')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false });
      if (fetchError) {
        setError('Failed to load projects.');
      } else {
        setProjects((data ?? []) as ProjectRow[]);
      }
      setProjectsLoading(false);
    };
    load();
  }, [organizationId, orgLoading]);

  const loading = orgLoading || projectsLoading;

  const visibleProjects = useMemo(() => {
    const base = showArchived
      ? projects
      : projects.filter((project) => project.status !== 'archived');
    const q = search.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (project) =>
        project.name.toLowerCase().includes(q) ||
        (project.code ?? '').toLowerCase().includes(q) ||
        project.status.toLowerCase().includes(q),
    );
  }, [projects, showArchived, search]);

  return (
    <div className="mx-auto max-w-[1440px] space-y-6 px-4 py-6 pb-12 sm:px-6 lg:px-8">
      <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[12px] font-semibold text-[var(--ef-purple-accent)]">
            Operations · Project Workspaces
          </p>
          <h1 className="ef-display mt-1 text-[26px] font-bold tracking-tight text-[var(--ef-text-primary)]">
            Projects Directory
          </h1>
          <p className="mt-1 text-[13.5px] text-[var(--ef-text-secondary)]">
            Group governing contracts, invoices, transaction datasets, validation findings, and decisions into isolated project truth workspaces.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowArchived((value) => !value)}
            className="rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--ef-text-primary)] transition hover:bg-[var(--ef-surface-hover)]"
          >
            {showArchived ? 'Hide Archived' : 'Show Archived'}
          </button>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="ef-btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[12.5px]"
          >
            <FolderPlus className="h-4 w-4" />
            <span>New Project</span>
          </button>
        </div>
      </section>

      {loading ? (
        <div className="ef-precision-card space-y-3 p-5">
          <div className="ef-skeleton h-9 w-72 max-w-full" />
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="ef-skeleton h-12 w-full" />
          ))}
        </div>
      ) : null}

      {!loading && error ? (
        <ForgeSurfaceState
          state="error"
          title="Unable to Load Projects"
          message={error}
          actionLabel="Reload"
          onAction={() => window.location.reload()}
        />
      ) : null}

      {!loading && !error && projects.length === 0 ? (
        <ForgeSurfaceState
          state="empty"
          title="No Projects Yet"
          message="Create your first project to organize governing contracts, billing invoices, spreadsheet rollups, and operator decisions."
          actionLabel="Create First Project"
          onAction={() => setModalOpen(true)}
        />
      ) : null}

      {!loading && !error && projects.length > 0 ? (
        <div className="ef-precision-card overflow-hidden">
          <div className="flex flex-col gap-3 border-b border-[var(--ef-border-subtle-a80)] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <label className="relative w-full max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ef-text-muted)]" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter projects by name or code..."
                className="w-full rounded-lg border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] py-2 pl-9 pr-3 text-[13px] text-[var(--ef-text-primary)] placeholder:text-[var(--ef-text-muted)] outline-none focus:border-[var(--ef-purple-primary)]"
              />
            </label>
            <p className="text-[12px] text-[var(--ef-text-muted)]">
              Showing <strong className="text-[var(--ef-text-primary)]">{visibleProjects.length}</strong> of{' '}
              {projects.length} projects
            </p>
          </div>

          {visibleProjects.length === 0 ? (
            <div className="p-8 text-center text-[13px] text-[var(--ef-text-muted)]">
              No projects match your current filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] text-[12px] font-semibold text-[var(--ef-text-muted)]">
                  <tr>
                    <th className="px-4 py-3">Code</th>
                    <th className="px-4 py-3">Project Name</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Created</th>
                    <th className="px-4 py-3 text-right">Workspace</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--ef-border-subtle-a60)]">
                  {visibleProjects.map((project) => (
                    <tr
                      key={project.id}
                      className="transition hover:bg-[var(--ef-surface-hover)]"
                    >
                      <td className="px-4 py-3.5">
                        <span className="ef-tabular inline-flex rounded-md border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-surface-elevated)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--ef-text-secondary)]">
                          {project.code || '—'}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <Link
                          href={`/platform/projects/${project.id}`}
                          className="font-semibold text-[var(--ef-text-primary)] transition hover:text-[var(--ef-purple-accent)]"
                        >
                          {project.name}
                        </Link>
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold capitalize ${
                            STATUS_STYLES[project.status] ?? STATUS_STYLES.draft
                          }`}
                        >
                          {project.status}
                        </span>
                      </td>
                      <td className="ef-tabular px-4 py-3.5 text-[12.5px] text-[var(--ef-text-muted)]">
                        {new Date(project.created_at).toLocaleDateString('en-US', {
                          year: 'numeric',
                          month: 'short',
                          day: 'numeric',
                        })}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <Link
                          href={`/platform/projects/${project.id}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a10)] px-3 py-1.5 text-[12px] font-semibold text-[var(--ef-purple-accent)] transition hover:bg-[var(--ef-purple-primary-a18)]"
                        >
                          <span>Open</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {modalOpen ? (
        <NewProjectModal
          onClose={() => setModalOpen(false)}
          onCreated={(created) => {
            setProjects((prev) => [created, ...prev]);
            setModalOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}
