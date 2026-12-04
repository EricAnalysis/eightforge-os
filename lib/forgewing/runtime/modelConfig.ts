import { isForgewingModelAvailable } from '@/lib/server/ai/forgewingModelAvailability';
import {
  FORGEWING_ACTIVE_MODELS, FORGEWING_ALTERNATIVE_MODEL_ID, FORGEWING_DEFAULT_MODEL_ID, forgewingModelProfile,
} from '@/lib/server/ai/forgewingModelRegistry';
import { readRecoveryOperationalConfig }
  from '@/lib/extraction/recovery/recoveryOperationalPolicy';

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
 * default, Opus 5.5 alternative) for every capability: compatibility is a
 * property of the model and the shared request infrastructure.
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
    // Historical: Phase 17 v12 and v13 did not qualify on Sonnet 5.5. Those
    // results stand; the activation type stays disabled until it is requalified.
    recovery_candidate_v2: migratedPolicy('FORGEWING_RECOVERY_V2_MODEL',
      'activation type disabled; v12/v13 failures on Sonnet 5.5 stand'),
    // Historical: Case Investigation v4 FAILED on Sonnet 5.5. The capability stays parked.
    case_investigation: migratedPolicy('FORGEWING_CASE_INVESTIGATION_MODEL',
      'capability disabled and parked; v4 failure stands'),
    // Historical: B4.6.1 did not qualify every class on Sonnet 5.5. Priced reading stays off.
    value_reading: migratedPolicy('FORGEWING_MODEL', 'priced value reading disabled; B4.6.1 result stands'),
  });

/** The structured-task approved list, kept under its historical name. */
export const FORGEWING_QUALIFIED_MODELS: readonly string[] = FORGEWING_CAPABILITY_MODEL_POLICIES.structured_tasks.approvedModels;

/** Kept for callers that read the policy shape; now the implemented policy. */
export const FORGEWING_INTENDED_MODEL_POLICY = Object.freeze({
  primaryModel: FORGEWING_SONNET_55,
  secondaryModel: FORGEWING_OPUS_55,
});

export type ForgewingModelResolution = Readonly<{
  model: string;
  /** Where the model came from: the capability's pin variable, or its code default. */
  source: 'pinned' | 'default';
  qualified: boolean;
  capability: ForgewingModelCapability;
}>;

export function isForgewingModelQualified(model: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  capability: ForgewingModelCapability = 'structured_tasks'): boolean {
  return isForgewingModelAvailable(model, FORGEWING_CAPABILITY_MODEL_POLICIES[capability].approvedModels, env);
}

/** Policy validation for a single capability. It does not select a model or authorize fallback. */
export function evaluateForgewingModelPolicyCandidate(
  selection: Readonly<{ primaryModel: string; secondaryModel: string | null }>,
  capabilityQualifiedModels: readonly string[] = FORGEWING_QUALIFIED_MODELS,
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

export function isForgewingShadowEnabled(): boolean {
  return readRecoveryOperationalConfig(process.env, {
    emitWarnings: true, context: 'master_gate',
  }).masterEnabled;
}

/** Region classification is separately default-off beneath the Forgewing master gate. */
export function isForgewingRegionClassificationEnabled(): boolean {
  return readRecoveryOperationalConfig(process.env, {
    emitWarnings: true, context: 'region_classification_gate',
  }).regionClassificationEnabled;
}

/** Table continuation is separately default-off beneath the Forgewing master gate. */
export function isForgewingTableContinuationEnabled(): boolean {
  return isForgewingShadowEnabled()
    && process.env.FORGEWING_TABLE_CONTINUATION_ENABLED === '1';
}

/** Semantic column mapping is separately default-off beneath the Forgewing master gate. */
export function isForgewingColumnMappingEnabled(): boolean {
  return isForgewingShadowEnabled()
    && process.env.FORGEWING_COLUMN_MAPPING_ENABLED === '1';
}

/** Observation arbitration is separately default-off beneath the Forgewing master gate. */
export function isForgewingObservationArbitrationEnabled(): boolean {
  return isForgewingShadowEnabled()
    && process.env.FORGEWING_OBSERVATION_ARBITRATION_ENABLED === '1';
}

/** Pricing interpretation is separately default-off beneath the Forgewing master gate. */
export function isForgewingPricingInterpretationEnabled(): boolean {
  return isForgewingShadowEnabled()
    && process.env.FORGEWING_PRICING_INTERPRETATION_ENABLED === '1';
}

/** Ambiguous rate-cluster recovery is separately default-off beneath the shadow gate. */
export function isForgewingPricingRateClusterRecoveryEnabled(): boolean {
  return readRecoveryOperationalConfig(process.env, {
    emitWarnings: true, context: 'pricing_v1_gate',
  })
    .activationByType.pricing_rate_single_observation !== 'disabled';
}

export function isForgewingRecoveryCandidateV2Enabled(): boolean {
  return readRecoveryOperationalConfig(process.env, {
    emitWarnings: true, context: 'recovery_v2_gate',
  })
    .activationByType.priced_schedule_continuation_attribution !== 'disabled';
}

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
    timeoutMs: boundedInteger(process.env.FORGEWING_REPOSITORY_PLAN_TIMEOUT_MS, 60_000, 1_000, 120_000),
    maxOutputTokens: boundedInteger(process.env.FORGEWING_REPOSITORY_PLAN_MAX_OUTPUT_TOKENS, 8_000, 1_024, 16_000),
  };
}

/**
 * Workflow Assessment bounds (S3). An assessment reads seven answers and up to
 * five bounded attachment excerpts and returns every workflow step, so the
 * conservative shadow-extraction limits (3 s, 800 tokens) would truncate or
 * time out. One call per attempt.
 *
 * D2 (2026-11-06): a live claude-sonnet-4-6 call on the synthetic pilot intake
 * (10,668 input tokens) reached the old 4,000-token cap after 76.9 s, about
 * 52 tokens/s, so the old 15 s / 4,000-token contract could not complete an
 * assessment. A second live call at a 16,000-token cap was accepted and reached
 * 11 of 12 sections in 277.9 s (about 58 tokens/s) before truncating. At a
 * 20,000 cap the same intake completed in 17,333 tokens and 314.4 s.
 *
 * D4 (2026-11-06): with the v4 field contract the same intake completed in
 * 19,988 tokens and 344.0 s (about 58 tokens/s), 12 tokens under the 20,000 cap,
 * so assessment size varies by more than 2,600 tokens between runs. The output
 * ceiling is now 26,000 tokens, 30% above the largest observed run (about 520 s
 * at a pessimistic 50 tokens/s). The timeout ceiling is 600 s, which leaves 60 s
 * of the 660 s route budget for claim and finalization. The scheduled sweep
 * still makes one attempt per run.
 */
export const WORKFLOW_ASSESSMENT_DEFAULT_TIMEOUT_MS = 600_000;
export const WORKFLOW_ASSESSMENT_MAX_TIMEOUT_MS = 600_000;
export const WORKFLOW_ASSESSMENT_DEFAULT_MAX_OUTPUT_TOKENS = 26_000;
export const WORKFLOW_ASSESSMENT_MAX_OUTPUT_TOKENS = 26_000;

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

/**
 * Output allowance for the shadow structured tasks, per model, from the model
 * registry. Adaptive thinking spends output tokens before the answer: the
 * 2026-12-04 measurement on real inputs found 800 tokens truncated 3 of 11
 * Sonnet 5.5 calls (docs/runbooks/forgewing-sonnet-55-structured-truncation.md).
 * An active model gets its allowance in place of FORGEWING_MAX_OUTPUT_TOKENS
 * and in place of each task's legacy in-code ceiling.
 */
export const FORGEWING_STRUCTURED_TASK_OUTPUT_TOKENS_BY_MODEL: Readonly<Record<string, number>> = Object.freeze(
  Object.fromEntries(FORGEWING_ACTIVE_MODELS.map((model) => [model, forgewingModelProfile(model)!.outputTokens.structuredTask])),
);

/** A task's output ceiling: the model's allowance, else the task's legacy ceiling. */
export function forgewingStructuredTaskOutputCeiling(model: string, legacyCeiling: number): number {
  return FORGEWING_STRUCTURED_TASK_OUTPUT_TOKENS_BY_MODEL[model] ?? legacyCeiling;
}

/**
 * A structured task's timeout: the operator's FORGEWING_TIMEOUT_MS when set,
 * else the model's registry default (Sonnet 5.5 timed out at the old 3000 ms
 * default). The registry default stays within the operational maximum (8000 ms).
 */
export function forgewingStructuredTaskTimeoutMs(model: string, operationalTimeoutMs: number,
  env: Readonly<Record<string, string | undefined>> = process.env): number {
  // An accepted operator value is the one the operational policy returned; an
  // invalid one fell back to the policy default and does not count as set.
  const raw = env.FORGEWING_TIMEOUT_MS?.trim();
  if (raw && Number(raw) === operationalTimeoutMs) return operationalTimeoutMs;
  return forgewingModelProfile(model)?.timeouts.structuredTaskMs ?? operationalTimeoutMs;
}

/** Shadow structured tasks by default; Recovery V2 passes its own isolated capability. */
export function getForgewingRuntimeConfig(
  capability: 'structured_tasks' | 'recovery_candidate_v2' = 'structured_tasks',
): ForgewingRuntimeConfig {
  const operational = readRecoveryOperationalConfig(process.env, {
    emitWarnings: true, context: 'runtime_config',
  });
  const resolution = qualifiedModelOrWarn(`runtime_config:${capability}`, operational.masterEnabled, capability);
  // Fail closed: an unqualified model disables every task that reads this
  // config, before any request is built.
  const enabled = operational.masterEnabled && resolution.qualified;
  return {
    enabled,
    disabledReason: enabled ? null : !operational.masterEnabled ? 'gate_off' : 'model_unqualified',
    model: resolution.model,
    timeoutMs: forgewingStructuredTaskTimeoutMs(resolution.model, operational.timeoutMs),
    maxCalls: operational.maxCalls,
    maxOutputTokens: forgewingStructuredTaskOutputCeiling(resolution.model, operational.maxOutputTokens),
  };
}
