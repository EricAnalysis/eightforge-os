import { beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ create: vi.fn(), reserve: vi.fn(), telemetry: vi.fn() }));
vi.mock('@/lib/server/ai/claudeClient', () => ({ getClaudeClient: () => ({ messages: { create: mock.create } }) }));
vi.mock('@/lib/server/forgewingProviderTelemetry', () => ({ recordForgewingProviderCallObservation: mock.telemetry }));
vi.mock('@/lib/server/forgewingGates', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/forgewingGates')>()),
  reserveForgewingProviderCall: mock.reserve,
}));

import { RUNTIME_VISIBLE, SCENARIO_EVIDENCE } from '@/lib/evaluation/selfImprovement/run4Inv02Scenario';
import { handleEngineeringInvestigationRequest } from '@/lib/server/engineeringInvestigationRequest';
import { buildQualificationEvidenceRef } from '@/lib/server/qualificationEvidenceRef';
import type { LoadedBoundSubmission } from '@/lib/server/ai/forgewingEngineeringInvestigation';

vi.setConfig({ testTimeout: 60_000 });

const OWNER = { actorId: '22222222-2222-4222-8222-222222222222', organizationId: '11111111-1111-4111-8111-111111111111',
  email: null, role: 'member', platformOwner: true };
const CUSTOMER = { ...OWNER, actorId: '33333333-3333-4333-8333-333333333333', platformOwner: false };
const MODEL = 'claude-engineering-test-model';
const config = { repositoryRoot: process.cwd(), repository: 'EricAnalysis/eightforge-os', runArtifactRoot: null };
// The run artifacts (E4, E5) live outside the repository; without a configured run root they are unavailable.
const inRepository = SCENARIO_EVIDENCE.filter((e) => e.id !== 'E4' && e.id !== 'E5');
const digestOf = (id: string) => {
  const entry = SCENARIO_EVIDENCE.find((e) => e.id === id)!;
  const built = buildQualificationEvidenceRef({ reviewer: OWNER, kind: entry.kind, identity: entry.identity, attachedAt: '2026-12-04T00:00:00Z' });
  if (!built.ok) throw new Error('fixture');
  return built.ref.refDigestSha256;
};

/** Supabase stand-in: prior-occurrence reads return nothing. */
const admin = {
  from: () => {
    const chain: Record<string, unknown> = { select: () => chain, in: () => chain, eq: () => chain, limit: () => chain,
      then: (resolve: (value: unknown) => unknown) => resolve({ data: [], error: null }) };
    return chain;
  },
} as never;

function deps(overrides: Record<string, unknown> = {}) {
  const recordAudit = vi.fn(async () => {});
  return { recordAudit, deps: { env: { ANTHROPIC_API_KEY: 'test-key-not-real' }, artifactConfig: config, recordAudit,
    newRequestId: () => '66666666-6666-4666-8666-666666666666', now: () => new Date('2026-12-04T00:00:00Z'), ...overrides } };
}

const body = (extra: Record<string, unknown> = {}) => ({
  question: RUNTIME_VISIBLE.operatorStatement,
  evidence: inRepository.map((e) => ({ kind: e.kind, identity: e.identity })), ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  mock.reserve.mockResolvedValue({ status: 'reserved', reservationId: 'reservation-a', usedInWindow: 0 });
  mock.telemetry.mockResolvedValue(true);
});

describe('engineering investigation request boundary', () => {
  it('refuses a customer and journals the refused attempt without touching evidence', async () => {
    const { deps: d, recordAudit } = deps();
    const result = await handleEngineeringInvestigationRequest(admin, CUSTOMER, body(), d);
    expect(result).toEqual({ status: 403, body: { ok: false, error: 'not_platform_owner' } });
    expect(recordAudit).toHaveBeenCalledTimes(1);
    expect(recordAudit).toHaveBeenCalledWith(admin, expect.objectContaining({ authorization: 'denied',
      actorId: CUSTOMER.actorId, refDigestSha256: null }), null, null);
    expect(mock.create).not.toHaveBeenCalled();
  });

  it('rejects disclosure approvals outside the evidence set and a missing evidence set', async () => {
    const { deps: d } = deps();
    expect((await handleEngineeringInvestigationRequest(admin, OWNER, body({
      providerDisclosure: { providerId: 'anthropic', approvedRefDigests: ['e'.repeat(64)] } }), d)).body)
      .toMatchObject({ error: 'disclosure_outside_evidence_set' });
    expect((await handleEngineeringInvestigationRequest(admin, OWNER, { question: 'Why?' }, d)).body)
      .toMatchObject({ error: 'evidence_required' });
  });

  it('keeps the conversation behind its own code ceiling and empty qualified-model list', async () => {
    const { deps: d } = deps();
    expect(await handleEngineeringInvestigationRequest(admin, OWNER, body(), d))
      .toMatchObject({ status: 503, body: { error: 'engineering_investigation_unqualified' } });
    const enabled = deps({ activation: () => 'enabled' });
    expect(await handleEngineeringInvestigationRequest(admin, OWNER, body({ requestedModel: MODEL }), enabled.deps))
      .toMatchObject({ status: 503, body: { error: 'engineering_model_unqualified', model: MODEL } });
    expect(mock.create).not.toHaveBeenCalled();
  });

  it('retrieves and verifies the Run 4 evidence with no provider in evidence_report mode', async () => {
    const { deps: d, recordAudit } = deps();
    const result = await handleEngineeringInvestigationRequest(admin, OWNER, body({ mode: 'evidence_report', question: undefined }), d);
    expect(result.status).toBe(200);
    const outcomes = Object.fromEntries((result.body.evidence as Array<{ refDigestSha256: string; outcome: string }>)
      .map((e) => [e.refDigestSha256, e.outcome]));
    expect(outcomes).toEqual({ [digestOf('E1')]: 'verified', [digestOf('E2')]: 'derived',
      [digestOf('E3')]: 'corroborated', [digestOf('E6')]: 'verified' });
    expect(result.body).toMatchObject({ mode: 'evidence_report', answer: null, finding: { status: 'missing' },
      proposal: { status: 'blocked', reason: 'no_investigation_run' }, priorOccurrenceSearch: { performed: true } });
    expect((recordAudit.mock.calls as unknown as Array<[unknown, unknown]>).every(([, decision]) => (decision as { authorization: string }).authorization === 'allowed')).toBe(true);
    expect((recordAudit.mock.calls as unknown as Array<[unknown, unknown]>).every(([, decision]) => (decision as { providerDisclosure: string }).providerDisclosure === 'withheld')).toBe(true);
    expect(mock.create).not.toHaveBeenCalled();
  });

  it('runs the Run 4 investigation through the real conversation loop and prepares a proposal only on its own finding', async () => {
    const E1 = digestOf('E1'); const E2 = digestOf('E2'); const E3 = digestOf('E3'); const E6 = digestOf('E6');
    const submission: LoadedBoundSubmission = {
      bound: { submissionId: '44444444-4444-4444-8444-444444444444', signalKind: 'operator_reported_improvement',
        latestTriageVersion: 0, approvedProposalDigestSha256: 'a'.repeat(64) },
      scopeView: { submissionId: '44444444-4444-4444-8444-444444444444', signalKind: 'operator_reported_improvement',
        signalCode: 'operator_reported_improvement', submittedAt: '2026-12-03T00:00:00Z', latestTriageVersion: 0,
        latestDisposition: null, approvedProposalText: null, approvedProposalDigestSha256: 'a'.repeat(64),
        proposalProviderDisclosure: 'withheld' },
      attachedRefs: [],
    };
    const toolUse = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });
    const reply = (content: unknown[], stop = 'tool_use') => ({ model: MODEL, stop_reason: stop, usage: {}, content });
    // A scripted stand-in for the model. The product code under test decides nothing from it except
    // through the server-side tools and the finding verifier.
    mock.create
      .mockResolvedValueOnce(reply([toolUse('t1', 'list_engineering_evidence', {}), toolUse('t2', 'read_bound_improvement_submission', {})]))
      .mockResolvedValueOnce(reply([toolUse('t3', 'inspect_engineering_evidence', { ref_digest: E6 }),
        toolUse('t4', 'inspect_engineering_evidence', { ref_digest: E1 }),
        toolUse('t5', 'inspect_engineering_evidence', { ref_digest: E2 }),
        toolUse('t6', 'inspect_engineering_evidence', { ref_digest: E3 })]))
      .mockResolvedValueOnce(reply([toolUse('t7', 'find_prior_engineering_occurrences', {})]))
      .mockResolvedValueOnce(reply([toolUse('t8', 'submit_engineering_finding', {
        question_understood: 'Whether the failed case shows something EightForge should change.',
        resolution_path: 'system_improvement',
        root_cause: { categories: ['model_output_nonconformance'], statement: 'The case failed verification on a cited excerpt while its classification was accepted.',
          confidence: 'probable', cites: [E6, E3] },
        observations: [{ kind: 'verification_outcome', text: 'One case failed on the excerpt check; two passed.', cites: [E6] },
          { kind: 'fact', text: 'The case contract required exact source excerpts.', cites: [E2] }],
        limitations: [{ subject: 'later-model-passed', text: 'No artifact for the later model run was authorized here.' }],
        prior_occurrences: { searched: true, submission_ids: [] },
        recommendation: { summary: 'Reduce the chance that a correct answer fails on excerpt reproduction, without changing verification.',
          cites: [E6, E2], improvement: { problem: 'Correct answers can fail when an excerpt is reproduced inexactly.',
            proposed_change: 'Provide excerpts by source position so they cannot drift; verification unchanged.',
            acceptance_criteria: ['The preserved failed case is re-qualified under a new frozen contract.'],
            non_goals: ['Changing the verifier.'], capability_scope: 'reusable_platform_capability', plan_classification: 'VERIFY' } },
      })]))
      .mockResolvedValueOnce(reply([{ type: 'text', text: 'The case failed strict verification; I prepared a proposal for triage.' }], 'end_turn'));

    const { deps: d, recordAudit } = deps({ activation: () => 'enabled', qualifiedModels: [MODEL],
      loadSubmission: async () => ({ status: 'ok', submission }),
      resolveEligibility: async () => ({ eligible: true, entitlementEventId: 'e', dataPolicyEventIds: ['p'], dailyCap: 10 }) });
    const result = await handleEngineeringInvestigationRequest(admin, OWNER, body({
      requestedModel: MODEL, submissionId: submission.bound.submissionId,
      providerDisclosure: { providerId: 'anthropic', approvedRefDigests: [E6, E2] } }), d);

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ mode: 'conversation', model: MODEL, finding: { status: 'verified' },
      proposal: { status: 'prepared', submissionId: submission.bound.submissionId, requiresConfirmation: true,
        suggestedTriage: { disposition: 'route_to_engineering', reviewedDisclosureDigestSha256: 'a'.repeat(64) },
        reviewerMustAuthor: ['rationale', 'reviewedSummary'] } });
    expect(mock.reserve).toHaveBeenCalledTimes(5);
    expect(mock.reserve.mock.calls.every(([, p]) => (p as { workflow: string }).workflow === 'engineering_investigation')).toBe(true);
    // Approved references reach the provider; the withheld manifest's content never does.
    const inspectResults = mock.create.mock.calls[2]![0].messages[4].content as Array<{ content: string }>;
    const parsed = inspectResults.map((r) => JSON.parse(r.content) as Record<string, unknown>);
    expect(parsed[0]).toMatchObject({ status: 'verified', providerDisclosure: 'approved', content: expect.any(Object) });
    expect(parsed[1]).toMatchObject({ status: 'verified', contentWithheld: 'provider_disclosure_not_approved' });
    expect(parsed[1]).not.toHaveProperty('content');
    expect(parsed[3]).toMatchObject({ status: 'corroborated', corroboratedBy: [E6] });
    // The customer-approved proposal text was withheld by the organization's data policy.
    expect(JSON.parse((mock.create.mock.calls[1]![0].messages[2].content as Array<{ content: string }>)[1]!.content))
      .toMatchObject({ approvedProposal: { withheld: 'organization_data_policy_does_not_allow_provider' } });
    expect(recordAudit).toHaveBeenCalledWith(admin, expect.objectContaining({ providerDisclosure: 'approved',
      refDigestSha256: E6, requestId: '66666666-6666-4666-8666-666666666666' }), expect.anything(), expect.anything());
  });
});
