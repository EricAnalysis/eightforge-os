/**
 * V1 authority closure, T-01: when canonical transaction assembly is blocked or
 * failed, the Validator cleared the rows but kept the legacy datasets. Their
 * row counts suppressed SOURCES_NO_TICKET_DATA and their stale summary JSON
 * supplied reconciliation rollups. Datasets and rollups now travel with the
 * rows of the same authority.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import { resolveValidatorTransactionData } from '@/lib/validator/projectValidator';
import { runRequiredSourcesRules } from '@/lib/validator/rulePacks/requiredSources';
import type { ProjectValidatorInput, ValidatorProjectTransactionData } from '@/lib/validator/shared';

const legacy = {
  datasets: [{
    id: 'dataset-1', document_id: 'ticket-export-1', project_id: 'project-1', row_count: 5063,
    total_extended_cost: 1_250_000, created_at: '2026-04-04T19:13:02Z',
    summary_json: {
      grouped_by_rate_code: [{ billing_rate_key: 'veg|cy', rate_code: 'VEG-1', row_count: 5063, total_transaction_quantity: 90000, total_extended_cost: 1_250_000 }],
      grouped_by_invoice: [{ invoice_number: 'INV-1', row_count: 5063, total_extended_cost: 1_250_000 }],
    },
  }],
  rows: [{ id: 'legacy-row-1', document_id: 'ticket-export-1', invoice_number: 'INV-1', rate_code: 'VEG-1' }],
} as unknown as ValidatorProjectTransactionData;

function requiredSources(transactionData: ValidatorProjectTransactionData) {
  const input = {
    project: { id: 'project-1' },
    validationPhase: 'execution',
    truthCategoryDocumentIds: { contract_identity: ['contract-1'], pricing: [], compliance: [], amendments: [] },
    governingDocumentIds: { contract: ['contract-1'], rate_sheet: [], permit: [], invoice: [], ticket_support: [] },
    familyDocumentIds: { contract: ['contract-1'], rate_sheet: [], permit: [], invoice: [], ticket_support: [] },
    mobileTickets: [], loadTickets: [], invoices: [], invoiceLines: [],
    ruleStateByRuleId: new Map(), transactionData,
  } as unknown as ProjectValidatorInput;
  return runRequiredSourcesRules(input).map((finding) => finding.rule_id);
}

describe('T-01: canonical transaction failure never counts legacy coverage', () => {
  it('blocked or failed canonical assembly drops legacy datasets and rollups with the rows', () => {
    const gated = resolveValidatorTransactionData({ legacy, canonicalRows: [], canonicalUnavailable: true });
    assert.deepEqual(gated.datasets, []);
    assert.deepEqual(gated.rows, []);
    assert.deepEqual(gated.rollups, { grouped_by_rate_code: [], grouped_by_invoice: [], grouped_by_site_material: [] });
  });

  it('missing canonical rows with a populated legacy dataset: SOURCES_NO_TICKET_DATA is raised', () => {
    const gated = resolveValidatorTransactionData({ legacy, canonicalRows: [], canonicalUnavailable: true });
    assert.ok(requiredSources(gated).includes('SOURCES_NO_TICKET_DATA'));
  });

  it('control: legacy mode is unchanged (legacy rows, datasets and rollups)', () => {
    const gated = resolveValidatorTransactionData({ legacy, canonicalRows: null, canonicalUnavailable: false });
    assert.equal(gated.datasets.length, 1);
    assert.equal(gated.rows.length, 1);
    assert.equal(gated.rollups.grouped_by_rate_code.length, 1);
    assert.ok(!requiredSources(gated).includes('SOURCES_NO_TICKET_DATA'));
  });

  it('control: an established canonical run keeps its datasets with the canonical rows', () => {
    const canonicalRows = [{ id: 'canonical-row-1' }] as unknown as ValidatorProjectTransactionData['rows'];
    const gated = resolveValidatorTransactionData({ legacy, canonicalRows, canonicalUnavailable: false });
    assert.equal(gated.datasets.length, 1);
    assert.deepEqual(gated.rows.map((row) => row.id), ['canonical-row-1']);
  });

  it('no transaction data at all stays empty', () => {
    const gated = resolveValidatorTransactionData({ legacy: undefined, canonicalRows: null, canonicalUnavailable: false });
    assert.deepEqual({ datasets: gated.datasets, rows: gated.rows }, { datasets: [], rows: [] });
  });
});
