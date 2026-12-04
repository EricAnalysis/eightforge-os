/**
 * The single completeness rule for a final, single-turn Claude answer
 * (2026-12-04 corrective directive, Codex audit F3). Every ForgeWing provider
 * boundary decides "did the model finish an answer we may use" with this
 * function, so a truncated, refused, unfinished, unmetered or empty response
 * is never reported as success on any path. Callers map the reason to their
 * own error vocabulary; none re-implements the rule.
 *
 * Returned-model identity is the companion check
 * (claudeReturnedModelIdentity.ts); callers run both.
 *
 * Pure module: no server, database or provider imports.
 */

export type ClaudeResponseForCompleteness = Readonly<{
  stop_reason?: string | null;
  content: readonly unknown[];
  usage?: Readonly<{ input_tokens?: unknown; output_tokens?: unknown }> | null;
}>;

export type ClaudeResponseIncompleteness =
  /** stop_reason max_tokens: the answer was cut off. */
  | 'truncated'
  /** stop_reason refusal, or a refusal content block. */
  | 'refused'
  /** Any stop other than end_turn (pause_turn, tool_use, stop_sequence, missing). */
  | 'not_final'
  /** Usage is missing, so the call cannot be accounted for. */
  | 'unmetered'
  /** No answer text. */
  | 'empty';

export function claudeResponseIncompleteness(message: ClaudeResponseForCompleteness,
  answerText: string): ClaudeResponseIncompleteness | null {
  if (message.stop_reason === 'max_tokens') return 'truncated';
  if (message.stop_reason === 'refusal'
    || message.content.some((block) => (block as { type?: unknown } | null)?.type === 'refusal')) return 'refused';
  if (message.stop_reason !== 'end_turn') return 'not_final';
  if (!Number.isSafeInteger(message.usage?.input_tokens) || !Number.isSafeInteger(message.usage?.output_tokens)) {
    return 'unmetered';
  }
  if (!answerText.trim()) return 'empty';
  return null;
}
