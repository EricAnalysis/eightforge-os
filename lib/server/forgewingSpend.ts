import {
  FORGEWING_ACTIVE_MODELS, forgewingModelProfile,
} from '@/lib/server/ai/forgewingModelRegistry';

/**
 * Model-aware money for the existing ForgeWing reservation ledger. Prices come
 * only from the model registry. A reservation holds a conservative estimate;
 * when a call records its usage, that actual cost replaces the estimate in the
 * spend window. A call with no recorded usage (failed, interrupted, connection
 * lost) keeps the estimate, because what the provider billed is unknown.
 * Costs are integer micro-dollars.
 */

export const FORGEWING_DEFAULT_DAILY_SPEND_CAP_USD = 10;
const MAXIMUM_DAILY_SPEND_CAP_USD = 1_000;

/** Per organization, trailing 24 hours, across workflows that reserve with a cost. */
export function readForgewingDailySpendCapMicros(
  env: Readonly<Record<string, string | undefined>> = process.env): number {
  const raw = env.FORGEWING_DAILY_SPEND_CAP_USD?.trim();
  const parsed = raw ? Number(raw) : FORGEWING_DEFAULT_DAILY_SPEND_CAP_USD;
  const usd = Number.isFinite(parsed) && parsed >= 0 && parsed <= MAXIMUM_DAILY_SPEND_CAP_USD
    ? parsed : FORGEWING_DEFAULT_DAILY_SPEND_CAP_USD;
  return Math.round(usd * 1_000_000);
}

/** The model's registry price; an unknown model is priced as the dearest active one. */
function pricing(model: string | null | undefined) {
  const known = model ? forgewingModelProfile(model) : null;
  if (known) return known.pricing;
  return FORGEWING_ACTIVE_MODELS.map((id) => forgewingModelProfile(id)!.pricing)
    .reduce((dearest, next) => next.outputUsdPerMtok > dearest.outputUsdPerMtok ? next : dearest);
}

/** One USD per million tokens is one micro-dollar per token. */
export function forgewingCostMicros(model: string | null | undefined, inputTokens: number,
  outputTokens: number): number {
  const price = pricing(model);
  return Math.ceil(inputTokens * price.inputUsdPerMtok + outputTokens * price.outputUsdPerMtok);
}

/** Conservative per-call token bounds by budget workflow, sized above observed requests. */
const RESERVATION_BOUNDS: Readonly<Record<string, readonly [inputTokens: number, outputTokens: number]>> =
  Object.freeze({
    priced_value_reading: [5_000, 1_200],
    project_ask: [30_000, 2_400],
    case_investigation: [20_000, 1_500],
    extraction_investigation: [60_000, 2_400],
    engineering_investigation: [60_000, 2_000],
    extraction_shadow: [100_000, 2_000],
    extraction_recovery: [20_000, 600],
  });

export function forgewingReservationCostMicros(workflow: string, model?: string | null): number {
  const [input, output] = RESERVATION_BOUNDS[workflow] ?? [100_000, 26_000];
  return forgewingCostMicros(model, input, output);
}
