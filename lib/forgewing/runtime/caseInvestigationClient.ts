import { getClaudeClient } from '@/lib/server/ai/claudeClient';
import {
  FORGEWING_AI_REQUEST_TIMEOUT_MS, forgewingAiRequestTimeoutMs,
  forgewingSamplingParameters, forgewingStructuredEffort, forgewingThinkingParameter, type ClaudeAdaptiveThinking,
} from '@/lib/server/ai/forgewingModelRegistry';
import {
  assertCompleteForgewingAnswer,
  normalizeClaudeProviderError,
} from '@/lib/forgewing/runtime/client';

/**
 * Claude adapter for Forgewing case investigation (P3b).
 *
 * Constructed only by the authenticated investigation route, and only for a
 * model compatible with case_investigation. The runner applies every gate (case
 * kind, data policy, entitlement, qualification ceiling, durable budget)
 * before this adapter can be called, and validates what it returns (offered
 * actions only, cited records only, no invented numbers). The answer is a
 * non-authoritative explanation; it writes nothing and decides nothing.
 *
 * Self-contained: client.ts is frozen whole by a qualification contract.
 * Same request discipline: the registry's request shape for the model, zero
 * retries, a hard timeout, and the shared completeness and identity rule
 * (assertCompleteForgewingAnswer): the returned model must be the requested
 * one, truncation is an error, a refusal is a provider failure, and an
 * unfinished, unmetered or empty response is incomplete.
 */

/**
 * Request contract v5 (owner-approved 2026-12-04): the structured request shape
 * every Forgewing capability sends, taken from the model registry. On the
 * active models that is no sampling parameter, adaptive thinking and low
 * effort, inside the same 1,500-token cap. v4 (`thinking: between_tools`)
 * FAILED on Sonnet 5.5; that result stands, and the capability stays parked
 * behind its own gates.
 */
function caseInvestigationModelParameters(model: string) {
  // SDK typings predate between_tools; the registry decides the value.
  return { ...forgewingSamplingParameters(model),
    ...forgewingThinkingParameter(model, 'structured') as { thinking?: ClaudeAdaptiveThinking } };
}

export const CASE_INVESTIGATION_EXECUTION = Object.freeze({
  /** The central V1 ceiling; the request options take the operator's lower value. */
  timeoutMs: FORGEWING_AI_REQUEST_TIMEOUT_MS,
  maxOutputTokens: 1_500,
});

/**
 * Mirrors the runner's strict output schema (caseInvestigationRunner.ts). Structured outputs
 * reject length constraints, so the runner's bounds travel in the system prompt instead.
 */
export const CASE_INVESTIGATION_OUTPUT_JSON_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['diagnosis', 'rankedActionKinds', 'rationale', 'citations'],
  properties: {
    diagnosis: { type: 'string' },
    rankedActionKinds: { type: 'array', items: { type: 'string' } },
    rationale: { type: 'string' },
    /** Letter refs from each context slice's `cite` map; the runner resolves them to records. */
    citations: { type: 'array', items: { type: 'string' } },
  },
} as const);

export type CaseInvestigationRequest = Readonly<{
  system: string;
  context: unknown;
  offeredActionKinds: readonly string[];
}>;

export function buildCaseInvestigationMessagesRequest(model: string, request: CaseInvestigationRequest) {
  if (!model.trim()) throw new Error('provider_model_missing');
  return {
    body: {
      model,
      ...caseInvestigationModelParameters(model),
      max_tokens: CASE_INVESTIGATION_EXECUTION.maxOutputTokens,
      system: request.system,
      messages: [{
        role: 'user' as const,
        content: JSON.stringify({ offered_action_kinds: request.offeredActionKinds, context: request.context }),
      }],
      output_config: {
        ...forgewingStructuredEffort(model),
        format: { type: 'json_schema' as const, schema: CASE_INVESTIGATION_OUTPUT_JSON_SCHEMA },
      },
    },
    options: { timeout: forgewingAiRequestTimeoutMs(), maxRetries: 0 },
  };
}

type MessagesClient = Readonly<{
  messages: Readonly<{
    create(body: ReturnType<typeof buildCaseInvestigationMessagesRequest>['body'],
      options: ReturnType<typeof buildCaseInvestigationMessagesRequest>['options'] & { signal: AbortSignal }): Promise<{
      content: ReadonlyArray<{ type: string; text?: string }>;
      stop_reason?: string | null;
      model?: unknown;
      id?: unknown;
      usage?: { input_tokens?: unknown; output_tokens?: unknown } | null;
    }>;
  }>;
}>;

export function createClaudeCaseInvestigationProvider(config: Readonly<{
  model: string;
  /** Tests inject a fake; production uses the shared server client. */
  client?: () => MessagesClient;
}>) {
  const client = config.client ?? (() => getClaudeClient() as unknown as MessagesClient);
  return {
    providerModel: config.model,
    async investigate(request: CaseInvestigationRequest): Promise<string> {
      const built = buildCaseInvestigationMessagesRequest(config.model, request);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), built.options.timeout);
      try {
        const message = await client().messages.create(built.body, { ...built.options, signal: controller.signal });
        const raw = message.content.filter((block) => block.type === 'text').map((block) => block.text ?? '').join('');
        assertCompleteForgewingAnswer(config.model, message, raw);
        return raw;
      } catch (error) {
        throw normalizeClaudeProviderError(error, controller.signal.aborted);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
