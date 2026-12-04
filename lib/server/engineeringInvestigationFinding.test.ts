import { describe, expect, it } from 'vitest';

import { SCENARIO_EVIDENCE } from '@/lib/evaluation/selfImprovement/run4Inv02Scenario';
import {
  prepareImprovementProposal,
  verifyEngineeringFinding,
  type EngineeringFinding,
  type InvestigationEvidenceRecord,
  type InvestigationObservations,
} from '@/lib/server/engineeringInvestigationFinding';
import { buildQualificationEvidenceRef, type QualificationEvidenceRef } from '@/lib/server/qualificationEvidenceRef';

const actor = { actorId: '22222222-2222-4222-8222-222222222222', platformOwner: true };
const refs = Object.fromEntries(SCENARIO_EVIDENCE.map((entry) => {
  const built = buildQualificationEvidenceRef({ reviewer: actor, kind: entry.kind, identity: entry.identity,
    attachedAt: '2026-12-04T00:00:00Z' });
  if (!built.ok) throw new Error('fixture');
  return [entry.id, built.ref];
})) as Record<string, QualificationEvidenceRef>;

function record(ref: QualificationEvidenceRef, outcome: InvestigationEvidenceRecord['outcome'], contentInspected: boolean,
  contentStrings: string[] = []): InvestigationEvidenceRecord {
  return { ref, outcome, contentInspected, providerDisclosure: 'withheld', contentStrings };
}

function observed(overrides: Partial<Record<string, InvestigationEvidenceRecord>> = {},
  search: InvestigationObservations['priorOccurrenceSearch'] = { performed: true, submissionIds: new Set() }): InvestigationObservations {
  const base: Record<string, InvestigationEvidenceRecord> = {
    [refs.E6!.refDigestSha256]: record(refs.E6!, 'verified', true, ['"failClosedReason": "verifier_unsupported_excerpt" detail']),
    [refs.E3!.refDigestSha256]: record(refs.E3!, 'corroborated', false),
    [refs.E4!.refDigestSha256]: record(refs.E4!, 'unavailable', false),
  };
  for (const [key, value] of Object.entries(overrides)) if (value) base[key] = value;
  return { evidence: new Map(Object.entries(base)), priorOccurrenceSearch: search };
}

const E6 = () => refs.E6!.refDigestSha256;
const E3 = () => refs.E3!.refDigestSha256;
const E4 = () => refs.E4!.refDigestSha256;

function finding(overrides: Partial<EngineeringFinding> = {}): EngineeringFinding {
  return {
    question_understood: 'Whether a failed qualification case reflects something EightForge should change.',
    resolution_path: 'no_action_needed',
    root_cause: { categories: ['model_output_nonconformance', 'verification_working_as_designed'],
      statement: 'The verifier refused a cited excerpt; the grading report records the fail-closed reason.',
      confidence: 'established', cites: [E6()] },
    observations: [
      { kind: 'verification_outcome', text: 'The grading report records one failed case and its fail-closed reason.', cites: [E6(), E3()] },
    ],
    limitations: [{ subject: 'operator_claim', text: 'No artifact supports the later-model claim.' }],
    prior_occurrences: { searched: true, submission_ids: [] },
    recommendation: { summary: 'No engineering change; keep monitoring this failure class.', cites: [E6()], improvement: null },
    ...overrides,
  };
}

const improvement = {
  problem: 'A cited excerpt can diverge from the source text it names, so a correct answer fails verification.',
  proposed_change: 'Bind cited excerpts to source text positions before verification, leaving verification unchanged.',
  acceptance_criteria: ['A re-run of the preserved case passes without any verifier change.'],
  non_goals: ['Relaxing the excerpt verifier.'],
  capability_scope: 'reusable_platform_capability' as const,
  plan_classification: 'VERIFY' as const,
};

describe('engineering finding verification', () => {
  it('accepts a conclusion that no change is needed when it cites verified evidence', () => {
    const result = verifyEngineeringFinding(finding(), observed());
    expect(result.status).toBe('verified');
  });

  it('rejects citations the server did not verify in this investigation', () => {
    const outside = 'f'.repeat(64);
    const result = verifyEngineeringFinding(finding({
      root_cause: { ...finding().root_cause, cites: [outside] },
      observations: [{ kind: 'fact', text: 'Unretrievable run artifact says otherwise.', cites: [E4()] }],
    }), observed());
    expect(result).toMatchObject({ status: 'rejected' });
    if (result.status !== 'rejected') throw new Error('expected rejection');
    expect(result.problems).toEqual(expect.arrayContaining([
      `cites_evidence_outside_investigation:${outside}`, `cites_unverified_evidence:${E4()}`,
      'observation_without_verified_evidence:0', 'established_root_cause_without_inspected_evidence',
    ]));
  });

  it('never escalates outside the system-improvement path and requires inspected evidence on it', () => {
    const escalated = verifyEngineeringFinding(finding({ resolution_path: 'human_review',
      recommendation: { summary: 'Change it.', cites: [E6()], improvement } }), observed());
    expect(escalated).toMatchObject({ status: 'rejected', problems: ['improvement_outside_system_improvement_path'] });

    const identityOnly = verifyEngineeringFinding(finding({ resolution_path: 'system_improvement',
      root_cause: { ...finding().root_cause, confidence: 'probable', cites: [E3()] },
      recommendation: { summary: 'Change it.', cites: [E3()], improvement } }), observed());
    expect(identityOnly).toMatchObject({ status: 'rejected', problems: ['system_improvement_without_inspected_evidence'] });

    const missing = verifyEngineeringFinding(finding({ resolution_path: 'system_improvement' }), observed());
    expect(missing).toMatchObject({ status: 'rejected', problems: ['system_improvement_without_improvement'] });
  });

  it('refuses a proposal that copies artifact text and prior occurrences it never searched', () => {
    const copied = verifyEngineeringFinding(finding({ resolution_path: 'system_improvement',
      recommendation: { summary: 'See "failClosedReason": "verifier_unsupported_excerpt" detail here.', cites: [E6()], improvement } }),
    observed());
    expect(copied).toMatchObject({ status: 'rejected', problems: ['proposal_copies_artifact_text'] });

    const unsearched = verifyEngineeringFinding(finding({
      prior_occurrences: { searched: true, submission_ids: ['33333333-3333-4333-8333-333333333333'] } }),
    observed({}, { performed: false, submissionIds: new Set() }));
    expect(unsearched).toMatchObject({ status: 'rejected', problems: expect.arrayContaining([
      'prior_occurrences_claimed_without_search',
      'prior_occurrence_not_found_by_search:33333333-3333-4333-8333-333333333333',
    ]) });
  });

  it('allows insufficient evidence without citations and rejects malformed findings', () => {
    expect(verifyEngineeringFinding(finding({ resolution_path: 'insufficient_evidence',
      root_cause: { categories: ['unknown'], statement: 'Not enough evidence.', confidence: 'unresolved', cites: [] },
      observations: [{ kind: 'fact', text: 'The grading report was the only verified artifact.', cites: [E6()] }],
      recommendation: { summary: 'Attach the run artifacts.', cites: [], improvement: null } }), observed()).status).toBe('verified');
    expect(verifyEngineeringFinding({ resolution_path: 'fix_it' }, observed())).toMatchObject({ status: 'rejected' });
  });
});

describe('improvement proposal preparation', () => {
  const submission = { submissionId: '44444444-4444-4444-8444-444444444444', signalKind: 'operator_reported_improvement',
    latestTriageVersion: 0, approvedProposalDigestSha256: 'a'.repeat(64) };
  const systemImprovement = () => verifyEngineeringFinding(finding({ resolution_path: 'system_improvement',
    recommendation: { summary: 'Bind excerpts to positions.', cites: [E6()], improvement } }), observed());

  it('prepares an unexecuted triage proposal only for a verified system-improvement finding bound to a submission', () => {
    const proposal = prepareImprovementProposal({ verification: systemImprovement(), submission, observed: observed() });
    expect(proposal).toMatchObject({
      status: 'prepared', submissionId: submission.submissionId, expectedTriageVersion: 0, requiresConfirmation: true,
      suggestedTriage: { disposition: 'route_to_engineering', capabilityScope: 'reusable_platform_capability',
        planClassification: 'VERIFY', reviewedDisclosureDigestSha256: 'a'.repeat(64) },
      reviewerMustAuthor: ['rationale', 'reviewedSummary'],
      confirmEntryPoint: 'POST /api/internal/forgewing/engineering-investigation/proposal',
    });
    if (proposal.status !== 'prepared') throw new Error('expected proposal');
    expect(proposal.evidenceToAttach.map((e) => e.refDigestSha256).sort()).toEqual([E3(), E6()].sort());
    expect(proposal).not.toHaveProperty('suggestedTriage.reviewedSummary');
  });

  it('returns the next step on the chosen pathway instead of escalating', () => {
    expect(prepareImprovementProposal({ verification: verifyEngineeringFinding(finding(), observed()), submission,
      observed: observed() })).toMatchObject({ status: 'not_applicable', reason: 'resolution_path_no_action_needed' });
    expect(prepareImprovementProposal({ verification: systemImprovement(), submission: null, observed: observed() }))
      .toMatchObject({ status: 'needs_submission' });
    expect(prepareImprovementProposal({ verification: systemImprovement(),
      submission: { ...submission, approvedProposalDigestSha256: null }, observed: observed() }))
      .toMatchObject({ status: 'blocked', reason: 'operator_proposal_not_approved' });
    expect(prepareImprovementProposal({ verification: { status: 'rejected', problems: ['x'] }, submission, observed: observed() }))
      .toMatchObject({ status: 'blocked', reason: 'finding_not_verified' });
  });
});
