/** Emergency suspension is configuration; retirement is a reviewed code change. Neither grants approval. */
export const FORGEWING_RETIRED_MODELS: readonly string[] = Object.freeze([]);

export function isForgewingModelAvailable(
  model: string,
  approvedModels: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  retiredModels: readonly string[] = FORGEWING_RETIRED_MODELS,
): boolean {
  const id = model.trim();
  if (!approvedModels.includes(id) || retiredModels.includes(id)) return false;
  const suspended = (env.FORGEWING_SUSPENDED_MODELS ?? '').split(',').map((item) => item.trim());
  return !suspended.includes(id);
}

export function isForgewingModelSuspendedOrRetired(
  model: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const id = model.trim();
  return FORGEWING_RETIRED_MODELS.includes(id)
    || (env.FORGEWING_SUSPENDED_MODELS ?? '').split(',').some((item) => item.trim() === id);
}
