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

  it('maps every rule id a pack module emits to a pack (no silent unknowns)', () => {
    const dir = path.join(process.cwd(), 'lib/validator/rulePacks');
    const unmapped: string[] = [];
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
      const source = readFileSync(path.join(dir, file), 'utf8');
      const ids = new Set([
        ...[...source.matchAll(/rule_?[Ii]d:\s*'([A-Z][A-Z0-9_]+)'/g)].map((match) => match[1]!),
        ...[...source.matchAll(/_RULE_ID\s*=\s*'([A-Z][A-Z0-9_]+)'/g)].map((match) => match[1]!),
      ]);
      for (const id of ids) if (!packForRule(id)) unmapped.push(`${file}: ${id}`);
    }
    expect(unmapped).toEqual([]);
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

  it('exposure and unmapped rules clear only on a complete run', () => {
    expect(packForRule('PROJECT_EXPOSURE_AT_RISK_AMOUNT_ZERO')).toBeNull();
    expect(ruleWasEvaluated('PROJECT_EXPOSURE_AT_RISK_AMOUNT_ZERO', ruleCoverageFromRulesApplied(['financial_integrity']))).toBe(false);
    expect(ruleWasEvaluated('PROJECT_EXPOSURE_AT_RISK_AMOUNT_ZERO', ruleCoverageFromRulesApplied(VALIDATOR_PACKS))).toBe(true);
  });

  it('a rule from a pack main does not run yet clears only when that pack is recorded', () => {
    expect(ruleWasEvaluated('MANUAL_RATE_LINK_HELD', ruleCoverageFromRulesApplied(VALIDATOR_PACKS))).toBe(false);
    expect(ruleWasEvaluated('MANUAL_RATE_LINK_HELD',
      ruleCoverageFromRulesApplied([...VALIDATOR_PACKS, 'rate_schedule_party_partition']))).toBe(true);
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
