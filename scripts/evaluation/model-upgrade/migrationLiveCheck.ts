/**
 * ForgeWing model migration live check (2026-12-04).
 *
 * Two separate runs from one harness, one per active model:
 *   --model claude-sonnet-5-5   (the default; no pin, the production default path)
 *   --model claude-opus-5-5     (the alternative; selected the way production selects it)
 * Each run has its own manifest, call cap, spend cap, live flag and result file.
 * Either can run, pass or fail on its own.
 *
 * Execution verification of the migrated request shapes, not a quality
 * qualification. Two parts per run:
 *
 *  A. Capability probes. Synthetic inputs (no customer data) through each
 *     capability's production entry point: Project Ask, Operator Guidance,
 *     Case Investigation (the real runner, injected context), the Extraction
 *     Investigator (the route's own request builder), Value Reading (the
 *     production adapter, a synthetic one-line image) and Recovery V2 (the
 *     production task, synthetic Phase 17 candidates). A probe executes when
 *     the provider accepted the request and returned a complete answer: the
 *     requested model, stop reason end_turn, usage, and output that parses.
 *     Each capability's own validator verdict is recorded and decides nothing.
 *
 *  B. Real-input structured cohort. The v2 cohort (three pinned corpus
 *     documents, 11 planned calls, same builders and request-digest rules) on
 *     the migrated source, with the v2 decision rule at the registry
 *     allowance: ALLOWANCE_ADEQUATE / TRUNCATION_FOUND / TIMEOUT_RISK /
 *     INCOMPLETE.
 *
 * Calls that would otherwise abort on a production timeout use a 30 s client
 * wait instead (never part of the request body) and their latency is graded
 * against the production timeout separately, so a slow call still reports
 * its stop reason and tokens.
 *
 * Stored: stop reason, tokens, latency, identity, statuses. No document
 * text and no model output.
 *
 *   freeze    write this model's manifest; zero calls; ANTHROPIC_API_KEY unset
 *   preflight verify the manifest against the current source; zero calls
 *   run       requires the model's live flag, ANTHROPIC_API_KEY, and the
 *             manifest digest. Sequential, zero retries, never rerun.
 *
 * node node_modules/vite-node/vite-node.mjs --config vitest.config.ts \
 *   scripts/evaluation/model-upgrade/migrationLiveCheck.ts -- <freeze|preflight|run> --model <id> [manifestSha256]
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { parseRatePageRanges } from '@/lib/contracts/parseRatePageRanges';
import { investigationExistingValue, verifyDocumentInvestigation, type InvestigationScope } from '@/lib/documentInvestigation';
import { syntheticPhase17Candidates } from '@/lib/evaluation/forgewing/phase17/__fixtures__/phase17SyntheticCohort';
import { runGenericShadowFromBytes, TDOT_PHASE1_FIXED_TIME } from '@/lib/evaluation/tdotPhase1Harness';
import { hashCanonical } from '@/lib/extraction/domain/hash';
import type { Step3InterpretationBridgeInput } from '@/lib/extraction/domain/step3InterpretationBridge';
import type { GridCellArtifact } from '@/lib/extraction/domain/types';
import {
  forgewingColumnMappingInput,
  forgewingInput,
  forgewingObservationArbitrationInput,
  forgewingTableContinuationInput,
} from '@/lib/extraction/persistence/complianceShadow';
import { buildCaseInvestigationMessagesRequest, createClaudeCaseInvestigationProvider }
  from '@/lib/forgewing/runtime/caseInvestigationClient';
import {
  createObservedRecoveryCandidateV2EvaluationProvider,
  type ForgewingProvider,
  type ForgewingProviderObservation,
  type ForgewingProviderRequest,
} from '@/lib/forgewing/runtime/client';
import {
  FORGEWING_CAPABILITY_MODEL_POLICIES,
  getForgewingRuntimeConfig,
  resolveForgewingModel,
  type ForgewingRuntimeConfig,
} from '@/lib/forgewing/runtime/modelConfig';
import { createObservedForgewingProvider, type ObservedProviderTask } from '@/lib/forgewing/runtime/observedProviders';
import {
  buildValueReadingProviderRequest,
  createValueReadingProvider,
  valueReadingProviderModel,
} from '@/lib/forgewing/runtime/valueReadingProviderClient';
import { loadValueReadingPrompt } from '@/lib/forgewing/runtime/valueReadingClient';
import { runForgewingColumnMapping } from '@/lib/forgewing/tasks/columnMapping';
import { runForgewingObservationArbitration } from '@/lib/forgewing/tasks/observationArbitration';
import { runForgewingPricingInterpretation } from '@/lib/forgewing/tasks/pricingInterpretation';
import { runRecoveryCandidateV2Recommendation } from '@/lib/forgewing/tasks/recoveryCandidateV2';
import { runForgewingRegionClassification } from '@/lib/forgewing/tasks/regionClassification';
import { runForgewingTableContinuation } from '@/lib/forgewing/tasks/tableContinuation';
import { getClaudeClient } from '@/lib/server/ai/claudeClient';
import { CLAUDE_REQUEST_OPTIONS } from '@/lib/server/ai/claudeRequestOptions';
import { resolveOperatorGuidanceModel, resolveProjectAskModel } from '@/lib/server/ai/askModel';
import {
  askOperatorGuidanceWithClaude,
  askProjectWithClaude,
  OPERATOR_GUIDANCE_MAX_OUTPUT_TOKENS,
} from '@/lib/server/ai/askProject';
import type { AskProjectClaudeContext } from '@/lib/server/ai/askProjectContext';
import {
  FORGEWING_ACTIVE_MODELS,
  FORGEWING_DEFAULT_MODEL_ID,
  forgewingModelProfile,
  forgewingOutputTokens,
} from '@/lib/server/ai/forgewingModelRegistry';
import {
  CASE_INVESTIGATION_SYSTEM_PROMPT,
  runProviderCaseInvestigation,
} from '@/lib/server/caseInvestigationRunner';
import {
  buildDocumentInvestigationRequestBody,
  DOCUMENT_INVESTIGATION_CONTRACT_VERSION,
  DOCUMENT_INVESTIGATION_MAX_OUTPUT_TOKENS,
} from '@/lib/server/documentInvestigationRequest';
import { parseValueReadingOutput } from '@/lib/server/valueReadingEngine';
import { VALUE_READING_EXECUTION, type ValueReadingProviderRequest } from '@/lib/valueReadingContract';
import { prepareForgewingPricingCorpus } from '@/scripts/evaluation/runForgewingPricingCorpus';

const OUT_DIR = 'docs/audits/forgewing-model-migration-2026-12-04';
const PINS_FILE = 'scripts/evaluation/docker/pinned-corpus.pins.json';
const DEFAULT_CORPUS_DIR = 'C:/Dev/eightforge-evidence/structured-truncation-corpus-20261204';

/**
 * One entry per run. The caps bound that run alone; each is about 1.4x its
 * conservative reservation, so a run can never spend past its own cap.
 */
const RUNS = {
  'claude-sonnet-5-5': { slug: 'sonnet-5-5', liveFlag: 'MIGRATION_LIVE_CHECK_SONNET_55', maxAttempts: 20, maxUsd: 1.25 },
  'claude-opus-5-5': { slug: 'opus-5-5', liveFlag: 'MIGRATION_LIVE_CHECK_OPUS_55', maxAttempts: 20, maxUsd: 2.5 },
} as const;
type RunModel = keyof typeof RUNS;

/** Client-side wait for slow calls; never part of a request body. */
const MEASUREMENT_TIMEOUT_MS = 30_000;
/** Conservative input estimate for cohort and Recovery V2 requests: JSON chars / 2 plus prompt and schema. */
const PROMPT_ALLOWANCE_TOKENS = 6_000;

/** Operator environment that would move a capability off the run's model or change its request; refused. */
const REFUSED_ENVIRONMENT = [
  'FORGEWING_MODEL', 'FORGEWING_PROJECT_ASK_MODEL', 'FORGEWING_RECOVERY_V2_MODEL', 'FORGEWING_CASE_INVESTIGATION_MODEL',
  'FORGEWING_TIMEOUT_MS', 'FORGEWING_MAX_OUTPUT_TOKENS', 'FORGEWING_SUSPENDED_MODELS', 'ANTHROPIC_MODEL',
  'ANTHROPIC_BASE_URL', 'OPENAI_API_KEY', 'UNSTRUCTURED_API_KEY',
] as const;

const BOUND_SOURCES = [
  'lib/server/ai/forgewingModelRegistry.ts',
  'lib/server/ai/claudeSampling.ts',
  'lib/server/ai/claudeResponseCompleteness.ts',
  'lib/server/ai/claudeRequestOptions.ts',
  'lib/server/ai/askModel.ts',
  'lib/server/ai/askProject.ts',
  'lib/server/ai/forgewingModelAvailability.ts',
  'lib/forgewing/runtime/client.ts',
  'lib/forgewing/runtime/observedProviders.ts',
  'lib/forgewing/runtime/modelConfig.ts',
  'lib/forgewing/runtime/modelLimits.ts',
  'lib/forgewing/runtime/modelGates.ts',
  'lib/forgewing/runtime/structuredOutput.ts',
  'lib/forgewing/runtime/caseInvestigationClient.ts',
  'lib/forgewing/runtime/valueReadingClient.ts',
  'lib/forgewing/runtime/valueReadingProviderClient.ts',
  'lib/forgewing/prompts/valueReading.md',
  'lib/forgewing/prompts/recoveryCandidateV2.md',
  'lib/forgewing/tasks/recoveryCandidateV2.ts',
  'lib/forgewing/tasks/regionClassification.ts',
  'lib/forgewing/tasks/tableContinuation.ts',
  'lib/forgewing/tasks/columnMapping.ts',
  'lib/forgewing/tasks/observationArbitration.ts',
  'lib/forgewing/tasks/pricingInterpretation.ts',
  'lib/server/caseInvestigationRunner.ts',
  'lib/server/documentInvestigationRequest.ts',
  'lib/documentInvestigation.ts',
  'lib/server/valueReadingEngine.ts',
  'lib/valueReadingContract.ts',
  'lib/extraction/persistence/complianceShadow.ts',
  'lib/extraction/recovery/recoveryOperationalPolicy.ts',
  'scripts/evaluation/runForgewingPricingCorpus.ts',
  'scripts/evaluation/model-upgrade/migrationLiveCheck.ts',
] as const;

const sha = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex');
const lf = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const sourceDigests = () => Object.fromEntries(BOUND_SOURCES.map((file) => [file, sha(lf(file))]));
const manifestPath = (model: RunModel) => path.join(OUT_DIR, `live-check-${RUNS[model].slug}-manifest.json`);
const resultPath = (model: RunModel) => path.join(OUT_DIR, `live-check-${RUNS[model].slug}-result.json`);

function price(model: RunModel) {
  const profile = forgewingModelProfile(model);
  if (!profile || profile.role === 'retired') throw new Error(`unregistered_or_retired_model:${model}`);
  return profile.pricing;
}

/**
 * Selects the run's model the way production does. Sonnet 5.5 is the
 * default: no pin, every resolver's default path. Opus 5.5 is pinned with
 * each capability's own production pin variable (from the policy table:
 * FORGEWING_MODEL, FORGEWING_RECOVERY_V2_MODEL, FORGEWING_CASE_INVESTIGATION_MODEL),
 * in this process only, and is the operator's explicit selection for Ask and
 * Operator Guidance.
 */
function selectModel(model: RunModel) {
  for (const name of REFUSED_ENVIRONMENT) {
    if (process.env[name]?.trim()) throw new Error(`refused_environment:${name} must be unset`);
  }
  if (!FORGEWING_ACTIVE_MODELS.includes(model)) throw new Error(`model_not_active:${model}`);
  if (model === FORGEWING_DEFAULT_MODEL_ID) return;
  for (const policy of Object.values(FORGEWING_CAPABILITY_MODEL_POLICIES)) process.env[policy.pinEnv] = model;
}

/** The pin variables the run set in this process (none for the default model). */
const pinsFor = (model: RunModel) => model === FORGEWING_DEFAULT_MODEL_ID ? []
  : [...new Set(Object.values(FORGEWING_CAPABILITY_MODEL_POLICIES).map((policy) => policy.pinEnv))].sort();

type Resolved = Readonly<{
  structured: ForgewingRuntimeConfig; recovery: ForgewingRuntimeConfig;
  askRequested: string | undefined; caseInvestigation: string; extractionInvestigation: string; valueReading: string;
}>;

/** Every capability's model from its production resolver, asserted to be the run's model. */
function resolveAll(model: RunModel): Resolved {
  const requested = model === FORGEWING_DEFAULT_MODEL_ID ? undefined : model;
  const ask = resolveProjectAskModel(process.env, requested);
  const guidance = resolveOperatorGuidanceModel(process.env, requested);
  const caseInvestigation = resolveForgewingModel(process.env, 'case_investigation');
  const extraction = resolveForgewingModel(process.env, 'extraction_investigation');
  const structured = getForgewingRuntimeConfig('structured_tasks');
  const recovery = getForgewingRuntimeConfig('recovery_candidate_v2');
  const valueReading = valueReadingProviderModel(process.env);
  const checks: [string, string, boolean][] = [
    ['project_ask', ask.model, ask.qualified], ['operator_guidance', guidance.model, guidance.qualified],
    ['case_investigation', caseInvestigation.model, caseInvestigation.qualified],
    ['extraction_investigation', extraction.model, extraction.qualified],
    ['structured_tasks', structured.model, true], ['recovery_candidate_v2', recovery.model, true],
    ['value_reading', valueReading, true],
  ];
  for (const [capability, resolved, qualified] of checks) {
    if (resolved !== model || !qualified) throw new Error(`capability_not_on_run_model:${capability}:${resolved}:${qualified}`);
  }
  // Each capability runs on its own registry limits: the six shadow structured
  // tasks on the structured-task allowance and timeout, Recovery V2 on its own.
  const profile = forgewingModelProfile(model)!;
  const expected = [
    ['structured_tasks', structured, forgewingOutputTokens(model, 'structuredTask', 0), profile.timeouts.structuredTaskMs],
    ['recovery_candidate_v2', recovery, forgewingOutputTokens(model, 'recoveryCandidateV2', 0),
      profile.timeouts.recoveryCandidateV2Ms],
  ] as const;
  for (const [name, config, allowance, timeout] of expected) {
    if (config.maxOutputTokens !== allowance) throw new Error(`${name}_allowance_not_registry:${config.maxOutputTokens}`);
    if (config.timeoutMs !== timeout) throw new Error(`${name}_timeout_not_registry:${config.timeoutMs}`);
    if (config.maxCalls !== 1) throw new Error(`${name}_call_budget_not_1:${config.maxCalls}`);
  }
  // `enabled` is set because the check runs the tasks directly; the client waits longer than production.
  const measured = (config: ForgewingRuntimeConfig): ForgewingRuntimeConfig => ({ ...config, enabled: true,
    disabledReason: null, timeoutMs: MEASUREMENT_TIMEOUT_MS });
  return { structured: measured(structured), recovery: measured(recovery), askRequested: requested,
    caseInvestigation: caseInvestigation.model, extractionInvestigation: extraction.model, valueReading };
}

// ---------------------------------------------------------------------------
// Part A: synthetic capability probes
// ---------------------------------------------------------------------------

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
const ASK_QUESTION = 'What is blocking this project, and what should I check next?';
const GUIDANCE = { intent: 'next_step', allowedNextSteps: ['open_document', 'open_in_validator'] } as const;

const CASE_FINDING_ACTIONS = [{ kind: 'resolve_execution_item' }, { kind: 'open_document' },
  { kind: 'open_linked_documents' }, { kind: 'open_in_validator' }];
const caseContext = async () => ({
  status: 'ok' as const,
  resolutionCase: { caseId: 'finding:synthetic-1', kind: 'validator_finding', actions: CASE_FINDING_ACTIONS } as never,
  context: { caseId: 'finding:synthetic-1', caseKind: 'validator_finding', purpose: 'provider_investigation', omissions: [],
    transmittedDigest: 'synthetic-transmitted', readDigest: 'synthetic-read',
    slices: [{ kind: 'validator_findings', contentClass: 'text_excerpts', transmitted: true,
      provenance: { source: 'project_validation_findings', documentId: 'synthetic-doc', physicalPageNumber: 1,
        recordIds: ['check-1'] },
      payload: [{ id: 'check-1', ruleId: 'INVOICE_RATE_MATCHES_CONTRACT', severity: 'critical',
        summary: 'Invoice line rate 9.75 per cubic yard; contract rate 9.50 per cubic yard' }] }] } as never,
});
const caseProviderRequest = {
  system: CASE_INVESTIGATION_SYSTEM_PROMPT,
  context: [{ kind: 'validator_findings',
    provenance: { source: 'project_validation_findings', documentId: 'synthetic-doc', physicalPageNumber: 1, recordIds: ['check-1'] },
    payload: [{ id: 'check-1', ruleId: 'INVOICE_RATE_MATCHES_CONTRACT', severity: 'critical',
      summary: 'Invoice line rate 9.75 per cubic yard; contract rate 9.50 per cubic yard' }],
    cite: { A: 'check-1' } }],
  offeredActionKinds: ['open_document', 'open_linked_documents'],
};

const INVESTIGATION_SCOPE: InvestigationScope = {
  projectId: 'synthetic-project', documentId: 'synthetic-doc', sourceSha256: 'a'.repeat(64),
  sourceArtifactId: 'synthetic-artifact', sourceIsCurrent: true, fieldKey: 'contract_effective_date', valueType: 'date',
  machineValue: null, effectiveCorrection: null,
  pages: [{ pageNumber: 1, text: 'Debris Removal Agreement. Effective Date: March 1, 2026. Term: twelve months.',
    sourceMethod: 'pdf_text' }] as never,
};
const INVESTIGATION_CONTEXT = {
  contractVersion: DOCUMENT_INVESTIGATION_CONTRACT_VERSION, projectId: INVESTIGATION_SCOPE.projectId,
  documentId: INVESTIGATION_SCOPE.documentId, fieldKey: INVESTIGATION_SCOPE.fieldKey,
  sourceSha256: INVESTIGATION_SCOPE.sourceSha256, sourceArtifactId: INVESTIGATION_SCOPE.sourceArtifactId,
  valueType: INVESTIGATION_SCOPE.valueType, machineValue: null, machineEvidenceVerdict: null, machineWithholdingReason: null,
  effectiveCorrection: null, existingValue: investigationExistingValue(INVESTIGATION_SCOPE), heldCorrectionReasons: [],
  diagnostics: [], coverage: { suppliedPages: [1], totalPages: 1, limited: false }, pages: INVESTIGATION_SCOPE.pages,
};

/** A synthetic one-line priced row, drawn with the canvas library the production crop renderer uses. */
async function syntheticPricedLine(): Promise<Uint8Array> {
  const { createCanvas } = await import('@napi-rs/canvas');
  const canvas = createCanvas(1400, 90);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, 1400, 90);
  context.fillStyle = '#000000';
  context.font = '36px sans-serif';
  context.fillText('3   Vegetative debris removal and haul   CY   $9.50', 20, 58);
  return new Uint8Array(canvas.toBuffer('image/png'));
}

function valueReadingRequest(model: string, bytes: Uint8Array): ValueReadingProviderRequest {
  return {
    requestDigestSha256: sha(`migration-live-check:value-reading:${model}:${sha(bytes)}`),
    renderDigestSha256: sha(bytes), model,
    timeoutMs: MEASUREMENT_TIMEOUT_MS,
    // What the engine sends this model (registry image-reading allowance).
    maxOutputTokens: forgewingOutputTokens(model, 'imageReading', VALUE_READING_EXECUTION.maxOutputTokens),
    promptTemplateId: VALUE_READING_EXECUTION.promptTemplateId,
    promptTemplateVersion: VALUE_READING_EXECUTION.promptTemplateVersion,
    outputSchemaVersion: VALUE_READING_EXECUTION.outputSchemaVersion,
    image: { mediaType: 'image/png', bytes }, textExcerpts: null,
  };
}

const PROBES = ['project_ask', 'operator_guidance', 'case_investigation', 'extraction_investigation', 'value_reading',
  'recovery_candidate_v2'] as const;
type ProbeId = (typeof PROBES)[number];

type PlannedProbe = Readonly<{
  id: ProbeId; model: string; maxOutputTokens: number; productionTimeoutMs: number;
  /** sha256 of the exact request body, where the probe can build it before sending; else null (source-bound). */
  requestSha256: string | null; reservedInputTokens: number;
}>;

/** Builds each probe's request without sending anything. */
async function planProbes(model: RunModel, resolved: Resolved): Promise<PlannedProbe[]> {
  const image = await syntheticPricedLine();
  const valueReading = buildValueReadingProviderRequest(valueReadingRequest(resolved.valueReading, image), loadValueReadingPrompt());
  const caseRequest = buildCaseInvestigationMessagesRequest(resolved.caseInvestigation, caseProviderRequest);
  const investigation = buildDocumentInvestigationRequestBody(resolved.extractionInvestigation, INVESTIGATION_CONTEXT);
  const recovery = await captureRecoveryRequest(resolved.recovery);
  return [
    { id: 'project_ask', model, maxOutputTokens: 1_200, productionTimeoutMs: CLAUDE_REQUEST_OPTIONS.budgeted.timeout,
      requestSha256: null, reservedInputTokens: 4_000 },
    { id: 'operator_guidance', model, maxOutputTokens: OPERATOR_GUIDANCE_MAX_OUTPUT_TOKENS,
      productionTimeoutMs: CLAUDE_REQUEST_OPTIONS.budgeted.timeout, requestSha256: null, reservedInputTokens: 4_000 },
    { id: 'case_investigation', model, maxOutputTokens: caseRequest.body.max_tokens,
      productionTimeoutMs: caseRequest.options.timeout, requestSha256: sha(JSON.stringify(caseRequest.body)),
      reservedInputTokens: 3_000 },
    { id: 'extraction_investigation', model, maxOutputTokens: DOCUMENT_INVESTIGATION_MAX_OUTPUT_TOKENS,
      productionTimeoutMs: CLAUDE_REQUEST_OPTIONS.budgeted.timeout, requestSha256: sha(JSON.stringify(investigation)),
      reservedInputTokens: 3_500 },
    { id: 'value_reading', model, maxOutputTokens: valueReading.body.max_tokens,
      productionTimeoutMs: VALUE_READING_EXECUTION.timeoutMs, requestSha256: sha(JSON.stringify(valueReading.body)),
      reservedInputTokens: 4_000 },
    { id: 'recovery_candidate_v2', model, maxOutputTokens: recovery.maxOutputTokens,
      productionTimeoutMs: forgewingModelProfile(model)!.timeouts.recoveryCandidateV2Ms,
      requestSha256: hashCanonical({ task: 'recovery_candidate_v2', request: recovery }),
      reservedInputTokens: Math.ceil(recovery.inputJson.length / 2) + PROMPT_ALLOWANCE_TOKENS },
  ];
}

/**
 * Recovery V2 runs in production only when the master and Recovery V2 switches
 * are both on (then at its `controlled` code ceilings, with human review). The
 * check runs the production task with those two switches set in this process
 * only; nothing is activated anywhere else. Its request uses Recovery V2's own
 * registry shape and limits (bound through client.ts and the task source).
 */
const RECOVERY_PROBE_ENV = { FORGEWING_SHADOW_ENABLED: '1', FORGEWING_EXTRACTION_RECOVERY_V2_ENABLED: '1' } as const;
const recoveryInput = () => ({ organizationId: 'synthetic-org', extractionSnapshotId: 'synthetic-snapshot',
  candidates: syntheticPhase17Candidates().slice(0, 2) });

async function captureRecoveryRequest(config: ForgewingRuntimeConfig): Promise<ForgewingProviderRequest> {
  const captured: ForgewingProviderRequest[] = [];
  const result = await runRecoveryCandidateV2Recommendation(recoveryInput(), { config, env: RECOVERY_PROBE_ENV,
    provider: async (request) => { captured.push(request); throw new Error('capture_only_no_call'); } });
  if (captured.length !== 1) throw new Error(`recovery_request_not_built:${result.status}`);
  return captured[0]!;
}

type Metadata = { returnedModel: string | null; stopReason: string | null; inputTokens: number | null;
  outputTokens: number | null; latencyMs: number };
type Guard = (body: unknown) => void;

/** Wraps the shared client: refuses a request whose body is not the planned one, and records the response. */
function recordingClient(guard: Guard, sink: Metadata[]) {
  return () => ({ messages: { async create(body: unknown, options: unknown) {
    guard(body);
    const started = performance.now();
    const message = await getClaudeClient().messages.create(body as never, options as never) as unknown as {
      model?: string; stop_reason?: string | null; usage?: { input_tokens?: number; output_tokens?: number };
      content: ReadonlyArray<{ type: string; text?: string }> };
    sink.push({ returnedModel: message.model ?? null, stopReason: message.stop_reason ?? null,
      inputTokens: message.usage?.input_tokens ?? null, outputTokens: message.usage?.output_tokens ?? null,
      latencyMs: performance.now() - started });
    return message;
  } } }) as never;
}

const fromObservation = (o: ForgewingProviderObservation | undefined): Metadata | undefined => o && {
  returnedModel: o.returnedModel, stopReason: o.stopReason, inputTokens: o.inputTokens, outputTokens: o.outputTokens,
  latencyMs: o.latencyMs };

type ProbeRun = Readonly<{ metadata: Metadata | undefined; outputParses: boolean; capabilityStatus: string;
  capabilityAccepted: boolean; outputChars: number | null }>;

const parsesAsJson = (raw: string) => { try { JSON.parse(raw); return true; } catch { return false; } };

async function runProbe(probe: PlannedProbe, resolved: Resolved, invoke: () => void): Promise<ProbeRun> {
  const guard: Guard = (body) => {
    if (probe.requestSha256 !== null && sha(JSON.stringify(body)) !== probe.requestSha256) throw new Error('request_digest_mismatch');
    invoke();
  };
  const sink: Metadata[] = [];
  switch (probe.id) {
    case 'project_ask': {
      invoke();
      const answer = await askProjectWithClaude({ question: ASK_QUESTION, context: SYNTHETIC_ASK_CONTEXT, model: probe.model });
      const ok = answer.answer.trim().length > 0;
      return { metadata: answer.observation, outputParses: ok, capabilityStatus: ok ? 'answered' : 'empty',
        capabilityAccepted: ok, outputChars: answer.answer.length };
    }
    case 'operator_guidance': {
      invoke();
      const answered = await askOperatorGuidanceWithClaude({ question: ASK_QUESTION, intent: GUIDANCE.intent,
        allowedNextSteps: GUIDANCE.allowedNextSteps, context: SYNTHETIC_ASK_CONTEXT, model: probe.model });
      const parses = parsesAsJson(answered.raw);
      return { metadata: answered.observation, outputParses: parses,
        capabilityStatus: answered.truncated ? 'truncated' : answered.refused ? 'refused' : parses ? 'parsed' : 'invalid_json',
        capabilityAccepted: parses && !answered.truncated && !answered.refused, outputChars: answered.raw.length };
    }
    case 'case_investigation': {
      const provider = createClaudeCaseInvestigationProvider({ model: resolved.caseInvestigation,
        client: recordingClient(guard, sink) });
      const result = await runProviderCaseInvestigation(
        { organizationId: 'synthetic-org', projectId: 'synthetic-project', caseId: 'finding:synthetic-1', requestedBy: 'synthetic' },
        { readContext: caseContext as never, provider,
          resolveEligibility: (async () => ({ eligible: true, entitlementEventId: 'synthetic', dataPolicyEventIds: ['synthetic'],
            dailyCap: 1 })) as never,
          reserve: (async () => ({ status: 'reserved', reservationId: 'synthetic', usedInWindow: 1 })) as never });
      // output_invalid means the answer parsed but the runner's own rules refused it (recorded, not decisive).
      return { metadata: sink[0], outputParses: result.status === 'proposed' || result.status === 'output_invalid',
        capabilityStatus: result.status, capabilityAccepted: result.status === 'proposed', outputChars: null };
    }
    case 'extraction_investigation': {
      const body = buildDocumentInvestigationRequestBody(resolved.extractionInvestigation, INVESTIGATION_CONTEXT);
      const client = recordingClient(guard, sink) as () => { messages: { create(b: unknown, o: unknown): Promise<{
        stop_reason?: string | null; content: ReadonlyArray<{ type: string; text?: string }> }> } };
      const message = await client().messages.create(body, { ...CLAUDE_REQUEST_OPTIONS.budgeted, timeout: MEASUREMENT_TIMEOUT_MS });
      const raw = message.content.filter((entry) => entry.type === 'text').map((entry) => entry.text ?? '').join('\n');
      const parses = message.stop_reason === 'end_turn' && parsesAsJson(raw);
      const verified = parses ? verifyDocumentInvestigation(JSON.parse(raw), INVESTIGATION_SCOPE) : null;
      return { metadata: sink[0], outputParses: parses,
        capabilityStatus: verified === null ? 'not_parsed' : verified.ok ? 'verified' : `refused:${verified.reason}`,
        capabilityAccepted: verified?.ok === true, outputChars: raw.length };
    }
    case 'value_reading': {
      const image = await syntheticPricedLine();
      const provider = createValueReadingProvider({ model: resolved.valueReading, client: recordingClient(guard, sink) });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), MEASUREMENT_TIMEOUT_MS);
      try {
        const raw = await provider.read(valueReadingRequest(resolved.valueReading, image), controller.signal);
        const parsed = parseValueReadingOutput(raw);
        return { metadata: sink[0], outputParses: parsesAsJson(raw),
          capabilityStatus: parsed.ok ? `reading:${parsed.reading.kind}` : `refused:${parsed.reason}`,
          capabilityAccepted: parsed.ok, outputChars: raw.length };
      } finally {
        clearTimeout(timer);
      }
    }
    case 'recovery_candidate_v2': {
      const observations: ForgewingProviderObservation[] = [];
      const observed = createObservedRecoveryCandidateV2EvaluationProvider((o) => { observations.push(o); });
      const provider: ForgewingProvider = async (request) => {
        if (hashCanonical({ task: 'recovery_candidate_v2', request }) !== probe.requestSha256) {
          throw new Error('request_digest_mismatch');
        }
        invoke();
        return observed(request);
      };
      const result = await runRecoveryCandidateV2Recommendation(recoveryInput(),
        { config: resolved.recovery, env: RECOVERY_PROBE_ENV, provider });
      return { metadata: fromObservation(observations[0]),
        outputParses: result.status === 'requires_human_review' || result.status === 'evidence_binding_failed',
        capabilityStatus: 'reason' in result ? `${result.status}:${result.reason}` : result.status,
        capabilityAccepted: result.status === 'requires_human_review', outputChars: null };
    }
  }
}

// ---------------------------------------------------------------------------
// Part B: real-input structured cohort (the v2 cohort on the migrated source)
// ---------------------------------------------------------------------------

const DOCUMENTS = [
  { label: 'Golden', file: 'golden.pdf', ratePages: '8-11' },
  { label: 'Hillsdale', file: 'hillsdale.pdf', ratePages: '1-3' },
  { label: 'DN', file: 'dn.pdf', ratePages: '106-107' },
] as const;
const TASKS = [
  'region_classification', 'table_continuation', 'column_mapping', 'observation_arbitration', 'pricing_interpretation',
] as const satisfies readonly ObservedProviderTask[];
type Task = (typeof TASKS)[number];

type Pin = Readonly<{ label: string; file: string; sha256: string }>;
function corpus(): { dir: string; pins: Pin[] } {
  const dir = process.env.STRUCTURED_TRUNCATION_CORPUS_DIR?.trim() || DEFAULT_CORPUS_DIR;
  return { dir, pins: (JSON.parse(lf(PINS_FILE)) as { documents: Pin[] }).documents };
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

async function documentPlan(document: (typeof DOCUMENTS)[number], config: ForgewingRuntimeConfig): Promise<DocumentPlan> {
  const { bytes, sha256, filePath } = readPinned(document.label);
  const run = await runGenericShadowFromBytes({
    bytes: new Uint8Array(bytes), expectedSha256: sha256, implementationBuild: 'migration-live-check-2026-12-04',
  });
  const graph = run.graph;
  const bridgeInput: Step3InterpretationBridgeInput = {
    extraction_snapshot_id: graph.snapshot.id, chains: graph.tableChains, continuation_links: graph.continuationLinks,
    segments: graph.tableSegments,
    cells: graph.fragments.filter((fragment): fragment is GridCellArtifact => fragment.kind === 'cell'),
    region_candidates: graph.regionCandidates, arbitration_decisions: graph.arbitrationDecisions,
    verified_field_handles: graph.verifiedFieldHandles, published_at: TDOT_PHASE1_FIXED_TIME,
  };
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
    label: document.label, sourceSha256: sha256,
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

/** As v2: exact, except pricing's run-scoped extractionSnapshotId (new on every run, as in production). */
const RUN_SCOPED_SNAPSHOT = '<run-scoped-extraction-snapshot-id>';
function cohortRequestDigest(task: Task, request: ForgewingProviderRequest): string {
  if (task !== 'pricing_interpretation') return hashCanonical({ task, request });
  const input = JSON.parse(request.inputJson) as { run?: { extractionSnapshotId?: unknown } };
  if (typeof input.run?.extractionSnapshotId !== 'string') throw new Error('pricing_request_without_run_snapshot');
  const normalized = { ...input, run: { ...input.run, extractionSnapshotId: RUN_SCOPED_SNAPSHOT } };
  return hashCanonical({ task, request: { ...request, inputJson: null }, normalizedInput: normalized });
}

type PlannedCohortCall = Readonly<{
  id: string; document: string; task: Task; sourceSha256: string;
  call: null | Readonly<{ requestSha256: string; model: string; maxOutputTokens: number; timeoutMs: number;
    inputJsonChars: number; reservedInputTokens: number }>;
  offlineStatus: string; offlineReason: string | null;
}>;

async function planCohort(config: ForgewingRuntimeConfig): Promise<{ plans: DocumentPlan[]; calls: PlannedCohortCall[] }> {
  const plans: DocumentPlan[] = [];
  const calls: PlannedCohortCall[] = [];
  for (const document of DOCUMENTS) {
    const plan = await documentPlan(document, config);
    plans.push(plan);
    for (const task of TASKS) {
      const id = `${document.label}:${task}`;
      const runTask = plan.tasks[task];
      if (!runTask) {
        calls.push({ id, document: document.label, task, sourceSha256: plan.sourceSha256, call: null, offlineStatus: 'no_input',
          offlineReason: task === 'pricing_interpretation' ? 'no_eligible_candidate' : 'column_input_null' });
        continue;
      }
      const captured: ForgewingProviderRequest[] = [];
      const result = await runTask(async (request) => { captured.push(request); throw new Error('capture_only_no_call'); });
      if (captured.length > 1) throw new Error(`more_than_one_request:${id}`);
      const request = captured[0];
      calls.push({ id, document: document.label, task, sourceSha256: plan.sourceSha256,
        call: request ? { requestSha256: cohortRequestDigest(task, request), model: request.model,
          maxOutputTokens: request.maxOutputTokens, timeoutMs: request.timeoutMs, inputJsonChars: request.inputJson.length,
          reservedInputTokens: Math.ceil(request.inputJson.length / 2) + PROMPT_ALLOWANCE_TOKENS } : null,
        offlineStatus: result.status, offlineReason: result.reason ?? null });
    }
  }
  return { plans, calls };
}

// ---------------------------------------------------------------------------
// Manifest, preflight, run
// ---------------------------------------------------------------------------

const DECISION_RULE = {
  measured: 'per run (one model): Part A capability probes on synthetic inputs, Part B the v2 real-input structured cohort',
  partA: {
    executes: 'the provider accepted the production request and returned a complete answer: returned model equals the run model, stop reason end_turn, input and output token counts present, output parses',
    ALL_EXECUTE: 'every probe executes within its production timeout',
    TIMEOUT_RISK: 'every probe executes, at least one slower than its production timeout',
    EXECUTION_FAILED: 'at least one probe did not execute (rejected request, error, truncation, refusal, wrong model, unparseable output)',
    notDecisive: "each capability's own validator verdict (capabilityAccepted) is recorded only; this is not a quality qualification",
  },
  partB: {
    ALLOWANCE_ADEQUATE: 'every planned call returned a stop reason, none max_tokens, every latency within the production 8000 ms',
    TRUNCATION_FOUND: 'at least one call stopped at max_tokens at the registry allowance',
    TIMEOUT_RISK: 'no max_tokens, at least one call slower than 8000 ms',
    INCOMPLETE: 'no max_tokens, at least one planned call without a stop reason',
  },
  overall: {
    MIGRATION_EXECUTES: 'Part A ALL_EXECUTE and Part B ALLOWANCE_ADEQUATE',
    GAPS_FOUND: 'anything else; each part reports which probes or calls',
  },
  scope: 'synthetic probes plus three pinned documents; not every production input shape, not Workflow Assessment or Engineering Planning',
} as const;

async function buildManifest(model: RunModel) {
  selectModel(model);
  const resolved = resolveAll(model);
  const probes = await planProbes(model, resolved);
  const { calls } = await planCohort(resolved.structured);
  const pricing = price(model);
  const reserve = (input: number, output: number) => (input * pricing.inputUsdPerMtok + output * pricing.outputUsdPerMtok) / 1_000_000;
  const reservation = probes.reduce((sum, p) => sum + reserve(p.reservedInputTokens, p.maxOutputTokens), 0)
    + calls.reduce((sum, c) => sum + (c.call ? reserve(c.call.reservedInputTokens, c.call.maxOutputTokens) : 0), 0);
  const plannedCalls = probes.length + calls.filter((c) => c.call).length;
  return {
    kind: 'forgewing_model_migration_live_check_v1',
    purpose: 'execution verification of the 2026-12-04 model migration on one active model; not a quality qualification',
    model, modelSelection: model === FORGEWING_DEFAULT_MODEL_ID ? 'registry default (no pin)'
      : 'each capability pin variable (in-process) and explicit Ask and Guidance selection',
    inProcessPins: pinsFor(model),
    authorization: { model, maxAttempts: RUNS[model].maxAttempts, maxUsd: RUNS[model].maxUsd, liveFlag: RUNS[model].liveFlag },
    pricing, retries: 0, sequential: true, stopOnFirstFailure: false, measurementTimeoutMs: MEASUREMENT_TIMEOUT_MS,
    policies: FORGEWING_CAPABILITY_MODEL_POLICIES,
    structuredConfig: resolved.structured, recoveryConfig: resolved.recovery,
    partA: probes, partB: { corpus: corpus().pins, calls, productionTimeoutMs: forgewingModelProfile(model)!.timeouts.structuredTaskMs },
    plannedCalls, conservativeReservationUsd: Number(reservation.toFixed(6)),
    decisionRule: DECISION_RULE,
    sources: sourceDigests(),
  };
}
type Manifest = Awaited<ReturnType<typeof buildManifest>>;

async function preflight(model: RunModel, manifest: Manifest): Promise<string[]> {
  const problems: string[] = [];
  const current = await buildManifest(model);
  if (manifest.model !== model) problems.push('manifest_model_mismatch');
  if (JSON.stringify(current.sources) !== JSON.stringify(manifest.sources)) {
    problems.push(...Object.keys(current.sources).filter((file) =>
      current.sources[file] !== (manifest.sources as Record<string, string>)[file]).map((file) => `source_digest_drift:${file}`));
  }
  if (JSON.stringify(current.partA) !== JSON.stringify(manifest.partA)) problems.push('probe_drift');
  for (const call of manifest.partB.calls) {
    const now = current.partB.calls.find((entry) => entry.id === call.id);
    if (JSON.stringify(now) !== JSON.stringify(call)) problems.push(`request_drift:${call.id}`);
  }
  if (current.partB.calls.length !== manifest.partB.calls.length) problems.push('cohort_count_drift');
  if (JSON.stringify(current.structuredConfig) !== JSON.stringify(manifest.structuredConfig)) problems.push('structured_config_drift');
  if (JSON.stringify(current.recoveryConfig) !== JSON.stringify(manifest.recoveryConfig)) problems.push('recovery_config_drift');
  if (manifest.plannedCalls > RUNS[model].maxAttempts) problems.push('attempt_cap_exceeded');
  if (manifest.conservativeReservationUsd > RUNS[model].maxUsd) problems.push('usd_cap_exceeded');
  for (const probe of manifest.partA) if (probe.model !== model) problems.push(`probe_not_on_run_model:${probe.id}`);
  for (const call of manifest.partB.calls) {
    if (call.call && call.call.model !== model) problems.push(`call_not_on_run_model:${call.id}`);
    if (call.call && call.call.timeoutMs !== MEASUREMENT_TIMEOUT_MS) problems.push(`timeout_not_measurement:${call.id}`);
  }
  return problems;
}

type Outcome = Record<string, unknown> & { id: string };

async function runLive(model: RunModel, manifest: Manifest) {
  const resolved = resolveAll(model);
  const pricing = price(model);
  let invocations = 0;
  const cost = (metadata: Metadata | undefined, reservedInput: number, maxOutput: number, invoked: boolean) => !invoked ? 0
    : ((metadata?.inputTokens ?? reservedInput) * pricing.inputUsdPerMtok
      + (metadata?.outputTokens ?? maxOutput) * pricing.outputUsdPerMtok) / 1_000_000;

  const partA: Outcome[] = [];
  for (const probe of manifest.partA) {
    let invoked = 0;
    const invoke = () => {
      if (invoked >= 1) throw new Error('second_call_refused');
      if (invocations >= manifest.plannedCalls) throw new Error('global_cap_reached');
      invoked += 1; invocations += 1;
    };
    const started = performance.now();
    let run: ProbeRun | null = null;
    let error: string | null = null;
    try {
      run = await runProbe(probe, resolved, invoke);
    } catch (caught) {
      error = caught instanceof Error ? caught.message.slice(0, 200) : 'unknown';
    }
    const m = run?.metadata;
    const latencyMs = Math.round(m?.latencyMs ?? performance.now() - started);
    const executes = invoked === 1 && m?.returnedModel === model && m.stopReason === 'end_turn'
      && Number.isSafeInteger(m.inputTokens) && Number.isSafeInteger(m.outputTokens) && run?.outputParses === true;
    partA.push({
      id: probe.id, invoked: invoked === 1, requestedModel: model, returnedModel: m?.returnedModel ?? null,
      stopReason: m?.stopReason ?? null, maxOutputTokens: probe.maxOutputTokens, inputTokens: m?.inputTokens ?? null,
      outputTokens: m?.outputTokens ?? null,
      outputHeadroom: typeof m?.outputTokens === 'number' ? probe.maxOutputTokens - m.outputTokens : null,
      latencyMs, productionTimeoutMs: probe.productionTimeoutMs, withinProductionTimeout: latencyMs <= probe.productionTimeoutMs,
      outputParses: run?.outputParses ?? false, capabilityStatus: run?.capabilityStatus ?? null,
      capabilityAccepted: run?.capabilityAccepted ?? false, outputChars: run?.outputChars ?? null, executes, error,
      costUsd: Number(cost(m, probe.reservedInputTokens, probe.maxOutputTokens, invoked === 1).toFixed(6)),
    });
    console.log(JSON.stringify(partA.at(-1)));
  }

  const partB: Outcome[] = [];
  const productionTimeout = manifest.partB.productionTimeoutMs;
  const plans: DocumentPlan[] = [];
  for (const document of DOCUMENTS) plans.push(await documentPlan(document, resolved.structured));
  for (const plan of plans) {
    for (const task of TASKS) {
      const planned = manifest.partB.calls.find((entry) => entry.id === `${plan.label}:${task}`);
      const runTask = plan.tasks[task];
      if (!planned?.call || !runTask) continue;
      const expected = planned.call.requestSha256;
      const observed: Record<string, unknown>[] = [];
      const live = createObservedForgewingProvider(task, (entry) => { observed.push(entry); });
      let refused: string | null = null;
      let invoked = 0;
      const started = Date.now();
      let result: { status: string; reason?: string } | null = null;
      let error: string | null = null;
      try {
        result = await runTask(async (request) => {
          if (cohortRequestDigest(task, request) !== expected) { refused = 'request_digest_mismatch'; throw new Error(refused); }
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
      const latency = Number(o.latencyMs ?? Date.now() - started);
      partB.push({
        id: planned.id, task, document: plan.label, invoked: invoked === 1, refused,
        requestedModel: planned.call.model, returnedModel: o.returnedModel ?? null,
        maxOutputTokens: planned.call.maxOutputTokens, stopReason, truncated: stopReason === 'max_tokens',
        inputTokens, outputTokens,
        outputHeadroom: outputTokens === null ? null : planned.call.maxOutputTokens - outputTokens,
        latencyMs: Math.round(latency), exceedsProductionTimeout: latency > productionTimeout,
        taskStatus: result?.status ?? null, taskReason: result?.reason ?? null, error,
        costUsd: Number(cost({ returnedModel: null, stopReason, inputTokens, outputTokens, latencyMs: latency },
          planned.call.reservedInputTokens, planned.call.maxOutputTokens, invoked === 1).toFixed(6)),
      });
      console.log(JSON.stringify(partB.at(-1)));
    }
  }
  return { partA, partB };
}

function verdict(manifest: Manifest, partA: Outcome[], partB: Outcome[]) {
  const failed = manifest.partA.map((p) => p.id).filter((id) => !partA.some((o) => o.id === id && o.executes === true));
  const slowA = partA.filter((o) => o.executes === true && o.withinProductionTimeout === false).map((o) => o.id);
  const a = failed.length ? 'EXECUTION_FAILED' : slowA.length ? 'TIMEOUT_RISK' : 'ALL_EXECUTE';
  const truncated = partB.filter((o) => o.truncated === true).map((o) => o.id);
  const missing = manifest.partB.calls.filter((c) => c.call).map((c) => c.id)
    .filter((id) => !partB.some((o) => o.id === id && o.invoked === true && typeof o.stopReason === 'string'));
  const slowB = partB.filter((o) => o.invoked === true && o.exceedsProductionTimeout === true).map((o) => o.id);
  const b = truncated.length ? 'TRUNCATION_FOUND' : missing.length ? 'INCOMPLETE' : slowB.length ? 'TIMEOUT_RISK' : 'ALLOWANCE_ADEQUATE';
  const outputs = partB.map((o) => o.outputTokens).filter((v): v is number => typeof v === 'number');
  const latencies = partB.map((o) => o.latencyMs).filter((v): v is number => typeof v === 'number');
  return {
    status: a === 'ALL_EXECUTE' && b === 'ALLOWANCE_ADEQUATE' ? 'MIGRATION_EXECUTES' : 'GAPS_FOUND',
    partA: { status: a, notExecuted: failed, exceedsProductionTimeout: slowA,
      capabilityRejected: partA.filter((o) => o.executes === true && o.capabilityAccepted !== true).map((o) => o.id) },
    partB: { status: b, truncated, withoutStopReason: missing, exceedsProductionTimeout: slowB,
      maxOutputTokensObserved: outputs.length ? Math.max(...outputs) : null,
      maxLatencyMs: latencies.length ? Math.max(...latencies) : null },
  };
}

function parseArgs() {
  const args = process.argv.slice(2).filter((arg) => arg !== '--');
  const modelIndex = args.indexOf('--model');
  const model = modelIndex >= 0 ? args[modelIndex + 1] : undefined;
  if (!model || !(model in RUNS)) throw new Error(`--model must be one of ${Object.keys(RUNS).join(', ')}`);
  const rest = args.filter((_, index) => index !== modelIndex && index !== modelIndex + 1);
  return { mode: rest[0], digest: rest[1], model: model as RunModel };
}

async function main() {
  const { mode, digest, model } = parseArgs();
  mkdirSync(OUT_DIR, { recursive: true });
  const manifestFile = manifestPath(model);
  if (mode === 'freeze') {
    if (process.env.ANTHROPIC_API_KEY?.trim()) throw new Error('freeze runs with ANTHROPIC_API_KEY unset');
    const text = `${JSON.stringify(await buildManifest(model), null, 2)}\n`;
    writeFileSync(manifestFile, text);
    console.log(JSON.stringify({ wrote: manifestFile, manifestSha256: sha(text.replace(/\r\n/g, '\n')) }));
    return;
  }
  const text = lf(manifestFile);
  const manifest = JSON.parse(text) as Manifest;
  const manifestSha256 = sha(text);
  const problems = await preflight(model, manifest);
  if (mode === 'preflight') {
    console.log(JSON.stringify({ model, manifestSha256, providerCalls: 0, plannedCalls: manifest.plannedCalls,
      conservativeReservationUsd: manifest.conservativeReservationUsd, caps: manifest.authorization,
      partA: manifest.partA.map((p) => ({ id: p.id, maxOutputTokens: p.maxOutputTokens, productionTimeoutMs: p.productionTimeoutMs })),
      partB: manifest.partB.calls.map((c) => ({ id: c.id, call: c.call !== null, maxOutputTokens: c.call?.maxOutputTokens ?? null,
        offline: c.call ? undefined : `${c.offlineStatus}:${c.offlineReason}` })),
      problems, ready: problems.length === 0 }, null, 2));
    process.exitCode = problems.length ? 1 : 0;
    return;
  }
  if (mode !== 'run') throw new Error('mode must be freeze, preflight or run');
  // The first run is the evidence; a second one is never a retry.
  if (existsSync(resultPath(model))) throw new Error('result_exists_never_rerun');
  if (problems.length) throw new Error(`preflight_failed:${problems.join(',')}`);
  if (digest !== manifestSha256) throw new Error('manifest_digest_argument_mismatch');
  if (process.env[RUNS[model].liveFlag] !== '1') throw new Error(`${RUNS[model].liveFlag}=1 required`);
  if (!process.env.ANTHROPIC_API_KEY?.trim()) throw new Error('ANTHROPIC_API_KEY missing from the process environment');

  const { partA, partB } = await runLive(model, manifest);
  const all = [...partA, ...partB];
  const result = {
    manifestSha256, model, executedAt: new Date().toISOString(),
    attempts: all.filter((o) => o.invoked === true).length,
    costUsd: Number(all.reduce((sum, o) => sum + Number(o.costUsd), 0).toFixed(6)),
    verdict: verdict(manifest, partA, partB), partA, partB,
  };
  writeFileSync(resultPath(model), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify({ wrote: resultPath(model), attempts: result.attempts, costUsd: result.costUsd, verdict: result.verdict }));
  process.exitCode = result.verdict.status === 'MIGRATION_EXECUTES' ? 0 : 1;
}

void main();
