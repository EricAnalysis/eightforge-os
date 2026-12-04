import { PROJECT_ASK_QUALIFIED_MODELS, resolveProjectAskModel } from '@/lib/server/ai/askModel';
import { FORGEWING_GENERAL_QUALIFIED_MODELS, forgewingGeneralActivation }
  from '@/lib/server/ai/forgewingGeneralPolicy';
import { isForgewingModelAvailable } from '@/lib/server/ai/forgewingModelAvailability';

const PRESENTATION = Object.freeze([
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5 — advanced reasoning' },
  { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
] as const);

/** Presentation only. Each actual capability route checks its own allowlist again. */
export function approvedForgewingModelOptions(
  env: Readonly<Record<string, string | undefined>> = process.env,
  approved: Readonly<{ ask: readonly string[]; general: readonly string[] }> = {
    ask: PROJECT_ASK_QUALIFIED_MODELS, general: FORGEWING_GENERAL_QUALIFIED_MODELS,
  },
) {
  const general = forgewingGeneralActivation(env) === 'enabled';
  const options = PRESENTATION.flatMap((item) => {
    const capabilities = [
      ...(isForgewingModelAvailable(item.id, approved.ask, env) ? ['project_ask'] : []),
      ...(general && isForgewingModelAvailable(item.id, approved.general, env)
        ? ['general_investigation'] : []),
    ];
    return capabilities.length ? [{ ...item, capabilities }] : [];
  });
  const configured = resolveProjectAskModel(env);
  return { defaultModel: isForgewingModelAvailable(configured.model, approved.ask, env)
    ? configured.model : null, options };
}
