import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getClaudeClient } from '@/lib/server/ai/claudeClient';
import { classifyProviderFailure, providerTransportErrorCode } from '@/lib/server/ai/providerFailure';
import { CLAUDE_REQUEST_OPTIONS } from '@/lib/server/ai/claudeRequestOptions';
import { getClaudeSamplingParameters } from '@/lib/server/ai/claudeSampling';
import { assertClaudeReturnedModel } from '@/lib/server/ai/claudeReturnedModelIdentity';
import { reserveForgewingProviderCall, type GatedWorkflow } from '@/lib/server/forgewingGates';
import { recordForgewingProviderCallObservation } from '@/lib/server/forgewingProviderTelemetry';

/**
 * The one ForgeWing server-owned tool loop. Every ForgeWing conversation
 * (the project general investigation and the platform engineering
 * investigation) runs through it, so each model call gets exactly one durable
 * budget reservation, one content-free telemetry observation and the
 * returned-model identity check, and only server-executed tool results ever
 * reach the provider. A conversation chooses its tools, prompt, request
 * contract and budget workflow; it cannot skip any of the above.
 */

export class ForgewingConversationUnavailable extends Error {
  constructor(readonly reason: 'budget_exhausted' | 'reservation_failed' | 'provider_failed' | 'incomplete') {
    super(reason);
  }
}

export type ForgewingToolDefinition = Readonly<{ name: string; description?: string; input_schema: unknown }>;

export type ForgewingToolConversationParams = Readonly<{
  admin: SupabaseClient;
  organizationId: string;
  actorId: string;
  model: string;
  dailyCap: number;
  /** Budget ledger and telemetry workflow this conversation spends. */
  workflow: GatedWorkflow;
  requestContract: string;
  systemPrompt: string;
  tools: readonly ForgewingToolDefinition[];
  /** Server-side executor; called only for names in `tools`. Arguments are untrusted model output. */
  executeTool: (name: string, input: unknown) => Promise<unknown>;
  /** The first user message, already serialized. */
  initialUserContent: string;
  maxToolRounds?: number;
  maxToolsPerRound?: number;
  maxToolResultChars?: number;
  maxTokens?: number;
}>;

const CONVERSATION_BUDGET_MS = 280_000;

export async function runForgewingToolConversation(
  params: ForgewingToolConversationParams,
): Promise<{ answer: string; model: string }> {
  const maxToolRounds = params.maxToolRounds ?? 3;
  const maxToolsPerRound = params.maxToolsPerRound ?? 4;
  const maxToolResultChars = params.maxToolResultChars ?? 24_000;
  const messages: Array<{ role: 'user' | 'assistant'; content: unknown }> = [{
    role: 'user', content: params.initialUserContent,
  }];
  const client = getClaudeClient();
  // The rounds share one request inside a 300 s host function: each call gets the
  // central ceiling or what is left of the conversation, whichever is smaller.
  const deadline = performance.now() + CONVERSATION_BUDGET_MS;
  for (let round = 0; round <= maxToolRounds; round += 1) {
    const requestDigestSha256 = createHash('sha256').update(JSON.stringify([
      params.requestContract, params.model, params.systemPrompt, params.tools, messages,
    ])).digest('hex');
    const remainingMs = Math.floor(deadline - performance.now());
    if (remainingMs < 1_000) throw new ForgewingConversationUnavailable('provider_failed');
    const reservation = await reserveForgewingProviderCall(params.admin, {
      organizationId: params.organizationId, requestDigestSha256,
      reservedBy: params.actorId, dailyCap: params.dailyCap, workflow: params.workflow,
      model: params.model,
    });
    if (reservation.status !== 'reserved') throw new ForgewingConversationUnavailable(
      reservation.status === 'budget_exhausted' ? 'budget_exhausted' : 'reservation_failed');
    const startedAt = performance.now();
    let response: Awaited<ReturnType<typeof client.messages.create>>;
    try {
      response = await client.messages.create({
        model: params.model, ...getClaudeSamplingParameters(params.model), max_tokens: params.maxTokens ?? 2_000,
        system: params.systemPrompt,
        tools: params.tools as never,
        messages: messages as never,
      }, { ...CLAUDE_REQUEST_OPTIONS.budgeted,
        timeout: Math.min(CLAUDE_REQUEST_OPTIONS.budgeted.timeout, remainingMs) });
    } catch (error) {
      await recordForgewingProviderCallObservation(params.admin, {
        workflow: params.workflow, organizationId: params.organizationId,
        reservationId: reservation.reservationId, requestDigestSha256, model: params.model,
        outcome: classifyProviderFailure(error), latencyMs: performance.now() - startedAt,
      });
      console.warn('[forgewing] provider_call_failed', { workflow: params.workflow,
        outcome: classifyProviderFailure(error), code: providerTransportErrorCode(error) });
      throw new ForgewingConversationUnavailable('provider_failed');
    }
    await recordForgewingProviderCallObservation(params.admin, {
      workflow: params.workflow, organizationId: params.organizationId,
      reservationId: reservation.reservationId, requestDigestSha256, model: params.model,
      returnedModel: response.model, providerRequestId: typeof response._request_id === 'string'
        ? response._request_id : null,
      stopReason: response.stop_reason, inputTokens: response.usage?.input_tokens,
      outputTokens: response.usage?.output_tokens, latencyMs: performance.now() - startedAt,
      outcome: response.model !== params.model ? 'provider_failed'
        : response.stop_reason === 'max_tokens' ? 'output_truncated' : 'succeeded',
    });
    assertClaudeReturnedModel(params.model, response);
    if (response.stop_reason === 'max_tokens' || response.stop_reason === 'refusal') {
      throw new ForgewingConversationUnavailable('incomplete');
    }
    const toolCalls = response.content.filter((block) => block.type === 'tool_use');
    if (toolCalls.length === 0) {
      const answer = response.content.filter((block) => block.type === 'text')
        .map((block) => block.text).join('\n').trim();
      if (!answer) throw new ForgewingConversationUnavailable('incomplete');
      return { answer, model: params.model };
    }
    if (round === maxToolRounds || toolCalls.length > maxToolsPerRound) {
      throw new ForgewingConversationUnavailable('incomplete');
    }
    const results = [];
    for (const call of toolCalls) {
      const known = params.tools.some((tool) => tool.name === call.name);
      const result = known ? await params.executeTool(call.name, call.input) : { status: 'unsupported_tool' };
      const serialized = JSON.stringify(result);
      results.push({ type: 'tool_result', tool_use_id: call.id,
        content: serialized.length <= maxToolResultChars ? serialized
          : JSON.stringify({ status: 'result_too_large', tool: call.name }) });
    }
    messages.push({ role: 'assistant', content: response.content });
    messages.push({ role: 'user', content: results });
  }
  throw new ForgewingConversationUnavailable('incomplete');
}
