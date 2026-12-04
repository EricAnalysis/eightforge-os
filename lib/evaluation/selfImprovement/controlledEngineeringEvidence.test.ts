import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { inspectControlledEngineeringEvidence }
  from '@/lib/evaluation/selfImprovement/controlledEngineeringEvidence';
import { SCENARIO_EVIDENCE } from '@/lib/evaluation/selfImprovement/run4Inv02Scenario';
import { buildQualificationEvidenceRef } from '@/lib/server/qualificationEvidenceRef';

const actor = { actorId: '22222222-2222-4222-8222-222222222222', platformOwner: true };
const report = SCENARIO_EVIDENCE.find((entry) => entry.id === 'E6')!;
const built = buildQualificationEvidenceRef({ reviewer: actor, kind: report.kind,
  identity: report.identity, attachedAt: '2026-12-04T00:00:00Z' });
if (!built.ok) throw new Error('scenario_reference_invalid');
const ref = built.ref;
const reportIdentity = report.identity as { commitSha: string; path: string };
const bytes = execFileSync('git', ['cat-file', 'blob', `${reportIdentity.commitSha}:${reportIdentity.path}`]);

function request(overrides: Record<string, unknown> = {}) {
  const recordDecision = vi.fn(async () => {});
  return { params: { executionContext: 'controlled_engineering_qualification' as const,
    requestId: 'scenario-run-1', actor, reference: ref,
    artifactBytes: bytes, providerId: 'anthropic', approvedProviderId: null,
    recordDecision, ...overrides }, recordDecision };
}

describe('controlled engineering evidence inspection', () => {
  it('verifies real report bytes for a platform context without disclosing them to a provider', async () => {
    const { params, recordDecision } = request();
    const result = await inspectControlledEngineeringEvidence(params);
    expect(result.status).toBe('verified');
    expect(result.reference).toEqual(ref);
    expect(result.inspectionBytes).toEqual(bytes);
    expect(result).not.toHaveProperty('providerBytes');
    expect(recordDecision).toHaveBeenCalledWith(expect.objectContaining({
      authorization: 'allowed', retrieval: 'verified', providerDisclosure: 'withheld',
      refDigestSha256: ref.refDigestSha256,
    }));
  });

  it('refuses customer context, changed references, and changed artifact bytes', async () => {
    const customer = request({ actor: { ...actor, platformOwner: false } });
    await expect(inspectControlledEngineeringEvidence(customer.params)).resolves.toMatchObject({
      status: 'blocked', reason: 'not_platform_owner' });
    const changedRef = request({ reference: { ...ref, refDigestSha256: '0'.repeat(64) } });
    await expect(inspectControlledEngineeringEvidence(changedRef.params)).resolves.toMatchObject({
      status: 'blocked', reason: 'invalid_reference' });
    const changedBytes = request({ artifactBytes: Buffer.from('different') });
    await expect(inspectControlledEngineeringEvidence(changedBytes.params)).resolves.toMatchObject({
      status: 'blocked', reason: 'digest_mismatch' });
  });

  it('requires an explicit provider-specific disclosure decision and a successful audit write', async () => {
    const allowed = request({ approvedProviderId: 'anthropic' });
    const disclosed = await inspectControlledEngineeringEvidence(allowed.params);
    expect(disclosed.status).toBe('verified');
    expect(disclosed.providerBytes).toEqual(bytes);
    const failedAudit = request({ recordDecision: async () => { throw new Error('audit_failed'); } });
    await expect(inspectControlledEngineeringEvidence(failedAudit.params)).rejects.toThrow('audit_failed');
  });
});
