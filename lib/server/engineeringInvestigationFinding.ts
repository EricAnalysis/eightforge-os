import { z } from 'zod';

import { hashCanonical } from '@/lib/extraction/domain/hash';
import {
  TRIAGE_CAPABILITY_SCOPES,
  TRIAGE_PLAN_CLASSIFICATIONS,
  type TriageCapabilityScope,
  type TriagePlanClassification,
} from '@/lib/improvementSignalTriageContract';
import type { QualificationEvidenceRef } from '@/lib/server/qualificationEvidenceRef';

/**
 * The structured conclusion of a ForgeWing engineering investigation, and the
 * deterministic checks that decide whether it may be relied on. Pure: no
 * provider, database or clock.
 *
 * The model proposes the finding; nothing here trusts it. Every citation must
 * name evidence the server itself retrieved and verified during the same
 * investigation, an improvement may be proposed only on the system-improvement
 * path and only with inspected evidence behind it, and a proposal may never
 * copy artifact text (engineering artifacts can carry customer excerpts).
 * The taxonomy is fixed vocabulary, not a conclusion: no expected answer is
 * encoded, and "no change is needed" is a first-class outcome.
 */

export const ENGINEERING_FINDING_VERSION = 'forgewing_engineering_finding_v1' as const;

/**
 * The Human Operator Framework, in resolution order: an engineering change is
 * the last path, never the default.
 */
export const RESOLUTION_PATHS = [
  'no_action_needed',
  'existing_functionality',
  'additional_source_documents',
  'human_review',
  'engineering_investigation',
  'system_improvement',
  'insufficient_evidence',
] as const;
export type ResolutionPath = typeof RESOLUTION_PATHS[number];

export const ROOT_CAUSE_CATEGORIES = [
  'model_output_nonconformance',
  'verification_working_as_designed',
  'contract_or_prompt_gap',
  'extraction_or_parsing_defect',
  'product_logic_defect',
  'evaluation_or_fixture_gap',
  'configuration_or_environment',
  'missing_source_evidence',
  'operator_workflow',
  'unknown',
] as const;
export type RootCauseCategory = typeof ROOT_CAUSE_CATEGORIES[number];

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const cites = z.array(digest).max(12);
const text = (max: number) => z.string().trim().min(1).max(max);

export const EngineeringFindingSchema = z.object({
  question_understood: text(500),
  resolution_path: z.enum(RESOLUTION_PATHS),
  root_cause: z.object({
    categories: z.array(z.enum(ROOT_CAUSE_CATEGORIES)).min(1).max(3),
    statement: text(1200),
    confidence: z.enum(['established', 'probable', 'unresolved']),
    cites,
  }).strict(),
  observations: z.array(z.object({
    kind: z.enum(['fact', 'verification_outcome', 'historical_context', 'risk']),
    text: text(600),
    cites: cites.min(1),
  }).strict()).min(1).max(12),
  limitations: z.array(z.object({ subject: text(80), text: text(400) }).strict()).max(10),
  prior_occurrences: z.object({
    searched: z.boolean(),
    submission_ids: z.array(z.string().uuid()).max(20),
  }).strict(),
  recommendation: z.object({
    summary: text(800),
    cites,
    improvement: z.object({
      problem: text(800),
      proposed_change: text(1200),
      acceptance_criteria: z.array(text(300)).min(1).max(6),
      non_goals: z.array(text(300)).max(6),
      capability_scope: z.enum(TRIAGE_CAPABILITY_SCOPES),
      plan_classification: z.enum(TRIAGE_PLAN_CLASSIFICATIONS),
    }).strict().nullable(),
  }).strict(),
}).strict();
export type EngineeringFinding = z.infer<typeof EngineeringFindingSchema>;

/** Provider-facing JSON schema for the terminal tool (flat; no oneOf). */
export const ENGINEERING_FINDING_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['question_understood', 'resolution_path', 'root_cause', 'observations', 'limitations', 'prior_occurrences', 'recommendation'],
  properties: {
    question_understood: { type: 'string', description: 'The operator concern in your own words.' },
    resolution_path: { type: 'string', enum: [...RESOLUTION_PATHS] },
    root_cause: {
      type: 'object', additionalProperties: false, required: ['categories', 'statement', 'confidence', 'cites'],
      properties: {
        categories: { type: 'array', items: { type: 'string', enum: [...ROOT_CAUSE_CATEGORIES] } },
        statement: { type: 'string' },
        confidence: { type: 'string', enum: ['established', 'probable', 'unresolved'] },
        cites: { type: 'array', items: { type: 'string', description: 'ref_digest of verified evidence' } },
      },
    },
    observations: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['kind', 'text', 'cites'],
        properties: {
          kind: { type: 'string', enum: ['fact', 'verification_outcome', 'historical_context', 'risk'] },
          text: { type: 'string' },
          cites: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    limitations: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['subject', 'text'],
        properties: { subject: { type: 'string' }, text: { type: 'string' } } },
    },
    prior_occurrences: {
      type: 'object', additionalProperties: false, required: ['searched', 'submission_ids'],
      properties: { searched: { type: 'boolean' }, submission_ids: { type: 'array', items: { type: 'string' } } },
    },
    recommendation: {
      type: 'object', additionalProperties: false, required: ['summary', 'cites', 'improvement'],
      properties: {
        summary: { type: 'string' },
        cites: { type: 'array', items: { type: 'string' } },
        improvement: {
          type: ['object', 'null'], additionalProperties: false,
          required: ['problem', 'proposed_change', 'acceptance_criteria', 'non_goals', 'capability_scope', 'plan_classification'],
          properties: {
            problem: { type: 'string' },
            proposed_change: { type: 'string' },
            acceptance_criteria: { type: 'array', items: { type: 'string' } },
            non_goals: { type: 'array', items: { type: 'string' } },
            capability_scope: { type: 'string', enum: [...TRIAGE_CAPABILITY_SCOPES] },
            plan_classification: { type: 'string', enum: [...TRIAGE_PLAN_CLASSIFICATIONS] },
          },
        },
      },
    },
  },
});

/** What the server observed during the investigation. Built only from server-executed tool calls. */
export type InvestigationEvidenceRecord = Readonly<{
  ref: QualificationEvidenceRef;
  /** verified: bytes matched the identity; derived: taken from a verified parent; corroborated: confirmed by verified bytes. */
  outcome: 'verified' | 'derived' | 'corroborated' | 'not_corroborated' | 'unavailable' | 'digest_mismatch' | 'not_inspected';
  /** True when the server read and verified content for this reference (not identity-only). */
  contentInspected: boolean;
  providerDisclosure: 'approved' | 'withheld';
  /** Strings from verified content, for the no-copy guard. Never sent anywhere. */
  contentStrings: readonly string[];
}>;

export type InvestigationObservations = Readonly<{
  evidence: ReadonlyMap<string, InvestigationEvidenceRecord>;
  priorOccurrenceSearch: Readonly<{ performed: boolean; submissionIds: ReadonlySet<string> }>;
}>;

export type FindingVerification =
  | Readonly<{ status: 'verified'; finding: EngineeringFinding; findingDigestSha256: string }>
  | Readonly<{ status: 'rejected'; problems: readonly string[] }>;

const SUPPORTED: ReadonlySet<InvestigationEvidenceRecord['outcome']> = new Set(['verified', 'derived', 'corroborated']);
/** Minimum length of an artifact string treated as copyable content. */
const COPY_GUARD_MIN_CHARS = 24;

/** Collect string leaves of parsed JSON (or the text itself) for the no-copy guard. */
export function artifactContentStrings(content: unknown, limit = 2_000): string[] {
  const out: string[] = [];
  const visit = (value: unknown) => {
    if (out.length >= limit) return;
    if (typeof value === 'string') {
      for (const line of value.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (trimmed.length >= COPY_GUARD_MIN_CHARS) out.push(trimmed);
      }
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  };
  visit(content);
  return out;
}

export function verifyEngineeringFinding(input: unknown, observed: InvestigationObservations): FindingVerification {
  const parsed = EngineeringFindingSchema.safeParse(input);
  if (!parsed.success) {
    return { status: 'rejected', problems: parsed.error.issues.map((issue) => `invalid:${issue.path.join('.') || 'finding'}`) };
  }
  const finding = parsed.data;
  const problems: string[] = [];
  const supported = (ref: string) => SUPPORTED.has(observed.evidence.get(ref)?.outcome ?? 'not_inspected');
  const inspected = (ref: string) => observed.evidence.get(ref)?.contentInspected === true && supported(ref);
  const allCites = [
    ...finding.root_cause.cites, ...finding.observations.flatMap((o) => o.cites), ...finding.recommendation.cites,
  ];
  for (const ref of new Set(allCites)) {
    if (!observed.evidence.has(ref)) problems.push(`cites_evidence_outside_investigation:${ref}`);
    else if (!supported(ref)) problems.push(`cites_unverified_evidence:${ref}`);
  }
  finding.observations.forEach((observation, index) => {
    if (!observation.cites.some(supported)) problems.push(`observation_without_verified_evidence:${index}`);
  });
  if (finding.root_cause.confidence === 'established' && !finding.root_cause.cites.some(inspected)) {
    problems.push('established_root_cause_without_inspected_evidence');
  }
  const improvement = finding.recommendation.improvement;
  if (finding.resolution_path === 'system_improvement') {
    if (!improvement) problems.push('system_improvement_without_improvement');
    if (finding.root_cause.confidence === 'unresolved') problems.push('system_improvement_with_unresolved_root_cause');
    if (![...finding.root_cause.cites, ...finding.recommendation.cites].some(inspected)) {
      problems.push('system_improvement_without_inspected_evidence');
    }
  } else if (improvement) {
    // Never escalate by default: only the system-improvement path proposes a change.
    problems.push('improvement_outside_system_improvement_path');
  }
  if (finding.resolution_path !== 'insufficient_evidence' && allCites.length === 0) {
    problems.push('conclusion_without_evidence');
  }
  if (finding.prior_occurrences.searched && !observed.priorOccurrenceSearch.performed) {
    problems.push('prior_occurrences_claimed_without_search');
  }
  for (const id of finding.prior_occurrences.submission_ids) {
    if (!observed.priorOccurrenceSearch.submissionIds.has(id)) problems.push(`prior_occurrence_not_found_by_search:${id}`);
  }
  if (improvement) {
    const proposalText = [improvement.problem, improvement.proposed_change, ...improvement.acceptance_criteria,
      ...improvement.non_goals, finding.recommendation.summary].join('\n');
    const copied = [...observed.evidence.values()].some((record) =>
      record.contentStrings.some((value) => proposalText.includes(value)));
    if (copied) problems.push('proposal_copies_artifact_text');
  }
  if (problems.length > 0) return { status: 'rejected', problems: [...new Set(problems)] };
  return { status: 'verified', finding, findingDigestSha256: hashCanonical({ version: ENGINEERING_FINDING_VERSION, finding }) };
}

/** The improvement submission this investigation is bound to, as the platform triage queue shows it. */
export type BoundSubmission = Readonly<{
  submissionId: string;
  signalKind: string;
  latestTriageVersion: number;
  approvedProposalDigestSha256: string | null;
}>;

export type ImprovementProposal =
  | Readonly<{
    status: 'prepared';
    proposalDigestSha256: string;
    submissionId: string;
    expectedTriageVersion: number;
    suggestedTriage: Readonly<{
      disposition: 'route_to_engineering';
      capabilityScope: TriageCapabilityScope;
      planClassification: TriagePlanClassification;
      /** Required by triage for an operator request; the reviewer must have read it. */
      reviewedDisclosureDigestSha256: string | null;
    }>;
    /** Reviewer-authored at confirmation; ForgeWing never drafts these (D-1). */
    reviewerMustAuthor: readonly ('rationale' | 'reviewedSummary')[];
    improvement: NonNullable<EngineeringFinding['recommendation']['improvement']>;
    evidenceToAttach: readonly Readonly<{ kind: string; identity: unknown; refDigestSha256: string }>[];
    findingDigestSha256: string;
    requiresConfirmation: true;
    confirmEntryPoint: string;
    planningEntryPoint: string;
  }>
  | Readonly<{
    status: 'not_applicable' | 'needs_submission' | 'blocked';
    reason: string;
    nextStep: string;
  }>;

export const ENGINEERING_PROPOSAL_CONFIRM_ENTRY_POINT = 'POST /api/internal/forgewing/engineering-investigation/proposal' as const;
export const ENGINEERING_PLANNING_ENTRY_POINT = 'POST /api/internal/repository-plan-runs' as const;

const PATH_NEXT_STEP: Readonly<Record<Exclude<ResolutionPath, 'system_improvement'>, string>> = Object.freeze({
  no_action_needed: 'No engineering change. Record the conclusion with the evidence it cites; monitor for recurrence.',
  existing_functionality: 'Resolve it with the existing EightForge workflow the finding names; no engineering request is needed.',
  additional_source_documents: 'Obtain the missing source documents and re-run the affected processing or validation.',
  human_review: 'A person must decide this through the existing review workflow; no engineering request is needed yet.',
  engineering_investigation: 'Continue the engineering investigation: attach the missing evidence named in the limitations and investigate again before proposing a change.',
  insufficient_evidence: 'The authorized evidence does not support a conclusion. Attach the evidence named in the limitations and investigate again.',
});

/**
 * Prepare (never execute) an improvement proposal for the existing platform
 * triage → Plan V2 path. Only a verified system-improvement finding bound to
 * an existing submission produces one; everything else returns the next step
 * on its own pathway.
 */
export function prepareImprovementProposal(params: Readonly<{
  verification: FindingVerification;
  submission: BoundSubmission | null;
  observed: InvestigationObservations;
}>): ImprovementProposal {
  if (params.verification.status !== 'verified') {
    return { status: 'blocked', reason: 'finding_not_verified',
      nextStep: 'The finding did not pass verification; investigate again before preparing a proposal.' };
  }
  const { finding, findingDigestSha256 } = params.verification;
  if (finding.resolution_path !== 'system_improvement' || !finding.recommendation.improvement) {
    const path = finding.resolution_path === 'system_improvement' ? 'engineering_investigation' : finding.resolution_path;
    return { status: 'not_applicable', reason: `resolution_path_${finding.resolution_path}`,
      nextStep: PATH_NEXT_STEP[path] };
  }
  if (!params.submission) {
    return { status: 'needs_submission', reason: 'no_bound_submission',
      nextStep: 'Bind this investigation to an improvement submission (file one through the ForgeWing improvement request if none exists), then investigate again to prepare the proposal.' };
  }
  const operatorRequest = params.submission.signalKind === 'operator_reported_improvement';
  if (operatorRequest && !params.submission.approvedProposalDigestSha256) {
    return { status: 'blocked', reason: 'operator_proposal_not_approved',
      nextStep: 'The customer has not approved a shareable proposal for this request, so triage cannot route it to engineering.' };
  }
  const improvement = finding.recommendation.improvement;
  const cited = new Set([...finding.root_cause.cites, ...finding.recommendation.cites,
    ...finding.observations.flatMap((o) => o.cites)]);
  const evidenceToAttach = [...cited].flatMap((ref) => {
    const record = params.observed.evidence.get(ref);
    return record && SUPPORTED.has(record.outcome)
      ? [{ kind: record.ref.kind, identity: record.ref.identity, refDigestSha256: record.ref.refDigestSha256 }] : [];
  }).sort((a, b) => a.refDigestSha256.localeCompare(b.refDigestSha256));
  const suggestedTriage = {
    disposition: 'route_to_engineering' as const,
    capabilityScope: improvement.capability_scope,
    planClassification: improvement.plan_classification,
    reviewedDisclosureDigestSha256: operatorRequest ? params.submission.approvedProposalDigestSha256 : null,
  };
  const proposalDigestSha256 = hashCanonical({ version: ENGINEERING_FINDING_VERSION, submissionId: params.submission.submissionId,
    findingDigestSha256, suggestedTriage, evidence: evidenceToAttach.map((e) => e.refDigestSha256) });
  return Object.freeze({
    status: 'prepared', proposalDigestSha256, submissionId: params.submission.submissionId,
    expectedTriageVersion: params.submission.latestTriageVersion, suggestedTriage,
    reviewerMustAuthor: operatorRequest ? ['rationale', 'reviewedSummary'] as const : ['rationale'] as const,
    improvement, evidenceToAttach, findingDigestSha256, requiresConfirmation: true,
    confirmEntryPoint: ENGINEERING_PROPOSAL_CONFIRM_ENTRY_POINT, planningEntryPoint: ENGINEERING_PLANNING_ENTRY_POINT,
  });
}
