/**
 * Local text-only qualification transport. It records responses for independent grading;
 * a successful process exit is never a capability qualification verdict.
 *
 * Zero-call: vite-node --config vitest.config.ts scripts/evaluation/ai-provider-campaign/qualify.ts -- preflight <manifest.json>
 * Paid, only after founder authorization: same command with run <manifest.json> <absolute-output-dir>
 * plus AI_QUALIFICATION_PAID_APPROVED=1 and ANTHROPIC_API_KEY in the process environment.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { getClaudeClient } from '@/lib/server/ai/claudeClient';
import { preflight, runCampaign, type FrozenManifest } from '@/lib/evaluation/aiProviderCampaign/runner';
import { captureClaudeResponse } from './responseCapture';

const [mode, manifestArg, outputArg] = process.argv.slice(2).filter((arg) => arg !== '--');
if ((mode !== 'preflight' && mode !== 'run') || !manifestArg) throw new Error('usage: preflight <manifest> | run <manifest> <absolute-output-dir>');
const manifestPath = path.resolve(manifestArg);
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as FrozenManifest;
const checked = preflight(manifest, manifestPath);
if (mode === 'preflight') {
  console.log(JSON.stringify({ status: 'preflight_pass', ...checked, providerCalls: 0 }));
} else {
  if (process.env.AI_QUALIFICATION_PAID_APPROVED !== '1' || !process.env.ANTHROPIC_API_KEY?.trim())
    throw new Error('paid_execution_not_authorized_or_configured');
  if (!outputArg || !path.isAbsolute(outputArg)) throw new Error('absolute_output_directory_required');
  const output = path.resolve(outputArg);
  if (output.toLowerCase().startsWith(`${process.cwd().toLowerCase()}${path.sep}`))
    throw new Error('output_must_be_outside_repository');
  if (existsSync(output)) throw new Error('output_must_be_new');
  mkdirSync(output, { recursive: true });
  writeFileSync(path.join(output, 'preflight.json'), `${JSON.stringify(checked, null, 2)}\n`, { flag: 'wx' });
  const client = getClaudeClient();
  let attemptStartedAt: string | null = null;
  const budget = await runCampaign(manifest, async (item) => {
    attemptStartedAt = new Date().toISOString();
    const started = performance.now();
    const response = await client.messages.create(item.body as never, {
      maxRetries: 0, timeout: item.timeoutMs ?? 120_000,
    });
    const attemptFinishedAt = new Date().toISOString();
    const usage = response.usage && typeof response.usage.input_tokens === 'number'
      && typeof response.usage.output_tokens === 'number' && typeof response.model === 'string'
      ? { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens,
        returnedModel: response.model } : null;
    return { response: captureClaudeResponse(response, {
      latencyMs: performance.now() - started, attemptStartedAt, attemptFinishedAt,
    }), usage };
  }, (record) => {
    const file = path.join(output, `${String(manifest.cases.findIndex((item) => item.id === record.caseId) + 1).padStart(4, '0')}.json`);
    writeFileSync(file, `${JSON.stringify({ ...record, attemptStartedAt,
      persistedAt: new Date().toISOString() }, null, 2)}\n`, { flag: 'wx' });
  });
  const summary = { manifestSha256: checked.manifestSha256, calls: budget.records.length,
    chargedUsd: budget.spentOrReservedUsd, stopReason: budget.stopReason,
    recordsSha256: createHash('sha256').update(JSON.stringify(budget.records)).digest('hex') };
  writeFileSync(path.join(output, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify(summary));
}
