import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { PROJECT_ASK_QUALIFIED_MODELS, resolveProjectAskModel } from './askModel';

describe('Project Ask model qualification (D3)', () => {
  it('defaults to Sonnet 5.5, offers Opus 5.5 explicitly, and never falls back', () => {
    expect([...PROJECT_ASK_QUALIFIED_MODELS]).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5']);
    expect(resolveProjectAskModel({})).toEqual({ model: 'claude-sonnet-5-5', source: 'default', qualified: true });
    expect(resolveProjectAskModel({}, 'claude-opus-5-5'))
      .toEqual({ model: 'claude-opus-5-5', source: 'requested', qualified: true });
    expect(resolveProjectAskModel({ FORGEWING_PROJECT_ASK_MODEL: 'claude-opus-5-5' }))
      .toEqual({ model: 'claude-opus-5-5', source: 'FORGEWING_PROJECT_ASK_MODEL', qualified: true });
    // Retired 2026-12-04: refused when pinned or selected, never swapped for another model.
    expect(resolveProjectAskModel({ FORGEWING_PROJECT_ASK_MODEL: 'claude-sonnet-4-6' }))
      .toEqual({ model: 'claude-sonnet-4-6', source: 'FORGEWING_PROJECT_ASK_MODEL', qualified: false });
    expect(resolveProjectAskModel({}, 'claude-sonnet-4-6').qualified).toBe(false);
    expect(resolveProjectAskModel({}, 'claude-haiku-9'))
      .toEqual({ model: 'claude-haiku-9', source: 'requested', qualified: false });
  });

  it('is independent of the shared ANTHROPIC_MODEL, the Forgewing allowlist and FORGEWING_MODEL', () => {
    expect(resolveProjectAskModel({ FORGEWING_MODEL: 'claude-sonnet-4-6', ANTHROPIC_MODEL: 'claude-unqualified-9' }))
      .toEqual({ model: 'claude-sonnet-5-5', source: 'default', qualified: true });
  });

  it('refuses a suspended Ask model without changing the requested identity or substituting another', () => {
    expect(resolveProjectAskModel({ FORGEWING_SUSPENDED_MODELS: 'claude-sonnet-5-5' }))
      .toEqual({ model: 'claude-sonnet-5-5', source: 'default', qualified: false });
    expect(resolveProjectAskModel({ FORGEWING_SUSPENDED_MODELS: 'claude-opus-5-5' }, 'claude-opus-5-5').qualified).toBe(false);
  });

  it('the Ask route and client take the model only from the Ask resolver', () => {
    const route = readFileSync('app/api/projects/[id]/ask/route.ts', 'utf8');
    const client = readFileSync('lib/server/ai/askProject.ts', 'utf8');
    expect(route).not.toMatch(/getClaudeModel|FORGEWING_QUALIFIED_MODELS|resolveForgewingModel/);
    expect(client).not.toMatch(/getClaudeModel/);
    expect(route).toContain('const askModel = resolveProjectAskModel(process.env, requestedModel);');
    expect(route.indexOf('if (!askModel.qualified)')).toBeLessThan(route.indexOf('buildAskProjectContext({'));
    expect(route.indexOf('if (!askModel.qualified)')).toBeLessThan(route.indexOf('reserveForgewingProviderCall(admin'));
  });
});
