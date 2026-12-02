import { describe, expect, it } from 'vitest';
import { CampaignBudget, costUsd, type Capability } from './budget';

const caps: Record<Capability, number> = { project_ask: 2, extraction_investigation: 1,
  value_reading: 0, case_investigation: 0, extraction_recovery: 0 };
const prices = { 'claude-sonnet-5-5': { inputUsdPerMtok: 2, outputUsdPerMtok: 10 } };
const ask = { id: 'ask-1', capability: 'project_ask' as const, model: 'claude-sonnet-5-5',
  maxInputTokens: 1_000_000, maxOutputTokens: 100_000 };

describe('local AI qualification campaign budget', () => {
  it('reserves worst-case before a call and settles only valid measured usage', () => {
    const budget = new CampaignBudget(14, caps, prices);
    expect(budget.reserve(ask)).toBe(3);
    expect(budget.spentOrReservedUsd).toBe(3);
    expect(budget.settle({ inputTokens: 1000, outputTokens: 100, returnedModel: ask.model }))
      .toMatchObject({ status: 'completed', actualUsd: 0.003 });
    expect(budget.spentOrReservedUsd).toBeCloseTo(0.003);
  });

  it('refuses a call that could cross the campaign ceiling before execution', () => {
    const budget = new CampaignBudget(2, caps, prices);
    expect(() => budget.reserve(ask)).toThrow('campaign_spend_ceiling');
    expect(budget.records).toHaveLength(0);
  });

  it('enforces independent capability limits and one pending reservation', () => {
    const budget = new CampaignBudget(14, caps, prices);
    budget.reserve(ask);
    expect(() => budget.reserve({ ...ask, id: 'ask-2' })).toThrow('reservation_pending');
    budget.settle({ inputTokens: 1, outputTokens: 1, returnedModel: ask.model });
    budget.reserve({ ...ask, id: 'ask-2' });
    budget.settle({ inputTokens: 1, outputTokens: 1, returnedModel: ask.model });
    expect(() => budget.reserve({ ...ask, id: 'ask-3' })).toThrow('capability_call_cap');
  });

  it.each([
    [null, 'usage_missing'],
    [{ inputTokens: 1, outputTokens: 1, returnedModel: 'other' }, 'model_mismatch'],
    [{ inputTokens: 1_000_001, outputTokens: 1, returnedModel: ask.model }, 'usage_out_of_bounds'],
  ] as const)('charges reservation and halts on untrusted usage %#', (usage, status) => {
    const budget = new CampaignBudget(14, caps, prices);
    budget.reserve(ask);
    expect(budget.settle(usage)).toMatchObject({ status });
    expect(budget.spentOrReservedUsd).toBe(3);
    expect(() => budget.reserve({ ...ask, id: 'ask-2' })).toThrow('campaign_halted');
  });

  it('rejects unknown model prices and invalid token limits', () => {
    const budget = new CampaignBudget(14, caps, prices);
    expect(() => budget.reserve({ ...ask, model: 'unpriced' })).toThrow('unpriced_or_unbounded_request');
    expect(() => budget.reserve({ ...ask, maxInputTokens: 0 })).toThrow('unpriced_or_unbounded_request');
    expect(() => costUsd(prices['claude-sonnet-5-5'], -1, 2)).toThrow('invalid_pricing_or_tokens');
  });

  it('records actual cost above a false bound and stops instead of hiding the overrun', () => {
    const budget = new CampaignBudget(14, caps, prices);
    budget.reserve(ask);
    const record = budget.settle({ inputTokens: 2_000_000, outputTokens: 100_000,
      returnedModel: ask.model });
    expect(record).toMatchObject({ status: 'usage_out_of_bounds', actualUsd: 5 });
    expect(budget.spentOrReservedUsd).toBe(5);
  });
});
