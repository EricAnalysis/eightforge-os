import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

const create = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/ai/claudeClient', () => ({ getClaudeClient: () => ({ messages: { create } }) }));

import {
  callClaudeForColumnMapping,
  callClaudeForObservationArbitration,
  callClaudeForPricingInterpretation,
  callClaudeForRecoveryCandidateV2,
  callClaudeForRegionClassification,
  callClaudeForTableContinuation,
  type ForgewingProvider,
} from '@/lib/forgewing/runtime/client';
import {
  createObservedForgewingProvider,
  OBSERVED_PROVIDER_TASKS,
  type ObservedProviderTask,
} from '@/lib/forgewing/runtime/observedProviders';

const REQUEST = { model: 'claude-sonnet-4-6', timeoutMs: 3_000, maxOutputTokens: 800, inputJson: '{"probe":true}' };
const message = (stop = 'end_turn') => ({
  id: 'msg_1', _request_id: 'req_1', model: 'claude-sonnet-4-6', stop_reason: stop,
  usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: 'text', text: '{"ok":true}' }],
});
const PRODUCTION: Record<ObservedProviderTask, ForgewingProvider> = {
  region_classification: callClaudeForRegionClassification,
  table_continuation: callClaudeForTableContinuation,
  column_mapping: callClaudeForColumnMapping,
  observation_arbitration: callClaudeForObservationArbitration,
  pricing_interpretation: callClaudeForPricingInterpretation,
  recovery_candidate_v2: callClaudeForRecoveryCandidateV2,
};
const strip = (options: Record<string, unknown>) => ({ ...options, signal: undefined });

afterEach(() => create.mockReset());

describe('observed Forgewing providers (telemetry)', () => {
  it('records substituted identity then refuses content with no retry', async () => {
    create.mockResolvedValue({ ...message(), model: 'claude-sonnet-5-5' });
    const observer = vi.fn();
    await expect(createObservedForgewingProvider('region_classification', observer)(REQUEST))
      .rejects.toMatchObject({ code: 'provider_model_mismatch', returnedModel: 'claude-sonnet-5-5' });
    expect(observer).toHaveBeenCalledWith(expect.objectContaining({
      returnedModel: 'claude-sonnet-5-5', requestId: 'req_1', inputTokens: 10, outputTokens: 5 }));
    expect(create).toHaveBeenCalledTimes(1);
  });
  it.each([['max_tokens', 'provider_truncated_output'], ['refusal', 'provider_incomplete'],
    ['tool_use', 'provider_incomplete']])(
    'rejects incomplete Sonnet 5.5 %s output after observing usage', async (stopReason, failure) => {
      create.mockResolvedValue({ ...message(stopReason), model: 'claude-sonnet-5-5' });
      const observer = vi.fn();
      await expect(createObservedForgewingProvider('region_classification', observer)({
        ...REQUEST, model: 'claude-sonnet-5-5',
      })).rejects.toThrow(failure);
      expect(observer).toHaveBeenCalledWith(expect.objectContaining({
        returnedModel: 'claude-sonnet-5-5', stopReason,
      }));
      expect(create).toHaveBeenCalledTimes(1);
    });
  it.each(Object.keys(OBSERVED_PROVIDER_TASKS) as ObservedProviderTask[])(
    '%s sends exactly the production request and returns the same output', async (task) => {
      create.mockResolvedValue(message());
      const production = await PRODUCTION[task](REQUEST);
      const observer = vi.fn();
      const observed = await createObservedForgewingProvider(task, observer)(REQUEST);
      expect(observed).toBe(production);
      const [productionBody, productionOptions] = create.mock.calls[0]!;
      const [observedBody, observedOptions] = create.mock.calls[1]!;
      expect(observedBody).toEqual(productionBody);
      expect(strip(observedOptions)).toEqual(strip(productionOptions));
      expect(observer).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'req_1', inputTokens: 10, outputTokens: 5 }));
      expect(JSON.stringify(observer.mock.calls[0]![0])).not.toContain('"ok":true');
    });

  it.each(Object.keys(OBSERVED_PROVIDER_TASKS) as ObservedProviderTask[])(
    '%s applies the same truncation rule as production', async (task) => {
      create.mockResolvedValue(message('max_tokens'));
      const production = await PRODUCTION[task](REQUEST).then(() => 'ok', (error: Error) => error.message);
      const observed = await createObservedForgewingProvider(task, vi.fn())(REQUEST).then(() => 'ok', (error: Error) => error.message);
      expect(observed).toBe(production);
    });

  it('marks the changed client as a new candidate while retaining the historical full-file pin', () => {
    const digest = createHash('sha256')
      .update(readFileSync('lib/forgewing/runtime/client.ts', 'utf8').replace(/\r\n/g, '\n')).digest('hex');
    const historicalQualifiedDigest = 'a2d673c29a4cfa3917557602953e00231f6f2f2056093271f68ebec5088387de';
    expect(digest).not.toBe(historicalQualifiedDigest);
    // The Claude 5 compatible client (f921343) the v13 and structured-allowance freezes pin.
    expect(digest).not.toBe('ec173e1322df73cc6ecd42f02e2566d82a5c026d2c7306e46a5f361815c10911');
    // The 2026-12-04 model-migration client (registry request shape, completeness on every model).
    expect(digest).not.toBe('57bb51dede0eb531d23cadda1b96f6a172cb30f1202f8f3e01c1ca7e02635227');
    // The 2026-12-04 corrective client (Recovery V2's own registry shape, shared completeness rule).
    // Typed call forms for the request builder (frozen Phase 17 pins type-check unchanged);
    // the marked request region is byte-identical to the previous candidate's.
    expect(digest).not.toBe('60015b5ddce8fb2beaa45cf8910288097466b5834b6ce821672d61d0aa51baa1');
    expect(digest).toBe('2c9740831778fdca5dfb4d8428e0619d5b5269cd3511f2c3eb591f1c2d95c15d');
  });
});
