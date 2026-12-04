import { createHash } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { buildValueReadingMessagesRequest } from '@/lib/forgewing/runtime/valueReadingClient';
import {
  buildValueReadingProviderRequest,
  createValueReadingProvider,
  valueReadingProviderModel,
} from '@/lib/forgewing/runtime/valueReadingProviderClient';
import { VALUE_READING_EXECUTION, type ValueReadingProviderRequest } from '@/lib/server/valueReadingEngine';

const BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const sha = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');

const request = (model: string): ValueReadingProviderRequest => ({
  requestDigestSha256: 'd'.repeat(64),
  renderDigestSha256: sha(BYTES),
  model,
  timeoutMs: VALUE_READING_EXECUTION.timeoutMs,
  maxOutputTokens: 500,
  promptTemplateId: VALUE_READING_EXECUTION.promptTemplateId,
  promptTemplateVersion: VALUE_READING_EXECUTION.promptTemplateVersion,
  outputSchemaVersion: VALUE_READING_EXECUTION.outputSchemaVersion,
  image: { mediaType: 'image/png', bytes: BYTES },
  textExcerpts: null,
});

describe('production value-reading adapter (2026-12-04 model migration)', () => {
  it('sends Sonnet 5.5 no temperature and thinking off (between_tools), otherwise the frozen request', () => {
    const model = 'claude-sonnet-5-5';
    const built = buildValueReadingProviderRequest(request(model), 'PROMPT');
    const frozen = buildValueReadingMessagesRequest(request(model), 'PROMPT');
    expect(built.body).not.toHaveProperty('temperature');
    expect(built.body).toMatchObject({ model, thinking: { type: 'between_tools' }, max_tokens: 500 });
    // Everything else is the frozen B4.5 request, unchanged.
    const { temperature: _t, ...frozenRest } = frozen.body;
    const { thinking: _thinking, ...rest } = built.body;
    expect(rest).toEqual(frozenRest);
    expect(built.options).toEqual(frozen.options);
  });

  it('sends Opus 5.5 adaptive thinking at low effort, never between_tools (a 400 on Opus 5.5)', () => {
    const model = 'claude-opus-5-5';
    const built = buildValueReadingProviderRequest(request(model), 'PROMPT');
    const frozen = buildValueReadingMessagesRequest(request(model), 'PROMPT');
    expect(built.body).not.toHaveProperty('temperature');
    expect(built.body).toMatchObject({ model, thinking: { type: 'adaptive' } });
    // Effort joins the frozen output_config; the frozen format is unchanged.
    expect(built.body.output_config).toEqual({ ...frozen.body.output_config, effort: 'low' });
    const { temperature: _t, output_config: _fo, ...frozenRest } = frozen.body;
    const { thinking: _thinking, output_config: _bo, ...rest } = built.body;
    expect(rest).toEqual(frozenRest);
    expect(built.options).toEqual(frozen.options);
  });

  it('keeps the frozen builder checks: a mismatched render digest is refused', () => {
    expect(() => buildValueReadingProviderRequest({ ...request('claude-sonnet-5-5'), renderDigestSha256: '0'.repeat(64) },
      'PROMPT')).toThrow('render_digest_mismatch');
  });

  it('resolves the model from the value_reading policy, never ANTHROPIC_MODEL', () => {
    expect(valueReadingProviderModel({})).toBe('claude-sonnet-5-5');
    expect(valueReadingProviderModel({ FORGEWING_MODEL: 'claude-opus-5-5', ANTHROPIC_MODEL: 'claude-x' })).toBe('claude-opus-5-5');
  });

  it('returns only a complete answer from the requested model (Codex F3)', async () => {
    const create = vi.fn();
    const model = 'claude-sonnet-5-5';
    const usage = { input_tokens: 900, output_tokens: 20 };
    const provider = createValueReadingProvider({ model, prompt: 'PROMPT', client: () => ({ messages: { create } }) });
    const read = () => provider.read(request(model), new AbortController().signal);
    create.mockResolvedValueOnce({ model, usage, stop_reason: 'end_turn', content: [{ type: 'text', text: '{"kind":"unreadable"}' }] });
    await expect(read()).resolves.toBe('{"kind":"unreadable"}');
    expect(create.mock.calls[0]![0]).not.toHaveProperty('temperature');
    create.mockResolvedValueOnce({ model, usage, stop_reason: 'max_tokens', content: [{ type: 'text', text: '{' }] });
    await expect(read()).rejects.toThrow('provider_truncated_output');
    create.mockResolvedValueOnce({ model, usage, stop_reason: 'refusal', content: [] });
    await expect(read()).rejects.toThrow('provider_refusal');
    create.mockResolvedValueOnce({ model, stop_reason: 'end_turn', content: [{ type: 'text', text: '{"kind":"unreadable"}' }] });
    await expect(read()).rejects.toThrow('provider_incomplete');
    create.mockResolvedValueOnce({ model: 'claude-opus-5-5', usage, stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }] });
    await expect(read()).rejects.toMatchObject({ code: 'provider_model_mismatch' });
  });
});
