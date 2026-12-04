import { describe, expect, it } from 'vitest';
import { approvedForgewingModelOptions } from './forgewingModelOptions';

describe('production ForgeWing model options', () => {
  it('defaults to Sonnet 5.5 and offers Opus 5.5 as the explicit advanced alternative', () => {
    expect(approvedForgewingModelOptions({})).toEqual({ defaultModel: 'claude-sonnet-5-5', options: [
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', capabilities: ['project_ask'] },
      { id: 'claude-opus-5-5', label: 'Opus 5.5 — advanced reasoning', capabilities: ['project_ask'] },
    ] });
  });

  it('offers Sonnet 4.6 only while it is pinned as the rollback default', () => {
    const rolledBack = approvedForgewingModelOptions({ FORGEWING_PROJECT_ASK_MODEL: 'claude-sonnet-4-6' });
    expect(rolledBack.defaultModel).toBe('claude-sonnet-4-6');
    expect(rolledBack.options.map((item) => item.id)).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-4-6']);
  });

  it('never advertises a suspended or unapproved model, and names no default it cannot serve', () => {
    expect(approvedForgewingModelOptions({ FORGEWING_SUSPENDED_MODELS: 'claude-sonnet-5-5,claude-opus-5-5' }))
      .toEqual({ defaultModel: null, options: [] });
    expect(approvedForgewingModelOptions({ FORGEWING_PROJECT_ASK_MODEL: 'claude-haiku-9' }).defaultModel).toBeNull();
    const askOnly = approvedForgewingModelOptions({}, { ask: ['claude-sonnet-5-5'], general: [] });
    expect(askOnly.options.map((item) => item.id)).toEqual(['claude-sonnet-5-5']);
  });
});
