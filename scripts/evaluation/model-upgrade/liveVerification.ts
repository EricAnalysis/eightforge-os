/**
 * Sonnet 5.5 default-model live execution verification (2026-12-04).
 *
 * Execution verification, not a quality qualification: it proves the upgraded
 * default actually executes on the production request paths with the exact
 * requested/returned model, a complete response, usage, and a structured output
 * that passes the task's own validation. Inputs are synthetic; no customer data.
 *
 *   freeze    write the manifest (probes, caps, source digests); zero calls
 *   preflight verify the manifest against the current source; zero calls
 *   run       requires MODEL_UPGRADE_LIVE_RUN=1, ANTHROPIC_API_KEY in the process
 *             environment, and the manifest digest as an argument. Sequential,
 *             one attempt per probe, zero retries, stops on the first failure.
 *
 * Sonnet 5.5 only (the standing $2.00 / 30-attempt authorization). Opus 5.5 paid
 * calls are not authorized; Opus is verified by mocked route tests only.
 *
 * node node_modules/vite-node/vite-node.mjs --config vitest.config.ts \
 *   scripts/evaluation/model-upgrade/liveVerification.ts -- <freeze|preflight|run> [manifestSha256]
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

import { createObservedForgewingProvider } from '@/lib/forgewing/runtime/observedProviders';
import { FORGEWING_CAPABILITY_MODEL_POLICIES, resolveForgewingModel } from '@/lib/forgewing/runtime/modelConfig';
import { runForgewingRegionClassification } from '@/lib/forgewing/tasks/regionClassification';
import { askProjectWithClaude } from '@/lib/server/ai/askProject';
import type { AskProjectClaudeContext } from '@/lib/server/ai/askProjectContext';
import { resolveProjectAskModel } from '@/lib/server/ai/askModel';

const OUT_DIR = 'docs/audits/forgewing-model-upgrade-2026-12-04';
const MANIFEST = path.join(OUT_DIR, 'live-verification-manifest.json');
const RESULT = path.join(OUT_DIR, 'live-verification-result.json');
const PRICES = { 'claude-sonnet-5-5': { inputUsdPerMtok: 2, outputUsdPerMtok: 10 } } as const;
const AUTHORIZATION = { model: 'claude-sonnet-5-5', maxAttempts: 30, maxUsd: 2 } as const;

const BOUND_SOURCES = [
  'lib/forgewing/runtime/client.ts',
  'lib/forgewing/runtime/observedProviders.ts',
  'lib/forgewing/runtime/modelConfig.ts',
  'lib/forgewing/tasks/regionClassification.ts',
  'lib/server/ai/askModel.ts',
  'lib/server/ai/askProject.ts',
  'lib/server/ai/claudeSampling.ts',
] as const;

type Probe = Readonly<{ id: string; capability: string; model: string; maxInputTokens: number;
  maxOutputTokens: number; timeoutMs: number }>;

function probes(): Probe[] {
  const structured = resolveForgewingModel({}, 'structured_tasks').model;
  const ask = resolveProjectAskModel({}).model;
  return [
    // Shadow structured task at the bounded maximum timeout the operational policy allows.
    { id: 'structured-region-classification-1', capability: 'structured_tasks', model: structured,
      maxInputTokens: 3_000, maxOutputTokens: 800, timeoutMs: 8_000 },
    { id: 'structured-region-classification-2', capability: 'structured_tasks', model: structured,
      maxInputTokens: 3_000, maxOutputTokens: 800, timeoutMs: 8_000 },
    // Project Ask project_ask_v1 request contract (1,200 output tokens, budgeted options).
    { id: 'project-ask-1', capability: 'project_ask', model: ask, maxInputTokens: 4_000, maxOutputTokens: 1_200,
      timeoutMs: 45_000 },
    { id: 'project-ask-2', capability: 'project_ask', model: ask, maxInputTokens: 4_000, maxOutputTokens: 1_200,
      timeoutMs: 45_000 },
  ];
}

const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
const sourceDigests = () => Object.fromEntries(BOUND_SOURCES.map((file) =>
  [file, sha(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'))]));
const reserveUsd = (p: Probe) => {
  const price = PRICES[p.model as keyof typeof PRICES];
  if (!price) throw new Error(`unpriced_or_unauthorized_model:${p.model}`);
  return (p.maxInputTokens * price.inputUsdPerMtok + p.maxOutputTokens * price.outputUsdPerMtok) / 1_000_000;
};

function buildManifest() {
  const list = probes();
  const reservation = list.reduce((sum, p) => sum + reserveUsd(p), 0);
  return {
    kind: 'forgewing_model_upgrade_live_verification_v1',
    purpose: 'execution verification of the implemented Sonnet 5.5 default; not a quality qualification',
    authorization: AUTHORIZATION, prices: PRICES, retries: 0, sequential: true, stopOnFirstFailure: true,
    probes: list, conservativeReservationUsd: Number(reservation.toFixed(6)),
    policy: { structured: FORGEWING_CAPABILITY_MODEL_POLICIES.structured_tasks,
      recoveryV2: FORGEWING_CAPABILITY_MODEL_POLICIES.recovery_candidate_v2 },
    sources: sourceDigests(),
  };
}

function preflight(manifest: ReturnType<typeof buildManifest>): string[] {
  const problems: string[] = [];
  const current = buildManifest();
  if (JSON.stringify(current.sources) !== JSON.stringify(manifest.sources)) problems.push('source_digest_drift');
  if (JSON.stringify(current.probes) !== JSON.stringify(manifest.probes)) problems.push('probe_drift');
  if (manifest.probes.length > AUTHORIZATION.maxAttempts) problems.push('attempt_cap_exceeded');
  if (manifest.conservativeReservationUsd > AUTHORIZATION.maxUsd) problems.push('usd_cap_exceeded');
  for (const p of manifest.probes) if (p.model !== AUTHORIZATION.model) problems.push(`unauthorized_model:${p.id}`);
  return problems;
}

const box = (y0: number) => ({ coordinateSpace: 'page_normalized' as const, origin: 'top_left' as const,
  x0: 0.1, y0, x1: 0.9, y1: y0 + 0.1, rotation: 0 as const });
const SYNTHETIC_REGION = {
  organizationId: 'synthetic-org', sourceDocumentId: 'synthetic-doc', extractionSnapshotId: 'synthetic-snapshot',
  segments: [{ observationId: 'segment-1', kind: 'segment' as const, organizationId: 'synthetic-org',
    sourceDocumentId: 'synthetic-doc', sourceArtifactId: 'synthetic-artifact', extractionSnapshotId: 'synthetic-snapshot',
    pageArtifactId: 'synthetic-page', page: 1, boundingBox: box(0.1), text: 'Schedule of unit rates',
    readingOrder: 1, chainCompleteness: 'complete' as const, detectionKinds: ['ruling_lines' as const] }],
  cells: [
    { observationId: 'cell-1', kind: 'cell' as const, organizationId: 'synthetic-org', sourceDocumentId: 'synthetic-doc',
      sourceArtifactId: 'synthetic-artifact', extractionSnapshotId: 'synthetic-snapshot', pageArtifactId: 'synthetic-page',
      page: 1, boundingBox: box(0.12), text: 'Vegetative debris removal, per cubic yard', readingOrder: 2, rowStart: 0,
      rowSpan: 1, columnStart: 0, columnSpan: 1, structure: 'ordinary' as const, targetSegmentId: 'segment-1' },
    { observationId: 'cell-2', kind: 'cell' as const, organizationId: 'synthetic-org', sourceDocumentId: 'synthetic-doc',
      sourceArtifactId: 'synthetic-artifact', extractionSnapshotId: 'synthetic-snapshot', pageArtifactId: 'synthetic-page',
      page: 1, boundingBox: box(0.12), text: '$9.50', readingOrder: 3, rowStart: 0, rowSpan: 1, columnStart: 1,
      columnSpan: 1, structure: 'ordinary' as const, targetSegmentId: 'segment-1' },
  ],
};

const SYNTHETIC_ASK_CONTEXT = {
  contextSource: 'canonical_project_truth_retrieval',
  project: { id: 'synthetic-project', name: 'Synthetic verification project', code: 'SYN-1' },
  scope: { projectId: 'synthetic-project' },
  retrieval: {
    matchedLayer: 'canonical', structuredFactsSource: 'synthetic',
    facts: [{ id: 'fact-1', label: 'Contractor', value: 'Example Hauling LLC', unit: null, extractedFrom: 'contract',
      documentName: 'Synthetic contract.pdf', page: 1, confidence: 1, timestamp: '2026-12-04T00:00:00Z' }],
    validatorFindings: [{ id: 'finding-1', severity: 'high', category: 'rate', description: 'Invoice rate exceeds contract rate',
      blocksProject: true, status: 'open', documentName: 'Synthetic invoice.pdf', page: 2 }],
    decisions: [], documents: [], relationships: [],
    reviewedTruth: { source: 'human_fact_assertions', status: 'none', effective: [], held: [] },
    rawData: { validatorContext: null, totalDocumentCount: 2, processedDocumentCount: 2, openDecisionCount: 0,
      executionSummary: null },
  },
} as unknown as AskProjectClaudeContext;

type Outcome = Record<string, unknown> & { id: string; passed: boolean };

async function runProbe(p: Probe): Promise<Outcome> {
  const started = Date.now();
  if (p.capability === 'structured_tasks') {
    const observed: Record<string, unknown>[] = [];
    const provider = createObservedForgewingProvider('region_classification', (o) => { observed.push(o); });
    const result = await runForgewingRegionClassification(SYNTHETIC_REGION, {
      config: { enabled: true, model: p.model, timeoutMs: p.timeoutMs, maxCalls: 1, maxOutputTokens: p.maxOutputTokens },
      env: { FORGEWING_SHADOW_ENABLED: '1', FORGEWING_REGION_CLASSIFICATION_ENABLED: '1' },
      provider,
    });
    const o = observed[0] ?? {};
    const passed = o.returnedModel === p.model && result.status === 'applied';
    return { id: p.id, capability: p.capability, requestedModel: p.model, returnedModel: o.returnedModel ?? null,
      stopReason: o.stopReason ?? null, inputTokens: o.inputTokens ?? null, outputTokens: o.outputTokens ?? null,
      latencyMs: Math.round(Number(o.latencyMs ?? Date.now() - started)), taskStatus: result.status,
      taskReason: 'reason' in result ? result.reason : null, passed };
  }
  const answer = await askProjectWithClaude({
    question: 'What is blocking this project, and what should I check next?', context: SYNTHETIC_ASK_CONTEXT, model: p.model });
  const o = answer.observation;
  const passed = o.returnedModel === p.model && o.stopReason === 'end_turn' && answer.answer.trim().length > 0
    && Number.isSafeInteger(o.inputTokens) && Number.isSafeInteger(o.outputTokens);
  return { id: p.id, capability: p.capability, requestedModel: p.model, returnedModel: o.returnedModel,
    stopReason: o.stopReason, inputTokens: o.inputTokens, outputTokens: o.outputTokens,
    latencyMs: Math.round(o.latencyMs), answerChars: answer.answer.length, passed };
}

async function main() {
  const [mode, digestArg] = process.argv.slice(2).filter((arg) => arg !== '--');
  mkdirSync(OUT_DIR, { recursive: true });
  if (mode === 'freeze') {
    const text = `${JSON.stringify(buildManifest(), null, 2)}\n`;
    writeFileSync(MANIFEST, text);
    console.log(JSON.stringify({ wrote: MANIFEST, manifestSha256: sha(text.replace(/\r\n/g, '\n')) }));
    return;
  }
  const text = readFileSync(MANIFEST, 'utf8').replace(/\r\n/g, '\n');
  const manifest = JSON.parse(text) as ReturnType<typeof buildManifest>;
  const manifestSha256 = sha(text);
  const problems = preflight(manifest);
  if (mode === 'preflight') {
    console.log(JSON.stringify({ manifestSha256, providerCalls: 0, probes: manifest.probes.length,
      conservativeReservationUsd: manifest.conservativeReservationUsd, problems, ready: problems.length === 0 }, null, 2));
    process.exitCode = problems.length ? 1 : 0;
    return;
  }
  if (mode !== 'run') throw new Error('mode must be freeze, preflight or run');
  if (problems.length) throw new Error(`preflight_failed:${problems.join(',')}`);
  if (digestArg !== manifestSha256) throw new Error('manifest_digest_argument_mismatch');
  if (process.env.MODEL_UPGRADE_LIVE_RUN !== '1') throw new Error('MODEL_UPGRADE_LIVE_RUN=1 required');
  if (!process.env.ANTHROPIC_API_KEY?.trim()) throw new Error('ANTHROPIC_API_KEY missing from the process environment');
  if (process.env.ANTHROPIC_BASE_URL?.trim()) throw new Error('ANTHROPIC_BASE_URL must be unset for the live run');

  const outcomes: Outcome[] = [];
  let usd = 0;
  for (const p of manifest.probes) {
    let outcome: Outcome;
    try {
      outcome = await runProbe(p);
    } catch (error) {
      outcome = { id: p.id, capability: p.capability, requestedModel: p.model, passed: false,
        error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' };
    }
    const price = PRICES[p.model as keyof typeof PRICES];
    const cost = ((Number(outcome.inputTokens ?? p.maxInputTokens) * price.inputUsdPerMtok)
      + (Number(outcome.outputTokens ?? p.maxOutputTokens) * price.outputUsdPerMtok)) / 1_000_000;
    usd += cost;
    outcomes.push({ ...outcome, costUsd: Number(cost.toFixed(6)) });
    console.log(JSON.stringify(outcomes.at(-1)));
    if (!outcome.passed) break;
  }
  const result = { manifestSha256, executedAt: new Date().toISOString(), attempts: outcomes.length,
    costUsd: Number(usd.toFixed(6)), passed: outcomes.length === manifest.probes.length && outcomes.every((o) => o.passed),
    outcomes };
  writeFileSync(RESULT, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify({ wrote: RESULT, attempts: result.attempts, costUsd: result.costUsd, passed: result.passed }));
  process.exitCode = result.passed ? 0 : 1;
}

void main();
