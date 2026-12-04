import { PHASE17_ACCEPTED_CONTRACT_PINS, type Phase17ContractPins } from './phase17Pins';

/**
 * The first two unqualified successors of the accepted Phase 17 client, with
 * their identities and pins unchanged. They were first declared inside
 * phase17Pins.ts (c848c1c and f921343), which the Phase 17 Sonnet 5.5 path
 * freezes by digest; they moved here on 2026-12-04 (corrective directive,
 * Codex audit F6) so the frozen harness source holds only what it held when
 * it was frozen. Later candidates already live in their own modules.
 */

/**
 * The merged client adds exact returned-model refusal inside Phase 17's marked
 * region. The request body is unchanged, but response acceptance is stricter;
 * historical Phase 17 results cannot qualify that changed behavior. Keep the
 * accepted pins for historical replay and identify this unqualified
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
