import { classifyOperatorIntent } from '@/lib/projectIntelligence/contextPlan';
import { EVIDENCE_STATES, type EvidenceState, type NextStepKind, type ProjectEvidenceAssessment } from '@/lib/projectIntelligence/evidenceAssessment';
import {
  getOperatorCapability,
  OPERATOR_CAPABILITY_REGISTRY_VERSION,
  operatorCapabilityRegistryDigest,
  resolveCapabilityAvailability,
  type CapabilityAvailability,
  type CapabilityInput,
  type CoordinationActor,
  type CoordinationIntent,
  type ResolutionPathway,
} from '@/lib/server/operatorCapabilityRegistry';

/**
 * G-1.2: how ForgeWing picks a resolution pathway for what an operator said.
 * Pure and deterministic: no database, no provider, no model. The same input
 * gives the same selection.
 *
 * Pathways are considered in RESOLUTION_PATHWAYS order. An engineering
 * improvement is never the default: it is selected only when the operator
 * explicitly reports a defect or asks for a capability, or offered beside an
 * evidence answer when the evidence itself points at a likely system issue.
 *
 * Nothing here grants anything. A requested or suggested capability, from a
 * UI control or from a model, passes the same registry availability check as
 * everything else, and the chosen entry point re-checks its own gates.
 */

export const OPERATOR_RESOLUTION_SELECTOR_VERSION = 'operator_resolution_selector_v1' as const;

export const RESOLUTION_SITUATIONS = [
  'answerable',
  'evidence_missing',
  'evidence_incomplete',
  'evidence_conflicting',
  'unsupported_request',
  'missing_permission',
  'capability_disabled',
  'human_resolvable',
  'existing_workflow_limitation',
  'suspected_system_defect',
  'potential_capability_request',
] as const;
export type ResolutionSituation = typeof RESOLUTION_SITUATIONS[number];

export type ImprovementKind = 'suspected_system_defect' | 'potential_capability_request';

export type SelectionContext = Readonly<{
  focusFindingId?: string | null;
  documentId?: string | null;
  resolutionCaseId?: string | null;
  /** A capability the operator asked for (a UI control) or a model suggested. Never trusted. */
  requestedCapabilityId?: string | null;
}>;

/** Only what selection needs from an evidence assessment. */
export type SelectionEvidence = Readonly<{
  projectState: ProjectEvidenceAssessment['projectState'];
  primaryState: EvidenceState | null;
  nextSteps: readonly NextStepKind[];
}>;

export type SelectionInput = Readonly<{
  statement: string;
  /** Decided by the caller with the entry point's own contract-ceiling detection. */
  contractCeilingQuestion?: boolean;
  context?: SelectionContext;
  evidence?: SelectionEvidence | null;
  actor: CoordinationActor;
  env?: Readonly<Record<string, string | undefined>>;
}>;

export type ConsideredPathway = Readonly<{
  pathway: ResolutionPathway;
  capabilityId: string;
  availability: CapabilityAvailability['status'];
  reason?: string;
}>;

export type ResolutionSelection = Readonly<{
  selectorVersion: typeof OPERATOR_RESOLUTION_SELECTOR_VERSION;
  registryVersion: typeof OPERATOR_CAPABILITY_REGISTRY_VERSION;
  registryDigest: string;
  intent: CoordinationIntent | null;
  situation: ResolutionSituation;
  /** invoke: route to capabilityId; blocked: say why and what to do; clarify: ask the operator to say more. */
  action: 'invoke' | 'blocked' | 'clarify';
  pathway: ResolutionPathway | null;
  capabilityId: string | null;
  blockedReason: string | null;
  missingInputs: readonly CapabilityInput[];
  /** What the operator can do now, in plain words. */
  nextAction: string;
  /** Present only when an improvement report is relevant; never the selected pathway by default. */
  improvement: Readonly<{
    kind: ImprovementKind;
    capabilityId: 'improvement_request';
    availability: CapabilityAvailability['status'];
    reason: string | null;
  }> | null;
  considered: readonly ConsideredPathway[];
}>;

const normalize = (statement: string) => statement.trim().toLowerCase().replace(/[’‘]/gu, "'").replace(/\s+/gu, ' ');

const DEFECT = /\b(?:bug|broken|crash(?:ed|es|ing)?|glitch(?:es|y)?|report (?:a |an |this )?(?:bug|issue|problem|defect)|(?:keeps?|kept) (?:failing|misreading|getting (?:it|this) wrong)|misread(?:s|ing)? (?:the|this|my|our)|(?:does ?n[o']?t|did ?n[o']?t|is ?n[o']?t|won'?t) work(?:ing)?|not working)\b/u;
const CAPABILITY_REQUEST = /\b(?:feature request|(?:please|can you|could you) add (?:support|a feature|an option|the ability)|it would be (?:nice|great|helpful|useful) if|(?:eightforge|it|the system|the app) should (?:support|be able|let|allow)|(?:does ?n[o']?t|can'?t|cannot) support|there(?:'s| is) no way to|i wish (?:eightforge|it|the system|the app|i could))\b/u;
/** Requests to change records. ForgeWing reads and guides; people act through the workflow. */
const AUTHORITY_REQUEST = /^(?:(?:please|can you|could you|would you|go ahead and) )?(?:approve|reject|delete|remove|override|overrule|change|edit|update|correct|resolve|close|mark|upload|link|unlink|send|email|submit|pay|accept)\b/u;

/** A deterministic reading of whether the operator is reporting a defect or asking for a capability. */
export function classifyImprovementStatement(statement: string): ImprovementKind | null {
  const text = normalize(statement);
  if (DEFECT.test(text)) return 'suspected_system_defect';
  if (CAPABILITY_REQUEST.test(text)) return 'potential_capability_request';
  return null;
}

export function isAuthorityRequest(statement: string): boolean {
  return AUTHORITY_REQUEST.test(normalize(statement));
}

function suppliedInputs(context: SelectionContext): CapabilityInput[] {
  return [
    'project', 'question', 'operator_statement',
    ...(context.documentId ? ['document' as const] : []),
    ...(context.resolutionCaseId ? ['resolution_case' as const] : []),
  ];
}

const NEXT_ACTION: Readonly<Record<string, string>> = Object.freeze({
  answer: 'Read the answer and the records it cites.',
  not_permitted: 'This is not available from a customer conversation.',
  report: 'Review the draft report, edit what will be shared, and confirm it before anything is sent.',
  unsupported: 'Changes are made through the review workflow on this project, not in the conversation. Open the review queue to act.',
  clarify: "Ask what is missing, what document is needed, why something is flagged, or what to do next.",
  disabled: 'That assistance is not turned on for this workspace. Use Project Ask for guidance from the project records.',
  missing_input: 'Choose the document or case this is about, then ask again.',
  request_document: 'Upload the document, or ask the party who holds it to provide it.',
  validate: 'Run validation on this project so there are findings to explain.',
  review_document: 'Open the document and check it against the finding.',
  link_document: 'Link the document to the record it supports, or confirm which one governs.',
  judgment: 'This needs a decision from someone on your team. Open the finding to decide.',
  system_issue: 'This looks like a problem reading the document, not a gap in your records. Review it, and report it if it keeps happening.',
});

/**
 * Select a resolution pathway. Stage 1 (no evidence) runs before any read;
 * stage 2 (with the evidence assessment the guidance entry point already
 * computed) refines the situation and the next action.
 */
export function selectResolutionPathway(input: SelectionInput): ResolutionSelection {
  const context = input.context ?? {};
  const env = input.env ?? process.env;
  const inputs = suppliedInputs(context);
  const considered: ConsideredPathway[] = [];
  const check = (capabilityId: string, pathway: ResolutionPathway) => {
    const availability = resolveCapabilityAvailability(capabilityId, { actor: input.actor, inputs, env });
    considered.push({
      pathway, capabilityId, availability: availability.status,
      ...(availability.status === 'blocked' ? { reason: availability.reason } : {}),
    });
    return availability;
  };
  const improvementKind = classifyImprovementStatement(input.statement);
  const improvementOffer = (kind: ImprovementKind | null) => {
    if (!kind) return null;
    const availability = check('improvement_request', 'propose_improvement');
    return {
      kind, capabilityId: 'improvement_request' as const, availability: availability.status,
      reason: availability.status === 'blocked' ? availability.reason : null,
    };
  };
  const base = {
    selectorVersion: OPERATOR_RESOLUTION_SELECTOR_VERSION,
    registryVersion: OPERATOR_CAPABILITY_REGISTRY_VERSION,
    registryDigest: operatorCapabilityRegistryDigest(),
  };
  const done = (selection: Omit<ResolutionSelection, keyof typeof base | 'considered'>): ResolutionSelection =>
    Object.freeze({ ...base, ...selection, considered: Object.freeze([...considered]) });
  const invoke = (
    intent: CoordinationIntent | null, situation: ResolutionSituation, pathway: ResolutionPathway,
    capabilityId: string, nextAction: string, improvement: ResolutionSelection['improvement'] = null,
  ) => done({ intent, situation, action: 'invoke', pathway, capabilityId, blockedReason: null, missingInputs: [], nextAction, improvement });

  // 0. A capability asked for by a control or suggested by a model: the
  //    registry decides, exactly as for anything else.
  if (context.requestedCapabilityId != null) {
    const requested = getOperatorCapability(context.requestedCapabilityId);
    const pathway = requested?.pathways[0] ?? 'answer_from_evidence';
    const availability = check(String(context.requestedCapabilityId), pathway);
    if (availability.status === 'available' && requested) {
      return invoke(null, 'answerable', pathway, requested.capabilityId, NEXT_ACTION.answer);
    }
    const reason = availability.status === 'blocked' ? availability.reason : 'unknown_capability';
    const situation: ResolutionSituation = reason === 'missing_permission' ? 'missing_permission'
      : reason === 'disabled' ? 'capability_disabled'
        : reason === 'missing_input' ? 'evidence_incomplete' : 'unsupported_request';
    return done({
      intent: null, situation, action: reason === 'missing_input' ? 'clarify' : 'blocked', pathway: null,
      capabilityId: requested?.capabilityId ?? null, blockedReason: reason,
      missingInputs: availability.status === 'blocked' ? availability.missingInputs ?? [] : [],
      nextAction: reason === 'missing_permission' ? NEXT_ACTION.not_permitted
        : reason === 'disabled' ? NEXT_ACTION.disabled
          : reason === 'missing_input' ? NEXT_ACTION.missing_input : NEXT_ACTION.clarify,
      improvement: null,
    });
  }

  // 1. Answer from authorized evidence: a contract ceiling question.
  if (input.contractCeilingQuestion) {
    const availability = check('contract_ceiling_answer', 'answer_from_evidence');
    if (availability.status === 'available') {
      return invoke('contract_ceiling', 'answerable', 'answer_from_evidence', 'contract_ceiling_answer', NEXT_ACTION.answer);
    }
  }

  // A request to change records: ForgeWing does not act; it points to the workflow.
  if (!improvementKind && isAuthorityRequest(input.statement)) {
    const workflow = check('resolution_case_workflow', 'guide_workflow');
    return done({
      intent: null, situation: 'unsupported_request',
      action: workflow.status === 'available' ? 'invoke' : 'blocked',
      pathway: workflow.status === 'available' ? 'guide_workflow' : null,
      capabilityId: workflow.status === 'available' ? 'resolution_case_workflow' : null,
      blockedReason: 'changes_are_made_in_the_workflow', missingInputs: [], nextAction: NEXT_ACTION.unsupported, improvement: null,
    });
  }

  // 1–6. The evidence-first guidance intents.
  const classified = classifyOperatorIntent(input.statement, { hasFocusFinding: context.focusFindingId != null });
  if (classified) {
    const guidance = check('operator_guidance', 'answer_from_evidence');
    if (guidance.status !== 'available') {
      return done({
        intent: classified.intent, situation: 'capability_disabled', action: 'blocked', pathway: null,
        capabilityId: 'operator_guidance', blockedReason: guidance.status === 'blocked' ? guidance.reason : null,
        missingInputs: [], nextAction: NEXT_ACTION.clarify, improvement: null,
      });
    }
    if (!input.evidence) {
      return invoke(classified.intent, 'answerable', 'answer_from_evidence', 'operator_guidance', NEXT_ACTION.answer,
        improvementOffer(improvementKind));
    }
    return selectFromEvidence(classified.intent, input.evidence, context, check, invoke, improvementOffer(improvementKind), done);
  }

  // 7. An explicit report or request, with no question guidance can answer.
  if (improvementKind) {
    const offer = improvementOffer(improvementKind)!;
    if (offer.availability === 'available') {
      return invoke('improvement_report', improvementKind, 'propose_improvement', 'improvement_request', NEXT_ACTION.report, offer);
    }
    return done({
      intent: 'improvement_report', situation: offer.reason === 'missing_permission' ? 'missing_permission' : improvementKind,
      action: 'blocked', pathway: null, capabilityId: 'improvement_request', blockedReason: offer.reason,
      missingInputs: [], nextAction: offer.reason === 'missing_permission' ? NEXT_ACTION.not_permitted : NEXT_ACTION.clarify,
      improvement: offer,
    });
  }

  // Any other project question: the read-only explanation, when it is on.
  const ask = check('project_ask', 'answer_from_evidence');
  if (ask.status === 'available') {
    return invoke('project_question', 'answerable', 'answer_from_evidence', 'project_ask', NEXT_ACTION.answer);
  }
  return done({
    intent: 'project_question', situation: ask.status === 'blocked' && ask.reason === 'disabled' ? 'capability_disabled' : 'unsupported_request',
    action: 'clarify', pathway: null, capabilityId: 'project_ask', blockedReason: ask.status === 'blocked' ? ask.reason : null,
    missingInputs: [], nextAction: NEXT_ACTION.clarify, improvement: null,
  });
}

type Check = (capabilityId: string, pathway: ResolutionPathway) => CapabilityAvailability;
type Invoke = (
  intent: CoordinationIntent | null, situation: ResolutionSituation, pathway: ResolutionPathway,
  capabilityId: string, nextAction: string, improvement?: ResolutionSelection['improvement'],
) => ResolutionSelection;
type Done = (selection: Omit<ResolutionSelection, 'selectorVersion' | 'registryVersion' | 'registryDigest' | 'considered'>) => ResolutionSelection;

function selectFromEvidence(
  intent: CoordinationIntent,
  evidence: SelectionEvidence,
  context: SelectionContext,
  check: Check,
  invoke: Invoke,
  explicitImprovement: ResolutionSelection['improvement'],
  done: Done,
): ResolutionSelection {
  const guide = (situation: ResolutionSituation, pathway: ResolutionPathway, nextAction: string,
    improvement: ResolutionSelection['improvement'] = explicitImprovement) =>
    invoke(intent, situation, pathway, 'operator_guidance', nextAction, improvement);

  if (evidence.projectState === 'validation_not_run') return guide('evidence_incomplete', 'guide_workflow', NEXT_ACTION.validate);
  if (evidence.projectState === 'evidence_unavailable') return guide('evidence_incomplete', 'human_judgment', NEXT_ACTION.judgment);
  if (evidence.projectState === 'no_open_findings' || evidence.primaryState == null) {
    return guide('answerable', 'answer_from_evidence', NEXT_ACTION.answer);
  }

  switch (evidence.primaryState) {
    case 'source_missing':
      return guide('evidence_missing', 'request_information', NEXT_ACTION.request_document);
    case 'source_present_relationship_unresolved':
      return guide('evidence_conflicting', 'guide_workflow', NEXT_ACTION.link_document);
    case 'source_present':
    case 'not_a_source_gap':
      return guide('human_resolvable', 'human_judgment', NEXT_ACTION.judgment);
    case 'evidence_unavailable':
      return guide('evidence_incomplete', 'human_judgment', NEXT_ACTION.judgment);
    case 'source_present_unread':
    case 'likely_system_issue': {
      // Investigate first, when an investigator is on and the operator named the document.
      const investigator = context.documentId ? 'extraction_investigator' : null;
      if (investigator) {
        const availability = check(investigator, 'investigate');
        if (availability.status === 'available') {
          return invoke(intent, evidence.primaryState === 'likely_system_issue' ? 'suspected_system_defect' : 'evidence_incomplete',
            'investigate', investigator, NEXT_ACTION.review_document, explicitImprovement);
        }
      }
      // No investigator to run: say so, and fall back to the human path that exists.
      const fallbackSituation: ResolutionSituation = investigator ? 'existing_workflow_limitation'
        : evidence.primaryState === 'likely_system_issue' ? 'suspected_system_defect' : 'evidence_incomplete';
      if (evidence.primaryState === 'likely_system_issue') {
        // The evidence itself points at the system: the report is offered beside the guidance, never instead of it.
        const offer = explicitImprovement ?? offerFromEvidence(check);
        return guide(fallbackSituation, 'human_judgment', NEXT_ACTION.system_issue, offer);
      }
      return guide(fallbackSituation, 'inspect_evidence', NEXT_ACTION.review_document);
    }
    default:
      return done({
        intent, situation: 'evidence_incomplete', action: 'clarify', pathway: null, capabilityId: null,
        blockedReason: 'unrecognized_evidence_state', missingInputs: [], nextAction: NEXT_ACTION.judgment, improvement: null,
      });
  }
}

function offerFromEvidence(check: Check): ResolutionSelection['improvement'] {
  const availability = check('improvement_request', 'propose_improvement');
  return {
    kind: 'suspected_system_defect', capabilityId: 'improvement_request', availability: availability.status,
    reason: availability.status === 'blocked' ? availability.reason : null,
  };
}

/** The evidence facts selection reads, taken from the guidance entry point's own assessment. */
export function selectionEvidenceFromAssessment(assessment: ProjectEvidenceAssessment): SelectionEvidence {
  return {
    projectState: assessment.projectState,
    primaryState: assessment.primary?.state ?? null,
    nextSteps: assessment.primary?.nextSteps ?? [],
  };
}

/**
 * The evidence facts selection reads, from the evidenceState a guidance
 * answer reported. A hint for wording and offers only: it never grants a
 * capability, and anything unrecognized is null (stage 1 is used instead).
 */
export function selectionEvidenceFromReportedState(state: unknown): SelectionEvidence | null {
  if (state === 'no_open_findings' || state === 'validation_not_run') {
    return { projectState: state, primaryState: null, nextSteps: [] };
  }
  if (typeof state === 'string' && (EVIDENCE_STATES as readonly string[]).includes(state)) {
    return { projectState: 'findings_open', primaryState: state as EvidenceState, nextSteps: [] };
  }
  return null;
}
