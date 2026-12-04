/**
 * Sonnet 5.5 structured-task output-cap measurement (2026-12-04).
 *
 * Question: does the production 800-token output cap truncate Sonnet 5.5 on
 * the shadow structured tasks when they get real inputs? Adaptive thinking
 * counts against max_tokens. That is what failed Recovery V2 v13 at 400 tokens
 * (40/48 calls stopped at max_tokens). The 4/4 live check used only synthetic
 * inputs of about 120 output tokens.
 *
 * This is a measurement, not a quality qualification. Task outcomes are
 * recorded but they do not decide anything. Only the stop reason does.
 *
 * Inputs: the three pinned corpus PDFs (hashes from
 * scripts/evaluation/docker/pinned-corpus.pins.json). They go through the
 * deterministic shadow path (runGenericShadowFromBytes, the production bridge
 * buildStep3SemanticInterpretation) and the production input builders
 * exported from complianceShadow.ts. Pricing candidates come from
 * prepareForgewingPricingCorpus, which uses the production
 * buildEligiblePricingReasoningShadowCandidates. Each task then runs through
 * its own production entry point with the production observed provider. So
 * each request is the exact production request.
 *
 *   freeze    builds every request offline with a capturing provider that
 *             makes no call, and writes the manifest (request digests, caps,
 *             source digests, reservation)
 *   preflight rebuilds every request and checks it against the manifest
 *             (determinism and source drift); zero calls
 *   run       requires STRUCTURED_TRUNCATION_LIVE_RUN=1, ANTHROPIC_API_KEY,
 *             no ANTHROPIC_BASE_URL, and the manifest digest as an argument.
 *             Sequential, one attempt per planned request, zero retries. It
 *             does not stop on the first truncation, because the cohort is the
 *             measurement. A request whose digest differs from the manifest is
 *             refused before the provider is called.
 *
 * The result stores stop reason, token counts, latency and task status only.
 * It stores no document text and no model output.
 *
 * node node_modules/vite-node/vite-node.mjs --config vitest.config.ts \
 *   scripts/evaluation/model-upgrade/structuredTaskTruncation.ts -- <freeze|preflight|run> [manifestSha256]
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
import { readRecoveryOperationalConfig } from '@/lib/extraction/recovery/recoveryOperationalPolicy';
import { parseRatePageRanges } from '@/lib/contracts/parseRatePageRanges';
import { runGenericShadowFromBytes, TDOT_PHASE1_FIXED_TIME } from '@/lib/evaluation/tdotPhase1Harness';
import type { ForgewingProvider, ForgewingProviderRequest } from '@/lib/forgewing/runtime/client';
import { FORGEWING_CAPABILITY_MODEL_POLICIES, resolveForgewingModel, type ForgewingRuntimeConfig }
  from '@/lib/forgewing/runtime/modelConfig';
import { createObservedForgewingProvider, type ObservedProviderTask } from '@/lib/forgewing/runtime/observedProviders';
import { runForgewingColumnMapping } from '@/lib/forgewing/tasks/columnMapping';
import { runForgewingObservationArbitration } from '@/lib/forgewing/tasks/observationArbitration';
import { runForgewingPricingInterpretation } from '@/lib/forgewing/tasks/pricingInterpretation';
import { runForgewingRegionClassification } from '@/lib/forgewing/tasks/regionClassification';
import { runForgewingTableContinuation } from '@/lib/forgewing/tasks/tableContinuation';
import { prepareForgewingPricingCorpus } from '@/scripts/evaluation/runForgewingPricingCorpus';

const OUT_DIR = 'docs/audits/forgewing-model-upgrade-2026-12-04';
const MANIFEST = path.join(OUT_DIR, 'structured-truncation-manifest.json');
const RESULT = path.join(OUT_DIR, 'structured-truncation-result.json');
const PINS_FILE = 'scripts/evaluation/docker/pinned-corpus.pins.json';
const DEFAULT_CORPUS_DIR = 'C:/Dev/eightforge-evidence/structured-truncation-corpus-20261204';
const PRICES = { 'claude-sonnet-5-5': { inputUsdPerMtok: 2, outputUsdPerMtok: 10 } } as const;
/** What is left of the standing Sonnet 5.5 authorization ($2 / 30) after the live check. */
const AUTHORIZATION = { model: 'claude-sonnet-5-5', maxAttempts: 26, maxUsd: 1.9 } as const;
/** Production: FORGEWING_TIMEOUT_MS=8000 with Sonnet 5.5 (forgewing-sonnet-55-cutover.md). */
const PRODUCTION_TIMEOUT_MS = 8_000;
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
  'scripts/evaluation/model-upgrade/structuredTaskTruncation.ts',
] as const;

const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
const lf = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const sourceDigests = () => Object.fromEntries(BOUND_SOURCES.map((file) => [file, sha(lf(file))]));

/** The production structured-task config with Sonnet 5.5 and the operational defaults. */
function productionConfig(): ForgewingRuntimeConfig {
  const model = resolveForgewingModel({}, 'structured_tasks').model;
  const operational = readRecoveryOperationalConfig({}, { emitWarnings: false, context: 'structured_truncation' });
  if (model !== AUTHORIZATION.model) throw new Error(`structured_default_is_not_sonnet_55:${model}`);
  if (operational.maxOutputTokens !== 800) throw new Error(`operational_output_default_changed:${operational.maxOutputTokens}`);
  if (operational.maxCalls !== 1) throw new Error(`operational_call_default_changed:${operational.maxCalls}`);
  return { enabled: true, disabledReason: null, model, timeoutMs: PRODUCTION_TIMEOUT_MS,
    maxCalls: operational.maxCalls, maxOutputTokens: operational.maxOutputTokens };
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
    bytes: new Uint8Array(bytes), expectedSha256: sha256, implementationBuild: 'structured-truncation-2026-12-04',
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
  measured: 'stop_reason of every planned call, at the production cap each task sends',
  NO_TRUNCATION_OBSERVED: 'every planned call returned a stop reason and none was max_tokens',
  TRUNCATION_FOUND: 'at least one call stopped at max_tokens: do not push the structured-task Sonnet 5.5 default as is; owner decides (raise FORGEWING_MAX_OUTPUT_TOKENS for 5.5, hold the tasks on 4.6, or qualify another request)',
  INCOMPLETE: 'no max_tokens, but at least one planned call returned no stop reason (timeout or provider error): reported, not adequate evidence',
  notDecisive: 'task status (applied / abstained / failed) is recorded only; this is not a quality qualification',
  scope: 'three pinned documents through the deterministic shadow path; not every production document shape',
} as const;

async function buildManifest() {
  const probes = await planProbes();
  const calls = probes.filter((probe) => probe.call);
  return {
    kind: 'forgewing_structured_task_truncation_v1',
    purpose: 'measure whether the 800-token production cap truncates Sonnet 5.5 on real structured-task inputs',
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
    if (probe.call && probe.call.timeoutMs !== PRODUCTION_TIMEOUT_MS) problems.push(`timeout_not_production:${probe.id}`);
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
  const status = truncated.length > 0 ? 'TRUNCATION_FOUND' : missing.length > 0 ? 'INCOMPLETE' : 'NO_TRUNCATION_OBSERVED';
  const outputs = outcomes.map((o) => o.outputTokens).filter((value): value is number => typeof value === 'number');
  return { status, truncated, withoutStopReason: missing, maxOutputTokensObserved: outputs.length ? Math.max(...outputs) : null };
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
  // The first run is the measurement; a second one is never a retry.
  if (existsSync(RESULT)) throw new Error('result_exists_never_rerun');
  if (problems.length) throw new Error(`preflight_failed:${problems.join(',')}`);
  if (digestArg !== manifestSha256) throw new Error('manifest_digest_argument_mismatch');
  if (process.env.STRUCTURED_TRUNCATION_LIVE_RUN !== '1') throw new Error('STRUCTURED_TRUNCATION_LIVE_RUN=1 required');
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
  process.exitCode = result.verdict.status === 'NO_TRUNCATION_OBSERVED' ? 0 : 1;
}

void main();
