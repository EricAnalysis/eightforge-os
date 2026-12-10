import {
  findContractDateRoles,
  readExplicitContractTermRanges,
  writtenDateToIso,
  type ContractDateRole,
} from '@/lib/extraction/contractDateRoles';
import { evidenceHaystack } from '@/lib/extraction/evidenceValueMatch';
import type { EvidenceObject } from '@/lib/extraction/types';
import type { ClaimRole } from './claimSupport';

/**
 * Contract date roles for source assertions.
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
  rangeEndpoint?: 'start' | 'end';
}>;

const CONTRACT_DATE_CLAIM_POLICY: Readonly<Record<string, DateClaimPolicy>> = {
  executed_date: { allowed: ['executed', 'agreement'] },
  effective_date: { allowed: ['effective'] },
  expiration_date: { allowed: ['expiration'], rangeEndpoint: 'end' },
  term_start_date: {
    allowed: ['effective', 'contract_time_start', 'notice_to_proceed'],
    rangeEndpoint: 'start',
  },
  term_end_date: { allowed: ['expiration', 'scheduled_completion'], rangeEndpoint: 'end' },
};

export function contractDateClaimRole(key: string): ClaimRole | null {
  const policy = CONTRACT_DATE_CLAIM_POLICY[key];
  if (!policy) return null;
  const parsed = new WeakMap<EvidenceObject, {
    hits: ReturnType<typeof findContractDateRoles>;
    ranges: ReturnType<typeof readExplicitContractTermRanges>;
  }>();
  const read = (evidence: EvidenceObject, text = evidenceHaystack(evidence)) => {
    const previous = parsed.get(evidence);
    if (previous) return previous;
    const result = {
      hits: findContractDateRoles(text),
      ranges: policy.rangeEndpoint ? readExplicitContractTermRanges(text) : [],
    };
    parsed.set(evidence, result);
    return result;
  };
  return {
    key,
    verifyExplicit: true,
    contextTests: [(context) => {
      const { hits, ranges } = read(context.evidence, context.haystack);
      const hit = hits.find((candidate) =>
        candidate.capStart === context.at && candidate.capEnd === context.at + context.needle.length);
      if (hit) {
        if (!policy.allowed.includes(hit.role) || hit.iso == null) return 'other_date_role';
        return hit.qualifier === 'conditional_on_approval' ? 'conditional_date' : null;
      }
      if (policy.rangeEndpoint && ranges.some((range) =>
        range[policy.rangeEndpoint!] === writtenDateToIso(context.needle))) return null;
      return 'role_unproven';
    }],
    contradictions: (value, evidence, supported) => {
      const iso = typeof value === 'string' ? writtenDateToIso(value) : null;
      if (!iso) return [];
      const supportedRoles = new Set(supported.flatMap((item) => read(item).hits.filter((hit) =>
        hit.iso === iso && policy.allowed.includes(hit.role),
      ).map((hit) => hit.role)));
      // A signature can legitimately follow an agreement date. The executed
      // role takes precedence, matching resolveContractDateFields.
      const executionExists = key === 'executed_date'
        && evidence.some((item) => read(item).hits.some((hit) => hit.role === 'executed'));
      if (executionExists) {
        supportedRoles.delete('agreement');
        supportedRoles.add('executed');
      }
      return evidence.filter((item) => {
        const { hits, ranges } = read(item);
        return hits.some((hit) => supportedRoles.has(hit.role)
          && (hit.iso !== iso || hit.qualifier === 'conditional_on_approval'))
          || (policy.rangeEndpoint != null && ranges.some((range) => range[policy.rangeEndpoint!] !== iso));
      });
    },
  };
}
