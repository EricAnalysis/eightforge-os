import { describe, expect, it } from 'vitest';
import { isForgewingModelAvailable, isForgewingModelSuspendedOrRetired,
  FORGEWING_RETIRED_MODELS } from './forgewingModelAvailability';

describe('ForgeWing model availability', () => {
  const approved = ['claude-sonnet-4-6', 'claude-sonnet-5-5', 'claude-opus-5-5'];

  it('never lets configuration approve a model', () => {
    expect(isForgewingModelAvailable('claude-unknown-9', approved,
      { FORGEWING_SUSPENDED_MODELS: '' })).toBe(false);
    expect(isForgewingModelAvailable('claude-opus-5-5', ['claude-sonnet-4-6'], {})).toBe(false);
  });

  it('suspends an exact approved model without switching to another', () => {
    const env = { FORGEWING_SUSPENDED_MODELS: ' claude-opus-5-5 , claude-sonnet-4-6 ' };
    expect(isForgewingModelAvailable('claude-opus-5-5', approved, env)).toBe(false);
    expect(isForgewingModelAvailable('claude-sonnet-5-5', approved, env)).toBe(true);
    expect(isForgewingModelSuspendedOrRetired('claude-opus-5-5', env)).toBe(true);
  });

  it('retirement is a reviewed code list and preserves historical model identity', () => {
    // 2026-12-04 migration directive: the registry retires Sonnet 4.6.
    expect(FORGEWING_RETIRED_MODELS).toEqual(['claude-sonnet-4-6']);
    expect(Object.isFrozen(FORGEWING_RETIRED_MODELS)).toBe(true);
    expect(isForgewingModelAvailable('claude-sonnet-4-6', approved, {})).toBe(false);
    expect(isForgewingModelSuspendedOrRetired('claude-sonnet-4-6', {})).toBe(true);
    expect(isForgewingModelSuspendedOrRetired('claude-sonnet-5-5', {})).toBe(false);
    expect(isForgewingModelAvailable('claude-opus-5-5', approved, {}, ['claude-opus-5-5']))
      .toBe(false);
  });
});
