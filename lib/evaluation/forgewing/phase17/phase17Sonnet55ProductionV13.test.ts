import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
const realClient = vi.hoisted(() => vi.fn(() => { throw new Error('paid calls forbidden'); }));
vi.mock('@/lib/server/ai/claudeClient', () => ({ getClaudeClient: realClient, getClaudeModel: () => 'claude-sonnet-4-6' }));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: () => { throw new Error('database forbidden'); } }));
vi.mock('next/server', () => ({ after: () => { throw new Error('background IO forbidden'); } }));
import { buildForgewingStructuredOutputRequest, loadRecoveryCandidateV2Prompt } from '@/lib/forgewing/runtime/client';
import { RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA } from '@/lib/forgewing/runtime/structuredOutput';
import { buildPhase17Sonnet55AdaptiveLowStructuredOutputRequest as adaptiveLow } from '@/lib/forgewing/runtime/phase17Sonnet55AdaptiveLowQualificationClient';
import { PHASE17_SONNET_55_ADAPTIVE_LOW_ACCEPTED_CONTRACT_PINS as prior } from './phase17Sonnet55AdaptiveLowPins';
import { lfSha256 } from './phase17Pins';
import { phase17RecoveryV2TaskSourceAt } from './phase17ModelMigrationClientCandidate';
import {
  computePhase17Sonnet55ProductionV13ContractPins,
  PHASE17_SONNET_55_PRODUCTION_V13_ACCEPTED_CONTRACT_PINS as accepted,
  PHASE17_SONNET_55_PRODUCTION_V13_TIMEOUT_MS,
} from './phase17Sonnet55ProductionV13Pins';
import { runPhase17Sonnet55ProductionV13Evaluation } from './phase17Sonnet55ProductionV13Run';
import { verifyPhase17Sonnet55ProductionV13CommittedRun } from './phase17Sonnet55ProductionV13Artifacts';
import { syntheticPhase17Cohort, syntheticPhase17Labels } from './__fixtures__/phase17SyntheticCohort';
import { PHASE17_TEST_RUNTIME_CONFIG } from './__fixtures__/phase17MockProvider';

const roots: string[] = [];
/** Pins the 2026-12-04 model migration moved; every other v13 pin is the current source. */
const MIGRATION_DRIFT = ['requestBuilderSourceSha256', 'clientSourceSha256', 'taskContractSha256'];
afterEach(() => { for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }); });

describe('Phase 17 v13: Sonnet 5.5 on the production request at 8000 ms', () => {
  it('sends exactly the production request, which differs from v5 only in the production schema', () => {
    const probe = { model: 'claude-sonnet-5-5', timeoutMs: 8000, maxOutputTokens: 400, inputJson: '{}' };
    const prompt = loadRecoveryCandidateV2Prompt();
    const production = buildForgewingStructuredOutputRequest(probe, prompt, RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA);
    const v5 = adaptiveLow(probe, prompt);
    expect(production.body).not.toHaveProperty('temperature');
    expect(production.body.thinking).toEqual({ type: 'adaptive' });
    expect(production.body.output_config.effort).toBe('low');
    expect(production.options).toEqual({ timeout: 8000, maxRetries: 0 });
    expect({ ...production.body, output_config: { ...production.body.output_config, format: null } })
      .toEqual({ ...v5.body, output_config: { ...v5.body.output_config, format: null } });
    expect(production.body.output_config.format.schema).toBe(RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA);
    // Since the 2026-12-04 corrective directive Recovery V2 sends its own registry
    // shape (thinking off on Sonnet 5.5); the v13 request above is the shared
    // structured shape it used when v13 ran, and v13's FAILED result covers only that.
    const recoveryV2 = buildForgewingStructuredOutputRequest(probe, prompt, RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA,
      'recoveryCandidateV2');
    expect(recoveryV2.body.thinking).toEqual({ type: 'between_tools' });
    expect(recoveryV2.body.output_config).not.toHaveProperty('effort');
  });

  it('keeps every prompt, label, task, qualification and authority pin of v5', () => {
    // The 2026-12-04 model migration moved the shared client and the task clamp; the
    // frozen v13 contract (and its FAILED result) stays as recorded, and the current
    // source is not it. The request contract the v13 run sent is unchanged.
    const current = computePhase17Sonnet55ProductionV13ContractPins(process.cwd());
    expect((Object.keys(accepted) as (keyof typeof accepted)[])
      .filter((key) => JSON.stringify(current[key]) !== JSON.stringify(accepted[key])))
      .toEqual(MIGRATION_DRIFT);
    expect(current.requestContract).toEqual(accepted.requestContract);
    for (const key of Object.keys(prior) as (keyof typeof prior)[]) {
      if (!['outputSchemaSha256', 'requestBuilderSourceSha256', 'clientSourceSha256', 'runnerSourceSha256',
        'requestContract', 'qualificationFrameworkVersion', 'taskContractSha256'].includes(key)) {
        expect(accepted[key], key).toEqual(prior[key]);
      }
    }
    expect(accepted.requestContract.thinking).toEqual({ type: 'adaptive', effort: 'low' });
    expect(accepted.requestContract.bodyKeys).not.toContain('temperature');
    expect(PHASE17_SONNET_55_PRODUCTION_V13_TIMEOUT_MS).toBe(8000);
  });

  it('differs from v5 in the task file only by the capability-scoped default config lookup', () => {
    // Undo the 2026-12-04 registry clamp to recover the v13 task source.
    // (and the 2026-12-04 corrective Recovery V2 clamp before it).
    const task = phase17RecoveryV2TaskSourceAt(readFileSync('lib/forgewing/tasks/recoveryCandidateV2.ts', 'utf8'), 'v3');
    const scoped = "getForgewingRuntimeConfig('recovery_candidate_v2')";
    expect(task.split(scoped).length - 1).toBe(1);
    expect(lfSha256(task.replace(scoped, 'getForgewingRuntimeConfig()'))).toBe(prior.taskContractSha256);
    expect(lfSha256(task)).toBe(accepted.taskContractSha256);
  });

  it('freezes the same 48-call cohort at 8000 ms with zero paid calls', async () => {
    const cohort = syntheticPhase17Cohort();
    const artifactRoot = mkdtempSync(path.join(tmpdir(), 'phase17-v13-')); roots.push(artifactRoot);
    const result = await runPhase17Sonnet55ProductionV13Evaluation({
      mode: 'dry_run', corpusBytes: new Uint8Array([1]), artifactRoot, maxCalls: null, maxSpendUsd: null,
      inputUsdPerMillionTokens: 3, outputUsdPerMillionTokens: 15,
    }, {
      buildCohort: async () => cohort, labelBytes: JSON.stringify(syntheticPhase17Labels(cohort)),
      repoRoot: process.cwd(), codeState: { commitSha: 'a'.repeat(40), treeClean: true }, env: {},
      runtimeConfig: { ...PHASE17_TEST_RUNTIME_CONFIG, model: 'claude-sonnet-5-5', timeoutMs: 8000 },
      // The frozen v13 source, as the run saw it (the migrated source is refused below).
      computeContractPins: () => accepted,
    });
    expect(result.freeze.callPlan.plannedCalls).toBe(48);
    expect(result.summary.accounting.providerInvocations).toBe(0);
    expect(result.freeze.pins.maxOutputTokens).toBe(400);
    expect(result.freeze.pins.timeoutMs).toBe(8000);
    verifyPhase17Sonnet55ProductionV13CommittedRun(readFileSync(result.freezePath, 'utf8'), readFileSync(result.summaryPath, 'utf8'));
    expect(realClient).not.toHaveBeenCalled();
  });

  it('refuses the old 3000 ms timeout before any artifact or call', async () => {
    const cohort = syntheticPhase17Cohort();
    const artifactRoot = mkdtempSync(path.join(tmpdir(), 'phase17-v13-')); roots.push(artifactRoot);
    await expect(runPhase17Sonnet55ProductionV13Evaluation({
      mode: 'dry_run', corpusBytes: new Uint8Array([1]), artifactRoot, maxCalls: null, maxSpendUsd: null,
      inputUsdPerMillionTokens: 3, outputUsdPerMillionTokens: 15,
    }, {
      buildCohort: async () => cohort, labelBytes: JSON.stringify(syntheticPhase17Labels(cohort)),
      repoRoot: process.cwd(), codeState: { commitSha: 'a'.repeat(40), treeClean: true }, env: {},
      runtimeConfig: { ...PHASE17_TEST_RUNTIME_CONFIG, model: 'claude-sonnet-5-5', timeoutMs: 3000 },
      computeContractPins: () => accepted,
    })).rejects.toThrow(/TIMEOUT_NOT_PRODUCTION/);
    expect(realClient).not.toHaveBeenCalled();
  });

  it('refuses to run the frozen v13 contract on the migrated source', async () => {
    const cohort = syntheticPhase17Cohort();
    const artifactRoot = mkdtempSync(path.join(tmpdir(), 'phase17-v13-')); roots.push(artifactRoot);
    await expect(runPhase17Sonnet55ProductionV13Evaluation({
      mode: 'dry_run', corpusBytes: new Uint8Array([1]), artifactRoot, maxCalls: null, maxSpendUsd: null,
      inputUsdPerMillionTokens: 3, outputUsdPerMillionTokens: 15,
    }, {
      buildCohort: async () => cohort, labelBytes: JSON.stringify(syntheticPhase17Labels(cohort)),
      repoRoot: process.cwd(), codeState: { commitSha: 'a'.repeat(40), treeClean: true }, env: {},
      runtimeConfig: { ...PHASE17_TEST_RUNTIME_CONFIG, model: 'claude-sonnet-5-5', timeoutMs: 8000 },
    })).rejects.toThrow(/CONTRACT_MISMATCH: requestBuilderSourceSha256, clientSourceSha256, taskContractSha256/);
    expect(realClient).not.toHaveBeenCalled();
  });
});
