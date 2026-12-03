import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  actor: vi.fn(), admin: vi.fn(), run: vi.fn(), eligibility: vi.fn(),
  scopedFacts: vi.fn(), corrections: vi.fn(), diagnostics: vi.fn(), cases: vi.fn(),
}));
vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: mocks.actor }));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: mocks.admin }));
vi.mock('@/lib/server/ai/forgewingGeneralConversation', () => ({
  runForgewingGeneralConversation: mocks.run,
  ForgewingGeneralUnavailable: class ForgewingGeneralUnavailable extends Error {},
}));
vi.mock('@/lib/server/forgewingGates', () => ({ resolveForgewingWorkflowEligibility: mocks.eligibility }));
vi.mock('@/lib/server/governedScopedFactRead', () => ({
  readScopedProjectFacts: mocks.scopedFacts, readScopedProjectCorrections: mocks.corrections,
}));
vi.mock('@/lib/server/documentDiagnosticsRead', () => ({ readDocumentDiagnostics: mocks.diagnostics }));
vi.mock('@/lib/server/resolutionQueueRead', () => ({ readResolutionQueue: mocks.cases }));

import { POST } from '@/app/api/projects/[id]/forgewing/route';
import { executeForgewingReadTool } from '@/lib/server/ai/forgewingGeneralTools';
import { forgewingGeneralActivation } from '@/lib/server/ai/forgewingGeneralPolicy';

function admin(project: { id: string } | null = { id: 'project-a' },
  tableRows: Record<string, unknown[]> = {}) {
  const queries: Array<{ table: string; filters: Array<[string, unknown]> }> = [];
  const client = { from: vi.fn((table: string) => {
    const record = { table, filters: [] as Array<[string, unknown]> };
    queries.push(record);
    const query = {
      select: vi.fn(() => query),
      eq: vi.fn((key: string, value: unknown) => { record.filters.push([key, value]); return query; }),
      order: vi.fn(() => query),
      limit: vi.fn(async () => ({ data: tableRows[table] ?? (table === 'projects' ? [project] : []), error: null })),
      range: vi.fn(async () => ({ data: tableRows[table] ?? (table === 'projects' ? [project] : []), error: null })),
      maybeSingle: vi.fn(async () => ({ data: table === 'projects' ? project : null, error: null })),
    };
    return query;
  }) };
  return { client, queries };
}

const request = (body: unknown) => new Request('http://localhost/api/projects/project-a/forgewing', {
  method: 'POST', body: JSON.stringify(body),
});
const routeParams = { params: Promise.resolve({ id: 'project-a' }) };

afterEach(() => {
  vi.clearAllMocks();
});

describe('ForgeWing general investigation gate', () => {
  it('cannot be opened by an environment flag without qualification', () => {
    expect(forgewingGeneralActivation({ FORGEWING_GENERAL_INVESTIGATION_ENABLED: '1' })).toBe('disabled');
  });

  it('refuses another organization project before any provider or budget check', async () => {
    const db = admin(null);
    mocks.actor.mockResolvedValue({ ok: true, actor: { organizationId: 'org-a', actorId: 'user-a' } });
    mocks.admin.mockReturnValue(db.client);
    const response = await POST(request({ question: 'Compare projects' }), routeParams);
    expect(response.status).toBe(404);
    expect(db.queries[0]?.filters).toContainEqual(['organization_id', 'org-a']);
    expect(mocks.eligibility).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('refuses the new request contract even for an accessible project', async () => {
    const db = admin();
    mocks.actor.mockResolvedValue({ ok: true, actor: { organizationId: 'org-a', actorId: 'user-a' } });
    mocks.admin.mockReturnValue(db.client);
    const response = await POST(request({ question: 'Investigate the discrepancy', history: [] }), routeParams);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'general_investigation_unqualified' });
    expect(mocks.eligibility).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe('ForgeWing read tools', () => {
  it('never calls governed truth for a project outside the actor organization', async () => {
    const db = admin(null);
    const result = await executeForgewingReadTool({ admin: db.client as never, organizationId: 'org-a' },
      'read_project_truth', { project_id: 'other-project' });
    expect(result).toEqual({ status: 'not_found' });
    expect(db.queries[0]?.filters).toContainEqual(['organization_id', 'org-a']);
    expect(mocks.scopedFacts).not.toHaveBeenCalled();
  });

  it('preserves governed read failure instead of presenting an empty project', async () => {
    const db = admin();
    mocks.scopedFacts.mockResolvedValue({ status: 'read_failed', projectId: 'project-a', documents: [] });
    const result = await executeForgewingReadTool({ admin: db.client as never, organizationId: 'org-a' },
      'read_project_truth', { project_id: 'project-a' });
    expect(result).toEqual({ status: 'read_failed', projectId: 'project-a' });
    expect(mocks.corrections).not.toHaveBeenCalled();
  });

  it('rejects a document outside the checked project before reading diagnostics', async () => {
    const db = admin();
    const result = await executeForgewingReadTool({ admin: db.client as never, organizationId: 'org-a' },
      'read_document_diagnostics', { project_id: 'project-a', document_id: 'other-doc' });
    expect(result).toEqual({ status: 'not_found' });
    expect(db.queries[1]?.filters).toContainEqual(['project_id', 'project-a']);
    expect(db.queries[1]?.filters).toContainEqual(['organization_id', 'org-a']);
    expect(mocks.diagnostics).not.toHaveBeenCalled();
  });

  it('reports the latest failed validation attempt and only its own findings', async () => {
    const db = admin({ id: 'project-a' }, {
      project_validation_runs: [{ id: 'latest', status: 'failed', run_at: '2026-12-02' }],
      project_validation_findings: [{ id: 'finding-latest', run_id: 'latest', status: 'open' }],
    });
    const result = await executeForgewingReadTool({ admin: db.client as never, organizationId: 'org-a' },
      'read_validation', { project_id: 'project-a' });
    expect(result).toMatchObject({ status: 'ok', latestRun: { id: 'latest', status: 'failed' },
      findings: [{ id: 'finding-latest' }] });
    expect(db.queries[2]?.filters).toContainEqual(['run_id', 'latest']);
  });

  it('pages projects within the actor organization', async () => {
    const db = admin();
    const result = await executeForgewingReadTool({ admin: db.client as never, organizationId: 'org-a' },
      'list_projects', { offset: 100 });
    expect(result).toMatchObject({ status: 'ok', offset: 100 });
    expect(db.queries[0]?.filters).toContainEqual(['organization_id', 'org-a']);
  });
});
