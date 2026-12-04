import { minimumRecoveryActivation, type RecoveryActivation } from '@/lib/extraction/recovery/recoveryOperationalPolicy';
import { FORGEWING_ACTIVE_MODELS } from '@/lib/server/ai/forgewingModelRegistry';

/**
 * A tool-using conversation is a new provider request contract. The qualified
 * project_ask_v1 contract does not authorize this request shape or web search.
 */
export const FORGEWING_GENERAL_POLICY = Object.freeze({
  requestContract: 'forgewing_general_investigation_v1',
  qualification: 'unqualified' as const,
  qualificationCeiling: 'disabled' as const,
  activationEnv: 'FORGEWING_GENERAL_INVESTIGATION_ENABLED',
});

/**
 * Model compatibility: the registry's active models (2026-12-04 migration
 * directive). Availability is separate and unchanged: the code ceiling above
 * stays 'disabled', so no general conversation runs until it is raised.
 */
export const FORGEWING_GENERAL_COMPATIBLE_MODELS: readonly string[] = FORGEWING_ACTIVE_MODELS;
/** @deprecated Historical name: lists compatible models, not behaviorally qualified ones. */
export const FORGEWING_GENERAL_QUALIFIED_MODELS: readonly string[] = FORGEWING_GENERAL_COMPATIBLE_MODELS;

export function forgewingGeneralActivation(
  env: Readonly<Record<string, string | undefined>> = process.env,
): RecoveryActivation {
  const requested: RecoveryActivation = env[FORGEWING_GENERAL_POLICY.activationEnv] === '1'
    ? 'enabled' : 'disabled';
  return minimumRecoveryActivation(FORGEWING_GENERAL_POLICY.qualificationCeiling, requested);
}
