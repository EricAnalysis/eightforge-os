import { describe, expect, it } from 'vitest';

import {
  FORGEWING_ACTIVE_MODELS,
  FORGEWING_ALTERNATIVE_MODEL_ID,
  FORGEWING_DEFAULT_MODEL_ID,
  FORGEWING_REGISTERED_MODELS,
  FORGEWING_RETIRED_MODEL_IDS,
  forgewingModelProfile,
  forgewingOutputTokens,
  forgewingSamplingParameters,
  forgewingStructuredEffort,
  forgewingThinkingParameter,
} from './forgewingModelRegistry';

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

  it('shapes Claude 5 requests without sampling parameters, with adaptive thinking at low effort', () => {
    for (const model of FORGEWING_ACTIVE_MODELS) {
      expect(forgewingSamplingParameters(model)).toEqual({});
      expect(forgewingThinkingParameter(model, 'structured')).toEqual({ thinking: { type: 'adaptive' } });
      expect(forgewingStructuredEffort(model)).toEqual({ effort: 'low' });
      expect(forgewingThinkingParameter(model, 'investigation')).toEqual({ thinking: { type: 'between_tools' } });
      expect(forgewingThinkingParameter(model, 'imageReading')).toEqual({ thinking: { type: 'between_tools' } });
    }
    // Retired model keeps its historical shape for evidence only.
    expect(forgewingSamplingParameters('claude-sonnet-4-6')).toEqual({ temperature: 0 });
    expect(forgewingThinkingParameter('claude-sonnet-4-6', 'structured')).toEqual({});
    expect(forgewingStructuredEffort('claude-sonnet-4-6')).toEqual({});
  });

  it('never sends temperature to an unregistered Claude 4.7+ or 5+ identifier', () => {
    expect(forgewingSamplingParameters('claude-haiku-5-1')).toEqual({});
    expect(forgewingSamplingParameters('claude-opus-4-7')).toEqual({});
    expect(forgewingSamplingParameters('claude-sonnet-4-5')).toEqual({ temperature: 0 });
    expect(forgewingThinkingParameter('claude-haiku-5-1', 'structured')).toEqual({});
  });

  it('sizes output allowances for reasoning plus answer, and gives nothing to a retired model', () => {
    expect(forgewingOutputTokens('claude-sonnet-5-5', 'structuredTask', 800)).toBe(2_000);
    expect(forgewingOutputTokens('claude-opus-5-5', 'imageReading', 300)).toBe(500);
    expect(forgewingOutputTokens('claude-sonnet-4-6', 'structuredTask', 800)).toBe(800);
    expect(forgewingOutputTokens('claude-unknown-9', 'imageReading', 300)).toBe(300);
    for (const model of FORGEWING_ACTIVE_MODELS) {
      expect(forgewingModelProfile(model)!.timeouts.structuredTaskMs).toBe(8_000);
    }
  });

  it('records pricing per model', () => {
    expect(forgewingModelProfile('claude-sonnet-5-5')!.pricing).toEqual({ inputUsdPerMtok: 2, outputUsdPerMtok: 10 });
    expect(forgewingModelProfile('claude-opus-5-5')!.pricing).toEqual({ inputUsdPerMtok: 4, outputUsdPerMtok: 20 });
  });
});
