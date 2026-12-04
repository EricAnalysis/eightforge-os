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
 * Compatibility is not availability. A model listed here as active can run
 * every ForgeWing capability. Whether a capability runs at all is decided
 * separately, by its own activation switches, code ceilings, entitlement,
 * data policy and budget, none of which this file touches.
 *
 * Pure module: no server, database or provider imports.
 */

export type ClaudeAdaptiveThinking = { type: 'adaptive' };
/** Provider-supported wire shape the SDK typings predate; callers cast the body narrowly. */
export type ClaudeBetweenToolsThinking = { type: 'between_tools' };
export type ClaudeThinkingParameter = ClaudeAdaptiveThinking | ClaudeBetweenToolsThinking;
export type ClaudeEffort = 'low' | 'medium' | 'high';

export type RegisteredModelProfile = Readonly<{
  id: string;
  label: string;
  provider: 'anthropic';
  /** default and alternative are offered; retired is refused everywhere. */
  role: 'default' | 'alternative' | 'retired';
  /** Claude 5 rejects every sampling parameter, including temperature 0. */
  sampling: 'provider_default' | 'temperature_zero';
  /** Reasoning per request shape; null sends no thinking parameter. */
  reasoning: Readonly<{
    /** Single-shot structured-output tasks (shadow tasks, Recovery V2, assessments, case investigation). */
    structured: ClaudeAdaptiveThinking | null;
    structuredEffort: ClaudeEffort | null;
    /** Evidence investigation over a bounded context (Extraction Investigator). */
    investigation: ClaudeBetweenToolsThinking | null;
    /** One rendered image read into a structured value (Value Reading). */
    imageReading: ClaudeBetweenToolsThinking | null;
  }>;
  /**
   * Output allowances. Reasoning shares max_tokens on Claude 5, so these are
   * sized for reasoning plus answer: 800 truncated 3/11 real structured-task
   * calls and 400 truncated 40/48 Recovery V2 calls on Sonnet 5.5.
   */
  outputTokens: Readonly<{ structuredTask: number; imageReading: number }>;
  /** Default per-call timeouts where the environment sets none. */
  timeouts: Readonly<{ structuredTaskMs: number }>;
  pricing: Readonly<{ inputUsdPerMtok: number; outputUsdPerMtok: number }>;
}>;

const CLAUDE_5_REQUEST = Object.freeze({
  sampling: 'provider_default' as const,
  reasoning: Object.freeze({
    structured: Object.freeze({ type: 'adaptive' as const }),
    structuredEffort: 'low' as const,
    investigation: Object.freeze({ type: 'between_tools' as const }),
    imageReading: Object.freeze({ type: 'between_tools' as const }),
  }),
  outputTokens: Object.freeze({ structuredTask: 2_000, imageReading: 500 }),
  // The operational policy bounds shadow-task timeouts at 8000 ms; 3000 timed out Sonnet 5.5.
  timeouts: Object.freeze({ structuredTaskMs: 8_000 }),
});

export const FORGEWING_REGISTERED_MODELS: Readonly<Record<string, RegisteredModelProfile>> = Object.freeze({
  'claude-sonnet-5-5': Object.freeze({
    id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', provider: 'anthropic', role: 'default',
    ...CLAUDE_5_REQUEST, pricing: Object.freeze({ inputUsdPerMtok: 2, outputUsdPerMtok: 10 }),
  }),
  'claude-opus-5-5': Object.freeze({
    id: 'claude-opus-5-5', label: 'Opus 5.5 — advanced reasoning', provider: 'anthropic', role: 'alternative',
    ...CLAUDE_5_REQUEST, pricing: Object.freeze({ inputUsdPerMtok: 4, outputUsdPerMtok: 20 }),
  }),
  // Retired 2026-12-04. Kept so historical evidence still resolves; refused for execution.
  'claude-sonnet-4-6': Object.freeze({
    id: 'claude-sonnet-4-6', label: 'Sonnet 4.6 (retired)', provider: 'anthropic', role: 'retired',
    sampling: 'temperature_zero',
    reasoning: Object.freeze({ structured: null, structuredEffort: null, investigation: null, imageReading: null }),
    outputTokens: Object.freeze({ structuredTask: 800, imageReading: 300 }),
    timeouts: Object.freeze({ structuredTaskMs: 3_000 }),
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
export function forgewingThinkingParameter(model: string, shape: 'structured'): { thinking?: ClaudeAdaptiveThinking };
export function forgewingThinkingParameter(model: string, shape: 'investigation' | 'imageReading'):
  { thinking?: ClaudeBetweenToolsThinking };
export function forgewingThinkingParameter(
  model: string,
  shape: 'structured' | 'investigation' | 'imageReading',
): { thinking?: ClaudeThinkingParameter } {
  const thinking = forgewingModelProfile(model)?.reasoning[shape] ?? null;
  return thinking ? { thinking: { ...thinking } } : {};
}

/** The effort setting for structured requests, or nothing. */
export function forgewingStructuredEffort(model: string): { effort?: ClaudeEffort } {
  const effort = forgewingModelProfile(model)?.reasoning.structuredEffort ?? null;
  return effort ? { effort } : {};
}

/** A model's output allowance for a request shape, else the caller's legacy value. */
export function forgewingOutputTokens(model: string, shape: keyof RegisteredModelProfile['outputTokens'],
  legacy: number): number {
  const profile = forgewingModelProfile(model);
  return profile && profile.role !== 'retired' ? profile.outputTokens[shape] : legacy;
}
