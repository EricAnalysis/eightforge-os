import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  FORGEWING_QUALIFIED_MODELS,
  evaluateForgewingModelPolicyCandidate,
  FORGEWING_INTENDED_MODEL_POLICY,
  getForgewingRuntimeConfig,
  getForgewingRepositoryPlanRuntimeConfig,
  getForgewingWorkflowAssessmentRuntimeConfig,
  isForgewingColumnMappingEnabled,
  isForgewingObservationArbitrationEnabled,
  isForgewingPricingInterpretationEnabled,
  isForgewingPricingRateClusterRecoveryEnabled,
  isForgewingModelQualified,
  isForgewingRepositoryPlanGuidanceEnabled,
  isForgewingTableContinuationEnabled,
  isForgewingWorkflowAssessmentEnabled,
  resolveForgewingModel,
} from '@/lib/forgewing/runtime/modelConfig';

describe('Forgewing runtime configuration', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is default-off with conservative defaults', () => {
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '');
    vi.stubEnv('FORGEWING_MODEL', '');
    vi.stubEnv('ANTHROPIC_MODEL', '');
    expect(getForgewingRuntimeConfig()).toMatchObject({
      enabled: false,
      model: 'claude-sonnet-4-6',
      timeoutMs: 3_000,
      maxCalls: 1,
      maxOutputTokens: 800,
    });
  });

  it('uses the Forgewing model override and rejects unsafe numeric configuration', () => {
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
    vi.stubEnv('FORGEWING_MODEL', ' claude-sonnet-4-6 ');
    vi.stubEnv('FORGEWING_TIMEOUT_MS', '999999');
    vi.stubEnv('FORGEWING_MAX_CALLS', '-1');
    vi.stubEnv('FORGEWING_MAX_OUTPUT_TOKENS', 'NaN');
    expect(getForgewingRuntimeConfig()).toMatchObject({
      enabled: true,
      disabledReason: null,
      model: 'claude-sonnet-4-6',
      timeoutMs: 3_000,
      maxCalls: 1,
      maxOutputTokens: 800,
    });
  });

  it('fails closed with model_unqualified on any model outside the qualified list', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
    vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_ENABLED', '1');
    vi.stubEnv('FORGEWING_REPOSITORY_PLAN_GUIDANCE_ENABLED', '1');
    for (const model of ['claude-forgewing', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-4-6-x']) {
      vi.stubEnv('FORGEWING_MODEL', model);
      expect(getForgewingRuntimeConfig()).toMatchObject({ enabled: false, disabledReason: 'model_unqualified', model });
      expect(getForgewingRepositoryPlanRuntimeConfig())
        .toMatchObject({ enabled: false, disabledReason: 'model_unqualified', model });
      expect(isForgewingWorkflowAssessmentEnabled()).toBe(false);
      expect(isForgewingRepositoryPlanGuidanceEnabled()).toBe(false);
    }
    expect(warn).toHaveBeenCalledWith(
      '[forgewingModelConfig] model_unqualified: Forgewing stays disabled',
      expect.objectContaining({ model: 'claude-sonnet-5-5' }),
    );
    warn.mockRestore();
  });

  it('never silently inherits an unqualified shared model when FORGEWING_MODEL is unset', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
    vi.stubEnv('FORGEWING_MODEL', '');
    vi.stubEnv('ANTHROPIC_MODEL', 'claude-sonnet-5-5');
    expect(resolveForgewingModel()).toEqual({ model: 'claude-sonnet-5-5', source: 'shared_model', qualified: false });
    expect(getForgewingRuntimeConfig()).toMatchObject({ enabled: false, disabledReason: 'model_unqualified' });

    vi.stubEnv('ANTHROPIC_MODEL', '');
    expect(resolveForgewingModel()).toEqual({ model: 'claude-sonnet-4-6', source: 'shared_model', qualified: true });
    expect(getForgewingRuntimeConfig()).toMatchObject({ enabled: true, disabledReason: null });
  });

  it('qualification is code, not configuration: the list is frozen and names only the measured model', () => {
    expect(FORGEWING_QUALIFIED_MODELS).toEqual(['claude-sonnet-4-6']);
    expect(Object.isFrozen(FORGEWING_QUALIFIED_MODELS)).toBe(true);
    expect(isForgewingModelQualified(' claude-sonnet-4-6 ')).toBe(true);
  });

  it('suspends the baseline without selecting a replacement', () => {
    const env = { FORGEWING_MODEL: 'claude-sonnet-4-6', FORGEWING_SUSPENDED_MODELS: 'claude-sonnet-4-6' };
    expect(resolveForgewingModel(env)).toEqual({ model: 'claude-sonnet-4-6',
      source: 'forgewing_model', qualified: false });
  });

  it('can evaluate primary and secondary candidates without activating or implicitly qualifying either', () => {
    expect(FORGEWING_INTENDED_MODEL_POLICY).toEqual({
      primaryModel: 'claude-sonnet-5-5', secondaryModel: 'claude-opus-5-5',
      operationalBaseline: 'claude-sonnet-4-6',
    });
    expect(evaluateForgewingModelPolicyCandidate(FORGEWING_INTENDED_MODEL_POLICY))
      .toMatchObject({ primaryQualified: false, secondaryQualified: false });
    const selection = { primaryModel: ' claude-opus-5-5 ', secondaryModel: 'claude-sonnet-5-5' };
    expect(evaluateForgewingModelPolicyCandidate(selection)).toEqual({
      primaryModel: 'claude-opus-5-5', secondaryModel: 'claude-sonnet-5-5',
      primaryQualified: false, secondaryQualified: false,
    });
    expect(evaluateForgewingModelPolicyCandidate(selection,
      ['claude-opus-5-5', 'claude-sonnet-5-5'])).toMatchObject({
      primaryQualified: true, secondaryQualified: true,
    });
    expect(evaluateForgewingModelPolicyCandidate({ primaryModel: 'claude-opus-5-5',
      secondaryModel: 'claude-opus-5-5' }, ['claude-opus-5-5']))
      .toMatchObject({ primaryQualified: true, secondaryQualified: false });
    expect(evaluateForgewingModelPolicyCandidate({ primaryModel: 'claude-sonnet-4-6',
      secondaryModel: null }, ['claude-opus-5-5', 'claude-sonnet-5-5']))
      .toMatchObject({ primaryQualified: false, secondaryQualified: false });
    expect(FORGEWING_QUALIFIED_MODELS).toEqual(['claude-sonnet-4-6']);
  });

  it('gives Workflow Assessment its own bounded runtime, never the shadow-extraction limits (S3)', () => {
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
    vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_ENABLED', '1');
    vi.stubEnv('FORGEWING_MODEL', 'claude-sonnet-4-6');
    // D2/D4 defaults: a complete assessment needs more than the old 4,000 tokens / 15 s.
    expect(getForgewingWorkflowAssessmentRuntimeConfig()).toMatchObject({
      enabled: true, disabledReason: null, model: 'claude-sonnet-4-6',
      timeoutMs: 600_000, maxCalls: 1, maxOutputTokens: 26_000,
    });
    // The exact ceilings are accepted from the environment.
    vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_TIMEOUT_MS', '600000');
    vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_MAX_OUTPUT_TOKENS', '26000');
    expect(getForgewingWorkflowAssessmentRuntimeConfig()).toMatchObject({ timeoutMs: 600_000, maxOutputTokens: 26_000 });
    // Lower in-range values are honoured.
    vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_TIMEOUT_MS', '18000');
    vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_MAX_OUTPUT_TOKENS', '8000');
    expect(getForgewingWorkflowAssessmentRuntimeConfig()).toMatchObject({ timeoutMs: 18_000, maxOutputTokens: 8_000 });
    // One past each ceiling, below each floor, or non-numeric falls back to the default
    // (existing policy). The one-attempt sweep must keep fitting its 660 s route.
    for (const [timeout, tokens] of [['600001', '26001'], ['999', '799'], ['seven minutes', '16k']] as const) {
      vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_TIMEOUT_MS', timeout);
      vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_MAX_OUTPUT_TOKENS', tokens);
      expect(getForgewingWorkflowAssessmentRuntimeConfig()).toMatchObject({ timeoutMs: 600_000, maxOutputTokens: 26_000 });
    }
    vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_TIMEOUT_MS', '');
    vi.stubEnv('FORGEWING_WORKFLOW_ASSESSMENT_MAX_OUTPUT_TOKENS', '');
    // Unrelated Forgewing workflows keep their own limits.
    expect(getForgewingRepositoryPlanRuntimeConfig()).toMatchObject({ timeoutMs: 60_000, maxOutputTokens: 8_000 });

    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('FORGEWING_MODEL', 'claude-sonnet-5-5');
    expect(getForgewingWorkflowAssessmentRuntimeConfig())
      .toMatchObject({ enabled: false, disabledReason: 'model_unqualified' });
  });

  it('reports the master gate, not the model, when Forgewing is simply off', () => {
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '');
    vi.stubEnv('FORGEWING_MODEL', 'claude-sonnet-5-5');
    expect(getForgewingRuntimeConfig()).toMatchObject({ enabled: false, disabledReason: 'gate_off' });
  });

  it('falls back to the shared Anthropic model override', () => {
    vi.stubEnv('FORGEWING_MODEL', '');
    vi.stubEnv('ANTHROPIC_MODEL', 'claude-shared-test');
    expect(getForgewingRuntimeConfig().model).toBe('claude-shared-test');
  });

  it('keeps qualified Forgewing and Plan V2 on their dedicated model during a shared-model migration', () => {
    vi.stubEnv('ANTHROPIC_MODEL', 'claude-sonnet-5-5');
    vi.stubEnv('FORGEWING_MODEL', 'claude-sonnet-4-6');
    expect(getForgewingRuntimeConfig().model).toBe('claude-sonnet-4-6');
    expect(getForgewingRepositoryPlanRuntimeConfig().model).toBe('claude-sonnet-4-6');
  });

  it('keeps table continuation default-off behind both the master and task gates', () => {
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '');
    vi.stubEnv('FORGEWING_TABLE_CONTINUATION_ENABLED', '1');
    expect(isForgewingTableContinuationEnabled()).toBe(false);

    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
    vi.stubEnv('FORGEWING_TABLE_CONTINUATION_ENABLED', '');
    expect(isForgewingTableContinuationEnabled()).toBe(false);

    vi.stubEnv('FORGEWING_TABLE_CONTINUATION_ENABLED', '1');
    expect(isForgewingTableContinuationEnabled()).toBe(true);
  });

  it('keeps column mapping default-off behind both the master and task gates', () => {
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '');
    vi.stubEnv('FORGEWING_COLUMN_MAPPING_ENABLED', '1');
    expect(isForgewingColumnMappingEnabled()).toBe(false);

    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
    vi.stubEnv('FORGEWING_COLUMN_MAPPING_ENABLED', '');
    expect(isForgewingColumnMappingEnabled()).toBe(false);

    vi.stubEnv('FORGEWING_COLUMN_MAPPING_ENABLED', '1');
    expect(isForgewingColumnMappingEnabled()).toBe(true);
  });

  it('keeps observation arbitration default-off behind both the master and task gates', () => {
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '');
    vi.stubEnv('FORGEWING_OBSERVATION_ARBITRATION_ENABLED', '1');
    expect(isForgewingObservationArbitrationEnabled()).toBe(false);

    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
    vi.stubEnv('FORGEWING_OBSERVATION_ARBITRATION_ENABLED', '');
    expect(isForgewingObservationArbitrationEnabled()).toBe(false);

    vi.stubEnv('FORGEWING_OBSERVATION_ARBITRATION_ENABLED', '1');
    expect(isForgewingObservationArbitrationEnabled()).toBe(true);
  });

  it('keeps pricing interpretation default-off behind both the master and task gates', () => {
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '');
    vi.stubEnv('FORGEWING_PRICING_INTERPRETATION_ENABLED', '1');
    expect(isForgewingPricingInterpretationEnabled()).toBe(false);

    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
    vi.stubEnv('FORGEWING_PRICING_INTERPRETATION_ENABLED', '');
    expect(isForgewingPricingInterpretationEnabled()).toBe(false);

    vi.stubEnv('FORGEWING_PRICING_INTERPRETATION_ENABLED', '1');
    expect(isForgewingPricingInterpretationEnabled()).toBe(true);
  });

  it('keeps pricing rate-cluster recovery default-off behind both gates', () => {
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '');
    vi.stubEnv('FORGEWING_PRICING_RATE_CLUSTER_RECOVERY_ENABLED', '1');
    expect(isForgewingPricingRateClusterRecoveryEnabled()).toBe(false);

    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
    vi.stubEnv('FORGEWING_PRICING_RATE_CLUSTER_RECOVERY_ENABLED', '');
    expect(isForgewingPricingRateClusterRecoveryEnabled()).toBe(false);

    vi.stubEnv('FORGEWING_PRICING_RATE_CLUSTER_RECOVERY_ENABLED', '1');
    expect(isForgewingPricingRateClusterRecoveryEnabled()).toBe(false);
  });

  it('uses dedicated bounded repository-plan settings behind both gates', () => {
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '');
    vi.stubEnv('FORGEWING_REPOSITORY_PLAN_GUIDANCE_ENABLED', '1');
    expect(isForgewingRepositoryPlanGuidanceEnabled()).toBe(false);
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
    vi.stubEnv('FORGEWING_REPOSITORY_PLAN_GUIDANCE_ENABLED', '');
    expect(getForgewingRepositoryPlanRuntimeConfig()).toMatchObject({ enabled: false,
      timeoutMs: 60_000, maxOutputTokens: 8_000 });
    vi.stubEnv('FORGEWING_REPOSITORY_PLAN_GUIDANCE_ENABLED', '1');
    vi.stubEnv('FORGEWING_REPOSITORY_PLAN_TIMEOUT_MS', '120000');
    vi.stubEnv('FORGEWING_REPOSITORY_PLAN_MAX_OUTPUT_TOKENS', '16000');
    expect(getForgewingRepositoryPlanRuntimeConfig()).toMatchObject({ enabled: true,
      timeoutMs: 120_000, maxOutputTokens: 16_000 });
    vi.stubEnv('FORGEWING_REPOSITORY_PLAN_TIMEOUT_MS', '120001');
    vi.stubEnv('FORGEWING_REPOSITORY_PLAN_MAX_OUTPUT_TOKENS', '16001');
    expect(getForgewingRepositoryPlanRuntimeConfig()).toMatchObject({
      timeoutMs: 60_000, maxOutputTokens: 8_000 });
  });
});
