import { type Phase17ContractPins } from './phase17Pins';
import { PHASE17_SCOPED_CONFIG_CLIENT_CANDIDATE } from './phase17ScopedConfigClientCandidate';

/**
 * The client after the 2026-12-04 ForgeWing model migration directive. Two
 * changes move the Phase 17 digests, and neither changes the 4.6 probe request
 * (the request contract pin is unchanged):
 *   - client.ts takes model-specific reasoning from the model registry and
 *     treats a truncated or incomplete structured answer as a failure on every
 *     model (requestBuilderSourceSha256);
 *   - recoveryCandidateV2.ts clamps output with the registry allowance in
 *     place of the fixed 400 tokens (taskContractSha256).
 * Neither the accepted Phase 17 pins nor any earlier candidate qualify this
 * successor; Phase 17 v12 and v13 failures on Sonnet 5.5 stand as recorded.
 * phase17Pins.ts and the v3 candidate stay frozen, so the identity lives here.
 */
export const PHASE17_MODEL_MIGRATION_CLIENT_CANDIDATE = Object.freeze({
  id: 'phase17-continuation-model-migration-v4',
  qualification: 'unqualified' as const,
  supersedes: PHASE17_SCOPED_CONFIG_CLIENT_CANDIDATE.id,
  pins: Object.freeze({
    ...PHASE17_SCOPED_CONFIG_CLIENT_CANDIDATE.pins,
    requestBuilderSourceSha256: '736e9ac53692e1d05a813d183d13e00fea51b642627e493db092a14fdf48bbe5',
    taskContractSha256: '9646474a225bdf6f0a4ddeb14b2b04a9b1be5001b728484528135c9c82d76856',
  } satisfies Phase17ContractPins),
});

/**
 * The client after the 2026-12-04 corrective directive (Codex audit of
 * 4b7d46d). Two changes move the Phase 17 digests again, and neither changes
 * the 4.6 probe request (the request contract pin is unchanged):
 *   - client.ts sends Recovery V2 with its own registry request shape
 *     (recoveryCandidateV2: thinking off on Sonnet 5.5, adaptive at low effort
 *     on Opus 5.5) and takes the completeness rule from the shared
 *     claudeResponseCompleteness module (requestBuilderSourceSha256);
 *   - recoveryCandidateV2.ts clamps output with Recovery V2's own registry
 *     allowance in place of the structured-task one (taskContractSha256).
 * Unqualified: no Phase 17 result and no earlier candidate qualifies it; v4,
 * v12 and v13 stand as recorded.
 */
export const PHASE17_RECOVERY_V2_SHAPE_CLIENT_CANDIDATE = Object.freeze({
  id: 'phase17-continuation-recovery-v2-shape-v5',
  qualification: 'unqualified' as const,
  supersedes: PHASE17_MODEL_MIGRATION_CLIENT_CANDIDATE.id,
  pins: Object.freeze({
    ...PHASE17_MODEL_MIGRATION_CLIENT_CANDIDATE.pins,
    requestBuilderSourceSha256: '6ba657e5274f484c30b21077f16bf8a44ab5ecccb8fbfd2baa867298b68d0e70',
    taskContractSha256: '270df6bef4ca8ce3f90d9b5ea0e63848f00ae3feba2f0fa82b12ca5dac751e88',
  } satisfies Phase17ContractPins),
});

/**
 * The identity of the client in this checkout. Mocked Phase 17 orchestration
 * tests bind to it (injected, never recommendable); historical Phase 17
 * execution still defaults to the accepted pins and refuses this client.
 */
export const PHASE17_CURRENT_CLIENT_CANDIDATE = PHASE17_RECOVERY_V2_SHAPE_CLIENT_CANDIDATE;

/**
 * Undoes the source edits each successor made to the Recovery V2 task, newest
 * first, so tests can show which change moved which digest without keeping
 * copies of old sources. Each step must apply exactly once.
 */
export function phase17RecoveryV2TaskSourceAt(
  source: string,
  candidate: 'v4' | 'v3',
): string {
  const replaceOnce = (text: string, from: string, to: string): string => {
    if (text.split(from).length - 1 !== 1) throw new Error(`phase17_task_reconstruction_failed:${from}`);
    return text.replace(from, to);
  };
  let text = source.replace(/\r\n/g, '\n');
  // v5 -> v4: Recovery V2's own allowance back to the structured-task allowance.
  text = replaceOnce(text, 'forgewingRecoveryCandidateV2OutputCeiling(config.model, 400)',
    'forgewingStructuredTaskOutputCeiling(config.model, 400)');
  text = replaceOnce(text, '  forgewingRecoveryCandidateV2OutputCeiling,\n', '  forgewingStructuredTaskOutputCeiling,\n');
  if (candidate === 'v4') return text;
  // v4 -> v3: the registry clamp back to the fixed 400 tokens.
  text = replaceOnce(text, 'Math.min(config.maxOutputTokens, forgewingStructuredTaskOutputCeiling(config.model, 400))',
    'Math.min(config.maxOutputTokens, 400)');
  return replaceOnce(text, '  forgewingStructuredTaskOutputCeiling,\n', '');
}
