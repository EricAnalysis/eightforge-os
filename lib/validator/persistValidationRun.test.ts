import assert from 'node:assert/strict';
import { beforeEach, describe, it, vi } from 'vitest';

import {
  buildEvidenceInserts,
  extractUuidPrefix,
  persistValidationRun,
  runValidationDownstream,
  startValidationRun,
} from '@/lib/validator/persistValidationRun';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { syncExecutionItems } from '@/lib/execution/syncExecutionItems';
import { syncValidatorDecisions } from '@/lib/validator/validatorDecisionSync';
import { persistApprovalSnapshot } from '@/lib/server/approvalSnapshots';
import { finalizeDecision } from '@/lib/server/decisionClosure';
import { logActivityEvent } from '@/lib/server/activity/logActivityEvent';
import type { ValidationEvidence, ValidatorResult } from '@/types/validator';
import { validatorRuleCatalogueFingerprint } from '@/lib/validator/ruleCatalogueFingerprint';
import { VALIDATOR_PACKS } from '@/lib/validator/ruleCoverage';
import { ValidationPublicationRefusedError } from '@/lib/validator/validationPublication';
import { recoverValidationDownstream } from '@/lib/validator/validationDownstreamRecovery';

vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: vi.fn(),
}));

vi.mock('@/lib/server/activity/logActivityEvent', () => ({
  logActivityEvent: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock('@/lib/server/decisionClosure', () => ({
  finalizeDecision: vi.fn().mockResolvedValue({
    decision: { id: 'decision-1', status: 'dismissed' },
    linkedFindingIds: [],
    linkedClosure: {
      closedFindingIds: [],
      closedWorkflowTaskIds: [],
      closedExecutionItemIds: [],
      recomputedDocumentStatus: true,
      errors: [],
    },
  }),
}));

vi.mock('@/lib/execution/syncExecutionItems', () => ({
  syncExecutionItems: vi.fn().mockResolvedValue({
    created: 0,
    updated: 0,
    resolvable: 0,
    staleResolved: 0,
    suppressed: 0,
    suppressedFindingIds: new Set(),
    executionItemIdsBySourceKey: new Map(),
  }),
}));

vi.mock('@/lib/validator/validatorDecisionSync', () => ({
  syncValidatorDecisions: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/server/approvalSnapshots', () => ({
  persistApprovalSnapshot: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/server/approvalActionEngine', () => ({
  executeApprovalActions: vi.fn().mockResolvedValue({
    errors: [],
    approval_status: 'blocked',
    tasks_created: 0,
    tasks_updated: 0,
  }),
}));

const DOCUMENT_ID = '18550bfc-c057-4aae-bfa3-db896e36edb0';
const FINDING_ID = '074f8b55-cdb2-4829-9dab-e0e99e938336';
const PROJECT_ID = '437502f2-d46d-447f-81e3-f26fa7ba0c14';
const RUN_ID = '5bc135c4-d79c-4d3c-99bd-e4749ed78581';

function evidence(overrides: Partial<ValidationEvidence>): ValidationEvidence {
  return {
    id: 'evidence-1',
    finding_id: FINDING_ID,
    evidence_type: 'fact',
    source_document_id: null,
    source_page: null,
    fact_id: null,
    record_id: null,
    field_name: null,
    field_value: null,
    note: null,
    created_at: '2026-05-20T00:00:00.000Z',
    ...overrides,
  };
}

type Row = Record<string, unknown>;
type TestFinding = ValidatorResult['findings'][number] & { evidence?: ValidationEvidence[] };
type AdminClient = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

class MockQuery {
  private filters: { column: string; value: unknown }[] = [];
  private notFilters: { column: string; value: unknown }[] = [];
  private inFilters: { column: string; values: unknown[] }[] = [];
  private selected = '';
  private payload: Row | Row[] | null = null;
  private orderColumn: string | null = null;
  private window: [number, number] | null = null;

  constructor(
    private readonly db: MockDatabase,
    private readonly table: string,
    private readonly op: 'select' | 'insert' | 'update' | 'delete' = 'select',
  ) {}

  select(columns = '*') {
    this.selected = columns;
    return this;
  }

  insert(payload: Row | Row[]) {
    return new MockQuery(this.db, this.table, 'insert').withPayload(payload);
  }

  update(payload: Row) {
    return new MockQuery(this.db, this.table, 'update').withPayload(payload);
  }

  delete() {
    return new MockQuery(this.db, this.table, 'delete');
  }

  eq(column: string, value: unknown) {
    this.filters.push({ column, value });
    return this;
  }

  in(column: string, values: unknown[]) {
    this.inFilters.push({ column, values });
    return this;
  }

  neq(column: string, value: unknown) {
    this.notFilters.push({ column, value });
    return this;
  }

  range(from: number, to: number) {
    this.window = [from, to];
    return this;
  }

  order(column?: string) {
    if (!this.orderColumn && column) this.orderColumn = column;
    return this;
  }

  limit() {
    return this;
  }

  single() {
    return this.execute(true);
  }

  maybeSingle() {
    return this.execute(true, true);
  }

  then(resolve: (value: unknown) => void, reject: (error: unknown) => void) {
    return this.execute().then(resolve, reject);
  }

  private withPayload(payload: Row | Row[]) {
    this.payload = payload;
    return this;
  }

  private async execute(single = false, maybe = false) {
    const result = this.db.execute({
      table: this.table,
      op: this.op,
      filters: this.filters,
      notFilters: this.notFilters,
      inFilters: this.inFilters,
      payload: this.payload,
      selected: this.selected,
      orderColumn: this.orderColumn,
      window: this.window,
    });

    if (single) {
      const row = Array.isArray(result.data) ? result.data[0] : result.data;
      return { data: row ?? null, error: row || maybe ? null : { message: 'not found' } };
    }

    return result;
  }
}

class MockDatabase {
  existingFindingCheckKeyBatchSizes: number[] = [];

  projects: Row[] = [{
    id: PROJECT_ID,
    organization_id: 'org-1',
    name: 'Golden Project',
    code: 'GOLDEN',
    validation_status: null,
    validation_summary_json: null,
    authority_input_revision: 0,
  }];

  runs: Row[] = [];
  evidenceRows: Row[] = [];
  decisions: Row[] = [];
  decisionFeedback: Row[] = [];
  executionItems: Row[] = [];
  rateLinks: Row[] = [];
  publications: Row[] = [];
  /** activity_events written by publish_validation_run (in its transaction). */
  activity: Row[] = [];
  /** project_validation_publication_changes. */
  publicationChanges: Row[] = [];
  /** At most this many rows per response (PostgREST max-rows). */
  maxRows = 1000;
  private clockTick = 0;
  private runInserts = 0;
  /** Called inside publish_validation_run before anything is applied (fault/race injection). */
  beforePublish: ((args: Row) => void) | null = null;
  /** Called after the projection is applied and before commit (fault injection mid-publication). */
  midPublish: ((args: Row) => void) | null = null;
  /** Drops the last row of the next N open-finding reads (a partial read). */
  truncateOpenReads = 0;
  /** Called before each claim attempt. */
  beforeClaim: ((args: Row) => void) | null = null;
  /** Called before each downstream claim check (supersession/race injection). */
  beforeClaimCheck: ((args: Row) => void) | null = null;
  private claimTokens = 0;
  private leases = 0;
  /** An input write (the fence trigger's revision bump), as another writer commits it. */
  bumpInputs(projectId = PROJECT_ID): void {
    const project = this.projects.find((row) => row.id === projectId)!;
    project.authority_input_revision = Number(project.authority_input_revision ?? 0) + 1;
  }
  latestPublishedRunId(projectId: string): string | null {
    return [...this.publications]
      .filter((row) => row.project_id === projectId && row.outcome === 'published')
      .sort((a, b) => String(b.decided_at).localeCompare(String(a.decided_at)) || String(b.run_id).localeCompare(String(a.run_id)))[0]
      ?.run_id as string | null ?? null;
  }
  findings: Row[] = [
    {
      id: 'stale-finding',
      run_id: 'old-run',
      project_id: PROJECT_ID,
      rule_id: 'FINANCIAL_NTE_EXCEEDED',
      check_key: 'FINANCIAL_NTE_EXCEEDED:old-subject',
      category: 'financial',
      subject_id: 'old-subject',
      subject_type: 'invoice',
      field: 'total_amount',
      expected: '10',
      actual: '5',
      variance: 5,
      variance_unit: 'amount',
      blocked_reason: null,
      status: 'open',
      severity: 'critical',
    },
  ];

  from(table: string) {
    return new MockQuery(this, table);
  }

  clock(): string {
    this.clockTick += 1;
    return new Date(Date.UTC(2026, 11, 10, 0, 0, 0, this.clockTick)).toISOString();
  }

  async rpc(name: string, args: Row): Promise<{ data: unknown; error: { code: string; message: string } | null }> {
    const fail = (code: string, message: string) => ({ data: null, error: { code, message } });
    if (name === 'mark_validation_inputs_read') {
      // JavaScript port of the 20261211120000 binding (lease retirement is
      // qualified in PostgreSQL by verify-validation-authority-input-fence.sql).
      const project = this.projects.find((row) => row.id === args.p_project_id);
      if (!project || project.organization_id !== args.p_organization_id) {
        return fail('42501', 'validation_project_organization_mismatch');
      }
      const run = this.runs.find((row) => row.id === args.p_run_id && row.project_id === args.p_project_id
        && row.status === 'running' && row.inputs_read_at == null);
      if (!run) return fail('55000', 'validation_run_not_bindable');
      const now = this.clock();
      this.leases += 1;
      Object.assign(run, {
        inputs_read_at: now,
        inputs_authority_revision: Number(project.authority_input_revision ?? 0),
        inputs_publication_run_id: this.latestPublishedRunId(String(args.p_project_id)),
        lease_token: `lease-${this.leases}`,
        lease_expires_at: new Date(Date.parse(now) + 15 * 60_000).toISOString(),
      });
      return {
        data: {
          inputs_read_at: run.inputs_read_at,
          inputs_authority_revision: run.inputs_authority_revision,
          inputs_publication_run_id: run.inputs_publication_run_id,
          lease_token: run.lease_token,
          lease_expires_at: run.lease_expires_at,
        },
        error: null,
      };
    }
    if (name === 'claim_validation_downstream') {
      this.beforeClaim?.(args);
      const row = this.publications.find((entry) => entry.run_id === args.p_run_id && entry.outcome === 'published');
      if (!row) return { data: { status: 'not_published' }, error: null };
      if (row.downstream_status !== 'pending' && row.downstream_status !== 'failed') {
        return { data: { status: row.downstream_status }, error: null };
      }
      const now = this.clock();
      const holder = this.publications.find((entry) => entry.project_id === row.project_id
        && entry.downstream_claim_token != null && String(entry.downstream_claimed_until) > now);
      if (holder) {
        return { data: { status: 'busy', held_by_run_id: holder.run_id, claimed_until: holder.downstream_claimed_until }, error: null };
      }
      this.claimTokens += 1;
      const token = `claim-${this.claimTokens}`;
      const until = new Date(Date.parse(now) + Number(args.p_lease_seconds) * 1000).toISOString();
      Object.assign(row, { downstream_claim_token: token, downstream_claimed_until: until, downstream_claimed_by: args.p_claimant });
      return { data: { status: 'claimed', claim_token: token, claimed_until: until }, error: null };
    }
    if (name === 'check_validation_downstream_claim') {
      this.beforeClaimCheck?.(args);
      const row = this.publications.find((entry) => entry.run_id === args.p_run_id && entry.outcome === 'published');
      if (!row) return { data: 'not_published', error: null };
      if (row.downstream_claim_token !== args.p_claim_token) return { data: 'lost', error: null };
      if (row.downstream_status !== 'pending' && row.downstream_status !== 'failed') return { data: row.downstream_status, error: null };
      if (String(row.downstream_claimed_until) <= this.clock()) return { data: 'expired', error: null };
      return { data: 'active', error: null };
    }
    if (name === 'record_validation_downstream_outcome') {
      const row = this.publications.find((entry) => entry.run_id === args.p_run_id && entry.outcome === 'published');
      if (!row) return { data: 'not_published', error: null };
      if (args.p_claim_token == null || row.downstream_claim_token !== args.p_claim_token) return { data: 'claim_lost', error: null };
      const release = () => Object.assign(row, { downstream_claim_token: null, downstream_claimed_until: null, downstream_claimed_by: null });
      if (args.p_outcome === 'released' || (row.downstream_status !== 'pending' && row.downstream_status !== 'failed')) {
        release();
        return { data: row.downstream_status, error: null };
      }
      row.downstream_status = args.p_outcome;
      row.downstream_attempts = Number(row.downstream_attempts ?? 0) + 1;
      row.downstream_error = args.p_outcome === 'failed' ? String(args.p_error ?? 'unspecified') : null;
      row.downstream_updated_at = this.clock();
      release();
      return { data: row.downstream_status, error: null };
    }
    if (name === 'publish_validation_run') {
      // A concurrent writer (a person, another request) commits before this transaction.
      this.beforePublish?.(args);
      // One transaction: every table is restored if anything throws.
      const saved = structuredClone({
        projects: this.projects, runs: this.runs, findings: this.findings,
        evidenceRows: this.evidenceRows, publications: this.publications,
        activity: this.activity, publicationChanges: this.publicationChanges,
      });
      try {
        return { data: this.publish(args), error: null };
      } catch (error) {
        Object.assign(this, saved);
        const code = (error as { code?: string }).code ?? 'P0001';
        return fail(code, (error as Error).message);
      }
    }
    return fail('42883', `function ${name} does not exist`);
  }

  /** JavaScript port of publish_validation_run (20261210010000, fenced by 20261211120000). */
  private publish(args: Row) {
    const raise = (code: string, message: string) => Object.assign(new Error(message), { code });
    const project = this.projects.find((row) => row.id === args.p_project_id);
    if (!project) throw raise('55000', 'validation_project_not_found');
    if (project.organization_id !== args.p_organization_id) throw raise('42501', 'validation_project_organization_mismatch');
    const run = this.runs.find((row) => row.id === args.p_run_id && row.project_id === args.p_project_id);
    if (!run) throw raise('55000', 'validation_run_not_found');

    const ledger = this.publications.find((row) => row.run_id === args.p_run_id);
    if (ledger) {
      if (args.p_lease_token == null || run.lease_token !== args.p_lease_token) throw raise('55000', 'validation_run_publication_conflict');
      if (ledger.outcome === 'published') {
        return {
          status: 'already_published',
          findings: this.findings.filter((row) => row.run_id === args.p_run_id).map((row) => ({ check_key: row.check_key, id: row.id })),
          resolved: [],
          decided_at: ledger.decided_at,
        };
      }
      return {
        status: ledger.outcome, superseded_by_run_id: ledger.superseded_by_run_id,
        inputs_authority_revision: ledger.inputs_authority_revision, current_authority_revision: ledger.decided_authority_revision,
        findings: [], resolved: [], decided_at: ledger.decided_at,
      };
    }
    if (run.inputs_read_at == null || run.inputs_authority_revision == null || run.lease_token == null) {
      throw raise('55000', 'validation_inputs_unfenced');
    }
    if (args.p_lease_token == null || run.lease_token !== args.p_lease_token) throw raise('55000', 'validation_run_lease_lost');
    if (run.status !== 'running') throw raise('55000', 'validation_run_not_running');
    const now = this.clock();
    const currentRevision = Number(project.authority_input_revision ?? 0);
    const refuse = (outcome: string, terminalReason: string, supersededBy: unknown) => {
      Object.assign(run, { status: 'failed', completed_at: now, terminal_reason: terminalReason });
      this.publications.push({
        run_id: args.p_run_id, project_id: args.p_project_id, organization_id: args.p_organization_id,
        outcome, inputs_read_at: run.inputs_read_at, decided_at: now, superseded_by_run_id: supersededBy ?? null,
        inputs_authority_revision: run.inputs_authority_revision, decided_authority_revision: currentRevision,
        inputs_publication_run_id: run.inputs_publication_run_id, downstream_status: null,
      });
      return {
        status: outcome, superseded_by_run_id: supersededBy ?? null,
        inputs_authority_revision: run.inputs_authority_revision, current_authority_revision: currentRevision,
        findings: [], resolved: [], decided_at: now,
      };
    };
    if (String(run.lease_expires_at) <= now) return refuse('refused_lease_expired', 'lease_expired', null);
    const published = this.publications.filter((row) => row.project_id === args.p_project_id && row.outcome === 'published');
    const newer = published
      .filter((row) => String(row.inputs_read_at) > String(run.inputs_read_at))
      .sort((a, b) => String(b.inputs_read_at).localeCompare(String(a.inputs_read_at)))[0];
    if (newer) return refuse('refused_superseded', 'superseded', newer.run_id);
    const latestRunId = this.latestPublishedRunId(String(args.p_project_id));
    if (currentRevision !== run.inputs_authority_revision || latestRunId !== (run.inputs_publication_run_id ?? null)) {
      return refuse('refused_inputs_changed', 'inputs_changed',
        latestRunId !== (run.inputs_publication_run_id ?? null) ? latestRunId : null);
    }
    if (latestRunId !== (args.p_read_publication_run_id ?? null)) {
      throw raise('55000', 'validation_publication_read_stale');
    }

    for (const row of published) {
      if (row.downstream_status === 'pending' || row.downstream_status === 'failed') {
        Object.assign(row, { downstream_status: 'superseded', downstream_updated_at: now });
      }
    }
    const runRow = run;
    this.publications.push({
      run_id: args.p_run_id, project_id: args.p_project_id, organization_id: args.p_organization_id,
      outcome: 'published', inputs_read_at: run.inputs_read_at, decided_at: now,
      inputs_authority_revision: run.inputs_authority_revision, decided_authority_revision: currentRevision,
      inputs_publication_run_id: run.inputs_publication_run_id,
      decided_by_user_id: runRow.triggered_by_user_id ?? null, superseded_by_run_id: null,
      activity_event_count: 0, downstream_status: 'pending', downstream_attempts: 0, downstream_error: null,
      downstream_updated_at: now, downstream_claim_token: null, downstream_claimed_until: null, downstream_claimed_by: null,
    });

    const out: Row[] = [];
    const touched = new Set<string>();
    for (const item of args.p_findings as Row[]) {
      const status = String(item.status ?? 'open');
      const expected = (item.existing_finding_id as string | null) ?? null;
      let carried = false;
      let previousRun: unknown = null;
      if (status === 'open') {
        const current = this.findings.find((row) =>
          row.project_id === args.p_project_id && row.check_key === item.check_key && row.status === 'open');
        previousRun = current?.run_id ?? null;
        if (((current?.id as string | undefined) ?? null) !== expected) throw raise('55000', 'validation_publication_read_stale');
        if (expected && item.id !== expected) throw raise('22023', 'validation_publication_carried_id_mismatch');
        carried = expected !== null;
      }
      const { evidence, ordinal, existing_finding_id: _existing, ...columns } = item;
      void _existing;
      let replaced: Row[] | null = null;
      if (carried) {
        replaced = this.evidenceRows.filter((entry) => entry.finding_id === item.id).map((entry) => ({ ...entry }));
        const row = this.findings.find((entry) => entry.id === item.id)!;
        Object.assign(row, {
          run_id: args.p_run_id, category: columns.category, severity: columns.severity, field: columns.field,
          expected: columns.expected, actual: columns.actual, variance: columns.variance,
          variance_unit: columns.variance_unit, blocked_reason: columns.blocked_reason,
          decision_eligible: columns.decision_eligible, action_eligible: columns.action_eligible, updated_at: now,
        });
        this.evidenceRows = this.evidenceRows.filter((entry) => entry.finding_id !== item.id);
      } else {
        this.findings.push({ ...columns, run_id: args.p_run_id, project_id: args.p_project_id, created_at: now, updated_at: now });
      }
      for (const entry of (evidence as Row[]) ?? []) {
        this.evidenceRows.push({ id: `evidence-${this.evidenceRows.length}`, finding_id: item.id, ...entry });
      }
      this.publicationChanges.push({
        run_id: args.p_run_id, finding_id: item.id, change_kind: carried ? 'carried' : 'created',
        previous_run_id: carried ? previousRun : null, replaced_evidence: replaced,
        published_evidence_count: ((evidence as Row[]) ?? []).length,
      });
      touched.add(String(item.id));
      out.push({ ordinal, check_key: item.check_key, id: item.id, carried });
    }

    const resolved: string[] = [];
    for (const row of this.findings) {
      if (row.project_id === args.p_project_id
        && (args.p_resolve_finding_ids as string[]).includes(String(row.id))
        && row.status === 'open' && !touched.has(String(row.id))) {
        Object.assign(row, { status: 'resolved', resolved_by_user_id: null, resolved_at: now, updated_at: now });
        resolved.push(String(row.id));
        this.publicationChanges.push({ run_id: args.p_run_id, finding_id: row.id, change_kind: 'resolved',
          previous_run_id: row.run_id, replaced_evidence: null, published_evidence_count: 0 });
      }
    }
    // Completeness: every open finding left untouched was read and held.
    const held = new Set((args.p_held_finding_ids as string[] | null) ?? []);
    if (this.findings.some((row) => row.project_id === args.p_project_id && row.status === 'open'
      && !touched.has(String(row.id)) && !held.has(String(row.id)))) {
      throw raise('55000', 'validation_publication_read_stale');
    }
    Object.assign(project, { validation_status: args.p_validation_status, validation_summary_json: args.p_validation_summary });
    const counts = args.p_counts as Row;
    Object.assign(run, {
      status: 'complete', rules_applied: args.p_rules_applied, findings_count: counts.findings_count,
      critical_count: counts.critical_count, warning_count: counts.warning_count, info_count: counts.info_count,
      completed_at: now, lease_expires_at: null,
    });
    // Durable audit: activity is written in the publication, attributed to the run's user.
    let runEvent = false;
    let activityCount = 0;
    const resolve = new Set((args.p_resolve_finding_ids as string[] | null) ?? []);
    for (const event of (args.p_activity as Row[] | null) ?? []) {
      const entity = String(event.entity_id ?? '');
      if (event.entity_type === 'project_validation_run') {
        if (event.event_type !== 'validation_run_completed' || entity !== args.p_run_id || runEvent) {
          throw raise('22023', 'validation_publication_activity_invalid');
        }
        runEvent = true;
      } else if (event.entity_type === 'project_validation_finding') {
        if (event.event_type === 'validation_finding_resolved') {
          if (!resolve.has(entity)) throw raise('22023', 'validation_publication_activity_invalid');
          if (!resolved.includes(entity)) continue;
        } else if (event.event_type === 'validation_finding_generated' || event.event_type === 'validation_finding_changed') {
          if (!touched.has(entity)) throw raise('22023', 'validation_publication_activity_invalid');
        } else {
          throw raise('22023', 'validation_publication_activity_invalid');
        }
      } else {
        throw raise('22023', 'validation_publication_activity_invalid');
      }
      this.activity.push({
        organization_id: args.p_organization_id, project_id: args.p_project_id,
        entity_type: event.entity_type, entity_id: entity, event_type: event.event_type,
        changed_by: event.event_type === 'validation_finding_resolved' ? null : runRow.triggered_by_user_id ?? null,
        old_value: event.old_value ?? null,
        new_value: { ...((event.new_value as Row | null) ?? {}), run_id: args.p_run_id },
        created_at: now,
      });
      activityCount += 1;
    }
    if (!runEvent) throw raise('22023', 'validation_publication_activity_missing');
    this.midPublish?.(args);
    const ledgerRow = this.publications.find((row) => row.run_id === args.p_run_id)!;
    ledgerRow.activity_event_count = activityCount;
    return { status: 'published', findings: out, resolved, activity_event_count: activityCount, decided_at: now };
  }

  execute(query: {
    table: string;
    op: 'select' | 'insert' | 'update' | 'delete';
    filters: { column: string; value: unknown }[];
    notFilters: { column: string; value: unknown }[];
    inFilters: { column: string; values: unknown[] }[];
    payload: Row | Row[] | null;
    selected: string;
    orderColumn?: string | null;
    window?: [number, number] | null;
  }) {
    if (query.op === 'insert') return this.insert(query);
    if (query.op === 'update') return this.update(query);
    return { data: this.selectRows(query).map((row) => ({ ...row })), error: null };
  }

  private tableRows(table: string) {
    if (table === 'projects') return this.projects;
    if (table === 'project_validation_runs') return this.runs;
    if (table === 'project_validation_findings') return this.findings;
    if (table === 'project_validation_evidence') return this.evidenceRows;
    if (table === 'decisions') return this.decisions;
    if (table === 'decision_feedback') return this.decisionFeedback;
    if (table === 'execution_items') return this.executionItems;
    if (table === 'invoice_line_rate_links') return this.rateLinks;
    if (table === 'project_validation_publications') return this.publications;
    if (table === 'activity_events') return this.activity;
    return [];
  }

  private selectRows(query: Parameters<MockDatabase['execute']>[0]) {
    let rows = [...this.tableRows(query.table)];
    if (
      query.table === 'project_validation_findings'
      && query.inFilters.some((filter) => filter.column === 'check_key')
    ) {
      this.existingFindingCheckKeyBatchSizes.push(
        query.inFilters.find((filter) => filter.column === 'check_key')?.values.length ?? 0,
      );
    }

    for (const filter of query.filters) {
      rows = rows.filter((row) => row[filter.column] === filter.value);
    }
    for (const inFilter of query.inFilters) {
      rows = rows.filter((row) => inFilter.values.includes(row[inFilter.column]));
    }
    for (const filter of query.notFilters) {
      rows = rows.filter((row) => row[filter.column] !== filter.value);
    }
    if (query.table === 'project_validation_publications') {
      rows.sort((a, b) => String(b.decided_at ?? '').localeCompare(String(a.decided_at ?? '')));
    }

    if (query.table === 'project_validation_runs') {
      rows.sort((a, b) => String(b.completed_at ?? b.run_at ?? '').localeCompare(String(a.completed_at ?? a.run_at ?? '')));
    }
    if (query.orderColumn === 'id') {
      rows.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    }
    if (query.op === 'select') {
      const [from, to] = query.window ?? [0, Number.MAX_SAFE_INTEGER];
      rows = rows.slice(from, Math.min(to + 1, from + this.maxRows));
      if (this.truncateOpenReads > 0 && query.table === 'project_validation_findings'
        && query.filters.some((filter) => filter.column === 'status' && filter.value === 'open')
        && !query.inFilters.length && rows.length > 0) {
        this.truncateOpenReads -= 1;
        rows = rows.slice(0, -1);
      }
    }

    return rows;
  }

  private insert(query: Parameters<MockDatabase['execute']>[0]) {
    if (query.table === 'project_validation_runs') {
      // The first run of a test is RUN_ID; later runs get their own ids.
      this.runInserts += 1;
      const row = { id: this.runInserts === 1 ? RUN_ID : `${RUN_ID}-${this.runInserts}`, ...(query.payload as Row) };
      this.runs.push(row);
      return { data: [{ id: row.id }], error: null };
    }

    if (query.table === 'project_validation_findings') {
      const row = { id: `finding-${this.findings.length}`, ...(query.payload as Row) };
      this.findings.push(row);
      return { data: [{ id: row.id }], error: null };
    }

    if (query.table === 'project_validation_evidence') {
      const rows = Array.isArray(query.payload) ? query.payload : [query.payload as Row];
      this.evidenceRows.push(...rows.map((row, index) => ({
        id: `evidence-${this.evidenceRows.length + index}`,
        ...row,
      })));
      return { data: [], error: null };
    }

    return { data: [], error: null };
  }

  private update(query: Parameters<MockDatabase['execute']>[0]) {
    const rows = this.selectRows({ ...query, window: null });
    for (const row of rows) {
      Object.assign(row, query.payload);
    }
    return { data: rows.map((row) => ({ ...row })), error: null };
  }
}

function validationFinding(overrides: Partial<TestFinding>): TestFinding {
  return {
    id: 'candidate-finding',
    run_id: RUN_ID,
    project_id: PROJECT_ID,
    rule_id: 'FINANCIAL_UNIT_TYPE_MISMATCH',
    check_key: 'FINANCIAL_UNIT_TYPE_MISMATCH:new-subject',
    category: 'financial',
    severity: 'critical',
    status: 'open',
    subject_type: 'invoice',
    subject_id: 'new-subject',
    field: 'total_amount',
    expected: '10',
    actual: '5',
    variance: 5,
    variance_unit: 'amount',
    blocked_reason: null,
    decision_eligible: false,
    action_eligible: false,
    linked_decision_id: null,
    linked_action_id: null,
    resolved_by_user_id: null,
    resolved_at: null,
    created_at: '2026-05-20T00:00:00.000Z',
    updated_at: '2026-05-20T00:00:00.000Z',
    evidence: [],
    ...overrides,
  } as TestFinding;
}

function validatorResult(
  findings: TestFinding[] = [validationFinding({})],
  summary: Record<string, unknown> = {},
  rulesApplied: readonly string[] = VALIDATOR_PACKS,
): ValidatorResult {
  return {
    status: 'BLOCKED',
    // A complete run by default: every pack evaluated (76ae6ce DL-2 coverage).
    rulesApplied: [...rulesApplied],
    blocked_reasons: [],
    findings,
    summary,
  } as unknown as ValidatorResult;
}

function contractValidationSummary(params: {
  documentId?: string | null;
  suppressedIssues: Array<{ issue_id: string; reason: string }>;
}): Record<string, unknown> {
  return {
    contract_validation_context: {
      document_id: params.documentId ?? DOCUMENT_ID,
      analysis: {
        trace_summary: {
          suppressed_issues: params.suppressedIssues,
        },
      },
    },
  };
}

function contractDecision(overrides: Row = {}): Row {
  const issueId = String(overrides.issue_id ?? 'pricing_applicability_requires_context');
  const issueType = String(overrides.issue_type ?? 'pricing_applicability_unclear');
  const decisionType = `contract_intelligence:${issueType}`;
  return {
    id: String(overrides.id ?? 'decision-1'),
    organization_id: 'org-1',
    project_id: PROJECT_ID,
    document_id: DOCUMENT_ID,
    decision_type: decisionType,
    status: 'in_review',
    severity: 'critical',
    created_by: 'user-1',
    details: {
      rule_id: decisionType,
      normalized_decision: {
        id: `contract:intelligence:${issueId}`,
      },
    },
    ...overrides,
  };
}

type RecordedActivity = {
  organization_id: string;
  project_id: string | null;
  entity_type: string;
  entity_id: string;
  event_type: string;
  changed_by: string | null;
  old_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
};

/** Activity committed by publish_validation_run (not delivered after commit). */
function activityEvents(db: MockDatabase): RecordedActivity[] {
  return db.activity as unknown as RecordedActivity[];
}

function persistedOpenFindings(db: MockDatabase) {
  return db.findings.filter((finding) => finding.run_id === RUN_ID && finding.status === 'open');
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(logActivityEvent).mockResolvedValue({ ok: true, id: 'activity-1' });
});

describe('persistValidationRun evidence persistence', () => {
  it('extracts only UUID prefixes from compound semantic anchors', () => {
    assert.equal(
      extractUuidPrefix(`${DOCUMENT_ID}:canonical_contract_intelligence:rate_row_count`),
      DOCUMENT_ID,
    );
    assert.equal(extractUuidPrefix('canonical_contract_intelligence:rate_row_count'), null);
  });

  it('does not write compound semantic anchors into UUID evidence columns', () => {
    const anchor = `${DOCUMENT_ID}:canonical_contract_intelligence:rate_row_count`;
    const [insert] = buildEvidenceInserts(FINDING_ID, [
      evidence({
        source_document_id: DOCUMENT_ID,
        fact_id: anchor,
        field_name: 'rate_row_count',
        field_value: '46',
      }),
    ]);

    assert.equal(insert.source_document_id, DOCUMENT_ID);
    assert.equal(insert.fact_id, DOCUMENT_ID);
    assert.equal(insert.record_id, anchor);
    assert.equal(insert.field_name, 'rate_row_count');
  });

  it('preserves non-UUID semantic anchors in text fields while nulling UUID columns', () => {
    const anchor = 'canonical_contract_intelligence:rate_row_count';
    const [insert] = buildEvidenceInserts(FINDING_ID, [
      evidence({
        source_document_id: anchor,
        fact_id: anchor,
      }),
    ]);

    assert.equal(insert.source_document_id, null);
    assert.equal(insert.fact_id, null);
    assert.equal(insert.record_id, anchor);
  });
});

describe('persistValidationRun core persistence', () => {
  it('stamps the run once with its producer: deployment revision, environment and catalogue fingerprint (B8.4b)', async () => {
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'A'.repeat(40));
    vi.stubEnv('VERCEL_ENV', 'production');
    try {
      const db = new MockDatabase();
      vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
      await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');
      const run = db.runs[0];
      assert.equal(run.deployment_revision, 'a'.repeat(40));
      assert.equal(run.deployment_environment, 'production');
      assert.equal(run.rule_catalogue_fingerprint, validatorRuleCatalogueFingerprint());
      assert.match(String(run.rule_catalogue_fingerprint), /^rule-catalogue-v1:sha256:[a-f0-9]{64}$/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('records no producer when the platform reports none, rather than guessing', async () => {
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', '');
    vi.stubEnv('VERCEL_ENV', '');
    try {
      const db = new MockDatabase();
      vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
      await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');
      assert.equal(db.runs[0].deployment_revision, null);
      assert.equal(db.runs[0].deployment_environment, null);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('completes the run, updates project summary, and resolves stale findings before side effects', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    vi.mocked(syncExecutionItems).mockRejectedValueOnce(new Error('execution sync failed'));

    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');

    const run = db.runs[0];
    assert.equal(run.status, 'complete');
    assert.equal(run.findings_count, 1);
    assert.equal(run.critical_count, 1);
    assert.ok(run.completed_at);

    assert.equal(db.projects[0].validation_status, 'BLOCKED');
    assert.ok(db.projects[0].validation_summary_json);

    const stale = db.findings.find((finding) => finding.id === 'stale-finding');
    assert.equal(stale?.status, 'resolved');
    assert.ok(stale?.resolved_at);

    const snapshotOptions = vi.mocked(persistApprovalSnapshot).mock.calls[0]?.[3];
    assert.equal(snapshotOptions?.runId, RUN_ID);
    // Server-assigned ids of the published open findings.
    assert.deepEqual(snapshotOptions?.findingIds, persistedOpenFindings(db).map((finding) => finding.id));

    const resolvedEvents = activityEvents(db)
      .filter((event) => event.event_type === 'validation_finding_resolved');
    assert.equal(resolvedEvents.length, 1);
    assert.equal(resolvedEvents[0]?.entity_id, 'stale-finding');
    assert.equal(db.findings.find((finding) => finding.id === 'stale-finding')?.status, 'resolved');
    assert.deepEqual(resolvedEvents[0]?.old_value, {
      status: 'open',
      rule_id: 'FINANCIAL_NTE_EXCEEDED',
      check_key: 'FINANCIAL_NTE_EXCEEDED:old-subject',
      severity: 'critical',
      business_severity: 'critical',
      finding_disposition: 'blocker',
      affected_amount: null,
    });
    assert.equal(resolvedEvents[0]?.new_value?.status, 'resolved');
    assert.equal(resolvedEvents[0]?.new_value?.run_id, RUN_ID);
    assert.equal(resolvedEvents[0]?.new_value?.trigger_source, 'manual');
  });

  // 76ae6ce audit DL-2: a check that did not run is not evidence of resolution.
  it('a run gated at required sources resolves no finding of a pack it skipped', async () => {
    const db = new MockDatabase();
    db.findings = [validationFinding({
      id: 'ticket-finding', run_id: 'old-run', rule_id: 'TICKET_QTY_CYD_MISMATCH',
      check_key: 'TICKET_QTY_CYD_MISMATCH:t-1', subject_id: 't-1',
      linked_decision_id: 'decision-held', linked_action_id: 'item-held',
    }) as unknown as Row];
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);

    // The gated path: early packs plus required_sources, then stop.
    await persistValidationRun(PROJECT_ID, validatorResult([validationFinding({
      rule_id: 'SOURCES_NO_TICKET_DATA', check_key: 'SOURCES_NO_TICKET_DATA:project',
    })], {}, [
      'authored_rate_row_quarantine', 'human_review_integrity', 'transaction_grain_conflict',
      'canonical_truth_integrity', 'required_sources',
    ]), 'manual');

    assert.equal(db.findings.find((finding) => finding.id === 'ticket-finding')?.status, 'open');
    assert.equal(db.findings.find((finding) => finding.id === 'ticket-finding')?.resolved_at ?? null, null);
    const resolvedEvents = activityEvents(db)
      .filter((event) => event.event_type === 'validation_finding_resolved');
    assert.equal(resolvedEvents.length, 0);
    // Its decision and execution item are preserved, not dismissed or superseded.
    const decisionSync = vi.mocked(syncValidatorDecisions).mock.calls[0]?.[0];
    assert.deepEqual([...(decisionSync?.preserveDecisionIds ?? [])], ['decision-held']);
    const itemSync = vi.mocked(syncExecutionItems).mock.calls[0]?.[0];
    assert.deepEqual([...(itemSync?.preserveExecutionItemIds ?? [])], ['item-held']);
  });

  it('a failed pack resolves nothing it produces', async () => {
    const db = new MockDatabase();
    db.findings = [validationFinding({
      id: 'nte-finding', run_id: 'old-run', rule_id: 'FINANCIAL_NTE_EXCEEDED',
      check_key: 'FINANCIAL_NTE_EXCEEDED:project', subject_id: 'project',
    }) as unknown as Row];
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);

    const packs = VALIDATOR_PACKS.map((pack) => (pack === 'financial_integrity' ? 'financial_integrity:failed' : pack));
    await persistValidationRun(PROJECT_ID, validatorResult([validationFinding({})], {}, packs), 'manual');

    assert.equal(db.findings.find((finding) => finding.id === 'nte-finding')?.status, 'open');
    assert.ok(vi.mocked(persistApprovalSnapshot).mock.calls[0]?.[3]?.findingIds?.includes('nte-finding'));
  });

  it('an unmapped rule is never resolved by absence, even when every known producer completed', async () => {
    const db = new MockDatabase();
    db.findings[0] = { ...db.findings[0], rule_id: 'UNMAPPED_FUTURE_RULE', check_key: 'UNMAPPED_FUTURE_RULE:old-subject' };
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');
    assert.equal(db.findings.find((finding) => finding.id === 'stale-finding')?.status, 'open');
  });

  it('a mapped rule is resolved, with no person recorded, when its producer completed', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    await persistValidationRun(PROJECT_ID, validatorResult([validationFinding({})], {}, ['financial_integrity']), 'manual');
    const resolved = db.findings.find((finding) => finding.id === 'stale-finding');
    assert.equal(resolved?.status, 'resolved');
    assert.equal(resolved?.resolved_by_user_id, null);
  });

  it('persists N approval blockers once when their N execution items are synchronized', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    const blockerCount = 3;
    const blockers = Array.from({ length: blockerCount }, (_, index) => validationFinding({
      id: `candidate-finding-${index}`,
      rule_id: 'INVOICE_EXPOSURE_AT_RISK_AMOUNT_ZERO',
      check_key: `INVOICE_EXPOSURE_AT_RISK_AMOUNT_ZERO:invoice-${index}`,
      category: 'financial_integrity',
      subject_id: `invoice-${index}`,
      decision_eligible: true,
      action_eligible: true,
      approval_gate_effect: 'blocks_approval',
      finding_disposition: 'blocker',
      business_severity: 'critical',
    }));
    const executionItemIdsBySourceKey = new Map(
      blockers.map((finding, index) => [finding.check_key, `execution-item-${index}`]),
    );
    vi.mocked(syncExecutionItems).mockResolvedValueOnce({
      created: blockerCount,
      updated: 0,
      resolvable: 0,
      staleResolved: 0,
      suppressed: 0,
      superseded: 0,
      suppressedFindingIds: new Set(),
      executionItemIdsBySourceKey,
    });

    await persistValidationRun(
      PROJECT_ID,
      validatorResult(blockers),
      'manual',
      'user-1',
      'input-hash',
      { trigger_entity_type: 'decision', trigger_entity_id: 'decision-1' },
    );

    const snapshotCall = vi.mocked(persistApprovalSnapshot).mock.calls[0];
    assert.ok(snapshotCall);
    const [snapshotProjectId, , rollup, snapshotOptions] = snapshotCall;
    assert.equal(snapshotProjectId, PROJECT_ID);
    assert.equal(rollup.blocked_count, blockerCount);
    assert.notEqual(rollup.blocked_count, blockerCount * 2);
    assert.equal(rollup.unresolved_finding_count, blockerCount);
    assert.equal(rollup.status.label, 'Blocked');
    assert.equal(rollup.project_clear, false);
    assert.deepEqual(
      rollup.pending_actions.map((action) => ({
        id: action.id,
        status_label: action.status_label,
        due_tone: action.due_tone,
      })),
      blockers.map((finding) => ({
        id: `finding-${finding.check_key}`,
        status_label: 'Blocked',
        due_tone: 'danger',
      })),
    );

    assert.equal(snapshotOptions?.runId, RUN_ID);
    assert.equal(snapshotOptions?.createdBy, 'user-1');
    assert.deepEqual(snapshotOptions?.triggerEntity, {
      trigger_entity_type: 'decision',
      trigger_entity_id: 'decision-1',
    });
    assert.deepEqual(snapshotOptions?.findingIds, persistedOpenFindings(db).map((finding) => finding.id));

    const persisted = persistedOpenFindings(db);
    assert.equal(persisted.length, blockerCount);
    for (const [index, finding] of blockers.entries()) {
      const persistedFinding = persisted.find((row) => row.check_key === finding.check_key);
      assert.equal(persistedFinding?.linked_action_id, `execution-item-${index}`);
    }
  });

  it('emits one resolved event per stale finding without changing canonical counts', async () => {
    const db = new MockDatabase();
    db.findings.push({
      ...db.findings[0],
      id: 'stale-finding-2',
      check_key: 'FINANCIAL_NTE_EXCEEDED:other-subject',
      subject_id: 'other-subject',
    });
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);

    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');

    const resolvedEvents = activityEvents(db)
      .filter((event) => event.event_type === 'validation_finding_resolved');
    assert.deepEqual(resolvedEvents.map((event) => event.entity_id).sort(), [
      'stale-finding',
      'stale-finding-2',
    ]);
    assert.equal(db.runs[0]?.findings_count, 1);
    assert.equal(db.findings.filter((finding) => finding.status === 'resolved').length, 2);
  });

  it('propagates an automatic trigger source to the resolved event', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);

    await persistValidationRun(PROJECT_ID, validatorResult(), 'document_processed');

    const resolvedEvent = activityEvents(db)
      .find((event) => event.event_type === 'validation_finding_resolved');
    assert.equal(resolvedEvent?.new_value?.trigger_source, 'document_processed');
  });

  it('does not emit a resolved event for a finding that was already resolved', async () => {
    const db = new MockDatabase();
    db.findings[0].status = 'resolved';
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);

    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');

    const resolvedEvents = activityEvents(db)
      .filter((event) => event.event_type === 'validation_finding_resolved');
    assert.equal(resolvedEvents.length, 0);
  });

  it('does not duplicate a resolved event on a repeated validation run', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);

    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');
    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');

    const resolvedEvents = activityEvents(db)
      .filter((event) => event.event_type === 'validation_finding_resolved');
    assert.equal(resolvedEvents.length, 1);
  });

  it('emits only one resolved event when validation runs race to resolve the same finding', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);

    const outcomes = await Promise.allSettled([
      persistValidationRun(PROJECT_ID, validatorResult(), 'manual'),
      persistValidationRun(PROJECT_ID, validatorResult(), 'document_processed'),
    ]);
    // Both bound the same inputs; the second to publish read the summary the
    // first replaced, so the fence refuses it (no input changed: nothing to re-execute).
    assert.deepEqual(outcomes.map((outcome) => outcome.status).sort(), ['fulfilled', 'rejected']);
    const refusal = outcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult;
    assert.ok(refusal.reason instanceof ValidationPublicationRefusedError);
    assert.equal(refusal.reason.reason, 'refused_inputs_changed');
    assert.equal(refusal.reason.inputsChanged, false);

    const resolvedEvents = activityEvents(db)
      .filter((event) => event.event_type === 'validation_finding_resolved');
    assert.equal(resolvedEvents.length, 1);
    assert.equal(resolvedEvents[0]?.entity_id, 'stale-finding');
  });

  it('preserves the validation run completed resolved findings aggregate', async () => {
    const db = new MockDatabase();
    db.runs.push({
      id: 'old-run',
      project_id: PROJECT_ID,
      status: 'complete',
      completed_at: '2026-05-20T00:00:00.000Z',
    });
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);

    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');

    const completedEvents = activityEvents(db)
      .filter((event) => event.event_type === 'validation_run_completed');
    assert.equal(completedEvents.length, 1);
    assert.equal(completedEvents[0]?.new_value?.resolved_findings, 1);
  });

  it('emits no lifecycle event for an unchanged finding that remains open', async () => {
    const current = validationFinding({ id: 'existing-finding' });
    const db = new MockDatabase();
    db.findings = [{ ...current }];
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);

    await persistValidationRun(PROJECT_ID, validatorResult([current]), 'manual');

    const lifecycleEvents = activityEvents(db)
      .filter((event) => event.event_type === 'validation_finding_resolved'
        || event.event_type === 'validation_finding_changed');
    assert.equal(lifecycleEvents.length, 0);
    assert.equal(db.findings[0]?.status, 'open');
  });

  it('emits one changed event when a reused open finding changes severity', async () => {
    const previous = validationFinding({ id: 'existing-finding', severity: 'warning' });
    const current = validationFinding({ id: 'candidate-finding', severity: 'critical' });
    const db = new MockDatabase();
    db.findings = [{ ...previous }];
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);

    await persistValidationRun(PROJECT_ID, validatorResult([current]), 'manual');

    const changedEvents = activityEvents(db)
      .filter((event) => event.event_type === 'validation_finding_changed');
    assert.equal(changedEvents.length, 1);
    assert.equal(changedEvents[0]?.entity_id, 'existing-finding');
    assert.equal(changedEvents[0]?.old_value?.severity, 'warning');
    assert.equal(changedEvents[0]?.new_value?.severity, 'critical');
    assert.equal(db.findings[0]?.status, 'open');
  });

  it('writes publication activity in the publication, never through post-commit delivery', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    vi.mocked(logActivityEvent).mockRejectedValue(new Error('activity delivery unavailable'));

    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual', 'user-1');

    assert.equal(db.runs[0]?.status, 'complete');
    assert.equal(db.findings.find((finding) => finding.id === 'stale-finding')?.status, 'resolved');
    // Nothing was handed to best-effort delivery; the events are committed rows.
    assert.equal(vi.mocked(logActivityEvent).mock.calls.length, 0);
    assert.deepEqual(activityEvents(db).map((event) => event.event_type).sort(), [
      'validation_finding_generated', 'validation_finding_resolved', 'validation_run_completed',
    ]);
    assert.equal(db.publications[0]?.activity_event_count, 3);
  });

  it('correlates a decision-triggered snapshot and resolved event to the same run', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);

    await persistValidationRun(
      PROJECT_ID,
      validatorResult(),
      'manual',
      'user-1',
      'input-hash',
      { trigger_entity_type: 'decision', trigger_entity_id: 'decision-1' },
    );

    const snapshotOptions = vi.mocked(persistApprovalSnapshot).mock.calls[0]?.[3];
    const resolvedEvent = activityEvents(db)
      .find((event) => event.event_type === 'validation_finding_resolved');
    assert.equal(snapshotOptions?.runId, RUN_ID);
    assert.equal(snapshotOptions?.triggerEntity?.trigger_entity_id, 'decision-1');
    assert.equal(resolvedEvent?.new_value?.run_id, RUN_ID);
    assert.equal(resolvedEvent?.new_value?.trigger_source, 'manual');
    assert.equal(resolvedEvent?.entity_id, 'stale-finding');
  });

  it('closes a suppressed pricing applicability contract decision through finalizeDecision', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    db.decisions.push(contractDecision({
      id: 'pricing-decision',
      status: 'in_review',
    }));
    const reason = 'Suppressed: operator-confirmed disposal fee treatment resolves pricing applicability ambiguity.';

    await persistValidationRun(
      PROJECT_ID,
      validatorResult([], contractValidationSummary({
        suppressedIssues: [{
          issue_id: 'pricing_applicability_requires_context',
          reason,
        }],
      })),
      'override_applied',
      'user-1',
    );

    assert.equal(vi.mocked(finalizeDecision).mock.calls.length, 1);
    assert.equal(vi.mocked(finalizeDecision).mock.calls[0]?.[0].decision.id, 'pricing-decision');
    assert.equal(vi.mocked(finalizeDecision).mock.calls[0]?.[0].status, 'dismissed');
    assert.equal(vi.mocked(finalizeDecision).mock.calls[0]?.[0].operatorAction, reason);
  });

  it('closes another suppressible contract issue type without pricing-specific handling', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    db.decisions.push(contractDecision({
      id: 'fema-decision',
      issue_id: 'fema_gate_ambiguous',
      issue_type: 'fema_gate_ambiguous',
      decision_type: 'contract_intelligence:fema_gate_ambiguous',
      details: {
        rule_id: 'contract_intelligence:fema_gate_ambiguous',
        normalized_decision: {
          id: 'contract:intelligence:fema_gate_ambiguous',
        },
      },
    }));

    await persistValidationRun(
      PROJECT_ID,
      validatorResult([], contractValidationSummary({
        suppressedIssues: [{
          issue_id: 'fema_gate_ambiguous',
          reason: 'Suppressed because FEMA context is not an operational gate.',
        }],
      })),
      'override_applied',
      'user-1',
    );

    assert.equal(vi.mocked(finalizeDecision).mock.calls.length, 1);
    assert.equal(vi.mocked(finalizeDecision).mock.calls[0]?.[0].decision.id, 'fema-decision');
    assert.equal(vi.mocked(finalizeDecision).mock.calls[0]?.[0].status, 'dismissed');
  });

  it('leaves non-matching contract decisions untouched', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    db.decisions.push(contractDecision({
      id: 'pricing-decision',
      status: 'open',
    }));

    await persistValidationRun(
      PROJECT_ID,
      validatorResult([], contractValidationSummary({
        suppressedIssues: [{
          issue_id: 'fema_gate_ambiguous',
          reason: 'Suppressed because FEMA context is not an operational gate.',
        }],
      })),
      'override_applied',
      'user-1',
    );

    assert.equal(vi.mocked(finalizeDecision).mock.calls.length, 0);
  });

  it('scopes suppressed decision closure to the current project and document', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    db.decisions.push(
      contractDecision({
        id: 'other-document-decision',
        document_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      }),
      contractDecision({
        id: 'current-document-decision',
      }),
    );

    await persistValidationRun(
      PROJECT_ID,
      validatorResult([], contractValidationSummary({
        suppressedIssues: [{
          issue_id: 'pricing_applicability_requires_context',
          reason: 'Suppressed: operator-confirmed disposal fee treatment resolves pricing applicability ambiguity.',
        }],
      })),
      'override_applied',
      'user-1',
    );

    assert.equal(vi.mocked(finalizeDecision).mock.calls.length, 1);
    const closureInput = vi.mocked(finalizeDecision).mock.calls[0]?.[0];
    assert.equal(closureInput?.decision.id, 'current-document-decision');
    assert.equal(closureInput?.decision.project_id, PROJECT_ID);
    assert.equal(closureInput?.decision.document_id, DOCUMENT_ID);
  });

  it('delegates scoped linked-work cascade inputs to finalizeDecision', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    db.decisions.push(contractDecision({
      id: 'decision-with-linked-work',
      project_id: PROJECT_ID,
      document_id: DOCUMENT_ID,
      status: 'open',
      severity: 'critical',
    }));

    await persistValidationRun(
      PROJECT_ID,
      validatorResult([], contractValidationSummary({
        suppressedIssues: [{
          issue_id: 'pricing_applicability_requires_context',
          reason: 'Suppressed: operator-confirmed disposal fee treatment resolves pricing applicability ambiguity.',
        }],
      })),
      'override_applied',
      'user-1',
    );

    const closureInput = vi.mocked(finalizeDecision).mock.calls[0]?.[0];
    assert.equal(closureInput?.decision.id, 'decision-with-linked-work');
    assert.equal(closureInput?.decision.project_id, PROJECT_ID);
    assert.equal(closureInput?.decision.document_id, DOCUMENT_ID);
    assert.equal(closureInput?.organizationId, 'org-1');
    assert.equal(closureInput?.actorId, 'user-1');
    assert.equal(closureInput?.status, 'dismissed');
  });

  it('suppresses financial missing-rate findings when cross-document missing-rate exists for the same subject', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    const subjectId = 'typed:invoice-doc:invoice:line:1';

    await persistValidationRun(PROJECT_ID, validatorResult([
      validationFinding({
        id: 'financial-overlap',
        rule_id: 'FINANCIAL_INVOICE_LINE_CODE_EXISTS_IN_CONTRACT',
        check_key: `FINANCIAL_INVOICE_LINE_CODE_EXISTS_IN_CONTRACT:${subjectId}`,
        subject_type: 'invoice_line',
        subject_id: subjectId,
        field: 'rate_code',
      }),
      validationFinding({
        id: 'cross-overlap',
        rule_id: 'CROSS_DOCUMENT_CONTRACT_RATE_EXISTS',
        check_key: `CROSS_DOCUMENT_CONTRACT_RATE_EXISTS:${subjectId}`,
        subject_type: 'invoice_line',
        subject_id: subjectId,
        field: 'contract_rate',
      }),
      validationFinding({
        id: 'unrelated',
        rule_id: 'TRANSACTION_TOTAL_MATCHES_INVOICE_LINE',
        check_key: 'TRANSACTION_TOTAL_MATCHES_INVOICE_LINE:2026002::1A',
        subject_type: 'invoice_rate_group',
        subject_id: '2026002::1A',
        field: 'extended_cost',
      }),
    ]), 'manual');

    const persisted = persistedOpenFindings(db);
    assert.deepEqual(
      persisted.map((finding) => finding.rule_id).sort(),
      [
        'CROSS_DOCUMENT_CONTRACT_RATE_EXISTS',
        'TRANSACTION_TOTAL_MATCHES_INVOICE_LINE',
      ],
    );
    assert.equal(db.runs[0].findings_count, 2);
  });

  it('preserves financial missing-rate findings when no cross-document missing-rate exists for the subject', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    const subjectId = 'typed:aa3b36ac-05cd-45f4-849b-e6e40f37be28:invoice:line:1';

    await persistValidationRun(PROJECT_ID, validatorResult([
      validationFinding({
        id: 'financial-only',
        rule_id: 'FINANCIAL_INVOICE_LINE_CODE_EXISTS_IN_CONTRACT',
        check_key: `FINANCIAL_INVOICE_LINE_CODE_EXISTS_IN_CONTRACT:${subjectId}`,
        subject_type: 'invoice_line',
        subject_id: subjectId,
        field: 'rate_code',
      }),
    ]), 'manual');

    const persisted = persistedOpenFindings(db);
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].rule_id, 'FINANCIAL_INVOICE_LINE_CODE_EXISTS_IN_CONTRACT');
    assert.equal(persisted[0].subject_id, subjectId);
    assert.equal(db.runs[0].findings_count, 1);
  });

  it('does not suppress financial missing-rate findings for a different subject', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);

    await persistValidationRun(PROJECT_ID, validatorResult([
      validationFinding({
        id: 'financial-different-subject',
        rule_id: 'FINANCIAL_INVOICE_LINE_CODE_EXISTS_IN_CONTRACT',
        check_key: 'FINANCIAL_INVOICE_LINE_CODE_EXISTS_IN_CONTRACT:line-financial',
        subject_type: 'invoice_line',
        subject_id: 'line-financial',
        field: 'rate_code',
      }),
      validationFinding({
        id: 'cross-other-subject',
        rule_id: 'CROSS_DOCUMENT_CONTRACT_RATE_EXISTS',
        check_key: 'CROSS_DOCUMENT_CONTRACT_RATE_EXISTS:line-cross',
        subject_type: 'invoice_line',
        subject_id: 'line-cross',
        field: 'contract_rate',
      }),
    ]), 'manual');

    const persisted = persistedOpenFindings(db);
    assert.deepEqual(
      persisted.map((finding) => finding.rule_id).sort(),
      [
        'CROSS_DOCUMENT_CONTRACT_RATE_EXISTS',
        'FINANCIAL_INVOICE_LINE_CODE_EXISTS_IN_CONTRACT',
      ],
    );
    assert.equal(db.runs[0].findings_count, 2);
  });

  it('does not reopen an operator-cleared finding when check key and evidence are unchanged', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    // The operator closed the linked decision through the decision status route.
    db.decisions.push({ id: 'decision-resolved', status: 'resolved' });
    db.decisionFeedback.push({ id: 'feedback-1', decision_id: 'decision-resolved', created_by: 'operator-1',
      decision_status_at_feedback: 'resolved', disposition: 'resolved', is_correct: null, feedback_type: 'resolution' });
    const checkKey = 'FINANCIAL_RATE_CODE_MISSING:fact:53d74340-0000-4000-8000-000000000000:line:1';
    db.findings.push({
      id: 'resolved-rate-code',
      run_id: 'old-run',
      project_id: PROJECT_ID,
      rule_id: 'FINANCIAL_RATE_CODE_MISSING',
      check_key: checkKey,
      category: 'financial',
      severity: 'critical',
      status: 'resolved',
      subject_type: 'invoice_line',
      subject_id: 'fact:53d74340-0000-4000-8000-000000000000:line:1',
      field: 'rate_code',
      expected: 'rate code present',
      actual: null,
      variance: null,
      variance_unit: null,
      linked_decision_id: 'decision-resolved',
      resolved_at: '2026-06-12T16:03:51.000Z',
      updated_at: '2026-06-12T16:03:51.000Z',
    });
    db.evidenceRows.push({
      finding_id: 'resolved-rate-code',
      evidence_type: 'fact',
      source_document_id: DOCUMENT_ID,
      source_page: 1,
      fact_id: DOCUMENT_ID,
      record_id: 'invoice-line:1',
      field_name: 'rate_code',
      field_value: null,
      note: 'Missing rate code on invoice line 1.',
    });

    await persistValidationRun(PROJECT_ID, validatorResult([
      validationFinding({
        rule_id: 'FINANCIAL_RATE_CODE_MISSING',
        check_key: checkKey,
        subject_type: 'invoice_line',
        subject_id: 'fact:53d74340-0000-4000-8000-000000000000:line:1',
        field: 'rate_code',
        expected: 'rate code present',
        actual: null,
        variance: null,
        variance_unit: null,
        evidence: [evidence({
          source_document_id: DOCUMENT_ID,
          source_page: 1,
          fact_id: `${DOCUMENT_ID}:invoice:line:1`,
          record_id: 'invoice-line:1',
          field_name: 'rate_code',
          field_value: null,
          note: 'Missing rate code on invoice line 1.',
        })],
      }),
    ]), 'manual');

    const reopened = db.findings.filter((finding) => finding.check_key === checkKey && finding.status === 'open');
    assert.equal(reopened.length, 0);
    assert.equal(db.runs[0].findings_count, 0);
    assert.equal(db.projects[0].validation_status, 'VALIDATED');
    assert.ok(db.projects[0].validation_summary_json);
  });

  it('opens a new finding when a resolved check key has materially changed evidence', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    const checkKey = 'FINANCIAL_RATE_CODE_MISSING:fact:53d74340-0000-4000-8000-000000000000:line:1';
    db.findings.push({
      id: 'resolved-rate-code',
      run_id: 'old-run',
      project_id: PROJECT_ID,
      rule_id: 'FINANCIAL_RATE_CODE_MISSING',
      check_key: checkKey,
      category: 'financial',
      severity: 'critical',
      status: 'resolved',
      subject_type: 'invoice_line',
      subject_id: 'fact:53d74340-0000-4000-8000-000000000000:line:1',
      field: 'rate_code',
      expected: 'rate code present',
      actual: null,
      variance: null,
      variance_unit: null,
      resolved_at: '2026-06-12T16:03:51.000Z',
      updated_at: '2026-06-12T16:03:51.000Z',
    });
    db.evidenceRows.push({
      finding_id: 'resolved-rate-code',
      evidence_type: 'fact',
      source_document_id: DOCUMENT_ID,
      source_page: 1,
      fact_id: DOCUMENT_ID,
      record_id: 'invoice-line:1',
      field_name: 'rate_code',
      field_value: null,
      note: 'Missing rate code on invoice line 1.',
    });

    await persistValidationRun(PROJECT_ID, validatorResult([
      validationFinding({
        rule_id: 'FINANCIAL_RATE_CODE_MISSING',
        check_key: checkKey,
        subject_type: 'invoice_line',
        subject_id: 'fact:53d74340-0000-4000-8000-000000000000:line:1',
        field: 'rate_code',
        expected: 'rate code present',
        actual: null,
        variance: null,
        variance_unit: null,
        evidence: [evidence({
          source_document_id: DOCUMENT_ID,
          source_page: 2,
          fact_id: `${DOCUMENT_ID}:invoice:line:1`,
          record_id: 'invoice-line:1',
          field_name: 'rate_code',
          field_value: null,
          note: 'Missing rate code on invoice line 1.',
        })],
      }),
    ]), 'manual');

    const reopened = db.findings.filter((finding) => finding.check_key === checkKey && finding.status === 'open');
    assert.equal(reopened.length, 1);
    assert.equal(db.runs[0].findings_count, 1);
  });

  it('loads resolved finding history in check-key batches', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    const manyFindings = Array.from({ length: 205 }, (_, index) => validationFinding({
      id: `finding-${index}`,
      rule_id: 'INVOICE_EXPOSURE_AT_RISK_AMOUNT_ZERO',
      check_key: `INVOICE_EXPOSURE_AT_RISK_AMOUNT_ZERO:invoice-${index}`,
      subject_type: 'invoice',
      subject_id: `invoice-${index}`,
      field: 'at_risk_amount',
    }));

    await persistValidationRun(PROJECT_ID, validatorResult(manyFindings), 'manual');

    // Open findings are read whole (paged, then proven complete by the
    // database); resolved history is read in check-key batches.
    assert.deepEqual(
      db.existingFindingCheckKeyBatchSizes,
      [25, 25, 25, 25, 25, 25, 25, 25, 5],
    );
    assert.equal(db.runs[0].status, 'complete');
    assert.equal(db.runs[0].findings_count, 205);
  });

  it('does not let validator decision sync failures fail a completed run', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    vi.mocked(syncValidatorDecisions).mockRejectedValueOnce(new Error('decisions_source_check violation'));

    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');

    assert.equal(db.runs[0].status, 'complete');
    assert.equal(db.runs[0].findings_count, 1);
    assert.ok(db.runs[0].completed_at);
  });

  it('does not let approval snapshot failures fail a completed run', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    vi.mocked(persistApprovalSnapshot).mockRejectedValueOnce(new Error('project_approval_snapshots not in schema cache'));

    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');

    assert.equal(db.runs[0].status, 'complete');
    assert.equal(db.runs[0].findings_count, 1);
    assert.ok(db.runs[0].completed_at);
  });

  it('continues closing remaining decisions when one closure throws a constraint error', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    db.decisions.push(
      contractDecision({ id: 'decision-pricing', status: 'in_review' }),
      contractDecision({
        id: 'decision-fema',
        issue_id: 'fema_gate_ambiguous',
        issue_type: 'fema_gate_ambiguous',
        decision_type: 'contract_intelligence:fema_gate_ambiguous',
        details: {
          rule_id: 'contract_intelligence:fema_gate_ambiguous',
          normalized_decision: { id: 'contract:intelligence:fema_gate_ambiguous' },
        },
      }),
    );

    vi.mocked(finalizeDecision)
      .mockRejectedValueOnce(new Error('new row for relation decisions violates check constraint decisions_status_check'))
      .mockResolvedValueOnce({
        decision: { id: 'decision-fema', status: 'dismissed' },
        linkedFindingIds: [],
        linkedClosure: { closedFindingIds: [], closedWorkflowTaskIds: [], closedExecutionItemIds: [], recomputedDocumentStatus: false, errors: [] },
      });

    await persistValidationRun(
      PROJECT_ID,
      validatorResult([], contractValidationSummary({
        suppressedIssues: [
          { issue_id: 'pricing_applicability_requires_context', reason: 'pricing suppressed' },
          { issue_id: 'fema_gate_ambiguous', reason: 'fema suppressed' },
        ],
      })),
      'override_applied',
      'user-1',
    );

    assert.equal(db.runs[0].status, 'complete');
    assert.equal(vi.mocked(finalizeDecision).mock.calls.length, 2);
    assert.equal(vi.mocked(finalizeDecision).mock.calls[1]?.[0].decision.id, 'decision-fema');
    assert.equal(vi.mocked(finalizeDecision).mock.calls[1]?.[0].status, 'dismissed');
  });

  it('writes status dismissed (not suppressed) for suppressed contract decisions', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    db.decisions.push(contractDecision({ id: 'pricing-decision', status: 'open' }));

    await persistValidationRun(
      PROJECT_ID,
      validatorResult([], contractValidationSummary({
        suppressedIssues: [{ issue_id: 'pricing_applicability_requires_context', reason: 'operator confirmed' }],
      })),
      'override_applied',
      'user-1',
    );

    const call = vi.mocked(finalizeDecision).mock.calls[0]?.[0];
    assert.equal(call?.status, 'dismissed');
    assert.notEqual(call?.status, 'suppressed');
  });

  it('does not affect resolved-status closure path when no suppressed issues are present', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);

    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');

    assert.equal(db.runs[0].status, 'complete');
    assert.equal(vi.mocked(finalizeDecision).mock.calls.length, 0);
  });
});

describe('finding recurrence integrity', () => {
  const CHECK_KEY = 'FINANCIAL_INVOICE_UNIT_PRICE_MATCHES_CONTRACT_RATE:line-1';
  const recurring = (overrides: Partial<TestFinding> = {}) => validationFinding({
    id: 'candidate-unit-price',
    rule_id: 'FINANCIAL_INVOICE_UNIT_PRICE_MATCHES_CONTRACT_RATE',
    check_key: CHECK_KEY,
    subject_type: 'invoice_line',
    subject_id: 'line-1',
    field: 'unit_price',
    expected: '12.80',
    actual: '13',
    severity: 'critical',
    ...overrides,
  });
  const openRows = (db: MockDatabase) => db.findings.filter((row) => row.check_key === CHECK_KEY && row.status === 'open');
  const freshDb = () => {
    const db = new MockDatabase();
    db.findings = [];
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    return db;
  };

  it('open -> not observed -> identical recurrence: the recurrence is open again', async () => {
    const db = freshDb();
    await persistValidationRun(PROJECT_ID, validatorResult([recurring()]), 'manual', 'user-1');
    await persistValidationRun(PROJECT_ID, validatorResult([]), 'manual', 'user-1');
    assert.equal(openRows(db).length, 0);
    await persistValidationRun(PROJECT_ID, validatorResult([recurring()]), 'manual', 'user-1');
    assert.equal(openRows(db).length, 1);
    // Blocking state is computed from the corrected open state.
    assert.equal(db.projects[0].validation_status, 'BLOCKED');
    assert.equal(db.runs.at(-1)?.findings_count, 1);
  });

  it('open -> not observed for many runs -> recurrence: open again', async () => {
    const db = freshDb();
    await persistValidationRun(PROJECT_ID, validatorResult([recurring()]), 'manual');
    for (let run = 0; run < 5; run += 1) await persistValidationRun(PROJECT_ID, validatorResult([]), 'document_processed');
    await persistValidationRun(PROJECT_ID, validatorResult([recurring()]), 'document_processed');
    assert.equal(openRows(db).length, 1);
    assert.equal(db.projects[0].validation_status, 'BLOCKED');
  });

  it('records an automatic closure as not observed, never as a person', async () => {
    const db = freshDb();
    await persistValidationRun(PROJECT_ID, validatorResult([recurring()]), 'manual', 'user-1');
    await persistValidationRun(PROJECT_ID, validatorResult([]), 'manual', 'user-1');
    const closed = db.findings.find((row) => row.check_key === CHECK_KEY);
    assert.equal(closed?.status, 'resolved');
    assert.equal(closed?.resolved_by_user_id, null);
    const event = activityEvents(db)
      .find((entry) => entry.event_type === 'validation_finding_resolved');
    assert.equal(event?.changed_by, null);
    assert.equal(event?.new_value?.closure_kind, 'not_observed');
    // Attributed to the run that resolved it (the second run).
    assert.equal(event?.new_value?.run_id, db.runs.at(-1)?.id);
  });

  const clearedThrough = {
    'a decision closed with operator feedback': (db: MockDatabase, row: Row) => {
      row.linked_decision_id = 'decision-1';
      db.decisions.push({ id: 'decision-1', status: 'dismissed' });
      db.decisionFeedback.push({ id: 'feedback-1', decision_id: 'decision-1', created_by: 'operator-1',
        decision_status_at_feedback: null, disposition: 'suppress', is_correct: false, feedback_type: 'override' });
    },
    'an execution outcome': (db: MockDatabase, row: Row) => {
      row.linked_action_id = 'item-1';
      db.executionItems.push({ id: 'item-1', project_id: PROJECT_ID, outcome: 'overridden', status: 'resolved' });
    },
  } as const;

  for (const [path, clear] of Object.entries(clearedThrough)) {
    it(`open -> operator clearance (${path}) -> identical recurrence: stays cleared, history intact`, async () => {
      const db = freshDb();
      await persistValidationRun(PROJECT_ID, validatorResult([recurring()]), 'manual');
      const row = openRows(db)[0]!;
      // The operator path closes the finding and leaves its own record.
      Object.assign(row, { status: path.startsWith('a decision') ? 'dismissed' : 'resolved', resolved_by_user_id: 'operator-1',
        resolved_at: '2026-10-04T00:00:00.000Z' });
      clear(db, row);
      const before = JSON.stringify({ decisions: db.decisions, feedback: db.decisionFeedback, items: db.executionItems, row });
      await persistValidationRun(PROJECT_ID, validatorResult([recurring()]), 'manual');
      assert.equal(openRows(db).length, 0);
      assert.equal(db.projects[0].validation_status, 'VALIDATED');
      // Operator decision and audit history untouched.
      assert.equal(JSON.stringify({ decisions: db.decisions, feedback: db.decisionFeedback, items: db.executionItems,
        row: db.findings.find((entry) => entry.id === row.id) }), before);
    });
  }

  it('open -> manual rate link by an operator -> identical recurrence: stays cleared', async () => {
    const db = freshDb();
    const rateCode = (overrides: Partial<TestFinding> = {}) => recurring({ rule_id: 'FINANCIAL_RATE_CODE_MISSING',
      check_key: 'FINANCIAL_RATE_CODE_MISSING:line-1', ...overrides });
    await persistValidationRun(PROJECT_ID, validatorResult([rateCode()]), 'manual');
    const row = db.findings.find((entry) => entry.check_key === 'FINANCIAL_RATE_CODE_MISSING:line-1' && entry.status === 'open')!;
    db.rateLinks.push({ id: 'link-1', project_id: PROJECT_ID, invoice_line_subject_id: 'line-1', actor_id: 'operator-1',
      created_at: '2026-10-03T23:59:00.000Z', is_active: true });
    Object.assign(row, { status: 'resolved', resolved_by_user_id: 'operator-1', resolved_at: '2026-10-04T00:00:00.000Z' });
    await persistValidationRun(PROJECT_ID, validatorResult([rateCode()]), 'manual');
    assert.equal(db.findings.filter((entry) => entry.check_key === 'FINANCIAL_RATE_CODE_MISSING:line-1' && entry.status === 'open').length, 0);
  });

  it('a decision an operator later reopened clears nothing', async () => {
    const db = freshDb();
    await persistValidationRun(PROJECT_ID, validatorResult([recurring()]), 'manual');
    const row = openRows(db)[0]!;
    Object.assign(row, { status: 'resolved', linked_decision_id: 'decision-1', resolved_at: '2026-10-04T00:00:00.000Z' });
    db.decisions.push({ id: 'decision-1', status: 'open' });
    db.decisionFeedback.push({ id: 'feedback-1', decision_id: 'decision-1', created_by: 'operator-1',
      decision_status_at_feedback: 'resolved', disposition: 'resolved', is_correct: null, feedback_type: 'resolution' });
    await persistValidationRun(PROJECT_ID, validatorResult([recurring()]), 'manual');
    assert.equal(openRows(db).length, 1);
  });

  it('an automatically dismissed decision with no operator record clears nothing', async () => {
    const db = freshDb();
    await persistValidationRun(PROJECT_ID, validatorResult([recurring()]), 'manual');
    const row = openRows(db)[0]!;
    // Validator decision sync dismisses stale decisions on its own; that is not an operator decision.
    Object.assign(row, { status: 'resolved', linked_decision_id: 'decision-1', resolved_by_user_id: 'user-1' });
    db.decisions.push({ id: 'decision-1', status: 'dismissed', details: { active: false } });
    await persistValidationRun(PROJECT_ID, validatorResult([recurring()]), 'manual');
    assert.equal(openRows(db).length, 1);
  });

  it('a modified recurrence after operator clearance opens', async () => {
    const db = freshDb();
    await persistValidationRun(PROJECT_ID, validatorResult([recurring()]), 'manual');
    const row = openRows(db)[0]!;
    Object.assign(row, { status: 'resolved', linked_action_id: 'item-1' });
    db.executionItems.push({ id: 'item-1', project_id: PROJECT_ID, outcome: 'overridden' });
    await persistValidationRun(PROJECT_ID, validatorResult([recurring({ actual: '14' })]), 'manual');
    assert.equal(openRows(db).length, 1);
  });

  it('the shared projection the impact preview uses predicts exactly what persistence keeps open', async () => {
    const { loadHistoricalResolvedFindings, persistedOpenFindingsForResult } = await import('@/lib/validator/persistedFindingProjection');
    const db = freshDb();
    const other = validationFinding({ check_key: 'OTHER:line-2', rule_id: 'OTHER', subject_id: 'line-2' });
    const cleared = validationFinding({ check_key: 'CLEARED:line-3', rule_id: 'CLEARED', subject_id: 'line-3' });
    await persistValidationRun(PROJECT_ID, validatorResult([recurring(), other, cleared]), 'manual');
    const clearedRow = db.findings.find((entry) => entry.check_key === 'CLEARED:line-3')!;
    Object.assign(clearedRow, { status: 'resolved', linked_action_id: 'item-9' });
    db.executionItems.push({ id: 'item-9', project_id: PROJECT_ID, outcome: 'resolved' });
    await persistValidationRun(PROJECT_ID, validatorResult([other]), 'manual');

    const next = validatorResult([recurring(), other, cleared]);
    const history = await loadHistoricalResolvedFindings(PROJECT_ID, next.findings.map((finding) => finding.check_key));
    const predicted = persistedOpenFindingsForResult({ projectId: PROJECT_ID, result: next, clearedHistoryByCheckKey: history })
      .map((finding) => finding.check_key).sort();
    await persistValidationRun(PROJECT_ID, next, 'manual');
    const actual = db.findings.filter((entry) => entry.status === 'open').map((entry) => String(entry.check_key)).sort();
    assert.deepEqual(predicted, [CHECK_KEY, 'OTHER:line-2']);
    assert.deepEqual(actual, predicted);
  });
});

// Main-adapted atomic publication (20261210010000). The mock database ports
// publish_validation_run, including rollback of every table on error; the
// PostgreSQL behaviour itself is qualified by
// scripts/sql/verify-validation-run-atomic-publication.sql.
describe('atomic validation publication', () => {
  function publishedState(db: MockDatabase) {
    return structuredClone({
      findings: db.findings, evidence: db.evidenceRows,
      project: { status: db.projects[0].validation_status, summary: db.projects[0].validation_summary_json },
    });
  }

  it('a failure part way through publication changes nothing that was published', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    await persistValidationRun(PROJECT_ID, validatorResult([validationFinding({
      evidence: [evidence({ evidence_type: 'fact', field_name: 'total_amount', field_value: '10' })],
    })]), 'manual');
    const before = publishedState(db);
    const activityBefore = structuredClone(db.activity);
    const changesBefore = structuredClone(db.publicationChanges);
    vi.mocked(syncExecutionItems).mockClear();
    vi.mocked(syncValidatorDecisions).mockClear();

    db.midPublish = () => { throw Object.assign(new Error('injected failure after projection'), { code: 'XX000' }); };
    await assert.rejects(persistValidationRun(PROJECT_ID, validatorResult([validationFinding({
      severity: 'warning',
      evidence: [evidence({ evidence_type: 'fact', field_name: 'total_amount', field_value: '99' })],
    })]), 'manual'));
    assert.equal(db.runs.at(-1)?.terminal_reason, 'worker_failed');

    // Findings, their evidence and the project's published state are untouched,
    // and so are the audit records: no activity or history of an unpublished result.
    assert.deepEqual(publishedState(db), before);
    assert.deepEqual(db.activity, activityBefore);
    assert.deepEqual(db.publicationChanges, changesBefore);
    assert.equal(db.runs.at(-1)?.status, 'failed');
    assert.equal(db.publications.length, 1);
    // A failed publication never reaches downstream synchronization.
    assert.equal(vi.mocked(syncExecutionItems).mock.calls.length, 0);
    assert.equal(vi.mocked(syncValidatorDecisions).mock.calls.length, 0);
  });

  it('an attempt that read its inputs before an already published one is refused as superseded', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    // Both runs bind before either publishes; the older bound first.
    const older = await startValidationRun({ projectId: PROJECT_ID, triggerSource: 'manual' });
    const newer = await startValidationRun({ projectId: PROJECT_ID, triggerSource: 'manual' });
    await persistValidationRun(PROJECT_ID, validatorResult([validationFinding({ severity: 'warning' })]), 'manual',
      undefined, null, undefined, null, { started: newer });
    const newerState = publishedState(db);
    vi.mocked(syncValidatorDecisions).mockClear();

    const refusal = await persistValidationRun(PROJECT_ID, validatorResult([validationFinding({})]), 'manual',
      undefined, null, undefined, null, { started: older }).catch((error: unknown) => error);

    assert.ok(refusal instanceof ValidationPublicationRefusedError);
    assert.equal(refusal.reason, 'refused_superseded');
    assert.equal(refusal.supersededByRunId, newer.runId);
    assert.deepEqual(publishedState(db), newerState);
    const olderRun = db.runs.find((row) => row.id === older.runId);
    assert.equal(olderRun?.status, 'failed');
    assert.equal(olderRun?.terminal_reason, 'superseded');
    assert.equal(db.publications.at(-1)?.outcome, 'refused_superseded');
    assert.equal(vi.mocked(syncValidatorDecisions).mock.calls.length, 0);
  });

  // 20261211120000: the authority-input fence. The PostgreSQL behaviour is
  // qualified by scripts/sql/verify-validation-authority-input-fence.sql and
  // the two-session races by scripts/verify-validation-publication-concurrency.ts.
  it('binds the run before validation reads its inputs and publishes with its lease', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    const started = await startValidationRun({ projectId: PROJECT_ID, triggerSource: 'manual', inputsSnapshotHash: 'hash-1' });

    const run = db.runs.find((row) => row.id === started.runId)!;
    assert.equal(run.status, 'running');
    assert.equal(run.inputs_snapshot_hash, 'hash-1');
    assert.equal(run.lease_token, started.binding.leaseToken);
    assert.equal(started.binding.inputsAuthorityRevision, 0);
    assert.equal(started.organizationId, 'org-1');

    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual', undefined, 'hash-1', undefined, null, { started });

    assert.equal(db.runs.length, 1);
    assert.equal(run.status, 'complete');
    assert.deepEqual(run.rules_applied, validatorResult().rulesApplied);
    assert.equal(db.publications[0]?.outcome, 'published');
    assert.equal(db.publications[0]?.inputs_authority_revision, 0);
  });

  it('an input written during execution refuses the publication and changes nothing published', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    await persistValidationRun(PROJECT_ID, validatorResult([validationFinding({
      evidence: [evidence({ evidence_type: 'fact', field_name: 'total_amount', field_value: '10' })],
    })]), 'manual');
    const before = publishedState(db);
    const activityBefore = structuredClone(db.activity);
    vi.mocked(syncValidatorDecisions).mockClear();
    vi.mocked(syncExecutionItems).mockClear();

    const started = await startValidationRun({ projectId: PROJECT_ID, triggerSource: 'manual' });
    // An operator override (or an anchor, a document, a relationship) commits meanwhile.
    db.bumpInputs();
    const refusal = await persistValidationRun(PROJECT_ID, validatorResult([validationFinding({ severity: 'warning' })]), 'manual',
      undefined, null, undefined, null, { started }).catch((error: unknown) => error);

    assert.ok(refusal instanceof ValidationPublicationRefusedError);
    assert.equal(refusal.reason, 'refused_inputs_changed');
    assert.equal(refusal.inputsChanged, true);
    assert.equal(refusal.supersededByRunId, null);
    assert.deepEqual(publishedState(db), before);
    assert.deepEqual(db.activity, activityBefore);
    const run = db.runs.find((row) => row.id === started.runId);
    assert.equal(run?.status, 'failed');
    assert.equal(run?.terminal_reason, 'inputs_changed');
    assert.equal(db.publications.at(-1)?.outcome, 'refused_inputs_changed');
    assert.equal(db.publications.at(-1)?.decided_authority_revision, 1);
    assert.equal(vi.mocked(syncValidatorDecisions).mock.calls.length, 0);
    assert.equal(vi.mocked(syncExecutionItems).mock.calls.length, 0);

    // The re-execution binds the new revision and publishes.
    const again = await startValidationRun({ projectId: PROJECT_ID, triggerSource: 'manual' });
    assert.equal(again.binding.inputsAuthorityRevision, 1);
    const result = await persistValidationRun(PROJECT_ID, validatorResult([validationFinding({ severity: 'warning' })]), 'manual',
      undefined, null, undefined, null, { started: again });
    assert.equal(result.publication.status, 'published');
  });

  it('a worker whose lease expired publishes nothing', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    const started = await startValidationRun({ projectId: PROJECT_ID, triggerSource: 'manual' });
    db.runs.find((row) => row.id === started.runId)!.lease_expires_at = '2000-01-01T00:00:00.000Z';

    const refusal = await persistValidationRun(PROJECT_ID, validatorResult(), 'manual',
      undefined, null, undefined, null, { started }).catch((error: unknown) => error);

    assert.ok(refusal instanceof ValidationPublicationRefusedError);
    assert.equal(refusal.reason, 'refused_lease_expired');
    assert.equal(db.projects[0]?.validation_status, null);
    assert.equal(db.runs[0]?.terminal_reason, 'lease_expired');
    assert.equal(db.findings.find((row) => row.id === 'stale-finding')?.status, 'open');
  });

  it('a run whose binding fails is failed, never left running', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    const rpc = db.rpc.bind(db);
    db.rpc = async (name, args) => (name === 'mark_validation_inputs_read'
      ? { data: null, error: { code: '55000', message: 'validation_run_not_bindable' } }
      : rpc(name, args));

    await assert.rejects(startValidationRun({ projectId: PROJECT_ID, triggerSource: 'manual' }), /validation_run_not_bindable/);
    assert.equal(db.runs[0]?.status, 'failed');
    assert.equal(db.runs[0]?.terminal_reason, 'worker_failed');
  });

  it('an exact replay after a lost response applies nothing again and records no activity twice', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    const rpc = db.rpc.bind(db);
    let lost = false;
    db.rpc = async (name, args) => {
      const response = await rpc(name, args);
      if (name === 'publish_validation_run' && !lost) {
        lost = true;
        // Committed, but the response never arrived (no SQLSTATE).
        return { data: null, error: { code: '', message: 'fetch failed' } };
      }
      return response;
    };

    const result = await persistValidationRun(PROJECT_ID, validatorResult([validationFinding({
      evidence: [evidence({ evidence_type: 'fact', field_name: 'total_amount', field_value: '10' })],
    })]), 'manual');

    assert.equal(result.publication.status, 'already_published');
    assert.equal(db.findings.filter((row) => row.run_id === RUN_ID).length, 1);
    assert.equal(db.evidenceRows.length, 1);
    assert.equal(db.publications.length, 1);
    // The lost response did not lose the audit: it committed with the
    // publication, exactly once, and the replay recorded nothing again.
    const generated = activityEvents(db)
      .filter((event) => event.event_type === 'validation_finding_generated');
    assert.equal(generated.length, 1);
    assert.equal(activityEvents(db).filter((event) => event.event_type === 'validation_run_completed').length, 1);
  });

  it('a person who resolves a carried finding during validation is never overridden', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    db.findings = [validationFinding({ id: 'person-finding', run_id: 'old-run' }) as unknown as Row];
    db.evidenceRows = [{ id: 'person-evidence', finding_id: 'person-finding', evidence_type: 'fact', note: 'kept' }];
    let first = true;
    db.beforePublish = () => {
      if (!first) return;
      first = false;
      // After this attempt read the finding, a person resolved it.
      Object.assign(db.findings[0]!, { status: 'resolved', resolved_by_user_id: 'user-9', resolved_at: '2026-12-10T00:00:00.000Z' });
    };

    await persistValidationRun(PROJECT_ID, validatorResult([validationFinding({ severity: 'warning' })]), 'manual');

    const person = db.findings.find((row) => row.id === 'person-finding');
    assert.equal(person?.status, 'resolved');
    assert.equal(person?.resolved_by_user_id, 'user-9');
    assert.equal(person?.severity, 'critical');
    assert.ok(db.evidenceRows.some((row) => row.id === 'person-evidence'));
    assert.equal(db.runs[0]?.status, 'complete');
  });

  it('records a downstream synchronization failure, and recovery completes it idempotently', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    vi.mocked(syncValidatorDecisions).mockRejectedValueOnce(new Error('decisions unavailable'));

    const result = await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');

    // Published, but synchronization is reported as failed, not complete.
    assert.equal(db.runs[0]?.status, 'complete');
    assert.equal(result.publication.downstream.status, 'failed');
    assert.equal(db.publications[0]?.downstream_status, 'failed');
    assert.match(String(db.publications[0]?.downstream_error), /decisions unavailable/);

    vi.mocked(syncValidatorDecisions).mockClear();
    const recovered = await recoverValidationDownstream();
    assert.deepEqual(recovered.attempted.map((entry) => entry.status), ['complete']);
    assert.equal(db.publications[0]?.downstream_status, 'complete');
    assert.equal(db.publications[0]?.downstream_attempts, 2);
    const decisionSync = vi.mocked(syncValidatorDecisions).mock.calls[0]?.[0];
    assert.equal(decisionSync?.runId, RUN_ID);
    assert.deepEqual(decisionSync?.findings.map((finding) => finding.check_key), ['FINANCIAL_UNIT_TYPE_MISMATCH:new-subject']);

    // Nothing left to recover.
    assert.deepEqual((await recoverValidationDownstream()).attempted, []);
  });

  it('a newer publication supersedes an older unfinished synchronization', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    vi.mocked(syncValidatorDecisions).mockRejectedValueOnce(new Error('decisions unavailable'));
    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');
    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');

    assert.equal(db.publications[0]?.downstream_status, 'superseded');
    assert.equal(db.publications[1]?.downstream_status, 'complete');
    assert.deepEqual((await recoverValidationDownstream()).attempted, []);
  });

  it('reports a live claim as busy in a targeted dry run and leaves its ledger intact', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    vi.mocked(syncValidatorDecisions).mockRejectedValueOnce(new Error('decisions unavailable'));
    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');
    const row = db.publications[0]!;
    Object.assign(row, { downstream_claim_token: 'live-claim', downstream_claimed_until: '2999-01-01T00:00:00.000Z' });
    const before = { ...row };
    const result = await recoverValidationDownstream({ runId: RUN_ID, dryRun: true });
    assert.deepEqual(result.attempted, [{
      runId: RUN_ID, projectId: PROJECT_ID, status: 'skipped', reason: 'busy',
    }]);
    assert.deepEqual(row, before);
  });

  it('reads every open finding past the 1000-row response cap and resolves all of them', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    const total = 2345;
    db.findings = Array.from({ length: total }, (_, index) => ({
      ...db.findings[0],
      id: `prior-${String(index).padStart(5, '0')}`,
      check_key: `FINANCIAL_NTE_EXCEEDED:subject-${index}`,
      subject_id: `subject-${index}`,
    }));

    await persistValidationRun(PROJECT_ID, validatorResult([]), 'manual');

    assert.equal(db.findings.filter((row) => row.status === 'open').length, 0);
    assert.equal(db.findings.filter((row) => row.status === 'resolved').length, total);
    assert.equal(activityEvents(db).filter((event) => event.event_type === 'validation_finding_resolved').length, total);
    assert.equal(db.publicationChanges.filter((row) => row.change_kind === 'resolved').length, total);
  });

  it('a partial read of open findings is refused, re-read, and never published as the complete population', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    db.findings.push({ ...db.findings[0], id: 'unread-finding', check_key: 'TICKET_ORPHANED_LOAD:t-1',
      rule_id: 'TICKET_ORPHANED_LOAD', subject_id: 't-1' });
    const publishes: string[] = [];
    const rpc = db.rpc.bind(db);
    db.rpc = async (name, args) => {
      const response = await rpc(name, args);
      if (name === 'publish_validation_run') publishes.push(response.error?.message ?? String((response.data as Row).status));
      return response;
    };
    // The first read misses one open finding.
    db.truncateOpenReads = 1;

    await persistValidationRun(PROJECT_ID, validatorResult([]), 'manual');

    assert.deepEqual(publishes, ['validation_publication_read_stale', 'published']);
    // The re-read saw both; both producers ran, so both resolved.
    assert.equal(db.findings.find((row) => row.id === 'unread-finding')?.status, 'resolved');
    assert.equal(db.findings.find((row) => row.id === 'stale-finding')?.status, 'resolved');
  });

  it('a read that stays partial exhausts its attempts and publishes nothing', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    db.truncateOpenReads = 100;
    const before = structuredClone({ findings: db.findings, project: db.projects[0] });

    const refusal = await persistValidationRun(PROJECT_ID, validatorResult([]), 'manual').catch((error: unknown) => error);

    assert.ok(refusal instanceof ValidationPublicationRefusedError);
    assert.equal(refusal.reason, 'stale_read_exhausted');
    assert.deepEqual(structuredClone({ findings: db.findings, project: db.projects[0] }), before);
    assert.equal(db.publications.length, 0);
    assert.equal(db.activity.length, 0);
    assert.equal(db.runs[0]?.status, 'failed');
  });

  it('attributes publication activity to the run and records the evidence a carried finding replaced', async () => {
    const db = new MockDatabase();
    db.findings = [];
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    await persistValidationRun(PROJECT_ID, validatorResult([validationFinding({
      severity: 'warning',
      evidence: [evidence({ evidence_type: 'fact', field_name: 'total_amount', field_value: '10' })],
    })]), 'manual', 'user-1');
    const firstRun = db.runs[0]!.id;
    const findingId = String(db.findings[0]!.id);

    await persistValidationRun(PROJECT_ID, validatorResult([validationFinding({
      severity: 'critical',
      evidence: [evidence({ evidence_type: 'fact', field_name: 'total_amount', field_value: '12' })],
    })]), 'document_processed', 'user-2');
    const secondRun = db.runs[1]!.id;

    const generated = activityEvents(db).find((event) => event.event_type === 'validation_finding_generated');
    assert.equal(generated?.changed_by, 'user-1');
    assert.equal(generated?.new_value?.run_id, firstRun);
    const changed = activityEvents(db).find((event) => event.event_type === 'validation_finding_changed');
    assert.equal(changed?.entity_id, findingId);
    assert.equal(changed?.changed_by, 'user-2');
    assert.equal(changed?.new_value?.run_id, secondRun);
    const completed = activityEvents(db).filter((event) => event.event_type === 'validation_run_completed');
    assert.deepEqual(completed.map((event) => [event.entity_id, event.changed_by]), [[firstRun, 'user-1'], [secondRun, 'user-2']]);

    const carried = db.publicationChanges.find((row) => row.run_id === secondRun && row.finding_id === findingId);
    assert.equal(carried?.change_kind, 'carried');
    assert.equal(carried?.previous_run_id, firstRun);
    assert.deepEqual((carried?.replaced_evidence as Row[]).map((row) => row.field_value), ['10']);
    assert.deepEqual(db.evidenceRows.filter((row) => row.finding_id === findingId).map((row) => row.field_value), ['12']);
  });

  it('overlapping recovery sweeps synchronize a publication once', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    vi.mocked(syncValidatorDecisions).mockRejectedValueOnce(new Error('decisions unavailable'));
    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');
    assert.equal(db.publications[0]?.downstream_status, 'failed');
    vi.mocked(syncValidatorDecisions).mockClear();
    vi.mocked(syncExecutionItems).mockClear();

    const [first, second] = await Promise.all([recoverValidationDownstream(), recoverValidationDownstream()]);

    const statuses = [...first.attempted, ...second.attempted].map((entry) => entry.reason ?? entry.status).sort();
    assert.ok(statuses.includes('complete'), JSON.stringify(statuses));
    assert.ok(statuses.every((status) => status === 'complete' || status === 'busy'), JSON.stringify(statuses));
    assert.equal(vi.mocked(syncValidatorDecisions).mock.calls.length, 1);
    assert.equal(vi.mocked(syncExecutionItems).mock.calls.length, 1);
    assert.equal(db.publications[0]?.downstream_status, 'complete');
    assert.equal(db.publications[0]?.downstream_claim_token, null);
  });

  it('an older synchronization stops before its next step once a newer publication is accepted', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    let checks = 0;
    db.beforeClaimCheck = (args) => {
      checks += 1;
      if (checks !== 2) return;
      // Between the older synchronization's steps, a newer publication commits
      // (publish_validation_run marks the older unfinished one superseded).
      const older = db.publications.find((row) => row.run_id === args.p_run_id)!;
      older.downstream_status = 'superseded';
      db.publications.push({ ...older, run_id: 'newer-run', downstream_status: 'pending', downstream_claim_token: null,
        downstream_claimed_until: null, downstream_updated_at: '2026-01-01T00:00:00.000Z', decided_at: db.clock() });
      db.runs.push({ id: 'newer-run', project_id: PROJECT_ID, status: 'complete', rules_applied: [...VALIDATOR_PACKS] });
    };

    const result = await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');

    assert.equal(result.publication.downstream.status, 'superseded');
    // It ran the held-link read, then stopped: no decision or execution-item step of the older result.
    assert.equal(vi.mocked(syncExecutionItems).mock.calls.length, 0);
    assert.equal(vi.mocked(syncValidatorDecisions).mock.calls.length, 0);
    // And it handed the project over at once: the newer synchronization claims without waiting.
    assert.equal(db.publications[0]?.downstream_claim_token, null);
    db.beforeClaimCheck = null;
    const recovered = await recoverValidationDownstream({ runId: 'newer-run' });
    assert.deepEqual(recovered.attempted.map((entry) => entry.status), ['complete']);
    assert.equal(vi.mocked(syncValidatorDecisions).mock.calls[0]?.[0].runId, 'newer-run');
  });

  it('a synchronization never starts while another holds the project, and is not reported complete', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');
    vi.mocked(syncValidatorDecisions).mockClear();
    // An older synchronization (superseded, still finishing a step) holds the project.
    Object.assign(db.publications[0]!, { downstream_status: 'superseded', downstream_claim_token: 'older-claim',
      downstream_claimed_until: '2999-01-01T00:00:00.000Z' });
    db.publications.push({ ...db.publications[0]!, run_id: 'newer-run', downstream_status: 'pending',
      downstream_claim_token: null, downstream_claimed_until: null });

    const outcome = await runValidationDownstream({
      projectId: PROJECT_ID,
      project: { id: PROJECT_ID, organization_id: 'org-1', name: 'Golden Project', code: 'GOLDEN' },
      runId: 'newer-run',
      effectiveResult: validatorResult(),
      findings: [],
      claimant: 'test',
      claimWaitMs: 0,
    });

    assert.equal(outcome.status, 'pending');
    assert.match(outcome.errors[0] ?? '', /holds the project/);
    assert.equal(vi.mocked(syncValidatorDecisions).mock.calls.length, 0);
    assert.equal(db.publications[1]?.downstream_status, 'pending');
  });

  it('a publishing request waits for an older synchronization to hand the project over', async () => {
    const db = new MockDatabase();
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as AdminClient);
    await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');
    Object.assign(db.publications[0]!, { downstream_status: 'pending', downstream_claim_token: 'older-claim',
      downstream_claimed_until: '2999-01-01T00:00:00.000Z' });
    let attempts = 0;
    db.beforeClaim = () => {
      attempts += 1;
      // The older holder reaches its next step, sees it is superseded and releases.
      if (attempts === 2) Object.assign(db.publications[0]!, { downstream_claim_token: null, downstream_claimed_until: null });
    };
    vi.mocked(syncValidatorDecisions).mockClear();

    const result = await persistValidationRun(PROJECT_ID, validatorResult(), 'manual');

    assert.equal(attempts, 2);
    assert.equal(result.publication.downstream.status, 'complete');
    assert.equal(db.publications[0]?.downstream_status, 'superseded');
    assert.equal(vi.mocked(syncValidatorDecisions).mock.calls.length, 1);
  });
});
