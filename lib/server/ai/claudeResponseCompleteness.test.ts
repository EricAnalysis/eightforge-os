import { describe, expect, it } from 'vitest';

import { claudeResponseIncompleteness } from './claudeResponseCompleteness';

const usage = { input_tokens: 10, output_tokens: 5 };
const text = [{ type: 'text', text: 'answer' }];

describe('claudeResponseIncompleteness (shared completeness rule, Codex F3)', () => {
  it('accepts only a final, metered, non-empty, unrefused answer', () => {
    expect(claudeResponseIncompleteness({ stop_reason: 'end_turn', content: text, usage }, 'answer')).toBeNull();
  });

  it('names each way an answer can be incomplete', () => {
    expect(claudeResponseIncompleteness({ stop_reason: 'max_tokens', content: text, usage }, 'answ')).toBe('truncated');
    expect(claudeResponseIncompleteness({ stop_reason: 'refusal', content: [], usage }, '')).toBe('refused');
    expect(claudeResponseIncompleteness({ stop_reason: 'end_turn', content: [{ type: 'refusal' }], usage }, 'x'))
      .toBe('refused');
    for (const stop of ['pause_turn', 'tool_use', 'stop_sequence', null, undefined]) {
      expect(claudeResponseIncompleteness({ stop_reason: stop, content: text, usage }, 'answer')).toBe('not_final');
    }
    expect(claudeResponseIncompleteness({ stop_reason: 'end_turn', content: text }, 'answer')).toBe('unmetered');
    expect(claudeResponseIncompleteness({ stop_reason: 'end_turn', content: text, usage: { input_tokens: 1.5, output_tokens: 2 } },
      'answer')).toBe('unmetered');
    expect(claudeResponseIncompleteness({ stop_reason: 'end_turn', content: [], usage }, '  ')).toBe('empty');
  });

  it('reports truncation before anything else, so the raw text stays diagnosable', () => {
    expect(claudeResponseIncompleteness({ stop_reason: 'max_tokens', content: [{ type: 'refusal' }] }, '')).toBe('truncated');
  });
});
