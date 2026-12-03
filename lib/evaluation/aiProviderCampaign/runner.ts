import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { CampaignBudget, type Capability, type CaseBudget, type Price, type Usage } from './budget';

export type FrozenCase = CaseBudget & Readonly<{
  timeoutMs?: number;
  sourcePath: string;
  sourceSha256: string;
  requestSha256: string;
  expectedOutcome: string;
  groundTruth: string;
  responseContract: string;
  passCriteria: string;
  body: Readonly<Record<string, unknown>>;
}>;
export type FrozenManifest = Readonly<{
  version: 'v1';
  status: 'ready';
  ceilingUsd: number;
  callCaps: Readonly<Record<Capability, number>>;
  prices: Readonly<Record<string, Price>>;
  cases: readonly FrozenCase[];
}>;
export type ProviderResult = Readonly<{
  response: unknown;
  usage: Usage | null;
}>;

const sha256 = (input: Buffer | string): string => createHash('sha256').update(input).digest('hex');
const hex64 = (value: string): boolean => /^[a-f0-9]{64}$/u.test(value);
// Direct Claude API base prices checked against Anthropic documentation on 2026-12-01.
// Reverify before a paid run; a manifest cannot lower these prices to bypass the cap.
export const PINNED_BASE_PRICES: Readonly<Record<string, Price>> = Object.freeze({
  'claude-sonnet-4-6': { inputUsdPerMtok: 3, outputUsdPerMtok: 15 },
  'claude-sonnet-5-5': { inputUsdPerMtok: 2, outputUsdPerMtok: 10 },
  'claude-opus-5-5': { inputUsdPerMtok: 4, outputUsdPerMtok: 20 },
});

/** Preflight binds real source bytes and exact request bytes. No provider or credential access. */
export function preflight(manifest: FrozenManifest, manifestPath: string): Readonly<{
  manifestSha256: string; maximumReservedUsd: number; calls: number;
}> {
  if (manifest.version !== 'v1' || manifest.status !== 'ready' || !Array.isArray(manifest.cases)
    || manifest.cases.length === 0) throw new Error('manifest_not_ready');
  const ids = new Set<string>();
  for (const [model, price] of Object.entries(manifest.prices)) {
    const pinned = PINNED_BASE_PRICES[model];
    if (!pinned || price.inputUsdPerMtok !== pinned.inputUsdPerMtok
      || price.outputUsdPerMtok !== pinned.outputUsdPerMtok) throw new Error('unverified_model_price');
  }
  const budget = new CampaignBudget(manifest.ceilingUsd, manifest.callCaps, manifest.prices);
  let total = 0;
  for (const item of manifest.cases) {
    if (!item.id || ids.has(item.id)) throw new Error('missing_or_duplicate_case_id');
    ids.add(item.id);
    if (!item.sourcePath || !path.isAbsolute(item.sourcePath) || !hex64(item.sourceSha256)
      || sha256(readFileSync(item.sourcePath)) !== item.sourceSha256) throw new Error(`source_identity_mismatch:${item.id}`);
    if (!item.expectedOutcome || !item.groundTruth || !item.responseContract || !item.passCriteria)
      throw new Error(`unlabelled_case:${item.id}`);
    const body = JSON.stringify(item.body);
    if (!hex64(item.requestSha256) || sha256(body) !== item.requestSha256
      || item.body.model !== item.model || item.body.max_tokens !== item.maxOutputTokens)
      throw new Error(`request_identity_mismatch:${item.id}`);
    if ((item.model === 'claude-sonnet-5-5' || item.model === 'claude-opus-5-5')
      && ['temperature', 'top_p', 'top_k'].some((key) => Object.hasOwn(item.body, key)))
      throw new Error(`unsupported_sampling_parameter:${item.id}`);
    if (item.model === 'claude-opus-5-5') {
      if (!Number.isSafeInteger(item.timeoutMs) || (item.timeoutMs ?? 0) < 1000
        || (item.timeoutMs ?? 0) > 600_000) throw new Error(`opus_timeout_unbounded:${item.id}`);
      const thinking = item.body.thinking;
      if (thinking !== undefined && (thinking === null || typeof thinking !== 'object'
        || Array.isArray(thinking) || (thinking as { type?: unknown }).type !== 'adaptive')) {
        throw new Error(`unsupported_thinking_configuration:${item.id}`);
      }
      const toolChoice = item.body.tool_choice;
      if (toolChoice !== undefined && (toolChoice === null || typeof toolChoice !== 'object'
        || Array.isArray(toolChoice) || !['auto', 'none'].includes(String((toolChoice as { type?: unknown }).type)))) {
        throw new Error(`unsupported_tool_choice:${item.id}`);
      }
    }
    // UTF-8 body bytes are an intentionally conservative local upper bound for text requests.
    // Image token accounting requires a separate pinned preflight; no silent image substitution.
    if (body.includes('"type":"image"') || item.maxInputTokens > 1_000_000
      || Buffer.byteLength(body, 'utf8') > item.maxInputTokens)
      throw new Error(`input_token_bound_unproven:${item.id}`);
    total += budget.reserve(item);
    budget.settle({ inputTokens: item.maxInputTokens, outputTokens: item.maxOutputTokens, returnedModel: item.model });
  }
  return { manifestSha256: sha256(readFileSync(manifestPath)), maximumReservedUsd: total, calls: manifest.cases.length };
}

/** Sequential, one attempt per case. Caller persists each returned record before the next call. */
export async function runCampaign(manifest: FrozenManifest,
  invoke: (item: FrozenCase) => Promise<ProviderResult>,
  persist: (record: Readonly<{ caseId: string; budget: ReturnType<CampaignBudget['settle']>;
    response: unknown | null }>) => void): Promise<CampaignBudget> {
  const budget = new CampaignBudget(manifest.ceilingUsd, manifest.callCaps, manifest.prices);
  for (const item of manifest.cases) {
    budget.reserve(item); // throws before any provider call if the allocation is insufficient
    let result: ProviderResult | null = null;
    try {
      result = await invoke(item); // exactly one call; SDK retries must be zero in the caller
    } catch {
      const record = budget.settle(null, true);
      persist({ caseId: item.id, budget: record, response: null });
      break;
    }
    const record = budget.settle(result.usage);
    persist({ caseId: item.id, budget: record, response: result.response });
    if (budget.stopReason) break;
  }
  return budget;
}
