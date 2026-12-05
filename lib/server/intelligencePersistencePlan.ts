import {
  INTELLIGENCE_CIRCUMSTANCE_KEYS,
  sameDecisionCircumstances,
} from '@/lib/decisions/decisionCircumstances';
import { hashCanonical } from '@/lib/extraction/domain/hash';
import {
  INTELLIGENCE_PERSISTENCE_GENERATOR,
  INTELLIGENCE_PERSISTENCE_VERSION,
  type IntelligenceDecisionInsert,
  type IntelligenceTaskInsert,
} from '@/lib/server/intelligenceAdapter';

export type ExistingIntelligenceDecision = {
  id: string;
  decision_type: string;
  status: string;
  assigned_to: string | null;
  assigned_at: string | null;
  due_at: string | null;
  details: Record<string, unknown> | null;
  resolved_at?: string | null;
};

export type ExistingIntelligenceTask = {
  id: string;
  task_type: string;
  status: string;
  assigned_to: string | null;
  assigned_at: string | null;
  due_at: string | null;
  details: Record<string, unknown> | null;
};

type Expected<T> = { readonly existing: T; readonly expectedStateSha256: string };

/** `retire` takes a stale row out of the active queue. Nothing is ever deleted. */
export type DecisionPersistenceOperation =
  | ({ readonly kind: 'update'; readonly incoming: IntelligenceDecisionInsert } & Expected<ExistingIntelligenceDecision>)
  | {
      readonly kind: 'insert';
      readonly incoming: IntelligenceDecisionInsert;
      readonly recurrenceOf?: { readonly existing: ExistingIntelligenceDecision; readonly humanClosed: boolean };
    }
  /** A person already decided these exact circumstances: write nothing. */
  | ({ readonly kind: 'honor'; readonly incoming: IntelligenceDecisionInsert } & Expected<ExistingIntelligenceDecision>)
  | ({ readonly kind: 'preserve' | 'retire'; readonly details: Record<string, unknown> } & Expected<ExistingIntelligenceDecision>)
  | ({ readonly kind: 'already_superseded' } & Expected<ExistingIntelligenceDecision>);

export type TaskPersistenceOperation =
  | ({ readonly kind: 'update'; readonly incoming: IntelligenceTaskInsert } & Expected<ExistingIntelligenceTask>)
  | { readonly kind: 'insert'; readonly incoming: IntelligenceTaskInsert }
  | ({ readonly kind: 'preserve' | 'retire'; readonly details: Record<string, unknown> } & Expected<ExistingIntelligenceTask>)
  | ({ readonly kind: 'already_superseded' } & Expected<ExistingIntelligenceTask>);

function identityKey(details: Record<string, unknown> | null | undefined): string | null {
  const key = details?.identity_key;
  return typeof key === 'string' && key.length > 0 ? key : null;
}

function superseded(details: Record<string, unknown> | null | undefined): boolean {
  return typeof details?.superseded_at === 'string' && details.superseded_at.length > 0;
}

function operatorManaged(row: { status: string; assigned_to: string | null; assigned_at: string | null; due_at: string | null }): boolean {
  return row.status !== 'open' || row.assigned_to != null || row.assigned_at != null || row.due_at != null;
}

function supersededDetails(details: Record<string, unknown> | null, now: string): Record<string, unknown> {
  return {
    ...(details ?? {}),
    superseded_by_generated_by: INTELLIGENCE_PERSISTENCE_GENERATOR,
    superseded_by_intelligence_version: INTELLIGENCE_PERSISTENCE_VERSION,
    superseded_at: now,
  };
}

/** The executor must compare the full observed state under its transaction lock. */
function expected<T extends object>(existing: T): Expected<T> {
  return { existing, expectedStateSha256: hashCanonical(existing) };
}

/** Pure version of the existing v2 decision identity and human-preservation rules. */
export function planIntelligenceDecisionPersistence(params: {
  readonly incoming: readonly IntelligenceDecisionInsert[];
  readonly existing: readonly ExistingIntelligenceDecision[];
  readonly allowLegacyTypeFallback: boolean;
  readonly now: string;
  /** Rows a person closed (decisionSystemDisposition.isHumanClosed). */
  readonly humanClosedIds?: ReadonlySet<string>;
}): readonly DecisionPersistenceOperation[] {
  const reusable = params.existing.filter((row) => !superseded(row.details) && ['open', 'in_review'].includes(row.status));
  const byIdentity = new Map(reusable.map((row) => [identityKey(row.details), row] as const)
    .filter((entry): entry is [string, ExistingIntelligenceDecision] => entry[0] != null));
  const fallbackByType = new Map<string, ExistingIntelligenceDecision[]>();
  for (const row of reusable) {
    if (identityKey(row.details)) continue;
    const rows = fallbackByType.get(row.decision_type) ?? [];
    rows.push(row);
    fallbackByType.set(row.decision_type, rows);
  }
  const countByType = new Map<string, number>();
  for (const row of params.incoming) countByType.set(row.decision_type, (countByType.get(row.decision_type) ?? 0) + 1);

  const matched = new Set<string>();
  const operations: DecisionPersistenceOperation[] = [];
  for (const incoming of params.incoming) {
    const fallback = params.allowLegacyTypeFallback ? (fallbackByType.get(incoming.decision_type) ?? []) : [];
    const row = byIdentity.get(incoming.identity_key)
      ?? (fallback.length === 1 && countByType.get(incoming.decision_type) === 1 ? fallback[0] : undefined);
    if (row) {
      operations.push({ kind: 'update', incoming, ...expected(row) });
      matched.add(row.id);
      continue;
    }

    const prior = params.existing.filter((candidate) => identityKey(candidate.details) === incoming.identity_key);
    const closedByPerson = prior.filter((candidate) => params.humanClosedIds?.has(candidate.id));
    const unchanged = closedByPerson.find((candidate) =>
      sameDecisionCircumstances(candidate.details, incoming.details, INTELLIGENCE_CIRCUMSTANCE_KEYS));
    if (unchanged) {
      operations.push({ kind: 'honor', incoming, ...expected(unchanged) });
      matched.add(unchanged.id);
      continue;
    }
    const previous = closedByPerson.at(-1) ?? prior.at(-1);
    operations.push({
      kind: 'insert',
      incoming,
      ...(previous
        ? { recurrenceOf: { existing: previous, humanClosed: closedByPerson.includes(previous) } }
        : {}),
    });
  }
  for (const row of params.existing) {
    if (matched.has(row.id)) continue;
    if (superseded(row.details)) operations.push({ kind: 'already_superseded', ...expected(row) });
    else operations.push({
      kind: operatorManaged(row) ? 'preserve' : 'retire',
      details: supersededDetails(row.details, params.now),
      ...expected(row),
    });
  }
  return operations;
}

/** Task decision references remain local IDs until the decision inserts return their IDs. */
export function planIntelligenceTaskPersistence(params: {
  readonly incoming: readonly IntelligenceTaskInsert[];
  readonly existing: readonly ExistingIntelligenceTask[];
  readonly allowLegacyTypeFallback: boolean;
  readonly now: string;
}): readonly TaskPersistenceOperation[] {
  const reusable = params.existing.filter((row) => !superseded(row.details) && ['open', 'in_progress', 'blocked'].includes(row.status));
  const byIdentity = new Map(reusable.map((row) => [identityKey(row.details), row] as const)
    .filter((entry): entry is [string, ExistingIntelligenceTask] => entry[0] != null));
  const fallbackByType = new Map<string, ExistingIntelligenceTask[]>();
  for (const row of reusable) {
    if (identityKey(row.details)) continue;
    const rows = fallbackByType.get(row.task_type) ?? [];
    rows.push(row);
    fallbackByType.set(row.task_type, rows);
  }
  const countByType = new Map<string, number>();
  for (const row of params.incoming) countByType.set(row.task_type, (countByType.get(row.task_type) ?? 0) + 1);

  const matched = new Set<string>();
  const operations: TaskPersistenceOperation[] = [];
  for (const incoming of params.incoming) {
    const fallback = params.allowLegacyTypeFallback ? (fallbackByType.get(incoming.task_type) ?? []) : [];
    const row = byIdentity.get(incoming.identity_key)
      ?? (fallback.length === 1 && countByType.get(incoming.task_type) === 1 ? fallback[0] : undefined);
    if (row) {
      operations.push({ kind: 'update', incoming, ...expected(row) });
      matched.add(row.id);
    } else {
      operations.push({ kind: 'insert', incoming });
    }
  }
  for (const row of params.existing) {
    if (matched.has(row.id)) continue;
    if (superseded(row.details)) operations.push({ kind: 'already_superseded', ...expected(row) });
    else operations.push({
      kind: operatorManaged(row) ? 'preserve' : 'retire',
      details: supersededDetails(row.details, params.now),
      ...expected(row),
    });
  }
  return operations;
}
