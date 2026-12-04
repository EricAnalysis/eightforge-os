import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const messagesCreate = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/ai/claudeClient', () => ({
  getClaudeClient: () => ({ messages: { create: messagesCreate } }),
}));

import { buildRecoveryCandidateV2 } from '@/lib/extraction/recovery/recoveryCandidateV2';
import { canonicalJson, sha256Hex } from '@/lib/extraction/domain/hash';
import { createMockFrozenClaude55StructuredProvider }
  from '@/lib/evaluation/forgewing/claude55FrozenStructuredProvider';
import type { FrozenClaude55StructuredCase }
  from '@/lib/evaluation/forgewing/claude55FrozenStructuredProvider';
import { buildClaude55StructuredCandidateRequest, CLAUDE_55_STRUCTURED_CANDIDATE_ID,
  createClaude55StructuredCandidateProvider }
  from '@/lib/forgewing/runtime/claude5StructuredCandidate';
import { loadRecoveryCandidateV2Prompt } from '@/lib/forgewing/runtime/client';
import { RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA }
  from '@/lib/forgewing/runtime/structuredOutput';
import { runRecoveryCandidateV2Recommendation } from '@/lib/forgewing/tasks/recoveryCandidateV2';

const candidate = buildRecoveryCandidateV2({
  recoveryType: 'priced_schedule_continuation_attribution',
  sourceDocumentId: '11111111-1111-4111-8111-111111111111',
  sourceArtifactId: '22222222-2222-4222-8222-222222222222',
  physicalPageNumber: 3, pageRepresentationDigest: 'a'.repeat(64),
  targetRowIdentity: 'page_priced_schedule:p3:r1',
  orderedObservationIds: ['obs:fragment'], rawTexts: ['Disposal'],
  composedRawText: 'Inert Debris Removal and Disposal',
  evidence: [{ observationId: 'obs:fragment', sourceLayer: 'pdf_native_text', rawText: 'Disposal',
    boundingBox: { xMin: 1, xMax: 2, yMin: 3, yMax: 4 } }],
})!;
const input = { organizationId: '33333333-3333-4333-8333-333333333333',
  extractionSnapshotId: 'snapshot-1', candidates: [candidate] };

describe('Claude 5 candidate through a real structured ForgeWing task', () => {
  beforeEach(() => {
    messagesCreate.mockReset();
    vi.stubEnv('FORGEWING_SHADOW_ENABLED', '1');
    vi.stubEnv('FORGEWING_EXTRACTION_RECOVERY_V2_ENABLED', '1');
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(['claude-sonnet-5-5', 'claude-opus-5-5'])('reaches the mocked %s request and preserves human review', async (model) => {
    messagesCreate.mockResolvedValue({ model, stop_reason: 'end_turn',
      usage: { input_tokens: 100, output_tokens: 40 },
      content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify({
        selectedCandidateId: candidate.candidateId, confidence: 0.8, rationaleCode: 'row_context',
      }) }] });
    const result = await runRecoveryCandidateV2Recommendation(input, {
      config: { enabled: true, model, timeoutMs: 5_000, maxCalls: 1, maxOutputTokens: 400 },
      provider: createClaude55StructuredCandidateProvider(loadRecoveryCandidateV2Prompt(),
        RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA),
    });
    expect(result).toMatchObject({ status: 'requires_human_review', model,
      selectedCandidateId: candidate.candidateId, providerCalls: 1 });
    expect(messagesCreate).toHaveBeenCalledTimes(1);
    expect(messagesCreate.mock.calls[0]![0]).toMatchObject({ model, max_tokens: 400,
      thinking: { type: 'adaptive' } });
  });

  it('keeps task-level evidence binding and output parsing after the Claude 5 response', async () => {
    const model = 'claude-sonnet-5-5';
    const provider = createClaude55StructuredCandidateProvider(loadRecoveryCandidateV2Prompt(),
      RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA);
    const config = { enabled: true, model, timeoutMs: 5_000, maxCalls: 1, maxOutputTokens: 400 };
    for (const [text, status] of [
      [JSON.stringify({ selectedCandidateId: `recovery-candidate-v2-${'f'.repeat(64)}`,
        confidence: 0.8, rationaleCode: 'invented' }), 'evidence_binding_failed'],
      ['{"selectedCandidateId":', 'structured_output_invalid'],
    ] as const) {
      messagesCreate.mockResolvedValueOnce({ model, stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 40 }, content: [{ type: 'text', text }] });
      await expect(runRecoveryCandidateV2Recommendation(input, { config, provider }))
        .resolves.toMatchObject({ status, providerCalls: 1 });
    }
  });

  it('executes an exact one-call frozen mock through the task without producing qualification evidence', async () => {
    const model = 'claude-sonnet-5-5';
    const prompt = loadRecoveryCandidateV2Prompt();
    const config = { enabled: true, model, timeoutMs: 5_000, maxCalls: 1, maxOutputTokens: 400 };
    const request = { model, timeoutMs: config.timeoutMs, maxOutputTokens: config.maxOutputTokens,
      inputJson: canonicalJson({ taskType: 'recovery_candidate_v2', candidates: input.candidates }) };
    const frozen: FrozenClaude55StructuredCase = {
      caseId: 'synthetic-recovery-mock-01', candidateId: CLAUDE_55_STRUCTURED_CANDIDATE_ID,
      capability: 'extraction_recovery' as const, model: 'claude-sonnet-5-5' as const,
      sourceArtifactSha256: 'a'.repeat(64),
      requestBodySha256: sha256Hex(JSON.stringify(buildClaude55StructuredCandidateRequest(
        request, prompt, RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA).body)),
      maxInputTokens: 1_000, maxOutputTokens: 400, timeoutMs: 5_000,
      maximumReservedUsd: 0.01, price: { inputUsdPerMtok: 2, outputUsdPerMtok: 10 },
    };
    messagesCreate.mockResolvedValue({ model, stop_reason: 'end_turn',
      usage: { input_tokens: 100, output_tokens: 40 },
      content: [{ type: 'text', text: JSON.stringify({ selectedCandidateId: candidate.candidateId,
        confidence: 0.8, rationaleCode: 'row_context' }) }] });
    const run = createMockFrozenClaude55StructuredProvider(frozen, prompt,
      RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA,
      createClaude55StructuredCandidateProvider(prompt, RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA));
    await expect(runRecoveryCandidateV2Recommendation(input, { config, provider: run.provider }))
      .resolves.toMatchObject({ status: 'requires_human_review', model,
        selectedCandidateId: candidate.candidateId });
    expect(messagesCreate).toHaveBeenCalledTimes(1);
    expect(run.budget.records[0]).toMatchObject({ status: 'usage_missing', actualUsd: null });
  });
});
