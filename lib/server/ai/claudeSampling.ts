import { forgewingSamplingParameters } from '@/lib/server/ai/forgewingModelRegistry';

/**
 * Claude 5 and later reject sampling parameters, including `temperature: 0`.
 * Registered models follow their registry profile; any other identifier
 * follows its generation (lib/server/ai/forgewingModelRegistry.ts).
 */
export function getClaudeSamplingParameters(model: string): { temperature?: 0 } {
  return forgewingSamplingParameters(model);
}
