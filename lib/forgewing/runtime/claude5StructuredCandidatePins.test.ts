import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { buildClaude55StructuredCandidateRequest, CLAUDE_55_STRUCTURED_CANDIDATE_ID }
  from './claude5StructuredCandidate';
import { RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA } from './structuredOutput';

const CANDIDATE_SOURCE_SHA256 = '0e087eb45f34f9077e6d2ebd8925af35018c0e2deb1bee466c5b735bc537f340';

describe('Claude 5 structured candidate identity', () => {
  it('pins the new candidate source independently of historical Phase 17 pins', () => {
    const source = readFileSync('lib/forgewing/runtime/claude5StructuredCandidate.ts', 'utf8')
      .replace(/\r\n/g, '\n');
    expect(createHash('sha256').update(source).digest('hex')).toBe(CANDIDATE_SOURCE_SHA256);
    expect(CLAUDE_55_STRUCTURED_CANDIDATE_ID).toBe('forgewing-structured-claude-55-v1');
  });

  it('pins exact fields in the candidate request shape for both models', () => {
    for (const model of ['claude-sonnet-5-5', 'claude-opus-5-5']) {
      const request = buildClaude55StructuredCandidateRequest({ model, timeoutMs: 2_468,
        maxOutputTokens: 357, inputJson: '{"candidate":"probe"}' }, 'candidate prompt',
      RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA);
      expect(Object.keys(request.body).sort()).toEqual([
        'max_tokens', 'messages', 'model', 'output_config', 'system', 'thinking',
      ]);
      expect(request.body).toMatchObject({ model, max_tokens: 357, system: 'candidate prompt',
        thinking: { type: 'adaptive' }, output_config: { effort: 'low',
          format: { type: 'json_schema', schema: RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA } } });
      expect(request.options).toEqual({ timeout: 2_468, maxRetries: 0 });
    }
  });
});
