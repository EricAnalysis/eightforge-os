/**
 * P0-2: approval task writes over a fresh disposable PostgreSQL + PostgREST
 * stack. The persisted snapshot, run and workflow_tasks are real rows; only
 * the live validator input hash is injected to simulate source drift without
 * altering another suite's document fixtures.
 *
 * Run by scripts/qualify-gate3-contract-rate-rows.sh (or its WSL runner).
 */
import { createHmac, randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

const url = process.env.RATE_ROWS_E2E_URL;
const secret = process.env.RATE_ROWS_E2E_JWT_SECRET;
const mode = process.env.RATE_ROWS_E2E_MODE ?? 'authoritative';
const { adminRef, currentHash } = vi.hoisted(() => ({
  adminRef: { current: null as SupabaseClient | null },
  currentHash: vi.fn(),
}));

vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: () => adminRef.current }));
vi.mock('@/lib/validator/triggerProjectValidation', () => ({ loadCurrentValidationInputsSnapshotHash: currentHash }));

import { executeApprovalActions } from '@/lib/server/approvalActionEngine';

function jwt(): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signed = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role: 'service_role', exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${signed}.${createHmac('sha256', secret!).update(signed).digest('base64url')}`;
}

function client(): SupabaseClient {
  return createClient('http://disposable.invalid', jwt(), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(String(input instanceof Request ? input.url : input)
      .replace('http://disposable.invalid/rest/v1', url!.replace(/\/$/, '')), init) },
  });
}

describe.skipIf(!url || !secret || mode !== 'authoritative')('approval freshness over disposable PostgREST', () => {
  it('preserves task rows for stale manual and supplied snapshots, then executes a current approval', async () => {
    const service = client();
    adminRef.current = service;
    const organizationId = randomUUID();
    const projectId = randomUUID();
    const runId = randomUUID();
    const hash = 'a'.repeat(40);
    const changedHash = 'b'.repeat(40);

    const organization = await service.from('organizations').insert({ id: organizationId, name: 'approval freshness disposable' });
    expect(organization.error).toBeNull();
    const project = await service.from('projects').insert({ id: projectId, organization_id: organizationId, name: 'approval freshness' });
    expect(project.error).toBeNull();
    const run = await service.from('project_validation_runs').insert({
      id: runId, project_id: projectId, triggered_by: 'manual', rule_version: 'p0-2', status: 'complete',
      inputs_snapshot_hash: hash, inputs_authority_revision: 0,
    });
    expect(run.error).toBeNull();
    const { data: approval, error: approvalError } = await service.from('project_approval_snapshots').insert({
      project_id: projectId, run_id: runId, approval_status: 'approved', invoice_count: 0,
    }).select().single();
    expect(approvalError).toBeNull();
    expect(approval?.id).toBeTruthy();

    const { error: taskError } = await service.from('workflow_tasks').insert({
      organization_id: organizationId, project_id: projectId, task_type: 'approval_mark_ready',
      title: 'Prior task', description: 'Retained history', status: 'open', priority: 'medium',
      source: 'approval_engine', source_metadata: { marker: 'before' }, details: {},
    });
    expect(taskError).toBeNull();
    const tasks = async () => {
      const { data, error } = await service.from('workflow_tasks').select('*').eq('project_id', projectId).order('task_type');
      expect(error).toBeNull();
      return data ?? [];
    };
    const before = await tasks();
    expect(before).toHaveLength(1);

    currentHash.mockResolvedValue(changedHash);
    const manual = await executeApprovalActions({ projectId, organizationId });
    expect(manual).toMatchObject({ approval_current: false, approval_not_current_reason: 'inputs_changed',
      tasks_created: 0, tasks_updated: 0, actions_planned: [] });
    expect(await tasks()).toEqual(before);

    const automatic = await executeApprovalActions({ projectId, organizationId, snapshot: approval as never });
    expect(automatic).toMatchObject({ approval_current: false, approval_not_current_reason: 'inputs_changed',
      tasks_created: 0, tasks_updated: 0, actions_planned: [] });
    expect(await tasks()).toEqual(before);

    currentHash.mockResolvedValue(hash);
    const current = await executeApprovalActions({ projectId, organizationId, snapshot: approval as never });
    expect(current).toMatchObject({ approval_current: true, tasks_created: 1, tasks_updated: 1, errors: [] });
    expect(current.actions_planned.map((action) => action.action_type))
      .toEqual(['mark_project_ready', 'generate_approval_log']);
    const after = await tasks();
    expect(after).toHaveLength(2);
    expect(after.find((task) => task.task_type === 'approval_mark_ready')).toMatchObject({
      id: before[0]!.id, source: 'approval_engine', source_metadata: expect.objectContaining({ approval_status: 'approved' }),
    });
    expect(after.find((task) => task.task_type === 'approval_generate_log')).toMatchObject({
      source: 'approval_engine', status: 'open',
    });
  });

  // V1 R-3: the application-level recheck passes (inputs hash unchanged, as if
  // it ran just before the change), then a real input write bumps the project's
  // authority revision. The fenced task write must refuse and leave every
  // persisted task row unchanged.
  it('refuses an approval task write after a concurrent input change, leaving task rows unchanged', async () => {
    const service = client();
    adminRef.current = service;
    const organizationId = randomUUID();
    const projectId = randomUUID();
    const runId = randomUUID();
    const hash = 'c'.repeat(40);
    expect((await service.from('organizations').insert({ id: organizationId, name: 'r3 fence disposable' })).error).toBeNull();
    expect((await service.from('projects').insert({ id: projectId, organization_id: organizationId, name: 'r3 fence' })).error).toBeNull();
    expect((await service.from('project_validation_runs').insert({
      id: runId, project_id: projectId, triggered_by: 'manual', rule_version: 'r3', status: 'complete',
      inputs_snapshot_hash: hash, inputs_authority_revision: 0,
    })).error).toBeNull();
    const { data: approval } = await service.from('project_approval_snapshots').insert({
      project_id: projectId, run_id: runId, approval_status: 'approved', invoice_count: 0,
    }).select().single();
    const { error: taskError } = await service.from('workflow_tasks').insert({
      organization_id: organizationId, project_id: projectId, task_type: 'approval_mark_ready',
      title: 'Prior task', description: 'Retained history', status: 'open', priority: 'medium',
      source: 'approval_engine', source_metadata: { marker: 'before' }, details: {},
    });
    expect(taskError).toBeNull();
    const tasks = async () => (await service.from('workflow_tasks').select('*').eq('project_id', projectId).order('task_type')).data ?? [];
    const revision = async () => (await service.from('projects').select('authority_input_revision').eq('id', projectId).single()).data?.authority_input_revision;
    const before = await tasks();
    expect(await revision()).toBe(0);

    // A validation input changes (rule state is one of the fenced input tables).
    expect((await service.from('project_validation_rule_state').insert({ project_id: projectId, rule_id: 'r3_fence_rule' })).error).toBeNull();
    expect(await revision()).toBe(1);

    currentHash.mockResolvedValue(hash);
    const stale = await executeApprovalActions({ projectId, organizationId, snapshot: approval as never });
    expect(stale).toMatchObject({ approval_current: false, approval_not_current_reason: 'inputs_changed', tasks_created: 0, tasks_updated: 0 });
    expect(await tasks()).toEqual(before);

    // A fresh run at the new revision is current again and writes normally.
    const runId2 = randomUUID();
    expect((await service.from('project_validation_runs').insert({
      id: runId2, project_id: projectId, triggered_by: 'manual', rule_version: 'r3', status: 'complete',
      inputs_snapshot_hash: hash, inputs_authority_revision: 1,
    })).error).toBeNull();
    const { data: approval2 } = await service.from('project_approval_snapshots').insert({
      project_id: projectId, run_id: runId2, approval_status: 'approved', invoice_count: 0,
    }).select().single();
    const current = await executeApprovalActions({ projectId, organizationId, snapshot: approval2 as never });
    expect(current).toMatchObject({ approval_current: true, tasks_created: 1, tasks_updated: 1, errors: [] });
  });
});
