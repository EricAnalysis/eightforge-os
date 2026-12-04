import { sha256Hex } from '@/lib/extraction/domain/hash';
import { CampaignBudget, type Capability, type Price } from '@/lib/evaluation/aiProviderCampaign/budget';
import { buildClaude55StructuredCandidateRequest, CLAUDE_55_STRUCTURED_CANDIDATE_ID,
  }
  from '@/lib/forgewing/runtime/claude5StructuredCandidate';
import type { ForgewingProvider, ForgewingStructuredOutputSchema } from '@/lib/forgewing/runtime/client';

/** One frozen local qualification case. The source and request digests are review inputs. */
export type FrozenClaude55StructuredCase = Readonly<{
  caseId: string;
  candidateId: typeof CLAUDE_55_STRUCTURED_CANDIDATE_ID;
  capability: Capability;
  model: 'claude-sonnet-5-5' | 'claude-opus-5-5';
  sourceArtifactSha256: string;
  requestBodySha256: string;
  maxInputTokens: number;
  maxOutputTokens: number;
  timeoutMs: number;
  maximumReservedUsd: number;
  price: Price;
}>;

/**
 * The existing CampaignBudget owns the one-call reservation and usage audit.
 * A live call needs a separate paid-run authorization and exact source review;
 * this factory is for mocked, nonproduction preflight/execution only.
 */
export function createMockFrozenClaude55StructuredProvider(
  frozen: FrozenClaude55StructuredCase,
  prompt: string,
  schema: ForgewingStructuredOutputSchema,
  mockProvider: ForgewingProvider,
): Readonly<{ provider: ForgewingProvider; budget: CampaignBudget }> {
  if (process.env.NODE_ENV === 'production') throw new Error('qualification_production_forbidden');
  if (frozen.candidateId !== CLAUDE_55_STRUCTURED_CANDIDATE_ID
    || !/^[0-9a-f]{64}$/u.test(frozen.sourceArtifactSha256)
    || !/^[0-9a-f]{64}$/u.test(frozen.requestBodySha256)) {
    throw new Error('qualification_identity_invalid');
  }
  const callCaps = { project_ask: 0, extraction_investigation: 0, value_reading: 0,
    case_investigation: 0, extraction_recovery: 0 };
  callCaps[frozen.capability] = 1;
  const budget = new CampaignBudget(frozen.maximumReservedUsd, callCaps, { [frozen.model]: frozen.price });
  return {
    budget,
    provider: async (request) => {
      if (request.model !== frozen.model || request.maxOutputTokens > frozen.maxOutputTokens
        || request.timeoutMs > frozen.timeoutMs) throw new Error('qualification_request_scope_mismatch');
      const built = buildClaude55StructuredCandidateRequest(request, prompt, schema);
      if (sha256Hex(JSON.stringify(built.body)) !== frozen.requestBodySha256) {
        throw new Error('qualification_request_digest_mismatch');
      }
      budget.reserve({ id: frozen.caseId, capability: frozen.capability, model: frozen.model,
        maxInputTokens: frozen.maxInputTokens, maxOutputTokens: frozen.maxOutputTokens });
      try {
        const output = await mockProvider(request);
        // The injected mock has no trusted provider usage. It cannot be
        // counted as a qualified or paid result.
        budget.settle(null);
        return output;
      } catch (error) {
        budget.settle(null, true);
        throw error;
      }
    },
  };
}
