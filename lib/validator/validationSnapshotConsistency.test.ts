import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: vi.fn() }));
vi.mock('@/lib/validator/persistValidationRun', () => ({ persistValidationRun: vi.fn() }));

import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { persistValidationRun } from '@/lib/validator/persistValidationRun';
import { loadValidatorSourceReads } from '@/lib/validator/projectValidator';
import { runValidationFlow } from '@/lib/validator/triggerProjectValidation';
import {
  MAX_VALIDATION_LOAD_ATTEMPTS,
  ValidationInputsChangedError,
  completionRefusal,
} from '@/lib/validator/validationInputsFence';

/**
 * V1 R-3 (independent audit remediation, defect 2): the strict loader's reads
 * are one validated snapshot. The project revision is read first (with the
 * project row) and again after the last input read. Only an unchanged revision
 * accepts the set. The real loader runs; the database is a stand-in whose
 * project revision follows a script, one value per read of the project row.
 * The database-level proof (real triggers and concurrent sessions) is
 * C:/Dev/eightforge-opres-evidence/r3fix/d2-*.
 */
const PROJECT_ID = 'project-1';
const ORG = 'org-1';
const AT = '2026-01-01T00:00:00.000Z';
const CONTRACT = {
  id: 'contract', project_id: PROJECT_ID, organization_id: ORG, title: 'Contract', name: 'contract.pdf', document_type: 'contract',
  document_role: null, storage_path: 'contract.pdf', created_at: AT, processing_status: 'decisioned', operational_status: 'active',
  processed_at: AT, intelligence_trace: null,
};

type Script = { revisions: (number | null)[]; failRevisionRead?: boolean };
let projectReads = 0;

function database(script: Script) {
  const project = (revision: number | null) => ({ id: PROJECT_ID, organization_id: ORG, name: 'Project', code: 'P1',
    validation_status: null, validation_summary_json: null, validation_phase: 'contract_setup', authority_input_revision: revision });
  const rows: Readonly<Record<string, readonly unknown[]>> = { documents: [CONTRACT] };
  return {
    from(table: string) {
      let columns = '';
      const chain: Record<string, unknown> = new Proxy({}, {
        get(_target, property) {
          if (property === 'then') {
            return (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows[table] ?? [], error: null }).then(resolve);
          }
          if (property === 'select') return (value: string) => { columns = value; return chain; };
          if (property === 'maybeSingle' || property === 'single') {
            return async () => {
              if (table !== 'projects') return { data: (rows[table] ?? [])[0] ?? null, error: null };
              const revisionOnly = columns === 'authority_input_revision';
              if (revisionOnly && script.failRevisionRead) return { data: null, error: { message: 'connection reset' } };
              const index = Math.min(projectReads, script.revisions.length - 1);
              projectReads += 1;
              return { data: project(script.revisions[index] ?? null), error: null };
            };
          }
          return () => chain;
        },
      });
      return chain;
    },
    rpc: async () => ({ data: [], error: null }),
  };
}

function useScript(script: Script) {
  projectReads = 0;
  vi.mocked(getSupabaseAdmin).mockReturnValue(database(script) as never);
}

describe('V1 R-3: validation inputs are one validated snapshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('stable inputs: accepted at the revision read first, confirmed by the end read', async () => {
    useScript({ revisions: [4, 4] });
    const reads = await loadValidatorSourceReads(PROJECT_ID);
    expect(reads.project.authority_input_revision).toBe(4);
    expect(projectReads).toBe(2);
  });

  it('a mutation committed before loading is simply part of the snapshot', async () => {
    useScript({ revisions: [5, 5] });
    expect((await loadValidatorSourceReads(PROJECT_ID)).project.authority_input_revision).toBe(5);
  });

  it('a mutation during loading invalidates the set; the reload is accepted at the new revision', async () => {
    useScript({ revisions: [4, 5, 5, 5] });
    const reads = await loadValidatorSourceReads(PROJECT_ID);
    expect(reads.project.authority_input_revision).toBe(5);
    expect(projectReads).toBe(4); // start+end, twice
  });

  it(`inputs that keep changing are refused after ${MAX_VALIDATION_LOAD_ATTEMPTS} attempts`, async () => {
    useScript({ revisions: [1, 2, 3, 4, 5, 6, 7, 8] });
    await expect(loadValidatorSourceReads(PROJECT_ID)).rejects.toSatisfy((error: unknown) =>
      error instanceof ValidationInputsChangedError && error.reason === 'changed_during_load');
    expect(projectReads).toBe(2 * MAX_VALIDATION_LOAD_ATTEMPTS);
  });

  it('a failed end revision lookup fails closed', async () => {
    useScript({ revisions: [4, 4], failRevisionRead: true });
    await expect(loadValidatorSourceReads(PROJECT_ID)).rejects.toThrow(/authority input revision/);
  });

  it('a revision that disappears at the end read is never accepted as the start revision', async () => {
    // The real column is NOT NULL; a stand-in can lose it. 4 is never accepted
    // against a different end value: the reload sees no revision at all and is
    // carried as unfenced (null), which the completion boundary refuses.
    useScript({ revisions: [4, null, null, null, null, null, null] });
    const reads = await loadValidatorSourceReads(PROJECT_ID);
    expect(reads.project.authority_input_revision).toBeNull();
    expect(projectReads).toBe(4);
  });

  it('missing revision (both reads unavailable) is carried as null; persistence then refuses it', async () => {
    useScript({ revisions: [null, null] });
    expect((await loadValidatorSourceReads(PROJECT_ID)).project.authority_input_revision).toBeNull();
    useScript({ revisions: [null, null] });
    vi.mocked(persistValidationRun).mockResolvedValue({ runId: 'r', effectiveResult: { status: 'VALIDATED' }, persistedFindings: [] } as never);
    await runValidationFlow({ projectId: PROJECT_ID, source: 'manual', inputsSnapshotHash: 'h' });
    expect(vi.mocked(persistValidationRun).mock.calls[0]?.[9]).toBeNull();
  });

  it('the validated revision is carried into persistence', async () => {
    useScript({ revisions: [6, 6] });
    vi.mocked(persistValidationRun).mockResolvedValue({ runId: 'r', effectiveResult: { status: 'VALIDATED' }, persistedFindings: [] } as never);
    await runValidationFlow({ projectId: PROJECT_ID, source: 'manual', inputsSnapshotHash: 'h' });
    expect(vi.mocked(persistValidationRun).mock.calls[0]?.[9]).toBe(6);
  });

  it('retry after invalidation: a completion refused for changed inputs reruns on a fresh snapshot and hash', async () => {
    useScript({ revisions: [6, 6, 7, 7] });
    vi.mocked(persistValidationRun)
      .mockRejectedValueOnce(new ValidationInputsChangedError('inputs_changed', PROJECT_ID))
      .mockResolvedValueOnce({ runId: 'r2', effectiveResult: { status: 'VALIDATED' }, persistedFindings: [] } as never);
    await runValidationFlow({ projectId: PROJECT_ID, source: 'manual', inputsSnapshotHash: 'stale-hash' });
    const calls = vi.mocked(persistValidationRun).mock.calls;
    expect(calls.length).toBe(2);
    expect(calls[0]?.[9]).toBe(6);
    expect(calls[1]?.[9]).toBe(7);
    expect(calls[1]?.[4]).not.toBe('stale-hash');
  });

  it('an admitted run is not retried: it fails through its owner', async () => {
    useScript({ revisions: [6, 6] });
    vi.mocked(persistValidationRun).mockRejectedValue(new ValidationInputsChangedError('inputs_changed', PROJECT_ID));
    await expect(runValidationFlow({ projectId: PROJECT_ID, source: 'relationship_change', inputsSnapshotHash: 'h',
      admittedRunId: 'run-a', admittedLeaseToken: 'lease' })).rejects.toBeInstanceOf(ValidationInputsChangedError);
    expect(vi.mocked(persistValidationRun).mock.calls.length).toBe(1);
  });

  it('maps only the completion functions\' stale-input refusals', () => {
    expect(completionRefusal({ code: '55000', message: 'validation_inputs_changed' }, PROJECT_ID)?.reason).toBe('inputs_changed');
    expect(completionRefusal({ code: '55000', message: 'validation_inputs_unfenced' }, PROJECT_ID)?.reason).toBe('inputs_unfenced');
    expect(completionRefusal({ code: '55000', message: 'validation_run_not_running' }, PROJECT_ID)).toBeNull();
    expect(completionRefusal({ code: '08006', message: 'validation_inputs_changed' }, PROJECT_ID)).toBeNull();
  });
});
