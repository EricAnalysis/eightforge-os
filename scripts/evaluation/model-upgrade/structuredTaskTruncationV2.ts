/**
 * Sonnet 5.5 structured-task output allowance: re-measurement v2 (2026-12-04).
 *
 * v1 (structuredTaskTruncation.ts, manifest 01a9ca56, final) found 3 of 11
 * Sonnet 5.5 calls truncated at 800 output tokens: column mapping on Golden and
 * DN, pricing interpretation on Hillsdale. The owner chose to raise the cap and
 * re-measure. Sonnet 5.5 now gets a structured-task allowance of 2,000 tokens
 * (FORGEWING_STRUCTURED_TASK_OUTPUT_TOKENS_BY_MODEL in modelConfig.ts). It
 * replaces FORGEWING_MAX_OUTPUT_TOKENS and the in-code 800 ceilings for that
 * model only.
 *
 * Same cohort, inputs and integrity rules as v1. Two differences:
 *  - the config comes from the production resolver
 *    getForgewingRuntimeConfig('structured_tasks'), so the measured cap is
 *    exactly the one production sends;
 *  - the client waits up to MEASUREMENT_TIMEOUT_MS (30 s) instead of the
 *    production 8000 ms, so a slow call still reports its stop reason and
 *    tokens. The timeout is a client option and is never sent to the model:
 *    the request body is the production body. Each latency is graded against
 *    the production 8000 ms separately (TIMEOUT_RISK).
 *
 * This is a measurement, not a quality qualification. The result stores stop
 * reason, token counts, latency and task status only.
 *
 * node node_modules/vite-node/vite-node.mjs --config vitest.config.ts \
 *   scripts/evaluation/model-upgrade/structuredTaskTruncationV2.ts -- <freeze|preflight|run> [manifestSha256]
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { hashCanonical } from '@/lib/extraction/domain/hash';
import type { GridCellArtifact } from '@/lib/extraction/domain/types';
import type { Step3InterpretationBridgeInput } from '@/lib/extraction/domain/step3InterpretationBridge';
import {
  forgewingColumnMappingInput,
  forgewingInput,
  forgewingObservationArbitrationInput,
  forgewingTableContinuationInput,
} from '@/lib/extraction/persistence/complianceShadow';
import { parseRatePageRanges } from '@/lib/contracts/parseRatePageRanges';
import { runGenericShadowFromBytes, TDOT_PHASE1_FIXED_TIME } from '@/lib/evaluation/tdotPhase1Harness';
import type { ForgewingProvider, ForgewingProviderRequest } from '@/lib/forgewing/runtime/client';
import {
  FORGEWING_CAPABILITY_MODEL_POLICIES,
  FORGEWING_STRUCTURED_TASK_OUTPUT_TOKENS_BY_MODEL,
  getForgewingRuntimeConfig,
  type ForgewingRuntimeConfig,
} from '@/lib/forgewing/runtime/modelConfig';
import { createObservedForgewingProvider, type ObservedProviderTask } from '@/lib/forgewing/runtime/observedProviders';
import { runForgewingColumnMapping } from '@/lib/forgewing/tasks/columnMapping';
import { runForgewingObservationArbitration } from '@/lib/forgewing/tasks/observationArbitration';
import { runForgewingPricingInterpretation } from '@/lib/forgewing/tasks/pricingInterpretation';
import { runForgewingRegionClassification } from '@/lib/forgewing/tasks/regionClassification';
import { runForgewingTableContinuation } from '@/lib/forgewing/tasks/tableContinuation';
import { prepareForgewingPricingCorpus } from '@/scripts/evaluation/runForgewingPricingCorpus';

const OUT_DIR = 'docs/audits/forgewing-model-upgrade-2026-12-04';
const MANIFEST = path.join(OUT_DIR, 'structured-truncation-v2-manifest.json');
const RESULT = path.join(OUT_DIR, 'structured-truncation-v2-result.json');
const V1_RESULT = path.join(OUT_DIR, 'structured-truncation-result.json');
const PINS_FILE = 'scripts/evaluation/docker/pinned-corpus.pins.json';
const DEFAULT_CORPUS_DIR = 'C:/Dev/eightforge-evidence/structured-truncation-corpus-20261204';
const PRICES = { 'claude-sonnet-5-5': { inputUsdPerMtok: 2, outputUsdPerMtok: 10 } } as const;
/**
 * What is left of the standing Sonnet 5.5 authorization ($2 / 30): the live
 * check used 4 attempts ($0.023) and v1 used 11 ($0.367).
 */
const AUTHORIZATION = { model: 'claude-sonnet-5-5', maxAttempts: 15, maxUsd: 1.6 } as const;
/** Production: FORGEWING_TIMEOUT_MS=8000 with Sonnet 5.5 (forgewing-sonnet-55-cutover.md). */
const PRODUCTION_TIMEOUT_MS = 8_000;
/** Client-side wait for the measurement only; never part of the request body. */
const MEASUREMENT_TIMEOUT_MS = 30_000;
/** The allowance this measurement is for. */
const EXPECTED_OUTPUT_TOKENS = 2_000;
/** Conservative input estimate per request: JSON chars / 2 plus prompt and schema allowance. */
const PROMPT_ALLOWANCE_TOKENS = 6_000;

const DOCUMENTS = [
  { label: 'Golden', file: 'golden.pdf', ratePages: '8-11' },
  { label: 'Hillsdale', file: 'hillsdale.pdf', ratePages: '1-3' },
  { label: 'DN', file: 'dn.pdf', ratePages: '106-107' },
] as const;

const TASKS = [
  'region_classification', 'table_continuation', 'column_mapping', 'observation_arbitration', 'pricing_interpretation',
] as const satisfies readonly ObservedProviderTask[];
type Task = (typeof TASKS)[number];

const BOUND_SOURCES = [
  'lib/forgewing/runtime/client.ts',
  'lib/forgewing/runtime/observedProviders.ts',
  'lib/forgewing/runtime/modelConfig.ts',
  'lib/forgewing/runtime/structuredOutput.ts',
  'lib/forgewing/tasks/regionClassification.ts',
  'lib/forgewing/tasks/tableContinuation.ts',
  'lib/forgewing/tasks/columnMapping.ts',
  'lib/forgewing/tasks/observationArbitration.ts',
  'lib/forgewing/tasks/pricingInterpretation.ts',
  'lib/extraction/persistence/complianceShadow.ts',
  'lib/extraction/recovery/recoveryOperationalPolicy.ts',
  'scripts/evaluation/runForgewingPricingCorpus.ts',
  'scripts/evaluation/model-upgrade/structuredTaskTruncationV2.ts',
] as const;

const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
const lf = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const sourceDigests = () => Object.fromEntries(BOUND_SOURCES.map((file) => [file, sha(lf(file))]));

/**
 * The production structured-task config, from the production resolver. Only
 * `enabled` (the measurement runs the tasks directly) and the client-side wait
 * differ.
 */
function productionConfig(): ForgewingRuntimeConfig {
  const resolved = getForgewingRuntimeConfig('structured_tasks');
  if (resolved.model !== AUTHORIZATION.model) throw new Error(`structured_default_is_not_sonnet_55:${resolved.model}`);
  if (resolved.maxOutputTokens !== EXPECTED_OUTPUT_TOKENS) throw new Error(`structured_allowance_is_not_2000:${resolved.maxOutputTokens}`);
  if (resolved.maxCalls !== 1) throw new Error(`structured_call_budget_is_not_1:${resolved.maxCalls}`);
  return { enabled: true, disabledReason: null, model: resolved.model, timeoutMs: MEASUREMENT_TIMEOUT_MS,
    maxCalls: resolved.maxCalls, maxOutputTokens: resolved.maxOutputTokens };
}

type Pin = Readonly<{ label: string; file: string; sha256: string }>;
function corpus(): { dir: string; pins: Pin[] } {
  const dir = process.env.STRUCTURED_TRUNCATION_CORPUS_DIR?.trim() || DEFAULT_CORPUS_DIR;
  const pins = (JSON.parse(lf(PINS_FILE)) as { documents: Pin[] }).documents;
  return { dir, pins };
}

function readPinned(label: string): { bytes: Buffer; sha256: string; filePath: string } {
  const { dir, pins } = corpus();
  const pin = pins.find((entry) => entry.label === label);
  if (!pin) throw new Error(`unpinned_document:${label}`);
  const filePath = path.join(dir, pin.file);
  if (!existsSync(filePath)) throw new Error(`corpus_document_missing:${label}`);
  const bytes = readFileSync(filePath);
  if (sha(bytes) !== pin.sha256) throw new Error(`corpus_hash_mismatch:${label}`);
  return { bytes, sha256: pin.sha256, filePath };
}

type TaskRun = (provider: ForgewingProvider) => Promise<{ status: string; reason?: string }>;
type DocumentPlan = Readonly<{ label: string; sourceSha256: string; tasks: Readonly<Record<Task, TaskRun | null>> }>;

/** Builds each task's production input for one pinned document. No provider is touched here. */
async function documentPlan(document: (typeof DOCUMENTS)[number], config: ForgewingRuntimeConfig): Promise<DocumentPlan> {
  const { bytes, sha256, filePath } = readPinned(document.label);
  const run = await runGenericShadowFromBytes({
    bytes: new Uint8Array(bytes), expectedSha256: sha256, implementationBuild: 'structured-truncation-v2-2026-12-04',
  });
  const graph = run.graph;
  const bridgeInput: Step3InterpretationBridgeInput = {
    extraction_snapshot_id: graph.snapshot.id,
    chains: graph.tableChains,
    continuation_links: graph.continuationLinks,
    segments: graph.tableSegments,
    cells: graph.fragments.filter((fragment): fragment is GridCellArtifact => fragment.kind === 'cell'),
    region_candidates: graph.regionCandidates,
    arbitration_decisions: graph.arbitrationDecisions,
    verified_field_handles: graph.verifiedFieldHandles,
    published_at: TDOT_PHASE1_FIXED_TIME,
  };
  // The shadow tasks refuse observations owned by another organization or
  // document, so they take the identity the graph itself carries (production
  // passes the document's own organization the same way).
  const organizationId = graph.snapshot.organization_id;
  const documentId = graph.snapshot.source_document_id;
  if (documentId !== run.source_document_id) throw new Error(`graph_document_identity_mismatch:${document.label}`);
  const columnInput = forgewingColumnMappingInput(bridgeInput, run.interpretation, organizationId, documentId);
  const pricing = await prepareForgewingPricingCorpus({
    sourcePdfPath: filePath, corpusKind: 'real_unlabelled_smoke', expectedSourceSha256: sha256,
    documentType: 'contract', authoritativeRatePageRanges: parseRatePageRanges(document.ratePages),
  }, { task: { config } });
  const pricingCandidate = pricing.candidates[0] ?? null;
  return {
    label: document.label,
    sourceSha256: sha256,
    tasks: {
      region_classification: (provider) => runForgewingRegionClassification(
        forgewingInput(bridgeInput, organizationId, documentId), {
          config, provider, env: { FORGEWING_SHADOW_ENABLED: '1', FORGEWING_REGION_CLASSIFICATION_ENABLED: '1' } }),
      table_continuation: (provider) => runForgewingTableContinuation(
        forgewingTableContinuationInput(bridgeInput, organizationId, documentId), { config, provider, taskEnabled: true }),
      column_mapping: columnInput === null ? null
        : (provider) => runForgewingColumnMapping(columnInput, { config, provider, taskEnabled: true }),
      observation_arbitration: (provider) => runForgewingObservationArbitration(
        forgewingObservationArbitrationInput(bridgeInput, organizationId, documentId), { config, provider, taskEnabled: true }),
      pricing_interpretation: pricingCandidate === null ? null
        : (provider) => runForgewingPricingInterpretation(pricingCandidate, { config, provider, taskEnabled: true }),
    },
  };
}

/**
 * The request digest the run must reproduce before any call. It is exact for
 * every task but one field. Pricing interpretation carries
 * `run.extractionSnapshotId`, derived from an extraction payload that records
 * wall-clock timing, so it is new on every run, as in production. Measured:
 * two independent builds differ in that field alone. It is replaced by a
 * placeholder before hashing. Every other byte (rows, text, evidence, caps)
 * stays pinned.
 */
const RUN_SCOPED_SNAPSHOT = '<run-scoped-extraction-snapshot-id>';
function requestDigest(task: Task, request: ForgewingProviderRequest): string {
  if (task !== 'pricing_interpretation') return hashCanonical({ task, request });
  const input = JSON.parse(request.inputJson) as { run?: { extractionSnapshotId?: unknown } };
  if (typeof input.run?.extractionSnapshotId !== 'string') throw new Error('pricing_request_without_run_snapshot');
  const normalized = { ...input, run: { ...input.run, extractionSnapshotId: RUN_SCOPED_SNAPSHOT } };
  return hashCanonical({ task, request: { ...request, inputJson: null }, normalizedInput: normalized });
}

type PlannedProbe = Readonly<{
  id: string; document: string; task: Task; sourceSha256: string;
  call: null | Readonly<{ requestSha256: string; model: string; maxOutputTokens: number; timeoutMs: number;
    inputJsonChars: number; reservedInputTokens: number }>;
  offlineStatus: string; offlineReason: string | null;
}>;

/** Runs every task with a provider that records the request and refuses, so no call can happen. */
async function planProbes(): Promise<PlannedProbe[]> {
  const config = productionConfig();
  const probes: PlannedProbe[] = [];
  for (const document of DOCUMENTS) {
    const plan = await documentPlan(document, config);
    for (const task of TASKS) {
      const id = `${document.label}:${task}`;
      const runTask = plan.tasks[task];
      if (!runTask) {
        probes.push({ id, document: document.label, task, sourceSha256: plan.sourceSha256, call: null,
          offlineStatus: 'no_input', offlineReason: task === 'pricing_interpretation' ? 'no_eligible_candidate' : 'column_input_null' });
        continue;
      }
      const captured: ForgewingProviderRequest[] = [];
      const result = await runTask(async (request) => {
        captured.push(request);
        throw new Error('capture_only_no_call');
      });
      if (captured.length > 1) throw new Error(`more_than_one_request:${id}`);
      const request = captured[0];
      probes.push({ id, document: document.label, task, sourceSha256: plan.sourceSha256,
        call: request ? {
          requestSha256: requestDigest(task, request), model: request.model, maxOutputTokens: request.maxOutputTokens,
          timeoutMs: request.timeoutMs, inputJsonChars: request.inputJson.length,
          reservedInputTokens: Math.ceil(request.inputJson.length / 2) + PROMPT_ALLOWANCE_TOKENS,
        } : null,
        offlineStatus: result.status, offlineReason: result.reason ?? null });
    }
  }
  return probes;
}

const price = () => PRICES[AUTHORIZATION.model];
const reserveUsd = (probe: PlannedProbe) => !probe.call ? 0
  : (probe.call.reservedInputTokens * price().inputUsdPerMtok + probe.call.maxOutputTokens * price().outputUsdPerMtok) / 1_000_000;

const DECISION_RULE = {
  measured: 'stop_reason and latency of every planned call, at the 2,000-token Sonnet 5.5 allowance each task now sends',
  ALLOWANCE_ADEQUATE: 'every planned call returned a stop reason, none was max_tokens, and every latency was at most the production 8000 ms: the structured-task Sonnet 5.5 default (with the allowance) may proceed to push review',
  TRUNCATION_FOUND: 'at least one call stopped at max_tokens at 2,000: do not push the structured-task Sonnet 5.5 default; owner decides (hold the tasks on 4.6, or qualify another request)',
  TIMEOUT_RISK: 'no max_tokens, but at least one call took longer than the production 8000 ms: the allowance fits, the production timeout does not; owner decides (timeout policy, or hold on 4.6)',
  INCOMPLETE: 'no max_tokens, but at least one planned call returned no stop reason (error or 30 s client wait): reported, not adequate evidence',
  notDecisive: 'task status (applied / abstained / failed) is recorded only; this is not a quality qualification',
  scope: 'three pinned documents through the deterministic shadow path; not every production document shape',
  supersedes: 'v1 manifest 01a9ca56 (TRUNCATION_FOUND at 800, final)',
} as const;

async function buildManifest() {
  const probes = await planProbes();
  const calls = probes.filter((probe) => probe.call);
  return {
    kind: 'forgewing_structured_task_truncation_v2',
    purpose: 'measure whether the 2,000-token Sonnet 5.5 structured-task allowance holds on real inputs, and latency against the production 8000 ms',
    allowanceByModel: FORGEWING_STRUCTURED_TASK_OUTPUT_TOKENS_BY_MODEL,
    productionTimeoutMs: PRODUCTION_TIMEOUT_MS, measurementTimeoutMs: MEASUREMENT_TIMEOUT_MS,
    authorization: AUTHORIZATION, prices: PRICES, retries: 0, sequential: true, stopOnFirstFailure: false,
    config: productionConfig(),
    policy: FORGEWING_CAPABILITY_MODEL_POLICIES.structured_tasks,
    corpus: corpus().pins,
    probes, plannedCalls: calls.length,
    conservativeReservationUsd: Number(probes.reduce((sum, probe) => sum + reserveUsd(probe), 0).toFixed(6)),
    decisionRule: DECISION_RULE,
    requestDigestNormalization: { pricing_interpretation: ['run.extractionSnapshotId'], others: [] },
    sources: sourceDigests(),
  };
}
type Manifest = Awaited<ReturnType<typeof buildManifest>>;

async function preflight(manifest: Manifest): Promise<string[]> {
  const problems: string[] = [];
  const current = await buildManifest();
  if (JSON.stringify(current.sources) !== JSON.stringify(manifest.sources)) problems.push('source_digest_drift');
  for (const probe of manifest.probes) {
    const now = current.probes.find((entry) => entry.id === probe.id);
    if (JSON.stringify(now) !== JSON.stringify(probe)) problems.push(`request_drift:${probe.id}`);
  }
  if (current.probes.length !== manifest.probes.length) problems.push('probe_count_drift');
  if (JSON.stringify(current.config) !== JSON.stringify(manifest.config)) problems.push('config_drift');
  if (manifest.plannedCalls > AUTHORIZATION.maxAttempts) problems.push('attempt_cap_exceeded');
  if (manifest.conservativeReservationUsd > AUTHORIZATION.maxUsd) problems.push('usd_cap_exceeded');
  if (manifest.plannedCalls === 0) problems.push('no_planned_calls');
  for (const probe of manifest.probes) {
    if (probe.call && probe.call.model !== AUTHORIZATION.model) problems.push(`unauthorized_model:${probe.id}`);
    if (probe.call && probe.call.timeoutMs !== MEASUREMENT_TIMEOUT_MS) problems.push(`timeout_not_measurement:${probe.id}`);
    if (probe.call && probe.call.maxOutputTokens !== EXPECTED_OUTPUT_TOKENS) problems.push(`cap_not_allowance:${probe.id}`);
  }
  return problems;
}

type Outcome = Record<string, unknown> & { id: string };

async function runLive(manifest: Manifest): Promise<Outcome[]> {
  const config = productionConfig();
  const outcomes: Outcome[] = [];
  let invocations = 0;
  for (const document of DOCUMENTS) {
    const plan = await documentPlan(document, config);
    for (const task of TASKS) {
      const probe = manifest.probes.find((entry) => entry.id === `${document.label}:${task}`);
      const runTask = plan.tasks[task];
      if (!probe?.call || !runTask) continue;
      const expected = probe.call.requestSha256;
      const observed: Record<string, unknown>[] = [];
      const live = createObservedForgewingProvider(task, (entry) => { observed.push(entry); });
      let refused: string | null = null;
      let invoked = 0;
      const started = Date.now();
      let result: { status: string; reason?: string } | null = null;
      let error: string | null = null;
      try {
        result = await runTask(async (request) => {
          if (requestDigest(task, request) !== expected) { refused = 'request_digest_mismatch'; throw new Error(refused); }
          if (invoked >= 1) { refused = 'second_call_refused'; throw new Error(refused); }
          if (invocations >= manifest.plannedCalls) { refused = 'global_cap_reached'; throw new Error(refused); }
          invoked += 1; invocations += 1;
          return live(request);
        });
      } catch (caught) {
        error = caught instanceof Error ? caught.message.slice(0, 200) : 'unknown';
      }
      const o = observed[0] ?? {};
      const stopReason = (o.stopReason as string | null | undefined) ?? null;
      const outputTokens = typeof o.outputTokens === 'number' ? o.outputTokens : null;
      const inputTokens = typeof o.inputTokens === 'number' ? o.inputTokens : null;
      const cost = invoked === 0 ? 0
        : ((inputTokens ?? probe.call.reservedInputTokens) * price().inputUsdPerMtok
          + (outputTokens ?? probe.call.maxOutputTokens) * price().outputUsdPerMtok) / 1_000_000;
      outcomes.push({
        id: probe.id, task, document: document.label, invoked: invoked === 1, refused,
        requestedModel: probe.call.model, returnedModel: o.returnedModel ?? null,
        maxOutputTokens: probe.call.maxOutputTokens, stopReason, truncated: stopReason === 'max_tokens',
        inputTokens, outputTokens,
        outputHeadroom: outputTokens === null ? null : probe.call.maxOutputTokens - outputTokens,
        latencyMs: Math.round(Number(o.latencyMs ?? Date.now() - started)),
        exceedsProductionTimeout: Number(o.latencyMs ?? Date.now() - started) > PRODUCTION_TIMEOUT_MS,
        taskStatus: result?.status ?? null, taskReason: result?.reason ?? null, error,
        costUsd: Number(cost.toFixed(6)),
      });
      console.log(JSON.stringify(outcomes.at(-1)));
    }
  }
  return outcomes;
}

function verdict(manifest: Manifest, outcomes: Outcome[]) {
  const truncated = outcomes.filter((o) => o.truncated === true).map((o) => o.id);
  const missing = manifest.probes.filter((probe) => probe.call).map((probe) => probe.id)
    .filter((id) => !outcomes.some((o) => o.id === id && o.invoked === true && typeof o.stopReason === 'string'));
  const slow = outcomes.filter((o) => o.invoked === true && o.exceedsProductionTimeout === true).map((o) => o.id);
  const status = truncated.length > 0 ? 'TRUNCATION_FOUND'
    : missing.length > 0 ? 'INCOMPLETE'
      : slow.length > 0 ? 'TIMEOUT_RISK' : 'ALLOWANCE_ADEQUATE';
  const outputs = outcomes.map((o) => o.outputTokens).filter((value): value is number => typeof value === 'number');
  const latencies = outcomes.map((o) => o.latencyMs).filter((value): value is number => typeof value === 'number');
  return { status, truncated, withoutStopReason: missing, exceedsProductionTimeout: slow,
    maxOutputTokensObserved: outputs.length ? Math.max(...outputs) : null,
    maxLatencyMs: latencies.length ? Math.max(...latencies) : null };
}

async function main() {
  const [mode, digestArg] = process.argv.slice(2).filter((arg) => arg !== '--');
  if (process.env.OPENAI_API_KEY?.trim() || process.env.UNSTRUCTURED_API_KEY?.trim()) {
    throw new Error('OPENAI_API_KEY and UNSTRUCTURED_API_KEY must be unset (deterministic extraction only)');
  }
  mkdirSync(OUT_DIR, { recursive: true });
  if (mode === 'freeze') {
    if (process.env.ANTHROPIC_API_KEY?.trim()) throw new Error('freeze runs with ANTHROPIC_API_KEY unset');
    const text = `${JSON.stringify(await buildManifest(), null, 2)}\n`;
    writeFileSync(MANIFEST, text);
    console.log(JSON.stringify({ wrote: MANIFEST, manifestSha256: sha(text.replace(/\r\n/g, '\n')) }));
    return;
  }
  const text = lf(MANIFEST);
  const manifest = JSON.parse(text) as Manifest;
  const manifestSha256 = sha(text);
  const problems = await preflight(manifest);
  if (mode === 'preflight') {
    console.log(JSON.stringify({ manifestSha256, providerCalls: 0, plannedCalls: manifest.plannedCalls,
      conservativeReservationUsd: manifest.conservativeReservationUsd,
      probes: manifest.probes.map((probe) => ({ id: probe.id, call: probe.call !== null,
        inputJsonChars: probe.call?.inputJsonChars ?? null, maxOutputTokens: probe.call?.maxOutputTokens ?? null,
        offline: probe.call ? undefined : `${probe.offlineStatus}:${probe.offlineReason}` })),
      problems, ready: problems.length === 0 }, null, 2));
    process.exitCode = problems.length ? 1 : 0;
    return;
  }
  if (mode !== 'run') throw new Error('mode must be freeze, preflight or run');
  if (!existsSync(V1_RESULT)) throw new Error('v1_result_missing: v2 re-measures a recorded v1');
  // The first run is the measurement; a second one is never a retry.
  if (existsSync(RESULT)) throw new Error('result_exists_never_rerun');
  if (problems.length) throw new Error(`preflight_failed:${problems.join(',')}`);
  if (digestArg !== manifestSha256) throw new Error('manifest_digest_argument_mismatch');
  if (process.env.STRUCTURED_TRUNCATION_V2_LIVE_RUN !== '1') throw new Error('STRUCTURED_TRUNCATION_V2_LIVE_RUN=1 required');
  if (!process.env.ANTHROPIC_API_KEY?.trim()) throw new Error('ANTHROPIC_API_KEY missing from the process environment');
  if (process.env.ANTHROPIC_BASE_URL?.trim()) throw new Error('ANTHROPIC_BASE_URL must be unset for the live run');

  const outcomes = await runLive(manifest);
  const result = {
    manifestSha256, executedAt: new Date().toISOString(),
    attempts: outcomes.filter((o) => o.invoked === true).length,
    costUsd: Number(outcomes.reduce((sum, o) => sum + Number(o.costUsd), 0).toFixed(6)),
    verdict: verdict(manifest, outcomes), outcomes,
  };
  writeFileSync(RESULT, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify({ wrote: RESULT, attempts: result.attempts, costUsd: result.costUsd, verdict: result.verdict }));
  process.exitCode = result.verdict.status === 'ALLOWANCE_ADEQUATE' ? 0 : 1;
}

void main();
