import { describe, expect, it } from 'vitest';

import { classifyProviderFailure, providerTransportErrorCode } from '@/lib/server/ai/providerFailure';
import { forgewingCostMicros, readForgewingDailySpendCapMicros } from '@/lib/server/forgewingSpend';

describe('ForgeWing spend and transport failures', () => {
  it('prices by the registry model, and an unknown model as the dearest active one', () => {
    expect(forgewingCostMicros('claude-sonnet-5-5', 1_000, 100)).toBe(3_000);
    expect(forgewingCostMicros('claude-opus-5-5', 1_000, 100)).toBe(6_000);
    expect(forgewingCostMicros(null, 1_000, 100)).toBe(6_000);
  });

  it('keeps a bounded daily cap, defaulting on anything invalid', () => {
    expect(readForgewingDailySpendCapMicros({})).toBe(10_000_000);
    expect(readForgewingDailySpendCapMicros({ FORGEWING_DAILY_SPEND_CAP_USD: '0' })).toBe(0);
    expect(readForgewingDailySpendCapMicros({ FORGEWING_DAILY_SPEND_CAP_USD: '-1' })).toBe(10_000_000);
  });

  it('separates a lost connection from a timeout and from other provider failures', () => {
    const lost = Object.assign(new Error('Connection error.'), { cause: { cause: { code: 'ECONNRESET' } } });
    expect(classifyProviderFailure(lost)).toBe('provider_connection_failed');
    expect(providerTransportErrorCode(lost)).toBe('ECONNRESET');
    expect(classifyProviderFailure(new Error('provider_timeout'))).toBe('provider_timeout');
    expect(classifyProviderFailure(new Error('provider_refusal'))).toBe('provider_failed');
  });
});
