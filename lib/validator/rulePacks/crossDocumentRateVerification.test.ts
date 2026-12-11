import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import { assembleContractPricingRowsWithCandidates } from '@/lib/contracts/contractPricingAssembly';
import { buildContractRateScheduleRows } from '@/lib/contracts/contractRateScheduleRows';
import { buildInvoiceLineToRateMap, buildRateScheduleItemsWithHumanReview } from '@/lib/validator/projectValidator';
import { buildCanonicalInvoiceRowsFromTypedFields } from '@/lib/invoices/invoiceParser';
import { deriveBillingKeysForRateScheduleItem } from '@/lib/validator/billingKeys';
import { evaluateCrossDocumentRateVerification } from '@/lib/validator/rulePacks/crossDocumentRateVerification';
import {
  type ProjectTotals,
  type ProjectValidatorInput,
  type RateScheduleItem,
  type ValidatorDocumentIdsByFamily,
  type ValidatorFactLookups,
  type ValidatorProjectRow,
} from '@/lib/validator/shared';

const CONTRACT_DOCUMENT_ID = 'contract-doc';
const INVOICE_DOCUMENT_ID = 'invoice-doc';
const SUPPORT_DOCUMENT_ID = 'support-doc';

function makeRateItem(params: {
  recordId: string;
  description: string;
  rate: number;
  sourceCategory?: string | null;
  rateCode?: string | null;
  sourceDocumentId?: string;
}): RateScheduleItem {
  const keys = deriveBillingKeysForRateScheduleItem({
    rate_code: params.rateCode ?? null,
    description: params.description,
    material_type: params.sourceCategory ?? null,
    unit_type: 'CYD',
  });

  return {
    source_document_id: params.sourceDocumentId ?? CONTRACT_DOCUMENT_ID,
    record_id: params.recordId,
    rate_code: params.rateCode ?? null,
    unit_type: 'CYD',
    rate_amount: params.rate,
    material_type: params.sourceCategory ?? null,
    source_category: params.sourceCategory ?? null,
    description: params.description,
    raw_value: {
      description: params.description,
      source_category: params.sourceCategory ?? null,
      rate_amount: params.rate,
      unit_type: 'CYD',
    },
    ...keys,
  };
}

function buildInput(params: {
  rateScheduleItems: RateScheduleItem[];
  invoiceLines: Array<Record<string, unknown>>;
  mobileTickets?: Array<Record<string, unknown>>;
  loadTickets?: Array<Record<string, unknown>>;
  transactionRows?: Array<Record<string, unknown>>;
  hasRateScheduleFacts?: boolean;
  manualRateLinkOverrides?: Map<string, RateScheduleItem>;
}): ProjectValidatorInput {
  const project: ValidatorProjectRow = {
    id: 'project-1',
    organization_id: 'org-1',
    name: 'Golden Project',
    code: 'GOLDEN',
  };
  const familyDocumentIds: ValidatorDocumentIdsByFamily = {
    contract: [CONTRACT_DOCUMENT_ID],
    rate_sheet: [],
    permit: [],
    invoice: [INVOICE_DOCUMENT_ID],
    ticket_support: [SUPPORT_DOCUMENT_ID],
  };
  const factLookups: ValidatorFactLookups = {
    contractProjectCodeFacts: [],
    invoiceProjectCodeFacts: [],
    contractPartyNameFacts: [],
    contractIdentityDocumentIds: [CONTRACT_DOCUMENT_ID],
    pricingContextDocumentIds: [],
    complianceContextDocumentIds: [],
    amendmentContextDocumentIds: [],
    nteFact: null,
    contractDocumentId: CONTRACT_DOCUMENT_ID,
    contractCeilingTypeFact: null,
    contractCeilingType: 'rate_based',
    rateSchedulePresentFact: null,
    rateSchedulePresent: true,
    rateRowCountFact: null,
    rateRowCount: params.hasRateScheduleFacts ? Math.max(params.rateScheduleItems.length, 1) : params.rateScheduleItems.length,
    rateSchedulePagesFact: null,
    rateSchedulePagesDisplay: 'page 1',
    rateUnitsDetectedFact: null,
    rateUnitsDetected: ['CYD'],
    timeAndMaterialsPresentFact: null,
    timeAndMaterialsPresent: false,
    rateScheduleFacts: [],
    rateScheduleItems: params.rateScheduleItems,
    hasRateScheduleFacts: params.hasRateScheduleFacts ?? params.rateScheduleItems.length > 0,
  };
  const projectTotals: ProjectTotals = {
    billed_total: params.invoiceLines.reduce((sum, row) => sum + (Number(row.line_total ?? 0) || 0), 0),
    invoice_count: 1,
    invoice_line_count: params.invoiceLines.length,
    mobile_ticket_count: params.mobileTickets?.length ?? 0,
    load_ticket_count: params.loadTickets?.length ?? 0,
  };

  return {
    project,
    validationPhase: 'billing_review',
    documents: [],
    assembledContractPricingRows: [],
    sourceArtifactSnapshot: [],
    documentRelationships: [],
    precedenceFamilies: [],
    familyDocumentIds,
    governingDocumentIds: familyDocumentIds,
    truthCategoryDocumentIds: {
      contract_identity: [CONTRACT_DOCUMENT_ID],
      pricing: [CONTRACT_DOCUMENT_ID],
      compliance: [],
      amendments: [],
    },
    ruleStateByRuleId: new Map(),
    factsByDocumentId: new Map(),
    allFacts: [],
    mobileTickets: params.mobileTickets ?? [],
    loadTickets: params.loadTickets ?? [],
    invoices: [],
    invoiceLines: params.invoiceLines,
    mobileToLoadsMap: new Map(),
    invoiceLineToRateMap: new Map(),
    manualRateLinkOverrides: params.manualRateLinkOverrides,
    projectTotals,
    factLookups,
    contractValidationContext: null,
    transactionData: params.transactionRows
      ? {
        datasets: [],
        rows: params.transactionRows.map((row, index) => ({
          id: String(row.id ?? `txn-${index + 1}`),
          document_id: String(row.document_id ?? SUPPORT_DOCUMENT_ID),
          project_id: 'project-1',
          invoice_number: row.invoice_number != null ? String(row.invoice_number) : null,
          transaction_number: row.transaction_number != null ? String(row.transaction_number) : null,
          rate_code: row.rate_code != null ? String(row.rate_code) : null,
          billing_rate_key: row.billing_rate_key != null ? String(row.billing_rate_key) : null,
          description_match_key: row.description_match_key != null ? String(row.description_match_key) : null,
          site_material_key: row.site_material_key != null ? String(row.site_material_key) : null,
          invoice_rate_key: row.invoice_rate_key != null ? String(row.invoice_rate_key) : null,
          transaction_quantity: Number(row.transaction_quantity ?? 0),
          extended_cost: Number(row.extended_cost ?? 0),
          invoice_date: row.invoice_date != null ? String(row.invoice_date) : null,
          source_sheet_name: row.source_sheet_name != null ? String(row.source_sheet_name) : 'ticket_query',
          source_row_number: Number(row.source_row_number ?? index + 2),
          record_json: (row.record_json as Record<string, unknown> | undefined) ?? {
            material: row.material ?? null,
            service_item: row.service_item ?? null,
          },
          raw_row_json: (row.raw_row_json as Record<string, unknown> | undefined) ?? {},
          created_at: String(row.created_at ?? '2026-04-01T00:00:00.000Z'),
        })),
      }
      : undefined,
  };
}

describe('cross document rate verification', () => {
  it('retains text-derived evidence while withholding the rate through Validator and cross-document verification', () => {
    const description = 'Vegetative Debris Removal';
    const extracted = buildContractRateScheduleRows({
      rateTable: null,
      rateSchedulePages: [3],
      sourceEntries: [{ id: 'pdf:text:p3:b1', page: 3, text: `${description} $3.00 per ton` }],
    });
    const assembled = assembleContractPricingRowsWithCandidates(extracted, {
      documentId: CONTRACT_DOCUMENT_ID, sourceVersionIdentity: null,
    }).selectedRows;
    const { items } = buildRateScheduleItemsWithHumanReview({
      factsByDocumentId: new Map(),
      rateDocumentIds: [CONTRACT_DOCUMENT_ID],
      contractValidationContext: null,
      assembledContractPricingRows: assembled,
    });
    assert.equal(items.length, 1);
    assert.equal(items[0]!.rate_amount, null);
    const invoiceLine = {
      id: 'withheld-rate-line', description: items[0]!.source_description, invoice_number: '1',
      material: 'Vegetative', unit: 'TON', unit_price: 90, quantity: 10, line_total: 900,
    };
    assert.equal(buildInvoiceLineToRateMap([invoiceLine], items).get(invoiceLine.id), null);
    const result = evaluateCrossDocumentRateVerification(buildInput({
      rateScheduleItems: items,
      invoiceLines: [invoiceLine],
      transactionRows: [{ invoice_number: '1', material: 'Vegetative', service_item: description, transaction_quantity: 10 }],
    }));
    const [unit] = result.summary.validation_units;
    assert.equal(unit?.comparison_status, 'needs_review');
    assert.equal(unit?.contract_rate, null);
    assert.deepEqual(unit?.source_rows.contract_record_ids, [items[0]!.record_id]);
    assert.equal(result.summary.matched_units, 0);
  });


  it('uses a manual rate link when the inline automated matcher has no schedule item', () => {
    const lineId = 'fact:invoice-doc:line:6';
    const manualRateItem: RateScheduleItem = {
      ...makeRateItem({
        recordId: 'manual-rate-row-6',
        description: 'Vegetative Collect Remove Haul Rural Areas ROW to DMS 16 to 30',
        sourceCategory: 'Vegetative',
        rate: 14.5,
      }),
      match_source_kind: 'manual_link',
      manual_link_resolution: 'operator_supplied',
      manual_rate_link_id: 'manual-link-6',
      manual_rate_link_invoice_line_subject_id: lineId,
      manual_rate_link_contract_rate_row_id: 'manual-rate-row-6',
      manual_rate_link_reason: 'Operator confirmed line 6 against Exhibit A.',
    };
    const input = buildInput({
      rateScheduleItems: [],
      hasRateScheduleFacts: true,
      manualRateLinkOverrides: new Map([[lineId, manualRateItem]]),
      invoiceLines: [{
        id: lineId,
        source_document_id: INVOICE_DOCUMENT_ID,
        invoice_number: '2026-002',
        description: 'Vegetative Collect Remove Haul Rural Areas ROW to DMS 16 to 30',
        material: 'Vegetative',
        unit_price: 14.5,
        quantity: 916,
        line_total: 13282,
      }],
      mobileTickets: [{
        id: 'mobile:line-6',
        source_document_id: SUPPORT_DOCUMENT_ID,
        invoice_number: '2026-002',
        material: 'Vegetative',
        unit: 'CYD',
        quantity_cyd: 916,
      }],
    });

    const result = evaluateCrossDocumentRateVerification(input);

    assert.equal(result.findings.length, 0);
    assert.equal(result.summary.matched_units, 1);
    assert.equal(result.summary.validation_units[0]?.contract_match_source, 'manual_link');
    assert.equal(result.summary.validation_units[0]?.manual_link_resolution, 'operator_supplied');
    assert.equal(result.summary.validation_units[0]?.manual_rate_link_id, 'manual-link-6');
    assert.equal(result.summary.validation_units[0]?.source_rows.contract_record_ids[0], 'manual-rate-row-6');
  });

  it('carries manual link provenance in finding evidence when a manual-linked line still fails validation', () => {
    const lineId = 'fact:invoice-doc:line:7';
    const manualRateItem: RateScheduleItem = {
      ...makeRateItem({
        recordId: 'manual-rate-row-7',
        description: 'Vegetative debris haul',
        sourceCategory: 'Vegetative',
        rate: 14.5,
      }),
      match_source_kind: 'manual_link',
      manual_link_resolution: 'record_id_match',
      manual_rate_link_id: 'manual-link-7',
      manual_rate_link_invoice_line_subject_id: lineId,
      manual_rate_link_contract_rate_row_id: 'manual-rate-row-7',
    };
    const input = buildInput({
      rateScheduleItems: [],
      hasRateScheduleFacts: true,
      manualRateLinkOverrides: new Map([[lineId, manualRateItem]]),
      invoiceLines: [{
        id: lineId,
        source_document_id: INVOICE_DOCUMENT_ID,
        invoice_number: '2026-002',
        description: 'Vegetative debris haul',
        material: 'Vegetative',
        unit_price: 99,
        quantity: 10,
        line_total: 990,
      }],
      mobileTickets: [{
        id: 'mobile:line-7',
        source_document_id: SUPPORT_DOCUMENT_ID,
        invoice_number: '2026-002',
        material: 'Vegetative',
        unit: 'CYD',
        quantity_cyd: 10,
      }],
    });

    const result = evaluateCrossDocumentRateVerification(input);
    const finding = result.findings.find(
      (entry) => entry.rule_id === 'CROSS_DOCUMENT_RATE_MATCHES_CONTRACT',
    );

    assert.ok(finding);
    assert.ok(finding.evidence.some((entry) => (
      entry.evidence_type === 'manual_rate_link'
      && entry.record_id === 'manual-link-7'
      && entry.field_value?.includes('"match_source":"manual_link"')
      && entry.field_value?.includes('"manual_link_resolution":"record_id_match"')
    )));
  });

  it('matches contract, invoice, and mobile ticket support through canonical category', () => {
    const input = buildInput({
      rateScheduleItems: [
        makeRateItem({
          recordId: 'rate:veg-grind',
          description: 'Grinding Chipping Vegetative Debris',
          sourceCategory: 'Vegetative',
          rate: 2.25,
        }),
      ],
      invoiceLines: [{
        id: 'line:veg-grind',
        source_document_id: INVOICE_DOCUMENT_ID,
        invoice_number: 'INV-001',
        description: 'Grinding Chipping Vegetative Debris',
        unit_price: 2.25,
        quantity: 10,
        line_total: 22.5,
      }],
      mobileTickets: [{
        id: 'mobile:1',
        source_document_id: SUPPORT_DOCUMENT_ID,
        invoice_number: 'INV-001',
        material: 'Vegetative',
        unit: 'CYD',
        quantity_cyd: 10,
      }],
    });

    const result = evaluateCrossDocumentRateVerification(input);

    assert.equal(result.findings.length, 0);
    assert.equal(result.summary.matched_units, 1);
    assert.equal(result.summary.validation_units[0]?.canonical_category, 'management_reduction');
    assert.equal(result.summary.validation_units[0]?.comparison_status, 'match');
  });

  it('matches invoice 2026-002 line 1F to the contract row by rate code and unit price without using quantity', () => {
    const description = 'Vegetative Collect Remove Haul Rural Areas ROW to DMS 16 to 30';
    const input = buildInput({
      rateScheduleItems: [
        makeRateItem({
          recordId: 'rate:1F',
          rateCode: '1F',
          description,
          sourceCategory: 'Vegetative',
          rate: 14.5,
        }),
      ],
      invoiceLines: [{
        id: 'invoice-line-2026-002-1F',
        source_document_id: INVOICE_DOCUMENT_ID,
        invoice_number: '2026-002',
        rate_code: '1F',
        description,
        unit_price: 14.5,
        quantity: 916,
        line_total: 13282,
      }],
      mobileTickets: [{
        id: 'mobile:2026-002-1F',
        source_document_id: SUPPORT_DOCUMENT_ID,
        invoice_number: '2026-002',
        material: 'Vegetative',
        quantity_cyd: 916,
      }],
    });

    const result = evaluateCrossDocumentRateVerification(input);

    assert.equal(result.findings.length, 0);
    assert.equal(result.summary.matched_units, 1);
    assert.equal(result.summary.missing_contract_rate_units, 0);
    assert.equal(result.summary.validation_units[0]?.invoice_number, '2026-002');
    assert.equal(result.summary.validation_units[0]?.invoice_rate, 14.5);
    assert.equal(result.summary.validation_units[0]?.contract_rate, 14.5);
    assert.equal(result.summary.validation_units[0]?.comparison_status, 'match');
  });

  it('uses operational fallback when the contract row lacks the invoice monitoring rate code', () => {
    const input = buildInput({
      rateScheduleItems: [
        makeRateItem({
          recordId: 'rate:veg-row-dms-0-15',
          description:
            'Cubic Yard | Vegetative Collect, Remove & Haul | 0-15 Miles from ROW to DMS | from Unincorporated Neighborhoods',
          sourceCategory: 'Vegetative',
          rate: 6.9,
        }),
      ],
      invoiceLines: [{
        id: 'invoice-line-2026-002-1A',
        source_document_id: INVOICE_DOCUMENT_ID,
        invoice_number: '2026-002',
        rate_code: '1A',
        description: 'Vegetative Collect Remove Haul Unincorporated Neighborhoods ROW to DMS 0 to 15',
        unit_price: 6.9,
        quantity: 43894,
        line_total: 302868.6,
      }],
      mobileTickets: [ {
        id: 'mobile:2026-002-1A',
        source_document_id: SUPPORT_DOCUMENT_ID,
        invoice_number: '2026-002',
        rate_code: '1A',
        material: 'Vegetative',
        quantity_cyd: 43894,
      }],
    });

    const result = evaluateCrossDocumentRateVerification(input);

    assert.equal(result.findings.length, 0);
    assert.equal(result.summary.matched_units, 1);
    assert.equal(result.summary.missing_contract_rate_units, 0);
    assert.equal(result.summary.validation_units[0]?.contract_rate_found, true);
    assert.equal(result.summary.validation_units[0]?.contract_rate, 6.9);
    assert.equal(result.summary.validation_units[0]?.comparison_status, 'match');
  });

  it('keeps same-rate unrelated contract rows from clearing missing contract rate blockers', () => {
    const input = buildInput({
      rateScheduleItems: [
        makeRateItem({
          recordId: 'rate:unrelated',
          description: 'Temporary road repair crew standby',
          sourceCategory: 'Road Repair',
          rate: 6.9,
        }),
      ],
      invoiceLines: [{
        id: 'invoice-line-2026-002-1A',
        source_document_id: INVOICE_DOCUMENT_ID,
        invoice_number: '2026-002',
        rate_code: '1A',
        description: 'Vegetative Collect Remove Haul Unincorporated Neighborhoods ROW to DMS 0 to 15',
        unit_price: 6.9,
        quantity: 43894,
        line_total: 302868.6,
      }],
      mobileTickets: [{
        id: 'mobile:2026-002-1A',
        source_document_id: SUPPORT_DOCUMENT_ID,
        invoice_number: '2026-002',
        rate_code: '1A',
        material: 'Vegetative',
        quantity_cyd: 43894,
      }],
    });

    const result = evaluateCrossDocumentRateVerification(input);

    assert.equal(result.summary.missing_contract_rate_units, 1);
    assert.equal(result.findings[0]?.rule_id, 'CROSS_DOCUMENT_CONTRACT_RATE_EXISTS');
  });

  it('reports a variance on an operational fallback row when the invoice rate differs', () => {
    const input = buildInput({
      rateScheduleItems: [
        makeRateItem({
          recordId: 'rate:veg-row-dms-0-15',
          description:
            'Cubic Yard | Vegetative Collect, Remove & Haul | 0-15 Miles from ROW to DMS | from Unincorporated Neighborhoods',
          sourceCategory: 'Vegetative',
          rate: 6.9,
        }),
      ],
      invoiceLines: [{
        id: 'invoice-line-2026-002-1A',
        source_document_id: INVOICE_DOCUMENT_ID,
        invoice_number: '2026-002',
        rate_code: '1A',
        description: 'Vegetative Collect Remove Haul Unincorporated Neighborhoods ROW to DMS 0 to 15',
        unit_price: 7.25,
        quantity: 43894,
        line_total: 318231.5,
      }],
      mobileTickets: [{
        id: 'mobile:2026-002-1A',
        source_document_id: SUPPORT_DOCUMENT_ID,
        invoice_number: '2026-002',
        rate_code: '1A',
        material: 'Vegetative',
        quantity_cyd: 43894,
      }],
    });

    const result = evaluateCrossDocumentRateVerification(input);

    // Overbilling against a found row is a variance, never a missing rate.
    assert.equal(result.summary.rate_mismatch_units, 1);
    assert.equal(result.summary.missing_contract_rate_units, 0);
    assert.notEqual(result.findings[0]?.rule_id, 'CROSS_DOCUMENT_CONTRACT_RATE_EXISTS');
    assert.ok(result.findings.length > 0);
  });

  it('reports a variance when the invoice rate differs from a same-description row', () => {
    const input = buildInput({
      rateScheduleItems: [
        makeRateItem({
          recordId: 'rate:tree-25-36',
          description: 'Hazardous Tree 25 36 in',
          sourceCategory: 'Tree Operations',
          rate: 315,
        }),
      ],
      invoiceLines: [{
        id: 'line:tree-25-36',
        source_document_id: INVOICE_DOCUMENT_ID,
        invoice_number: 'INV-002',
        description: 'Hazardous Tree 25 36 in',
        unit_price: 350,
        quantity: 1,
        line_total: 350,
      }],
      loadTickets: [{
        id: 'unit:1',
        source_document_id: SUPPORT_DOCUMENT_ID,
        invoice_number: 'INV-002',
        service_item: 'Hazardous Tree 25 36 in',
        unit: 'Each',
        quantity: 1,
      }],
    });

    const result = evaluateCrossDocumentRateVerification(input);

    // Overbilling against a found row is a variance, never a missing rate.
    assert.equal(result.summary.rate_mismatch_units, 1);
    assert.equal(result.summary.missing_contract_rate_units, 0);
    assert.equal(result.summary.validation_units[0]?.support_families[0], 'mobile_unit_ticket');
    assert.notEqual(result.findings[0]?.rule_id, 'CROSS_DOCUMENT_CONTRACT_RATE_EXISTS');
    assert.ok(result.findings.length > 0);
  });

  it('reports unseparated, differently priced contract rows as ambiguous, not as a missing rate', () => {
    const input = buildInput({
      rateScheduleItems: [
        makeRateItem({
          recordId: 'rate:tree-25-36:zone-a',
          description: 'Hazardous Tree 25 36 in',
          sourceCategory: 'Tree Operations',
          rate: 315,
        }),
        makeRateItem({
          recordId: 'rate:tree-25-36:zone-b',
          description: 'Hazardous Tree 25 36 in',
          sourceCategory: 'Tree Operations',
          rate: 340,
        }),
      ],
      invoiceLines: [{
        id: 'line:tree-25-36',
        source_document_id: INVOICE_DOCUMENT_ID,
        invoice_number: 'INV-002',
        description: 'Hazardous Tree 25 36 in',
        unit_price: 340,
        quantity: 1,
        line_total: 340,
      }],
      loadTickets: [{
        id: 'unit:1',
        source_document_id: SUPPORT_DOCUMENT_ID,
        invoice_number: 'INV-002',
        service_item: 'Hazardous Tree 25 36 in',
        unit: 'Each',
        quantity: 1,
      }],
    });

    const result = evaluateCrossDocumentRateVerification(input);
    const unit = result.summary.validation_units[0];

    assert.equal(result.summary.ambiguous_contract_rate_units, 1);
    assert.equal(result.summary.missing_contract_rate_units, 0);
    assert.equal(result.summary.matched_units, 0);
    assert.equal(unit?.comparison_status, 'ambiguous_contract_rate');
    assert.equal(unit?.contract_rate_found, false);
    assert.deepEqual(
      unit?.contract_candidates?.map((candidate) => candidate.rate).sort(),
      [315, 340],
    );
    // The billed rate did not pick the 340 row.
    assert.equal(unit?.contract_rate, null);
    const finding = result.findings.find((entry) => entry.rule_id === 'CROSS_DOCUMENT_CONTRACT_RATE_EXISTS');
    assert.match(String(finding?.actual), /2 contract rate rows fit this line and price it differently/);
  });

  it('does not create category mismatch when support confirms line category and contract rate aligns', () => {
    const input = buildInput({
      rateScheduleItems: [
        makeRateItem({
          recordId: 'rate:2b',
          rateCode: '2B',
          description: 'Grinding and Chipping Vegetative Debris',
          sourceCategory: 'Management & Reduction',
          rate: 2.25,
        }),
      ],
      invoiceLines: [{
        id: 'line:2b',
        source_document_id: INVOICE_DOCUMENT_ID,
        invoice_number: '2026-003',
        rate_code: '2B',
        description: 'Management Reduction Grinding Chipping Vegetative Debris',
        unit_price: 2.25,
        quantity: 100,
        line_total: 225,
      }],
      transactionRows: [{
        id: 'txn:veg-2b',
        document_id: SUPPORT_DOCUMENT_ID,
        invoice_number: '2026-003',
        rate_code: '2B',
        billing_rate_key: '2B',
        invoice_rate_key: '2026003::2B',
        material: 'Vegetative',
        transaction_quantity: 10,
        extended_cost: 100,
      }],
    });

    const result = evaluateCrossDocumentRateVerification(input);

    assert.equal(result.summary.category_mismatch_units, 0);
    assert.equal(result.findings.some((finding) => finding.rule_id === 'CROSS_DOCUMENT_CANONICAL_CATEGORY_ALIGNS'), false);
    assert.equal(result.summary.matched_units, 1);
  });

  it('does not allow a vegetative ticket from this project to support another project contract lifecycle row', () => {
    const input = buildInput({
      rateScheduleItems: [
        makeRateItem({
          recordId: 'rate:project-b-2b',
          rateCode: '2B',
          description: 'Grinding and Chipping Vegetative Debris',
          sourceCategory: 'Management & Reduction',
          sourceDocumentId: 'project-b-contract',
          rate: 2.25,
        }),
      ],
      invoiceLines: [{
        id: 'line:project-a-2b',
        source_document_id: INVOICE_DOCUMENT_ID,
        invoice_number: '2026-003',
        rate_code: '2B',
        description: 'Management Reduction Grinding Chipping Vegetative Debris',
        unit_price: 2.25,
        quantity: 100,
        line_total: 225,
      }],
      transactionRows: [{
        id: 'txn:project-a-veg-2b',
        document_id: SUPPORT_DOCUMENT_ID,
        invoice_number: '2026-003',
        rate_code: '2B',
        billing_rate_key: '2B',
        invoice_rate_key: '2026003::2B',
        material: 'Vegetative',
        transaction_quantity: 10,
        extended_cost: 100,
      }],
    });

    const result = evaluateCrossDocumentRateVerification(input);

    assert.equal(result.summary.matched_units, 0);
    assert.equal(result.summary.category_mismatch_units, 1);
  });

  it('detects category mismatch when invoice category and ticket support category differ', () => {
    const input = buildInput({
      rateScheduleItems: [
        makeRateItem({
          recordId: 'rate:veg-haul',
          rateCode: '1A',
          description: 'Vegetative haul line',
          sourceCategory: 'Vegetative',
          rate: 6.9,
        }),
      ],
      invoiceLines: [{
        id: 'line:veg-haul',
        source_document_id: INVOICE_DOCUMENT_ID,
        invoice_number: 'INV-003',
        rate_code: '1A',
        description: 'Vegetative haul line',
        unit_price: 6.9,
        quantity: 2,
        line_total: 13.8,
      }],
      mobileTickets: [{
        id: 'mobile:cd',
        source_document_id: SUPPORT_DOCUMENT_ID,
        invoice_number: 'INV-003',
        rate_code: '1A',
        material: 'C&D',
        quantity_cyd: 2,
      }],
    });

    const result = evaluateCrossDocumentRateVerification(input);

    assert.equal(result.summary.category_mismatch_units, 1);
    assert.deepEqual(result.summary.validation_units[0]?.support_observed_categories, [
      'construction_demolition',
    ]);
    assert.equal(result.findings[0]?.rule_id, 'CROSS_DOCUMENT_CANONICAL_CATEGORY_ALIGNS');
  });


  it('preserves pending rate evidence messaging when rate rows exist but require review', () => {
    const result = evaluateCrossDocumentRateVerification(buildInput({
      rateScheduleItems: [],
      hasRateScheduleFacts: true,
      invoiceLines: [{
        id: 'line:pending-rate-review',
        source_document_id: INVOICE_DOCUMENT_ID,
        invoice_number: 'INV-006',
        description: 'Loading Hauling Vegetative Debris',
        unit_price: 27,
        quantity: 4,
        line_total: 108,
      }],
      mobileTickets: [{
        id: 'mobile:veg-pending',
        source_document_id: SUPPORT_DOCUMENT_ID,
        invoice_number: 'INV-006',
        material: 'Vegetative',
        quantity_cyd: 4,
      }],
    }));

    assert.equal(result.summary.missing_contract_rate_units, 1);
    assert.equal(result.findings[0]?.rule_id, 'CROSS_DOCUMENT_CONTRACT_RATE_EXISTS');
    assert.equal(result.findings[0]?.actual, 'Rate schedule exists but requires review before approval');
  });

  it('separates missing contract rate from fully unsupported invoice work', () => {
    const missingContract = evaluateCrossDocumentRateVerification(buildInput({
      rateScheduleItems: [],
      invoiceLines: [{
        id: 'line:unknown-supported',
        source_document_id: INVOICE_DOCUMENT_ID,
        invoice_number: 'INV-004',
        description: 'Grinding Chipping Vegetative Debris',
        unit_price: 2.25,
        quantity: 4,
        line_total: 9,
      }],
      mobileTickets: [{
        id: 'mobile:veg',
        source_document_id: SUPPORT_DOCUMENT_ID,
        invoice_number: 'INV-004',
        material: 'Vegetative',
        quantity_cyd: 4,
      }],
    }));

    const unsupported = evaluateCrossDocumentRateVerification(buildInput({
      rateScheduleItems: [],
      invoiceLines: [{
        id: 'line:unknown-unsupported',
        source_document_id: INVOICE_DOCUMENT_ID,
        invoice_number: 'INV-005',
        description: 'Grinding Chipping Vegetative Debris',
        unit_price: 2.25,
        quantity: 4,
        line_total: 9,
      }],
      mobileTickets: [],
    }));

    assert.equal(missingContract.summary.missing_contract_rate_units, 1);
    assert.equal(missingContract.findings[0]?.rule_id, 'CROSS_DOCUMENT_CONTRACT_RATE_EXISTS');
    assert.equal(unsupported.summary.unsupported_work_units, 1);
    assert.equal(unsupported.findings[0]?.rule_id, 'CROSS_DOCUMENT_INVOICE_WORK_SUPPORTED');
  });
});

// Route and pricing dimension integrity (FRI V1-09/V1-10 recovery). The route a
// line states, whether as the PR #318 `route` field or in its description, and
// its unit are independent contractual dimensions: they choose the row first,
// and only then is the billed rate compared against it.
describe('route and unit dimensions select the contractual row before the billed rate', () => {
  const HAUL = 'Loading and Hauling Vegetative Debris';
  const routed = (recordId: string, rate: number, route: string | null) => ({
    ...makeRateItem({ recordId, rateCode: 'D01', description: HAUL, sourceCategory: 'Vegetative', rate }),
    route,
  });
  const rowToDms = routed('rate:d01:row-dms', 27, 'ROW to DMS');
  const dmsToFds = routed('rate:d01:dms-fds', 29, 'DMS to FDS');
  const line = (extra: Record<string, unknown>) => ({
    id: 'line:d01',
    source_document_id: INVOICE_DOCUMENT_ID,
    invoice_number: 'INV-77',
    rate_code: 'D01',
    description: HAUL,
    quantity: 100,
    ...extra,
  });
  const tickets = [{
    id: 'load:1', source_document_id: SUPPORT_DOCUMENT_ID, invoice_number: 'INV-77',
    rate_code: 'D01', service_item: HAUL, unit: 'CYD', quantity: 100,
  }];
  const evaluate = (rows: RateScheduleItem[], invoiceLine: Record<string, unknown>) => {
    const result = evaluateCrossDocumentRateVerification(buildInput({
      rateScheduleItems: rows, invoiceLines: [invoiceLine], loadTickets: tickets,
    }));
    return { result, unit: result.summary.validation_units[0] };
  };

  it('the stated route field selects its row; billing the other route price is a variance', () => {
    const { unit } = evaluate([rowToDms, dmsToFds], line({ route: 'DMS to FDS', unit_price: 27, line_total: 2700 }));
    assert.equal(unit?.contract_rate_found, true);
    assert.equal(unit?.contract_rate, 29);
    assert.equal(unit?.comparison_status, 'rate_mismatch');
  });

  it('a route stated only in the description selects its row too', () => {
    const { unit } = evaluate([rowToDms, dmsToFds], line({ description: `${HAUL} ROW to DMS`, unit_price: 27, line_total: 2700 }));
    assert.equal(unit?.contract_rate, 27);
  });

  it('missing route information leaves differently priced variants ambiguous, even when the billed rate equals one', () => {
    const { result, unit } = evaluate([rowToDms, dmsToFds], line({ unit_price: 29, line_total: 2900 }));
    assert.equal(unit?.comparison_status, 'ambiguous_contract_rate');
    assert.equal(unit?.contract_rate, null);
    assert.equal(result.summary.matched_units, 0);
  });

  it('a route no contract row states selects nothing, not the lone exact-code row', () => {
    const { unit } = evaluate([rowToDms], line({ route: 'ROW to FDS', unit_price: 27, line_total: 2700 }));
    assert.equal(unit?.contract_rate_found, false);
    assert.notEqual(unit?.comparison_status, 'match');
  });

  it('the unit of measure selects between rows that share code, description and route', () => {
    const tonBase = routed('rate:d01:row-dms:ton', 40, 'ROW to DMS');
    const perTon = { ...tonBase, unit_type: 'TON', raw_value: { ...(tonBase.raw_value as object), unit_type: 'TON' } };
    const { unit } = evaluate([rowToDms, perTon], line({ route: 'ROW to DMS', unit: 'TON', unit_price: 27, line_total: 2700 }));
    assert.equal(unit?.contract_rate, 40);
    assert.equal(unit?.comparison_status, 'rate_mismatch');
  });

  it('carries the PR #318 route from typed invoice fields through the canonical line to the matcher', () => {
    const canonical = buildCanonicalInvoiceRowsFromTypedFields({
      documentId: INVOICE_DOCUMENT_ID,
      typedFields: {
        invoice_number: 'INV-77',
        line_items: [{
          line_code: 'D01', line_description: HAUL, quantity: 100, unit: 'CYD',
          route: 'DMS to FDS', unit_price: 27, line_total: 2700,
        }],
      },
    });
    assert.equal(canonical.invoiceLines[0]?.route, 'DMS to FDS');
    const { unit } = evaluate([rowToDms, dmsToFds], canonical.invoiceLines[0]!);
    assert.equal(unit?.contract_rate, 29);
    assert.equal(unit?.comparison_status, 'rate_mismatch');
  });
});
