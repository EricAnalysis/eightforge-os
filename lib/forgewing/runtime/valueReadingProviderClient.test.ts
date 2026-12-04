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
  it.each(['claude-sonnet-5-5', 'claude-opus-5-5'])('sends %s no temperature and between_tools reasoning', (model) => {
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

  it('keeps the frozen builder checks: a mismatched render digest is refused', () => {
    expect(() => buildValueReadingProviderRequest({ ...request('claude-sonnet-5-5'), renderDigestSha256: '0'.repeat(64) },
      'PROMPT')).toThrow('render_digest_mismatch');
  });

  it('resolves the model from the value_reading policy, never ANTHROPIC_MODEL', () => {
    expect(valueReadingProviderModel({})).toBe('claude-sonnet-5-5');
    expect(valueReadingProviderModel({ FORGEWING_MODEL: 'claude-opus-5-5', ANTHROPIC_MODEL: 'claude-x' })).toBe('claude-opus-5-5');
  });

  it('reports truncation and refusal as provider failures', async () => {
    const create = vi.fn();
    const provider = createValueReadingProvider({ model: 'claude-sonnet-5-5', prompt: 'PROMPT', client: () => ({ messages: { create } }) });
    create.mockResolvedValueOnce({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"kind":"unreadable"}' }] });
    await expect(provider.read(request('claude-sonnet-5-5'), new AbortController().signal)).resolves.toBe('{"kind":"unreadable"}');
    expect(create.mock.calls[0]![0]).not.toHaveProperty('temperature');
    create.mockResolvedValueOnce({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '{' }] });
    await expect(provider.read(request('claude-sonnet-5-5'), new AbortController().signal)).rejects.toThrow('provider_truncated_output');
    create.mockResolvedValueOnce({ stop_reason: 'refusal', content: [] });
    await expect(provider.read(request('claude-sonnet-5-5'), new AbortController().signal)).rejects.toThrow('provider_refusal');
  });
});
