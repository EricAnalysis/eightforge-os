import { PHASE17_CLAUDE_55_CLIENT_CANDIDATE } from './phase17ClientCandidateHistory';
import { type Phase17ContractPins } from './phase17Pins';

/**
 * The client as of 9b67e05 (2026-12-04): recoveryCandidateV2.ts resolves its runtime config with
 * the capability scope, `getForgewingRuntimeConfig('recovery_candidate_v2')`, so the per-capability
 * model policy keeps Recovery V2 on its qualified model while other capabilities default to
 * Sonnet 5.5. That one call is the only change to the task file, and it moves the task digest
 * (127c4100… → 63eefab1…). Neither the accepted Phase 17 pins nor the claude-55-request-v2
 * candidate qualify this successor. phase17Pins.ts stays frozen, so the identity lives here.
 */
export const PHASE17_SCOPED_CONFIG_CLIENT_CANDIDATE = Object.freeze({
  id: 'phase17-continuation-scoped-config-v3',
  qualification: 'unqualified' as const,
  supersedes: PHASE17_CLAUDE_55_CLIENT_CANDIDATE.id,
  pins: Object.freeze({
    ...PHASE17_CLAUDE_55_CLIENT_CANDIDATE.pins,
    taskContractSha256: '63eefab1fd70129afc218c39900218208a9a12819b2891f497b691d30eaed5e8',
  } satisfies Phase17ContractPins),
});
