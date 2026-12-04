import { describe, expect, it, vi } from 'vitest';

import { sha256Hex } from '@/lib/extraction/domain/hash';
import { createMockFrozenClaude55StructuredProvider }
  from '@/lib/evaluation/forgewing/claude55FrozenStructuredProvider';
import type { FrozenClaude55StructuredCase }
  from '@/lib/evaluation/forgewing/claude55FrozenStructuredProvider';
import { buildClaude55StructuredCandidateRequest, CLAUDE_55_STRUCTURED_CANDIDATE_ID }
  from '@/lib/forgewing/runtime/claude5StructuredCandidate';
import { RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA as schema }
  from '@/lib/forgewing/runtime/structuredOutput';

const request = { model: 'claude-sonnet-5-5', timeoutMs: 5_000,
  maxOutputTokens: 400, inputJson: '{"source":"fixture"}' };
const prompt = 'Review only supplied candidates.';
const frozen = (): FrozenClaude55StructuredCase => ({
  caseId: 'mock-recovery-01', candidateId: CLAUDE_55_STRUCTURED_CANDIDATE_ID,
  capability: 'extraction_recovery' as const, model: 'claude-sonnet-5-5' as const,
  sourceArtifactSha256: 'a'.repeat(64),
  requestBodySha256: sha256Hex(JSON.stringify(buildClaude55StructuredCandidateRequest(request, prompt, schema).body)),
  maxInputTokens: 1_000, maxOutputTokens: 400, timeoutMs: 5_000,
  maximumReservedUsd: 0.01, price: { inputUsdPerMtok: 2, outputUsdPerMtok: 10 },
});

describe('frozen local Claude 5 structured qualification seam', () => {
  it('requires the exact candidate, capability, model, request bytes and bounded reservation', async () => {
    const delegate = vi.fn(async () => '{"pending":"human_review"}');
    const run = createMockFrozenClaude55StructuredProvider(frozen(), prompt, schema, delegate);
    await expect(run.provider(request)).resolves.toBe('{"pending":"human_review"}');
    expect(delegate).toHaveBeenCalledTimes(1);
    expect(run.budget.records).toEqual([expect.objectContaining({ id: 'mock-recovery-01',
      capability: 'extraction_recovery', model: 'claude-sonnet-5-5', status: 'usage_missing' })]);
    await expect(run.provider(request)).rejects.toThrow('campaign_halted:usage_missing');
    expect(delegate).toHaveBeenCalledTimes(1);
  });

  it('refuses a changed request without reservation or provider execution', async () => {
    const delegate = vi.fn();
    const run = createMockFrozenClaude55StructuredProvider(frozen(), prompt, schema, delegate);
    await expect(run.provider({ ...request, inputJson: '{"source":"different"}' }))
      .rejects.toThrow('qualification_request_digest_mismatch');
    expect(run.budget.records).toEqual([]);
    expect(delegate).not.toHaveBeenCalled();
  });

  it('does not interpret an unmetered mock as a qualified paid result', async () => {
    const delegate = vi.fn(async () => '{}');
    const run = createMockFrozenClaude55StructuredProvider(frozen(), prompt, schema, delegate);
    await run.provider(request);
    expect(run.budget.records[0]?.actualUsd).toBeNull();
    expect(run.budget.records[0]?.status).toBe('usage_missing');
  });
});
