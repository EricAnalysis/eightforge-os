import { describe, expect, it } from 'vitest';
import { approvedForgewingModelOptions } from './forgewingModelOptions';

describe('production ForgeWing model options', () => {
  it('shows only approved available models and never advertises Claude 5 prematurely', () => {
    expect(approvedForgewingModelOptions({})).toEqual({ defaultModel: 'claude-sonnet-4-6',
      options: [{ id: 'claude-sonnet-4-6', label: 'Sonnet 4.6', capabilities: ['project_ask'] }] });
    expect(approvedForgewingModelOptions({ FORGEWING_SUSPENDED_MODELS: 'claude-sonnet-4-6' }))
      .toEqual({ defaultModel: null, options: [] });
    expect(approvedForgewingModelOptions({ FORGEWING_PROJECT_ASK_MODEL: 'claude-sonnet-5-5' }))
      .toEqual({ defaultModel: null,
        options: [{ id: 'claude-sonnet-4-6', label: 'Sonnet 4.6', capabilities: ['project_ask'] }] });
  });

  it('presents approved Sonnet as default and Opus as an explicit option without fallback', () => {
    const options = approvedForgewingModelOptions({ FORGEWING_PROJECT_ASK_MODEL: 'claude-sonnet-5-5' },
      { ask: ['claude-sonnet-4-6', 'claude-sonnet-5-5', 'claude-opus-5-5'], general: [] });
    expect(options.defaultModel).toBe('claude-sonnet-5-5');
    expect(options.options.map((item) => item.id)).toEqual([
      'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-4-6',
    ]);
    expect(options.options[1]?.label).toContain('advanced reasoning');
  });
});
