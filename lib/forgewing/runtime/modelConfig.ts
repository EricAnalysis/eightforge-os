import { isForgewingModelAvailable } from '@/lib/server/ai/forgewingModelAvailability';
import {
  FORGEWING_ACTIVE_MODELS, FORGEWING_ALTERNATIVE_MODEL_ID, FORGEWING_DEFAULT_MODEL_ID,
  FORGEWING_AI_REQUEST_TIMEOUT_MS, forgewingAiRequestTimeoutMs,
} from '@/lib/server/ai/forgewingModelRegistry';
import { readRecoveryOperationalConfig } from '@/lib/extraction/recovery/recoveryOperationalPolicy';
import {
  forgewingEffectiveLimit, operatorConfigured, registryLimit,
  WORKFLOW_ASSESSMENT_DEFAULT_MAX_OUTPUT_TOKENS, WORKFLOW_ASSESSMENT_DEFAULT_TIMEOUT_MS,
  WORKFLOW_ASSESSMENT_MAX_OUTPUT_TOKENS, WORKFLOW_ASSESSMENT_MAX_TIMEOUT_MS,
} from '@/lib/forgewing/runtime/modelLimits';
import { isForgewingShadowEnabled } from '@/lib/forgewing/runtime/modelGates';

export * from '@/lib/forgewing/runtime/modelLimits';
export * from '@/lib/forgewing/runtime/modelGates';

function boundedInteger(
  raw: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum
    ? parsed
    : fallback;
}

export const FORGEWING_SONNET_55 = FORGEWING_DEFAULT_MODEL_ID;
export const FORGEWING_OPUS_55 = FORGEWING_ALTERNATIVE_MODEL_ID;
/**
 * Retired 2026-12-04 (owner migration directive). The identifier stays so
 * historical evidence and frozen candidates still name it; the registry marks
 * it retired, so every execution path refuses it, pinned or not.
 */
export const FORGEWING_SONNET_46 = 'claude-sonnet-4-6';

/** 2026-12-04 owner direction: Sonnet 5.5 is EightForge's default model. */
export const FORGEWING_DEFAULT_MODEL = FORGEWING_SONNET_55;

/**
 * Model policy per ForgeWing structured capability. Each capability keeps its
 * own default and its own pin variable, so a pin on one path never moves
 * another. The compatible list is the registry's active models (Sonnet 5.5
 * default, Opus 5.5 alternative) for every capability: compatibility means
 * the shared request infrastructure can address the model for that
 * capability. It is not behavioral qualification, which each capability
 * records in its own evidence, and it is not availability.
 *
 * Availability is separate and unchanged: each capability still runs only
 * when its own activation switches, code ceilings, entitlement, data policy
 * and budget allow it. A model being compatible never activates anything.
 *
 * The environment can only:
 *   - pin an active model;
 *   - suspend a model (FORGEWING_SUSPENDED_MODELS), which fails closed.
 * Retired models are refused whatever is pinned. There is no automatic
 * fallback between models.
 */
export type ForgewingModelCapability =
  /** Region classification, table continuation, column mapping, observation
   * arbitration, pricing interpretation, pricing rate-cluster recovery. */
  | 'structured_tasks'
  | 'workflow_assessment'
  | 'repository_plan'
  | 'extraction_investigation'
  | 'recovery_candidate_v2'
  | 'case_investigation'
  | 'value_reading';

export type ForgewingCapabilityModelPolicy = Readonly<{
  defaultModel: string;
  /** Compatible models: the shared request infrastructure supports them for this capability. */
  approvedModels: readonly string[];
  /** The only variable that may pin this capability's model. */
  pinEnv: string;
  basis: string;
}>;

const MIGRATION_BASIS = 'owner migration directive 2026-12-04: Sonnet 5.5 default, Opus 5.5 alternative; '
  + 'availability gates unchanged';

function migratedPolicy(pinEnv: string, note: string): ForgewingCapabilityModelPolicy {
  return Object.freeze({ defaultModel: FORGEWING_DEFAULT_MODEL_ID, approvedModels: FORGEWING_ACTIVE_MODELS,
    pinEnv, basis: `${MIGRATION_BASIS}; ${note}` });
}

export const FORGEWING_CAPABILITY_MODEL_POLICIES: Readonly<Record<ForgewingModelCapability, ForgewingCapabilityModelPolicy>> =
  Object.freeze({
    structured_tasks: migratedPolicy('FORGEWING_MODEL', 'shadow output stays non-authoritative'),
    workflow_assessment: migratedPolicy('FORGEWING_MODEL', 'output stays a reviewable proposal'),
    repository_plan: migratedPolicy('FORGEWING_MODEL', 'platform review and disclosure gates unchanged'),
    extraction_investigation: migratedPolicy('FORGEWING_MODEL', 'route code ceiling stays disabled'),
    // Recovery V2 is executable: header-role selection and continuation have
    // controlled code ceilings and run when FORGEWING_SHADOW_ENABLED=1 and
    // FORGEWING_EXTRACTION_RECOVERY_V2_ENABLED=1 (the two pricing types stay
    // disabled). Every recommendation requires human review. Phase 17 v12 and
    // v13 did not qualify it on Sonnet 5.5; those results stand, and it has its
    // own request shape and limits (registry recoveryCandidateV2).
    recovery_candidate_v2: migratedPolicy('FORGEWING_RECOVERY_V2_MODEL',
      'executable when both Recovery V2 switches are on (header-role selection and continuation, controlled ceilings); '
      + 'human review required; own output and timeout limits; v12/v13 failures on Sonnet 5.5 stand'),
    // Historical: Case Investigation v4 FAILED on Sonnet 5.5. The capability stays parked.
    case_investigation: migratedPolicy('FORGEWING_CASE_INVESTIGATION_MODEL',
      'capability disabled and parked; v4 failure stands'),
    // Historical: B4.6.1 did not qualify every class on Sonnet 5.5. Priced reading stays off.
    value_reading: migratedPolicy('FORGEWING_MODEL', 'priced value reading disabled; B4.6.1 result stands'),
  });

/** The structured-task compatible list (not a behavioral qualification). */
export const FORGEWING_COMPATIBLE_MODELS: readonly string[] = FORGEWING_CAPABILITY_MODEL_POLICIES.structured_tasks.approvedModels;

/**
 * @deprecated Historical name, kept so frozen evaluation scripts still
 * compile. It lists compatible models, not behaviorally qualified ones; use
 * FORGEWING_COMPATIBLE_MODELS.
 */
export const FORGEWING_QUALIFIED_MODELS: readonly string[] = FORGEWING_COMPATIBLE_MODELS;

/** Kept for callers that read the policy shape; now the implemented policy. */
export const FORGEWING_INTENDED_MODEL_POLICY = Object.freeze({
  primaryModel: FORGEWING_SONNET_55,
  secondaryModel: FORGEWING_OPUS_55,
});

export type ForgewingModelResolution = Readonly<{
  model: string;
  /** Where the model came from: the capability's pin variable, or its code default. */
  source: 'pinned' | 'default';
  /**
   * Historical field name: true when the model is compatible with the
   * capability and neither retired nor suspended. It is not a behavioral
   * qualification and does not make the capability available.
   */
  qualified: boolean;
  capability: ForgewingModelCapability;
}>;

/** Compatible with the capability, and neither retired nor suspended. Historical name. */
export function isForgewingModelQualified(model: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  capability: ForgewingModelCapability = 'structured_tasks'): boolean {
  return isForgewingModelAvailable(model, FORGEWING_CAPABILITY_MODEL_POLICIES[capability].approvedModels, env);
}

/** Policy validation for a single capability. It does not select a model or authorize fallback. */
export function evaluateForgewingModelPolicyCandidate(
  selection: Readonly<{ primaryModel: string; secondaryModel: string | null }>,
  capabilityQualifiedModels: readonly string[] = FORGEWING_COMPATIBLE_MODELS,
): Readonly<{
  primaryModel: string;
  secondaryModel: string | null;
  primaryQualified: boolean;
  secondaryQualified: boolean;
}> {
  const primaryModel = selection.primaryModel.trim();
  const secondaryModel = selection.secondaryModel?.trim() || null;
  return {
    primaryModel,
    secondaryModel,
    primaryQualified: primaryModel.length > 0 && capabilityQualifiedModels.includes(primaryModel),
    secondaryQualified: secondaryModel !== null && secondaryModel !== primaryModel
      && capabilityQualifiedModels.includes(secondaryModel),
  };
}

/**
 * The capability's pin variable, else its code default, then checked against
 * that capability's approved list. The shared ANTHROPIC_MODEL no longer
 * selects a ForgeWing model: a global variable must not move every capability.
 */
export function resolveForgewingModel(
  env: Readonly<Record<string, string | undefined>> = process.env,
  capability: ForgewingModelCapability = 'structured_tasks',
): ForgewingModelResolution {
  const policy = FORGEWING_CAPABILITY_MODEL_POLICIES[capability];
  const pinned = env[policy.pinEnv]?.trim();
  const model = pinned || policy.defaultModel;
  return { model, source: pinned ? 'pinned' : 'default', capability,
    qualified: isForgewingModelQualified(model, env, capability) };
}

const warnedUnqualifiedModels = new Set<string>();

/** Resolves the model; warns once per context when an otherwise-open gate is closed by it. */
function qualifiedModelOrWarn(context: string, gateOpen = true,
  capability: ForgewingModelCapability = 'structured_tasks'): ForgewingModelResolution {
  const resolution = resolveForgewingModel(process.env, capability);
  if (gateOpen && !resolution.qualified && !warnedUnqualifiedModels.has(`${context}:${resolution.model}`)) {
    warnedUnqualifiedModels.add(`${context}:${resolution.model}`);
    console.warn('[forgewingModelConfig] model_unqualified: Forgewing stays disabled', {
      context, model: resolution.model, source: resolution.source,
      approved: FORGEWING_CAPABILITY_MODEL_POLICIES[capability].approvedModels,
    });
  }
  return resolution;
}

export type ForgewingRuntimeDisabledReason = 'gate_off' | 'model_unqualified';

export type ForgewingRuntimeConfig = Readonly<{
  enabled: boolean;
  /** Why `enabled` is false; null when enabled. */
  disabledReason?: ForgewingRuntimeDisabledReason | null;
  model: string;
  timeoutMs: number;
  maxCalls: number;
  maxOutputTokens: number;
}>;

export type ForgewingRepositoryPlanRuntimeConfig = Readonly<{
  enabled: boolean;
  disabledReason?: ForgewingRuntimeDisabledReason | null;
  model: string;
  timeoutMs: number;
  maxOutputTokens: number;
}>;

/** Workflow assessment is separately default-off beneath the shadow gate. */
export function isForgewingWorkflowAssessmentEnabled(): boolean {
  return isForgewingShadowEnabled()
    && process.env.FORGEWING_WORKFLOW_ASSESSMENT_ENABLED === '1'
    && qualifiedModelOrWarn('workflow_assessment', true, 'workflow_assessment').qualified;
}

export type WorkflowAssessmentGenerationMode = 'single_call' | 'decomposed';

/**
 * How an enabled Workflow Assessment is generated (DECOMPOSITION-PLAN.md, P4).
 * Only the exact value `decomposed` selects the two-stage pipeline; anything
 * else, including unset, keeps the single-call path. It never enables an
 * assessment by itself: isForgewingWorkflowAssessmentEnabled() still gates both.
 * Not to be set in production until the P5 live qualification passes.
 */
export function getForgewingWorkflowAssessmentGenerationMode(): WorkflowAssessmentGenerationMode {
  return process.env.FORGEWING_WORKFLOW_ASSESSMENT_GENERATION === 'decomposed' ? 'decomposed' : 'single_call';
}

/** Repository-plan reasoning is separately default-off beneath the master gate. */
export function isForgewingRepositoryPlanGuidanceEnabled(): boolean {
  return isForgewingShadowEnabled()
    && process.env.FORGEWING_REPOSITORY_PLAN_GUIDANCE_ENABLED === '1'
    && qualifiedModelOrWarn('repository_plan', true, 'repository_plan').qualified;
}

/** B2-specific bounds do not widen the conservative limits used by shadow extraction tasks. */
export function getForgewingRepositoryPlanRuntimeConfig(): ForgewingRepositoryPlanRuntimeConfig {
  const resolution = resolveForgewingModel(process.env, 'repository_plan');
  const enabled = isForgewingRepositoryPlanGuidanceEnabled();
  return {
    enabled,
    disabledReason: enabled ? null : resolution.qualified ? 'gate_off' : 'model_unqualified',
    model: resolution.model,
    timeoutMs: boundedInteger(process.env.FORGEWING_REPOSITORY_PLAN_TIMEOUT_MS,
      forgewingAiRequestTimeoutMs(), 1_000, FORGEWING_AI_REQUEST_TIMEOUT_MS),
    maxOutputTokens: boundedInteger(process.env.FORGEWING_REPOSITORY_PLAN_MAX_OUTPUT_TOKENS, 8_000, 1_024, 16_000),
  };
}

export function getForgewingWorkflowAssessmentRuntimeConfig(): ForgewingRuntimeConfig {
  const resolution = resolveForgewingModel(process.env, 'workflow_assessment');
  const enabled = isForgewingWorkflowAssessmentEnabled();
  return {
    enabled,
    disabledReason: enabled ? null : resolution.qualified ? 'gate_off' : 'model_unqualified',
    model: resolution.model,
    timeoutMs: boundedInteger(process.env.FORGEWING_WORKFLOW_ASSESSMENT_TIMEOUT_MS,
      WORKFLOW_ASSESSMENT_DEFAULT_TIMEOUT_MS, 1_000, WORKFLOW_ASSESSMENT_MAX_TIMEOUT_MS),
    maxCalls: 1,
    maxOutputTokens: boundedInteger(process.env.FORGEWING_WORKFLOW_ASSESSMENT_MAX_OUTPUT_TOKENS,
      WORKFLOW_ASSESSMENT_DEFAULT_MAX_OUTPUT_TOKENS, 800, WORKFLOW_ASSESSMENT_MAX_OUTPUT_TOKENS),
  };
}

/** Shadow structured tasks by default; Recovery V2 passes its own isolated capability. */
export function getForgewingRuntimeConfig(
  capability: 'structured_tasks' | 'recovery_candidate_v2' = 'structured_tasks',
): ForgewingRuntimeConfig {
  const operational = readRecoveryOperationalConfig(process.env, {
    emitWarnings: true, context: 'runtime_config',
  });
  const resolution = qualifiedModelOrWarn(`runtime_config:${capability}`, operational.masterEnabled, capability);
  // Recovery V2 has its own request shape and limits; it never inherits the structured-task ones.
  const outputShape = capability === 'recovery_candidate_v2' ? 'recoveryCandidateV2' : 'structuredTask';
  const timeoutShape = capability === 'recovery_candidate_v2' ? 'recoveryCandidateV2Ms' : 'structuredTaskMs';
  // Fail closed: an unqualified model disables every task that reads this
  // config, before any request is built.
  const enabled = operational.masterEnabled && resolution.qualified;
  return {
    enabled,
    disabledReason: enabled ? null : !operational.masterEnabled ? 'gate_off' : 'model_unqualified',
    model: resolution.model,
    timeoutMs: Math.min(forgewingAiRequestTimeoutMs(), forgewingEffectiveLimit(
      registryLimit(resolution.model, (profile) => profile.timeouts[timeoutShape]),
      operational.timeoutMs,
      operatorConfigured(process.env.FORGEWING_TIMEOUT_MS, 'timeout', operational.warnings))),
    maxCalls: operational.maxCalls,
    maxOutputTokens: forgewingEffectiveLimit(
      registryLimit(resolution.model, (profile) => profile.outputTokens[outputShape]),
      operational.maxOutputTokens,
      operatorConfigured(process.env.FORGEWING_MAX_OUTPUT_TOKENS, 'maximum_output_tokens', operational.warnings)),
  };
}
