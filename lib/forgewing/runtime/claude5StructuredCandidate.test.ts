import { beforeEach, describe, expect, it, vi } from 'vitest';

const messagesCreate = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/ai/claudeClient', () => ({
  getClaudeClient: () => ({ messages: { create: messagesCreate } }),
}));

import { buildForgewingStructuredOutputRequest, ForgewingProviderOutputError }
  from '@/lib/forgewing/runtime/client';
import {
  buildClaude55StructuredCandidateRequest,
  CLAUDE_55_STRUCTURED_CANDIDATE_ID,
  Claude55StructuredResponseError,
  createClaude55StructuredCandidateProvider,
} from '@/lib/forgewing/runtime/claude5StructuredCandidate';
import { RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA as schema }
  from '@/lib/forgewing/runtime/structuredOutput';

const request = (model: string) => ({ model, timeoutMs: 5_000, maxOutputTokens: 2_000,
  inputJson: '{"candidate":"source-bound"}' });
const response = (model: string, overrides: Record<string, unknown> = {}) => ({
  id: 'msg-1', _request_id: 'req-1', model, stop_reason: 'end_turn',
  usage: { input_tokens: 12, output_tokens: 8 },
  content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"selectedCandidateId":"id"}' }],
  ...overrides,
});

describe('Claude 5 structured qualification candidate', () => {
  beforeEach(() => messagesCreate.mockReset());

  it('keeps the historical 4.6 request unchanged and gives 5.5 a distinct identity', () => {
    expect(CLAUDE_55_STRUCTURED_CANDIDATE_ID).toBe('forgewing-structured-claude-55-v1');
    expect(buildForgewingStructuredOutputRequest(request('claude-sonnet-4-6'), 'prompt', schema).body)
      .toMatchObject({ model: 'claude-sonnet-4-6', temperature: 0, max_tokens: 2_000 });
    expect(() => buildClaude55StructuredCandidateRequest(request('claude-sonnet-4-6'), 'prompt', schema))
      .toThrow('claude_55_structured_model_unsupported');
  });

  it.each(['claude-sonnet-5-5', 'claude-opus-5-5'])('sends compatible %s request and accepts typed text after thinking', async (model) => {
    const built = buildClaude55StructuredCandidateRequest(request(model), 'prompt', schema);
    expect(built.body).toMatchObject({ model, thinking: { type: 'adaptive' }, max_tokens: 2_000,
      output_config: { effort: 'low', format: { type: 'json_schema', schema } } });
    expect(built.body).not.toHaveProperty('temperature');
    expect(built.body).not.toHaveProperty('top_p');
    expect(built.body).not.toHaveProperty('top_k');
    expect(built.options).toEqual({ timeout: 5_000, maxRetries: 0 });
    messagesCreate.mockResolvedValue(response(model));
    const observations: unknown[] = [];
    await expect(createClaude55StructuredCandidateProvider('prompt', schema, (event) => observations.push(event))(request(model)))
      .resolves.toBe('{"selectedCandidateId":"id"}');
    expect(messagesCreate).toHaveBeenCalledTimes(1);
    expect(observations).toEqual([expect.objectContaining({ returnedModel: model, stopReason: 'end_turn',
      inputTokens: 12, outputTokens: 8 })]);
  });

  it('rejects an unsupported model before any provider call', async () => {
    await expect(createClaude55StructuredCandidateProvider('prompt', schema)(request('claude-unknown-9')))
      .rejects.toThrow('claude_55_structured_model_unsupported');
    expect(messagesCreate).not.toHaveBeenCalled();
  });

  it('rejects a suspended candidate before any provider call', async () => {
    const prior = process.env.FORGEWING_SUSPENDED_MODELS;
    process.env.FORGEWING_SUSPENDED_MODELS = 'claude-opus-5-5';
    try {
      await expect(createClaude55StructuredCandidateProvider('prompt', schema)(request('claude-opus-5-5')))
        .rejects.toThrow('claude_55_structured_model_suspended_or_retired');
      expect(messagesCreate).not.toHaveBeenCalled();
    } finally {
      if (prior === undefined) delete process.env.FORGEWING_SUSPENDED_MODELS;
      else process.env.FORGEWING_SUSPENDED_MODELS = prior;
    }
  });

  it('cannot be constructed in a production process', () => {
    const prior = process.env.NODE_ENV;
    Object.assign(process.env, { NODE_ENV: 'production' });
    try {
      expect(() => createClaude55StructuredCandidateProvider('prompt', schema))
        .toThrow('claude_55_structured_candidate_production_forbidden');
      expect(messagesCreate).not.toHaveBeenCalled();
    } finally {
      if (prior === undefined) Reflect.deleteProperty(process.env, 'NODE_ENV');
      else Object.assign(process.env, { NODE_ENV: prior });
    }
  });

  it('fails closed on returned-model substitution, refusal, truncation, missing usage and nonterminal output', async () => {
    const provider = createClaude55StructuredCandidateProvider('prompt', schema);
    const model = 'claude-sonnet-5-5';
    const cases = [
      [response('claude-opus-5-5'), 'provider_model_mismatch'],
      [response(model, { stop_reason: 'refusal' }), 'provider_refusal'],
      [response(model, { stop_reason: 'max_tokens' }), 'provider_truncated_output'],
      [response(model, { usage: null }), 'provider_usage_missing'],
      [response(model, { stop_reason: 'tool_use' }), 'provider_incomplete'],
      [response(model, { content: [{ type: 'thinking', thinking: '' }] }), 'provider_incomplete'],
    ] as const;
    for (const [reply, reason] of cases) {
      messagesCreate.mockResolvedValueOnce(reply);
      await expect(provider(request(model))).rejects.toMatchObject(reason === 'provider_model_mismatch'
        ? { code: reason } : reason === 'provider_truncated_output'
          ? { message: reason } : { reason });
    }
    expect(messagesCreate).toHaveBeenCalledTimes(cases.length);
    expect(ForgewingProviderOutputError).toBeDefined();
    expect(Claude55StructuredResponseError).toBeDefined();
  });
});
