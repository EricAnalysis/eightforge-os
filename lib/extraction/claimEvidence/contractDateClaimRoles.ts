import { findContractDateRoles, type ContractDateRole } from '@/lib/extraction/contractDateRoles';
import type { ClaimContextTest } from './claimSupport';

/**
 * Contract date claim roles for value-fallback evidence support.
 *
 * A date found in evidence supports a contract date fact only in a role that
 * fact can take. The role of a written date is read with PR #319's
 * `findContractDateRoles` (the same role labels the contract extractor binds
 * typed dates with), so a bid, letting, award, amendment or completion date is
 * never cited as the execution or expiration date. No date vocabulary is
 * defined here.
 */
type DateClaimPolicy = Readonly<{
  allowed: readonly ContractDateRole[];
  /**
   * Whether the date must stand under a role label. True for the fields the
   * contract extractor role-binds (executed, expiration); false for the
   * derived term dates, whose anchors are inherited from other clauses.
   */
  requireRole: boolean;
}>;

const CONTRACT_DATE_CLAIM_POLICY: Readonly<Record<string, DateClaimPolicy>> = {
  executed_date: { allowed: ['executed', 'agreement'], requireRole: true },
  expiration_date: { allowed: ['expiration'], requireRole: true },
  term_start_date: {
    allowed: ['effective', 'contract_time_start', 'notice_to_proceed', 'executed', 'agreement'],
    requireRole: false,
  },
  term_end_date: { allowed: ['expiration', 'scheduled_completion'], requireRole: false },
};

/** The date role test for a contract fact key, or null when the key is not a contract date. */
export function contractDateClaimTest(key: string): ClaimContextTest | null {
  const policy = CONTRACT_DATE_CLAIM_POLICY[key];
  if (!policy) return null;
  return (context) => {
    const hit = findContractDateRoles(context.haystack)
      .find((candidate) => candidate.capStart <= context.at && context.at < candidate.capEnd);
    if (hit) return policy.allowed.includes(hit.role) ? null : 'other_date_role';
    return policy.requireRole ? 'role_unproven' : null;
  };
}
