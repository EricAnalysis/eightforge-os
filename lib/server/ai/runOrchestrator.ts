// Server-only Engineering Orchestrator adapter. Generates guidance text only.

import { ORCHESTRATOR_SYSTEM_PROMPT } from '@/lib/server/ai/orchestratorSystemPrompt';
import {
  getClaudeClient,
  getClaudeModel,
} from '@/lib/server/ai/claudeClient';
import { CLAUDE_REQUEST_OPTIONS } from '@/lib/server/ai/claudeRequestOptions';
import { getClaudeSamplingParameters } from '@/lib/server/ai/claudeSampling';
import { assertClaudeReturnedModel } from '@/lib/server/ai/claudeReturnedModelIdentity';
import { claudeResponseIncompleteness } from '@/lib/server/ai/claudeResponseCompleteness';
import { isForgewingModelAvailable } from '@/lib/server/ai/forgewingModelAvailability';
import { FORGEWING_ACTIVE_MODELS } from '@/lib/server/ai/forgewingModelRegistry';
import {
  getOrchestratorRootCauseCategory,
  type OrchestratorRootCauseCategoryKey,
} from '@/lib/shared/orchestratorTaxonomy';

export type OrchestratorStructuredFields = {
  rootCauseCategory?: OrchestratorRootCauseCategoryKey;
  affectedFiles?: string;
  evidenceLinks?: string;
};

export type RunOrchestratorInput = {
  question?: string;
  diagnostic?: string;
  structuredFields?: OrchestratorStructuredFields;
};

export type RunOrchestratorResult = {
  answer: string;
  generatedPrompt: string;
  model: string;
};

function extractTextContent(content: Array<{ type: string; text?: string }>): string {
  return content
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('\n')
    .trim();
}

export function buildOrchestratorUserContent(input: RunOrchestratorInput): string {
  const question = readOrchestratorQuestion(input);
  const fields = input.structuredFields ?? {};
  const rootCauseCategory = getOrchestratorRootCauseCategory(fields.rootCauseCategory);
  const structured = [
    [
      'Root cause category',
      rootCauseCategory ? `${rootCauseCategory.label} (${rootCauseCategory.key})` : undefined,
    ],
    ['Affected files/paths', fields.affectedFiles],
    ['Evidence links/snippets', fields.evidenceLinks],
  ]
    .filter(([, value]) => typeof value === 'string' && value.trim().length > 0)
    .map(([label, value]) => `${label}: ${value!.trim()}`)
    .join('\n');

  return [
    'Structured engineering context:',
    structured || 'None provided.',
    '',
    'Freeform question or request:',
    question,
  ].join('\n');
}

export function readOrchestratorQuestion(input: RunOrchestratorInput): string {
  const question = input.question?.trim() || input.diagnostic?.trim() || '';
  return question;
}

export async function runOrchestrator(input: RunOrchestratorInput): Promise<RunOrchestratorResult> {
  const question = readOrchestratorQuestion(input);
  if (!question) {
    throw new Error('question is required');
  }

  // ANTHROPIC_MODEL may select only an active registry model that is not
  // suspended: the registry is the sole source of executable models.
  const model = getClaudeModel();
  if (!isForgewingModelAvailable(model, FORGEWING_ACTIVE_MODELS)) {
    throw new Error('orchestrator_model_unavailable');
  }
  const client = getClaudeClient();

  const message = await client.messages.create({
    model,
    ...getClaudeSamplingParameters(model),
    max_tokens: 6000,
    system: ORCHESTRATOR_SYSTEM_PROMPT,
    messages: [
      {
        role: 'user',
        content: buildOrchestratorUserContent({
          question,
          structuredFields: input.structuredFields,
        }),
      },
    ],
  }, { ...CLAUDE_REQUEST_OPTIONS.internal });

  assertClaudeReturnedModel(model, message);

  const answer = extractTextContent(message.content);
  // A truncated, refused, unfinished, unmetered or empty answer is never returned as guidance.
  const incomplete = claudeResponseIncompleteness(message, answer);
  if (incomplete) throw new Error(`orchestrator_response_${incomplete}`);
  return {
    answer,
    generatedPrompt: answer,
    model,
  };
}
