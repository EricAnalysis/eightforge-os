import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { hashCanonical } from '@/lib/extraction/domain/hash';
import {
  computePhase17ContractPins,
  exactPromptSha256,
  lfSha256,
  type Phase17ContractPins,
} from '@/lib/evaluation/forgewing/phase17/phase17Pins';
import {
  PHASE17_EVALUATION_VERSION,
  PHASE17_SCORING_VERSION,
} from '@/lib/evaluation/forgewing/phase17/phase17Contract';
import {
  PHASE17_SONNET_55_PRODUCTION_V13_FRAMEWORK_VERSION,
  PHASE17_SONNET_55_PRODUCTION_V13_MODEL,
  type Phase17Sonnet55ProductionV13Pins,
} from '@/lib/evaluation/forgewing/phase17/phase17Sonnet55ProductionV13Contract';
import {
  buildForgewingStructuredOutputRequest,
  FORGEWING_RECOVERY_CANDIDATE_V2_PROMPT_ID,
  FORGEWING_RECOVERY_CANDIDATE_V2_PROMPT_VERSION,
  loadRecoveryCandidateV2Prompt,
} from '@/lib/forgewing/runtime/client';
import { RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA as PHASE17_SONNET_55_PRODUCTION_V13_OUTPUT_SCHEMA }
  from '@/lib/forgewing/runtime/structuredOutput';

/**
 * v13 measures the production request itself: the single production builder
 * (`buildForgewingStructuredOutputRequest`) and the production
 * RecoveryCandidateV2 schema, at the post-cutover 8000 ms timeout. There is no
 * evaluation-only request seam, so a pass describes what production would send.
 */
export const PHASE17_SONNET_55_PRODUCTION_V13_TIMEOUT_MS = 8_000;

export const PHASE17_SONNET_55_PRODUCTION_V13_CONTRACT_FILES = {
  requestBuilder: 'lib/forgewing/runtime/client.ts',
  runner: 'lib/evaluation/forgewing/phase17/phase17Sonnet55ProductionV13Run.ts',
  qualification: 'lib/evaluation/forgewing/phase17/phase17Qualification.ts',
  contract: 'lib/evaluation/forgewing/phase17/phase17Contract.ts',
} as const;

export const PHASE17_SONNET_55_PRODUCTION_V13_REQUEST_MARKERS = {
  begin: '// forgewing-request-contract:begin',
  end: '// forgewing-request-contract:end',
} as const;

export type Phase17Sonnet55ProductionV13RequestContract = Readonly<{
  sampling: Readonly<{ temperature: Readonly<{ state: 'omitted' }> }>;
  schemaTransformation: 'none-production-recovery-candidate-v2-schema';
  thinking: Readonly<{ type: 'adaptive'; effort: 'low' }>;
  maxRetries: number;
  bodyKeys: readonly string[];
  optionKeys: readonly string[];
  bindsModel: boolean;
  bindsMaxOutputTokens: boolean;
  bindsTimeout: boolean;
  bindsSystemPromptExactly: boolean;
  bindsOutputSchema: boolean;
  bindsEffort: boolean;
  bindsUserInputExactly: boolean;
}>;

export type Phase17Sonnet55ProductionV13ContractPins = Omit<Phase17ContractPins,
  'requestBuilderSourceSha256' | 'requestContract'> & Readonly<{
  requestBuilderSourceSha256: string;
  requestContract: Phase17Sonnet55ProductionV13RequestContract;
  clientSourceSha256: string;
  runnerSourceSha256: string;
  qualificationFrameworkVersion: typeof PHASE17_SONNET_55_PRODUCTION_V13_FRAMEWORK_VERSION;
  qualificationSemanticsSha256: string;
}>;

function fileDigest(repoRoot: string, relative: string): string {
  return lfSha256(readFileSync(path.join(repoRoot, relative), 'utf8'));
}
export function phase17Sonnet55ProductionV13RequestBuilderSourceDigest(source: string): string {
  const text = source.replace(/\r\n/g, '\n');
  const begin = text.indexOf(PHASE17_SONNET_55_PRODUCTION_V13_REQUEST_MARKERS.begin);
  const end = text.indexOf(PHASE17_SONNET_55_PRODUCTION_V13_REQUEST_MARKERS.end);
  if (begin < 0 || end <= begin
    || text.indexOf(PHASE17_SONNET_55_PRODUCTION_V13_REQUEST_MARKERS.begin, begin + 1) >= 0) {
    throw new Error('PHASE17_SONNET_55_PRODUCTION_V13_REQUEST_CONTRACT_MARKERS_INVALID');
  }
  return lfSha256(text.slice(begin, end + PHASE17_SONNET_55_PRODUCTION_V13_REQUEST_MARKERS.end.length));
}

export function derivePhase17Sonnet55ProductionV13RequestContract(prompt: string): Phase17Sonnet55ProductionV13RequestContract {
  const probe = {
    model: PHASE17_SONNET_55_PRODUCTION_V13_MODEL,
    timeoutMs: 2_468,
    maxOutputTokens: 357,
    inputJson: '{"phase17":"sonnet-5-5-probe"}',
  };
  const { body, options } = buildForgewingStructuredOutputRequest(probe, prompt,
    PHASE17_SONNET_55_PRODUCTION_V13_OUTPUT_SCHEMA);
  return {
    sampling: { temperature: { state: 'omitted' } },
    schemaTransformation: 'none-production-recovery-candidate-v2-schema',
    thinking: { type: 'adaptive', effort: 'low' },
    maxRetries: options.maxRetries,
    bodyKeys: Object.keys(body).sort(),
    optionKeys: Object.keys(options).sort(),
    bindsModel: body.model === probe.model,
    bindsMaxOutputTokens: body.max_tokens === probe.maxOutputTokens,
    bindsTimeout: options.timeout === probe.timeoutMs,
    bindsSystemPromptExactly: body.system === prompt,
    bindsOutputSchema: body.output_config.format.type === 'json_schema',
    bindsEffort: body.output_config.effort === 'low',
    bindsUserInputExactly: body.messages.length === 1
      && body.messages[0]!.role === 'user'
      && body.messages[0]!.content === probe.inputJson,
  };
}

export function phase17Sonnet55ProductionV13QualificationSemanticsDigest(repoRoot: string): string {
  return hashCanonical({
    evaluationVersion: PHASE17_EVALUATION_VERSION,
    scoringVersion: PHASE17_SCORING_VERSION,
    qualificationSourceSha256: fileDigest(repoRoot, PHASE17_SONNET_55_PRODUCTION_V13_CONTRACT_FILES.qualification),
    contractSourceSha256: fileDigest(repoRoot, PHASE17_SONNET_55_PRODUCTION_V13_CONTRACT_FILES.contract),
  });
}

export function computePhase17Sonnet55ProductionV13ContractPins(repoRoot: string): Phase17Sonnet55ProductionV13ContractPins {
  const prompt = loadRecoveryCandidateV2Prompt();
  const semantic = computePhase17ContractPins(repoRoot);
  return {
    promptTemplateId: FORGEWING_RECOVERY_CANDIDATE_V2_PROMPT_ID,
    promptTemplateVersion: FORGEWING_RECOVERY_CANDIDATE_V2_PROMPT_VERSION,
    promptSha256: exactPromptSha256(prompt),
    outputSchemaSha256: hashCanonical(PHASE17_SONNET_55_PRODUCTION_V13_OUTPUT_SCHEMA),
    requestBuilderSourceSha256: phase17Sonnet55ProductionV13RequestBuilderSourceDigest(readFileSync(
      path.join(repoRoot, PHASE17_SONNET_55_PRODUCTION_V13_CONTRACT_FILES.requestBuilder), 'utf8')),
    clientSourceSha256: fileDigest(repoRoot, PHASE17_SONNET_55_PRODUCTION_V13_CONTRACT_FILES.requestBuilder),
    runnerSourceSha256: fileDigest(repoRoot, PHASE17_SONNET_55_PRODUCTION_V13_CONTRACT_FILES.runner),
    requestContract: derivePhase17Sonnet55ProductionV13RequestContract(prompt),
    // Computed from the current tree, never carried from an accepted literal: a change to the
    // task, candidate, projection, planner or Phase 16 policy must surface as a pin mismatch.
    taskContractSha256: semantic.taskContractSha256,
    candidateContractSha256: semantic.candidateContractSha256,
    durableProposalContractSha256: semantic.durableProposalContractSha256,
    plannerContractSha256: semantic.plannerContractSha256,
    operationalPolicy: semantic.operationalPolicy,
    qualificationFrameworkVersion: PHASE17_SONNET_55_PRODUCTION_V13_FRAMEWORK_VERSION,
    qualificationSemanticsSha256: phase17Sonnet55ProductionV13QualificationSemanticsDigest(repoRoot),
  };
}

/**
 * The additive identity intentionally reuses every v1 semantic pin and changes
 * only its model/request/framework identity. Filled from reviewed literals so a
 * later v1 drift cannot silently redefine this contract.
 */
export const PHASE17_SONNET_55_PRODUCTION_V13_ACCEPTED_CONTRACT_PINS: Phase17Sonnet55ProductionV13ContractPins = {
  promptTemplateId: 'forgewing-recovery-candidate-v2',
  promptTemplateVersion: 'v2',
  promptSha256: '55bb0262885388b2d96ce33075eac73df6ce25bc23a92a6ae204e5f3242214da',
  outputSchemaSha256: 'e9bd736705d8b6e6c6109300e1c8ba6a77b242c4e79b6537cf5eca035ecc0864',
  requestBuilderSourceSha256: '5d5e85e1070520038f66d59f624c95d3835cad56f18daa4c45b6faea3394aa38',
  clientSourceSha256: 'ec173e1322df73cc6ecd42f02e2566d82a5c026d2c7306e46a5f361815c10911',
  runnerSourceSha256: '5b2e356e97643dec428f9b26b4df13ce589d3c1fa828ad097a46bc3f14ff22f0',
  requestContract: {
    sampling: { temperature: { state: 'omitted' } },
    schemaTransformation: 'none-production-recovery-candidate-v2-schema',
    thinking: { type: 'adaptive', effort: 'low' },
    maxRetries: 0,
    bodyKeys: ['max_tokens', 'messages', 'model', 'output_config', 'system', 'thinking'],
    optionKeys: ['maxRetries', 'timeout'],
    bindsModel: true,
    bindsMaxOutputTokens: true,
    bindsTimeout: true,
    bindsSystemPromptExactly: true,
    bindsOutputSchema: true,
    bindsEffort: true,
    bindsUserInputExactly: true,
  },
  // v5's task pin was 127c4100…; the only change since is the capability-scoped default config
  // lookup (9b67e05), which the harness overrides by injecting its config. The test proves it.
  taskContractSha256: '63eefab1fd70129afc218c39900218208a9a12819b2891f497b691d30eaed5e8',
  candidateContractSha256: '26ed2eb160be1d88a223a5737fca75b0950fcc537b3235aae72bd6e89575308f',
  durableProposalContractSha256: '3e0992f270f908e7800140af374fc892bd27f8dad638fac1d67546810f27be0c',
  plannerContractSha256: '5c3e0c4e755c5f30fabc0d89da31b0cc891a82379fa6fd4b74cc132d82c09fef',
  operationalPolicy: {
    version: 'phase-16-v1',
    digest: '58d29066479981434bf0af04c4cb18cd0e09a826033bcfc099d2acd4bafc4fa5',
    continuationQualification: 'corpus_qualified',
    continuationQualificationCeiling: 'controlled',
  },
  qualificationFrameworkVersion: PHASE17_SONNET_55_PRODUCTION_V13_FRAMEWORK_VERSION,
  qualificationSemanticsSha256: '0629287e2753f21f3d35cd6d5a71db2cdec9ec6c150a847d587888d11130c70b',
};

export function phase17Sonnet55ProductionV13ContractPinMismatches(
  actual: Phase17Sonnet55ProductionV13ContractPins,
  accepted: Phase17Sonnet55ProductionV13ContractPins = PHASE17_SONNET_55_PRODUCTION_V13_ACCEPTED_CONTRACT_PINS,
): readonly string[] {
  return (Object.keys(accepted) as (keyof Phase17Sonnet55ProductionV13ContractPins)[]).flatMap((key) =>
    hashCanonical(actual[key]) === hashCanonical(accepted[key]) ? [] : [key]);
}

export function phase17Sonnet55ProductionV13PinsForArtifact(
  base: Omit<Phase17Sonnet55ProductionV13Pins, keyof Phase17Sonnet55ProductionV13ContractPins>,
  contract: Phase17Sonnet55ProductionV13ContractPins,
): Phase17Sonnet55ProductionV13Pins {
  return { ...base, ...contract } as Phase17Sonnet55ProductionV13Pins;
}


