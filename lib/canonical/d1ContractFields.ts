/**
 * Gate 3 D1: contract fields that need semantic authority, not only
 * provenance (founder decisions 2026-11-18; migrations 20261117190000,
 * 20261117200000, 20261117210000).
 *
 * The A2 verifier owns the verdict. This module only lets downstream readers
 * (Project Truth, the Validator) take D1 values from the governed inventory
 * instead of from the extraction blob, the persisted contract analysis or the
 * trace facts, which carry the extractor's unproven values.
 */
import type { ContractAnalysisResult, ContractFieldAnalysis } from '@/lib/contracts/types';

/** The A2 fact keys under D1 (mirrors extraction_authority_private.a2_d1_contract_key). */
export const D1_CONTRACT_FACT_KEYS: ReadonlySet<string> = new Set([
  'contract_date', 'executed_date', 'effective_date', 'expiration_date',
  'owner_name', 'contractor_name', 'vendor_name',
  'insurance_requirements', 'bonding_requirements', 'termination_clause',
]);

/**
 * Contract-analysis fields whose value is a D1 fact, and the A2 fact keys that
 * may supply it (first served key wins; contractor_name before vendor_name).
 */
export const D1_ANALYSIS_FIELDS: ReadonlyArray<{
  family: 'contract_identity' | 'term_model';
  fieldId: string;
  factKeys: readonly string[];
}> = [
  { family: 'contract_identity', fieldId: 'contractor_name', factKeys: ['contractor_name', 'vendor_name'] },
  { family: 'contract_identity', fieldId: 'owner_name', factKeys: ['owner_name'] },
  { family: 'contract_identity', fieldId: 'executed_date', factKeys: ['executed_date'] },
  { family: 'contract_identity', fieldId: 'effective_date', factKeys: ['effective_date'] },
  { family: 'term_model', fieldId: 'expiration_date', factKeys: ['expiration_date'] },
];

export type GovernedD1Value = { value: string; origin: 'governed' | 'human_correction' };

/**
 * The persisted contract analysis with every D1 field taken from the governed
 * inventory: a field with a governed (or authorized human-corrected) value
 * carries that value; a field without one is removed (unknown), never kept
 * with the extractor's value and never turned into an assertion of absence.
 * Non-D1 fields and the analysis object itself are not modified.
 */
export function governContractAnalysisD1(
  analysis: ContractAnalysisResult,
  governed: ReadonlyMap<string, GovernedD1Value>,
): ContractAnalysisResult {
  const next: ContractAnalysisResult = {
    ...analysis,
    contract_identity: { ...analysis.contract_identity },
    term_model: { ...analysis.term_model },
  };
  for (const field of D1_ANALYSIS_FIELDS) {
    const map = next[field.family] as Record<string, ContractFieldAnalysis | undefined>;
    const current = map[field.fieldId];
    if (!current) continue;
    const supplied = field.factKeys.map((key) => governed.get(key)).find((value) => value !== undefined);
    if (supplied) {
      map[field.fieldId] = {
        ...current,
        value: supplied.value,
        source_fact_ids: [...field.factKeys.filter((key) => governed.has(key)).slice(0, 1)],
        notes: [...current.notes, supplied.origin === 'human_correction'
          ? 'Value from an authorized human correction (Gate 3 D1).'
          : 'Value from the governed A2 inventory (Gate 3 D1).'],
      };
    } else {
      delete map[field.fieldId];
    }
  }
  return next;
}
