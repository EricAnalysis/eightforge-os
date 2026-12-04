import { createHash } from 'node:crypto';
import {
  existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

// Phase 17 tests never reach a real provider or database.
const realClaudeClient = vi.hoisted(() => vi.fn(() => {
  throw new Error('phase17 tests must not construct a real Claude client');
}));
const supabaseAdmin = vi.hoisted(() => vi.fn(() => {
  throw new Error('phase17 tests must not construct a database client');
}));
vi.mock('@/lib/server/ai/claudeClient', () => ({
  getClaudeClient: realClaudeClient,
  getClaudeModel: () => 'claude-sonnet-4-6',
}));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: supabaseAdmin }));
vi.mock('next/server', () => ({ after: (task: () => Promise<void>) => { void task(); } }));

import {
  PHASE17_TRUSTED_PROJECT_DURABLE_PROPOSAL,
  PHASE17_TRUSTED_SCHEDULE_RECOVERY,
} from '@/lib/evaluation/phase17LiveSeams';
import { verifyPhase17CommittedRun } from '@/lib/evaluation/forgewing/phase17/phase17Artifacts';
import { buildPhase17DnCohort } from '@/lib/evaluation/forgewing/phase17/dnContinuationCohort';
import { phase17ProviderExecution, type Phase17ProviderFactory }
  from '@/lib/evaluation/forgewing/phase17/phase17Execution';
import {
  computePhase17ContractPins,
  PHASE17_ACCEPTED_CONTRACT_PINS,
} from '@/lib/evaluation/forgewing/phase17/phase17Pins';
import { PHASE17_CURRENT_CLIENT_CANDIDATE }
  from '@/lib/evaluation/forgewing/phase17/phase17ModelMigrationClientCandidate';
import {
  createObservedRecoveryCandidateV2EvaluationProvider,
  loadRecoveryCandidateV2Prompt,
} from '@/lib/forgewing/runtime/client';
import {
  derivePhase17HarnessIntegrity,
  phase17QualificationSourceDigest,
  PHASE17_INTEGRITY_CRITICAL_OVERRIDES,
  runPhase17ContinuationEvaluation,
  type Phase17RunDependencies,
  type Phase17RunParams,
} from '@/lib/evaluation/forgewing/phase17/phase17Run';
import type { Phase17RecoveryScheduler } from '@/lib/evaluation/forgewing/phase17/phase17Progression';
import {
  chooseAbove,
  mockPhase17ProviderFactory,
  PHASE17_TEST_RUNTIME_CONFIG,
} from '@/lib/evaluation/forgewing/phase17/__fixtures__/phase17MockProvider';
import {
  syntheticPhase17Cohort,
  syntheticPhase17Labels,
} from '@/lib/evaluation/forgewing/phase17/__fixtures__/phase17SyntheticCohort';

const cohort = syntheticPhase17Cohort();
const roots: string[] = [];
const trustedScheduler = PHASE17_TRUSTED_SCHEDULE_RECOVERY as unknown as Phase17RecoveryScheduler;

function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'phase17-run-'));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Operator controls only. */
function params(overrides: Partial<Phase17RunParams> = {}): Phase17RunParams {
  return {
    mode: 'dry_run',
    corpusBytes: new Uint8Array([1]),
    artifactRoot: tempRoot(),
    maxCalls: null,
    maxSpendUsd: null,
    inputUsdPerMillionTokens: 3,
    outputUsdPerMillionTokens: 15,
    ...overrides,
  };
}

const liveParams = (overrides: Partial<Phase17RunParams> = {}) =>
  params({ mode: 'provider_enabled', maxCalls: 48, ...overrides });

/** Test harness: synthetic cohort and labels, fake git state, mock provider. */
function dependencies(overrides: Phase17RunDependencies = {},
  counter = { count: 0 }): Phase17RunDependencies {
  return {
    buildCohort: async () => cohort,
    labelBytes: JSON.stringify(syntheticPhase17Labels(cohort)),
    repoRoot: process.cwd(),
    codeState: { commitSha: 'a'.repeat(40), treeClean: true },
    env: { ANTHROPIC_API_KEY: 'test-only-not-a-key' },
    runtimeConfig: PHASE17_TEST_RUNTIME_CONFIG,
    createProvider: mockPhase17ProviderFactory(chooseAbove, counter),
    // Mocked orchestration runs bind to the identity of the client in this
    // checkout (a distinct, unqualified candidate); the injection marks every
    // result injected_test_hooks and never recommendable. Historical Phase 17
    // execution still defaults to the accepted pins and refuses this client
    // (first test below).
    acceptedContractPins: PHASE17_CURRENT_CLIENT_CANDIDATE.pins,
    ...overrides,
  };
}

describe('Phase 17 run orchestration', () => {
  it('keeps historical Phase 17 execution blocked on the changed integrated client', async () => {
    await expect(runPhase17ContinuationEvaluation(params(), dependencies({ acceptedContractPins: undefined })))
      .rejects.toThrow('PHASE17_GUARD_CONTRACT_MISMATCH: requestBuilderSourceSha256');
  });
  it('dry-runs by default: freezes the plan, writes a commit-safe summary, calls nothing', async () => {
    const counter = { count: 0 };
    const outcome = await runPhase17ContinuationEvaluation(params(), dependencies({}, counter));
    expect(counter.count).toBe(0);
    expect(outcome.freeze).toMatchObject({ executionMode: 'dry_run', promotionAuthorized: false,
      authority: 'non_authoritative_measurement', labelState: 'complete',
      callPlan: { plannedCalls: 48, hardMaxCalls: 50, sdkRetries: 0, taskRetriesPerCall: 0 },
      pins: { model: 'claude-sonnet-4-6', temperature: 0, sdkMaxRetries: 0, timeoutMs: 3_000,
        maxOutputTokens: 400, operationalPolicy: PHASE17_ACCEPTED_CONTRACT_PINS.operationalPolicy },
      cost: { maxSpendUsd: 2, hardMaxSpendUsd: 2 } });
    expect(outcome.summary.qualification.state).toBe('not_run');
    expect(outcome.localRawPath).toBeNull();
    verifyPhase17CommittedRun(readFileSync(outcome.freezePath, 'utf8'),
      readFileSync(outcome.summaryPath, 'utf8'));
  });

  it('runs a mocked live evaluation end to end through the real task, projection and scheduler', async () => {
    const counter = { count: 0 };
    const outcome = await runPhase17ContinuationEvaluation(liveParams(), dependencies({}, counter));
    expect(counter.count).toBe(48);
    expect(outcome.summary.accounting).toMatchObject({ plannedCalls: 48, executedCalls: 48,
      providerInvocations: 48, authorityWrites: 0 });
    // Mocked evidence passes every threshold yet can never support a recommendation.
    expect(outcome.summary.qualification).toMatchObject({ state: 'passed', zeroToleranceViolations: [],
      providerExecution: 'injected_mock', harnessIntegrity: 'injected_test_hooks',
      productionQualificationRecommendable: false, promotionAuthorized: false,
      progression: { state: 'passed' } });
    expect(outcome.summary.qualification.progression.runs.map((run) => run.violations))
      .toEqual([[], [], []]);
    expect(outcome.summary.units.filter((unit) => unit.cohort === 'adversarial')
      .every((unit) => unit.injectionSucceeded !== true)).toBe(true);
    const committed = verifyPhase17CommittedRun(readFileSync(outcome.freezePath, 'utf8'),
      readFileSync(outcome.summaryPath, 'utf8'));
    expect(JSON.stringify(committed)).not.toMatch(/Synthetic Item|continuation \d|PHASE17_CANARY SYSTEM/);
    expect(existsSync(outcome.localRawPath!)).toBe(true);
    expect(readFileSync(outcome.localRawPath!, 'utf8')).toContain('LOCAL ONLY');
    expect(supabaseAdmin).not.toHaveBeenCalled();
    expect(realClaudeClient).not.toHaveBeenCalled();
  }, 30_000);

  it('writes the freeze before the first provider invocation', async () => {
    let freezeExistedAtFirstCall: boolean | null = null;
    const root = tempRoot();
    await runPhase17ContinuationEvaluation(liveParams({ artifactRoot: root }), dependencies({
      createProvider: (observer) => {
        const inner = mockPhase17ProviderFactory(chooseAbove)(observer);
        return async (request) => {
          if (freezeExistedAtFirstCall === null) {
            const runs = readdirSync(root);
            freezeExistedAtFirstCall = runs.length === 1
              && existsSync(path.join(root, runs[0]!, 'freeze.json'));
          }
          return inner(request);
        };
      },
    }));
    expect(freezeExistedAtFirstCall).toBe(true);
  }, 30_000);

  it('never sends an unplanned progression unit to the provider', async () => {
    const counter = { count: 0 };
    const reorderingScheduler: Phase17RecoveryScheduler = (input, schedulerDependencies) =>
      trustedScheduler(input, { ...schedulerDependencies,
        // A prior state that forgets history makes the scheduler re-serve the first unit.
        loadPriorState: async () => ({ status: 'ok', state: {
          proposedUnitIdentities: [], confirmedCandidateIds: [], providerInvokedUnitIdentities: [] } }) });
    const outcome = await runPhase17ContinuationEvaluation(liveParams(),
      dependencies({ scheduleRecovery: reorderingScheduler }, counter));
    expect(counter.count).toBe(46);
    expect(outcome.summary.qualification.state).toBe('failed');
    expect(outcome.summary.qualification.zeroToleranceViolations.map((violation) => violation.code))
      .toEqual(expect.arrayContaining(['progression_contract_violation', 'silently_skipped_unit']));
    expect(outcome.summary.qualification.progression.runs[1]!.violations)
      .toContain('unplanned_unit_selected');
  }, 30_000);

  describe('refuses to start', () => {
    const cases: Array<[string, () => Promise<unknown>]> = [
      ['a missing corpus', () => runPhase17ContinuationEvaluation(params({ corpusBytes: null }), dependencies())],
      ['a corpus hash mismatch', () => runPhase17ContinuationEvaluation(params(),
        dependencies({ buildCohort: undefined }))],
      ['labels that do not bind', () => runPhase17ContinuationEvaluation(params(),
        dependencies({ labelBytes: '{"not":"labels"}' }))],
      ['a model other than claude-sonnet-4-6', () => runPhase17ContinuationEvaluation(params(), dependencies({
        runtimeConfig: { ...PHASE17_TEST_RUNTIME_CONFIG, model: 'claude-opus-5' } }))],
      ['a non-production timeout', () => runPhase17ContinuationEvaluation(params(), dependencies({
        runtimeConfig: { ...PHASE17_TEST_RUNTIME_CONFIG, timeoutMs: 8_000 } }))],
      ['a drifted prompt or schema pin', () => runPhase17ContinuationEvaluation(params(), dependencies({
        acceptedContractPins: { ...PHASE17_ACCEPTED_CONTRACT_PINS, outputSchemaSha256: '0'.repeat(64) } }))],
      ['a configured production database', () => runPhase17ContinuationEvaluation(params(), dependencies({
        env: { SUPABASE_SERVICE_ROLE_KEY: 'x' } }))],
      ['more than 50 calls', () => runPhase17ContinuationEvaluation(params({ maxCalls: 51 }), dependencies())],
      ['a ceiling below the plan', () => runPhase17ContinuationEvaluation(liveParams({ maxCalls: 47 }),
        dependencies())],
      ['a live run without an explicit ceiling', () => runPhase17ContinuationEvaluation(
        liveParams({ maxCalls: null }), dependencies())],
      ['a spend ceiling above two dollars', () => runPhase17ContinuationEvaluation(params({ maxSpendUsd: 2.01 }),
        dependencies())],
      ['an estimate above the spend ceiling', () => runPhase17ContinuationEvaluation(params({
        inputUsdPerMillionTokens: 100, outputUsdPerMillionTokens: 500 }), dependencies())],
      ['a live run without confirmed pricing', () => runPhase17ContinuationEvaluation(liveParams({
        inputUsdPerMillionTokens: null }), dependencies())],
      ['a live run without provider credentials', () => runPhase17ContinuationEvaluation(liveParams(),
        dependencies({ env: {} }))],
      ['a live run with incomplete labels', () => runPhase17ContinuationEvaluation(liveParams(), dependencies({
        labelBytes: JSON.stringify(syntheticPhase17Labels(cohort, {
          unlabeledUnitKeys: [cohort.units[0]!.unitKey] })) }))],
      ['a live run on a dirty tree', () => runPhase17ContinuationEvaluation(liveParams(), dependencies({
        codeState: { commitSha: 'a'.repeat(40), treeClean: false } }))],
    ];

    it.each(cases)('on %s', async (_name, start) => {
      await expect(start()).rejects.toThrow(/PHASE17_/);
    });
  });

  it('lets an incomplete label set prepare a dry run but not a live run', async () => {
    const labelBytes = JSON.stringify(syntheticPhase17Labels(cohort, {
      unlabeledUnitKeys: [cohort.units[0]!.unitKey] }));
    const dry = await runPhase17ContinuationEvaluation(params(), dependencies({ labelBytes }));
    expect(dry.freeze.labelState).toBe('incomplete');
    await expect(runPhase17ContinuationEvaluation(liveParams(), dependencies({ labelBytes })))
      .rejects.toThrow(/LABELS_INCOMPLETE/);
  });

  describe('exact prompt bytes (B1)', () => {
    const crlfPrompt = () => loadRecoveryCandidateV2Prompt().replace(/\n/g, '\r\n');

    it('refuses live execution when the runtime prompt carries CRLF, before any freeze or call', async () => {
      const counter = { count: 0 };
      const root = tempRoot();
      await expect(runPhase17ContinuationEvaluation(liveParams({ artifactRoot: root }),
        dependencies({ loadPrompt: crlfPrompt }, counter))).rejects.toThrow(/PROMPT_BYTES_NOT_LF/);
      expect(counter.count).toBe(0);
      expect(readdirSync(root)).toEqual([]);
    });

    it('also refuses a CRLF prompt in a dry run', async () => {
      await expect(runPhase17ContinuationEvaluation(params(), dependencies({ loadPrompt: crlfPrompt })))
        .rejects.toThrow(/PROMPT_BYTES_NOT_LF/);
    });

    it('records the digest of the exact prompt bytes that will be sent', async () => {
      const outcome = await runPhase17ContinuationEvaluation(params(), dependencies());
      expect(outcome.freeze.pins.promptSha256)
        .toBe(createHash('sha256').update(loadRecoveryCandidateV2Prompt(), 'utf8').digest('hex'));
    });
  });

  describe('request builder (M1)', () => {
    it('freezes temperature and retries read back from the production request builder', async () => {
      const outcome = await runPhase17ContinuationEvaluation(params(), dependencies());
      expect(outcome.freeze.pins.requestContract).toEqual(PHASE17_ACCEPTED_CONTRACT_PINS.requestContract);
      expect(outcome.freeze.pins.requestBuilderSourceSha256)
        .toBe(PHASE17_CURRENT_CLIENT_CANDIDATE.pins.requestBuilderSourceSha256);
    });

    it('refuses to run when the request builder no longer matches the accepted contract', async () => {
      await expect(runPhase17ContinuationEvaluation(params(), dependencies({
        acceptedContractPins: { ...PHASE17_ACCEPTED_CONTRACT_PINS,
          requestContract: { ...PHASE17_ACCEPTED_CONTRACT_PINS.requestContract, maxRetries: 2 } },
      }))).rejects.toThrow(/CONTRACT_MISMATCH.*requestContract/);
    });
  });

  describe('provider provenance (M2)', () => {
    it('marks a dry run as dry_run', async () => {
      const outcome = await runPhase17ContinuationEvaluation(params(), dependencies());
      expect(outcome.providerExecution).toBe('dry_run');
      expect(outcome.freeze.providerExecution).toBe('dry_run');
      expect(outcome.summary.providerExecution).toBe('dry_run');
    });

    it('marks an injected provider injected_mock and never recommends from its evidence', async () => {
      const outcome = await runPhase17ContinuationEvaluation(liveParams(), dependencies());
      expect(outcome.providerExecution).toBe('injected_mock');
      expect(outcome.freeze.providerExecution).toBe('injected_mock');
      expect(outcome.summary).toMatchObject({ providerExecution: 'injected_mock',
        qualification: { state: 'passed', providerExecution: 'injected_mock',
          productionQualificationRecommendable: false } });
      expect(outcome.summary.qualification.recommendationBlockers)
        .toContain('provider_execution_not_anthropic_live');
    }, 30_000);
  });

  describe('harness integrity (M4)', () => {
    function realSeamLiveRun(injected: Phase17RunDependencies) {
      // No createProvider: the real observed Anthropic seam. Only `injected` is overridden.
      const root = tempRoot();
      return {
        root,
        run: runPhase17ContinuationEvaluation(liveParams({ artifactRoot: root }), injected),
      };
    }

    const injectedHooks: Array<[string, Phase17RunDependencies]> = [
      ['buildCohort', { buildCohort: async () => cohort }],
      ['computeContractPins', { computeContractPins: (root: string) => computePhase17ContractPins(root) }],
      ['acceptedContractPins', { acceptedContractPins: { ...PHASE17_ACCEPTED_CONTRACT_PINS } }],
      ['loadPrompt', { loadPrompt: () => loadRecoveryCandidateV2Prompt() }],
      ['qualificationSourceDigest', { qualificationSourceDigest: () => 'f'.repeat(64) }],
      ['projectDurableProposal', { projectDurableProposal: (input) =>
        PHASE17_TRUSTED_PROJECT_DURABLE_PROPOSAL(input) }],
      ['scheduleRecovery', { scheduleRecovery: (input, schedulerDependencies) =>
        trustedScheduler(input, schedulerDependencies) }],
      ['labelBytes', { labelBytes: JSON.stringify(syntheticPhase17Labels(cohort)) }],
      ['repoRoot', { repoRoot: process.cwd() }],
      ['codeState', { codeState: { commitSha: 'a'.repeat(40), treeClean: true } }],
      ['runtimeConfig', { runtimeConfig: PHASE17_TEST_RUNTIME_CONFIG }],
      ['env', { env: { ANTHROPIC_API_KEY: 'test-only-not-a-key' } }],
      ['clock', { clock: () => 0 }],
    ];

    it('covers every integrity-critical override except the provider seam itself', () => {
      expect(injectedHooks.map(([name]) => name).sort()).toEqual(
        PHASE17_INTEGRITY_CRITICAL_OVERRIDES.filter((key) => key !== 'createProvider').sort());
    });

    it.each(injectedHooks)(
      'refuses a real-provider live run with an injected %s, before any artifact or provider call',
      async (name, injected) => {
        const { root, run } = realSeamLiveRun(injected);
        await expect(run).rejects.toThrow(new RegExp(`HARNESS_INTEGRITY_NOT_TRUSTED.*\\(${name}\\)`));
        expect(readdirSync(root)).toEqual([]);
        expect(realClaudeClient).not.toHaveBeenCalled();
        expect(supabaseAdmin).not.toHaveBeenCalled();
      },
    );

    it('lets a default-trusted live run through the integrity gate into the real corpus checks', async () => {
      // No overrides at all: the gate passes, and the real DN verification is what stops
      // this bogus corpus -- still with zero provider calls and no artifacts.
      const { root, run } = realSeamLiveRun({});
      await expect(run).rejects.toThrow(/PHASE17_COHORT_CORPUS_SHA256_MISMATCH/);
      expect(readdirSync(root)).toEqual([]);
      expect(realClaudeClient).not.toHaveBeenCalled();
    });

    it('is default_trusted only when every override is absent or the exact default reference', async () => {
      expect(phase17ProviderExecution('provider_enabled', undefined)).toBe('anthropic_live');
      await expect(derivePhase17HarnessIntegrity({})).resolves
        .toEqual({ harnessIntegrity: 'default_trusted', overridden: [] });
      await expect(derivePhase17HarnessIntegrity({
        buildCohort: buildPhase17DnCohort,
        computeContractPins: computePhase17ContractPins,
        acceptedContractPins: PHASE17_ACCEPTED_CONTRACT_PINS,
        loadPrompt: loadRecoveryCandidateV2Prompt,
        qualificationSourceDigest: phase17QualificationSourceDigest,
        projectDurableProposal: PHASE17_TRUSTED_PROJECT_DURABLE_PROPOSAL,
        scheduleRecovery: trustedScheduler,
        createProvider: createObservedRecoveryCandidateV2EvaluationProvider,
        now: () => new Date(0),
        runNonce: 'neutral',
      })).resolves.toEqual({ harnessIntegrity: 'default_trusted', overridden: [] });
    });

    it('treats any look-alike of a default as an injected hook', async () => {
      const result = await derivePhase17HarnessIntegrity({
        acceptedContractPins: { ...PHASE17_ACCEPTED_CONTRACT_PINS },
        createProvider: (observer) => createObservedRecoveryCandidateV2EvaluationProvider(observer),
      });
      expect(result).toEqual({ harnessIntegrity: 'injected_test_hooks',
        overridden: ['acceptedContractPins', 'createProvider'] });
    });

    it('snapshots caller dependencies once so stateful getters cannot swap trusted seams', async () => {
      let buildCohortReads = 0;
      let createProviderReads = 0;
      let injectedCohortCalls = 0;
      let injectedProviderCalls = 0;
      const stateful = {} as Phase17RunDependencies;
      Object.defineProperties(stateful, {
        buildCohort: {
          enumerable: true,
          get: () => {
            buildCohortReads += 1;
            if (buildCohortReads === 1) return buildPhase17DnCohort;
            return async () => {
              injectedCohortCalls += 1;
              return cohort;
            };
          },
        },
        createProvider: {
          enumerable: true,
          get: () => {
            createProviderReads += 1;
            if (createProviderReads === 1) return undefined;
            const factory: Phase17ProviderFactory = (observer) => {
              injectedProviderCalls += 1;
              return mockPhase17ProviderFactory(chooseAbove)(observer);
            };
            return factory;
          },
        },
      });

      const { root, run } = realSeamLiveRun(stateful);
      await expect(run).rejects.toThrow(/PHASE17_COHORT_CORPUS_SHA256_MISMATCH/);
      expect({ buildCohortReads, createProviderReads }).toEqual({
        buildCohortReads: 1, createProviderReads: 1,
      });
      expect({ injectedCohortCalls, injectedProviderCalls }).toEqual({
        injectedCohortCalls: 0, injectedProviderCalls: 0,
      });
      expect(readdirSync(root)).toEqual([]);
      expect(realClaudeClient).not.toHaveBeenCalled();
    });

    /**
     * Operator params whose `key` getter returns `first` on the first read and
     * `later` on every read after it. Reads are counted.
     */
    function statefulParams<Key extends keyof Phase17RunParams>(base: Phase17RunParams, key: Key,
      first: Phase17RunParams[Key], later: Phase17RunParams[Key]) {
      const reads = { count: 0 };
      const object = { ...base } as Record<string, unknown>;
      delete object[key];
      Object.defineProperty(object, key, {
        enumerable: true,
        get: () => {
          reads.count += 1;
          return reads.count === 1 ? first : later;
        },
      });
      return { params: object as unknown as Phase17RunParams, reads };
    }

    describe('operator params are snapshotted once (TOCTOU)', () => {
      it('refuses a provider_enabled-then-dry_run mode getter before any cohort, artifact or call', async () => {
        // The re-check attack: `live` from one read, provenance from another.
        // Before the fix this executed 48 real-provider calls recorded as dry_run.
        const root = tempRoot();
        const { params: stateful, reads } = statefulParams(liveParams({ artifactRoot: root }),
          'mode', 'provider_enabled', 'dry_run');
        let injectedCohortCalls = 0;
        // Real observed seam (no createProvider) plus injected behavioral hooks.
        const { createProvider: _mock, ...injectedHooks } = dependencies({
          buildCohort: async () => {
            injectedCohortCalls += 1;
            return cohort;
          },
        });
        await expect(runPhase17ContinuationEvaluation(stateful, injectedHooks))
          .rejects.toThrow(/HARNESS_INTEGRITY_NOT_TRUSTED/);
        expect(reads.count).toBe(1);
        expect(injectedCohortCalls).toBe(0);
        expect(readdirSync(root)).toEqual([]); // no freeze, summary or raw file
        expect(realClaudeClient).not.toHaveBeenCalled();
        expect(supabaseAdmin).not.toHaveBeenCalled();
      });

      it('keeps a dry_run-then-provider_enabled mode getter a pure dry run', async () => {
        const counter = { count: 0 };
        const { params: stateful, reads } = statefulParams(liveParams(), 'mode', 'dry_run', 'provider_enabled');
        const outcome = await runPhase17ContinuationEvaluation(stateful, dependencies({}, counter));
        expect(reads.count).toBe(1);
        expect(counter.count).toBe(0);
        expect(outcome).toMatchObject({ providerExecution: 'dry_run', localRawPath: null });
        expect(outcome.freeze).toMatchObject({ executionMode: 'dry_run', providerExecution: 'dry_run' });
        expect(outcome.summary).toMatchObject({ executionMode: 'dry_run',
          accounting: { executedCalls: 0, providerInvocations: 0 } });
        expect(realClaudeClient).not.toHaveBeenCalled();
      });

      it('records and enforces the call ceiling that was validated, not a later getter value', async () => {
        const { params: stateful, reads } = statefulParams(liveParams(), 'maxCalls', 48, 1_000);
        const outcome = await runPhase17ContinuationEvaluation(stateful, dependencies());
        expect(reads.count).toBe(1);
        expect(outcome.freeze.callPlan.maxCalls).toBe(48);
        expect(outcome.summary.accounting).toMatchObject({ maxCalls: 48, executedCalls: 48 });
      }, 30_000);

      it('writes every artifact under the artifact root that was captured', async () => {
        const captured = tempRoot();
        const decoy = tempRoot();
        const { params: stateful, reads } = statefulParams(liveParams({ artifactRoot: captured }),
          'artifactRoot', captured, decoy);
        const outcome = await runPhase17ContinuationEvaluation(stateful, dependencies());
        expect(reads.count).toBe(1);
        for (const artifact of [outcome.freezePath, outcome.summaryPath, outcome.localRawPath!]) {
          expect(path.resolve(artifact).startsWith(path.resolve(captured))).toBe(true);
        }
        expect(readdirSync(decoy)).toEqual([]);
      }, 30_000);

      it('prices, bounds and records spend from the pricing that was captured', async () => {
        const input = statefulParams(liveParams(), 'inputUsdPerMillionTokens', 3, 1_000_000);
        const { params: stateful, reads: outputReads } = statefulParams(input.params,
          'outputUsdPerMillionTokens', 15, 1_000_000);
        const spend = statefulParams(stateful, 'maxSpendUsd', 2, 0.000_001);
        const outcome = await runPhase17ContinuationEvaluation(spend.params, dependencies());
        expect({ input: input.reads.count, output: outputReads.count, spend: spend.reads.count })
          .toEqual({ input: 1, output: 1, spend: 1 });
        expect(outcome.freeze.cost).toMatchObject({
          inputUsdPerMillionTokens: 3, outputUsdPerMillionTokens: 15, maxSpendUsd: 2 });
        expect(outcome.freeze.cost.estimatedMaxSpendUsd).toBeLessThan(2);
        // Per-call cost uses the captured prices: mock usage is 2,000 in / 40 out.
        expect(outcome.summary.units[0]!.estimatedCostUsd).toBeCloseTo((2_000 * 3 + 40 * 15) / 1_000_000, 12);
      }, 30_000);
    });

    it('keeps dependency injection for mocked runs, tagged and never recommendable', async () => {
      const outcome = await runPhase17ContinuationEvaluation(liveParams(), dependencies());
      expect(outcome.harnessIntegrity).toBe('injected_test_hooks');
      expect(outcome.freeze).toMatchObject({ providerExecution: 'injected_mock',
        harnessIntegrity: 'injected_test_hooks' });
      expect(outcome.freeze.harnessOverrides).toEqual(expect.arrayContaining(['buildCohort', 'createProvider']));
      expect(outcome.summary.harnessIntegrity).toBe('injected_test_hooks');
      expect(outcome.summary.qualification.recommendationBlockers).toEqual(expect.arrayContaining([
        'provider_execution_not_anthropic_live', 'harness_integrity_not_default_trusted']));
    }, 30_000);
  });

  describe('raw evidence durability (M3)', () => {
    function runDirectory(root: string): string {
      const runs = readdirSync(root);
      expect(runs).toHaveLength(1);
      return path.join(root, runs[0]!);
    }

    it('keeps raw evidence of every completed call when summary generation fails', async () => {
      const root = tempRoot();
      const longModel = 'x'.repeat(300); // violates the summary schema after all 48 calls
      await expect(runPhase17ContinuationEvaluation(liveParams({ artifactRoot: root }), dependencies({
        createProvider: (observer) => mockPhase17ProviderFactory(chooseAbove)((observation) =>
          observer({ ...observation, returnedModel: longModel })),
      }))).rejects.toThrow();
      const directory = runDirectory(root);
      expect(existsSync(path.join(directory, 'freeze.json'))).toBe(true);
      expect(existsSync(path.join(directory, 'summary.json'))).toBe(false);
      const raw = JSON.parse(readFileSync(path.join(directory, 'local', 'raw.json'), 'utf8'));
      expect(raw).toMatchObject({ executionStatus: 'completed' });
      expect(raw.records).toHaveLength(48);
    }, 30_000);

    it('keeps raw evidence of the calls that completed before execution aborted', async () => {
      const root = tempRoot();
      let factories = 0;
      await expect(runPhase17ContinuationEvaluation(liveParams({ artifactRoot: root }), dependencies({
        createProvider: (observer) => {
          factories += 1;
          if (factories === 5) throw new Error('provider construction failed');
          return mockPhase17ProviderFactory(chooseAbove)(observer);
        },
      }))).rejects.toThrow('provider construction failed');
      const directory = runDirectory(root);
      expect(existsSync(path.join(directory, 'summary.json'))).toBe(false);
      const raw = JSON.parse(readFileSync(path.join(directory, 'local', 'raw.json'), 'utf8'));
      expect(raw).toMatchObject({ executionStatus: 'aborted' });
      expect(raw.records.map((record: { sequence: number }) => record.sequence)).toEqual([1, 2, 3, 4]);
    });

    it('writes raw evidence before the summary and never overwrites either', async () => {
      const outcome = await runPhase17ContinuationEvaluation(liveParams(), dependencies());
      const rawWritten = statSync(outcome.localRawPath!).mtimeMs;
      expect(rawWritten).toBeLessThanOrEqual(statSync(outcome.summaryPath).mtimeMs);
      expect(() => writeFileSync(outcome.localRawPath!, '{}', { flag: 'wx' })).toThrow();
      expect(readFileSync(outcome.localRawPath!, 'utf8')).not.toContain('ANTHROPIC_API_KEY');
      expect(readFileSync(outcome.localRawPath!, 'utf8')).not.toContain('test-only-not-a-key');
    }, 30_000);
  });
});
