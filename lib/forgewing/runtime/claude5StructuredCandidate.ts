import { sha256Hex } from '@/lib/extraction/domain/hash';
import {
  ForgewingProviderOutputError,
  normalizeClaudeProviderError,
  type ForgewingProvider,
  type ForgewingProviderObserver,
  type ForgewingProviderRequest,
  type ForgewingStructuredOutputSchema,
} from '@/lib/forgewing/runtime/client';
import { assertForgewingReturnedModel } from '@/lib/forgewing/runtime/returnedModelIdentity';
import { getClaudeClient } from '@/lib/server/ai/claudeClient';
import { isForgewingModelSuspendedOrRetired } from '@/lib/server/ai/forgewingModelAvailability';
import { getClaudeSamplingParameters } from '@/lib/server/ai/claudeSampling';

/** Distinct, qualification-only request identity. The 4.6 and Phase 17 clients are unchanged. */
export const CLAUDE_55_STRUCTURED_CANDIDATE_ID = 'forgewing-structured-claude-55-v1';
export const CLAUDE_55_STRUCTURED_CANDIDATE_MODELS = Object.freeze([
  'claude-sonnet-5-5', 'claude-opus-5-5',
] as const);

export class Claude55StructuredResponseError extends Error {
  constructor(readonly reason: 'provider_refusal' | 'provider_incomplete' | 'provider_usage_missing') {
    super(reason);
    this.name = 'Claude55StructuredResponseError';
  }
}

/** The prompt and schema are supplied by the capability, not inferred from model output. */
export function buildClaude55StructuredCandidateRequest(
  request: ForgewingProviderRequest,
  prompt: string,
  schema: ForgewingStructuredOutputSchema,
) {
  if (!(CLAUDE_55_STRUCTURED_CANDIDATE_MODELS as readonly string[]).includes(request.model)) {
    throw new Error('claude_55_structured_model_unsupported');
  }
  if (isForgewingModelSuspendedOrRetired(request.model)) {
    throw new Error('claude_55_structured_model_suspended_or_retired');
  }
  if (!Number.isSafeInteger(request.maxOutputTokens) || request.maxOutputTokens < 1
    || !Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1) {
    throw new Error('claude_55_structured_bounds_invalid');
  }
  return {
    body: {
      model: request.model,
      ...getClaudeSamplingParameters(request.model),
      thinking: { type: 'adaptive' as const },
      max_tokens: request.maxOutputTokens,
      system: prompt,
      messages: [{ role: 'user' as const, content: request.inputJson }],
      output_config: {
        effort: 'low' as const,
        format: { type: 'json_schema' as const, schema },
      },
    },
    options: { timeout: request.timeoutMs, maxRetries: 0 },
  };
}

/** Injection seam for an existing capability's qualification runner. */
export function createClaude55StructuredCandidateProvider(
  prompt: string,
  schema: ForgewingStructuredOutputSchema,
  observer?: ForgewingProviderObserver,
): ForgewingProvider {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('claude_55_structured_candidate_production_forbidden');
  }
  return async (request) => {
    const built = buildClaude55StructuredCandidateRequest(request, prompt, schema);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    const startedAt = performance.now();
    try {
      const message = await getClaudeClient().messages.create(built.body, {
        signal: controller.signal, ...built.options,
      });
      observer?.({
        systemPromptSha256: sha256Hex(prompt),
        messageId: typeof message.id === 'string' ? message.id : null,
        requestId: typeof (message as { _request_id?: unknown })._request_id === 'string'
          ? (message as { _request_id: string })._request_id : null,
        returnedModel: typeof message.model === 'string' ? message.model : null,
        stopReason: typeof message.stop_reason === 'string' ? message.stop_reason : null,
        inputTokens: typeof message.usage?.input_tokens === 'number' ? message.usage.input_tokens : null,
        outputTokens: typeof message.usage?.output_tokens === 'number' ? message.usage.output_tokens : null,
        latencyMs: performance.now() - startedAt,
      });
      assertForgewingReturnedModel(request.model, message);
      if (message.stop_reason === 'max_tokens') {
        throw new ForgewingProviderOutputError('provider_truncated_output', '');
      }
      if (message.stop_reason === 'refusal'
        || message.content.some((block) => (block as { type: string }).type === 'refusal')) {
        throw new Claude55StructuredResponseError('provider_refusal');
      }
      if (message.stop_reason !== 'end_turn') {
        throw new Claude55StructuredResponseError('provider_incomplete');
      }
      if (!Number.isSafeInteger(message.usage?.input_tokens)
        || !Number.isSafeInteger(message.usage?.output_tokens)) {
        throw new Claude55StructuredResponseError('provider_usage_missing');
      }
      const text = message.content.filter((block) => block.type === 'text')
        .map((block) => block.text).join('');
      if (!text.trim()) throw new Claude55StructuredResponseError('provider_incomplete');
      return text;
    } catch (error) {
      throw normalizeClaudeProviderError(error, controller.signal.aborted);
    } finally {
      clearTimeout(timer);
    }
  };
}
