import assert from 'node:assert/strict';
import { describe, it, vi } from 'vitest';

vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: vi.fn(),
}));

import {
  applyEffectiveInvoiceFacts,
  buildFactsByDocumentId,
  buildInvoiceLineToRateMap,
  classifyManualRateLinks,
  buildContractValidationContext,
  buildRateScheduleItems,
  buildDocumentIdsByFamily,
  buildExcludedValidationDocumentIds,
  buildPersistedContractValidationContextFromProjectSummary,
  loadProject,
  resolveValidationInvoiceScope,
  synthesizeInvoicesFromLegacyExtractions,
  VALIDATOR_DOCUMENT_SELECT,
  type InvoiceLineRateLinkRow,
} from '@/lib/validator/projectValidator';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { assembleContractPricingRows } from '@/lib/contracts/contractPricingAssembly';
import { deriveBillingKeysForRateScheduleItem } from '@/lib/validator/billingKeys';
import { buildEvidenceTarget } from '@/lib/validator/evidenceNavigation';
import {
  RATE_BASED_CONTRACT_VALIDATION_RULES,
  runRateBasedContractValidationRules,
} from '@/lib/validator/rulePacks/rateBasedContractValidation';
import { DOCUMENT_PRECEDENCE_SELECT } from '@/lib/server/documentPrecedence';
import type { RateScheduleItem, ValidatorLegacyExtractionRow } from '@/lib/validator/shared';
import type { ProjectValidatorInput } from '@/lib/validator/shared';
import type { ResolvedDocumentPrecedenceFamily } from '@/lib/documentPrecedence';
import { runFinancialIntegrityRules } from '@/lib/validator/rulePacks/financialIntegrity';

function makeRateScheduleItem(overrides: Partial<RateScheduleItem> = {}): RateScheduleItem {
  const description = overrides.description ?? 'Manual vegetative debris haul';
  const keys = deriveBillingKeysForRateScheduleItem({
    rate_code: overrides.rate_code ?? '1F',
    description,
    material_type: overrides.material_type ?? 'Vegetative',
    unit_type: overrides.unit_type ?? 'CYD',
  });

  return {
    source_document_id: overrides.source_document_id ?? 'contract-doc-1',
    record_id: overrides.record_id ?? 'rate-row-1',
    rate_code: overrides.rate_code ?? '1F',
    unit_type: overrides.unit_type ?? 'CYD',
    rate_amount: overrides.rate_amount ?? 14.5,
    material_type: overrides.material_type ?? 'Vegetative',
    description,
    source_category: overrides.source_category ?? 'Vegetative',
    canonical_category: overrides.canonical_category ?? 'hauling_transport',
    category_confidence: overrides.category_confidence ?? 0.95,
    raw_value: overrides.raw_value ?? {},
    ...keys,
    ...overrides,
  };
}

function makeManualRateLinkRow(overrides: Partial<InvoiceLineRateLinkRow> = {}): InvoiceLineRateLinkRow {
  const valueOrDefault = <K extends keyof InvoiceLineRateLinkRow>(
    key: K,
    fallback: InvoiceLineRateLinkRow[K],
  ): InvoiceLineRateLinkRow[K] => (
    Object.hasOwn(overrides, key) ? overrides[key] as InvoiceLineRateLinkRow[K] : fallback
  );

  return {
    id: valueOrDefault('id', 'manual-link-1'),
    organization_id: valueOrDefault('organization_id', 'org-1'),
    project_id: valueOrDefault('project_id', 'project-1'),
    invoice_document_id: valueOrDefault('invoice_document_id', 'invoice-doc-1'),
    invoice_line_subject_id: valueOrDefault('invoice_line_subject_id', 'fact:invoice-doc-1:line:6'),
    contract_document_id: valueOrDefault('contract_document_id', 'contract-doc-1'),
    contract_rate_row_id: valueOrDefault('contract_rate_row_id', 'rate-row-1'),
    rate_row_description: valueOrDefault('rate_row_description', 'Manual vegetative debris haul'),
    rate_row_unit_type: valueOrDefault('rate_row_unit_type', 'CYD'),
    rate_row_rate_amount: valueOrDefault('rate_row_rate_amount', 14.5),
    reason: valueOrDefault('reason', 'Operator confirmed the governing rate row.'),
    created_at: valueOrDefault('created_at', '2026-06-30T00:00:00.000Z'),
    is_active: valueOrDefault('is_active', true),
    superseded_by: valueOrDefault('superseded_by', null),
  };
}

function currentManualLinkContext(...lineNumbers: number[]) {
  return {
    invoiceLines: lineNumbers.map((number) => ({
      id: `fact:invoice-doc-1:line:${number}`, source_document_id: 'invoice-doc-1',
      description: 'Vegetative debris haul', unit_type: 'CYD',
    })),
    sourceRevisionTimestampByDocument: new Map([
      ['invoice-doc-1', Date.parse('2026-06-29')],
      ['contract-doc-1', Date.parse('2026-06-29')],
      ['doc-a', Date.parse('2026-06-29')],
    ]),
  };
}

describe('project validator input loading', () => {
  it('loads document_subtype only through the precedence snapshot', () => {
    assert.equal(VALIDATOR_DOCUMENT_SELECT.includes('document_subtype'), false);
    assert.equal(DOCUMENT_PRECEDENCE_SELECT.includes('document_subtype'), true);
  });

  it('reads the persisted projects.validation_phase value', async () => {
    const maybeSingle = vi.fn().mockResolvedValue({
      data: {
        id: 'project-1',
        organization_id: 'org-1',
        name: 'Billing Review Project',
        code: 'BRP',
        validation_status: null,
        validation_summary_json: null,
        validation_phase: 'billing_review',
      },
      error: null,
    });
    const eq = vi.fn(() => ({ maybeSingle }));
    const select = vi.fn((_columns: string) => ({ eq }));
    const from = vi.fn(() => ({ select }));
    vi.mocked(getSupabaseAdmin).mockReturnValue({ from } as never);

    const project = await loadProject('project-1');

    assert.equal(project.validation_phase, 'billing_review');
    assert.equal(from.mock.calls.length, 1);
    assert.match(String(select.mock.calls[0]?.[0] ?? ''), /validation_phase/);
  });

  it('surfaces a project query error without retrying a legacy select', async () => {
    const maybeSingle = vi.fn().mockResolvedValue({
      data: null,
      error: {
        code: '42703',
        message: 'column projects.validation_phase does not exist',
      },
    });
    const eq = vi.fn(() => ({ maybeSingle }));
    const select = vi.fn((_columns: string) => ({ eq }));
    const from = vi.fn(() => ({ select }));
    vi.mocked(getSupabaseAdmin).mockReturnValue({ from } as never);

    await assert.rejects(
      () => loadProject('project-1'),
      /column projects\.validation_phase does not exist/,
    );
    assert.equal(from.mock.calls.length, 1);
    assert.equal(select.mock.calls.length, 1);
  });

  it('resolves active manual invoice-line rate links by contract rate row id', () => {
    const rateItem = makeRateScheduleItem({ record_id: 'exhibit_a_table:row:5' });

    const { overrides } = classifyManualRateLinks({
        ...currentManualLinkContext(6),
      rows: [makeManualRateLinkRow({
        id: 'link-1',
        contract_rate_row_id: 'exhibit_a_table:row:5',
      })],
      rateScheduleItems: [rateItem],
    });

    const resolved = overrides.get('fact:invoice-doc-1:line:6');
    assert.ok(resolved);
    assert.equal(resolved.record_id, 'exhibit_a_table:row:5');
    assert.equal(resolved.match_source_kind, 'manual_link');
    assert.equal(resolved.manual_link_resolution, 'record_id_match');
    assert.equal(resolved.manual_rate_link_id, 'link-1');
  });

  // FRI acceptance (2026-12-06), V1-11: a link never supplies its own snapshot
  // price. A row that is no longer in the current authoritative pool (filtered
  // bidder, reprocessed away, unpriced, or repriced) is held for re-linking.
  it('holds, never resurrects, a manual link whose row is not in the current authoritative pool', () => {
    const { overrides, held } = classifyManualRateLinks({
      ...currentManualLinkContext(1, 2, 3, 4, 6),
      rows: [makeManualRateLinkRow({
        id: 'link-operator',
        contract_document_id: 'other-bidder-sheet',
        contract_rate_row_id: 'wrong-row',
        rate_row_description: 'Debris hauling',
        rate_row_unit_type: 'CY',
        rate_row_rate_amount: 29,
      })],
      rateScheduleItems: [makeRateScheduleItem({ source_document_id: 'awarded-sheet', record_id: 'awarded-row', rate_amount: 27 })],
    });
    assert.equal(overrides.size, 0);
    assert.deepEqual(held.map((entry) => [entry.linkId, entry.reason]), [['link-operator', 'rate_row_not_current']]);
  });

  it('holds a link whose row id now belongs to another document, is unpriced, or was repriced', () => {
    const line = (id: string, line: number, fields: Record<string, unknown>) => makeManualRateLinkRow({
      id, invoice_line_subject_id: `fact:invoice-doc-1:line:${line}`, ...fields,
    });
    const { overrides, held } = classifyManualRateLinks({
      ...currentManualLinkContext(1, 2, 3, 4, 6),
      rows: [
        line('other-doc', 1, { contract_document_id: 'doc-b', contract_rate_row_id: 'row-1', rate_row_rate_amount: 10 }),
        line('unpriced', 2, { contract_document_id: 'doc-a', contract_rate_row_id: 'row-2', rate_row_rate_amount: 10 }),
        line('repriced', 3, { contract_document_id: 'doc-a', contract_rate_row_id: 'row-3', rate_row_rate_amount: 10 }),
        line('current', 4, { contract_document_id: 'doc-a', contract_rate_row_id: 'row-4', rate_row_rate_amount: 12 }),
      ],
      rateScheduleItems: [
        makeRateScheduleItem({ source_document_id: 'doc-a', record_id: 'row-1', rate_amount: 10 }),
        makeRateScheduleItem({ source_document_id: 'doc-a', record_id: 'row-2', rate_amount: null }),
        makeRateScheduleItem({ source_document_id: 'doc-a', record_id: 'row-3', rate_amount: 11 }),
        makeRateScheduleItem({ source_document_id: 'doc-a', record_id: 'row-4', rate_amount: 12 }),
      ],
    });
    assert.deepEqual(held.map((entry) => [entry.linkId, entry.reason]), [
      ['other-doc', 'rate_row_other_document'],
      ['unpriced', 'rate_row_unpriced'],
      ['repriced', 'rate_row_changed'],
    ]);
    assert.deepEqual([...overrides.keys()], ['fact:invoice-doc-1:line:4']);
  });

  it('holds a same-price source revision, changed unit, mismatched invoice and incompatible dimensions', () => {
    const link = (id: string, index: number, data: Partial<InvoiceLineRateLinkRow> = {}) =>
      makeManualRateLinkRow({ id, invoice_line_subject_id: `fact:invoice-doc-1:line:${index}`, ...data });
    const context = currentManualLinkContext(1, 2, 3, 4, 5);
    const { overrides, held } = classifyManualRateLinks({
      ...context,
      invoiceLines: context.invoiceLines.map((line, index) =>
        index === 3 ? { ...line, unit_type: 'TON' } : line),
      rows: [
        link('revised', 1, { created_at: '2026-06-28T00:00:00.000Z' }),
        link('changed-unit', 2, { rate_row_unit_type: 'TON' }),
        link('wrong-invoice', 3, { invoice_document_id: 'different-invoice' }),
        link('mismatched-unit', 4),
        link('current', 5),
      ],
      rateScheduleItems: [makeRateScheduleItem()],
    });
    assert.deepEqual([...overrides.keys()], ['fact:invoice-doc-1:line:5']);
    assert.deepEqual(held.map((entry) => [entry.linkId, entry.reason]), [
      ['revised', 'source_changed'], ['changed-unit', 'rate_row_changed'],
      ['wrong-invoice', 'invoice_line_not_current'], ['mismatched-unit', 'rate_row_inapplicable'],
    ]);
  });

  it('uses a manual rate link in the invoice-line rate map when no automated match is available', () => {
    const lineId = 'fact:invoice-doc-1:line:6';
    const manualRateItem = makeRateScheduleItem({
      record_id: 'manual-rate-row',
      rate_code: null,
      description: 'Human confirmed disposal row',
      match_source_kind: 'manual_link',
      manual_rate_link_id: 'link-1',
    });

    const map = buildInvoiceLineToRateMap(
      [{
        id: lineId,
        source_document_id: 'invoice-doc-1',
        rate_code: 'UNMATCHABLE',
        description: 'No automated schedule row can match this line',
        unit_price: 12,
      }],
      [],
      new Map([[lineId, manualRateItem]]),
    );

    assert.equal(map.get(lineId)?.record_id, 'manual-rate-row');
    assert.equal(map.get(lineId)?.match_source_kind, 'manual_link');
  });

  it('uses a legacy fact-subject manual rate link for synthesized typed invoice lines', () => {
    const documentId = '53d74340-4d00-4d55-a937-4d0eca9c1573';
    const typedLineId = `typed:${documentId}:invoice:line:6`;
    const factSubjectLineId = `fact:${documentId}:line:6`;
    const manualRateItem = makeRateScheduleItem({
      record_id: 'exhibit_a_table:pdf:table:p9:t33:r8',
      rate_code: null,
      description: 'Trees with Hazardous Limbs Hanging Removal >2" per Tree',
      unit_type: 'Tree',
      rate_amount: 80,
      match_source_kind: 'manual_link',
      manual_link_resolution: 'operator_supplied',
      manual_rate_link_id: '2a976e57-b648-4343-8b51-dde452b8e285',
    });

    const invoiceLine = {
        id: typedLineId,
        source_document_id: documentId,
        invoice_number: '2026-002',
        description: 'Tree Operations Hazardous Hanging Limb Removal>2"per tree',
        quantity: 994,
        unit_price: 80,
        line_total: 79520,
      };
    const map = buildInvoiceLineToRateMap(
      [invoiceLine],
      [],
      new Map([[factSubjectLineId, manualRateItem]]),
    );

    assert.equal(map.get(typedLineId)?.record_id, 'exhibit_a_table:pdf:table:p9:t33:r8');
    assert.equal(map.get(typedLineId)?.match_source_kind, 'manual_link');
    assert.equal(map.has(factSubjectLineId), false);

    const families = {
      contract: ['contract-doc-1'],
      rate_sheet: [],
      permit: [],
      invoice: [documentId],
      ticket_support: [],
    };
    const revalidationInput = {
      project: { id: 'project-1', organization_id: 'org-1', name: 'Project', code: 'P1' },
      validationPhase: 'billing_review',
      documents: [],
      assembledContractPricingRows: [],
      sourceArtifactSnapshot: [],
      documentRelationships: [],
      precedenceFamilies: [],
      familyDocumentIds: families,
      governingDocumentIds: families,
      truthCategoryDocumentIds: {
        contract_identity: ['contract-doc-1'],
        pricing: ['contract-doc-1'],
        compliance: [],
        amendments: [],
      },
      ruleStateByRuleId: new Map(),
      factsByDocumentId: new Map(),
      allFacts: [],
      mobileTickets: [],
      loadTickets: [],
      invoices: [],
      invoiceLines: [invoiceLine],
      mobileToLoadsMap: new Map(),
      invoiceLineToRateMap: map,
      manualRateLinkOverrides: new Map([[factSubjectLineId, manualRateItem]]),
      projectTotals: {
        billed_total: 79520,
        invoice_count: 1,
        invoice_line_count: 1,
        mobile_ticket_count: 0,
        load_ticket_count: 0,
      },
      factLookups: {
        contractProjectCodeFacts: [],
        invoiceProjectCodeFacts: [],
        contractPartyNameFacts: [],
        contractIdentityDocumentIds: ['contract-doc-1'],
        pricingContextDocumentIds: [],
        complianceContextDocumentIds: [],
        amendmentContextDocumentIds: [],
        nteFact: null,
        contractDocumentId: 'contract-doc-1',
        contractCeilingTypeFact: null,
        contractCeilingType: null,
        rateSchedulePresentFact: null,
        rateSchedulePresent: true,
        rateRowCountFact: null,
        rateRowCount: 1,
        rateSchedulePagesFact: null,
        rateSchedulePagesDisplay: null,
        rateUnitsDetectedFact: null,
        rateUnitsDetected: ['tree'],
        timeAndMaterialsPresentFact: null,
        timeAndMaterialsPresent: false,
        rateScheduleFacts: [],
        rateScheduleItems: [manualRateItem],
        hasRateScheduleFacts: true,
      },
      contractValidationContext: null,
    } as ProjectValidatorInput;

    assert.equal(
      runFinancialIntegrityRules(revalidationInput).some(
        (finding) => finding.rule_id === 'FINANCIAL_RATE_CODE_MISSING',
      ),
      false,
      'revalidation input loading must not recreate the resolved missing-code finding',
    );
  });

  it('keeps invoice-line rate map behavior unchanged when no manual link exists', () => {
    const line = {
      id: 'fact:invoice-doc-1:line:1',
      source_document_id: 'invoice-doc-1',
      rate_code: '1F',
      description: 'Manual vegetative debris haul',
      material: 'Vegetative',
      unit_price: 14.5,
    };
    const rateItem = makeRateScheduleItem();

    const baseline = buildInvoiceLineToRateMap([line], [rateItem]);
    const withEmptyOverrides = buildInvoiceLineToRateMap([line], [rateItem], new Map());

    assert.equal(withEmptyOverrides.get(line.id)?.record_id, baseline.get(line.id)?.record_id);
    assert.equal(withEmptyOverrides.get(line.id)?.match_source_kind ?? null, null);
  });

  it('logs and skips duplicate active manual links for the same invoice line', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const { overrides } = classifyManualRateLinks({
        ...currentManualLinkContext(6),
        rows: [
          makeManualRateLinkRow({ id: 'link-1' }),
          makeManualRateLinkRow({ id: 'link-2' }),
        ],
        rateScheduleItems: [makeRateScheduleItem()],
      });

      assert.equal(overrides.has('fact:invoice-doc-1:line:6'), false);
      assert.equal(error.mock.calls.length, 1);
      assert.match(String(error.mock.calls[0]?.[0] ?? ''), /multiple active invoice_line_rate_links/);
    } finally {
      error.mockRestore();
    }
  });

  it('reads contract validation context from projects.validation_summary_json when available', () => {
    const context = buildPersistedContractValidationContextFromProjectSummary({
      contract_validation_context: {
        document_id: 'contract-doc-1',
        analysis: {
          pricing_model: {
            rate_schedule_present: {
              value: true,
            },
          },
          rate_schedule_rows: [
            {
              row_id: 'rate-row-1',
              description: 'Vegetative debris haul and reduction',
              unit: 'per cubic yard',
              rate: 6.9,
              category: 'Vegetative',
            },
          ],
        },
      },
    });

    assert.ok(context);
    assert.equal(context?.document_id, 'contract-doc-1');
    assert.equal(context?.analysis.pricing_model.rate_schedule_present?.value, true);
    assert.equal(context?.analysis.rate_schedule_rows?.[0]?.rate, 6.9);
  });

  it('reconstructs fallback contract rate evidence from persisted summary anchors', () => {
    const context = buildPersistedContractValidationContextFromProjectSummary({
      contract_validation_context: {
        document_id: 'contract-doc-1',
        analysis: {
          contract_identity: {},
          pricing_model: {
            rate_schedule_present: {
              value: true,
            },
            pricing_applicability: {
              value: 'requires_activation_scope_or_eligibility_resolution',
              state: 'conditional',
              evidence_anchors: ['pdf:table:p8:t1:r1'],
            },
          },
          activation_model: {},
          rate_schedule_rows: [
            {
              row_id: 'exhibit_a_table:pdf:table:p8:t1:r1',
              source_kind: 'exhibit_a_table',
              description: 'Vegetative debris haul and reduction',
              unit: 'Cubic Yard',
              rate: 6.9,
              category: 'Vegetative',
              page: 8,
              source_anchor_ids: ['pdf:table:p8:t1:r1'],
              rate_raw: '$6.90',
              material_type: 'Vegetative',
              unit_type: 'Cubic Yard',
              rate_amount: 6.9,
              confidence: 'high',
              raw_cells: ['Vegetative debris haul and reduction', 'Cubic Yard', '$6.90'],
              raw_text: 'Vegetative debris haul and reduction | Cubic Yard | $6.90',
            },
          ],
        },
      },
    });

    assert.ok(context);
    const evidence = context.evidence_by_id.get('pdf:table:p8:t1:r1');
    assert.ok(evidence);
    assert.equal(evidence.id, 'pdf:table:p8:t1:r1');
    assert.equal(evidence.source_document_id, 'contract-doc-1');
    assert.equal(evidence.location.page, 8);
    assert.equal(evidence.kind, 'table_row');
    assert.match(evidence.text ?? '', /Vegetative debris/);

    const findings = runRateBasedContractValidationRules({
      project: {
        id: 'project-1',
      },
      contractValidationContext: context,
      ruleStateByRuleId: new Map(),
      factLookups: {
        contractCeilingType: 'rate_based',
        contractDocumentId: 'contract-doc-1',
        rateSchedulePresent: true,
        rateRowCount: 8,
        rateSchedulePagesDisplay: '8',
        rateUnitsDetected: ['Cubic Yard'],
      },
      invoiceLines: [],
      invoiceLineToRateMap: new Map(),
      allFacts: [],
    } as never);
    const fallbackFinding = findings.find(
      (finding) =>
        finding.rule_id === RATE_BASED_CONTRACT_VALIDATION_RULES.pricing_applicability_unclear.ruleId,
    );
    const findingEvidence = fallbackFinding?.evidence[0] ?? null;

    assert.ok(findingEvidence);
    assert.equal(findingEvidence.source_document_id, 'contract-doc-1');
    assert.equal(findingEvidence.source_page, 8);
    assert.equal(findingEvidence.record_id, 'pdf:table:p8:t1:r1');

    const target = buildEvidenceTarget({
      projectId: 'project-1',
      evidence: findingEvidence,
      findingId: fallbackFinding?.id,
    });

    assert.equal(target.exactTarget, true);
    assert.ok(target.href);
    assert.match(target.href, /contract-doc-1/);
    assert.match(target.href, /page=8/);
    assert.match(target.href, /recordId=pdf%3Atable%3Ap8%3At1%3Ar1/);
  });

  it('prefers fresh persisted contract trace rows over stale project validation summary rows', () => {
    const context = buildContractValidationContext({
      projectValidationSummary: {
        contract_validation_context: {
          document_id: 'contract-doc-1',
          analysis: {
            pricing_model: {
              rate_schedule_present: { value: true },
            },
            rate_schedule_rows: [
              {
                row_id: 'stale-rate-row',
                description: 'Stale row',
                unit: 'Cubic Yard',
                rate: 19.8,
                page: 8,
              },
            ],
          },
        },
      },
      documents: [
        {
          id: 'contract-doc-1',
          project_id: 'project-1',
          organization_id: 'org-1',
          title: 'Contract',
          name: 'contract.pdf',
          document_type: 'contract',
          created_at: '2026-05-27T17:08:00.000Z',
          intelligence_trace: {
            classification: { family: 'contract' },
            contract_analysis: {
              pricing_model: {
                rate_schedule_present: { value: true },
              },
              rate_schedule_rows: [
                {
                  row_id: 'exhibit_a_table:row-1a',
                  source_kind: 'exhibit_a_table',
                  description: 'from Unincorporated Neighborhood ROW to DMS 0 to 15 Miles',
                  unit: 'Cubic Yard',
                  rate: 6.9,
                  page: 8,
                },
                {
                  row_id: 'exhibit_a_text_recovery:vegetative-rural-0-15-13-50',
                  source_kind: 'exhibit_a_text_recovery',
                  description: 'from Rural Areas ROW to DMS 0 to 15 Miles',
                  unit: 'Cubic Yard',
                  rate: 13.5,
                  page: 8,
                },
              ],
            },
          },
        },
      ],
      factsByDocumentId: new Map(),
      legacyRowsByDocumentId: new Map(),
      truthCategoryDocumentIds: {
        contract_identity: ['contract-doc-1'],
        pricing: [],
        compliance: [],
        amendments: [],
      },
    } as never);

    assert.ok(context);
    const items = buildRateScheduleItems({
      factsByDocumentId: new Map(),
      rateDocumentIds: [],
      contractValidationContext: context,
      assembledContractPricingRows: assembleContractPricingRows(
        context.analysis.rate_schedule_rows,
      ),
    });

    assert.equal(items.some((item) => item.rate_amount === 6.9), true);
    assert.equal(items.some((item) => item.rate_amount === 13.5), true);
    assert.equal(items.some((item) => item.record_id === 'exhibit_a_text_recovery:vegetative-rural-0-15-13-50'), true);
    assert.equal(items.some((item) => item.record_id === 'stale-rate-row'), false);
  });

  it('falls back safely to legacy invoice extraction when canonical invoice rows are absent', () => {
    const legacyRowsByDocumentId = new Map<string, ValidatorLegacyExtractionRow>([
      ['invoice-doc-1', {
        document_id: 'invoice-doc-1',
        created_at: '2026-04-24T10:00:00Z',
        data: {
          fields: {
            typed_fields: {
              schema_type: 'invoice',
              invoice_number: 'INV-100',
              total_amount: 100.5,
              line_items: [
                {
                  line_code: 'RC-01',
                  description: 'Haul debris',
                  quantity: 10,
                  unit_price: 10.05,
                  line_total: 100.5,
                },
              ],
            },
          },
        },
      }],
    ]);

    const synthetic = synthesizeInvoicesFromLegacyExtractions({
      legacyRowsByDocumentId,
      invoiceDocumentIds: ['invoice-doc-1'],
      existingInvoices: [],
      existingInvoiceLines: [],
    });

    assert.equal(synthetic.invoices.length, 1);
    assert.equal(synthetic.invoiceLines.length, 1);
    assert.equal(synthetic.invoices[0]?.invoice_number, 'INV-100');
    assert.equal(synthetic.invoices[0]?.total_amount, 100.5);
    assert.equal(synthetic.invoiceLines[0]?.line_total, 100.5);
  });

  it('recovers a quantity-leaked invoice line code from legacy page text', () => {
    const documentId = 'invoice-doc-thin-code';
    const legacyRowsByDocumentId = new Map<string, ValidatorLegacyExtractionRow>([[
      documentId,
      {
        document_id: documentId,
        created_at: '2026-04-24T10:00:00Z',
        data: {
          fields: {
            typed_fields: {
              schema_type: 'invoice',
              invoice_number: 'INV-THIN',
              total_amount: 475,
              line_items: [{
                line_code: '5',
                line_description: 'Tree Operations Hazardous Tree Removal 6-12 in',
                quantity: 5,
                unit_price: 95,
                line_total: 475,
                evidence_refs: ['typed:line:1'],
                raw_text: 'Tree Operations Hazardous Tree Removal 6-12 in 5 $95.00 $475.00',
              }],
            },
          },
          extraction: {
            evidence_v1: {
              page_text: [{
                page_number: 1,
                text: [
                  'Q Quantity Description Unit Price Line Total',
                  '5.00 5A - Tree Operations Hazardous Tree Removal 6-12 in $95.00 $475.00',
                  'Subtotal $475.00',
                ].join('\n'),
              }],
            },
          },
        },
      },
    ]]);

    const synthetic = synthesizeInvoicesFromLegacyExtractions({
      legacyRowsByDocumentId,
      invoiceDocumentIds: [documentId],
      existingInvoices: [],
      existingInvoiceLines: [],
    });
    const line = synthetic.invoiceLines[0];
    const resolution = line?.line_code_resolution as Record<string, unknown>;

    assert.equal(synthetic.invoiceLines.length, 1);
    assert.equal(line?.id, `typed:${documentId}:invoice:line:1`);
    assert.equal(line?.source_document_id, documentId);
    assert.equal(line?.rate_code, '5A');
    assert.equal(line?.quantity, 5);
    assert.equal(line?.unit_price, 95);
    assert.equal(line?.line_total, 475);
    assert.match(String(line?.raw_text ?? ''), /5A.*Hazardous Tree Removal 6-12 in/);
    assert.equal(resolution.status, 'resolved');
    assert.equal(resolution.value, '5A');
    assert.equal(resolution.source_field, 'line_code');
    assert.equal(resolution.method, 'structured');
  });

  it('recovers canonical invoice rows when typed line_items is empty but legacy text is rich', () => {
    const documentId = 'invoice-doc-empty-lines';
    const synthetic = synthesizeInvoicesFromLegacyExtractions({
      legacyRowsByDocumentId: new Map([[
        documentId,
        {
          document_id: documentId,
          created_at: '2026-04-24T10:00:00Z',
          data: {
            fields: {
              typed_fields: {
                schema_type: 'invoice',
                invoice_number: 'INV-EMPTY-LINES',
                total_amount: 475,
                line_items: [],
              },
            },
            extraction: {
              text_preview: [
                'Q Quantity Description Unit Price Line Total',
                '5.00 5A - Tree Operations Hazardous Tree Removal 6-12 in $95.00 $475.00',
                'Subtotal $475.00',
              ].join('\n'),
            },
          },
        },
      ]]),
      invoiceDocumentIds: [documentId],
      existingInvoices: [],
      existingInvoiceLines: [],
    });

    assert.equal(synthetic.invoices.length, 1);
    assert.equal(synthetic.invoiceLines.length, 1);
    assert.equal(synthetic.invoiceLines[0]?.rate_code, '5A');
    assert.equal(synthetic.invoiceLines[0]?.line_total, 475);
  });

  it('leaves complete persisted invoice rows deep-equal when legacy extraction text is also rich', () => {
    const documentId = 'invoice-doc-complete-lines';
    const typedFields = {
      schema_type: 'invoice',
      invoice_number: 'INV-COMPLETE',
      total_amount: 200,
      line_items: [
        {
          line_code: '1A',
          line_description: 'Complete first line',
          quantity: 10,
          unit_price: 10,
          line_total: 100,
          evidence_refs: ['typed:p1:line:1'],
          raw_text: '1A Complete first line 10 $10.00 $100.00',
        },
        {
          line_code: '1B',
          line_description: 'Complete second line',
          quantity: 5,
          unit_price: 20,
          line_total: 100,
          evidence_refs: ['typed:p1:line:2'],
          raw_text: '1B Complete second line 5 $20.00 $100.00',
        },
      ],
    };
    const makeRows = (includeRichText: boolean) => new Map<string, ValidatorLegacyExtractionRow>([[
      documentId,
      {
        document_id: documentId,
        created_at: '2026-04-24T10:00:00Z',
        data: {
          fields: { typed_fields: typedFields },
          ...(includeRichText
            ? {
                extraction: {
                  evidence_v1: {
                    page_text: [{
                      page_number: 1,
                      text: [
                        '1A - Complete first line 10 $10.00 $100.00',
                        '1B - Complete second line 5 $20.00 $100.00',
                        'Subtotal $200.00',
                      ].join('\n'),
                    }],
                  },
                },
              }
            : {}),
        },
      },
    ]]);
    const synthesize = (includeRichText: boolean) => synthesizeInvoicesFromLegacyExtractions({
      legacyRowsByDocumentId: makeRows(includeRichText),
      invoiceDocumentIds: [documentId],
      existingInvoices: [],
      existingInvoiceLines: [],
    });

    const withoutRichText = synthesize(false);
    const withRichText = synthesize(true);

    assert.deepEqual(withRichText, withoutRichText);
    assert.deepEqual(withRichText.invoiceLines.map((line) => line.id), [
      `typed:${documentId}:invoice:line:1`,
      `typed:${documentId}:invoice:line:2`,
    ]);
    assert.deepEqual(withRichText.invoiceLines.map((line) => line.evidence_refs), [
      ['typed:p1:line:1'],
      ['typed:p1:line:2'],
    ]);
    assert.deepEqual(withRichText.invoiceLines.map((line) => line.line_total), [100, 100]);
    assert.equal(withRichText.invoices[0]?.total_amount, 200);
  });

  it('leaves typed invoice rows unchanged when legacy extraction text is unusable', () => {
    const documentId = 'invoice-doc-unusable-text';
    const typedFields = {
      schema_type: 'invoice',
      invoice_number: 'INV-UNUSABLE',
      total_amount: 100.5,
      line_items: [{
        line_code: 'RC-01',
        description: 'Haul debris',
        quantity: 10,
        unit_price: 10.05,
        line_total: 100.5,
        evidence_refs: ['typed:p1:line:1'],
      }],
    };
    const synthesize = (extraction: Record<string, unknown> | undefined) =>
      synthesizeInvoicesFromLegacyExtractions({
        legacyRowsByDocumentId: new Map([[
          documentId,
          {
            document_id: documentId,
            data: {
              fields: { typed_fields: typedFields },
              ...(extraction ? { extraction } : {}),
            },
          },
        ]]),
        invoiceDocumentIds: [documentId],
        existingInvoices: [],
        existingInvoiceLines: [],
      });

    assert.deepEqual(
      synthesize({ text_preview: '   ', evidence_v1: { page_text: [] } }),
      synthesize(undefined),
    );
  });

  it('keeps corrected effective invoice facts higher priority than synthesized recovery', () => {
    const documentId = 'invoice-doc-effective-correction';
    const legacyRowsByDocumentId = new Map<string, ValidatorLegacyExtractionRow>([[
      documentId,
      {
        document_id: documentId,
        created_at: '2026-04-24T10:00:00Z',
        data: {
          fields: {
            typed_fields: {
              schema_type: 'invoice',
              invoice_number: 'INV-EFFECTIVE',
              total_amount: 475,
              line_items: [{
                line_code: '5',
                line_description: 'Tree Operations Hazardous Tree Removal 6-12 in',
                quantity: 5,
                unit_price: 95,
                line_total: 475,
              }],
            },
          },
          extraction: {
            text_preview: [
              'Q Quantity Description Unit Price Line Total',
              '5.00 5A - Tree Operations Hazardous Tree Removal 6-12 in $95.00 $475.00',
              'Subtotal $475.00',
            ].join('\n'),
          },
        },
      },
    ]]);
    const synthetic = synthesizeInvoicesFromLegacyExtractions({
      legacyRowsByDocumentId,
      invoiceDocumentIds: [documentId],
      existingInvoices: [],
      existingInvoiceLines: [],
    });
    const documents = [{
      id: documentId,
      project_id: 'project-1',
      organization_id: 'org-1',
      title: 'Corrected invoice',
      name: 'corrected-invoice.pdf',
      document_type: 'invoice',
      created_at: '2026-04-24T10:00:00Z',
    }];
    const correctedLines = [{
      line_code: '5',
      line_description: 'Tree Operations Hazardous Tree Removal 6-12 in',
      billing_rate_key: 'OPERATOR-CONFIRMED-KEY',
      quantity: 5,
      unit_price: 95,
      line_total: 475,
      evidence_refs: ['operator:p1:line:1'],
    }];
    const facts = buildFactsByDocumentId({
      documents,
      factRows: [],
      legacyRowsByDocumentId,
      overrideRows: [],
      reviewRows: [{
        id: 'review-effective-correction',
        organization_id: 'org-1',
        document_id: documentId,
        field_key: 'line_items',
        review_status: 'corrected',
        reviewed_value_json: correctedLines,
        reviewed_by: 'operator-1',
        reviewed_at: '2026-07-22T10:00:00Z',
        notes: 'Confirmed corrected billing key.',
      }],
    });
    const effective = applyEffectiveInvoiceFacts({
      invoices: synthetic.invoices,
      invoiceLines: synthetic.invoiceLines,
      factsByDocumentId: facts.factsByDocumentId,
      invoiceDocumentIds: [documentId],
    });

    assert.equal(synthetic.invoiceLines.length, 1);
    assert.equal(synthetic.invoiceLines[0]?.rate_code, '5A');
    assert.deepEqual(effective.invoiceLines.map((line) => ({
      id: line.id,
      source_document_id: line.source_document_id,
      billing_rate_key: line.billing_rate_key,
    })), [{
      id: `fact:${documentId}:line:1`,
      source_document_id: documentId,
      billing_rate_key: 'OPERATOR-CONFIRMED-KEY',
    }]);
    assert.equal(effective.invoiceLines[0]?.id, `fact:${documentId}:line:1`);
    assert.equal(effective.invoiceLines[0]?.rate_code, null);
    assert.equal(effective.invoiceLines[0]?.billing_rate_key, 'OPERATOR-CONFIRMED-KEY');
    assert.equal(effective.invoiceLines[0]?.line_description, 'Tree Operations Hazardous Tree Removal 6-12 in');
    assert.deepEqual(effective.invoiceLines[0]?.evidence_refs, ['operator:p1:line:1']);
  });

  it('uses active precedence-selected invoice documents and excludes superseded invoice records', () => {
    const precedenceFamilies: ResolvedDocumentPrecedenceFamily[] = [
      {
        family: 'invoice',
        label: 'Invoice',
        governing_document_id: 'invoice-doc-active',
        governing_reason: 'operator_override',
        governing_reason_detail: 'Selected by operator override for the invoice family.',
        has_operator_override: true,
        considered_document_ids: ['invoice-doc-active', 'invoice-doc-superseded'],
        documents: [
          {
            id: 'invoice-doc-active',
            project_id: 'project-1',
            title: 'Invoice 003',
            name: 'invoice-003.pdf',
            document_type: 'invoice',
            created_at: '2026-04-04T12:00:00Z',
            document_role: 'invoice',
            authority_status: 'active',
            effective_date: null,
            precedence_rank: 0,
            operator_override_precedence: true,
            family: 'invoice',
            resolved_role: 'invoice',
            resolved_subtype: 'invoice',
            resolved_order: 0,
            is_governing: true,
            governing_document_id: 'invoice-doc-active',
            governing_reason: 'operator_override',
            governing_reason_detail: 'Selected by operator override for the invoice family.',
            considered_document_ids: ['invoice-doc-active', 'invoice-doc-superseded'],
            relationship_summary: [],
          },
          {
            id: 'invoice-doc-superseded',
            project_id: 'project-1',
            title: 'Invoice 002',
            name: 'invoice-002.pdf',
            document_type: 'invoice',
            created_at: '2026-04-03T12:00:00Z',
            document_role: 'invoice',
            authority_status: 'superseded',
            effective_date: null,
            precedence_rank: 1,
            operator_override_precedence: true,
            family: 'invoice',
            resolved_role: 'invoice',
            resolved_subtype: 'invoice',
            resolved_order: 1,
            is_governing: false,
            governing_document_id: 'invoice-doc-active',
            governing_reason: 'operator_override',
            governing_reason_detail: 'Selected by operator override for the invoice family.',
            considered_document_ids: ['invoice-doc-active', 'invoice-doc-superseded'],
            relationship_summary: [],
          },
        ],
      },
    ];

    const ids = buildDocumentIdsByFamily([
      {
        id: 'invoice-doc-active',
        project_id: 'project-1',
        organization_id: 'org-1',
        title: 'Invoice 003',
        name: 'invoice-003.pdf',
        document_type: 'invoice',
        created_at: '2026-04-04T12:00:00Z',
      },
      {
        id: 'invoice-doc-superseded',
        project_id: 'project-1',
        organization_id: 'org-1',
        title: 'Invoice 002',
        name: 'invoice-002.pdf',
        document_type: 'invoice',
        created_at: '2026-04-03T12:00:00Z',
      },
    ], precedenceFamilies);

    assert.deepEqual(ids.governingDocumentIds.invoice, ['invoice-doc-active']);
    assert.deepEqual(ids.familyDocumentIds.invoice, ['invoice-doc-active']);
    assert.deepEqual(ids.truthCategoryDocumentIds.contract_identity, []);
  });

  it('routes attached, supplemental, and amendment relationship docs into canonical validator truth categories', () => {
    const precedenceFamilies: ResolvedDocumentPrecedenceFamily[] = [
      {
        family: 'contract',
        label: 'Contract',
        governing_document_id: 'base-contract',
        governing_reason: 'role_priority',
        governing_reason_detail: 'Selected because its contract role outranks the other candidate documents.',
        has_operator_override: false,
        considered_document_ids: ['base-contract'],
        documents: [
          {
            id: 'base-contract',
            project_id: 'project-1',
            title: 'MVSU Executed Contract',
            name: 'mvsu-executed-contract.pdf',
            document_type: 'contract',
            created_at: '2026-04-01T12:00:00Z',
            document_role: 'base_contract',
            authority_status: 'active',
            effective_date: '2026-04-01',
            precedence_rank: null,
            operator_override_precedence: false,
            family: 'contract',
            resolved_role: 'base_contract',
            resolved_subtype: 'base_contract',
            resolved_order: 0,
            is_governing: true,
            governing_document_id: 'base-contract',
            governing_reason: 'role_priority',
            governing_reason_detail: 'Selected because its contract role outranks the other candidate documents.',
            considered_document_ids: ['base-contract'],
            relationship_summary: [],
          },
        ],
      },
    ];

    const ids = buildDocumentIdsByFamily(
      [
        {
          id: 'base-contract',
          project_id: 'project-1',
          organization_id: 'org-1',
          title: 'MVSU Executed Contract',
          name: 'mvsu-executed-contract.pdf',
          document_type: 'contract',
          created_at: '2026-04-01T12:00:00Z',
        },
        {
          id: 'exhibit-a',
          project_id: 'project-1',
          organization_id: 'org-1',
          title: 'Exhibit A',
          name: 'exhibit-a.pdf',
          document_type: 'Attachment',
          created_at: '2026-04-02T12:00:00Z',
        },
        {
          id: 'federal-guidance',
          project_id: 'project-1',
          organization_id: 'org-1',
          title: 'Federal Guidance Requirements',
          name: 'federal-guidance-requirements.pdf',
          document_type: 'Specification',
          created_at: '2026-04-03T12:00:00Z',
        },
        {
          id: 'contract-amendment-1',
          project_id: 'project-1',
          organization_id: 'org-1',
          title: 'Amendment 1',
          name: 'amendment-1.pdf',
          document_type: 'contract',
          created_at: '2026-04-04T12:00:00Z',
        },
      ],
      precedenceFamilies,
      [
        {
          id: 'rel-1',
          project_id: 'project-1',
          source_document_id: 'exhibit-a',
          target_document_id: 'base-contract',
          relationship_type: 'attached_to',
        },
        {
          id: 'rel-2',
          project_id: 'project-1',
          source_document_id: 'federal-guidance',
          target_document_id: 'base-contract',
          relationship_type: 'supplements',
        },
        {
          id: 'rel-3',
          project_id: 'project-1',
          source_document_id: 'contract-amendment-1',
          target_document_id: 'base-contract',
          relationship_type: 'amends',
        },
      ],
    );

    assert.deepEqual(ids.truthCategoryDocumentIds.contract_identity, ['base-contract']);
    assert.deepEqual(ids.truthCategoryDocumentIds.pricing.slice(0, 2), ['exhibit-a', 'base-contract']);
    assert.deepEqual(ids.truthCategoryDocumentIds.compliance.slice(0, 2), ['federal-guidance', 'base-contract']);
    assert.deepEqual(ids.truthCategoryDocumentIds.amendments.slice(0, 2), ['contract-amendment-1', 'base-contract']);
  });

  it('excludes only superseded invoices and explicit supersedes targets from validation scope', () => {
    const precedenceFamilies: ResolvedDocumentPrecedenceFamily[] = [
      {
        family: 'invoice',
        label: 'Invoice',
        governing_document_id: 'invoice-doc-003',
        governing_reason: 'upload_recency_fallback',
        governing_reason_detail: 'Latest upload',
        has_operator_override: false,
        considered_document_ids: ['invoice-doc-002', 'invoice-doc-003'],
        documents: [
          {
            id: 'invoice-doc-002',
            project_id: 'project-1',
            title: 'Invoice 002',
            name: 'invoice-002.pdf',
            document_type: 'invoice',
            created_at: '2026-04-03T12:00:00Z',
            document_role: 'invoice',
            authority_status: 'active',
            effective_date: null,
            precedence_rank: 0,
            operator_override_precedence: false,
            family: 'invoice',
            resolved_role: 'invoice',
            resolved_subtype: 'invoice',
            resolved_order: 0,
            is_governing: false,
            governing_document_id: 'invoice-doc-003',
            governing_reason: 'upload_recency_fallback',
            governing_reason_detail: 'Latest upload',
            considered_document_ids: ['invoice-doc-002', 'invoice-doc-003'],
            relationship_summary: [],
          },
          {
            id: 'invoice-doc-003',
            project_id: 'project-1',
            title: 'Invoice 003',
            name: 'invoice-003.pdf',
            document_type: 'invoice',
            created_at: '2026-04-04T12:00:00Z',
            document_role: 'invoice',
            authority_status: 'active',
            effective_date: null,
            precedence_rank: 1,
            operator_override_precedence: false,
            family: 'invoice',
            resolved_role: 'invoice',
            resolved_subtype: 'invoice',
            resolved_order: 1,
            is_governing: true,
            governing_document_id: 'invoice-doc-003',
            governing_reason: 'upload_recency_fallback',
            governing_reason_detail: 'Latest upload',
            considered_document_ids: ['invoice-doc-002', 'invoice-doc-003'],
            relationship_summary: [],
          },
        ],
      },
    ];

    const excluded = buildExcludedValidationDocumentIds({
      precedenceFamilies,
      documentRelationships: [],
    });
    assert.equal(excluded.has('invoice-doc-002'), false);
    assert.equal(excluded.has('invoice-doc-003'), false);

    const scoped = resolveValidationInvoiceScope({
      invoices: [
        { id: 'inv-002', source_document_id: 'invoice-doc-002', invoice_number: '2026-002' },
        { id: 'inv-003', source_document_id: 'invoice-doc-003', invoice_number: '2026-003' },
      ],
      invoiceLines: [
        { id: 'line-002', source_document_id: 'invoice-doc-002', invoice_number: '2026-002' },
        { id: 'line-003', source_document_id: 'invoice-doc-003', invoice_number: '2026-003' },
      ],
      excludedDocumentIds: excluded,
    });

    assert.equal(scoped.invoices.length, 2);
    assert.equal(scoped.invoiceLines.length, 2);
  });

  it('excludes invoices explicitly superseded by relationship edges', () => {
    const excluded = buildExcludedValidationDocumentIds({
      precedenceFamilies: [],
      documentRelationships: [{
        id: 'rel-supersedes',
        project_id: 'project-1',
        source_document_id: 'invoice-doc-003',
        target_document_id: 'invoice-doc-002',
        relationship_type: 'supersedes',
      }],
    });

    assert.deepEqual([...excluded], ['invoice-doc-002']);

    const scoped = resolveValidationInvoiceScope({
      invoices: [
        { id: 'inv-002', source_document_id: 'invoice-doc-002' },
        { id: 'inv-003', source_document_id: 'invoice-doc-003' },
      ],
      invoiceLines: [
        { id: 'line-002', source_document_id: 'invoice-doc-002' },
        { id: 'line-003', source_document_id: 'invoice-doc-003' },
      ],
      excludedDocumentIds: excluded,
    });

    assert.equal(scoped.invoices.length, 1);
    assert.equal(scoped.invoices[0]?.source_document_id, 'invoice-doc-003');
  });
});
