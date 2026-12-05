import { describe, expect, it, vi } from 'vitest';

import {
  buildCaseInvestigationMessagesRequest,
  CASE_INVESTIGATION_OUTPUT_JSON_SCHEMA,
  createClaudeCaseInvestigationProvider,
} from '@/lib/forgewing/runtime/caseInvestigationClient';

const REQUEST = { system: 'sys', context: [{ kind: 'validator_findings' }], offeredActionKinds: ['open_document'] };

describe('case investigation Claude adapter (P3b)', () => {
  it('builds a bounded, deterministic structured-output request', () => {
    const built = buildCaseInvestigationMessagesRequest('claude-sonnet-4-6', REQUEST);
    expect(built.body).toMatchObject({ model: 'claude-sonnet-4-6', temperature: 0, max_tokens: 1_500, system: 'sys' });
    expect(built.options).toEqual({ timeout: 180_000, maxRetries: 0 });
    expect(JSON.parse(built.body.messages[0]!.content)).toEqual({
      offered_action_kinds: ['open_document'], context: [{ kind: 'validator_findings' }] });
    expect(CASE_INVESTIGATION_OUTPUT_JSON_SCHEMA.required).toEqual(['diagnosis', 'rankedActionKinds', 'rationale', 'citations']);
    expect(() => buildCaseInvestigationMessagesRequest(' ', REQUEST)).toThrow('provider_model_missing');
  });

  it('keeps the Sonnet 4.6 body byte-identical and adapts only sampling, thinking and effort for Sonnet 5.5 (v5)', () => {
    const v3 = buildCaseInvestigationMessagesRequest('claude-sonnet-4-6', REQUEST);
    expect(Object.keys(v3.body)).toEqual(['model', 'temperature', 'max_tokens', 'system', 'messages', 'output_config']);
    expect(Object.keys(v3.body.output_config)).toEqual(['format']);
    const v5 = buildCaseInvestigationMessagesRequest('claude-sonnet-5-5', REQUEST);
    expect(Object.keys(v5.body)).toEqual(['model', 'thinking', 'max_tokens', 'system', 'messages', 'output_config']);
    expect(v5.body).toMatchObject({ model: 'claude-sonnet-5-5', thinking: { type: 'adaptive' }, output_config: { effort: 'low' } });
    expect(v5.body).not.toHaveProperty('temperature');
    const { model: _a, temperature: _b, output_config: v3Output, ...v3Rest } = v3.body as Record<string, unknown>;
    const { model: _c, thinking: _d, output_config: v5Output, ...v5Rest } = v5.body as Record<string, unknown>;
    expect(JSON.stringify(v5Rest)).toBe(JSON.stringify(v3Rest));
    const { effort: _e, ...v5Format } = v5Output as Record<string, unknown>;
    expect(JSON.stringify(v5Format)).toBe(JSON.stringify(v3Output));
    expect(v5.options).toEqual(v3.options);
  });

  it('returns only a complete answer from the requested model; truncation, refusal, unmetered and substitution fail (Codex F3)', async () => {
    const usage = { input_tokens: 100, output_tokens: 40 };
    const model = 'claude-sonnet-5-5';
    const create = vi.fn()
      .mockResolvedValueOnce({ model, usage, content: [{ type: 'text', text: '{"a":1}' }], stop_reason: 'end_turn' })
      .mockResolvedValueOnce({ model, usage, content: [{ type: 'text', text: '{"a"' }], stop_reason: 'max_tokens' })
      .mockResolvedValueOnce({ model, usage, content: [], stop_reason: 'refusal' })
      .mockResolvedValueOnce({ model, content: [{ type: 'text', text: '{"a":1}' }], stop_reason: 'end_turn' })
      .mockResolvedValueOnce({ model: 'claude-opus-5-5', usage, content: [{ type: 'text', text: '{"a":1}' }], stop_reason: 'end_turn' });
    const provider = createClaudeCaseInvestigationProvider({ model, client: () => ({ messages: { create } }) as never });
    expect(provider.providerModel).toBe(model);
    await expect(provider.investigate(REQUEST)).resolves.toBe('{"a":1}');
    await expect(provider.investigate(REQUEST)).rejects.toMatchObject({ message: 'provider_truncated_output' });
    await expect(provider.investigate(REQUEST)).rejects.toMatchObject({ message: 'provider_refusal' });
    await expect(provider.investigate(REQUEST)).rejects.toMatchObject({ message: 'provider_incomplete' });
    await expect(provider.investigate(REQUEST)).rejects.toMatchObject({ code: 'provider_model_mismatch' });
    expect(create.mock.calls[0]![1]).toMatchObject({ timeout: 180_000, maxRetries: 0 });
  });
});
