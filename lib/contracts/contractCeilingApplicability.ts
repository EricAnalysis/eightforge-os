import type { ContractCeilingChain } from '@/lib/documentPrecedence';
import type { ContractCeilingAmountBasis } from '@/lib/contracts/contractCeiling';
import { partiesClearlyDifferent } from '@/lib/validator/shared';

/**
 * Which contractual ceiling governs a billing period.
 *
 * The governing contract states the original ceiling. An amendment changes it
 * (up or down) only when it is part of the contract's `amends` chain, belongs
 * to the same contractor and contract, and is in effect on the date in
 * question. Upload order never decides. A future amendment is not applied to an
 * earlier period; an amendment whose stated effective date precedes its
 * execution applies retroactively only from that stated date. An amendment
 * with no effective date cannot be placed in time and is reported, never
 * assumed. Instruments in force together that state different ceilings are a
 * conflict for the existing precedence and relationship resolution. An amount
 * the source states only as an estimate is not an enforceable ceiling.
 *
 * Pure: every input is resolved by the caller from canonical facts.
 */

export type ContractCeilingInstrument<F = unknown> = Readonly<{
  documentId: string;
  /** The ceiling this instrument states (a revised total), or null when it states none. */
  amount: number | null;
  /** How the source states `amount`. */
  basis: ContractCeilingAmountBasis;
  /** The instrument's own stated effective date (YYYY-MM-DD), or null. */
  effectiveDate: string | null;
  /** The instrument's execution date (YYYY-MM-DD), or null. Only marks retroactivity. */
  executedDate: string | null;
  /** The contractor the instrument names, as stated. */
  partyName: string | null;
  /** The contract number the instrument names, as stated. */
  contractNumber: string | null;
  /** The operator ranked this instrument above the others. */
  operatorOverride: boolean;
  /** The caller's source record for the amount, carried through for citation. */
  fact: F | null;
}>;

export type ContractCeilingExclusionReason =
  | 'party_mismatch'
  | 'contract_number_mismatch'
  | 'not_linked'
  | 'correspondence'
  | 'not_yet_effective';

export type ContractCeilingExclusion = Readonly<{
  documentId: string;
  reason: ContractCeilingExclusionReason;
  /** What the instrument states against what the governing contract states, when a mismatch. */
  detail: string | null;
  amount: number | null;
}>;

export type ContractCeilingStep<F = unknown> = Readonly<{
  instrument: ContractCeilingInstrument<F>;
  role: 'base' | 'amendment';
  /** The original ceiling the governing contract states (null for the base itself, or when it states none). */
  priorAmount: number | null;
  /** `established`: the base states no ceiling and this amendment sets one. */
  direction: 'original' | 'established' | 'increase' | 'decrease' | 'unchanged';
  /** Executed after the period date, effective on or before it by its own stated effective date. */
  retroactive: boolean;
}>;

type Shared = Readonly<{ excluded: readonly ContractCeilingExclusion[] }>;

export type ContractCeilingDetermination<F = unknown> = Shared & (
  | Readonly<{ status: 'selected'; amount: number; step: ContractCeilingStep<F> }>
  /** The governing amount is stated only as an estimate: not an enforceable ceiling. */
  | Readonly<{ status: 'estimate'; amount: number; step: ContractCeilingStep<F> }>
  /** Instruments in force together state different ceilings and nothing ranks one above the others. */
  | Readonly<{ status: 'conflict'; documentIds: readonly string[] }>
  /** As of a date: an applicable amendment that states a ceiling has no effective date. */
  | Readonly<{ status: 'undated'; documentIds: readonly string[] }>
  | Readonly<{ status: 'unavailable'; reason: 'no_governing_contract' | 'no_ceiling_stated' | 'invalid_date' }>
);

function normalizeContractNumber(value: string | null): string | null {
  if (!value) return null;
  const normalized = value.toUpperCase().replace(/[^A-Z0-9]+/g, '');
  return normalized.length > 0 ? normalized : null;
}

function dayOf(value: string | null): number | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (match) return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  const date = new Date(parsed);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

function cents(value: number): number {
  return Math.round(value * 100);
}

function identityExclusion<F>(
  base: ContractCeilingInstrument<F>,
  amendment: ContractCeilingInstrument<F>,
): ContractCeilingExclusion | null {
  // The shared party comparison the identity and reconciliation packs use: a
  // suffix or a contained name is the same party; only a clear difference excludes.
  if (partiesClearlyDifferent(base.partyName, amendment.partyName)) {
    return { documentId: amendment.documentId, reason: 'party_mismatch', amount: amendment.amount,
      detail: `${amendment.partyName} (governing contract: ${base.partyName})` };
  }
  const baseNumber = normalizeContractNumber(base.contractNumber);
  const number = normalizeContractNumber(amendment.contractNumber);
  if (baseNumber && number && baseNumber !== number) {
    return { documentId: amendment.documentId, reason: 'contract_number_mismatch', amount: amendment.amount,
      detail: `${amendment.contractNumber} (governing contract: ${base.contractNumber})` };
  }
  return null;
}

/**
 * The ceiling in effect as of `asOfDate` (YYYY-MM-DD), or currently when null:
 * currently, every linked amendment of the right identity applies whatever its
 * date, exactly as the instruments now stand.
 */
export function determineContractCeiling<F>(params: {
  chain: ContractCeilingChain | null;
  instruments: ReadonlyMap<string, ContractCeilingInstrument<F>>;
  asOfDate?: string | null;
}): ContractCeilingDetermination<F> {
  const { chain, instruments } = params;
  if (!chain) return { status: 'unavailable', reason: 'no_governing_contract', excluded: [] };
  const asOf = params.asOfDate == null ? null : dayOf(params.asOfDate);
  if (params.asOfDate != null && asOf == null) return { status: 'unavailable', reason: 'invalid_date', excluded: [] };

  const instrumentOf = (documentId: string): ContractCeilingInstrument<F> => instruments.get(documentId) ?? {
    documentId, amount: null, basis: 'stated', effectiveDate: null, executedDate: null,
    partyName: null, contractNumber: null, operatorOverride: false, fact: null,
  };
  const base = instrumentOf(chain.governor.id);
  const excluded: ContractCeilingExclusion[] = [];
  for (const documentId of chain.unlinkedDocumentIds) {
    const amount = instrumentOf(documentId).amount;
    if (amount != null) excluded.push({ documentId, reason: 'not_linked', detail: null, amount });
  }
  for (const documentId of chain.correspondenceDocumentIds) {
    const amount = instrumentOf(documentId).amount;
    if (amount != null) excluded.push({ documentId, reason: 'correspondence', detail: null, amount });
  }

  // Identity first: an amendment of another contractor or contract never
  // applies, and nothing reaches the base through it.
  const eligible = new Map<string, readonly string[]>();
  for (const { document, amendsDocumentIds } of chain.linked) {
    const exclusion = identityExclusion(base, instrumentOf(document.id));
    if (exclusion) excluded.push(exclusion);
    else eligible.set(document.id, amendsDocumentIds);
  }
  const inEffect = (documentId: string): boolean => {
    if (asOf == null) return true;
    const effective = dayOf(instrumentOf(documentId).effectiveDate);
    return effective != null && effective <= asOf;
  };

  // As of a date, a chain applies only through amendments already in effect: a
  // child of a parent that takes effect later (or cannot be dated) has no path yet.
  const reached = new Set<string>();
  const propagating = new Set<string>([chain.governor.id]);
  let lastSize = -1;
  while (lastSize !== reached.size + propagating.size) {
    lastSize = reached.size + propagating.size;
    for (const [documentId, targets] of eligible) {
      if (!targets.some((target) => propagating.has(target))) continue;
      reached.add(documentId);
      if (inEffect(documentId)) propagating.add(documentId);
    }
  }

  const undated: string[] = [];
  const candidates: ContractCeilingInstrument<F>[] = [];
  for (const documentId of [...reached].sort()) {
    const instrument = instrumentOf(documentId);
    if (instrument.amount == null) continue;
    if (asOf != null) {
      const effective = dayOf(instrument.effectiveDate);
      if (effective == null) { undated.push(documentId); continue; }
      if (effective > asOf) {
        excluded.push({ documentId, reason: 'not_yet_effective', detail: instrument.effectiveDate, amount: instrument.amount });
        continue;
      }
    }
    candidates.push(instrument);
  }
  if (undated.length > 0) return { status: 'undated', documentIds: undated, excluded };

  // Ancestry along the chain: an amendment outranks what it amends.
  const descends = (child: string, ancestor: string): boolean => {
    const seen = new Set<string>();
    const stack = [...(eligible.get(child) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (next === ancestor) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(...(eligible.get(next) ?? []));
    }
    return false;
  };
  const outranks = (left: ContractCeilingInstrument<F>, right: ContractCeilingInstrument<F>): boolean => {
    if (left.operatorOverride !== right.operatorOverride) return left.operatorOverride;
    if (descends(left.documentId, right.documentId)) return true;
    if (descends(right.documentId, left.documentId)) return false;
    const leftDay = dayOf(left.effectiveDate);
    const rightDay = dayOf(right.effectiveDate);
    // Undated and unrelated: no order between them.
    if (leftDay == null || rightDay == null) return false;
    return leftDay > rightDay;
  };

  let governing: ContractCeilingInstrument<F> | null = null;
  if (candidates.length > 0) {
    const top = candidates.filter((candidate) =>
      !candidates.some((other) => other !== candidate && outranks(other, candidate)));
    const amounts = new Set(top.map((candidate) => cents(candidate.amount!)));
    if (top.length === 0 || amounts.size > 1) {
      return { status: 'conflict', documentIds: (top.length > 0 ? top : candidates).map((entry) => entry.documentId), excluded };
    }
    // Several instruments state the same amount: the same ceiling, cited by the first.
    governing = top[0]!;
  }

  const amount = governing?.amount ?? base.amount;
  if (amount == null) return { status: 'unavailable', reason: 'no_ceiling_stated', excluded };
  const instrument = governing ?? base;
  const priorAmount = governing ? base.amount : null;
  const executed = dayOf(instrument.executedDate);
  const step: ContractCeilingStep<F> = {
    instrument,
    role: governing ? 'amendment' : 'base',
    priorAmount,
    direction: !governing ? 'original'
      : priorAmount == null ? 'established'
        : cents(amount) === cents(priorAmount) ? 'unchanged'
          : amount > priorAmount ? 'increase' : 'decrease',
    retroactive: governing != null && asOf != null && executed != null && executed > asOf,
  };
  return instrument.basis === 'estimate'
    ? { status: 'estimate', amount, step, excluded }
    : { status: 'selected', amount, step, excluded };
}
