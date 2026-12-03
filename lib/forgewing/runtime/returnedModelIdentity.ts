/** Claude API IDs from the 4.6 generation onward identify pinned snapshots.
 * This boundary has no approved aliases: a missing or different returned ID is
 * a failed provider response, even when its content appears valid.
 */
export class ForgewingReturnedModelError extends Error {
  readonly code = 'provider_model_mismatch';

  constructor(
    readonly requestedModel: string,
    readonly returnedModel: string | null,
    readonly requestId: string | null,
    readonly messageId: string | null,
    readonly inputTokens: number | null,
    readonly outputTokens: number | null,
  ) {
    super('provider_model_mismatch');
    this.name = 'ForgewingReturnedModelError';
  }
}

export function assertForgewingReturnedModel(
  requestedModel: string,
  message: Readonly<{
    model?: unknown;
    _request_id?: unknown;
    id?: unknown;
    usage?: { input_tokens?: unknown; output_tokens?: unknown } | null;
  }>,
): void {
  if (typeof message.model === 'string' && message.model === requestedModel) return;
  throw new ForgewingReturnedModelError(
    requestedModel,
    typeof message.model === 'string' ? message.model : null,
    typeof message._request_id === 'string' ? message._request_id : null,
    typeof message.id === 'string' ? message.id : null,
    typeof message.usage?.input_tokens === 'number' ? message.usage.input_tokens : null,
    typeof message.usage?.output_tokens === 'number' ? message.usage.output_tokens : null,
  );
}
