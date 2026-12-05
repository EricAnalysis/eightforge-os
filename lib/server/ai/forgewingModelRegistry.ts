/**
 * ForgeWing model registry (2026-12-04 owner migration directive).
 *
 * The one place that knows what is specific to a model: its role, how a
 * request to it is shaped (sampling, reasoning), how much output and time
 * it needs, and what it costs. Capability code asks this registry; it never
 * compares model identifiers itself. Adding a model means adding one entry
 * here (and, where a capability should offer it, nothing else: every
 * capability's compatible list is FORGEWING_ACTIVE_MODELS).
 *
 * Compatibility is not qualification and not availability. An active model
 * here is one ForgeWing's shared request infrastructure can address for every
 * capability (its request shapes, limits and prices are recorded below). That
 * says nothing about how well it performs a task: behavioral qualification is
 * per capability and recorded in its own evidence. Whether a capability runs
 * at all is decided separately, by its own activation switches, code ceilings,
 * entitlement, data policy and budget, none of which this file touches.
 *
 * Pure module: no server, database or provider imports.
 */

export type ClaudeAdaptiveThinking = { type: 'adaptive' };
/**
 * Thinking off between tool calls, the only way to turn reasoning off on
 * Sonnet 5.5 (`disabled` is rejected there). Only Sonnet 5.5 accepts it: Opus
 * 5.5 rejects it, so it may appear only in a Sonnet 5.5 profile. Provider
 * wire shape the SDK typings predate; callers cast the body narrowly.
 */
export type ClaudeBetweenToolsThinking = { type: 'between_tools' };
export type ClaudeThinkingParameter = ClaudeAdaptiveThinking | ClaudeBetweenToolsThinking;
export type ClaudeEffort = 'low' | 'medium' | 'high';

/**
 * The request shapes ForgeWing sends. Each capability names its shape; the
 * registry decides, per model, the reasoning that shape gets.
 *   structured           single-shot structured shadow tasks, assessments, case investigation
 *   recoveryCandidateV2  Recovery V2: choose one supplied candidate (a tiny selection answer)
 *   investigation        evidence investigation over a bounded context (Extraction Investigator)
 *   imageReading         one rendered image read into a structured value (Value Reading)
 */
export type ModelRequestShape = 'structured' | 'recoveryCandidateV2' | 'investigation' | 'imageReading';

export type ModelShapeReasoning = Readonly<{
  /** null sends no thinking parameter (the model's own default). */
  thinking: ClaudeThinkingParameter | null;
  /** output_config.effort; null sends none (the model's own default). */
  effort: ClaudeEffort | null;
}>;

export type RegisteredModelProfile = Readonly<{
  id: string;
  label: string;
  provider: 'anthropic';
  /** default and alternative are offered; retired is refused everywhere. */
  role: 'default' | 'alternative' | 'retired';
  /** Claude 5 rejects every sampling parameter, including temperature 0. */
  sampling: 'provider_default' | 'temperature_zero';
  reasoning: Readonly<Record<ModelRequestShape, ModelShapeReasoning>>;
  /**
   * Output allowances (the model x capability default). Reasoning shares
   * max_tokens on Claude 5, so an allowance covers reasoning plus answer: 800
   * truncated 3/11 real structured-task calls and 400 truncated 40/48 Recovery
   * V2 calls on Sonnet 5.5 with adaptive thinking. An operator's lower
   * FORGEWING_MAX_OUTPUT_TOKENS and the operational hard bound both still cap
   * these (the ForgeWing runtime model config).
   */
  outputTokens: Readonly<{ structuredTask: number; recoveryCandidateV2: number; imageReading: number }>;
  /** Default per-call timeouts, capped by the operator's value and the operational hard bound. */
  timeouts: Readonly<{ structuredTaskMs: number; recoveryCandidateV2Ms: number }>;
  pricing: Readonly<{ inputUsdPerMtok: number; outputUsdPerMtok: number }>;
}>;

const ADAPTIVE_LOW: ModelShapeReasoning = Object.freeze({
  thinking: Object.freeze({ type: 'adaptive' as const }), effort: 'low' as const,
});
const THINKING_OFF: ModelShapeReasoning = Object.freeze({
  thinking: Object.freeze({ type: 'between_tools' as const }), effort: null,
});

/*
 * Recovery V2 (2026-12-04 corrective directive). The answer is one supplied
 * candidate id, a confidence and a short code: complete v13 answers were
 * 110-124 output tokens. With adaptive thinking, reasoning ran past 400 tokens
 * on 40 of 48 calls. So Recovery V2 gets its own shape:
 *   - Sonnet 5.5: thinking off (between_tools). 600 tokens is about five times
 *     the largest complete answer.
 *   - Opus 5.5: thinking cannot be turned off, so adaptive at low effort, with
 *     the same 600-token allowance and 8 s bound. Unmeasured: the migration
 *     live check measures both before any activation decision.
 */
export const RECOVERY_V2_OUTPUT_TOKENS = 600;

/**
 * V1 execution ceiling for one ordinary ForgeWing provider request (2026-12-04
 * owner directive: correctness and completeness before speed). It only stops a
 * stalled request; a completed answer is never failed for being slow. Longer
 * workflow contracts (Workflow Assessment) keep their own bounds, and a host's
 * function duration still applies.
 */
export const FORGEWING_AI_REQUEST_TIMEOUT_MS = 180_000;
export const RECOVERY_V2_TIMEOUT_MS = FORGEWING_AI_REQUEST_TIMEOUT_MS;

/** The ceiling, which FORGEWING_AI_REQUEST_TIMEOUT_MS may lower (1,000 ms or more). */
export function forgewingAiRequestTimeoutMs(
  env: Readonly<Record<string, string | undefined>> = process.env): number {
  const configured = Number(env.FORGEWING_AI_REQUEST_TIMEOUT_MS);
  return Number.isSafeInteger(configured) && configured >= 1_000 && configured <= FORGEWING_AI_REQUEST_TIMEOUT_MS
    ? configured : FORGEWING_AI_REQUEST_TIMEOUT_MS;
}

export const FORGEWING_REGISTERED_MODELS: Readonly<Record<string, RegisteredModelProfile>> = Object.freeze({
  'claude-sonnet-5-5': Object.freeze({
    id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', provider: 'anthropic', role: 'default',
    sampling: 'provider_default',
    reasoning: Object.freeze({
      structured: ADAPTIVE_LOW,
      recoveryCandidateV2: THINKING_OFF,
      // The shape measured in the preserved Investigator and value-reading campaigns.
      investigation: THINKING_OFF,
      imageReading: THINKING_OFF,
    }),
    outputTokens: Object.freeze({ structuredTask: 2_000, recoveryCandidateV2: RECOVERY_V2_OUTPUT_TOKENS, imageReading: 500 }),
    timeouts: Object.freeze({ structuredTaskMs: FORGEWING_AI_REQUEST_TIMEOUT_MS, recoveryCandidateV2Ms: RECOVERY_V2_TIMEOUT_MS }),
    pricing: Object.freeze({ inputUsdPerMtok: 2, outputUsdPerMtok: 10 }),
  }),
  'claude-opus-5-5': Object.freeze({
    id: 'claude-opus-5-5', label: 'Opus 5.5 — advanced reasoning', provider: 'anthropic', role: 'alternative',
    sampling: 'provider_default',
    // Opus 5.5 rejects between_tools and disabled thinking, and its default
    // effort is medium: every shape is adaptive at low effort, set explicitly.
    reasoning: Object.freeze({
      structured: ADAPTIVE_LOW,
      recoveryCandidateV2: ADAPTIVE_LOW,
      investigation: ADAPTIVE_LOW,
      imageReading: ADAPTIVE_LOW,
    }),
    // Image reading reasons on Opus, so its allowance covers reasoning plus the answer.
    outputTokens: Object.freeze({ structuredTask: 2_000, recoveryCandidateV2: RECOVERY_V2_OUTPUT_TOKENS, imageReading: 1_200 }),
    timeouts: Object.freeze({ structuredTaskMs: FORGEWING_AI_REQUEST_TIMEOUT_MS, recoveryCandidateV2Ms: RECOVERY_V2_TIMEOUT_MS }),
    pricing: Object.freeze({ inputUsdPerMtok: 4, outputUsdPerMtok: 20 }),
  }),
  // Retired 2026-12-04. Kept so historical evidence still resolves; refused for execution.
  'claude-sonnet-4-6': Object.freeze({
    id: 'claude-sonnet-4-6', label: 'Sonnet 4.6 (retired)', provider: 'anthropic', role: 'retired',
    sampling: 'temperature_zero',
    reasoning: Object.freeze({
      structured: Object.freeze({ thinking: null, effort: null }),
      recoveryCandidateV2: Object.freeze({ thinking: null, effort: null }),
      investigation: Object.freeze({ thinking: null, effort: null }),
      imageReading: Object.freeze({ thinking: null, effort: null }),
    }),
    outputTokens: Object.freeze({ structuredTask: 800, recoveryCandidateV2: 400, imageReading: 300 }),
    timeouts: Object.freeze({ structuredTaskMs: 3_000, recoveryCandidateV2Ms: 3_000 }),
    pricing: Object.freeze({ inputUsdPerMtok: 3, outputUsdPerMtok: 15 }),
  }),
});

export const FORGEWING_DEFAULT_MODEL_ID = 'claude-sonnet-5-5';
export const FORGEWING_ALTERNATIVE_MODEL_ID = 'claude-opus-5-5';

/** Every model a capability may run, default first. */
export const FORGEWING_ACTIVE_MODELS: readonly string[] = Object.freeze(
  Object.values(FORGEWING_REGISTERED_MODELS)
    .filter((profile) => profile.role !== 'retired')
    .sort((left, right) => Number(right.role === 'default') - Number(left.role === 'default'))
    .map((profile) => profile.id),
);

/** Refused for execution whatever any list or pin says. */
export const FORGEWING_RETIRED_MODEL_IDS: readonly string[] = Object.freeze(
  Object.values(FORGEWING_REGISTERED_MODELS).filter((profile) => profile.role === 'retired').map((profile) => profile.id),
);

export function forgewingModelProfile(model: string): RegisteredModelProfile | null {
  return FORGEWING_REGISTERED_MODELS[model.trim()] ?? null;
}

/**
 * Sampling parameters for a request. Registered models follow their profile;
 * an unregistered identifier follows its generation (Claude 4.7 and 5+ reject
 * sampling parameters), so a new model is never sent a rejected parameter.
 */
export function forgewingSamplingParameters(model: string): { temperature?: 0 } {
  const profile = forgewingModelProfile(model);
  if (profile) return profile.sampling === 'temperature_zero' ? { temperature: 0 } : {};
  const version = /^claude-[a-z]+-(\d+)(?:-(\d+))?(?:-|$)/u.exec(model.trim().toLowerCase());
  const major = Number(version?.[1]);
  const minor = Number(version?.[2] ?? 0);
  return major >= 5 || (major === 4 && minor >= 7) ? {} : { temperature: 0 };
}

/** The thinking parameter for a request shape, or nothing. */
export function forgewingThinkingParameter(model: string, shape: ModelRequestShape):
  { thinking?: ClaudeThinkingParameter } {
  const thinking = forgewingModelProfile(model)?.reasoning[shape].thinking ?? null;
  return thinking ? { thinking: { ...thinking } } : {};
}

/** The output_config.effort setting for a request shape, or nothing. */
export function forgewingEffort(model: string, shape: ModelRequestShape): { effort?: ClaudeEffort } {
  const effort = forgewingModelProfile(model)?.reasoning[shape].effort ?? null;
  return effort ? { effort } : {};
}

/** The effort setting for structured requests, or nothing. */
export function forgewingStructuredEffort(model: string): { effort?: ClaudeEffort } {
  return forgewingEffort(model, 'structured');
}

/**
 * A model's output allowance for a request shape, else the caller's legacy
 * value. This is the registry default only: modelConfig.ts applies the
 * operator's cap and the operational hard bound on top of it.
 */
export function forgewingOutputTokens(model: string, shape: keyof RegisteredModelProfile['outputTokens'],
  legacy: number): number {
  const profile = forgewingModelProfile(model);
  return profile && profile.role !== 'retired' ? profile.outputTokens[shape] : legacy;
}

/** A model's default timeout for a request shape, else the caller's legacy value. */
export function forgewingTimeoutMs(model: string, shape: keyof RegisteredModelProfile['timeouts'],
  legacy: number): number {
  const profile = forgewingModelProfile(model);
  return profile && profile.role !== 'retired' ? profile.timeouts[shape] : legacy;
}
