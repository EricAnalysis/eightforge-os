import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  FORGEWING_STRUCTURED_TASK_OUTPUT_TOKENS_BY_MODEL,
  forgewingStructuredTaskOutputCeiling,
  forgewingRecoveryCandidateV2OutputCeiling,
  forgewingEffectiveLimit,
  getForgewingRuntimeConfig,
  isForgewingColumnMappingEnabled,
  isForgewingObservationArbitrationEnabled,
  isForgewingPricingInterpretationEnabled,
  isForgewingPricingRateClusterRecoveryEnabled,
  isForgewingTableContinuationEnabled,
} from '@/lib/forgewing/runtime/modelConfig';

describe('Forgewing runtime limits and task gates', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('gives structured tasks and Recovery V2 their own registry limits, and nothing to a retired model', () => {
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
    vi.stubEnv('FORGEWING_MAX_OUTPUT_TOKENS', '');
    vi.stubEnv('FORGEWING_TIMEOUT_MS', '');
    expect(FORGEWING_STRUCTURED_TASK_OUTPUT_TOKENS_BY_MODEL).toEqual({ 'claude-sonnet-5-5': 2_000, 'claude-opus-5-5': 2_000 });
    for (const model of ['claude-sonnet-5-5', 'claude-opus-5-5']) {
      vi.stubEnv('FORGEWING_MODEL', model);
      vi.stubEnv('FORGEWING_RECOVERY_V2_MODEL', model);
      expect(getForgewingRuntimeConfig('structured_tasks')).toMatchObject({ maxOutputTokens: 2_000, timeoutMs: 180_000 });
      expect(getForgewingRuntimeConfig('recovery_candidate_v2')).toMatchObject({ maxOutputTokens: 600, timeoutMs: 180_000 });
    }
    expect(forgewingStructuredTaskOutputCeiling('claude-sonnet-5-5', 400)).toBe(2_000);
    expect(forgewingStructuredTaskOutputCeiling('claude-sonnet-4-6', 800)).toBe(800);
    expect(forgewingStructuredTaskOutputCeiling('test-model', 800)).toBe(800);
    expect(forgewingRecoveryCandidateV2OutputCeiling('claude-sonnet-5-5', 400)).toBe(600);
    expect(forgewingRecoveryCandidateV2OutputCeiling('claude-opus-5-5', 400)).toBe(600);
    expect(forgewingRecoveryCandidateV2OutputCeiling('claude-sonnet-4-6', 400)).toBe(400);
  });

  it('never lets a registry default override a lower operator cap (Codex F2)', () => {
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
    for (const model of ['claude-sonnet-5-5', 'claude-opus-5-5']) {
      vi.stubEnv('FORGEWING_MODEL', model);
      vi.stubEnv('FORGEWING_RECOVERY_V2_MODEL', model);
      vi.stubEnv('FORGEWING_MAX_OUTPUT_TOKENS', '300');
      vi.stubEnv('FORGEWING_TIMEOUT_MS', '2500');
      expect(getForgewingRuntimeConfig('structured_tasks')).toMatchObject({ maxOutputTokens: 300, timeoutMs: 2_500 });
      expect(getForgewingRuntimeConfig('recovery_candidate_v2')).toMatchObject({ maxOutputTokens: 300, timeoutMs: 2_500 });
      // A higher operator value never raises a model above its registry limit.
      vi.stubEnv('FORGEWING_MAX_OUTPUT_TOKENS', '1500');
      vi.stubEnv('FORGEWING_TIMEOUT_MS', '8000');
      expect(getForgewingRuntimeConfig('structured_tasks')).toMatchObject({ maxOutputTokens: 1_500, timeoutMs: 8_000 });
      expect(getForgewingRuntimeConfig('recovery_candidate_v2')).toMatchObject({ maxOutputTokens: 600, timeoutMs: 8_000 });
    }
    // A model with no registry limit keeps the operational value.
    expect(forgewingEffectiveLimit(null, 800, true)).toBe(800);
    expect(forgewingEffectiveLimit(2_000, 800, false)).toBe(2_000);
    expect(forgewingEffectiveLimit(2_000, 300, true)).toBe(300);
    expect(forgewingEffectiveLimit(600, 1_500, true)).toBe(600);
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
});
