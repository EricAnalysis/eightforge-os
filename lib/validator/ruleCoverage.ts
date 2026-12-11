// Per-run rule coverage (76ae6ce independent audit DL-2, 2026-12-05).
//
// A finding that is absent from a validation attempt is evidence that its
// issue no longer applies only when the rule that produces it actually ran in
// that attempt. A skipped pack (the required-sources gate stops the run before
// the downstream packs), a failed pack (`<pack>:failed`) or a rule whose pack
// is unknown cannot clear anything: its prior open findings stay open.
//
// Coverage is read from ValidatorResult.rulesApplied, which
// executeProjectValidation fills with the id of every producer that completed
// (each rule pack, and `exposure` for the exposure evaluation) and
// `<pack>:failed` for every pack that threw. A finding is resolvable only when
// its own producer positively completed in the attempt. A rule with no mapped
// producer is never resolved by absence, however many known packs completed:
// an unknown producer has not been shown to run, so its findings stay open
// until a person resolves them or the rule is mapped.
//
// Provenance: claude/project-truth-corrective 3cc1a27 (lib/validator/
// ruleCoverage.ts), adapted to the packs current main runs
// (lib/validator/projectValidator.ts executeProjectValidation).

/** Every pack executeProjectValidation runs on main, in run order. */
export const VALIDATOR_PACKS = [
  'authored_rate_row_quarantine',
  'human_review_integrity',
  'rate_schedule_party_partition',
  'transaction_grain_conflict',
  'canonical_truth_integrity',
  'required_sources',
  'identity_consistency',
  'document_references',
  'contract_invoice_reconciliation',
  'invoice_transaction_reconciliation',
  'cross_document_rate_verification',
  'financial_integrity',
  'ticket_integrity',
  // Not a rule pack: evaluateProjectExposure, recorded once it completes.
  'exposure',
] as const;

export type ValidatorPackId = (typeof VALIDATOR_PACKS)[number];

/**
 * Rule → producing pack. A pack id that main does not run yet (a rule an
 * open PR adds) only counts as evaluated once rulesApplied names it.
 */
const EXACT_RULE_PACK: Readonly<Record<string, string>> = {
  FINANCIAL_AUTHORED_RATE_ROW_UNVERIFIED: 'authored_rate_row_quarantine',
  HUMAN_REVIEWED_VALUE_HELD_FOR_REREVIEW: 'human_review_integrity',
  HUMAN_REVIEW_MACHINE_RATE_ROW_WITHHELD: 'human_review_integrity',
  TRANSACTION_TICKET_GRAIN_CONFLICT: 'transaction_grain_conflict',
  SOURCES_NO_CONTRACT: 'required_sources',
  SOURCES_NO_INVOICE_DATA: 'required_sources',
  SOURCES_NO_TICKET_DATA: 'required_sources',
  SOURCES_REFERENCED_AMENDMENT_MISSING: 'document_references',
  // #328 (contractual authority): cited-instrument findings, documentReferences pack.
  SOURCES_CITED_INSTRUMENT_UNLINKED: 'document_references',
  INVOICE_DUPLICATE_BILLED_LINE: 'invoice_transaction_reconciliation',
  INVOICE_LINE_REQUIRES_BILLING_KEY: 'invoice_transaction_reconciliation',
  SITE_MATERIAL_ANOMALIES: 'invoice_transaction_reconciliation',
  TRANSACTION_GROUP_EXISTS_FOR_INVOICE_LINE: 'invoice_transaction_reconciliation',
  TRANSACTION_MISSING_INVOICE_LINK: 'invoice_transaction_reconciliation',
  TRANSACTION_QUANTITY_MATCHES_INVOICE: 'invoice_transaction_reconciliation',
  TRANSACTION_RATE_OUTLIERS: 'invoice_transaction_reconciliation',
  TRANSACTION_TOTAL_MATCHES_INVOICE_LINE: 'invoice_transaction_reconciliation',
  FINANCIAL_NTE_APPROACHING: 'financial_integrity',
  FINANCIAL_NTE_EXCEEDED: 'financial_integrity',
  FINANCIAL_NTE_FACT_MISSING: 'financial_integrity',
  FINANCIAL_RATE_CODE_MISSING: 'financial_integrity',
  FINANCIAL_UNIT_TYPE_MISMATCH: 'financial_integrity',
  CONTRACT_RATE_SCHEDULE_HINT_MISMATCH: 'financial_integrity',
  // Exposure evaluation (lib/validator/exposure.ts), on the gated and full paths.
  PROJECT_EXPOSURE_SUPPORTED_AMOUNT_MATCHES_BILLED: 'exposure',
  PROJECT_EXPOSURE_AT_RISK_AMOUNT_ZERO: 'exposure',
  INVOICE_EXPOSURE_SUPPORTED_AMOUNT_MATCHES_BILLED: 'exposure',
  INVOICE_EXPOSURE_AT_RISK_AMOUNT_ZERO: 'exposure',
  INVOICE_BILLED_TOTAL_PRESENT_FOR_EXPOSURE: 'exposure',
  // #327 (party partition): its own pack, rate_schedule_party_partition.
  MANUAL_RATE_LINK_HELD: 'rate_schedule_party_partition',
  RATE_DOCUMENT_WITHHELD_FOR_PARTY: 'rate_schedule_party_partition',
};

const PREFIX_RULE_PACK: ReadonlyArray<readonly [string, ValidatorPackId]> = [
  ['CANONICAL_', 'canonical_truth_integrity'],
  ['IDENTITY_', 'identity_consistency'],
  ['FINANCIAL_INVOICE_', 'contract_invoice_reconciliation'],
  ['CROSS_DOCUMENT_', 'cross_document_rate_verification'],
  ['FINANCIAL_RATE_BASED_', 'financial_integrity'],
  ['TICKET_', 'ticket_integrity'],
];

/** Every pack id a rule is mapped to (core packs and packs an open PR adds). */
export function mappedRulePacks(): ReadonlySet<string> {
  return new Set([...Object.values(EXACT_RULE_PACK), ...PREFIX_RULE_PACK.map(([, pack]) => pack)]);
}

/** The producer (pack or exposure) of a rule, or null when no producer is mapped. */
export function packForRule(ruleId: string): string | null {
  const exact = Object.hasOwn(EXACT_RULE_PACK, ruleId) ? EXACT_RULE_PACK[ruleId] : null;
  if (exact) return exact;
  for (const [prefix, pack] of PREFIX_RULE_PACK) {
    if (ruleId.startsWith(prefix)) return pack;
  }
  return null;
}

export type ValidationRuleCoverage = Readonly<{
  evaluated: ReadonlySet<string>;
  failed: ReadonlySet<string>;
  skippedRules: ReadonlySet<string>;
  /**
   * Every producer main runs completed and none failed. Informational only:
   * it never makes an unmapped rule resolvable.
   */
  complete: boolean;
}>;

export function ruleCoverageFromRulesApplied(
  rulesApplied: readonly string[] | null | undefined,
  skippedRuleIds: readonly string[] = [],
): ValidationRuleCoverage {
  const evaluated = new Set<string>();
  const failed = new Set<string>();
  for (const entry of rulesApplied ?? []) {
    if (entry.endsWith(':failed')) failed.add(entry.slice(0, -':failed'.length));
    else evaluated.add(entry);
  }
  for (const pack of failed) evaluated.delete(pack);
  const skippedRules = new Set(skippedRuleIds);
  const complete = failed.size === 0 && skippedRules.size === 0
    && VALIDATOR_PACKS.every((pack) => evaluated.has(pack));
  return { evaluated, failed, skippedRules, complete };
}

/**
 * Whether an attempt positively evaluated the rule (its absence then means "no
 * longer observed"): its mapped producer completed and did not fail. An
 * unmapped rule is never positively evaluated.
 */
export function ruleWasEvaluated(ruleId: string, coverage: ValidationRuleCoverage): boolean {
  const pack = packForRule(ruleId);
  return pack != null && coverage.evaluated.has(pack) && !coverage.failed.has(pack)
    && !coverage.skippedRules.has(ruleId);
}

/**
 * Split prior open findings absent from this attempt into those the attempt
 * positively evaluated (resolvable as not observed) and those it did not
 * evaluate (held open; a skipped check is not evidence of resolution).
 */
export function partitionAbsentFindings<T extends { rule_id: string; check_key: string }>(params: {
  priorOpen: readonly T[];
  currentOpenCheckKeys: ReadonlySet<string>;
  coverage: ValidationRuleCoverage;
}): { resolvable: T[]; held: T[] } {
  const resolvable: T[] = [];
  const held: T[] = [];
  for (const finding of params.priorOpen) {
    if (params.currentOpenCheckKeys.has(finding.check_key)) continue;
    (ruleWasEvaluated(finding.rule_id, params.coverage) ? resolvable : held).push(finding);
  }
  return { resolvable, held };
}
