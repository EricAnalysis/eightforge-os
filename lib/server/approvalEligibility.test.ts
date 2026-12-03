import { describe, expect, it } from 'vitest';
import { currentApprovalEligibility, isApprovalGrantingStatus } from '@/lib/server/approvalEligibility';
import type { ProjectApprovalSnapshot } from '@/lib/server/approvalSnapshots';

// V1 operator authority integrity S4: an approval snapshot is history; it is a
// CURRENT approval only while its own run is complete and that run's inputs
// equal the project's inputs now.
const snapshot = (overrides: Partial<ProjectApprovalSnapshot> = {}) => ({
  id: 'snap-1', project_id: 'p', approval_status: 'approved', run_id: 'run-1', ...overrides,
} as ProjectApprovalSnapshot);
const deps = (o: { snap?: ProjectApprovalSnapshot | null; run?: { id: string; project_id?: string; status: string; inputs_snapshot_hash: string | null; inputs_authority_revision?: number | null } | null;
  hash?: string | Error; runError?: boolean; projectRevision?: number | null | Error }) => {
  const run = o.run === undefined ? { id: 'run-1', status: 'complete', inputs_snapshot_hash: 'h1', inputs_authority_revision: 0 } : o.run;
  return {
    readLatestSnapshot: async () => (o.snap === undefined ? snapshot() : o.snap),
    readRun: async () => { if (o.runError) throw new Error('read'); return run; },
    loadCurrentInputsHash: async () => { if (o.hash instanceof Error) throw o.hash; return o.hash ?? 'h1'; },
    // Unless a case says otherwise the project is still at the run's revision.
    readProjectRevision: async () => {
      if (o.projectRevision instanceof Error) throw o.projectRevision;
      return o.projectRevision !== undefined ? o.projectRevision : (run?.inputs_authority_revision ?? 0);
    },
  };
};

describe('approval eligibility (S4)', () => {
  it('no snapshot: nothing to be current about', async () => {
    expect(await currentApprovalEligibility('p', deps({ snap: null }))).toEqual({ current: null, snapshot: null });
  });
  it('its completed run with unchanged inputs is current, even if a later run over the same inputs wrote no snapshot', async () => {
    expect(await currentApprovalEligibility('p', deps({}))).toMatchObject({ current: true });
  });
  it('changed inputs (a correction, a new source, a precedence decision) make it not current', async () => {
    expect(await currentApprovalEligibility('p', deps({ hash: 'h2' }))).toMatchObject({ current: false, reason: 'inputs_changed' });
  });
  it('inputs the strict loader refuses make it not current', async () => {
    const refused = Object.assign(new Error('A2 authority for document d is evidence_qualified_partial'), { name: 'A2AuthorityUnavailable' });
    expect(await currentApprovalEligibility('p', deps({ hash: refused }))).toMatchObject({ current: false, reason: 'inputs_unavailable' });
  });
  it('a snapshot or run from another project is never current', async () => {
    expect(await currentApprovalEligibility('p', deps({ snap: snapshot({ project_id: 'other' }) })))
      .toMatchObject({ current: false, reason: 'snapshot_project_mismatch' });
    expect(await currentApprovalEligibility('p', deps({ run: { id: 'run-1', project_id: 'other', status: 'complete', inputs_snapshot_hash: 'h1', inputs_authority_revision: 0 } })))
      .toMatchObject({ current: false, reason: 'run_project_mismatch' });
  });
  it('a snapshot whose run is missing, not complete, or absent is not current', async () => {
    expect(await currentApprovalEligibility('p', deps({ run: { id: 'run-1', status: 'failed', inputs_snapshot_hash: 'h1', inputs_authority_revision: 0 } })))
      .toMatchObject({ current: false, reason: 'run_not_complete' });
    expect(await currentApprovalEligibility('p', deps({ run: null }))).toMatchObject({ current: false, reason: 'run_not_complete' });
    expect(await currentApprovalEligibility('p', deps({ snap: snapshot({ run_id: null }) })))
      .toMatchObject({ current: false, reason: 'snapshot_without_run' });
  });
  it('an unreadable run is not current (fail closed)', async () => {
    expect(await currentApprovalEligibility('p', deps({ runError: true }))).toMatchObject({ current: false, reason: 'read_failed' });
  });
  it('the snapshot itself is returned unchanged (history is not rewritten)', async () => {
    const snap = snapshot();
    const result = await currentApprovalEligibility('p', deps({ snap, hash: 'h2' }));
    expect(result.snapshot).toBe(snap);
  });
  it('only approving statuses grant something an action relies on', () => {
    expect(['approved', 'approved_with_exceptions'].every(isApprovalGrantingStatus)).toBe(true);
    expect(['needs_review', 'blocked', 'not_evaluated', null].some((status) => isApprovalGrantingStatus(status))).toBe(false);
  });
  // V1 R-3: an approval authorizes a write only through the fence.
  it('a run without a recorded authority revision is unfenced and not current', async () => {
    expect(await currentApprovalEligibility('p', deps({ run: { id: 'run-1', status: 'complete', inputs_snapshot_hash: 'h1' } })))
      .toMatchObject({ current: false, reason: 'inputs_unfenced' });
    expect(await currentApprovalEligibility('p', deps({ run: { id: 'run-1', status: 'complete', inputs_snapshot_hash: 'h1', inputs_authority_revision: null } })))
      .toMatchObject({ current: false, reason: 'inputs_unfenced' });
  });
  it('a current approval carries its run revision for the fenced write', async () => {
    expect(await currentApprovalEligibility('p', deps({ run: { id: 'run-1', status: 'complete', inputs_snapshot_hash: 'h1', inputs_authority_revision: 7 } })))
      .toMatchObject({ current: true, inputsAuthorityRevision: 7 });
  });
  // V1 validation publication hardening: the eligibility read applies the same
  // revision contract as the fenced writer, so it never reports current an
  // approval every fenced write would refuse.
  it('a run bound at an older revision than the project is not current, even with an unchanged inputs hash', async () => {
    expect(await currentApprovalEligibility('p', deps({ projectRevision: 1 })))
      .toMatchObject({ current: false, reason: 'inputs_changed' });
  });
  it('a stale revision is decided before the inputs are loaded', async () => {
    let loaded = false;
    const d = { ...deps({ projectRevision: 3 }), loadCurrentInputsHash: async () => { loaded = true; return 'h1'; } };
    expect(await currentApprovalEligibility('p', d)).toMatchObject({ current: false, reason: 'inputs_changed' });
    expect(loaded).toBe(false);
  });
  it('an unreadable project revision is not current (fail closed)', async () => {
    expect(await currentApprovalEligibility('p', deps({ projectRevision: new Error('read') })))
      .toMatchObject({ current: false, reason: 'read_failed' });
    expect(await currentApprovalEligibility('p', deps({ projectRevision: null })))
      .toMatchObject({ current: false, reason: 'read_failed' });
  });
  it('the run revision equal to the project revision with unchanged inputs is current', async () => {
    expect(await currentApprovalEligibility('p', deps({ run: { id: 'run-1', status: 'complete', inputs_snapshot_hash: 'h1', inputs_authority_revision: 4 }, projectRevision: 4 })))
      .toMatchObject({ current: true, inputsAuthorityRevision: 4 });
  });
  it('a current revision does not excuse changed inputs', async () => {
    expect(await currentApprovalEligibility('p', deps({ hash: 'h2', projectRevision: 0 })))
      .toMatchObject({ current: false, reason: 'inputs_changed' });
  });
});
