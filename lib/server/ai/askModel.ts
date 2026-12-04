/**
 * Project Ask's own model compatibility (census D3). Fail closed.
 * "Compatible" means Ask's request contract supports the model; it is not a
 * behavioral qualification and does not make Ask available.
 *
 * Ask is a separate production capability with its own request contract
 * (`project_ask_v1`: the system prompt in askProject.ts, the project context,
 * 1,200 output tokens, model-aware sampling, 45 s / no retries). It does NOT
 * use the Forgewing structured-task list (FORGEWING_COMPATIBLE_MODELS):
 * Ask may legitimately run a different model than FORGEWING_MODEL.
 *
 * Ask calls only a model listed here for its contract. An unqualified model
 * is refused before any context is built, budget reserved or provider called;
 * there is no fallback to another model.
 *
 * Model selection, in order:
 * 1. the operator's explicit ForgeWing selection, when it is approved here;
 * 2. FORGEWING_PROJECT_ASK_MODEL, the Ask pin (an active model only);
 * 3. PROJECT_ASK_DEFAULT_MODEL, Sonnet 5.5.
 * The shared ANTHROPIC_MODEL no longer selects Ask's model (2026-12-04): a
 * global variable must not silently hold Ask on, or move it off, its default.
 */

import { isForgewingModelAvailable } from '@/lib/server/ai/forgewingModelAvailability';
import { FORGEWING_ACTIVE_MODELS, FORGEWING_DEFAULT_MODEL_ID } from '@/lib/server/ai/forgewingModelRegistry';

/**
 * Provenance: Ask's gate policy was declared `production_qualified` with the
 * `project_ask_v1` request contract on `claude-sonnet-4-6` (commit 273f531,
 * 2026-10-06). On 2026-12-04 the owner directed Sonnet 5.5 as EightForge's
 * default and Opus 5.5 as the explicitly selectable advanced-reasoning model.
 * The request is Claude 5 compatible (model-aware sampling, d98d066); the route
 * enforces the exact returned model, a complete response and usage, and the
 * answer stays a read-only explanation over scoped canonical context. The
 * 2026-12-04 migration directive retired Sonnet 4.6: the list is the model
 * registry's active models. Order is presentation order.
 */
export const PROJECT_ASK_DEFAULT_MODEL = FORGEWING_DEFAULT_MODEL_ID;
export const PROJECT_ASK_COMPATIBLE_MODELS: readonly string[] = FORGEWING_ACTIVE_MODELS;
/** @deprecated Historical name: lists compatible models, not behaviorally qualified ones. */
export const PROJECT_ASK_QUALIFIED_MODELS: readonly string[] = PROJECT_ASK_COMPATIBLE_MODELS;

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
    qualified: isForgewingModelAvailable(model, PROJECT_ASK_COMPATIBLE_MODELS, env),
  };
}

/**
 * Operator Guidance's own model set and default. Guidance is a different
 * request contract (`project_ask_operator_guidance_v1`) with its own switch
 * (PROJECT_ASK_GUIDANCE_ENABLED_ENV, off unless set) and its own resolver, so
 * the Ask pin never moves it. Its historical qualification results (v1 VOID,
 * v2 FAILED, on Sonnet 4.6) stand. The 2026-12-04 migration directive retired
 * Sonnet 4.6 and made guidance compatible with the active models; the switch
 * still decides whether a provider is called at all.
 */
export const OPERATOR_GUIDANCE_DEFAULT_MODEL = FORGEWING_DEFAULT_MODEL_ID;
export const OPERATOR_GUIDANCE_COMPATIBLE_MODELS: readonly string[] = FORGEWING_ACTIVE_MODELS;
/** @deprecated Historical name: lists compatible models, not behaviorally qualified ones. */
export const OPERATOR_GUIDANCE_QUALIFIED_MODELS: readonly string[] = OPERATOR_GUIDANCE_COMPATIBLE_MODELS;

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
    qualified: isForgewingModelAvailable(model, OPERATOR_GUIDANCE_COMPATIBLE_MODELS, env),
  };
}
