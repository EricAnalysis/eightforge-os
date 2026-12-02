import { minimumRecoveryActivation, type RecoveryActivation } from '@/lib/extraction/recovery/recoveryOperationalPolicy';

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

/** No model is qualified for this new request contract yet. */
export const FORGEWING_GENERAL_QUALIFIED_MODELS: readonly string[] = Object.freeze([]);

export function forgewingGeneralActivation(
  env: Readonly<Record<string, string | undefined>> = process.env,
): RecoveryActivation {
  const requested: RecoveryActivation = env[FORGEWING_GENERAL_POLICY.activationEnv] === '1'
    ? 'enabled' : 'disabled';
  return minimumRecoveryActivation(FORGEWING_GENERAL_POLICY.qualificationCeiling, requested);
}
