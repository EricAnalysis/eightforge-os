import { describe, expect, it } from 'vitest';

import { assertForgewingReturnedModel, ForgewingReturnedModelError } from './returnedModelIdentity';

describe('ForgeWing returned model identity', () => {
  it.each(['claude-sonnet-4-6', 'claude-sonnet-5-5', 'claude-opus-5-5'])(
    'accepts the exact pinned Claude API identity %s', (model) => {
      expect(() => assertForgewingReturnedModel(model, { model })).not.toThrow();
    },
  );

  it.each([undefined, null, '', 'claude-sonnet-4-6-unknown', 'claude-sonnet-5-5'])(
    'rejects missing, substituted, and unapproved alias identities: %s', (model) => {
      const call = () => assertForgewingReturnedModel('claude-sonnet-4-6', {
        model, id: 'msg-1', _request_id: 'req-1',
        usage: { input_tokens: 12, output_tokens: 4 },
      });
      expect(call).toThrow(ForgewingReturnedModelError);
      try { call(); } catch (error) {
        expect(error).toMatchObject({ code: 'provider_model_mismatch',
          requestedModel: 'claude-sonnet-4-6', returnedModel: typeof model === 'string' ? model : null,
          requestId: 'req-1', messageId: 'msg-1', inputTokens: 12, outputTokens: 4 });
      }
    },
  );
});
