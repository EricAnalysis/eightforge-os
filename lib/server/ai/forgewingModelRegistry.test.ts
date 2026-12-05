import { describe, expect, it } from 'vitest';

import {
  FORGEWING_ACTIVE_MODELS,
  FORGEWING_ALTERNATIVE_MODEL_ID,
  FORGEWING_DEFAULT_MODEL_ID,
  FORGEWING_REGISTERED_MODELS,
  FORGEWING_RETIRED_MODEL_IDS,
  forgewingEffort,
  forgewingModelProfile,
  forgewingOutputTokens,
  forgewingSamplingParameters,
  forgewingStructuredEffort,
  forgewingThinkingParameter,
  forgewingTimeoutMs,
  RECOVERY_V2_OUTPUT_TOKENS,
  RECOVERY_V2_TIMEOUT_MS,
  type ModelRequestShape,
} from './forgewingModelRegistry';
import { readRecoveryOperationalConfig } from '@/lib/extraction/recovery/recoveryOperationalPolicy';

const SHAPES: readonly ModelRequestShape[] = ['structured', 'recoveryCandidateV2', 'investigation', 'imageReading'];

describe('ForgeWing model registry', () => {
  it('names Sonnet 5.5 the default, Opus 5.5 the alternative, and retires Sonnet 4.6', () => {
    expect(FORGEWING_DEFAULT_MODEL_ID).toBe('claude-sonnet-5-5');
    expect(FORGEWING_ALTERNATIVE_MODEL_ID).toBe('claude-opus-5-5');
    expect(FORGEWING_ACTIVE_MODELS).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5']);
    expect(FORGEWING_RETIRED_MODEL_IDS).toEqual(['claude-sonnet-4-6']);
    expect(Object.isFrozen(FORGEWING_REGISTERED_MODELS)).toBe(true);
    expect(Object.isFrozen(FORGEWING_ACTIVE_MODELS)).toBe(true);
    for (const profile of Object.values(FORGEWING_REGISTERED_MODELS)) {
      expect(forgewingModelProfile(profile.id)).toBe(profile);
    }
    expect(forgewingModelProfile(' claude-opus-5-5 ')?.role).toBe('alternative');
    expect(forgewingModelProfile('claude-unknown-9')).toBeNull();
  });

  it('shapes Claude 5 requests without sampling parameters, with adaptive thinking at low effort for structured tasks', () => {
    for (const model of FORGEWING_ACTIVE_MODELS) {
      expect(forgewingSamplingParameters(model)).toEqual({});
      expect(forgewingThinkingParameter(model, 'structured')).toEqual({ thinking: { type: 'adaptive' } });
      expect(forgewingStructuredEffort(model)).toEqual({ effort: 'low' });
    }
    // Sonnet 5.5 turns thinking off with between_tools (disabled is a 400), and
    // then sends no effort, for Recovery V2, investigations and image reading.
    for (const shape of ['recoveryCandidateV2', 'investigation', 'imageReading'] as const) {
      expect(forgewingThinkingParameter('claude-sonnet-5-5', shape)).toEqual({ thinking: { type: 'between_tools' } });
      expect(forgewingEffort('claude-sonnet-5-5', shape)).toEqual({});
    }
    // Retired model keeps its historical shape for evidence only.
    expect(forgewingSamplingParameters('claude-sonnet-4-6')).toEqual({ temperature: 0 });
    expect(forgewingThinkingParameter('claude-sonnet-4-6', 'structured')).toEqual({});
    expect(forgewingStructuredEffort('claude-sonnet-4-6')).toEqual({});
  });

  it('never sends Opus 5.5 between_tools or disabled thinking, and always states its effort', () => {
    // Opus 5.5 thinks on every request; between_tools and disabled are rejected
    // with a 400, and its default effort (medium) would cost more than recorded.
    for (const shape of SHAPES) {
      expect(forgewingThinkingParameter('claude-opus-5-5', shape)).toEqual({ thinking: { type: 'adaptive' } });
      expect(forgewingEffort('claude-opus-5-5', shape)).toEqual({ effort: 'low' });
    }
  });

  it('never sends temperature to an unregistered Claude 4.7+ or 5+ identifier', () => {
    expect(forgewingSamplingParameters('claude-haiku-5-1')).toEqual({});
    expect(forgewingSamplingParameters('claude-opus-4-7')).toEqual({});
    expect(forgewingSamplingParameters('claude-sonnet-4-5')).toEqual({ temperature: 0 });
    expect(forgewingThinkingParameter('claude-haiku-5-1', 'structured')).toEqual({});
  });

  it('sizes output allowances for reasoning plus answer, and gives nothing to a retired model', () => {
    expect(forgewingOutputTokens('claude-sonnet-5-5', 'structuredTask', 800)).toBe(2_000);
    expect(forgewingOutputTokens('claude-sonnet-5-5', 'imageReading', 300)).toBe(500);
    // Opus reasons on image reading too, so its allowance covers reasoning plus answer.
    expect(forgewingOutputTokens('claude-opus-5-5', 'imageReading', 300)).toBe(1_200);
    expect(forgewingOutputTokens('claude-sonnet-4-6', 'structuredTask', 800)).toBe(800);
    expect(forgewingOutputTokens('claude-unknown-9', 'imageReading', 300)).toBe(300);
    for (const model of FORGEWING_ACTIVE_MODELS) {
      expect(forgewingModelProfile(model)!.timeouts.structuredTaskMs).toBe(180_000);
      // Recovery V2 has its own limits, not the structured-task ones.
      expect(forgewingOutputTokens(model, 'recoveryCandidateV2', 400)).toBe(RECOVERY_V2_OUTPUT_TOKENS);
      expect(forgewingTimeoutMs(model, 'recoveryCandidateV2Ms', 3_000)).toBe(RECOVERY_V2_TIMEOUT_MS);
    }
    expect(RECOVERY_V2_OUTPUT_TOKENS).toBe(600);
    expect(RECOVERY_V2_TIMEOUT_MS).toBe(180_000);
    expect(forgewingOutputTokens('claude-sonnet-4-6', 'recoveryCandidateV2', 400)).toBe(400);
  });

  it('keeps every registry default inside the operational policy hard bounds', () => {
    // The policy accepts each value without a warning, so no registry default
    // depends on a value an operator could not also set.
    for (const profile of Object.values(FORGEWING_REGISTERED_MODELS)) {
      for (const tokens of Object.values(profile.outputTokens)) {
        if (tokens < 128) continue; // image reading is not a Recovery setting
        const config = readRecoveryOperationalConfig({ FORGEWING_MAX_OUTPUT_TOKENS: String(tokens) });
        expect(config.maxOutputTokens, `${profile.id} ${tokens}`).toBe(tokens);
        expect(config.warnings).toEqual([]);
      }
      for (const ms of Object.values(profile.timeouts)) {
        const config = readRecoveryOperationalConfig({ FORGEWING_TIMEOUT_MS: String(ms) });
        expect(config.timeoutMs, `${profile.id} ${ms}`).toBe(ms);
        expect(config.warnings).toEqual([]);
      }
    }
  });

  it('records pricing per model', () => {
    expect(forgewingModelProfile('claude-sonnet-5-5')!.pricing).toEqual({ inputUsdPerMtok: 2, outputUsdPerMtok: 10 });
    expect(forgewingModelProfile('claude-opus-5-5')!.pricing).toEqual({ inputUsdPerMtok: 4, outputUsdPerMtok: 20 });
  });
});
