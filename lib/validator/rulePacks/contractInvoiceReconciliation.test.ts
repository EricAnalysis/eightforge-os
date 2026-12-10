import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import { collapseEffectiveFactRecords, type EffectiveFactRecord } from '@/lib/effectiveFacts';
import type { DocumentFactOverrideRow } from '@/lib/documentFactOverrides';
import { resolveAnchoredInvoiceOverrides, type InvoiceOverrideAnchor } from '@/lib/invoices/invoiceFactOverrides';
import { buildCanonicalInvoiceRowsFromTypedFields, extractInvoiceTypedFields } from '@/lib/invoices/invoiceParser';
import { runDocumentPipeline } from '@/lib/pipeline/documentPipeline';
import { evaluateProjectExposure } from '@/lib/validator/exposure';
import { applyEffectiveInvoiceFacts, buildFactsByDocumentId } from '@/lib/validator/projectValidator';
import { evaluateContractInvoiceReconciliation } from '@/lib/validator/rulePacks/contractInvoiceReconciliation';
import {
  buildValidationSummary,
  type ProjectTotals,
  type ProjectValidatorInput,
  type RateScheduleItem,
  type ValidatorDocumentIdsByFamily,
  type ValidatorFactLookups,
  type ValidatorFactRecord,
  type ValidatorProjectRow,
} from '@/lib/validator/shared';

const TEST_TIMESTAMP = '1970-01-01T00:00:00.000Z';
const CONTRACT_DOCUMENT_ID = 'contract-1';
const INVOICE_DOCUMENT_IDS = ['invoice-2026-002', 'invoice-2026-003'] as const;

describe('invoice reconciliation from a stored extraction and human disposition', () => {
  const documentId = INVOICE_DOCUMENT_IDS[0];
  const organizationId = 'org-1';
  const invoiceText = (footer: string[]) => [
    'INVOICE',
    'Invoice Number: 2026-002',
    'Vendor: Example Debris Services LLC',
    'Vegetative debris ROW to DMS 100 CYD $6.90 $690.00',
    'Stump removal 12 EA $45.50 $546.00',
    ...footer,
  ].join('\n');

  function evaluate(text: string, typed: Record<string, unknown>, overrides: DocumentFactOverrideRow[] = [],
    anchors: InvoiceOverrideAnchor[] = []) {
    const extractionData = {
      fields: { typed_fields: typed },
      extraction: { text_preview: text, content_layers_v1: { pdf: {
        evidence: text.split('\n').map((line, index) => ({
          id: `page-1-line-${index}`, kind: 'text', source_type: 'pdf', source_document_id: documentId,
          description: line, text: line, location: { page: 1, label: line }, confidence: 0.9, weak: false,
        })),
      } } },
    };
    const pipeline = runDocumentPipeline({
      documentId, documentType: 'invoice', documentName: 'invoice.pdf', documentTitle: 'Invoice',
      projectName: null, extractionData, relatedDocs: [],
      invoiceOverrides: resolveAnchoredInvoiceOverrides(overrides, anchors),
    });
    const { factsByDocumentId } = buildFactsByDocumentId({
      documents: [{ id: documentId, organization_id: organizationId, project_id: 'project-1',
        title: 'Invoice', name: 'invoice.pdf', document_type: 'invoice', created_at: TEST_TIMESTAMP }],
      factRows: [], legacyRowsByDocumentId: new Map(), overrideRows: overrides, reviewRows: [], invoiceOverrideAnchors: anchors,
    });
    const canonical = buildCanonicalInvoiceRowsFromTypedFields({ documentId, typedFields: typed, extractionData });
    assert.ok(canonical.invoiceRow);
    const effective = applyEffectiveInvoiceFacts({
      invoices: [canonical.invoiceRow], invoiceLines: canonical.invoiceLines, factsByDocumentId,
      invoiceDocumentIds: [documentId],
    });
    const input = buildInput({ invoiceRows: effective.invoices, invoiceLines: effective.invoiceLines });
    input.factsByDocumentId = factsByDocumentId;
    const validator = evaluateContractInvoiceReconciliation(input);
    const exposure = evaluateProjectExposure(input, validator.findings).summary?.invoices[0];
    return {
      decision: pipeline.decisions.find((item) => item.id.startsWith('invoice:amount_')),
      ruleStatus: validator.summary.invoice_total_status,
      exposure,
    };
  }

  it.each([
    { key: 'tax_amount', value: 8.5, quote: 'Sales Tax $8.50', total: 1244.5 },
    { key: 'retainage_amount', value: 12.5, quote: 'Retainage ($12.50)', total: 1223.5 },
    { key: 'invoice_adjustment_amount', value: 0.5, quote: 'Settlement deduction $0.50', total: 1235.5 },
    { key: 'invoice_adjustment_amount', value: -0.5, quote: 'Settlement deduction reversal ($0.50)', total: 1236.5 },
  ])('honors cited $key in both decisions after recomputing, preserving stated billed exposure', ({ key, value, quote, total }) => {
    const text = invoiceText([quote, `Invoice Total $${total.toFixed(2)}`]);
    const typed = extractInvoiceTypedFields({ text }) as unknown as Record<string, unknown>;
    const override: DocumentFactOverrideRow = {
      id: 'financial-review', organization_id: organizationId, document_id: documentId, field_key: key,
      value_json: value, action_type: 'add', raw_value: null, reason: 'Read the separately labelled amount',
      created_by: 'reviewer', created_at: TEST_TIMESTAMP, is_active: true, supersedes_override_id: null,
    };
    const anchor: InvoiceOverrideAnchor = {
      id: 'financial-citation', organization_id: organizationId, document_id: documentId, override_id: override.id,
      field_key: key, page_number: 1, quote_text: quote, snippet: null, is_primary: true,
    };
    for (const anchors of [
      [],
      [{ ...anchor, document_id: 'another-document' }],
      [{ ...anchor, quote_text: '$99.00' }],
      [{ ...anchor, quote_text: `Tax or retainage rate ${Math.abs(value)}%` }],
    ]) {
      const open = evaluate(text, typed, [override], anchors);
      assert.equal(open.decision?.id, 'invoice:amount_unreconciled');
      assert.equal(open.ruleStatus, 'MISMATCH');
      assert.equal(open.exposure?.billed_amount, total);
    }
    const closed = evaluate(text, typed, [override], [anchor]);
    assert.equal(closed.decision?.id, 'invoice:amount_confirmed');
    assert.ok(closed.decision?.evidence_objects.some((evidence) => evidence.id === anchor.id && evidence.location.page === 1));
    assert.equal(closed.ruleStatus, 'MATCH');
    assert.equal(closed.exposure?.billed_amount, total);
    assert.equal(closed.exposure?.billed_amount_source, 'invoice_total');
  });

  it('rejects a legacy subtotal copy and counts repeated typed identities once in the exposure fallback', () => {
    const text = invoiceText(['Subtotal $1,236.00']);
    const parsed = extractInvoiceTypedFields({ text });
    const legacy = {
      ...parsed,
      raw_sections: { ...parsed.raw_sections, total_amount_basis: undefined },
      line_items: [
        { ...parsed.line_items[0], line_id: 'same-physical-row' },
        { ...parsed.line_items[0], line_id: 'same-physical-row' },
        parsed.line_items[1],
      ],
    };
    const result = evaluate(text, legacy);
    assert.equal(result.decision?.id, 'invoice:amount_missing');
    assert.equal(result.ruleStatus, 'MISSING');
    assert.equal(result.exposure?.billed_amount, 1236);
    assert.equal(result.exposure?.billed_amount_source, 'line_total_fallback');
  });

  it('reads one rounded cent per physical fractional line, refusing an inflated stated total', () => {
    const text = invoiceText(['Invoice Total $2.02']);
    const parsed = extractInvoiceTypedFields({ text });
    const physicalLine = { line_id: 'fractional-row', line_description: 'Fractional work',
      quantity: 0.3, unit_price: 3.35, line_total: 1.01 };
    const result = evaluate(text.split('\n').filter((line) => !line.includes('Stump') && !line.includes('Vegetative')).join('\n'),
      { ...parsed, line_items: [physicalLine, physicalLine] });
    assert.equal(result.decision?.id, 'invoice:amount_unreconciled');
    assert.equal(result.ruleStatus, 'MISMATCH');
    assert.equal(result.exposure?.billed_amount, 2.02);
    assert.equal(result.exposure?.billed_amount_source, 'invoice_total');
  });
});

function makeFactRecord(
  documentId: string,
  key: string,
  value: unknown,
  source: ValidatorFactRecord['source'] = 'normalized_row',
): ValidatorFactRecord {
  return {
    id: `${documentId}:${key}`,
    document_id: documentId,
    key,
    value,
    source,
    field_type: null,
    evidence: [{
      id: `fact:${documentId}:${key}`,
      finding_id: `fact:${documentId}:${key}`,
      evidence_type: 'fact',
      source_document_id: documentId,
      source_page: key === 'rate_table' ? 8 : key === 'owner_name' ? 1 : 2,
      fact_id: `${documentId}:${key}`,
      record_id: `${documentId}:${key}`,
      field_name: key,
      field_value:
        typeof value === 'string'
          ? value
          : JSON.stringify(value) ?? null,
      note: `Test fact for ${key}.`,
      created_at: TEST_TIMESTAMP,
    }],
  };
}

function makeRateItem(rateCode: string, rate: number): RateScheduleItem {
  return {
    source_document_id: CONTRACT_DOCUMENT_ID,
    record_id: `schedule:${rateCode}`,
    rate_code: rateCode,
    unit_type: 'cubic yard',
    rate_amount: rate,
    material_type: 'vegetative debris',
    description: `Schedule line ${rateCode}`,
    raw_value: {
      rate_code: rateCode,
      rate_amount: rate,
      description: `Schedule line ${rateCode}`,
      source_page: 8,
    },
  };
}

function buildInput(params?: {
  invoiceRows?: Array<Record<string, unknown>>;
  invoiceLines?: Array<Record<string, unknown>>;
  rateScheduleItems?: RateScheduleItem[];
}): ProjectValidatorInput {
  const project: ValidatorProjectRow = {
    id: 'project-1',
    organization_id: 'org-1',
    name: 'Williamson project',
    code: 'WIL-1',
  };

  const invoiceRows = (params?.invoiceRows ?? []) as Array<Record<string, unknown>>;
  const invoiceLines = (params?.invoiceLines ?? []) as Array<Record<string, unknown>>;
  const derivedInvoiceDocumentIds = Array.from(new Set([
    ...invoiceRows
      .map((row) => String(row.source_document_id ?? row.document_id ?? ''))
      .filter((value) => value.length > 0),
    ...invoiceLines
      .map((row) => String(row.source_document_id ?? row.document_id ?? ''))
      .filter((value) => value.length > 0),
  ]));
  const invoiceDocumentIds = derivedInvoiceDocumentIds.length > 0
    ? derivedInvoiceDocumentIds
    : [...INVOICE_DOCUMENT_IDS];

  const familyDocumentIds: ValidatorDocumentIdsByFamily = {
    contract: [CONTRACT_DOCUMENT_ID],
    rate_sheet: [],
    permit: [],
    invoice: invoiceDocumentIds,
    ticket_support: [],
  };

  const contractFacts = [
    makeFactRecord(CONTRACT_DOCUMENT_ID, 'contractor_name', 'Aftermath Disaster Recovery, Inc.'),
    makeFactRecord(CONTRACT_DOCUMENT_ID, 'owner_name', 'Williamson County, Tennessee'),
    makeFactRecord(CONTRACT_DOCUMENT_ID, 'effective_date', '2026-02-09'),
    makeFactRecord(CONTRACT_DOCUMENT_ID, 'expiration_date', '2026-05-10'),
    makeFactRecord(CONTRACT_DOCUMENT_ID, 'contract_ceiling_type', 'rate_based'),
    makeFactRecord(CONTRACT_DOCUMENT_ID, 'rate_schedule_present', true),
    makeFactRecord(CONTRACT_DOCUMENT_ID, 'rate_row_count', 46),
    makeFactRecord(CONTRACT_DOCUMENT_ID, 'rate_schedule_pages', 'pages 8-11'),
    makeFactRecord(
      CONTRACT_DOCUMENT_ID,
      'rate_table',
      (params?.rateScheduleItems ?? []).map((item) => item.raw_value),
    ),
  ];

  const rateScheduleItems = params?.rateScheduleItems ?? [];
  const factsByDocumentId = new Map<string, ValidatorFactRecord[]>([
    [CONTRACT_DOCUMENT_ID, contractFacts],
  ]);
  for (const documentId of invoiceDocumentIds) {
    const invoiceNumber = invoiceRows.find((row) => row.source_document_id === documentId)?.invoice_number
      ?? invoiceLines.find((row) => row.source_document_id === documentId)?.invoice_number
      ?? documentId;
    factsByDocumentId.set(documentId, [
      makeFactRecord(documentId, 'invoice_number', invoiceNumber),
      makeFactRecord(documentId, 'contractor_name', 'Aftermath Disaster Recovery, Inc.'),
    ]);
  }

  const billedTotal = invoiceLines.reduce((sum, row) => sum + (Number(row.line_total ?? 0) || 0), 0);

  const factLookups: ValidatorFactLookups = {
    contractProjectCodeFacts: [],
    invoiceProjectCodeFacts: [],
    contractPartyNameFacts: [contractFacts[0]!],
    contractIdentityDocumentIds: [CONTRACT_DOCUMENT_ID],
    pricingContextDocumentIds: [],
    complianceContextDocumentIds: [],
    amendmentContextDocumentIds: [],
    nteFact: null,
    contractDocumentId: CONTRACT_DOCUMENT_ID,
    contractCeilingTypeFact: contractFacts[4] ?? null,
    contractCeilingType: 'rate_based',
    rateSchedulePresentFact: contractFacts[5] ?? null,
    rateSchedulePresent: true,
    rateRowCountFact: contractFacts[6] ?? null,
    rateRowCount: 46,
    rateSchedulePagesFact: contractFacts[7] ?? null,
    rateSchedulePagesDisplay: 'pages 8-11',
    rateUnitsDetectedFact: null,
    rateUnitsDetected: [],
    timeAndMaterialsPresentFact: null,
    timeAndMaterialsPresent: false,
    rateScheduleFacts: [contractFacts[8]!],
    rateScheduleItems,
    hasRateScheduleFacts: true,
  };

  const projectTotals: ProjectTotals = {
    billed_total: billedTotal,
    invoice_count: invoiceRows.length,
    invoice_line_count: invoiceLines.length,
    mobile_ticket_count: 0,
    load_ticket_count: 0,
  };

  const invoiceLineToRateMap = new Map<string, RateScheduleItem | null>();
  for (const line of invoiceLines) {
    const lineId = String(line.id ?? line.invoice_line_id ?? line.line_id);
    const rateCode = String(line.rate_code ?? line.contract_rate_code ?? '').trim().toUpperCase();
    invoiceLineToRateMap.set(
      lineId,
      rateScheduleItems.find((item) => item.rate_code === rateCode) ?? null,
    );
  }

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
    factsByDocumentId,
    allFacts: [...factsByDocumentId.values()].flat(),
    mobileTickets: [],
    loadTickets: [],
    invoices: invoiceRows,
    invoiceLines,
    mobileToLoadsMap: new Map(),
    invoiceLineToRateMap,
    projectTotals,
    factLookups,
    contractValidationContext: null,
  };
}

describe('contract invoice reconciliation validator', () => {
  it('withholds conflicting expiration observations instead of reusing a canonical blob date', () => {
    const input = buildInput();
    const facts = input.factsByDocumentId.get(CONTRACT_DOCUMENT_ID)!;
    input.factsByDocumentId.set(CONTRACT_DOCUMENT_ID, facts.map(fact => fact.key === 'expiration_date'
      ? { ...fact, value: null, extractionConflict: { state: 'extraction_conflict' as const, value: null, stateReason: 'conflicting_active_extraction_values' as const, requiresReview: true as const } }
      : fact));
    input.contractValidationContext = {
      analysis: { contract_identity: {}, term_model: { expiration_date: { value: '2020-01-01' } } },
    } as ProjectValidatorInput['contractValidationContext'];
    const result = evaluateContractInvoiceReconciliation(input);
    assert.equal(result.summary.service_period_status, 'MISSING');
    assert.equal(result.findings.some(finding => finding.rule_id === 'FINANCIAL_INVOICE_SERVICE_PERIOD_WITHIN_CONTRACT_TERM'), false);
  });

  it('does not block when vendor names only differ by legal suffix and punctuation', () => {
    const input = buildInput({
      invoiceRows: [{
        id: 'invoice-row-003',
        source_document_id: INVOICE_DOCUMENT_IDS[1],
        invoice_number: '2026-003',
        vendor_name: 'Aftermath Disaster Recovery',
        client_name: 'Williamson County, Tennessee',
      }],
    });
    const result = evaluateContractInvoiceReconciliation(input);

    assert.equal(
      result.findings.some((finding) =>
        finding.rule_id === 'FINANCIAL_INVOICE_VENDOR_MATCHES_CONTRACT_CONTRACTOR',
      ),
      false,
    );
    assert.equal(result.summary.vendor_identity_status, 'MATCH');
  });

  it('uses human overridden contractor value before stale invoice row machine value', () => {
    const input = buildInput({
      invoiceRows: [{
        id: 'invoice-row-003',
        source_document_id: INVOICE_DOCUMENT_IDS[1],
        invoice_number: '2026-003',
        vendor_name: 'Wrong Machine Vendor LLC',
        client_name: 'Williamson County, Tennessee',
      }],
    });
    input.factsByDocumentId.set(INVOICE_DOCUMENT_IDS[1], [
      makeFactRecord(INVOICE_DOCUMENT_IDS[1], 'invoice_number', '2026-003'),
      makeFactRecord(
        INVOICE_DOCUMENT_IDS[1],
        'contractor_name',
        'Aftermath Disaster Recovery',
        'human_override',
      ),
    ]);

    const result = evaluateContractInvoiceReconciliation(input);

    assert.equal(
      result.findings.some((finding) =>
        finding.rule_id === 'FINANCIAL_INVOICE_VENDOR_MATCHES_CONTRACT_CONTRACTOR',
      ),
      false,
    );
    assert.equal(result.summary.vendor_identity_status, 'MATCH');
  });

  it('uses confirmed contractor_name before stale vendor_name alias facts', () => {
    const input = buildInput({
      invoiceRows: [{
        id: 'invoice-row-003',
        source_document_id: INVOICE_DOCUMENT_IDS[1],
        invoice_number: '2026-003',
        vendor_name: 'Wrong Machine Vendor LLC',
        client_name: 'Williamson County, Tennessee',
      }],
    });
    input.factsByDocumentId.set(INVOICE_DOCUMENT_IDS[1], [
      makeFactRecord(INVOICE_DOCUMENT_IDS[1], 'invoice_number', '2026-003'),
      makeFactRecord(
        INVOICE_DOCUMENT_IDS[1],
        'vendor_name',
        'Wrong Machine Vendor LLC',
        'normalized_row',
      ),
      makeFactRecord(
        INVOICE_DOCUMENT_IDS[1],
        'contractor_name',
        'Aftermath Disaster Recovery',
        'human_override',
      ),
    ]);

    const result = evaluateContractInvoiceReconciliation(input);

    assert.equal(
      result.findings.some((finding) =>
        finding.rule_id === 'FINANCIAL_INVOICE_VENDOR_MATCHES_CONTRACT_CONTRACTOR',
      ),
      false,
    );
    assert.equal(result.summary.vendor_identity_status, 'MATCH');
  });

  it('keeps vendor_name as a backward-compatible contractor alias', () => {
    const input = buildInput({
      invoiceRows: [{
        id: 'invoice-row-003',
        source_document_id: INVOICE_DOCUMENT_IDS[1],
        invoice_number: '2026-003',
        client_name: 'Williamson County, Tennessee',
      }],
    });
    input.factsByDocumentId.set(INVOICE_DOCUMENT_IDS[1], [
      makeFactRecord(INVOICE_DOCUMENT_IDS[1], 'invoice_number', '2026-003'),
      makeFactRecord(INVOICE_DOCUMENT_IDS[1], 'vendor_name', 'Aftermath Disaster Recovery'),
    ]);

    const result = evaluateContractInvoiceReconciliation(input);

    assert.equal(result.summary.vendor_identity_status, 'MATCH');
  });

  it('falls back to machine invoice row vendor when no reviewed canonical fact exists', () => {
    const input = buildInput({
      invoiceRows: [{
        id: 'invoice-row-003',
        source_document_id: INVOICE_DOCUMENT_IDS[1],
        invoice_number: '2026-003',
        vendor_name: 'Aftermath Disaster Recovery',
        client_name: 'Williamson County, Tennessee',
      }],
    });
    input.factsByDocumentId.set(INVOICE_DOCUMENT_IDS[1], [
      makeFactRecord(INVOICE_DOCUMENT_IDS[1], 'invoice_number', '2026-003'),
    ]);

    const result = evaluateContractInvoiceReconciliation(input);

    assert.equal(result.summary.vendor_identity_status, 'MATCH');
  });

  it('uses confirmed invoice contractor facts in reconciliation before stale row values', () => {
    const input = buildInput({
      invoiceRows: [{
        id: 'invoice-row-confirmed',
        source_document_id: INVOICE_DOCUMENT_IDS[1],
        invoice_number: '2026-003',
        vendor_name: 'Stale Machine Vendor LLC',
        client_name: 'Williamson County, Tennessee',
      }],
    });
    input.factsByDocumentId.set(INVOICE_DOCUMENT_IDS[1], [
      makeFactRecord(INVOICE_DOCUMENT_IDS[1], 'invoice_number', '2026-003'),
      makeFactRecord(
        INVOICE_DOCUMENT_IDS[1],
        'contractor_name',
        'Aftermath Disaster Recovery',
        'human_review',
      ),
    ]);

    const result = evaluateContractInvoiceReconciliation(input);

    assert.equal(result.summary.vendor_identity_status, 'MATCH');
    assert.equal(
      result.findings.some((finding) =>
        finding.rule_id === 'FINANCIAL_INVOICE_VENDOR_MATCHES_CONTRACT_CONTRACTOR',
      ),
      false,
    );
  });

  it('keeps true vendor mismatches as critical blockers', () => {
    const input = buildInput({
      invoiceRows: [{
        id: 'invoice-row-003',
        source_document_id: INVOICE_DOCUMENT_IDS[1],
        invoice_number: '2026-003',
        vendor_name: 'Other Debris LLC',
        client_name: 'Williamson County, Tennessee',
      }],
    });
    input.factsByDocumentId.set(INVOICE_DOCUMENT_IDS[1], [
      makeFactRecord(INVOICE_DOCUMENT_IDS[1], 'invoice_number', '2026-003'),
      makeFactRecord(INVOICE_DOCUMENT_IDS[1], 'contractor_name', 'Other Debris LLC'),
    ]);

    const result = evaluateContractInvoiceReconciliation(input);
    const finding = result.findings.find((candidate) =>
      candidate.rule_id === 'FINANCIAL_INVOICE_VENDOR_MATCHES_CONTRACT_CONTRACTOR',
    );

    assert.equal(result.summary.vendor_identity_status, 'MISMATCH');
    assert.equal(finding?.severity, 'critical');
    assert.equal(finding?.field, 'contractor_name');
  });

  it('reconciles Williamson invoices 2026-002 and 2026-003 against the governing contract schedule', () => {
    const rateScheduleItems = [
      makeRateItem('1A', 6.9),
      makeRateItem('1B', 7.9),
      makeRateItem('1E', 13.5),
      makeRateItem('1F', 14.5),
      makeRateItem('5A', 95),
      makeRateItem('6A', 80),
      makeRateItem('2A', 1.5),
      makeRateItem('2B', 2.25),
      makeRateItem('3B', 3.75),
      makeRateItem('3C', 4.25),
    ];

    const invoiceRows = [
      {
        id: 'invoice-row-002',
        source_document_id: INVOICE_DOCUMENT_IDS[0],
        invoice_number: '2026-002',
        vendor_name: 'Aftermath Disaster Recovery, Inc.',
        client_name: 'Williamson County, Tennessee',
        period_start: '2026-02-23',
        period_end: '2026-03-18',
        total_amount: 534_757.1,
      },
      {
        id: 'invoice-row-003',
        source_document_id: INVOICE_DOCUMENT_IDS[1],
        invoice_number: '2026-003',
        vendor_name: 'Aftermath Disaster Recovery, Inc.',
        client_name: 'Williamson County, Tennessee',
        period_start: '2026-02-23',
        period_end: '2026-03-22',
        total_amount: 280_802.25,
      },
    ];

    const invoiceLines = [
      { id: 'line-002-1A', source_document_id: INVOICE_DOCUMENT_IDS[0], invoice_id: 'invoice-row-002', invoice_number: '2026-002', rate_code: '1A', unit_price: 6.9, line_total: 302_868.6 },
      { id: 'line-002-1B', source_document_id: INVOICE_DOCUMENT_IDS[0], invoice_id: 'invoice-row-002', invoice_number: '2026-002', rate_code: '1B', unit_price: 7.9, line_total: 96_775 },
      { id: 'line-002-1E', source_document_id: INVOICE_DOCUMENT_IDS[0], invoice_id: 'invoice-row-002', invoice_number: '2026-002', rate_code: '1E', unit_price: 13.5, line_total: 41_836.5 },
      { id: 'line-002-1F', source_document_id: INVOICE_DOCUMENT_IDS[0], invoice_id: 'invoice-row-002', invoice_number: '2026-002', rate_code: '1F', unit_price: 14.5, line_total: 13_282 },
      { id: 'line-002-5A', source_document_id: INVOICE_DOCUMENT_IDS[0], invoice_id: 'invoice-row-002', invoice_number: '2026-002', rate_code: '5A', unit_price: 95, line_total: 475 },
      { id: 'line-002-6A', source_document_id: INVOICE_DOCUMENT_IDS[0], invoice_id: 'invoice-row-002', invoice_number: '2026-002', rate_code: '6A', unit_price: 80, line_total: 79_520 },
      { id: 'line-003-2A', source_document_id: INVOICE_DOCUMENT_IDS[1], invoice_id: 'invoice-row-003', invoice_number: '2026-003', rate_code: '2A', unit_price: 1.5, line_total: 105_744 },
      { id: 'line-003-2B', source_document_id: INVOICE_DOCUMENT_IDS[1], invoice_id: 'invoice-row-003', invoice_number: '2026-003', rate_code: '2B', unit_price: 2.25, line_total: 158_616 },
      { id: 'line-003-3B', source_document_id: INVOICE_DOCUMENT_IDS[1], invoice_id: 'invoice-row-003', invoice_number: '2026-003', rate_code: '3B', unit_price: 3.75, line_total: 8_040 },
      { id: 'line-003-3C', source_document_id: INVOICE_DOCUMENT_IDS[1], invoice_id: 'invoice-row-003', invoice_number: '2026-003', rate_code: '3C', unit_price: 4.25, line_total: 8_402.25 },
    ];

    const input = buildInput({
      rateScheduleItems,
      invoiceRows,
      invoiceLines,
    });

    const result = evaluateContractInvoiceReconciliation(input);
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.summary, {
      matched_invoice_lines: 10,
      unmatched_invoice_lines: 0,
      rate_mismatches: 0,
      vendor_identity_status: 'MATCH',
      client_identity_status: 'MATCH',
      service_period_status: 'MATCH',
      invoice_total_status: 'MATCH',
    });

    const summary = buildValidationSummary([], 'VALIDATED', {
      contractInvoiceReconciliation: result.summary,
    });
    assert.equal(summary.validator_status, 'READY');
    assert.equal(summary.contract_invoice_reconciliation?.matched_invoice_lines, 10);
  });

  it('uses effective contract rate values as expected values for invoice rate findings', () => {
    const input = buildInput({
      rateScheduleItems: [makeRateItem('6A', 75)],
      invoiceRows: [{
        id: 'invoice-row-006',
        source_document_id: INVOICE_DOCUMENT_IDS[0],
        invoice_number: '2026-006',
        vendor_name: 'Aftermath Disaster Recovery',
        client_name: 'Williamson County, Tennessee',
      }],
      invoiceLines: [{
        id: 'line-006-6A',
        source_document_id: INVOICE_DOCUMENT_IDS[0],
        invoice_id: 'invoice-row-006',
        invoice_number: '2026-006',
        rate_code: '6A',
        unit_price: 80,
        quantity: 10,
        line_total: 800,
      }],
    });

    const result = evaluateContractInvoiceReconciliation(input);
    const finding = result.findings.find((candidate) =>
      candidate.rule_id === 'FINANCIAL_INVOICE_UNIT_PRICE_MATCHES_CONTRACT_RATE',
    );

    assert.equal(finding?.expected, '75');
    assert.equal(finding?.actual, '80');
  });

  it('uses collapsed overridden contract rate rows as validator expected values', () => {
    const [rateTable] = collapseEffectiveFactRecords<EffectiveFactRecord>([
      {
        document_id: CONTRACT_DOCUMENT_ID,
        key: 'rate_table',
        source: 'normalized_row',
        value: [{
          rate_code: '6A',
          description: 'Monitor tower',
          rate_amount: 80,
        }],
      },
      {
        document_id: CONTRACT_DOCUMENT_ID,
        key: 'rate_table',
        source: 'human_override',
        value: [{
          rate_code: '6A',
          description: 'Monitor tower',
          rate_amount: 75,
        }],
      },
    ]);
    const effectiveRows = rateTable?.value as Array<Record<string, unknown>>;

    assert.equal(effectiveRows.length, 1);
    assert.equal(effectiveRows[0]?.rate_amount, 75);

    const input = buildInput({
      rateScheduleItems: effectiveRows.map((row) => ({
        ...makeRateItem(String(row.rate_code), Number(row.rate_amount)),
        raw_value: row,
      })),
      invoiceRows: [{
        id: 'invoice-row-006',
        source_document_id: INVOICE_DOCUMENT_IDS[0],
        invoice_number: '2026-006',
        vendor_name: 'Aftermath Disaster Recovery',
        client_name: 'Williamson County, Tennessee',
      }],
      invoiceLines: [{
        id: 'line-006-6A',
        source_document_id: INVOICE_DOCUMENT_IDS[0],
        invoice_id: 'invoice-row-006',
        invoice_number: '2026-006',
        rate_code: '6A',
        unit_price: 80,
        quantity: 10,
        line_total: 800,
      }],
    });

    const result = evaluateContractInvoiceReconciliation(input);
    const finding = result.findings.find((candidate) =>
      candidate.rule_id === 'FINANCIAL_INVOICE_UNIT_PRICE_MATCHES_CONTRACT_RATE',
    );

    assert.equal(finding?.expected, '75');
    assert.equal(finding?.actual, '80');
  });

  it('does not treat invoice quantity or line total as the actual unit rate', () => {
    const input = buildInput({
      rateScheduleItems: [makeRateItem('6A', 14.5)],
      invoiceRows: [{
        id: 'invoice-row-006',
        source_document_id: INVOICE_DOCUMENT_IDS[0],
        invoice_number: '2026-006',
        vendor_name: 'Aftermath Disaster Recovery',
        client_name: 'Williamson County, Tennessee',
      }],
      invoiceLines: [{
        id: 'line-006-6A',
        source_document_id: INVOICE_DOCUMENT_IDS[0],
        invoice_id: 'invoice-row-006',
        invoice_number: '2026-006',
        rate_code: '6A',
        rate_raw: '916.00',
        quantity: 916,
        line_total: 13_282,
      }],
    });

    const result = evaluateContractInvoiceReconciliation(input);
    const rateFindings = result.findings.filter((candidate) =>
      candidate.rule_id === 'FINANCIAL_INVOICE_UNIT_PRICE_MATCHES_CONTRACT_RATE',
    );

    assert.equal(rateFindings.length, 0);
    assert.equal(
      result.findings.some((finding) => finding.actual === '916'),
      false,
    );
  });

  it('flags invoice line codes that are not found in the governing contract schedule', () => {
    const input = buildInput({
      rateScheduleItems: [makeRateItem('1A', 125)],
      invoiceRows: [{
        id: 'invoice-row-002',
        source_document_id: INVOICE_DOCUMENT_IDS[0],
        invoice_number: '2026-002',
        vendor_name: 'Aftermath Disaster Recovery, Inc.',
        client_name: 'Williamson County, Tennessee',
        period_start: '2026-03-01',
        period_end: '2026-03-07',
        total_amount: 125,
      }],
      invoiceLines: [{
        id: 'line-002-9Z',
        source_document_id: INVOICE_DOCUMENT_IDS[0],
        invoice_id: 'invoice-row-002',
        invoice_number: '2026-002',
        rate_code: '9Z',
        unit_price: 125,
        line_total: 125,
      }],
    });
    const result = evaluateContractInvoiceReconciliation(input);
    assert.equal(result.summary.matched_invoice_lines, 0);
    assert.equal(result.summary.unmatched_invoice_lines, 1);
    assert.equal(result.findings[0]?.rule_id, 'FINANCIAL_INVOICE_LINE_CODE_EXISTS_IN_CONTRACT');
    assert.equal(
      result.findings[0]?.evidence.some((evidence) => evidence.evidence_type === 'rate_schedule'),
      true,
    );
  });

  it('flags invoice unit prices that do not match the governing contract rate', () => {
    const input = buildInput({
      rateScheduleItems: [makeRateItem('1A', 125)],
      invoiceRows: [{
        id: 'invoice-row-002',
        source_document_id: INVOICE_DOCUMENT_IDS[0],
        invoice_number: '2026-002',
        vendor_name: 'Aftermath Disaster Recovery, Inc.',
        client_name: 'Williamson County, Tennessee',
        period_start: '2026-03-01',
        period_end: '2026-03-07',
        total_amount: 130,
      }],
      invoiceLines: [{
        id: 'line-002-1A',
        source_document_id: INVOICE_DOCUMENT_IDS[0],
        invoice_id: 'invoice-row-002',
        invoice_number: '2026-002',
        rate_code: '1A',
        unit_price: 130,
        line_total: 130,
      }],
    });
    const result = evaluateContractInvoiceReconciliation(input);
    assert.equal(result.summary.matched_invoice_lines, 1);
    assert.equal(result.summary.rate_mismatches, 1);
    assert.equal(
      result.findings.some((finding) => finding.rule_id === 'FINANCIAL_INVOICE_UNIT_PRICE_MATCHES_CONTRACT_RATE'),
      true,
    );
  });

  it('flags invoice-level vendor, client, service period, and total reconciliation issues deterministically', () => {
    const input = buildInput({
      rateScheduleItems: [makeRateItem('1A', 125)],
      invoiceRows: [{
        id: 'invoice-row-002',
        source_document_id: INVOICE_DOCUMENT_IDS[0],
        invoice_number: '2026-002',
        vendor_name: 'Other Debris LLC',
        period_start: '2026-06-01',
        period_end: '2026-06-05',
        total_amount: 200,
      }],
      invoiceLines: [{
        id: 'line-002-1A',
        source_document_id: INVOICE_DOCUMENT_IDS[0],
        invoice_id: 'invoice-row-002',
        invoice_number: '2026-002',
        rate_code: '1A',
        unit_price: 125,
        line_total: 125,
      }],
    });
    input.factsByDocumentId.set(INVOICE_DOCUMENT_IDS[0], [
      makeFactRecord(INVOICE_DOCUMENT_IDS[0], 'invoice_number', '2026-002'),
      makeFactRecord(INVOICE_DOCUMENT_IDS[0], 'contractor_name', 'Other Debris LLC'),
    ]);

    const result = evaluateContractInvoiceReconciliation(input);
    const ruleIds = result.findings.map((finding) => finding.rule_id);

    assert.deepEqual(ruleIds, [
      'FINANCIAL_INVOICE_VENDOR_MATCHES_CONTRACT_CONTRACTOR',
      'FINANCIAL_INVOICE_CLIENT_MISSING_FOR_CONTRACT_COMPARISON',
      'FINANCIAL_INVOICE_SERVICE_PERIOD_WITHIN_CONTRACT_TERM',
      'FINANCIAL_INVOICE_TOTAL_RECONCILES_TO_LINE_ITEMS',
    ]);
    assert.deepEqual(result.summary, {
      matched_invoice_lines: 1,
      unmatched_invoice_lines: 0,
      rate_mismatches: 0,
      vendor_identity_status: 'MISMATCH',
      client_identity_status: 'MISSING',
      service_period_status: 'MISMATCH',
      invoice_total_status: 'MISMATCH',
    });
  });
  // The Validator reads the same cent-exact ledger as the document decision
  // (lib/invoices/invoiceReconciliation.ts); the decision half of these cases is
  // in lib/invoices/invoiceReconciliation.test.ts.
  const ledgerInput = (params: {
    total: number | null;
    lines: Array<Record<string, unknown>>;
    facts?: ValidatorFactRecord[];
  }) => {
    const input = buildInput({
      rateScheduleItems: [makeRateItem('1A', 125)],
      invoiceRows: [{ id: 'invoice-row-002', source_document_id: INVOICE_DOCUMENT_IDS[0], invoice_number: '2026-002',
        total_amount: params.total }],
      invoiceLines: params.lines.map((line, index) => ({ id: `line-${index}`, source_document_id: INVOICE_DOCUMENT_IDS[0],
        invoice_id: 'invoice-row-002', invoice_number: '2026-002', description: `Service ${index}`, ...line })),
    });
    input.factsByDocumentId.set(INVOICE_DOCUMENT_IDS[0], [
      makeFactRecord(INVOICE_DOCUMENT_IDS[0], 'invoice_number', '2026-002'),
      ...(params.facts ?? []),
    ]);
    const outcome = evaluateContractInvoiceReconciliation(input);
    return {
      status: outcome.summary.invoice_total_status,
      finding: outcome.findings.find((item) => item.rule_id === 'FINANCIAL_INVOICE_TOTAL_RECONCILES_TO_LINE_ITEMS'),
    };
  };

  it.each([
    { name: 'closed gross', total: 100, lines: [60, 40], retainage: null, status: 'MATCH' },
    { name: 'supported retainage', total: 90, lines: [100], retainage: 10, status: 'MATCH' },
    { name: 'unsupported deduction', total: 90, lines: [100], retainage: null, status: 'MISMATCH' },
    { name: 'sub-dollar difference', total: 99.5, lines: [100], retainage: null, status: 'MISMATCH' },
    { name: 'missing line amount', total: 90, lines: [90, null], retainage: null, status: 'MISSING' },
    { name: 'zero parsed lines', total: 1316717.29, lines: [], retainage: null, status: 'MISSING' },
  ])('shared ledger: $name -> $status', ({ total, lines, retainage, status }) => {
    const result = ledgerInput({
      total,
      lines: lines.map((amount) => ({ line_total: amount })),
      facts: retainage != null ? [makeFactRecord(INVOICE_DOCUMENT_IDS[0], 'retainage_amount', retainage)] : [],
    });
    assert.equal(result.status, status);
    if (status === 'MATCH') assert.equal(result.finding, undefined);
    if (status === 'MISSING') {
      assert.equal(result.finding?.severity, 'warning');
      assert.equal(result.finding?.field, 'line_items');
    }
    if (status === 'MISMATCH') assert.equal(result.finding?.severity, 'critical');
    if (total === 99.5) assert.equal(result.finding?.variance, 0.5);
  });

  it('shared ledger: a line whose quantity × unit price is not its extension is a critical line finding', () => {
    const result = ledgerInput({
      total: 1050,
      lines: [{ quantity: 10, unit_price: 100, line_total: 1000 }, { quantity: 2, unit_price: 25.5, line_total: 50 }],
    });
    assert.equal(result.status, 'MISMATCH');
    assert.equal(result.finding?.field, 'line_items');
    assert.equal(result.finding?.severity, 'critical');
    assert.equal(result.finding?.evidence.length, 2, 'the offending line and the invoice total');
  });

  it('shared ledger: a stated unit price the parser withheld makes its line a critical line finding', () => {
    const result = ledgerInput({
      total: 1000,
      lines: [{ quantity: 10, unit_price: null, rejected_unit_price: 90, line_total: 1000 }],
    });
    assert.equal(result.status, 'MISMATCH');
    assert.equal(result.finding?.field, 'line_items');
    assert.equal(result.finding?.severity, 'critical');
  });

  it('shared ledger: a line row repeating an id with other values fails loudly; the same values count once', () => {
    const conflict = ledgerInput({ total: 300, lines: [{ line_total: 100 }, { line_total: 200 }] });
    assert.equal(conflict.status, 'MATCH');
    const input = buildInput({
      rateScheduleItems: [makeRateItem('1A', 125)],
      invoiceRows: [{ id: 'invoice-row-002', source_document_id: INVOICE_DOCUMENT_IDS[0], invoice_number: '2026-002', total_amount: 300 }],
      invoiceLines: [
        { id: 'line-a', source_document_id: INVOICE_DOCUMENT_IDS[0], invoice_id: 'invoice-row-002', invoice_number: '2026-002', line_total: 100 },
        { id: 'line-b', source_document_id: INVOICE_DOCUMENT_IDS[0], invoice_id: 'invoice-row-002', invoice_number: '2026-002', line_total: 200 },
        { id: 'line-a', source_document_id: INVOICE_DOCUMENT_IDS[0], invoice_id: 'invoice-row-002', invoice_number: '2026-002', line_total: 100 },
      ],
    });
    assert.equal(evaluateContractInvoiceReconciliation(input).summary.invoice_total_status, 'MATCH');
    input.invoiceLines[2] = { ...input.invoiceLines[2]!, line_total: 150 };
    const outcome = evaluateContractInvoiceReconciliation(input);
    assert.equal(outcome.summary.invoice_total_status, 'MISMATCH');
    const finding = outcome.findings.find((item) => item.rule_id === 'FINANCIAL_INVOICE_TOTAL_RECONCILES_TO_LINE_ITEMS');
    assert.equal(finding?.field, 'line_items');
    assert.equal(finding?.expected, 'One value per invoice line');
  });

  it('shared ledger: stated subtotal and tax take part in the closure', () => {
    const facts = (subtotal: number) => [
      makeFactRecord(INVOICE_DOCUMENT_IDS[0], 'subtotal_amount', subtotal),
      makeFactRecord(INVOICE_DOCUMENT_IDS[0], 'tax_amount', 82.5),
    ];
    assert.equal(ledgerInput({ total: 1082.5, lines: [{ line_total: 1000 }], facts: facts(1000) }).status, 'MATCH');
    const subtotalOff = ledgerInput({ total: 1082.5, lines: [{ line_total: 1000 }], facts: facts(1010) });
    assert.equal(subtotalOff.status, 'MISMATCH');
    assert.equal(subtotalOff.finding?.field, 'subtotal_amount');
  });

  it('shared ledger: a billed amount normalizeNode derived from the lines never reconciles them', () => {
    const result = ledgerInput({
      total: 100,
      lines: [{ line_total: 100 }],
      facts: [makeFactRecord(INVOICE_DOCUMENT_IDS[0], 'billed_amount_basis', 'line_sum')],
    });
    assert.equal(result.status, 'MISSING');
    assert.equal(result.finding, undefined);
    // An operator who enters the total from the source restores it as stated.
    const entered = ledgerInput({
      total: null,
      lines: [{ line_total: 100 }],
      facts: [
        makeFactRecord(INVOICE_DOCUMENT_IDS[0], 'billed_amount_basis', 'line_sum'),
        makeFactRecord(INVOICE_DOCUMENT_IDS[0], 'billed_amount', 100, 'human_override'),
      ],
    });
    assert.equal(entered.status, 'MATCH');
  });

  it('shared ledger: a canonical row whose total is the parser subtotal copy is not a stated total', () => {
    const run = (basis: string) => {
      const input = buildInput({
        rateScheduleItems: [makeRateItem('1A', 125)],
        invoiceRows: [{ id: 'invoice-row-002', source_document_id: INVOICE_DOCUMENT_IDS[0], invoice_number: '2026-002',
          total_amount: 100, subtotal_amount: 100, raw_sections: { total_amount_basis: basis } }],
        invoiceLines: [{ id: 'line-0', source_document_id: INVOICE_DOCUMENT_IDS[0], invoice_id: 'invoice-row-002',
          invoice_number: '2026-002', description: 'Haul', line_total: 100 }],
      });
      return evaluateContractInvoiceReconciliation(input).summary.invoice_total_status;
    };
    assert.equal(run('stated_total'), 'MATCH');
    assert.equal(run('subtotal_fallback'), 'MISSING');
  });

  it('a general deduction closes only on an operator source-bound adjustment, never an extracted one', () => {
    const run = (source: ValidatorFactRecord['source'] | null, value: unknown = 80) => ledgerInput({
      total: 920,
      lines: [{ quantity: 10, unit_price: 100, line_total: 1000 }],
      facts: source ? [makeFactRecord(INVOICE_DOCUMENT_IDS[0], 'invoice_adjustment_amount', value, source)] : [],
    }).status;
    assert.equal(run(null), 'MISMATCH');
    assert.equal(run('normalized_row'), 'MISMATCH');
    assert.equal(run('human_override', -80), 'MISMATCH');
    assert.equal(run('human_override'), 'MATCH');
  });
});
