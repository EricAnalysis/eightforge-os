import {
  FORGEWING_ACTIVE_MODELS, forgewingAiRequestTimeoutMs, forgewingModelProfile, type RegisteredModelProfile,
} from '@/lib/server/ai/forgewingModelRegistry';
import { readRecoveryOperationalConfig, type RecoveryConfigWarning }
  from '@/lib/extraction/recovery/recoveryOperationalPolicy';

/**
 * Per-call limits for ForgeWing runtime configs: precedence between the model
 * registry and operator caps, and the Workflow Assessment bounds. Values per
 * model live only in the model registry. Re-exported by modelConfig.ts.
 */

/**
 * Effective limit precedence for the shadow structured tasks and Recovery V2
 * (2026-12-04 corrective directive; Codex audit F2). One rule, for output
 * tokens and timeouts alike:
 *   1. Hard safety bound. The operational policy accepts an operator value
 *      only inside its bounds (timeout 100-180000 ms, output 128-2000 tokens);
 *      every registry default sits inside them (modelConfig.test.ts asserts it).
 *   2. A valid operator value (FORGEWING_TIMEOUT_MS, FORGEWING_MAX_OUTPUT_TOKENS)
 *      is a cap. It can lower the limit below the model default; a model
 *      default never overrides it. It does not raise the limit above the model
 *      default either, because the default is what the request shape needs.
 *   3. Otherwise the model x capability default from the registry.
 *   4. A model with no registry default (unregistered or retired; refused
 *      before any call anyway) keeps the operational value.
 * An invalid operator value is rejected by the policy and does not count as set.
 */
export function forgewingEffectiveLimit(modelDefault: number | null, operationalValue: number,
  operatorSet: boolean): number {
  if (modelDefault === null) return operationalValue;
  return operatorSet ? Math.min(modelDefault, operationalValue) : modelDefault;
}

/** True when the operator set the variable and the operational policy accepted it. */
export function operatorConfigured(raw: string | undefined, setting: RecoveryConfigWarning['setting'],
  warnings: readonly RecoveryConfigWarning[]): boolean {
  return raw != null && raw !== '' && !warnings.some((warning) => warning.setting === setting);
}

/** The registry default for an active model, else null. */
export function registryLimit(model: string, pick: (profile: RegisteredModelProfile) => number): number | null {
  const profile = forgewingModelProfile(model);
  return profile && profile.role !== 'retired' ? pick(profile) : null;
}

/**
 * Output allowance for the shadow structured tasks, per model, from the model
 * registry. Adaptive thinking spends output tokens before the answer: the
 * 2026-12-04 measurement on real inputs found 800 tokens truncated 3 of 11
 * Sonnet 5.5 calls (docs/runbooks/forgewing-sonnet-55-structured-truncation.md).
 */
export const FORGEWING_STRUCTURED_TASK_OUTPUT_TOKENS_BY_MODEL: Readonly<Record<string, number>> = Object.freeze(
  Object.fromEntries(FORGEWING_ACTIVE_MODELS.map((model) => [model, forgewingModelProfile(model)!.outputTokens.structuredTask])),
);

/**
 * A structured task's own ceiling: the model's allowance, else the task's
 * legacy ceiling. Tasks clamp the effective runtime limit with it, so the
 * operator's cap (already in config.maxOutputTokens) still wins.
 */
export function forgewingStructuredTaskOutputCeiling(model: string, legacyCeiling: number): number {
  return registryLimit(model, (profile) => profile.outputTokens.structuredTask) ?? legacyCeiling;
}

/** Recovery V2's own ceiling: its registry allowance, else the legacy 400. */
export function forgewingRecoveryCandidateV2OutputCeiling(model: string, legacyCeiling: number): number {
  return registryLimit(model, (profile) => profile.outputTokens.recoveryCandidateV2) ?? legacyCeiling;
}

/**
 * A structured task's timeout under the precedence above: the model's
 * registry default, capped by an accepted operator FORGEWING_TIMEOUT_MS.
 */
export function forgewingStructuredTaskTimeoutMs(model: string, operationalTimeoutMs: number,
  env: Readonly<Record<string, string | undefined>> = process.env): number {
  const warnings = readRecoveryOperationalConfig(env, { emitWarnings: false }).warnings;
  return Math.min(forgewingAiRequestTimeoutMs(env), forgewingEffectiveLimit(
    registryLimit(model, (profile) => profile.timeouts.structuredTaskMs),
    operationalTimeoutMs, operatorConfigured(env.FORGEWING_TIMEOUT_MS, 'timeout', warnings)));
}

/**
 * Workflow Assessment bounds (S3). An assessment reads seven answers and up to
 * five bounded attachment excerpts and returns every workflow step, so the
 * conservative shadow-extraction limits (3 s, 800 tokens) would truncate or
 * time out. One call per attempt.
 *
 * D2 (2026-11-06): a live claude-sonnet-4-6 call on the synthetic pilot intake
 * (10,668 input tokens) reached the old 4,000-token cap after 76.9 s, about
 * 52 tokens/s, so the old 15 s / 4,000-token contract could not complete an
 * assessment. A second live call at a 16,000-token cap was accepted and reached
 * 11 of 12 sections in 277.9 s (about 58 tokens/s) before truncating. At a
 * 20,000 cap the same intake completed in 17,333 tokens and 314.4 s.
 *
 * D4 (2026-11-06): with the v4 field contract the same intake completed in
 * 19,988 tokens and 344.0 s (about 58 tokens/s), 12 tokens under the 20,000 cap,
 * so assessment size varies by more than 2,600 tokens between runs. The output
 * ceiling is now 26,000 tokens, 30% above the largest observed run (about 520 s
 * at a pessimistic 50 tokens/s). The timeout ceiling is 600 s, which leaves 60 s
 * of the 660 s route budget for claim and finalization. The scheduled sweep
 * still makes one attempt per run.
 */
export const WORKFLOW_ASSESSMENT_DEFAULT_TIMEOUT_MS = 600_000;
export const WORKFLOW_ASSESSMENT_MAX_TIMEOUT_MS = 600_000;
export const WORKFLOW_ASSESSMENT_DEFAULT_MAX_OUTPUT_TOKENS = 26_000;
export const WORKFLOW_ASSESSMENT_MAX_OUTPUT_TOKENS = 26_000;
