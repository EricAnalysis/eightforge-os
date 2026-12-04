/**
 * Project Ask's own model qualification (census D3). Fail closed.
 *
 * Ask is a separate production capability with its own request contract
 * (`project_ask_v1`: the system prompt in askProject.ts, the project context,
 * 1,200 output tokens, model-aware sampling, 45 s / no retries). It does NOT
 * use the Forgewing qualified-model allowlist (FORGEWING_QUALIFIED_MODELS):
 * Ask may legitimately run a different model than FORGEWING_MODEL.
 *
 * Ask calls only a model listed here for its contract. An unqualified model
 * is refused before any context is built, budget reserved or provider called;
 * there is no fallback to another model.
 *
 * Model selection, in order:
 * 1. the operator's explicit ForgeWing selection, when it is approved here;
 * 2. FORGEWING_PROJECT_ASK_MODEL, the Ask pin (rollback: pin claude-sonnet-4-6);
 * 3. PROJECT_ASK_DEFAULT_MODEL, Sonnet 5.5.
 * The shared ANTHROPIC_MODEL no longer selects Ask's model (2026-12-04): a
 * global variable must not silently hold Ask on, or move it off, its default.
 */

import { isForgewingModelAvailable } from '@/lib/server/ai/forgewingModelAvailability';

/**
 * Provenance: Ask's gate policy was declared `production_qualified` with the
 * `project_ask_v1` request contract on `claude-sonnet-4-6` (commit 273f531,
 * 2026-10-06). On 2026-12-04 the owner directed Sonnet 5.5 as EightForge's
 * default and Opus 5.5 as the explicitly selectable advanced-reasoning model.
 * The request is Claude 5 compatible (model-aware sampling, d98d066); the route
 * enforces the exact returned model, a complete response and usage, and the
 * answer stays a read-only explanation over scoped canonical context. Sonnet
 * 4.6 stays approved as the rollback pin. Order is presentation order.
 */
export const PROJECT_ASK_DEFAULT_MODEL = 'claude-sonnet-5-5';
export const PROJECT_ASK_QUALIFIED_MODELS: readonly string[] = Object.freeze([
  'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-sonnet-4-6',
]);

/**
 * The operator-guidance request contract (`project_ask_operator_guidance_v1`:
 * structured recommendation, deterministic evidence reading, validated answer)
 * runs beneath every Ask gate on Ask's own qualified model, and has its own
 * switch because it is a different request shape from `project_ask_v1`. Off
 * unless set: with it off, guidance answers from evidence alone and no provider
 * is called. It never widens Ask; both must say yes.
 */
export const PROJECT_ASK_GUIDANCE_ENABLED_ENV = 'FORGEWING_PROJECT_ASK_GUIDANCE_ENABLED';

export function isProjectAskGuidanceProviderEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env[PROJECT_ASK_GUIDANCE_ENABLED_ENV] === '1';
}

export type ProjectAskModelResolution = Readonly<{
  model: string;
  source: 'requested' | 'FORGEWING_PROJECT_ASK_MODEL' | 'default';
  qualified: boolean;
}>;

export function resolveProjectAskModel(env: Readonly<Record<string, string | undefined>> = process.env,
  requestedModel?: string): ProjectAskModelResolution {
  const pinned = env.FORGEWING_PROJECT_ASK_MODEL?.trim();
  const requested = requestedModel?.trim();
  const model = requested || pinned || PROJECT_ASK_DEFAULT_MODEL;
  return {
    model,
    source: requested ? 'requested' : pinned ? 'FORGEWING_PROJECT_ASK_MODEL' : 'default',
    qualified: isForgewingModelAvailable(model, PROJECT_ASK_QUALIFIED_MODELS, env),
  };
}

/**
 * Operator Guidance's own model set. Guidance is a different request contract
 * (`project_ask_operator_guidance_v1`) and was approved only on the model Ask
 * allowed before 2026-12-04, Sonnet 4.6, which is also the model its
 * qualification harness targets (GUIDANCE_QUALIFICATION_MODEL). Widening Ask to
 * Sonnet 5.5 and Opus 5.5 does not widen guidance: a model joins this list only
 * with guidance's own qualification evidence.
 */
export const OPERATOR_GUIDANCE_DEFAULT_MODEL = 'claude-sonnet-4-6';
export const OPERATOR_GUIDANCE_QUALIFIED_MODELS: readonly string[] = Object.freeze(['claude-sonnet-4-6']);

/**
 * Guidance's model: the operator's explicit selection, else its own default.
 * The Ask pin and Ask's default never move it. An explicit selection outside
 * the guidance set resolves unqualified and is refused, never swapped.
 */
export function resolveOperatorGuidanceModel(env: Readonly<Record<string, string | undefined>> = process.env,
  requestedModel?: string): ProjectAskModelResolution {
  const requested = requestedModel?.trim();
  const model = requested || OPERATOR_GUIDANCE_DEFAULT_MODEL;
  return {
    model,
    source: requested ? 'requested' : 'default',
    qualified: isForgewingModelAvailable(model, OPERATOR_GUIDANCE_QUALIFIED_MODELS, env),
  };
}
