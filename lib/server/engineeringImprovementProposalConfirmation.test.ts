import { describe, expect, it, vi } from 'vitest';

import { confirmEngineeringImprovementProposal } from '@/lib/server/engineeringImprovementProposalConfirmation';

const OWNER = { actorId: '22222222-2222-4222-8222-222222222222', email: null, role: 'member', platformOwner: true };
const SUBMISSION = '44444444-4444-4444-8444-444444444444';
const REQUEST = '66666666-6666-4666-8666-666666666666';
const identity = { repository: 'EricAnalysis/eightforge-os', commitSha: 'bac54f35b43212d960ececc06779581a284e4ef5',
  path: 'docs/audits/forgewing-run4-2026-12-03/grading-report.json', blobSha: '2dd0420ec5d207b2a7df5a7e2821eb3b1de416d9' };

function body(extra: Record<string, unknown> = {}) {
  return { confirmed: true, investigationRequestId: REQUEST, proposalDigestSha256: 'b'.repeat(64), submissionId: SUBMISSION,
    expectedTriageVersion: 0, disposition: 'route_to_engineering', capabilityScope: 'reusable_platform_capability',
    planClassification: 'VERIFY', rationale: 'Reviewed the investigation and the cited report.',
    reviewedSummary: 'Reviewer-written summary.', reviewedDisclosureDigestSha256: 'a'.repeat(64),
    evidence: [{ kind: 'acceptance_report', identity }], ...extra };
}

function services() {
  const attach = vi.fn(async () => ({ status: 'attached' as const, refId: 'ref-1',
    ref: { refDigestSha256: 'c'.repeat(64) } as never }));
  const triage = vi.fn(async () => ({ status: 'triage_recorded' as const, triageId: 'triage-1', triageVersion: 1,
    disposition: 'route_to_engineering' as const }));
  return { attach, triage };
}

describe('engineering improvement proposal confirmation', () => {
  it('writes nothing without an explicit confirmation or for a customer', async () => {
    const s = services();
    expect(await confirmEngineeringImprovementProposal({ ...body(), confirmed: 'yes' }, OWNER, s))
      .toMatchObject({ status: 400, body: { error: 'confirmation_required' } });
    expect(await confirmEngineeringImprovementProposal(body(), { ...OWNER, platformOwner: false }, s))
      .toMatchObject({ status: 403 });
    expect(s.attach).not.toHaveBeenCalled();
    expect(s.triage).not.toHaveBeenCalled();
  });

  it('attaches evidence and records the reviewer-authored triage through the existing services, traceably', async () => {
    const s = services();
    const result = await confirmEngineeringImprovementProposal(body(), OWNER, s);
    expect(result).toMatchObject({ status: 201, body: { ok: true,
      next: { action: 'generate_plan', entryPoint: 'POST /api/internal/repository-plan-runs', triageId: 'triage-1',
        requiresSeparateConfirmation: true } } });
    expect(s.attach).toHaveBeenCalledWith({ submissionId: SUBMISSION, kind: 'acceptance_report', identity }, OWNER);
    const [triageInput, reviewer] = s.triage.mock.calls[0]! as unknown as [Record<string, unknown>, unknown];
    expect(reviewer).toBe(OWNER);
    expect(triageInput).toMatchObject({ submissionId: SUBMISSION, disposition: 'route_to_engineering',
      reviewedSummary: 'Reviewer-written summary.', reviewedDisclosureDigestSha256: 'a'.repeat(64) });
    expect(triageInput.rationale).toBe(`Reviewed the investigation and the cited report.\n\n[ForgeWing engineering investigation ${REQUEST}; proposal ${'b'.repeat(64)}]`);
  });

  it('stops before triage when an evidence attachment is refused, and maps triage conflicts', async () => {
    const refused = services();
    refused.attach.mockResolvedValueOnce({ status: 'digest_conflict' } as never);
    expect(await confirmEngineeringImprovementProposal(body(), OWNER, refused))
      .toMatchObject({ status: 409, body: { error: 'evidence_digest_conflict' } });
    expect(refused.triage).not.toHaveBeenCalled();
    const stale = services();
    stale.triage.mockResolvedValueOnce({ status: 'version_conflict', currentTriageVersion: 2 } as never);
    expect(await confirmEngineeringImprovementProposal(body(), OWNER, stale))
      .toMatchObject({ status: 409, body: { error: 'triage_version_conflict' } });
  });
});
