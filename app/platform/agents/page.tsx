'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { RefreshCw, Search } from 'lucide-react';
import { supabase } from '@/lib/supabaseClient';
import { useCurrentOrg } from '@/lib/useCurrentOrg';

interface ActivityEvent {
  id: string;
  project_id: string | null;
  entity_type: string;
  entity_id: string;
  event_type: string;
  old_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
  changed_by: string | null;
  created_at: string;
  actor:
    | { id: string; display_name: string | null }
    | { id: string; display_name: string | null }[]
    | null;
}

function humanizeToken(value: string): string {
  return value
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function timeAgo(iso: string): string {
  const now = Date.now();
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return '';
  const seconds = Math.max(0, Math.floor((now - ts) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return `${Math.floor(seconds / 604800)}w ago`;
}

function formatAbsoluteTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function dateGroupLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Earlier';
  const today = new Date();
  if (
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  ) {
    return 'Today';
  }
  return date.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function getEventTone(eventType: string, newValue: Record<string, unknown> | null) {
  const statusVal = typeof newValue?.status === 'string' ? newValue.status.toLowerCase() : '';
  if (statusVal === 'failed' || eventType.includes('failed')) {
    return {
      dot: 'bg-[var(--ef-critical)]',
      badge: 'border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] text-[var(--ef-critical)]',
    };
  }
  if (eventType === 'validation_run_completed' || statusVal === 'resolved' || statusVal === 'complete') {
    return {
      dot: 'bg-[var(--ef-success)]',
      badge: 'border-[var(--ef-success-a30)] bg-[var(--ef-success-bg)] text-[var(--ef-success)]',
    };
  }
  if (
    eventType === 'override_applied' ||
    eventType === 'assignment_changed' ||
    eventType === 'due_date_changed' ||
    eventType === 'validation_finding_generated'
  ) {
    return {
      dot: 'bg-[var(--ef-warning)]',
      badge: 'border-[var(--ef-warning-a30)] bg-[var(--ef-warning-bg)] text-[var(--ef-warning)]',
    };
  }
  if (eventType === 'document_relationship_created') {
    return {
      dot: 'bg-[var(--ef-rel-accent)]',
      badge: 'border-[var(--ef-rel-border)] bg-[var(--ef-rel-bg)] text-[var(--ef-rel-accent)]',
    };
  }
  return {
    dot: 'bg-[var(--ef-purple-primary)]',
    badge: 'border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a12)] text-[var(--ef-purple-accent)]',
  };
}

function getEventLabel(eventType: string): string {
  switch (eventType) {
    case 'created':
      return 'Created';
    case 'status_changed':
      return 'Status Changed';
    case 'assignment_changed':
      return 'Assignment Changed';
    case 'due_date_changed':
      return 'Due Date Changed';
    case 'validation_run_requested':
      return 'Validation Requested';
    case 'validation_run_completed':
      return 'Validation Completed';
    case 'validation_finding_generated':
      return 'Finding Generated';
    case 'override_applied':
      return 'Operator Override Applied';
    case 'document_relationship_created':
      return 'Relationship Linked';
    default:
      return humanizeToken(eventType);
  }
}

function getEntityLabel(entityType: string): string {
  switch (entityType) {
    case 'decision':
      return 'Decision';
    case 'workflow_task':
      return 'Workflow Task';
    case 'project':
      return 'Project';
    case 'document':
      return 'Document';
    case 'document_relationship':
      return 'Document Relationship';
    case 'project_validation_run':
      return 'Validation Run';
    case 'project_validation_finding':
      return 'Validation Finding';
    default:
      return humanizeToken(entityType);
  }
}

function getEntityLink(event: ActivityEvent): string | null {
  switch (event.entity_type) {
    case 'decision':
      return `/platform/decisions/${event.entity_id}`;
    case 'workflow_task':
      return `/platform/workflows/${event.entity_id}`;
    case 'project':
      return `/platform/projects/${event.entity_id}`;
    case 'document':
      return `/platform/documents/${event.entity_id}`;
    case 'project_validation_run':
    case 'project_validation_finding':
      return event.project_id ? `/platform/projects/${event.project_id}#project-validator` : null;
    case 'document_relationship':
      return event.project_id ? `/platform/projects/${event.project_id}#project-documents` : null;
    default:
      return event.project_id ? `/platform/projects/${event.project_id}` : null;
  }
}

function formatChangeDetail(event: ActivityEvent): string {
  const { event_type, old_value, new_value, entity_type } = event;
  const str = (obj: Record<string, unknown> | null, key: string) =>
    obj && typeof obj[key] === 'string' && String(obj[key]).trim().length > 0
      ? String(obj[key]).trim()
      : null;

  if (event_type === 'created') {
    const title = str(new_value, 'title') ?? str(new_value, 'name');
    return title ? `${getEntityLabel(entity_type)} created: ${title}` : `New ${getEntityLabel(entity_type).toLowerCase()} created`;
  }

  if (event_type === 'status_changed') {
    const oldStatus = str(old_value, 'status');
    const newStatus = str(new_value, 'status');
    const reason = str(new_value, 'reason');
    if (oldStatus && newStatus) {
      return reason
        ? `Status transitioned from ${oldStatus} → ${newStatus} (${reason})`
        : `Status transitioned from ${oldStatus} → ${newStatus}`;
    }
    if (newStatus) return `Status recorded as ${newStatus}`;
    return 'Status updated';
  }

  if (event_type === 'assignment_changed') {
    const assignee = str(new_value, 'assigned_to');
    return assignee ? `Assigned to ${assignee}` : 'Assignment updated';
  }

  if (event_type === 'due_date_changed') {
    const oldDue = str(old_value, 'due_date') ?? str(old_value, 'due_at');
    const newDue = str(new_value, 'due_date') ?? str(new_value, 'due_at');
    if (oldDue && newDue) return `Due date updated: ${oldDue} → ${newDue}`;
    return 'Due date updated';
  }

  if (event_type === 'validation_run_completed') {
    const status = str(new_value, 'status');
    const critical = typeof new_value?.critical_count === 'number' ? new_value.critical_count : null;
    const warnings = typeof new_value?.warning_count === 'number' ? new_value.warning_count : null;
    const parts = [
      status ? `Outcome: ${status}` : null,
      critical != null ? `${critical} critical` : null,
      warnings != null ? `${warnings} warning${warnings === 1 ? '' : 's'}` : null,
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(' · ') : 'Validation run completed';
  }

  if (event_type === 'validation_run_requested') {
    const source = str(new_value, 'trigger_source') ?? str(new_value, 'triggered_by');
    return source ? `Validation requested (${humanizeToken(source)})` : 'Validation run requested';
  }

  if (event_type === 'validation_finding_generated') {
    const ruleId = str(new_value, 'rule_id');
    const severity = str(new_value, 'severity');
    const parts = [
      severity ? humanizeToken(severity) : null,
      ruleId ? `rule ${ruleId}` : null,
    ].filter(Boolean);
    return parts.length > 0 ? `Validation finding recorded (${parts.join(' · ')})` : 'Validation finding recorded';
  }

  if (event_type === 'override_applied') {
    const field = str(new_value, 'field') ?? str(new_value, 'field_key');
    const reason = str(new_value, 'reason') ?? str(new_value, 'note');
    if (field && reason) return `Override on ${field}: ${reason}`;
    if (reason) return `Override recorded: ${reason}`;
    if (field) return `Override applied on ${field}`;
    return 'Operator override applied';
  }

  if (event_type === 'document_relationship_created') {
    const relType = str(new_value, 'relationship_type');
    return relType
      ? `Document relationship recorded (${humanizeToken(relType)})`
      : 'Document relationship recorded';
  }

  const fallbackReason = str(new_value, 'reason') ?? str(new_value, 'summary') ?? str(new_value, 'status');
  return fallbackReason ?? `${getEventLabel(event_type)} recorded on ${getEntityLabel(entity_type).toLowerCase()}`;
}

export default function ActivityPage() {
  const { organization, loading: orgLoading } = useCurrentOrg();
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [entityFilter, setEntityFilter] = useState<string>('all');
  const [eventFilter, setEventFilter] = useState<string>('all');
  const [search, setSearch] = useState('');

  const fetchEvents = useCallback(async () => {
    if (!organization?.id) return;

    try {
      setLoading(true);
      setError(null);

      let query = supabase
        .from('activity_events')
        .select(
          'id, project_id, entity_type, entity_id, event_type, old_value, new_value, changed_by, created_at, actor:user_profiles!changed_by(id, display_name)',
        )
        .eq('organization_id', organization.id);

      if (entityFilter !== 'all') {
        query = query.eq('entity_type', entityFilter);
      }

      if (eventFilter !== 'all') {
        query = query.eq('event_type', eventFilter);
      }

      query = query.order('created_at', { ascending: false }).limit(150);

      const { data, error: supabaseError } = await query;

      if (supabaseError) {
        throw new Error(supabaseError.message);
      }

      setEvents((data as ActivityEvent[]) || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch activity');
    } finally {
      setLoading(false);
    }
  }, [organization?.id, entityFilter, eventFilter]);

  useEffect(() => {
    void fetchEvents();
  }, [fetchEvents]);

  const entityOptions = useMemo(() => {
    const defaults = [
      'decision',
      'workflow_task',
      'project',
      'document',
      'document_relationship',
      'project_validation_run',
      'project_validation_finding',
    ];
    const observed = events.map((e) => e.entity_type).filter(Boolean);
    return Array.from(new Set([...defaults, ...observed]));
  }, [events]);

  const eventOptions = useMemo(() => {
    const defaults = [
      'created',
      'status_changed',
      'assignment_changed',
      'due_date_changed',
      'validation_run_requested',
      'validation_run_completed',
      'validation_finding_generated',
      'override_applied',
      'document_relationship_created',
    ];
    const observed = events.map((e) => e.event_type).filter(Boolean);
    return Array.from(new Set([...defaults, ...observed]));
  }, [events]);

  const visibleEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return events;
    return events.filter((event) => {
      const actor = Array.isArray(event.actor) ? event.actor[0] : event.actor;
      const haystack = [
        getEntityLabel(event.entity_type),
        getEventLabel(event.event_type),
        formatChangeDetail(event),
        actor?.display_name ?? 'System',
        event.entity_id,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [events, search]);

  const groupedByDate = useMemo(() => {
    const groups: Array<{ label: string; items: ActivityEvent[] }> = [];
    for (const event of visibleEvents) {
      const label = dateGroupLabel(event.created_at);
      const last = groups[groups.length - 1];
      if (last && last.label === label) {
        last.items.push(event);
      } else {
        groups.push({ label, items: [event] });
      }
    }
    return groups;
  }, [visibleEvents]);

  if (orgLoading) {
    return (
      <div className="mx-auto max-w-[1440px] space-y-6 px-4 py-6 pb-12 sm:px-6 lg:px-8">
        <div className="ef-precision-card p-6">
          <div className="ef-skeleton h-5 w-48" />
          <div className="ef-skeleton mt-3 h-4 w-80" />
        </div>
      </div>
    );
  }

  if (!organization) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
        <div className="ef-precision-card p-6 text-[13px] text-[var(--ef-text-muted)]">
          Organization context is unavailable for this session.
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-6 px-4 py-6 pb-12 sm:px-6 lg:px-8">
      {/* Header */}
      <section className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-3xl">
          <p className="text-[12px] font-semibold text-[var(--ef-purple-accent)]">
            Audit &amp; Provenance · Authoritative Ledger
          </p>
          <h1 className="ef-display mt-1 text-[26px] font-bold tracking-tight text-[var(--ef-text-primary)]">
            Activity &amp; Provenance History
          </h1>
          <p className="mt-1 text-[13.5px] text-[var(--ef-text-secondary)]">
            Chronological operational timeline of persisted status transitions, validation runs, relationship links, overrides, and assignments.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <span className="ef-tabular inline-flex items-center rounded-full border border-[var(--ef-border-strong)] bg-[var(--ef-background-secondary)] px-3 py-1.5 text-[12px] font-semibold text-[var(--ef-text-primary)]">
            {visibleEvents.length} {visibleEvents.length === 1 ? 'Event' : 'Events'}
          </span>
          <button
            type="button"
            onClick={() => void fetchEvents()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--ef-text-primary)] transition hover:border-[var(--ef-purple-border)] hover:bg-[var(--ef-surface-hover)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </section>

      {/* Filter Bar */}
      <section className="ef-precision-card grid gap-3 p-4 md:grid-cols-3">
        <label className="block">
          <span className="mb-1.5 block text-[11.5px] font-medium text-[var(--ef-text-muted)]">
            Search timeline
          </span>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ef-text-muted)]" />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Filter by event, actor, or record ID…"
              className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-inset)] py-2 pl-9 pr-3 text-[12.5px] text-[var(--ef-text-primary)] outline-none placeholder:text-[var(--ef-text-muted)] focus:border-[var(--ef-purple-primary)]"
            />
          </div>
        </label>

        <label className="block">
          <span className="mb-1.5 block text-[11.5px] font-medium text-[var(--ef-text-muted)]">
            Entity Type
          </span>
          <select
            value={entityFilter}
            onChange={(e) => setEntityFilter(e.target.value)}
            className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-inset)] px-3 py-2 text-[12.5px] text-[var(--ef-text-primary)] outline-none focus:border-[var(--ef-purple-primary)]"
          >
            <option value="all">All entity types</option>
            {entityOptions.map((opt) => (
              <option key={opt} value={opt}>
                {getEntityLabel(opt)}
              </option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="mb-1.5 block text-[11.5px] font-medium text-[var(--ef-text-muted)]">
            Event Type
          </span>
          <select
            value={eventFilter}
            onChange={(e) => setEventFilter(e.target.value)}
            className="w-full rounded-lg border border-[var(--ef-border-strong)] bg-[var(--ef-background-inset)] px-3 py-2 text-[12.5px] text-[var(--ef-text-primary)] outline-none focus:border-[var(--ef-purple-primary)]"
          >
            <option value="all">All event types</option>
            {eventOptions.map((opt) => (
              <option key={opt} value={opt}>
                {getEventLabel(opt)}
              </option>
            ))}
          </select>
        </label>
      </section>

      {/* Error Banner */}
      {error ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--ef-critical-a30)] bg-[var(--ef-critical-bg)] px-4 py-3 text-[12.5px] text-[var(--ef-critical)]">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void fetchEvents()}
            className="font-semibold underline underline-offset-2"
          >
            Retry
          </button>
        </div>
      ) : null}

      {/* Timeline */}
      {loading ? (
        <div className="ef-precision-card space-y-3 p-5">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="ef-skeleton h-16 w-full rounded-xl" />
          ))}
        </div>
      ) : visibleEvents.length === 0 ? (
        <div className="ef-precision-card px-6 py-12 text-center">
          <p className="text-[14px] font-semibold text-[var(--ef-text-primary)]">
            No matching activity events recorded.
          </p>
          <p className="mt-1 text-[12.5px] text-[var(--ef-text-muted)]">
            Only authoritative persisted events from this workspace are shown.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {groupedByDate.map((group) => (
            <section key={group.label} className="space-y-3">
              <div className="flex items-center gap-3">
                <h2 className="ef-display text-[13px] font-semibold text-[var(--ef-text-secondary)]">
                  {group.label}
                </h2>
                <span className="h-px flex-1 bg-[var(--ef-border-subtle-a80)]" />
                <span className="ef-tabular text-[11.5px] text-[var(--ef-text-muted)]">
                  {group.items.length} event{group.items.length === 1 ? '' : 's'}
                </span>
              </div>

              <div className="ef-precision-card p-5">
                <ol className="relative space-y-4 border-l border-[var(--ef-border-strong)] pl-6">
                  {group.items.map((event) => {
                    const colors = getEventTone(event.event_type, event.new_value);
                    const actor = Array.isArray(event.actor) ? event.actor[0] : event.actor;
                    const actorName = actor?.display_name || 'System';
                    const entityHref = getEntityLink(event);
                    const detail = formatChangeDetail(event);
                    const hasPayload =
                      (event.old_value && Object.keys(event.old_value).length > 0) ||
                      (event.new_value && Object.keys(event.new_value).length > 0);

                    return (
                      <li key={event.id} className="relative">
                        <span
                          aria-hidden="true"
                          className={`absolute -left-[29px] top-3.5 h-2.5 w-2.5 rounded-full ring-4 ring-[var(--ef-background-secondary)] ${colors.dot}`}
                        />

                        <div className="rounded-xl border border-[var(--ef-border-subtle-a80)] bg-[var(--ef-background-inset)] p-4 transition hover:border-[var(--ef-purple-border)]">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                {entityHref ? (
                                  <Link
                                    href={entityHref}
                                    className="rounded-md border border-[var(--ef-purple-border)] bg-[var(--ef-purple-primary-a10)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ef-purple-accent)] transition hover:bg-[var(--ef-purple-primary-a18)]"
                                  >
                                    {getEntityLabel(event.entity_type)}
                                  </Link>
                                ) : (
                                  <span className="rounded-md border border-[var(--ef-border-strong)] bg-[var(--ef-surface-elevated)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ef-text-secondary)]">
                                    {getEntityLabel(event.entity_type)}
                                  </span>
                                )}

                                <span
                                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${colors.badge}`}
                                >
                                  {getEventLabel(event.event_type)}
                                </span>
                              </div>

                              <p className="mt-2 text-[13.5px] font-medium leading-relaxed text-[var(--ef-text-primary)]">
                                {detail}
                              </p>

                              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--ef-text-muted)]">
                                <span>
                                  Actor: <strong className="font-medium text-[var(--ef-text-secondary)]">{actorName}</strong>
                                </span>
                                <span>·</span>
                                <span className="ef-tabular">Record: {event.entity_id.slice(0, 8)}</span>
                                {event.project_id ? (
                                  <>
                                    <span>·</span>
                                    <Link
                                      href={`/platform/projects/${event.project_id}`}
                                      className="font-medium text-[var(--ef-purple-accent)] hover:underline"
                                    >
                                      Open Project →
                                    </Link>
                                  </>
                                ) : null}
                              </div>
                            </div>

                            <div className="ef-tabular shrink-0 text-right">
                              <p className="text-[12px] font-medium text-[var(--ef-text-secondary)]">
                                {timeAgo(event.created_at)}
                              </p>
                              <p className="mt-0.5 text-[11px] text-[var(--ef-text-muted)]">
                                {formatAbsoluteTime(event.created_at)}
                              </p>
                            </div>
                          </div>

                          {hasPayload ? (
                            <details className="mt-3 rounded-lg border border-[var(--ef-border-subtle-a60)] bg-[var(--ef-background-secondary)] px-3 py-2 text-[11.5px]">
                              <summary className="cursor-pointer font-medium text-[var(--ef-text-muted)] hover:text-[var(--ef-text-primary)]">
                                Inspect recorded provenance payload
                              </summary>
                              <pre className="ef-tabular mt-2 overflow-x-auto whitespace-pre-wrap break-all text-[11px] text-[var(--ef-text-secondary)]">
                                {JSON.stringify(
                                  {
                                    ...(event.old_value ? { previous: event.old_value } : {}),
                                    ...(event.new_value ? { recorded: event.new_value } : {}),
                                  },
                                  null,
                                  2,
                                )}
                              </pre>
                            </details>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
