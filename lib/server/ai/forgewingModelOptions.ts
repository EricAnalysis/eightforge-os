import { PROJECT_ASK_COMPATIBLE_MODELS, resolveProjectAskModel } from '@/lib/server/ai/askModel';
import { FORGEWING_GENERAL_COMPATIBLE_MODELS, forgewingGeneralActivation }
  from '@/lib/server/ai/forgewingGeneralPolicy';
import { isForgewingModelAvailable } from '@/lib/server/ai/forgewingModelAvailability';
import { FORGEWING_ACTIVE_MODELS, forgewingModelProfile } from '@/lib/server/ai/forgewingModelRegistry';

/** The registry's active models, default first. Retired models are never offered. */
const PRESENTATION = Object.freeze(FORGEWING_ACTIVE_MODELS.map((id) => ({ id, label: forgewingModelProfile(id)!.label })));

/** Presentation only. Each actual capability route checks its own allowlist again. */
export function approvedForgewingModelOptions(
  env: Readonly<Record<string, string | undefined>> = process.env,
  approved: Readonly<{ ask: readonly string[]; general: readonly string[] }> = {
    ask: PROJECT_ASK_COMPATIBLE_MODELS, general: FORGEWING_GENERAL_COMPATIBLE_MODELS,
  },
) {
  const general = forgewingGeneralActivation(env) === 'enabled';
  const configured = resolveProjectAskModel(env);
  const options = PRESENTATION.flatMap((item) => {
    const capabilities = [
      ...(isForgewingModelAvailable(item.id, approved.ask, env) ? ['project_ask'] : []),
      ...(general && isForgewingModelAvailable(item.id, approved.general, env)
        ? ['general_investigation'] : []),
    ];
    return capabilities.length ? [{ ...item, capabilities }] : [];
  });
  return { defaultModel: isForgewingModelAvailable(configured.model, approved.ask, env)
    ? configured.model : null, options };
}
