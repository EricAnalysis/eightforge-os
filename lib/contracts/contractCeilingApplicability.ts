import type { ContractCeilingChain } from '@/lib/documentPrecedence';
import type { ContractCeilingAmountBasis } from '@/lib/contracts/contractCeiling';
import { normalizeVendorName, partiesClearlyDifferent } from '@/lib/validator/shared';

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
  operatorRank?: number | null;
  effectiveDateConflict?: boolean;
  identityConflict?: boolean;
  amountConflict?: boolean;
  unresolvedAmountRole?: boolean;
  basisPage?: number | null;
  /** The caller's source record for the amount, carried through for citation. */
  fact: F | null;
}>;

export type ContractCeilingExclusionReason =
  | 'party_mismatch'
  | 'contract_number_mismatch'
  | 'identity_unverified'
  | 'not_linked'
  | 'correspondence'
  /** A proposed, draft or unexecuted instrument, or an authorization record: never an instrument. */
  | 'not_binding'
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
  applicableFrom: string | null;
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
  | Readonly<{ status: 'unverified'; field: 'ceiling_basis' | 'ceiling_amount_role' | 'ceiling_instrument_identity'; documentIds: readonly string[] }>
  | Readonly<{ status: 'unavailable'; reason: 'no_governing_contract' | 'no_ceiling_stated' | 'invalid_date' | 'not_yet_effective' }>
);

function normalizeContractNumber(value: string | null): string | null {
  if (!value) return null;
  const normalized = value.toUpperCase().replace(/[^A-Z0-9]+/g, '');
  return normalized.length > 0 ? normalized : null;
}

/** Normalize verified calendar dates and ISO timestamps without rollover. */
export function contractCeilingDay(value: string | null): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.exec(value?.trim() ?? '');
  if (!match || !Number.isFinite(Date.parse(match[0]))) return null;
  const day = match[1]!;
  return new Date(Date.parse(day)).toISOString().slice(0, 10) === day ? day : null;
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
  const baseParty = normalizeVendorName(base.partyName);
  const amendmentParty = normalizeVendorName(amendment.partyName);
  if (base.identityConflict || amendment.identityConflict || !baseNumber || !number
    || !baseParty || baseParty !== amendmentParty) {
    return { documentId: amendment.documentId, reason: 'identity_unverified', amount: amendment.amount,
      detail: 'Verify the contractor and contract number on both instruments.' };
  }
  return null;
}

/** A frozen observation date is shared by current and historical billing reads. */
export function determineContractCeiling<F>(params: {
  chain: ContractCeilingChain | null;
  instruments: ReadonlyMap<string, ContractCeilingInstrument<F>>;
  asOfDate?: string | null;
  evaluationDate?: string;
}): ContractCeilingDetermination<F> {
  const { chain, instruments } = params;
  if (!chain) return { status: 'unavailable', reason: 'no_governing_contract', excluded: [] };
  const evaluationDate = params.evaluationDate ?? new Date().toISOString().slice(0, 10);
  const asOf = contractCeilingDay(params.asOfDate ?? evaluationDate);
  if (!asOf) return { status: 'unavailable', reason: 'invalid_date', excluded: [] };

  const instrumentOf = (documentId: string): ContractCeilingInstrument<F> => instruments.get(documentId) ?? {
    documentId, amount: null, basis: 'stated', effectiveDate: null, executedDate: null,
    partyName: null, contractNumber: null, operatorOverride: false, fact: null,
  };
  const base = instrumentOf(chain.governor.id);
  const excluded: ContractCeilingExclusion[] = [];
  if (chain.competingGovernorIds?.length) return {
    status: 'conflict', documentIds: [base.documentId, ...chain.competingGovernorIds].sort(), excluded,
  };
  for (const [ids, reason] of [
    [chain.unlinkedDocumentIds, 'not_linked'],
    [chain.correspondenceDocumentIds, 'correspondence'],
    [chain.nonBindingDocumentIds ?? [], 'not_binding'],
  ] as const) {
    for (const documentId of ids) {
      const { amount, unresolvedAmountRole } = instrumentOf(documentId);
      if (amount != null || unresolvedAmountRole) excluded.push({ documentId, reason, detail: null, amount });
    }
  }
  if (base.effectiveDateConflict || (base.effectiveDate != null && !contractCeilingDay(base.effectiveDate))) {
    return { status: 'undated', documentIds: [base.documentId], excluded };
  }
  if ((contractCeilingDay(base.effectiveDate) ?? asOf) > asOf
    || (contractCeilingDay(base.executedDate) ?? evaluationDate) > evaluationDate) {
    return { status: 'unavailable', reason: 'not_yet_effective', excluded };
  }

  const eligible = new Map<string, readonly string[]>();
  const changesCeiling = (id: string): boolean => {
    const instrument = instrumentOf(id);
    return instrument.amount != null || !!instrument.amountConflict || !!instrument.unresolvedAmountRole;
  };
  for (const { document, amendsDocumentIds } of chain.linked) {
    const exclusion = identityExclusion(base, instrumentOf(document.id));
    if (exclusion) excluded.push(exclusion);
    else eligible.set(document.id, amendsDocumentIds);
  }

  const unresolvedIdentity = excluded.filter((entry) => entry.reason === 'identity_unverified')
    .filter((entry) => {
      const applicable = instrumentOf(entry.documentId);
      const day = contractCeilingDay(applicable.effectiveDate);
      return day == null || day <= asOf || applicable.effectiveDateConflict;
    })
    .filter((entry) => changesCeiling(entry.documentId) || chain.linked.some((child) =>
      child.amendsDocumentIds.includes(entry.documentId) && changesCeiling(child.document.id)));
  if (unresolvedIdentity.length) return {
    status: 'unverified', field: 'ceiling_instrument_identity',
    documentIds: unresolvedIdentity.map((entry) => entry.documentId).sort(), excluded,
  };

  const applicableDates = new Map([[base.documentId, contractCeilingDay(base.effectiveDate) ?? '']]);
  const propagating = new Set<string>([base.documentId]);
  const uncertain = new Set<string>();
  const future = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, targets] of eligible) {
      if (!targets.some((target) => propagating.has(target))) continue;
      const instrument = instrumentOf(id);
      const effective = contractCeilingDay(instrument.effectiveDate);
      const executed = contractCeilingDay(instrument.executedDate);
      if ((effective && effective > asOf && !instrument.effectiveDateConflict)
        || (executed && executed > evaluationDate)) future.add(id);
      else if (!effective || instrument.effectiveDateConflict) uncertain.add(id);
      else {
        const parentDate = targets.filter((target) => propagating.has(target))
          .map((target) => applicableDates.get(target)!).sort()[0]!;
        const applicable = effective > parentDate ? effective : parentDate;
        const previous = applicableDates.get(id);
        if (previous == null || applicable < previous) {
          propagating.add(id);
          applicableDates.set(id, applicable);
          changed = true;
        }
      }
    }
  }
  for (const documentId of future) {
    const instrument = instrumentOf(documentId);
    if (changesCeiling(documentId)) excluded.push({
      documentId, reason: 'not_yet_effective', detail: instrument.effectiveDate, amount: instrument.amount,
    });
  }

  const descends = (child: string, ancestor: string, traversable: ReadonlySet<string>): boolean => {
    const seen = new Set<string>();
    const stack = [...(eligible.get(child) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (next === ancestor) return true;
      if (seen.has(next) || !traversable.has(next)) continue;
      seen.add(next);
      stack.push(...(eligible.get(next) ?? []));
    }
    return false;
  };
  // A parent without a usable date can block its child's ceiling even when
  // the parent has no amount. Exclude paths known to be future or invalid.
  const possible = new Set([...eligible.keys()].filter((id) => !future.has(id)));
  const undated = [...uncertain].filter((id) => changesCeiling(id) || [...possible].some((child) =>
    child !== id && !propagating.has(child) && changesCeiling(child)
      && descends(child, id, possible)
      && (contractCeilingDay(instrumentOf(child).effectiveDate) ?? asOf) <= asOf));
  if (undated.length > 0) return { status: 'undated', documentIds: undated.sort(), excluded };

  const candidates = [...propagating].filter(changesCeiling).sort().map(instrumentOf);
  const outranks = (left: ContractCeilingInstrument<F>, right: ContractCeilingInstrument<F>): boolean => {
    if (left.operatorOverride !== right.operatorOverride) return left.operatorOverride;
    if (left.operatorOverride && right.operatorOverride) {
      const leftRank = left.operatorRank ?? Infinity;
      const rightRank = right.operatorRank ?? Infinity;
      if (leftRank !== rightRank) return leftRank < rightRank;
    }
    if (descends(left.documentId, right.documentId, propagating)) return true;
    if (descends(right.documentId, left.documentId, propagating)) return false;
    return (contractCeilingDay(left.effectiveDate) ?? '') > (contractCeilingDay(right.effectiveDate) ?? '');
  };
  const top = candidates.filter((candidate) =>
    !candidates.some((other) => other !== candidate && outranks(other, candidate)));
  const values = new Set(top.map((candidate) =>
    [candidate.basis, candidate.amount == null ? null : cents(candidate.amount),
      candidate.amountConflict, candidate.unresolvedAmountRole].join('|')));
  if ((top.length === 0 && candidates.length > 0) || values.size > 1 || top.some((item) => item.amountConflict)) {
    return { status: 'conflict', documentIds: (top.length > 0 ? top : candidates).map((entry) => entry.documentId), excluded };
  }

  const instrument = top[0];
  if (!instrument) return { status: 'unavailable', reason: 'no_ceiling_stated', excluded };
  const amendment = instrument.documentId !== base.documentId;
  if (instrument.unresolvedAmountRole || instrument.basis === 'increase_by' || instrument.basis === 'decrease_by') {
    return { status: 'unverified', field: 'ceiling_amount_role', documentIds: [instrument.documentId], excluded };
  }
  const amount = instrument.amount;
  if (amount == null) return { status: 'unavailable', reason: 'no_ceiling_stated', excluded };
  if (instrument.basis === 'stated') {
    return { status: 'unverified', field: 'ceiling_basis', documentIds: [instrument.documentId], excluded };
  }
  const priorAmount = amendment && base.basis === 'binding' ? base.amount : null;
  const executed = contractCeilingDay(instrument.executedDate);
  const step: ContractCeilingStep<F> = {
    instrument,
    role: amendment ? 'amendment' : 'base',
    priorAmount,
    direction: !amendment ? 'original'
      : priorAmount == null ? 'established'
        : cents(amount) === cents(priorAmount) ? 'unchanged'
          : amount > priorAmount ? 'increase' : 'decrease',
    retroactive: amendment && executed != null && executed > asOf,
    applicableFrom: applicableDates.get(instrument.documentId) || null,
  };
  return { status: instrument.basis === 'estimate' ? 'estimate' : 'selected', amount, step, excluded };
}


/** Serializable, source-cited view of the same determination for project readers. */
export type ProjectContractCeiling = Readonly<{
  status: ContractCeilingDetermination['status'];
  asOfDate: string;
  amount: number | null;
  documentIds: readonly string[];
  sourcePage: number | null;
  factId: string | null;
  instrumentRole: 'base' | 'amendment' | null;
  effectiveDate: string | null;
  retroactive: boolean;
  requirement: string | null;
}>;

export function projectContractCeiling<F extends { id: string }>(
  result: ContractCeilingDetermination<F> | undefined,
  asOfDate: string,
): ProjectContractCeiling {
  const step = result?.status === 'selected' || result?.status === 'estimate' ? result.step : null;
  return {
    status: result?.status ?? 'unavailable',
    asOfDate,
    amount: result?.status === 'selected' || result?.status === 'estimate' ? result.amount : null,
    documentIds: step ? [step.instrument.documentId] : result && 'documentIds' in result ? result.documentIds : [],
    sourcePage: step?.instrument.basisPage ?? null,
    factId: step?.instrument.fact?.id ?? null,
    instrumentRole: step?.role ?? null,
    effectiveDate: step?.applicableFrom ?? null,
    retroactive: step?.retroactive ?? false,
    requirement: result && 'field' in result ? result.field
      : result && 'reason' in result ? result.reason : null,
  };
}

export function ceilingAvailabilityMessage(ceiling: ProjectContractCeiling | null | undefined): string {
  switch (ceiling?.status) {
    case 'estimate': return 'The source amount is an estimate. Governing ceiling unavailable.';
    case 'conflict': return 'Governing ceiling unresolved because instrument evidence conflicts.';
    case 'undated': return 'Governing ceiling unresolved pending a verified effective date.';
    case 'unverified':
      if (ceiling.requirement === 'ceiling_amount_role') return 'Governing ceiling unresolved pending evidence of the revised total.';
      if (ceiling.requirement === 'ceiling_instrument_identity') return 'Governing ceiling unresolved pending contractor and contract identity.';
      return 'Governing ceiling unresolved pending evidence of a binding limit.';
    default: return 'Governing contractual ceiling unavailable.';
  }
}

/** Historical Validator output. Legacy scalar amounts have no date or instrument. */
export function recordedSelectedCeiling(summary: unknown): { amount: number; asOfDate: string } | null {
  if (summary == null || typeof summary !== 'object') return null;
  const entry = (summary as { contract_ceiling_applicability?: unknown }).contract_ceiling_applicability;
  if (entry == null || typeof entry !== 'object') return null;
  const { status, amount, asOfDate, documentIds } = entry as Partial<ProjectContractCeiling>;
  return status === 'selected' && typeof amount === 'number' && Number.isFinite(amount)
    && typeof asOfDate === 'string' && contractCeilingDay(asOfDate) === asOfDate
    && Array.isArray(documentIds) && documentIds.some((id) => typeof id === 'string' && id.length > 0)
    ? { amount, asOfDate } : null;
}
