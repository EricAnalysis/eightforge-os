import { describe, expect, it } from 'vitest';
import { approvedForgewingModelOptions } from './forgewingModelOptions';

describe('production ForgeWing model options', () => {
  it('defaults to Sonnet 5.5 and offers Opus 5.5 as the explicit advanced alternative', () => {
    expect(approvedForgewingModelOptions({})).toEqual({ defaultModel: 'claude-sonnet-5-5', options: [
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', capabilities: ['project_ask'] },
      { id: 'claude-opus-5-5', label: 'Opus 5.5 — advanced reasoning', capabilities: ['project_ask'] },
    ] });
  });

  it('never offers the retired Sonnet 4.6, even when it is pinned', () => {
    const pinned = approvedForgewingModelOptions({ FORGEWING_PROJECT_ASK_MODEL: 'claude-sonnet-4-6' });
    expect(pinned.defaultModel).toBeNull();
    expect(pinned.options.map((item) => item.id)).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5']);
  });

  it('marks general investigation on the active models only while its own gate allows it', () => {
    // The code ceiling keeps general investigation disabled whatever the switch says.
    const requested = approvedForgewingModelOptions({ FORGEWING_GENERAL_INVESTIGATION_ENABLED: '1' });
    expect(requested.options.every((item) => !item.capabilities.includes('general_investigation'))).toBe(true);
  });

  it('never advertises a suspended or unapproved model, and names no default it cannot serve', () => {
    expect(approvedForgewingModelOptions({ FORGEWING_SUSPENDED_MODELS: 'claude-sonnet-5-5,claude-opus-5-5' }))
      .toEqual({ defaultModel: null, options: [] });
    expect(approvedForgewingModelOptions({ FORGEWING_PROJECT_ASK_MODEL: 'claude-haiku-9' }).defaultModel).toBeNull();
    const askOnly = approvedForgewingModelOptions({}, { ask: ['claude-sonnet-5-5'], general: [] });
    expect(askOnly.options.map((item) => item.id)).toEqual(['claude-sonnet-5-5']);
  });
});
