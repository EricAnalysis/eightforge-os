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
