/** Local qualification spend control. No provider client, database, or credentials. */
export type Capability = 'project_ask' | 'extraction_investigation' | 'value_reading'
  | 'case_investigation' | 'extraction_recovery';
export const CAPABILITIES: readonly Capability[] = [
  'project_ask', 'extraction_investigation', 'value_reading', 'case_investigation', 'extraction_recovery',
] as const;

export type Price = Readonly<{ inputUsdPerMtok: number; outputUsdPerMtok: number }>;
export type CaseBudget = Readonly<{
  id: string;
  capability: Capability;
  model: string;
  maxInputTokens: number;
  maxOutputTokens: number;
}>;
export type Usage = Readonly<{ inputTokens: number; outputTokens: number; returnedModel: string }>;
export type BudgetRecord = Readonly<{
  id: string;
  capability: Capability;
  model: string;
  reservedUsd: number;
  actualUsd: number | null;
  usage: Usage | null;
  status: 'completed' | 'usage_missing' | 'usage_out_of_bounds' | 'model_mismatch' | 'provider_failed';
}>;

const isCount = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
const isMoney = (value: number): boolean => Number.isFinite(value) && value >= 0;

export function costUsd(price: Price, inputTokens: number, outputTokens: number): number {
  if (!isMoney(price.inputUsdPerMtok) || !isMoney(price.outputUsdPerMtok)
    || !isCount(inputTokens) || !isCount(outputTokens)) throw new Error('invalid_pricing_or_tokens');
  return (inputTokens * price.inputUsdPerMtok + outputTokens * price.outputUsdPerMtok) / 1_000_000;
}

/** One sequential ledger per campaign. A failed or unmetered call consumes its full reservation. */
export class CampaignBudget {
  readonly records: BudgetRecord[] = [];
  private chargedUsd = 0;
  private pending: { item: CaseBudget; reservedUsd: number } | null = null;
  private halted: string | null = null;
  private readonly counts = new Map<Capability, number>();

  constructor(readonly ceilingUsd: number, readonly callCaps: Readonly<Record<Capability, number>>,
    readonly prices: Readonly<Record<string, Price>>) {
    if (!isMoney(ceilingUsd) || ceilingUsd <= 0 || ceilingUsd > 14) throw new Error('invalid_campaign_ceiling');
    for (const capability of CAPABILITIES) {
      if (!isCount(callCaps[capability])) throw new Error('invalid_call_cap');
    }
  }

  get spentOrReservedUsd(): number { return this.chargedUsd + (this.pending?.reservedUsd ?? 0); }
  get stopReason(): string | null { return this.halted; }

  reserve(item: CaseBudget): number {
    if (this.halted) throw new Error(`campaign_halted:${this.halted}`);
    if (this.pending) throw new Error('reservation_pending');
    if (this.records.some((record) => record.id === item.id)) throw new Error('duplicate_case_id');
    const price = this.prices[item.model];
    if (!price || !isCount(item.maxInputTokens) || item.maxInputTokens === 0
      || !isCount(item.maxOutputTokens) || item.maxOutputTokens === 0) throw new Error('unpriced_or_unbounded_request');
    if ((this.counts.get(item.capability) ?? 0) >= this.callCaps[item.capability]) {
      this.halted = 'capability_call_cap';
      throw new Error(this.halted);
    }
    const reservedUsd = costUsd(price, item.maxInputTokens, item.maxOutputTokens);
    if (this.chargedUsd + reservedUsd > this.ceilingUsd + 1e-12) {
      this.halted = 'campaign_spend_ceiling';
      throw new Error(this.halted);
    }
    this.pending = { item, reservedUsd };
    this.counts.set(item.capability, (this.counts.get(item.capability) ?? 0) + 1);
    return reservedUsd;
  }

  settle(usage: Usage | null, providerFailed = false): BudgetRecord {
    const pending = this.pending;
    if (!pending) throw new Error('no_reservation');
    this.pending = null;
    const { item, reservedUsd } = pending;
    const validUsage = usage && isCount(usage.inputTokens) && isCount(usage.outputTokens);
    const actualUsd = validUsage
      ? costUsd(this.prices[item.model]!, usage.inputTokens, usage.outputTokens) : null;
    const status: BudgetRecord['status'] = !validUsage ? (providerFailed ? 'provider_failed' : 'usage_missing')
      : usage.returnedModel !== item.model ? 'model_mismatch'
        : usage.inputTokens > item.maxInputTokens || usage.outputTokens > item.maxOutputTokens
          ? 'usage_out_of_bounds' : providerFailed ? 'provider_failed' : 'completed';
    // Unknown usage/model identity cannot release money back into this campaign.
    this.chargedUsd += status === 'completed' ? actualUsd! : Math.max(reservedUsd, actualUsd ?? 0);
    if (status !== 'completed') this.halted = status;
    const record = { id: item.id, capability: item.capability, model: item.model,
      reservedUsd, actualUsd, usage: validUsage ? usage : null, status } as const;
    this.records.push(record);
    return record;
  }
}
