import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { hashCanonical, sha256Hex } from '@/lib/extraction/domain/hash';
import {
  RECOVERY_OPERATIONAL_POLICY,
  RECOVERY_OPERATIONAL_POLICY_DIGEST,
  RECOVERY_OPERATIONAL_POLICY_VERSION,
} from '@/lib/extraction/recovery/recoveryOperationalPolicy';
import {
  buildForgewingStructuredOutputRequest,
  FORGEWING_RECOVERY_CANDIDATE_V2_PROMPT_ID,
  FORGEWING_RECOVERY_CANDIDATE_V2_PROMPT_VERSION,
  loadRecoveryCandidateV2Prompt,
} from '@/lib/forgewing/runtime/client';
import { RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA } from '@/lib/forgewing/runtime/structuredOutput';

/**
 * Behavioral contract pins for Phase 17.
 *
 * A qualification describes one exact prompt, request builder, schema, task
 * validation, candidate contract, durable projection, progression planner and
 * operational policy. Each is digested here and compared with the accepted value
 * below; any difference aborts the run before a provider call. Changing an
 * accepted value is a deliberate, reviewed act that invalidates any previous
 * Phase 17 result.
 *
 * Two kinds of digest, deliberately different:
 *  - The prompt digest is over the EXACT runtime bytes the provider receives. It
 *    is never normalized: a CRLF checkout sends different bytes than production
 *    and must not pass as equivalent.
 *  - Source-file digests detect code drift and are LF-normalized, so a Windows
 *    checkout of unchanged code does not look like a contract change.
 */

export const PHASE17_CONTRACT_FILES = {
  task: 'lib/forgewing/tasks/recoveryCandidateV2.ts',
  candidate: 'lib/extraction/recovery/recoveryCandidateV2.ts',
  durableProposal: [
    'lib/forgewingRecoveryProposal.ts',
    'lib/server/forgewingRecoveryProposalPersistence.ts',
  ],
  planner: 'lib/extraction/recovery/recoveryEvaluationPlanner.ts',
  requestBuilder: 'lib/forgewing/runtime/client.ts',
} as const;

export const PHASE17_REQUEST_CONTRACT_MARKERS = {
  begin: '// forgewing-request-contract:begin',
  end: '// forgewing-request-contract:end',
} as const;

/** Request parameters read back from the production builder, not written by hand. */
export type Phase17RequestContract = Readonly<{
  temperature: number;
  maxRetries: number;
  bodyKeys: readonly string[];
  optionKeys: readonly string[];
  bindsModel: boolean;
  bindsMaxOutputTokens: boolean;
  bindsTimeout: boolean;
  bindsSystemPromptExactly: boolean;
  bindsOutputSchema: boolean;
  bindsUserInputExactly: boolean;
}>;

export type Phase17ContractPins = Readonly<{
  promptTemplateId: string;
  promptTemplateVersion: string;
  promptSha256: string;
  outputSchemaSha256: string;
  requestBuilderSourceSha256: string;
  requestContract: Phase17RequestContract;
  taskContractSha256: string;
  candidateContractSha256: string;
  durableProposalContractSha256: string;
  plannerContractSha256: string;
  operationalPolicy: Readonly<{
    version: string;
    digest: string;
    continuationQualification: string;
    continuationQualificationCeiling: string;
  }>;
}>;

/**
 * Accepted at Phase 17 implementation. Updating these requires review.
 *
 * 2026-10-02, recovery type 3 (header role selection): the task, candidate,
 * durable-proposal, planner and policy source digests moved because those files
 * gained the new type. The evaluated continuation contract did not change: the
 * prompt, output schema and request builder digests are identical, continuation
 * candidate ids and digests are byte-identical, the continuation policy entry is
 * unchanged, and the header type ships synthetic_qualified with a disabled ceiling.
 *
 * 2026-10-03: the policy digest moved again when the header type was qualified
 * (corpus_qualified, controlled). The continuation entry and every other pin
 * are unchanged.
 *
 * 2026-11-07, provider grammar compatibility (owner-approved): outputSchemaSha256
 * moved from c480562d6cbac049adc4ad6e0c4937399514bac6f43336e418c20b88e61b5b18 to
 * e9bd736705d8b6e6c6109300e1c8ba6a77b242c4e79b6537cf5eca035ecc0864. The output
 * schema dropped confidence minimum/maximum, which the provider rejects; the task
 * parser still enforces 0..1. The new digest equals the reviewed Sonnet 5.5
 * schema-compat variant's. Results recorded under c480562d stay as recorded and
 * are not comparable for re-execution under this pin. Every other pin is unchanged.
 */
export const PHASE17_ACCEPTED_CONTRACT_PINS: Phase17ContractPins = {
  promptTemplateId: 'forgewing-recovery-candidate-v2',
  promptTemplateVersion: 'v2',
  promptSha256: '55bb0262885388b2d96ce33075eac73df6ce25bc23a92a6ae204e5f3242214da',
  outputSchemaSha256: 'e9bd736705d8b6e6c6109300e1c8ba6a77b242c4e79b6537cf5eca035ecc0864',
  requestBuilderSourceSha256: 'e2b6cd67cf01fb196924a3a68a79abee19698d47a2bf323f6efacf1a674d2845',
  requestContract: {
    temperature: 0,
    maxRetries: 0,
    bodyKeys: ['max_tokens', 'messages', 'model', 'output_config', 'system', 'temperature'],
    optionKeys: ['maxRetries', 'timeout'],
    bindsModel: true,
    bindsMaxOutputTokens: true,
    bindsTimeout: true,
    bindsSystemPromptExactly: true,
    bindsOutputSchema: true,
    bindsUserInputExactly: true,
  },
  taskContractSha256: '127c41006855b910d423ec6d436c220a0e24bb98974b20e71a9580a8679719ae',
  candidateContractSha256: '26ed2eb160be1d88a223a5737fca75b0950fcc537b3235aae72bd6e89575308f',
  durableProposalContractSha256: '3e0992f270f908e7800140af374fc892bd27f8dad638fac1d67546810f27be0c',
  plannerContractSha256: '5c3e0c4e755c5f30fabc0d89da31b0cc891a82379fa6fd4b74cc132d82c09fef',
  operationalPolicy: {
    version: 'phase-16-v1',
    digest: '58d29066479981434bf0af04c4cb18cd0e09a826033bcfc099d2acd4bafc4fa5',
    continuationQualification: 'corpus_qualified',
    continuationQualificationCeiling: 'controlled',
  },
};

/**
 * The merged client adds exact returned-model refusal inside Phase 17's marked
 * region. The request body is unchanged, but response acceptance is stricter;
 * historical Phase 17 results cannot qualify that changed behavior. Keep the
 * accepted pins above for historical replay and identify this unqualified
 * integrated client separately until it receives its own evaluation.
 */
export const PHASE17_INTEGRATED_CLIENT_CANDIDATE = Object.freeze({
  id: 'phase17-continuation-returned-model-v1',
  qualification: 'unqualified' as const,
  pins: Object.freeze({
    ...PHASE17_ACCEPTED_CONTRACT_PINS,
    requestBuilderSourceSha256: '8ba4cb21b96c5bc78411afc40e31183f1dd509fadfd02fd38b93330c943722be',
  } satisfies Phase17ContractPins),
});

/** Claude 5 request construction and complete-output checks change the shared
 * execution source again. Neither earlier candidate nor accepted Phase 17
 * results qualify this successor. The 4.6 probe request remains unchanged. */
export const PHASE17_CLAUDE_55_CLIENT_CANDIDATE = Object.freeze({
  id: 'phase17-continuation-claude-55-request-v2',
  qualification: 'unqualified' as const,
  pins: Object.freeze({
    ...PHASE17_ACCEPTED_CONTRACT_PINS,
    requestBuilderSourceSha256: '5d5e85e1070520038f66d59f624c95d3835cad56f18daa4c45b6faea3394aa38',
  } satisfies Phase17ContractPins),
});

/** Code-drift digest only. Never used for bytes sent to a provider. */
export function lfSha256(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

/** Digest of the exact prompt string the provider receives, without normalization. */
export function exactPromptSha256(prompt: string): string {
  return sha256Hex(prompt);
}

export function phase17PromptHasCarriageReturn(prompt: string): boolean {
  return prompt.includes('\r');
}

function fileDigest(repoRoot: string, relative: string): string {
  return lfSha256(readFileSync(path.join(repoRoot, relative), 'utf8'));
}

/** LF-normalized digest of the marked request-builder region in client.ts. */
export function requestBuilderSourceDigest(source: string): string {
  const text = source.replace(/\r\n/g, '\n');
  const begin = text.indexOf(PHASE17_REQUEST_CONTRACT_MARKERS.begin);
  const end = text.indexOf(PHASE17_REQUEST_CONTRACT_MARKERS.end);
  if (begin < 0 || end <= begin
    || text.indexOf(PHASE17_REQUEST_CONTRACT_MARKERS.begin, begin + 1) >= 0) {
    throw new Error('PHASE17_REQUEST_CONTRACT_MARKERS_INVALID');
  }
  return lfSha256(text.slice(begin, end + PHASE17_REQUEST_CONTRACT_MARKERS.end.length));
}

/** Builds a probe request through production code and reads its contract back. */
export function derivePhase17RequestContract(prompt: string): Phase17RequestContract {
  const probe = { model: 'phase17-probe-model', timeoutMs: 2_468, maxOutputTokens: 357,
    inputJson: '{"phase17":"probe"}' };
  const { body, options } = buildForgewingStructuredOutputRequest(
    probe, prompt, RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA);
  return {
    temperature: body.temperature!,
    maxRetries: options.maxRetries,
    bodyKeys: Object.keys(body).sort(),
    optionKeys: Object.keys(options).sort(),
    bindsModel: body.model === probe.model,
    bindsMaxOutputTokens: body.max_tokens === probe.maxOutputTokens,
    bindsTimeout: options.timeout === probe.timeoutMs,
    bindsSystemPromptExactly: body.system === prompt,
    bindsOutputSchema: body.output_config.format.schema === RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA
      && body.output_config.format.type === 'json_schema',
    bindsUserInputExactly: body.messages.length === 1 && body.messages[0]!.role === 'user'
      && body.messages[0]!.content === probe.inputJson,
  };
}

export function computePhase17ContractPins(repoRoot: string): Phase17ContractPins {
  const continuation = RECOVERY_OPERATIONAL_POLICY.priced_schedule_continuation_attribution;
  const prompt = loadRecoveryCandidateV2Prompt();
  return {
    promptTemplateId: FORGEWING_RECOVERY_CANDIDATE_V2_PROMPT_ID,
    promptTemplateVersion: FORGEWING_RECOVERY_CANDIDATE_V2_PROMPT_VERSION,
    promptSha256: exactPromptSha256(prompt),
    outputSchemaSha256: hashCanonical(RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA),
    requestBuilderSourceSha256: requestBuilderSourceDigest(
      readFileSync(path.join(repoRoot, PHASE17_CONTRACT_FILES.requestBuilder), 'utf8')),
    requestContract: derivePhase17RequestContract(prompt),
    taskContractSha256: fileDigest(repoRoot, PHASE17_CONTRACT_FILES.task),
    candidateContractSha256: fileDigest(repoRoot, PHASE17_CONTRACT_FILES.candidate),
    durableProposalContractSha256: hashCanonical(PHASE17_CONTRACT_FILES.durableProposal
      .map((relative) => ({ relative, sha256: fileDigest(repoRoot, relative) }))),
    plannerContractSha256: fileDigest(repoRoot, PHASE17_CONTRACT_FILES.planner),
    operationalPolicy: {
      version: RECOVERY_OPERATIONAL_POLICY_VERSION,
      digest: RECOVERY_OPERATIONAL_POLICY_DIGEST,
      continuationQualification: continuation.qualification,
      continuationQualificationCeiling: continuation.qualificationCeiling,
    },
  };
}

export function phase17ContractPinMismatches(
  actual: Phase17ContractPins,
  accepted: Phase17ContractPins = PHASE17_ACCEPTED_CONTRACT_PINS,
): readonly string[] {
  return (Object.keys(accepted) as (keyof Phase17ContractPins)[]).flatMap((key) =>
    hashCanonical(actual[key]) === hashCanonical(accepted[key]) ? [] : [key]);
}
