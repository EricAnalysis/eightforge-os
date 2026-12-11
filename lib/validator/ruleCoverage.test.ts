import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  VALIDATOR_PACKS,
  mappedRulePacks,
  packForRule,
  partitionAbsentFindings,
  ruleCoverageFromRulesApplied,
  ruleWasEvaluated,
} from '@/lib/validator/ruleCoverage';

describe('validator rule coverage', () => {
  it('every declared pack is covered, and every core pack is still declared', () => {
    const files = [
      'lib/validator/projectValidator.ts',
      ...readdirSync(path.join(process.cwd(), 'lib/validator/rulePacks'))
        .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
        .map((file) => `lib/validator/rulePacks/${file}`),
    ];
    const declared = new Set(files.flatMap((file) => [
      ...readFileSync(path.join(process.cwd(), file), 'utf8').matchAll(/^(?:export )?const PACK_[A-Z_]+ = '([a-z_]+)';/gm),
    ].map((match) => match[1]!)));
    // A new pack must be a core pack or the explicit target of its rules.
    const covered = new Set<string>([...VALIDATOR_PACKS, ...mappedRulePacks()]);
    expect([...declared].filter((pack) => !covered.has(pack))).toEqual([]);
    // A removed core pack would make a complete run unreachable.
    expect(VALIDATOR_PACKS.filter((pack) => !declared.has(pack))).toEqual([]);
  });

  // Each producing module and the producer id it runs under (projectValidator.ts).
  const PRODUCER_BY_MODULE: Record<string, string> = {
    'rulePacks/authoredRateRowQuarantine.ts': 'authored_rate_row_quarantine',
    'rulePacks/canonicalTruthIntegrity.ts': 'canonical_truth_integrity',
    'rulePacks/contractCeilingFindings.ts': 'financial_integrity',
    'rulePacks/contractInvoiceReconciliation.ts': 'contract_invoice_reconciliation',
    'rulePacks/crossDocumentRateVerification.ts': 'cross_document_rate_verification',
    'rulePacks/documentReferences.ts': 'document_references',
    'rulePacks/financialIntegrity.ts': 'financial_integrity',
    'rulePacks/humanReviewIntegrity.ts': 'human_review_integrity',
    'rulePacks/identityConsistency.ts': 'identity_consistency',
    'rulePacks/invoiceTransactionReconciliation.ts': 'invoice_transaction_reconciliation',
    'rulePacks/rateBasedContractValidation.ts': 'financial_integrity',
    'rulePacks/rateSchedulePartyPartition.ts': 'rate_schedule_party_partition',
    'rulePacks/requiredSources.ts': 'required_sources',
    'rulePacks/ticketIntegrity.ts': 'ticket_integrity',
    'rulePacks/transactionGrainConflict.ts': 'transaction_grain_conflict',
    'exposure.ts': 'exposure',
  };

  it('maps every rule id a producer emits to that producer (no unknown or misattributed rules)', () => {
    const root = path.join(process.cwd(), 'lib/validator');
    const modules = [
      ...readdirSync(path.join(root, 'rulePacks'))
        .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
        .map((file) => `rulePacks/${file}`),
      'exposure.ts',
    ];
    const problems: string[] = [];
    for (const module of modules) {
      const producer = PRODUCER_BY_MODULE[module];
      if (!producer) { problems.push(`${module}: no producer recorded for this module`); continue; }
      const source = readFileSync(path.join(root, module), 'utf8');
      const ids = new Set([
        ...[...source.matchAll(/rule_?[Ii]d:\s*'([A-Z][A-Z0-9_]+)'/g)].map((match) => match[1]!),
        ...[...source.matchAll(/_RULE_ID\s*=\s*'([A-Z][A-Z0-9_]+)'/g)].map((match) => match[1]!),
        ...[...source.matchAll(/const RULE_[A-Z0-9_]+\s*=\s*'([A-Z][A-Z0-9_]+)'/g)].map((match) => match[1]!),
      ]);
      for (const id of ids) {
        if (packForRule(id) !== producer) problems.push(`${module}: ${id} -> ${packForRule(id)} (expected ${producer})`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('executeProjectValidation records exposure as a completed producer on both paths', () => {
    const source = readFileSync(path.join(process.cwd(), 'lib/validator/projectValidator.ts'), 'utf8');
    expect(source.match(/rulesApplied\.push\(PACK_EXPOSURE\)/g)?.length).toBe(2);
  });

  it('a complete run evaluates every pack; a gated run only the packs it reached', () => {
    expect(ruleCoverageFromRulesApplied(VALIDATOR_PACKS).complete).toBe(true);
    const gated = ruleCoverageFromRulesApplied(['authored_rate_row_quarantine', 'required_sources']);
    expect(gated.complete).toBe(false);
    expect(ruleWasEvaluated('SOURCES_NO_TICKET_DATA', gated)).toBe(true);
    expect(ruleWasEvaluated('TICKET_QTY_CYD_MISMATCH', gated)).toBe(false);
    expect(ruleWasEvaluated('FINANCIAL_NTE_EXCEEDED', gated)).toBe(false);
  });

  it('a failed pack is not evaluated, and makes the run incomplete', () => {
    const coverage = ruleCoverageFromRulesApplied([...VALIDATOR_PACKS, 'ticket_integrity:failed']);
    expect(coverage.complete).toBe(false);
    expect(ruleWasEvaluated('TICKET_ORPHANED_LOAD', coverage)).toBe(false);
  });

  it('exposure findings clear only when exposure itself completed', () => {
    expect(packForRule('PROJECT_EXPOSURE_AT_RISK_AMOUNT_ZERO')).toBe('exposure');
    expect(ruleWasEvaluated('PROJECT_EXPOSURE_AT_RISK_AMOUNT_ZERO', ruleCoverageFromRulesApplied(['financial_integrity']))).toBe(false);
    expect(ruleWasEvaluated('PROJECT_EXPOSURE_AT_RISK_AMOUNT_ZERO', ruleCoverageFromRulesApplied(['required_sources', 'exposure']))).toBe(true);
  });

  it('an unmapped rule is never positively evaluated, even on a complete run', () => {
    expect(packForRule('UNMAPPED_FUTURE_RULE')).toBeNull();
    const coverage = ruleCoverageFromRulesApplied(VALIDATOR_PACKS);
    expect(coverage.complete).toBe(true);
    expect(ruleWasEvaluated('UNMAPPED_FUTURE_RULE', coverage)).toBe(false);
  });

  it('clears a party-partition finding only when the integrated producer completed', () => {
    expect(ruleWasEvaluated('MANUAL_RATE_LINK_HELD', ruleCoverageFromRulesApplied(['required_sources']))).toBe(false);
    expect(ruleWasEvaluated('MANUAL_RATE_LINK_HELD',
      ruleCoverageFromRulesApplied(VALIDATOR_PACKS))).toBe(true);
  });

  it('preserves retired findings and skipped rules even when their former or current pack completed', () => {
    const coverage = ruleCoverageFromRulesApplied(VALIDATOR_PACKS, ['SOURCES_NO_TICKET_DATA']);
    expect(ruleWasEvaluated('SOURCES_NO_RATE_SCHEDULE', coverage)).toBe(false);
    expect(ruleWasEvaluated('SOURCES_NO_TICKET_DATA', coverage)).toBe(false);
    expect(ruleWasEvaluated('SOURCES_NO_CONTRACT', coverage)).toBe(true);
  });

  it('partitions absent open findings into resolvable and held; present ones are neither', () => {
    const coverage = ruleCoverageFromRulesApplied(['required_sources']);
    const { resolvable, held } = partitionAbsentFindings({
      priorOpen: [
        { rule_id: 'SOURCES_NO_CONTRACT', check_key: 'a' },
        { rule_id: 'TICKET_ORPHANED_LOAD', check_key: 'b' },
        { rule_id: 'SOURCES_NO_INVOICE_DATA', check_key: 'c' },
      ],
      currentOpenCheckKeys: new Set(['c']),
      coverage,
    });
    expect(resolvable.map((finding) => finding.check_key)).toEqual(['a']);
    expect(held.map((finding) => finding.check_key)).toEqual(['b']);
  });
});
