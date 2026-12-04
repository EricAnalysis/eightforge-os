import { assertCompleteForgewingAnswer, normalizeClaudeProviderError } from '@/lib/forgewing/runtime/client';
import { resolveForgewingModel } from '@/lib/forgewing/runtime/modelConfig';
import {
  buildValueReadingMessagesRequest as buildFrozenValueReadingMessagesRequest,
  loadValueReadingPrompt,
} from '@/lib/forgewing/runtime/valueReadingClient';
import { getClaudeClient } from '@/lib/server/ai/claudeClient';
import { forgewingEffort, forgewingSamplingParameters, forgewingThinkingParameter } from '@/lib/server/ai/forgewingModelRegistry';
import type { ValueReadingProvider, ValueReadingProviderRequest } from '@/lib/valueReadingContract';

/**
 * Production value-reading adapter after the 2026-12-04 model migration.
 *
 * valueReadingClient.ts is frozen by the B4.6.1 qualification contract
 * (source digest), so it is not edited. This adapter reuses its request
 * builder whole (render digest, contract version and image checks, exact
 * prompt, schema and user content) and changes only the model-specific
 * request shape, from the model registry: Claude 5 rejects `temperature: 0`;
 * Sonnet 5.5 reads the image with thinking off (between_tools) and Opus 5.5,
 * which rejects between_tools, with adaptive thinking at low effort. Every
 * response must come from the requested model and be complete under the
 * shared rule (assertCompleteForgewingAnswer).
 *
 * Injected only by the authenticated workspace Ask route. The engine still
 * decides whether it may be called: activation, entitlement, data policy and
 * the durable budget all gate before any byte reaches this module.
 */

/**
 * The model the value reading runs on: the value_reading capability policy
 * (its pin, else the registry default). The shared ANTHROPIC_MODEL never
 * selects it.
 */
export function valueReadingProviderModel(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return resolveForgewingModel(env, 'value_reading').model;
}

export { isValueReadingProviderConfigured } from '@/lib/forgewing/runtime/valueReadingClient';

export function buildValueReadingProviderRequest(request: ValueReadingProviderRequest, prompt: string) {
  // The frozen builder refuses a request without a model before anything is sent.
  const frozen = buildFrozenValueReadingMessagesRequest(request, prompt);
  const model = frozen.body.model as string;
  const { temperature: _frozenTemperature, ...body } = frozen.body;
  return {
    body: {
      ...body,
      ...forgewingSamplingParameters(model),
      ...forgewingThinkingParameter(model, 'imageReading'),
      // Effort joins the frozen output_config (format unchanged); Sonnet 5.5 sends none.
      output_config: { ...body.output_config, ...forgewingEffort(model, 'imageReading') },
    },
    options: frozen.options,
  };
}

type MessagesClient = Readonly<{
  messages: Readonly<{
    create(body: ReturnType<typeof buildValueReadingProviderRequest>['body'],
      options: ReturnType<typeof buildValueReadingProviderRequest>['options'] & { signal: AbortSignal }): Promise<{
      content: ReadonlyArray<{ type: string; text?: string }>;
      stop_reason?: string | null;
      model?: unknown;
      id?: unknown;
      usage?: { input_tokens?: unknown; output_tokens?: unknown } | null;
    }>;
  }>;
}>;

export function createValueReadingProvider(config: Readonly<{
  model: string;
  prompt?: string;
  /** Tests inject a fake; production uses the shared server client. */
  client?: () => MessagesClient;
}>): ValueReadingProvider {
  const prompt = config.prompt ?? loadValueReadingPrompt();
  const client = config.client ?? (() => getClaudeClient() as unknown as MessagesClient);
  return {
    providerModel: config.model,
    async read(request, signal) {
      const built = buildValueReadingProviderRequest(request, prompt);
      try {
        const message = await client().messages.create(built.body, { ...built.options, signal });
        const raw = message.content.filter((block) => block.type === 'text').map((block) => block.text ?? '').join('');
        // A declined request is a provider failure, never an unreadable reading.
        assertCompleteForgewingAnswer(config.model, message, raw);
        return raw;
      } catch (error) {
        throw normalizeClaudeProviderError(error, signal.aborted);
      }
    },
  };
}
