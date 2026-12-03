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

function jwt(claims: Record<string, unknown> = { role: 'service_role' }): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signed = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${signed}.${createHmac('sha256', secret!).update(signed).digest('base64url')}`;
}

function client(token = jwt()): SupabaseClient {
  return createClient('http://disposable.invalid', token, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(String(input instanceof Request ? input.url : input)
      .replace('http://disposable.invalid/rest/v1', url!.replace(/\/$/, '')), init) },
  });
}

// A same-organization member from the shared seed (authorityMutations.postgrest.test.ts).
const SEED_ORG = 'e2e00000-0000-4000-8000-000000000003';
const SEED_MEMBER = 'e2e00000-0000-4000-8000-000000000098';

/**
 * V1 R-3 (20261129020000/30000): a run becomes complete only through the
 * service-role completion function, which binds the project's current inputs
 * revision in the same transaction. A direct insert of a complete run is refused.
 */
async function completedRun(service: SupabaseClient, projectId: string, runId: string, hash: string) {
  expect((await service.from('project_validation_runs').insert({
    id: runId, project_id: projectId, triggered_by: 'manual', rule_version: 'r3', status: 'running', inputs_snapshot_hash: hash,
  })).error).toBeNull();
  const revision = (await service.from('projects').select('authority_input_revision').eq('id', projectId).single())
    .data?.authority_input_revision as number;
  const completion = await service.rpc('complete_validation_run_bound', {
    p_project_id: projectId, p_run_id: runId, p_inputs_authority_revision: revision,
    p_validation_status: 'VALIDATED', p_validation_summary: {}, p_counts: { findings_count: 0, critical_count: 0, warning_count: 0, info_count: 0 },
  });
  expect(completion.error).toBeNull();
  expect(completion.data).toBe('completed');
  return revision;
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
    expect(await completedRun(service, projectId, runId, hash)).toBe(0);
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
    expect(await completedRun(service, projectId, runId, hash)).toBe(0);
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
    expect(await completedRun(service, projectId, runId2, hash)).toBe(1);
    const { data: approval2 } = await service.from('project_approval_snapshots').insert({
      project_id: projectId, run_id: runId2, approval_status: 'approved', invoice_count: 0,
    }).select().single();
    const current = await executeApprovalActions({ projectId, organizationId, snapshot: approval2 as never });
    expect(current).toMatchObject({ approval_current: true, tasks_created: 1, tasks_updated: 1, errors: [] });
  });

  // V1 R-3 remediation (defect 1): the audit's attack through the
  // application-facing boundary. A same-organization member sets both
  // revisions to 50, then the fenced writer is called at 50. Every step is
  // refused and nothing changes.
  it('refuses member and direct service-role writes to either revision, and the forged fenced write', async () => {
    const service = client();
    const member = client(jwt({ role: 'authenticated', sub: SEED_MEMBER }));
    adminRef.current = service;
    const projectId = randomUUID();
    const runId = randomUUID();
    expect((await service.from('projects').insert({ id: projectId, organization_id: SEED_ORG, name: 'r3 ownership' })).error).toBeNull();
    expect((await service.from('project_validation_runs').insert({
      id: runId, project_id: projectId, triggered_by: 'manual', rule_version: 'r3', status: 'running', inputs_snapshot_hash: 'd'.repeat(40),
    })).error).toBeNull();
    const state = async () => ({
      project: (await service.from('projects').select('authority_input_revision, validation_status').eq('id', projectId).single()).data,
      run: (await service.from('project_validation_runs').select('status, inputs_authority_revision').eq('id', runId).single()).data,
      tasks: (await service.from('workflow_tasks').select('id').eq('project_id', projectId)).data?.length,
    });
    const before = await state();
    expect(before.run).toEqual({ status: 'running', inputs_authority_revision: null });

    // The member can see and edit the project (RLS), so each refusal is the guard, not visibility.
    const rename = await member.from('projects').update({ name: 'renamed by member' }).eq('id', projectId).select('id');
    expect(rename.error).toBeNull();
    expect(rename.data).toHaveLength(1);

    const projectRevision = await member.from('projects').update({ authority_input_revision: 50 }).eq('id', projectId);
    expect(projectRevision.error?.code).toBe('42501');
    const runRevision = await member.from('project_validation_runs').update({ inputs_authority_revision: 50 }).eq('id', runId);
    expect(runRevision.error?.code).toBe('42501');
    const both = await member.from('project_validation_runs').update({ inputs_authority_revision: 50, status: 'complete' }).eq('id', runId);
    expect(both.error?.code).toBe('42501');
    const unbound = await member.from('project_validation_runs').update({ status: 'complete' }).eq('id', runId);
    expect(unbound.error?.code).toBe('23001');
    const forgedRun = await member.from('project_validation_runs').insert({
      project_id: projectId, triggered_by: 'manual', rule_version: 'r3', status: 'complete', inputs_authority_revision: 50,
    });
    expect(forgedRun.error?.code).toBe('42501');
    const serviceDirect = await service.from('project_validation_runs').update({ inputs_authority_revision: 0, status: 'complete' }).eq('id', runId);
    expect(serviceDirect.error?.code).toBe('42501');
    const memberCompletion = await member.rpc('complete_validation_run_bound', {
      p_project_id: projectId, p_run_id: runId, p_inputs_authority_revision: 0,
      p_validation_status: 'VALIDATED', p_validation_summary: {}, p_counts: {},
    });
    expect(memberCompletion.error).not.toBeNull();
    const forged = await service.rpc('write_approval_task_fenced', {
      p_organization_id: SEED_ORG, p_project_id: projectId, p_expected_authority_revision: 50, p_task_type: 'approval_review',
      p_title: 'Forged approval', p_description: 'R-3 ownership', p_priority: 'medium', p_source_metadata: {},
    });
    expect(forged.error?.code).toBe('55000');
    expect(await state()).toEqual(before);

    // The authorized path still works: bound completion, then a current fenced write.
    const completion = await service.rpc('complete_validation_run_bound', {
      p_project_id: projectId, p_run_id: runId, p_inputs_authority_revision: 0,
      p_validation_status: 'VALIDATED', p_validation_summary: {}, p_counts: { findings_count: 0, critical_count: 0, warning_count: 0, info_count: 0 },
    });
    expect(completion.data).toBe('completed');
    const current = await service.rpc('write_approval_task_fenced', {
      p_organization_id: SEED_ORG, p_project_id: projectId, p_expected_authority_revision: 0, p_task_type: 'approval_review',
      p_title: 'Current approval', p_description: 'R-3 ownership', p_priority: 'medium', p_source_metadata: {},
    });
    expect(current.error).toBeNull();
    expect((await state()).tasks).toBe(1);
  });

  // V1 R-3 remediation (defect 3): a completion whose inputs changed is refused
  // over PostgREST (55000, not retried) and publishes nothing.
  it('refuses a stale completion without publishing project state', async () => {
    const service = client();
    adminRef.current = service;
    const projectId = randomUUID();
    const runId = randomUUID();
    expect((await service.from('projects').insert({ id: projectId, organization_id: SEED_ORG, name: 'r3 completion' })).error).toBeNull();
    expect((await service.from('project_validation_runs').insert({
      id: runId, project_id: projectId, triggered_by: 'manual', rule_version: 'r3', status: 'running', inputs_snapshot_hash: 'e'.repeat(40),
    })).error).toBeNull();
    expect((await service.from('project_validation_rule_state').insert({ project_id: projectId, rule_id: 'r3_completion_rule' })).error).toBeNull();
    const stale = await service.rpc('complete_validation_run_bound', {
      p_project_id: projectId, p_run_id: runId, p_inputs_authority_revision: 0,
      p_validation_status: 'VALIDATED', p_validation_summary: { stale: true }, p_counts: {},
    });
    expect(stale.error).toMatchObject({ code: '55000', message: 'validation_inputs_changed' });
    expect((await service.from('project_validation_runs').select('status, inputs_authority_revision').eq('id', runId).single()).data)
      .toEqual({ status: 'running', inputs_authority_revision: null });
    expect((await service.from('projects').select('validation_summary_json').eq('id', projectId).single()).data?.validation_summary_json)
      .not.toEqual({ stale: true });
  });
});
