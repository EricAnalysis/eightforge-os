import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { readControlledRun4Evidence, recordEngineeringEvidenceAccess } from './controlledEngineeringEvidenceAccess';
import { buildQualificationEvidenceRef } from './qualificationEvidenceRef';
import { SCENARIO_EVIDENCE } from '@/lib/evaluation/selfImprovement/run4Inv02Scenario';

const actor = { actorId: '22222222-2222-4222-8222-222222222222', platformOwner: true };
const report = SCENARIO_EVIDENCE.find((item) => item.id === 'E6')!;
const built = buildQualificationEvidenceRef({ reviewer: actor, kind: report.kind,
  identity: report.identity, attachedAt: '2026-12-04T00:00:00Z' });
if (!built.ok) throw new Error('scenario_reference_invalid');
const ref = built.ref;
const reportIdentity = report.identity as { commitSha: string; path: string };
const bytes = execFileSync('git', ['cat-file', 'blob', `${reportIdentity.commitSha}:${reportIdentity.path}`]);
const admin = {} as never;

function input(overrides: Record<string, unknown> = {}) {
  const recordAudit = vi.fn(async () => {});
  return { params: { admin, actor, requestId: 'run4-investigation-1', reference: ref,
    providerId: 'anthropic', approvedProviderId: null, loadPinnedReport: () => bytes,
    recordAudit, ...overrides }, recordAudit };
}

describe('controlled Run 4 evidence access', () => {
  it('retrieves the pinned report for platform inspection and withholds provider bytes by default', async () => {
    const { params, recordAudit } = input();
    const result = await readControlledRun4Evidence(params);
    expect(result).toMatchObject({ status: 'verified', inspection: { overall: 'fail', failed: 1 } });
    expect(result).not.toHaveProperty('providerPayload');
    expect(recordAudit).toHaveBeenCalledWith(admin, expect.objectContaining({
      authorization: 'allowed', retrieval: 'verified', providerDisclosure: 'withheld',
    }), ref, bytes);
  });

  it('denies customer access, changed identities and changed bytes with an audit decision', async () => {
    const customer = input({ actor: { ...actor, platformOwner: false } });
    expect(await readControlledRun4Evidence(customer.params)).toMatchObject({ status: 'blocked', reason: 'not_platform_owner' });
    expect(customer.recordAudit).toHaveBeenCalledWith(admin, expect.objectContaining({ authorization: 'denied' }), ref, null);
    const other = input({ reference: { ...ref, refDigestSha256: '0'.repeat(64) } });
    expect(await readControlledRun4Evidence(other.params)).toMatchObject({ status: 'blocked', reason: 'invalid_reference' });
    const changed = input({ loadPinnedReport: () => Buffer.from('changed') });
    expect(await readControlledRun4Evidence(changed.params)).toMatchObject({ status: 'blocked', reason: 'digest_mismatch' });
  });

  it('requires provider-specific approval and fails closed when durable audit fails', async () => {
    const approved = input({ approvedProviderId: 'anthropic' });
    expect(await readControlledRun4Evidence(approved.params)).toMatchObject({ status: 'verified',
      providerPayload: expect.stringContaining('verifier_unsupported_excerpt') });
    const failedAudit = input({ recordAudit: async () => { throw new Error('audit_failed'); } });
    await expect(readControlledRun4Evidence(failedAudit.params)).rejects.toThrow('audit_failed');
  });

  it('persists only identities and a digest, and refuses a failed journal insert', async () => {
    const insert = vi.fn(async (_row: unknown) => ({ error: null }));
    const journal = { from: vi.fn(() => ({ insert })) };
    const decision = { executionContext: 'controlled_engineering_qualification' as const,
      requestId: 'run4-investigation-1', actorId: actor.actorId, refDigestSha256: ref.refDigestSha256,
      providerId: null, authorization: 'allowed' as const, retrieval: 'verified' as const,
      providerDisclosure: 'withheld' as const };
    await recordEngineeringEvidenceAccess(journal as never, decision, ref, bytes);
    expect(journal.from).toHaveBeenCalledWith('engineering_evidence_access_events');
    const row = insert.mock.calls[0][0] as Record<string, unknown>;
    expect(row).toMatchObject({ actor_id: actor.actorId, artifact_identity: ref.identity,
      retrieved_sha256: createHash('sha256').update(bytes).digest('hex'),
      provider_disclosure: 'withheld' });
    expect(JSON.stringify(row)).not.toContain('verifier_unsupported_excerpt');
    const failed = { from: () => ({ insert: async () => ({ error: { message: 'unavailable' } }) }) } as never;
    await expect(recordEngineeringEvidenceAccess(failed, decision, ref, bytes))
      .rejects.toThrow('engineering_evidence_audit_failed');
  });
});
