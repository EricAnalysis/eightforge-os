import { OPERATOR_INTENTS } from '@/lib/projectIntelligence/contextPlan';
import { forgewingGeneralActivation } from '@/lib/server/ai/forgewingGeneralPolicy';
import {
  extractionInvestigationActivation,
  forgewingWorkflowActivation,
  type AiProviderContentClass,
  type GatedWorkflow,
} from '@/lib/server/forgewingGates';
import { hashCanonical } from '@/lib/extraction/domain/hash';
import type { RecoveryActivation } from '@/lib/extraction/recovery/recoveryOperationalPolicy';

/**
 * G-1.1: what ForgeWing, the one operator, may coordinate. Each entry DESCRIBES
 * an existing capability; none implements one. Execution always goes through
 * the capability's own entry point, which re-checks its own authorization,
 * qualification ceiling, organization entitlement, data policy and budget.
 *
 * Deliberately not here:
 * - model choice or model qualification (Codex's model workstream owns them;
 *   a capability's route still checks its own qualified-model list);
 * - organization gates (entitlement, data policy, daily cap), which need the
 *   database and are decided at execution time by the entry point;
 * - any way to raise a ceiling. Availability is read from the existing gate
 *   functions, so a capability disabled there is disabled here.
 *
 * Availability is never execution authority: `available` only means ForgeWing
 * may route the operator to that entry point, which can still refuse.
 */

export const OPERATOR_CAPABILITY_REGISTRY_VERSION = 'operator_capability_registry_v1' as const;

/** The resolution pathways, in the order ForgeWing considers them. Improvement is last. */
export const RESOLUTION_PATHWAYS = [
  'answer_from_evidence',
  'inspect_evidence',
  'investigate',
  'request_information',
  'guide_workflow',
  'human_judgment',
  'propose_improvement',
] as const;
export type ResolutionPathway = typeof RESOLUTION_PATHWAYS[number];

/** The operator intents ForgeWing can route: the four guidance intents plus two deterministic readings. */
export const COORDINATION_INTENTS = [...OPERATOR_INTENTS, 'project_question', 'contract_ceiling', 'improvement_report'] as const;
export type CoordinationIntent = typeof COORDINATION_INTENTS[number];

/**
 * V1 user access policy: every authenticated member of the organization has the
 * same customer-facing access; there is no owner/admin tier. platform_owner is an
 * internal platform boundary and is never reachable from a customer conversation.
 */
export type CapabilityAuthorization = 'organization_member' | 'platform_owner';
export type CapabilityInput = 'project' | 'question' | 'document' | 'resolution_case' | 'operator_statement';
export type CapabilityExecution =
  /** Deterministic, read-only, no provider. */
  | 'deterministic_read'
  /** Read-only; may send the listed content classes to a provider behind its own gates. */
  | 'provider_read'
  /** Writes a durable, non-authoritative record only after the operator confirms. */
  | 'confirmed_durable_write'
  /** Platform-owner tool; never reachable from a customer conversation. */
  | 'platform_only';
export type CapabilitySurface = 'chat' | 'panel' | 'route' | 'platform';

/** Which existing gate function decides activation. Nothing here re-implements one. */
export type CapabilityGate =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'workflow'; workflow: GatedWorkflow }>
  | Readonly<{ kind: 'extraction_investigation' }>
  | Readonly<{ kind: 'general_investigation' }>
  | Readonly<{ kind: 'platform' }>;

export type OperatorCapability = Readonly<{
  capabilityId: string;
  purpose: string;
  pathways: readonly ResolutionPathway[];
  intents: readonly CoordinationIntent[];
  requiredInputs: readonly CapabilityInput[];
  requiredEvidence: readonly string[];
  authorization: CapabilityAuthorization;
  gate: CapabilityGate;
  /** What the entry point may send to a provider; it checks the organization data policy for each. */
  providerContentClasses: readonly AiProviderContentClass[];
  execution: CapabilityExecution;
  confirmation: 'none' | 'explicit_operator_confirmation';
  surface: CapabilitySurface;
  entryPoint: string;
  outputContract: string;
}>;

const caps = <T extends OperatorCapability>(value: T): T => Object.freeze(value);

export const OPERATOR_CAPABILITIES: readonly OperatorCapability[] = Object.freeze([
  caps({
    capabilityId: 'operator_guidance',
    purpose: 'Structured, evidence-first guidance for what is missing, what document is needed, why something is flagged and what to do next.',
    pathways: ['answer_from_evidence', 'request_information', 'guide_workflow', 'human_judgment'],
    intents: [...OPERATOR_INTENTS],
    requiredInputs: ['project', 'question'],
    requiredEvidence: ['validation findings', 'document precedence', 'processing state'],
    authorization: 'organization_member',
    // The deterministic recommendation needs no provider. An optional model
    // explanation sits behind the project_ask gates and guidance's own switch,
    // decided by the entry point.
    gate: { kind: 'none' },
    providerContentClasses: ['text_excerpts'],
    execution: 'deterministic_read',
    confirmation: 'none',
    surface: 'chat',
    entryPoint: "POST /api/projects/[id]/ask (mode 'operator_guidance')",
    outputContract: 'OperatorRecommendation',
  }),
  caps({
    capabilityId: 'contract_ceiling_answer',
    purpose: 'Deterministic answer to a contract not-to-exceed question from canonical contract facts.',
    pathways: ['answer_from_evidence'],
    intents: ['contract_ceiling'],
    requiredInputs: ['project', 'question'],
    requiredEvidence: ['governing contract ceiling facts'],
    authorization: 'organization_member',
    gate: { kind: 'none' },
    providerContentClasses: [],
    execution: 'deterministic_read',
    confirmation: 'none',
    surface: 'chat',
    entryPoint: 'POST /api/projects/[id]/ask',
    outputContract: '{ answer }',
  }),
  caps({
    capabilityId: 'project_ask',
    purpose: 'Read-only explanation of current project truth from scoped canonical context.',
    pathways: ['answer_from_evidence'],
    intents: ['project_question'],
    requiredInputs: ['project', 'question'],
    requiredEvidence: ['governed project facts', 'validation summary'],
    authorization: 'organization_member',
    gate: { kind: 'workflow', workflow: 'project_ask' },
    providerContentClasses: ['text_excerpts'],
    execution: 'provider_read',
    confirmation: 'none',
    surface: 'chat',
    entryPoint: 'POST /api/projects/[id]/ask',
    outputContract: '{ answer, model }',
  }),
  caps({
    capabilityId: 'resolution_case_workflow',
    purpose: 'The existing operator resolution cases and their supported actions, for problems a person resolves.',
    pathways: ['guide_workflow', 'human_judgment'],
    intents: ['why_flagged', 'what_to_do'],
    requiredInputs: ['project'],
    requiredEvidence: ['open resolution cases'],
    authorization: 'organization_member',
    gate: { kind: 'none' },
    providerContentClasses: [],
    execution: 'deterministic_read',
    confirmation: 'none',
    surface: 'panel',
    entryPoint: 'GET /api/projects/[id]/resolution-cases',
    outputContract: 'resolution case list with supported action kinds',
  }),
  caps({
    capabilityId: 'general_investigation',
    purpose: 'Multi-step, read-only investigation across accessible project evidence with server-owned read tools.',
    pathways: ['inspect_evidence', 'investigate'],
    intents: ['project_question', 'why_flagged'],
    requiredInputs: ['project', 'question'],
    requiredEvidence: ['read-tool results scoped to the organization'],
    authorization: 'organization_member',
    gate: { kind: 'general_investigation' },
    providerContentClasses: ['text_excerpts'],
    execution: 'provider_read',
    confirmation: 'none',
    surface: 'chat',
    entryPoint: 'POST /api/projects/[id]/forgewing',
    outputContract: '{ answer }',
  }),
  caps({
    capabilityId: 'extraction_investigator',
    purpose: 'Source-scoped investigation of one document extraction against its page evidence.',
    pathways: ['investigate'],
    intents: ['why_flagged'],
    requiredInputs: ['project', 'document'],
    requiredEvidence: ['document page text', 'extraction diagnostics'],
    authorization: 'organization_member',
    gate: { kind: 'extraction_investigation' },
    providerContentClasses: ['text_excerpts'],
    execution: 'provider_read',
    confirmation: 'none',
    surface: 'panel',
    entryPoint: 'POST /api/projects/[id]/documents/[documentId]/investigate',
    outputContract: 'verified investigation with cited excerpts',
  }),
  caps({
    capabilityId: 'case_investigation',
    purpose: 'Investigation of one Validator finding case, ranking its own navigation and typed actions.',
    pathways: ['investigate'],
    intents: ['why_flagged', 'what_to_do'],
    requiredInputs: ['project', 'resolution_case'],
    requiredEvidence: ['case context'],
    authorization: 'organization_member',
    gate: { kind: 'workflow', workflow: 'case_investigation' },
    providerContentClasses: ['text_excerpts'],
    execution: 'provider_read',
    confirmation: 'none',
    surface: 'panel',
    entryPoint: 'POST /api/projects/[id]/resolution-cases/investigation',
    outputContract: 'non-authoritative case investigation',
  }),
  caps({
    capabilityId: 'priced_value_reading',
    purpose: 'A provider reading of a priced value for a resolution case, as a proposal a person reviews.',
    pathways: ['investigate'],
    intents: ['what_to_do'],
    requiredInputs: ['project', 'resolution_case'],
    requiredEvidence: ['page region evidence'],
    authorization: 'organization_member',
    gate: { kind: 'workflow', workflow: 'priced_value_reading' },
    providerContentClasses: ['text_excerpts', 'page_region_images'],
    execution: 'provider_read',
    confirmation: 'none',
    surface: 'route',
    entryPoint: 'POST /api/projects/[id]/resolution-cases/value-reading',
    outputContract: 'value reading proposal',
  }),
  caps({
    capabilityId: 'improvement_request',
    purpose: 'Report a suspected EightForge defect or a capability request for human platform triage (G-5).',
    pathways: ['propose_improvement'],
    intents: ['improvement_report'],
    requiredInputs: ['project', 'operator_statement'],
    requiredEvidence: [],
    authorization: 'organization_member',
    gate: { kind: 'none' },
    providerContentClasses: [],
    execution: 'confirmed_durable_write',
    confirmation: 'explicit_operator_confirmation',
    surface: 'chat',
    entryPoint: 'POST /api/projects/[id]/improvements',
    outputContract: '{ status, requestId, submissionId, disclosure }',
  }),
  caps({
    capabilityId: 'improvement_triage',
    purpose: 'Platform review of improvement submissions and approved proposals.',
    pathways: [], intents: [], requiredInputs: [], requiredEvidence: [],
    authorization: 'platform_owner', gate: { kind: 'platform' }, providerContentClasses: [],
    execution: 'platform_only', confirmation: 'explicit_operator_confirmation', surface: 'platform',
    entryPoint: 'POST /api/internal/improvement-signals/triage', outputContract: 'immutable triage review',
  }),
  caps({
    capabilityId: 'engineering_investigation',
    purpose: 'Controlled investigation of EightForge failures over authorized historical engineering evidence, with root-cause classification and, only when justified, an improvement proposal for triage.',
    pathways: [], intents: [], requiredInputs: [], requiredEvidence: ['qualification_evidence_ref_v1 references'],
    authorization: 'platform_owner', gate: { kind: 'platform' }, providerContentClasses: ['text_excerpts'],
    execution: 'platform_only', confirmation: 'explicit_operator_confirmation', surface: 'platform',
    entryPoint: 'POST /api/internal/forgewing/engineering-investigation',
    outputContract: 'verified engineering finding + prepared (unexecuted) triage proposal',
  }),
  caps({
    capabilityId: 'repository_plan_generation',
    purpose: 'Plan V2 generation from a triaged, routed improvement (G-6).',
    pathways: [], intents: [], requiredInputs: [], requiredEvidence: [],
    authorization: 'platform_owner', gate: { kind: 'platform' }, providerContentClasses: ['text_excerpts'],
    execution: 'platform_only', confirmation: 'explicit_operator_confirmation', surface: 'platform',
    entryPoint: 'POST /api/internal/repository-plan-runs', outputContract: 'plan generation job',
  }),
  caps({
    capabilityId: 'workflow_assessment',
    purpose: 'Assessment of a submitted customer workflow for platform review.',
    pathways: [], intents: [], requiredInputs: [], requiredEvidence: [],
    authorization: 'platform_owner', gate: { kind: 'platform' }, providerContentClasses: ['text_excerpts'],
    execution: 'platform_only', confirmation: 'none', surface: 'platform',
    entryPoint: 'cron + platform workflow review', outputContract: 'non-authoritative assessment',
  }),
  caps({
    capabilityId: 'linear_projection',
    purpose: 'Projection of an engineering-reviewed plan recommendation to Linear.',
    pathways: [], intents: [], requiredInputs: [], requiredEvidence: [],
    authorization: 'platform_owner', gate: { kind: 'platform' }, providerContentClasses: [],
    execution: 'platform_only', confirmation: 'explicit_operator_confirmation', surface: 'platform',
    entryPoint: '/api/internal/linear-projections', outputContract: 'Linear delivery receipt',
  }),
]);

const BY_ID: ReadonlyMap<string, OperatorCapability> = new Map(OPERATOR_CAPABILITIES.map((entry) => [entry.capabilityId, entry]));

/** Unknown identifiers are null, never a default capability. */
export function getOperatorCapability(capabilityId: unknown): OperatorCapability | null {
  return typeof capabilityId === 'string' ? BY_ID.get(capabilityId) ?? null : null;
}

/** Identity of this registry, recorded with each coordination decision. */
export function operatorCapabilityRegistryDigest(): string {
  return hashCanonical({ version: OPERATOR_CAPABILITY_REGISTRY_VERSION, capabilities: OPERATOR_CAPABILITIES });
}

/** role is carried as identity context only; it never decides customer-facing access. */
export type CoordinationActor = Readonly<{ role: string | null; platformOwner: boolean }>;
type Env = Readonly<Record<string, string | undefined>>;

/**
 * The capability's activation, exactly as its existing gate function reports
 * it. Coordination routes only on 'enabled' (see below), never wider than the
 * entry point, which applies its own gate again.
 */
export function capabilityActivation(capability: OperatorCapability, env: Env = process.env): RecoveryActivation {
  switch (capability.gate.kind) {
    case 'none': return 'enabled';
    case 'workflow': return forgewingWorkflowActivation(capability.gate.workflow, env).activation;
    case 'extraction_investigation': return extractionInvestigationActivation(env);
    case 'general_investigation': return forgewingGeneralActivation(env);
    case 'platform': return 'disabled';
    default: return 'disabled';
  }
}

export function actorMeetsAuthorization(authorization: CapabilityAuthorization, actor: CoordinationActor): boolean {
  if (authorization === 'platform_owner') return false; // never from a customer conversation
  return true;
}

export type CapabilityBlockReason =
  | 'unknown_capability' | 'platform_only' | 'disabled' | 'missing_permission' | 'missing_input';

export type CapabilityAvailability =
  | Readonly<{ capabilityId: string; status: 'available'; entryPoint: string; surface: CapabilitySurface;
    /** Always true: the entry point decides; this is a routing hint, not a grant. */
    entryPointRechecks: true }>
  | Readonly<{ capabilityId: string; status: 'blocked'; reason: CapabilityBlockReason; missingInputs?: readonly CapabilityInput[] }>;

/**
 * Whether ForgeWing may route this actor to this capability now. Fails closed:
 * unknown, platform-only, disabled, unauthorized or missing input is blocked.
 */
export function resolveCapabilityAvailability(
  capabilityId: unknown,
  params: Readonly<{ actor: CoordinationActor; inputs?: readonly CapabilityInput[]; env?: Env }>,
): CapabilityAvailability {
  const capability = getOperatorCapability(capabilityId);
  const id = typeof capabilityId === 'string' ? capabilityId : '';
  if (!capability) return { capabilityId: id, status: 'blocked', reason: 'unknown_capability' };
  if (capability.execution === 'platform_only' || capability.surface === 'platform') {
    return { capabilityId: id, status: 'blocked', reason: 'platform_only' };
  }
  if (!actorMeetsAuthorization(capability.authorization, params.actor)) {
    return { capabilityId: id, status: 'blocked', reason: 'missing_permission' };
  }
  if (capabilityActivation(capability, params.env ?? process.env) !== 'enabled') {
    return { capabilityId: id, status: 'blocked', reason: 'disabled' };
  }
  const supplied = new Set(params.inputs ?? ['project', 'question']);
  const missing = capability.requiredInputs.filter((input) => !supplied.has(input));
  if (missing.length > 0) return { capabilityId: id, status: 'blocked', reason: 'missing_input', missingInputs: missing };
  return { capabilityId: id, status: 'available', entryPoint: capability.entryPoint, surface: capability.surface,
    entryPointRechecks: true };
}
