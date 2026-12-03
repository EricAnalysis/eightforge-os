/** Preserve the SDK message envelope for future qualification evidence. */
export function captureClaudeResponse(
  message: unknown,
  observation: Readonly<{ latencyMs: number; attemptStartedAt: string; attemptFinishedAt: string }>,
): Readonly<Record<string, unknown>> {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    throw new Error('provider_response_invalid');
  }
  const envelope = message as Record<string, unknown>;
  return {
    ...envelope,
    // The SDK may attach this metadata without making it enumerable.
    providerRequestId: typeof envelope._request_id === 'string' ? envelope._request_id : null,
    stopReason: typeof envelope.stop_reason === 'string' ? envelope.stop_reason : null,
    ...observation,
  };
}
