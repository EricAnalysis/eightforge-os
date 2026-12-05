/**
 * How a provider call failed, apart from what the model answered. Pure and
 * content-free. A lost or refused connection says nothing about the model, the
 * output, truncation or evidence verification.
 */
export type ProviderTransportFailure = 'provider_timeout' | 'provider_connection_failed' | 'provider_failed';

export function classifyProviderFailure(error: unknown): ProviderTransportFailure {
  const name = error instanceof Error ? error.constructor?.name ?? error.name : '';
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (name === 'APIConnectionTimeoutError' || name === 'AbortError'
    || /provider_timeout|timed? ?out|aborted/iu.test(message)) return 'provider_timeout';
  if (name === 'APIConnectionError' || /^connection error\.?$/iu.test(message.trim())) {
    return 'provider_connection_failed';
  }
  return 'provider_failed';
}

/** The transport's own error code (for example ECONNRESET), when it carries one. Never a message. */
export function providerTransportErrorCode(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && /^[A-Z0-9_]{2,64}$/u.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}
