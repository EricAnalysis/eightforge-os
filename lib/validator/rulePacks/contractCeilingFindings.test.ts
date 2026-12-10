import { describe, expect, it } from 'vitest';

import {
  resolveDocumentPrecedence,
  type DocumentPrecedenceRecord,
  type DocumentRelationshipRecord,
} from '@/lib/documentPrecedence';
import { resolveValidatorContractCeiling } from '@/lib/validator/projectValidator';
import { runFinancialIntegrityRules } from '@/lib/validator/rulePacks/financialIntegrity';
import { factKeysForFinding } from '@/lib/validator/shared';
import type {
  ProjectValidatorInput,
  ValidatorDocumentPageText,
  ValidatorFactRecord,
  ValidatorFactSource,
} from '@/lib/validator/shared';

// Validator acceptance for the contractual ceiling: canonical facts → the one
// ceiling resolver in the fact lookups → financial-integrity findings. Pinned
// synthetic equivalents of the FRI V1-06 fixtures (historical 4902fc9).

const PROJECT = 'project-ceiling';
const doc = (id: string, title: string, created: string, overrides: Partial<DocumentPrecedenceRecord> = {}): DocumentPrecedenceRecord => ({
  id, project_id: PROJECT, title, name: `${id}.pdf`, document_type: 'contract', created_at: created, ...overrides,
});
const amends = (from: string, to: string): DocumentRelationshipRecord => ({
  project_id: PROJECT, source_document_id: from, target_document_id: to, relationship_type: 'amends',
});
const fact = (documentId: string, key: string, value: unknown, source: ValidatorFactSource = 'normalized_row'): ValidatorFactRecord => ({
  id: `${documentId}:${key}:${source}`,
  document_id: documentId,
  key,
  value,
  source,
  field_type: null,
  evidence: [{
    id: `fact:${documentId}:${key}`, finding_id: '', evidence_type: 'fact', source_document_id: documentId,
    source_page: 1, fact_id: `${documentId}:${key}`, record_id: `${documentId}:${key}`, field_name: key,
    field_value: String(value), note: 'Extracted fact.', created_at: '2026-12-10T00:00:00Z',
  }],
});
type Invoice = { id: string; invoice_date: string | null; total_amount: number | null };

const base = doc('base', 'Signed Agreement', '2026-01-01T00:00:00Z');
const co1 = doc('co1', 'Change Order #1', '2026-03-02T00:00:00Z');
const co2 = doc('co2', 'Change Order #2', '2026-04-02T00:00:00Z');
const PARTY = 'Acme Debris Removal, LLC';

function run(params: {
  documents: DocumentPrecedenceRecord[];
  relationships?: DocumentRelationshipRecord[];
  facts: ValidatorFactRecord[];
  invoices: Invoice[];
  pageText?: Record<string, string>;
  billedTotal?: number | null;
}) {
  const relationships = params.relationships ?? [];
  const precedenceFamilies = resolveDocumentPrecedence({ documents: params.documents, relationships });
  const factsByDocumentId = new Map<string, ValidatorFactRecord[]>();
  for (const entry of params.facts) {
    factsByDocumentId.set(entry.document_id, [...(factsByDocumentId.get(entry.document_id) ?? []), entry]);
  }
  const documentPageText = new Map<string, ValidatorDocumentPageText[]>(
    Object.entries(params.pageText ?? {}).map(([id, text]) => [id, [{ page: 1, text }]]),
  );
  const ceiling = resolveValidatorContractCeiling({
    precedenceFamilies,
    documentRelationships: relationships,
    factsByDocumentId,
    contractIdentityDocumentIds: ['base'],
    documentPageText,
  });
  const billed = params.billedTotal !== undefined ? params.billedTotal
    : params.invoices.reduce((sum, invoice) => sum + (invoice.total_amount ?? 0), 0);
  const input = {
    project: { id: PROJECT },
    documents: [],
    invoices: params.invoices,
    invoiceLines: [],
    familyDocumentIds: { contract: params.documents.map((entry) => entry.id), rate_sheet: [], permit: [], invoice: [], ticket_support: [] },
    ruleStateByRuleId: new Map(),
    projectTotals: { billed_total: billed },
    factLookups: { ...ceiling, rateScheduleItems: [], contractCeilingType: 'total' },
  } as unknown as ProjectValidatorInput;
  const findings = runFinancialIntegrityRules(input)
    .filter((finding) => finding.rule_id.startsWith('FINANCIAL_NTE_'));
  return { ceiling, findings, rows: findings.map((finding) => [finding.rule_id, finding.subject_id, finding.field, finding.actual, finding.variance]) };
}

const raisedFacts = [
  fact('base', 'contract_ceiling', 1_500_000), fact('base', 'contractor_name', PARTY),
  fact('co1', 'contract_ceiling', 5_780_250), fact('co1', 'effective_date', '2026-03-01'), fact('co1', 'contractor_name', PARTY),
];

describe('contract ceiling findings', () => {
  it('counts billing cumulatively across invoices against the ceiling in effect on each date', () => {
    const { rows, ceiling } = run({
      documents: [base, co1], relationships: [amends('co1', 'base')], facts: raisedFacts,
      invoices: [
        { id: 'inv-1', invoice_date: '2026-01-10', total_amount: 900_000 },
        { id: 'inv-2', invoice_date: '2026-01-20', total_amount: 800_000.25 },
        { id: 'inv-3', invoice_date: '2026-03-10', total_amount: 100_000 },
      ],
    });
    expect(ceiling.nteFact?.document_id).toBe('co1');
    // The second invoice took billing past the original ceiling in force then;
    // the later increase does not cover it. Nothing exceeds the current ceiling.
    expect(rows).toEqual([['FINANCIAL_NTE_EXCEEDED', 'inv-2', 'billed_total', '1700000.25', 200_000.25]]);
  });

  it('does not apply a later, lower ceiling to billing already within the ceiling then in force', () => {
    const lowered = [
      fact('base', 'contract_ceiling', 5_780_250),
      fact('co1', 'contract_ceiling', 1_500_000), fact('co1', 'effective_date', '2026-03-01'),
    ];
    const historical = run({
      documents: [base, co1], relationships: [amends('co1', 'base')], facts: lowered,
      invoices: [{ id: 'inv-1', invoice_date: '2026-01-10', total_amount: 1_600_000 }],
    });
    expect(historical.rows).toEqual([]);
    const after = run({
      documents: [base, co1], relationships: [amends('co1', 'base')], facts: lowered,
      invoices: [
        { id: 'inv-1', invoice_date: '2026-01-10', total_amount: 1_400_000 },
        { id: 'inv-2', invoice_date: '2026-04-01', total_amount: 200_000 },
      ],
    });
    expect(after.rows).toEqual([['FINANCIAL_NTE_EXCEEDED', PROJECT, 'billed_total', '1600000', 100_000]]);
  });

  it('enforces the authorized ceiling after an amendment and not before', () => {
    const before = run({
      documents: [base, co1], relationships: [amends('co1', 'base')], facts: raisedFacts,
      invoices: [{ id: 'inv-1', invoice_date: '2026-02-01', total_amount: 1_400_000 }],
    });
    expect(before.rows).toEqual([]);
    const overrun = run({
      documents: [base, co1], relationships: [amends('co1', 'base')], facts: raisedFacts,
      invoices: [{ id: 'inv-1', invoice_date: '2026-04-01', total_amount: 6_000_000 }],
    });
    expect(overrun.rows).toEqual([['FINANCIAL_NTE_EXCEEDED', PROJECT, 'billed_total', '6000000', 219_750]]);
    expect(overrun.findings[0]!.evidence.map((entry) => entry.source_document_id)).toContain('co1');
  });

  it('a future amendment does not cover an earlier billing period', () => {
    const future = [
      fact('base', 'contract_ceiling', 1_500_000),
      fact('co1', 'contract_ceiling', 5_780_250), fact('co1', 'effective_date', '2026-09-01'), fact('co1', 'executed_date', '2026-02-15'),
    ];
    const { rows } = run({
      documents: [base, co1], relationships: [amends('co1', 'base')], facts: future,
      invoices: [{ id: 'inv-1', invoice_date: '2026-03-01', total_amount: 2_000_000 }],
    });
    expect(rows).toEqual([['FINANCIAL_NTE_EXCEEDED', 'inv-1', 'billed_total', '2000000', 500_000]]);
  });

  it('honors an explicitly retroactive effective date for billing before execution', () => {
    const retro = [
      fact('base', 'contract_ceiling', 1_500_000),
      fact('co1', 'contract_ceiling', 5_780_250), fact('co1', 'effective_date', '2026-01-01'), fact('co1', 'executed_date', '2026-05-01'),
    ];
    const { rows } = run({
      documents: [base, co1], relationships: [amends('co1', 'base')], facts: retro,
      invoices: [{ id: 'inv-1', invoice_date: '2026-02-01', total_amount: 2_000_000 }],
    });
    expect(rows).toEqual([]);
  });

  it('names an undated amendment and an undated invoice instead of assuming either', () => {
    const undated = [
      fact('base', 'contract_ceiling', 1_500_000),
      fact('co1', 'contract_ceiling', 5_780_250), fact('co1', 'executed_date', '2026-02-01'),
    ];
    const { rows, findings } = run({
      documents: [base, co1], relationships: [amends('co1', 'base')], facts: undated,
      invoices: [
        { id: 'inv-1', invoice_date: '2026-03-01', total_amount: 2_000_000 },
        { id: 'inv-2', invoice_date: null, total_amount: 10_000 },
      ],
    });
    expect(rows).toEqual([
      ['FINANCIAL_NTE_FACT_MISSING', 'co1', 'effective_date', 'not stated', null],
      ['FINANCIAL_NTE_FACT_MISSING', 'inv-2', 'invoice_date', 'not stated', null],
    ]);
    // Each routes the operator to the fact that resolves it.
    expect(findings.map((finding) => factKeysForFinding(finding))).toEqual([['effective_date'], ['invoice_date']]);
  });

  it('keeps conflicting amendment ceilings as a conflict and enforces neither', () => {
    const conflicting = [
      fact('base', 'contract_ceiling', 1_500_000),
      fact('co1', 'contract_ceiling', 5_780_250), fact('co1', 'effective_date', '2026-03-01'),
      fact('co2', 'contract_ceiling', 6_000_000), fact('co2', 'effective_date', '2026-03-01'),
    ];
    const { rows, ceiling } = run({
      documents: [base, co1, co2], relationships: [amends('co1', 'base'), amends('co2', 'base')], facts: conflicting,
      invoices: [{ id: 'inv-1', invoice_date: '2026-04-01', total_amount: 7_000_000 }],
    });
    expect(ceiling.nteFact).toBeNull();
    expect(rows).toEqual([
      ['FINANCIAL_NTE_FACT_MISSING', PROJECT, 'contract_ceiling', 'conflicting: 2 instruments', null],
      ['FINANCIAL_NTE_FACT_MISSING', 'co1', 'ceiling_in_effect', 'conflicting: 2 instruments', null],
    ]);
  });

  it('does not enforce an estimated liability as a not-to-exceed, unless an operator confirmed it', () => {
    const estimated = {
      documents: [base],
      facts: [fact('base', 'contract_ceiling', 100_000_000)],
      invoices: [{ id: 'inv-1', invoice_date: '2026-03-01', total_amount: 120_000_000 }],
      pageText: { base: 'Estimated Liability ($100,000,000.00). Compensation shall be based on the attached price schedule.' },
    };
    const { rows, ceiling } = run(estimated);
    expect(ceiling.nteFact).toBeNull();
    expect(rows).toEqual([['FINANCIAL_NTE_FACT_MISSING', PROJECT, 'ceiling_basis', 'estimate: $100,000,000.00', null]]);

    const confirmed = run({ ...estimated, facts: [fact('base', 'contract_ceiling', 100_000_000, 'human_review')] });
    expect(confirmed.rows).toEqual([['FINANCIAL_NTE_EXCEEDED', PROJECT, 'billed_total', '120000000', 20_000_000]]);

    const binding = run({ ...estimated, pageText: { base: 'Total compensation shall not exceed $100,000,000.00.' } });
    expect(binding.rows).toEqual([['FINANCIAL_NTE_EXCEEDED', PROJECT, 'billed_total', '120000000', 20_000_000]]);
  });

  it('never lets another contractor\'s or contract\'s amendment raise the ceiling', () => {
    const foreign = [
      fact('base', 'contract_ceiling', 1_500_000), fact('base', 'contractor_name', PARTY), fact('base', 'contract_number', 'C-100'),
      fact('co1', 'contract_ceiling', 9_000_000), fact('co1', 'effective_date', '2026-02-01'), fact('co1', 'contractor_name', 'Bayou Hauling Inc.'),
      fact('co2', 'contract_ceiling', 8_000_000), fact('co2', 'effective_date', '2026-02-01'), fact('co2', 'contract_number', 'C-200'),
    ];
    const { rows } = run({
      documents: [base, co1, co2], relationships: [amends('co1', 'base'), amends('co2', 'base')], facts: foreign,
      invoices: [{ id: 'inv-1', invoice_date: '2026-03-01', total_amount: 2_000_000 }],
    });
    expect(rows).toEqual([
      ['FINANCIAL_NTE_FACT_MISSING', 'co1', 'ceiling_instrument_identity', 'Bayou Hauling Inc. (governing contract: Acme Debris Removal, LLC)', null],
      ['FINANCIAL_NTE_FACT_MISSING', 'co2', 'ceiling_instrument_identity', 'C-200 (governing contract: C-100)', null],
      ['FINANCIAL_NTE_EXCEEDED', PROJECT, 'billed_total', '2000000', 500_000],
    ]);
  });

  it('regression: an unlinked amendment no longer supplies the ceiling ahead of the governing contract', () => {
    // Before: findFirstFactRecord over every amendment-classified document ranked
    // facts by source, so this unlinked amendment's canonical fact governed.
    const { rows, ceiling } = run({
      documents: [base, co2],
      facts: [fact('base', 'contract_ceiling', 1_500_000), fact('co2', 'contract_ceiling', 9_000_000, 'canonical_contract_intelligence')],
      invoices: [{ id: 'inv-1', invoice_date: '2026-03-01', total_amount: 2_000_000 }],
    });
    expect(ceiling.nteFact?.document_id).toBe('base');
    expect(rows).toEqual([
      ['FINANCIAL_NTE_FACT_MISSING', 'co2', 'amendment_link', 'states $9,000,000.00', null],
      ['FINANCIAL_NTE_EXCEEDED', PROJECT, 'billed_total', '2000000', 500_000],
    ]);
  });

  it('withholds the historical exemption when the dated invoices do not account for the billed total', () => {
    const lowered = [
      fact('base', 'contract_ceiling', 5_780_250),
      fact('co1', 'contract_ceiling', 1_500_000), fact('co1', 'effective_date', '2026-03-01'),
    ];
    const { rows } = run({
      documents: [base, co1], relationships: [amends('co1', 'base')], facts: lowered,
      invoices: [{ id: 'inv-1', invoice_date: '2026-01-10', total_amount: 1_400_000 }],
      billedTotal: 1_600_000,
    });
    expect(rows).toEqual([['FINANCIAL_NTE_EXCEEDED', PROJECT, 'billed_total', '1600000', 100_000]]);
  });

  it('emits each check_key at most once (persistence keeps one open finding per check_key)', () => {
    const noisy = [
      fact('base', 'contract_ceiling', 1_500_000), fact('base', 'contractor_name', PARTY),
      fact('co1', 'contract_ceiling', 5_780_250), fact('co1', 'contractor_name', 'Bayou Hauling Inc.'),
      fact('co2', 'contract_ceiling', 6_000_000),
    ];
    const { findings } = run({
      documents: [base, co1, co2, doc('co3', 'Amendment No. 3', '2026-05-01T00:00:00Z')],
      relationships: [amends('co1', 'base'), amends('co2', 'base')],
      facts: [...noisy, fact('co3', 'contract_ceiling', 7_000_000)],
      invoices: [
        { id: 'inv-1', invoice_date: '2026-01-10', total_amount: 5_000_000 },
        { id: 'inv-2', invoice_date: null, total_amount: 1_500_000 },
      ],
    });
    const keys = findings.map((finding) => finding.check_key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(findings.map((finding) => [finding.subject_id, finding.field])).toEqual([
      ['co3', 'amendment_link'],
      ['co1', 'ceiling_instrument_identity'],
      ['co2', 'effective_date'],
      ['inv-2', 'invoice_date'],
      [PROJECT, 'billed_total'],
    ]);
  });

  it('without a governing contract an amendment never supplies the ceiling', () => {
    const { ceiling } = run({
      documents: [co1],
      facts: [fact('co1', 'contract_ceiling', 5_780_250)],
      invoices: [],
    });
    expect(ceiling).toEqual({ nteFact: null });
  });
});
