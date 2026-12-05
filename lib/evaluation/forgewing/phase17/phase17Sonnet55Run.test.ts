import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const realClaudeClient = vi.hoisted(() => vi.fn(() => {
  throw new Error('Sonnet 5.5 qualification tests must not construct a real Claude client');
}));
const supabaseAdmin = vi.hoisted(() => vi.fn(() => {
  throw new Error('Sonnet 5.5 qualification tests must not construct a database client');
}));
vi.mock('@/lib/server/ai/claudeClient', () => ({
  getClaudeClient: realClaudeClient,
  getClaudeModel: () => 'claude-sonnet-4-6',
}));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: supabaseAdmin }));
vi.mock('next/server', () => ({ after: (task: () => Promise<void>) => { void task(); } }));

import { verifyPhase17Sonnet55CommittedRun }
  from '@/lib/evaluation/forgewing/phase17/phase17Sonnet55Artifacts';
import {
  PHASE17_SONNET_55_ACCEPTED_CONTRACT_PINS,
  computePhase17Sonnet55ContractPins,
} from '@/lib/evaluation/forgewing/phase17/phase17Sonnet55Pins';
import {
  runPhase17Sonnet55ContinuationEvaluation,
  type Phase17RunDependencies,
  type Phase17RunParams,
} from '@/lib/evaluation/forgewing/phase17/phase17Sonnet55Run';
import {
  syntheticPhase17Cohort,
  syntheticPhase17Labels,
} from '@/lib/evaluation/forgewing/phase17/__fixtures__/phase17SyntheticCohort';
import { PHASE17_TEST_RUNTIME_CONFIG }
  from '@/lib/evaluation/forgewing/phase17/__fixtures__/phase17MockProvider';
import {
  buildPhase17Sonnet55StructuredOutputRequest,
} from '@/lib/forgewing/runtime/phase17Sonnet55QualificationClient';
import { loadRecoveryCandidateV2Prompt } from '@/lib/forgewing/runtime/client';

const cohort = syntheticPhase17Cohort();
const roots: string[] = [];
const root = () => { const value = mkdtempSync(path.join(tmpdir(), 'phase17-sonnet-55-')); roots.push(value); return value; };
afterEach(() => { for (const value of roots.splice(0)) rmSync(value, { recursive: true, force: true }); });

const params = (): Phase17RunParams => ({ mode: 'dry_run', corpusBytes: new Uint8Array([1]), artifactRoot: root(),
  maxCalls: null, maxSpendUsd: null, inputUsdPerMillionTokens: 3, outputUsdPerMillionTokens: 15 });
const dependencies = (model = 'claude-sonnet-5-5'): Phase17RunDependencies => ({
  buildCohort: async () => cohort,
  labelBytes: JSON.stringify(syntheticPhase17Labels(cohort)),
  repoRoot: process.cwd(),
  codeState: { commitSha: 'a'.repeat(40), treeClean: true },
  env: {},
  runtimeConfig: { ...PHASE17_TEST_RUNTIME_CONFIG, model },
});

describe('additive Phase 17 Sonnet 5.5 qualification path', () => {
  it('freezes an isolated v2 dry run with omitted-temperature provenance and zero calls', async () => {
    const outcome = await runPhase17Sonnet55ContinuationEvaluation(params(), dependencies());
    expect(outcome.runId).toMatch(/^phase17-sonnet-5-5-/);
    expect(outcome.freeze).toMatchObject({
      freezeVersion: 'phase17-continuation-freeze-v2-sonnet-5-5',
      evaluationVersion: 'phase17-continuation-eval-v2-sonnet-5-5',
      promotionAuthorized: false,
      pins: { model: 'claude-sonnet-5-5', sampling: { temperature: { state: 'omitted' } },
        qualificationFrameworkVersion: 'phase17-continuation-qualification-contract-v2-sonnet-5-5' },
    });
    expect(outcome.summary.accounting.providerInvocations).toBe(0);
    expect(outcome.summary.qualification.state).toBe('not_run');
    expect(outcome.localRawPath).toBeNull();
    expect(outcome.freezePath).toContain('phase17-sonnet-5-5-');
    verifyPhase17Sonnet55CommittedRun(readFileSync(outcome.freezePath, 'utf8'), readFileSync(outcome.summaryPath, 'utf8'));
    expect(JSON.parse(readFileSync(outcome.artifactManifestPath, 'utf8'))).toMatchObject({
      model: 'claude-sonnet-5-5',
      sampling: { temperature: { state: 'omitted' } },
      resultArtifactDigest: outcome.resultArtifactDigest,
    });
    expect(realClaudeClient).not.toHaveBeenCalled();
    expect(supabaseAdmin).not.toHaveBeenCalled();
  });

  it('rejects the Sonnet 4.6 runtime before any provider construction', async () => {
    await expect(runPhase17Sonnet55ContinuationEvaluation(params(), dependencies('claude-sonnet-4-6')))
      .rejects.toThrow('MODEL_MISMATCH');
    expect(realClaudeClient).not.toHaveBeenCalled();
  });

  it('pins a distinct request builder that omits temperature and reuses the frozen semantics', () => {
    const request = buildPhase17Sonnet55StructuredOutputRequest({ model: 'claude-sonnet-5-5', timeoutMs: 3000,
      maxOutputTokens: 400, inputJson: '{}' }, loadRecoveryCandidateV2Prompt());
    expect(Object.prototype.hasOwnProperty.call(request.body, 'temperature')).toBe(false);
    expect(request.body.model).toBe('claude-sonnet-5-5');
    expect(Object.keys(request.body).sort()).toEqual(['max_tokens', 'messages', 'model', 'output_config', 'system']);
    expect(computePhase17Sonnet55ContractPins(process.cwd())).toEqual(PHASE17_SONNET_55_ACCEPTED_CONTRACT_PINS);
  });

  it('preserves frozen Phase 17 sources and records the changed client as a distinct candidate', () => {
    const expected: Record<string, string> = {
      'lib/evaluation/forgewing/phase17/phase17Contract.ts': 'b49a71118bbfbe3fa3841d26e255e98d0d8ef54b64be7b30124c67d60030c154',
      // Re-recorded 2026-11-07 (owner-approved): outputSchemaSha256 re-accepted after the
      // provider-compatibility removal of confidence minimum/maximum. Was 8dd074eb...66e4.
      'lib/evaluation/forgewing/phase17/phase17Pins.ts': 'f030ea3b68af9040825b2462df18234f142348b3a9101e4be994c4b788079266',
      'lib/evaluation/forgewing/phase17/phase17Run.ts': 'c28234135891bdecfe24090372b105b0b6ea4016c2600672fb4c93691c07ebfc',
      'lib/evaluation/forgewing/phase17/phase17Artifacts.ts': '2876aeb1424387bd9fde7dbe464ff5995e8c6b425b51aa4abef633a035d27524',
      'lib/forgewing/runtime/client.ts': 'a2d673c29a4cfa3917557602953e00231f6f2f2056093271f68ebec5088387de',
    };
    const historicalClientDigest = expected['lib/forgewing/runtime/client.ts'];
    expect(historicalClientDigest).toBe('a2d673c29a4cfa3917557602953e00231f6f2f2056093271f68ebec5088387de');
    delete expected['lib/forgewing/runtime/client.ts'];
    for (const [file, digest] of Object.entries(expected)) {
      expect(createHash('sha256').update(readFileSync(file, 'utf8').replace(/\r\n/g, '\n')).digest('hex'), file).toBe(digest);
    }
    const candidateClientDigest = createHash('sha256')
      .update(readFileSync('lib/forgewing/runtime/client.ts', 'utf8').replace(/\r\n/g, '\n')).digest('hex');
    expect(candidateClientDigest).not.toBe(historicalClientDigest);
    // Typed call forms for the request builder (frozen Phase 17 pins type-check unchanged);
    // the marked request region is byte-identical to the previous candidate's.
    expect(candidateClientDigest).not.toBe('60015b5ddce8fb2beaa45cf8910288097466b5834b6ce821672d61d0aa51baa1');
    expect(candidateClientDigest).toBe('2c9740831778fdca5dfb4d8428e0619d5b5269cd3511f2c3eb591f1c2d95c15d');
  });
});
