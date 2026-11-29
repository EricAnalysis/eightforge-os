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
  hash?: string | Error; runError?: boolean }) => ({
  readLatestSnapshot: async () => (o.snap === undefined ? snapshot() : o.snap),
  readRun: async () => { if (o.runError) throw new Error('read'); return o.run === undefined ? { id: 'run-1', status: 'complete', inputs_snapshot_hash: 'h1', inputs_authority_revision: 0 } : o.run; },
  loadCurrentInputsHash: async () => { if (o.hash instanceof Error) throw o.hash; return o.hash ?? 'h1'; },
});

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
});
