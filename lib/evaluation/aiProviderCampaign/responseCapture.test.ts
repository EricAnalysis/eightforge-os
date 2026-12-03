import { describe, expect, it } from 'vitest';

import { captureClaudeResponse } from '../../../scripts/evaluation/ai-provider-campaign/responseCapture';

describe('qualification response capture', () => {
  it('retains the complete message envelope and non-enumerable request identity', () => {
    const message = {
      id: 'msg-55', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
      stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'thinking', thinking: '', signature: 'sig' },
        { type: 'tool_use', id: 'tool-1', name: 'lookup', input: {} },
        { type: 'text', text: '{"answer":"OK"}' }],
      usage: { input_tokens: 20, output_tokens: 30, cache_read_input_tokens: 0 },
    };
    Object.defineProperty(message, '_request_id', { value: 'req-55', enumerable: false });

    const captured = captureClaudeResponse(message, {
      latencyMs: 125, attemptStartedAt: '2026-12-03T17:00:00.000Z',
      attemptFinishedAt: '2026-12-03T17:00:00.125Z',
    });

    expect(captured).toMatchObject({
      id: 'msg-55', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
      stop_reason: 'end_turn', stopReason: 'end_turn', stop_sequence: null,
      providerRequestId: 'req-55', latencyMs: 125,
      usage: { input_tokens: 20, output_tokens: 30, cache_read_input_tokens: 0 },
      content: message.content,
    });
    expect(message).not.toHaveProperty('providerRequestId');
    expect(() => captureClaudeResponse(null, {
      latencyMs: 0, attemptStartedAt: '', attemptFinishedAt: '',
    })).toThrow('provider_response_invalid');
  });
});
