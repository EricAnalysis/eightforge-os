import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { preflight, runCampaign, type FrozenCase, type FrozenManifest } from './runner';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ef-ai-budget-'));
  const sourcePath = path.join(dir, 'source.txt');
  writeFileSync(sourcePath, 'Source-backed date: 2026-03-01');
  const body = { model: 'claude-sonnet-5-5', max_tokens: 100, system: 'Quote source.',
    messages: [{ role: 'user', content: 'Source-backed date: 2026-03-01' }] };
  const item: FrozenCase = { id: 'real-fixture-reference', capability: 'project_ask', model: body.model,
    maxInputTokens: 1000, maxOutputTokens: 100, sourcePath,
    sourceSha256: sha('Source-backed date: 2026-03-01'), requestSha256: sha(JSON.stringify(body)),
    expectedOutcome: 'cite date', groundTruth: 'source.txt line 1', responseContract: 'project_ask_v1',
    passCriteria: 'source-backed answer', body };
  const manifest: FrozenManifest = { version: 'v1', status: 'ready', ceilingUsd: 14,
    callCaps: { project_ask: 1, extraction_investigation: 0, value_reading: 0,
      case_investigation: 0, extraction_recovery: 0 },
    prices: { 'claude-sonnet-5-5': { inputUsdPerMtok: 2, outputUsdPerMtok: 10 } }, cases: [item] };
  const manifestPath = path.join(dir, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  return { manifest, manifestPath, item };
}

describe('local qualification transport preflight', () => {
  it('pins source and request bytes without calling a provider', () => {
    const { manifest, manifestPath } = fixture();
    expect(preflight(manifest, manifestPath)).toMatchObject({ calls: 1 });
    expect(() => preflight({ ...manifest, cases: [{ ...manifest.cases[0], sourceSha256: '0'.repeat(64) }] }, manifestPath))
      .toThrow('source_identity_mismatch');
  });

  it('refuses unsupported Sonnet 5.5 sampling and unproven input bound', () => {
    const { manifest, manifestPath, item } = fixture();
    const body = { ...item.body, temperature: 0 };
    expect(() => preflight({ ...manifest, cases: [{ ...item, body, requestSha256: sha(JSON.stringify(body)) }] }, manifestPath))
      .toThrow('unsupported_sampling_parameter');
    expect(() => preflight({ ...manifest, cases: [{ ...item, maxInputTokens: 1 }] }, manifestPath))
      .toThrow('input_token_bound_unproven');
    expect(() => preflight({ ...manifest, prices: { [item.model]: {
      inputUsdPerMtok: 0.01, outputUsdPerMtok: 0.01 } } }, manifestPath))
      .toThrow('unverified_model_price');
  });

  it('pins Opus 5.5 pricing and rejects unsupported request settings before any call', () => {
    const { manifest, manifestPath, item } = fixture();
    const opusBody = { ...item.body, model: 'claude-opus-5-5' };
    const opusItem = { ...item, model: 'claude-opus-5-5', timeoutMs: 180_000, body: opusBody,
      requestSha256: sha(JSON.stringify(opusBody)) };
    const opusManifest = { ...manifest, cases: [opusItem], prices: {
      'claude-opus-5-5': { inputUsdPerMtok: 4, outputUsdPerMtok: 20 },
    } };
    expect(preflight(opusManifest, manifestPath)).toMatchObject({ calls: 1, maximumReservedUsd: 0.006 });
    expect(() => preflight({ ...opusManifest, cases: [{ ...opusItem, timeoutMs: undefined }] }, manifestPath))
      .toThrow('opus_timeout_unbounded');
    for (const changed of [
      { temperature: 0 }, { thinking: { type: 'disabled' } },
      { thinking: { type: 'enabled', budget_tokens: 100 } },
      { tool_choice: { type: 'any' } },
    ]) {
      const body = { ...opusBody, ...changed };
      expect(() => preflight({ ...opusManifest, cases: [{ ...opusItem, body,
        requestSha256: sha(JSON.stringify(body)) }] }, manifestPath)).toThrow();
    }
  });

  it('makes one attempt, records measured usage, and stops after failure', async () => {
    const { manifest, item } = fixture();
    const invoke = vi.fn(async () => ({ response: { text: 'answer' }, usage: null }));
    const persist = vi.fn();
    const budget = await runCampaign({ ...manifest, callCaps: { ...manifest.callCaps, project_ask: 2 },
      cases: [item, { ...item, id: 'second' }] }, invoke, persist);
    expect(invoke).toHaveBeenCalledOnce();
    expect(persist).toHaveBeenCalledOnce();
    expect(budget.stopReason).toBe('usage_missing');
  });
});
