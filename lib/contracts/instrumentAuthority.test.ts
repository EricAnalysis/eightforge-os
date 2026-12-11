import { describe, expect, it } from 'vitest';

import { classifyContractualAuthority } from '@/lib/contracts/instrumentAuthority';
import {
  resolveContractCeilingChain,
  resolveDocumentPrecedence,
  resolveDocumentTruthCategoryIds,
  type DocumentPrecedenceRecord,
  type DocumentRelationshipRecord,
} from '@/lib/documentPrecedence';
import {
  buildValidatorInputFromSourceSnapshot,
  deriveValidatorSourceSnapshot,
  resolveValidatorContractCeiling,
} from '@/lib/validator/projectValidator';
import { runFinancialIntegrityRules } from '@/lib/validator/rulePacks/financialIntegrity';
import type {
  ProjectValidatorInput,
  ValidatorDocumentPageText,
  ValidatorFactRecord,
} from '@/lib/validator/shared';

// Contractual authority (V1-12, V1-13). Pinned synthetic equivalents of the
// preserved corpus cases (docs/audits/extraction-intelligence-review-2026-12-05
// on claude/field-relational-intelligence): TDOT SWC contract and MOUs, the
// Neenah email raising the NTE, the St. Louis Looks Great change order and the
// Escambia draft board minutes. A new amount, rate or contract reference never
// supersedes a binding instrument by itself.

describe('classifyContractualAuthority', () => {
  const classify = (title: string | null, name: string, extra: Record<string, unknown> = {}) =>
    classifyContractualAuthority({ title, name, ...extra });

  it.each([
    ['Change Order #1', 'co.pdf', 'change_order', true],
    [null, 'LooksGreat_EWA_90015-26_Change_Order.pdf', 'change_order', true],
    ['Amendment No. 2 to Agreement', 'a2.pdf', 'amendment', true],
    ['Supplemental Agreement 1', 's1.pdf', 'amendment', true],
    ['MOU #4 Phillips', 'mou4.pdf', 'memorandum_of_understanding', true],
    ['Memorandum of Understanding - Clay County', 'm.pdf', 'memorandum_of_understanding', true],
    ['Signed Agreement', 'agreement.pdf', 'unclassified', false],
  ])('%s / %s is %s', (title, name, authorityClass, dependent) => {
    const result = classify(title, name);
    expect(result.authorityClass).toBe(authorityClass);
    expect(result.binding).toBe(true);
    expect(result.dependent).toBe(dependent);
  });

  it.each([
    ['Fw: Agreement Update Compensation', 'neenah.eml', 'correspondence'],
    [null, 'Fw_ Agreement Update Compensation.pdf', 'correspondence'],
    ['RE: Amendment No. 2', 're.pdf', 'correspondence'],
    ['Agreement Update', 'update.pdf', 'correspondence', { document_type: 'email' }],
    ['Agreement Update', `${'long-name-'.repeat(60)}.eml`, 'correspondence'],
    ['Agreement Update', 'update.pdf', 'proposal', { document_type: 'proposal' }],
    ['Agreement Update', 'update.pdf', 'authorization_record', { document_type: 'board minutes' }],
    ['Proposed Amendment 3 - CPI increase', 'p.pdf', 'proposal'],
    ['Change Order Request 4', 'cor.pdf', 'proposal'],
    ['Amendment 2 (unsigned)', 'a.pdf', 'proposal'],
    ['Amendment 2', 'a.pdf', 'proposal', { authority_status: 'draft' }],
    ['Board Minutes Aug 6 2026 DRAFT', 'minutes.pdf', 'authorization_record'],
    ['Resolution No. 2026-114 Renewal', 'res.pdf', 'authorization_record'],
  ] as Array<[string | null, string, string, Record<string, unknown>?]>)('%s / %s is %s and never binding', (title, name, authorityClass, extra) => {
    const result = classify(title, name, extra ?? {});
    expect(result.authorityClass).toBe(authorityClass);
    expect(result.binding).toBe(false);
    expect(result.signal).not.toBeNull();
  });

  it('records whether an authorization record is stated as draft or approved', () => {
    expect(classify('Board Minutes (DRAFT) Aug 6 2026', 'm.pdf').approved).toBe(false);
    expect(classify('Approved Board Minutes Aug 6 2026', 'm.pdf').approved).toBe(true);
    expect(classify('Board Minutes Aug 6 2026', 'm.pdf').approved).toBeNull();
  });

  it('a request for proposals is a solicitation, not a proposed instrument', () => {
    expect(classify('Request for Proposals Debris Removal', 'rfp.pdf').authorityClass).toBe('unclassified');
  });

  it('an agreement about email, or amended and restated, is not correspondence or an amendment', () => {
    expect(classify('Email Hosting Services Agreement', 'hosting.pdf').authorityClass).toBe('unclassified');
    expect(classify('Amended and Restated Debris Removal Agreement', 'ar.pdf').authorityClass).toBe('unclassified');
    expect(classify('Email chain re ceiling increase', 'chain.pdf').authorityClass).toBe('correspondence');
  });

  it('an operator ranking orders binding candidates and never promotes drafts, proposals, authorization records, or correspondence', () => {
    expect(classify('Amendment 2 (draft)', 'a.pdf', { operator_override_precedence: true })).toMatchObject({
      authorityClass: 'proposal',
      binding: false,
    });
    expect(classify('Amendment 2', 'a.pdf', { authority_status: 'draft', operator_override_precedence: true })).toMatchObject({
      authorityClass: 'proposal',
      binding: false,
    });
    expect(classify('Board Minutes Aug 6 2026 DRAFT', 'm.pdf', { operator_override_precedence: true })).toMatchObject({
      authorityClass: 'authorization_record',
      binding: false,
    });
    expect(classify('RE: Amendment No. 2', 're.pdf', { operator_override_precedence: true })).toMatchObject({
      authorityClass: 'correspondence',
      binding: false,
    });
  });
});

const PROJECT = 'project-authority';
const doc = (id: string, title: string, overrides: Partial<DocumentPrecedenceRecord> = {}): DocumentPrecedenceRecord => ({
  id, project_id: PROJECT, title, name: `${id}.pdf`, document_type: 'contract', created_at: '2026-01-01T00:00:00Z',
  ...overrides,
});
const amends = (from: string, to: string): DocumentRelationshipRecord => ({
  project_id: PROJECT, source_document_id: from, target_document_id: to, relationship_type: 'amends',
});
const fact = (documentId: string, key: string, value: unknown): ValidatorFactRecord => ({
  id: `${documentId}:${key}`, document_id: documentId, key, value, source: 'normalized_row', field_type: null,
  evidence: [{
    id: `fact:${documentId}:${key}`, finding_id: '', evidence_type: 'fact', source_document_id: documentId,
    source_page: 1, fact_id: `${documentId}:${key}`, record_id: `${documentId}:${key}`, field_name: key,
    field_value: String(value), note: 'Extracted fact.', created_at: '2026-12-10T00:00:00Z',
  }],
});

function determine(params: {
  documents: DocumentPrecedenceRecord[];
  relationships?: DocumentRelationshipRecord[];
  facts: Record<string, Record<string, unknown>>;
  asOf?: string;
}) {
  const relationships = params.relationships ?? [];
  const precedenceFamilies = resolveDocumentPrecedence({ documents: params.documents, relationships });
  const factsByDocumentId = new Map<string, ValidatorFactRecord[]>();
  const documentPageText = new Map<string, ValidatorDocumentPageText[]>();
  for (const [documentId, values] of Object.entries(params.facts)) {
    factsByDocumentId.set(documentId, Object.entries(values).map(([key, value]) => fact(documentId, key, value)));
    const amount = values.contract_ceiling;
    documentPageText.set(documentId, [{
      page: 1, text: typeof amount === 'number' ? `Total compensation shall not exceed $${amount}.` : '',
    }]);
  }
  const resolved = resolveValidatorContractCeiling({
    precedenceFamilies, documentRelationships: relationships, factsByDocumentId,
    evaluationDate: '2026-12-10', documentPageText,
  });
  const ceiling = params.asOf ? resolved.ceilingAsOf!(params.asOf) : resolved.contractCeiling!;
  const input = {
    project: { id: PROJECT },
    documents: [],
    invoices: [],
    invoiceLines: [],
    precedenceFamilies,
    familyDocumentIds: { contract: params.documents.map((entry) => entry.id), rate_sheet: [], permit: [], invoice: [], ticket_support: [] },
    ruleStateByRuleId: new Map(),
    projectTotals: { billed_total: 0 },
    factLookups: { ...resolved, rateScheduleItems: [], contractCeilingType: 'total' },
  } as unknown as ProjectValidatorInput;
  const findings = runFinancialIntegrityRules(input).filter((finding) => finding.rule_id.startsWith('FINANCIAL_NTE_'));
  return {
    ceiling,
    precedenceFamilies,
    chain: resolveContractCeilingChain({ families: precedenceFamilies, relationships }),
    findings,
  };
}

const LGS = 'Looks Great Services of MS, Inc.';
const identity = (party: string, number: string) => ({ contractor_name: party, contract_number: number });

describe('Neenah: correspondence proposing a ceiling increase', () => {
  const base = doc('agreement', 'Signed Agreement - City of Neenah');
  const facts = {
    agreement: { ...identity(LGS, 'NEENAH-2026'), contract_ceiling: 150_000 },
    email: { ...identity(LGS, 'NEENAH-2026'), contract_ceiling: 1_500_000, effective_date: '2026-08-24' },
  };

  it.each([
    ['a native .eml', doc('email', 'Fw: Agreement Update Compensation', { name: 'Fw_ Agreement Update Compensation.eml', document_type: 'other', document_subtype: 'amendment' })],
    ['a printed email PDF', doc('email', 'Fw_ Agreement Update Compensation', { name: 'Fw_ Agreement Update Compensation.pdf', document_subtype: 'amendment' })],
  ])('%s never raises the $150,000 NTE, even when an operator links it', (_label, email) => {
    const { ceiling, chain, findings } = determine({
      documents: [base, email], relationships: [amends('email', 'agreement')], facts,
    });
    expect(chain?.correspondenceDocumentIds).toEqual(['email']);
    expect(chain?.linked).toEqual([]);
    expect(ceiling).toMatchObject({ status: 'selected', amount: 150_000 });
    expect(ceiling.excluded).toEqual([{ documentId: 'email', reason: 'correspondence', detail: null, amount: 1_500_000 }]);
    // The operator is told why and what would change it.
    const guidance = findings.filter((finding) => finding.field === 'ceiling_change_authority');
    expect(guidance).toHaveLength(1);
    expect(guidance[0]).toMatchObject({ subject_id: 'email', severity: 'info', actual: 'Proposed amount $1,500,000.00' });
    expect(guidance[0]!.blocked_reason).toContain('This correspondence states a ceiling change');
    expect(guidance[0]!.blocked_reason).toContain('governing ceiling is unchanged');
  });

  // As the upload route stores a native email (type other, supporting
  // attachment, reference_only) and the email reader leaves it familyless.
  const uploaded = doc('email', 'Fw: Agreement Update - Compensation', {
    name: '1700000000-Fw_ Agreement Update - Compensation.eml', document_type: 'other',
    document_role: 'supporting_attachment', authority_status: 'reference_only',
  });

  it('an uploaded native email, unlinked, joins no family and changes nothing', () => {
    const { ceiling, chain, findings, precedenceFamilies } = determine({ documents: [base, uploaded], facts });
    expect(precedenceFamilies.flatMap((family) => family.documents.map((entry) => entry.id))).not.toContain('email');
    expect(chain?.correspondenceDocumentIds).toEqual([]);
    expect(ceiling).toMatchObject({ status: 'selected', amount: 150_000 });
    expect(findings.filter((finding) => finding.field === 'ceiling_change_authority')).toEqual([]);
  });

  it('an uploaded native email the operator links is excluded as correspondence and explained', () => {
    const { ceiling, chain, findings, precedenceFamilies } = determine({
      documents: [base, uploaded], relationships: [amends('email', 'agreement')], facts,
    });
    const contract = precedenceFamilies.find((family) => family.family === 'contract')!;
    expect(contract.governing_document_id).toBe('agreement');
    expect(chain?.correspondenceDocumentIds).toEqual(['email']);
    expect(chain?.linked).toEqual([]);
    expect(ceiling).toMatchObject({ status: 'selected', amount: 150_000 });
    expect(ceiling.excluded).toEqual([{ documentId: 'email', reason: 'correspondence', detail: null, amount: 1_500_000 }]);
    expect(findings.filter((finding) => finding.field === 'ceiling_change_authority')).toHaveLength(1);
  });

  it('an email linked as superseding the contract still never governs or sets a ceiling', () => {
    const supersedes = { ...amends('email', 'agreement'), relationship_type: 'supersedes' };
    const { ceiling, precedenceFamilies } = determine({ documents: [base, uploaded], relationships: [supersedes], facts });
    expect(precedenceFamilies.find((family) => family.family === 'contract')!.governing_document_id).toBe('agreement');
    expect(ceiling).toMatchObject({ status: 'selected', amount: 150_000 });
    expect(ceiling.excluded).toEqual([{ documentId: 'email', reason: 'correspondence', detail: null, amount: 1_500_000 }]);
  });

  it('an email titled and typed as a contract, alone in the project, governs nothing', () => {
    const { precedenceFamilies, chain } = determine({
      documents: [doc('email', 'Contract Amendment - Compensation', { name: 'update.eml' })], facts,
    });
    expect(precedenceFamilies.find((family) => family.family === 'contract')?.governing_document_id ?? null).toBeNull();
    expect(chain).toBeNull();
  });

  it('the executed amendment, linked, is what raises the NTE from its effective date', () => {
    const amendment = doc('amendment', 'Amendment No. 1 - Compensation');
    const { ceiling } = determine({
      documents: [base, amendment, doc('email', 'Fw: Agreement Update Compensation', { name: 'neenah.eml', document_subtype: 'amendment' })],
      relationships: [amends('amendment', 'agreement'), amends('email', 'agreement')],
      facts: { ...facts, amendment: { ...identity(LGS, 'NEENAH-2026'), contract_ceiling: 1_500_000, effective_date: '2026-08-24' } },
    });
    expect(ceiling).toMatchObject({ status: 'selected', amount: 1_500_000, step: { role: 'amendment', direction: 'increase' } });
  });
});

describe('St. Louis: a change order changes the contract amount, not the rate schedule', () => {
  const base = doc('looks-great', 'Looks Great Contract - Executed 8.29.25');
  const changeOrder = doc('co1', null as unknown as string, { name: 'LooksGreat_EWA_90015-26_Change_Order.pdf' });
  const facts = {
    'looks-great': { ...identity(LGS, 'EWA 90015-26'), contract_ceiling: 1_500_000 },
    co1: { ...identity(LGS, 'EWA 90015-26'), contract_ceiling: 5_780_250, effective_date: '2026-09-15' },
  };

  it('unlinked, the change order is a dependent instrument awaiting review, never a competing contract', () => {
    const { ceiling, chain, findings, precedenceFamilies } = determine({ documents: [base, changeOrder], facts });
    expect(precedenceFamilies.find((family) => family.family === 'contract')?.governing_document_id).toBe('looks-great');
    expect(chain?.competingGovernorIds).toEqual([]);
    expect(chain?.unlinkedDocumentIds).toEqual(['co1']);
    expect(ceiling).toMatchObject({ status: 'selected', amount: 1_500_000 });
    expect(findings.map((finding) => finding.field)).toContain('amendment_link');
  });

  it('linked and effective, it raises the ceiling to $5,780,250 from its effective date only', () => {
    const run = (asOf?: string) => determine({
      documents: [base, changeOrder], relationships: [amends('co1', 'looks-great')], facts, asOf,
    }).ceiling;
    expect(run('2026-09-01')).toMatchObject({ status: 'selected', amount: 1_500_000 });
    expect(run('2026-09-15')).toMatchObject({ status: 'selected', amount: 5_780_250, step: { direction: 'increase' } });
  });

  it('leaves the governing contract as the pricing source: the change order replaces no rate schedule', () => {
    const relationships = [amends('co1', 'looks-great')];
    const families = resolveDocumentPrecedence({ documents: [base, changeOrder], relationships });
    const categories = resolveDocumentTruthCategoryIds({ families, relationships });
    expect(categories.contract_identity).toEqual(['looks-great']);
    expect(categories.pricing).toEqual(['looks-great']);
    expect(categories.amendments).toContain('co1');
  });
});

describe('TDOT: MOUs under the SWC contract', () => {
  const swc = doc('swc', 'SWC 820 Debris Removal Contract - Phillips', { created_at: '2026-01-01T00:00:00Z' });
  const mouPhillips = doc('mou-phillips', 'MOU #4 Phillips', { created_at: '2026-06-01T00:00:00Z' });
  const mouAshBritt = doc('mou-ashbritt', 'MOU #4 Ash Britt', { created_at: '2026-06-02T00:00:00Z' });
  const facts = {
    swc: { ...identity('Phillips and Jordan, Inc.', '89633'), contract_ceiling: 100_000_000 },
    'mou-phillips': { ...identity('Phillips and Jordan, Inc.', '89633'), contract_ceiling: 2_000_000 },
    'mou-ashbritt': { ...identity('Ash Britt, Inc.', '89633'), contract_ceiling: 3_000_000 },
  };

  it('a later MOU filed as a contract does not compete with, or govern over, the SWC contract', () => {
    const { ceiling, chain } = determine({ documents: [swc, mouPhillips, mouAshBritt], facts });
    expect(chain?.governor.id).toBe('swc');
    expect(chain?.competingGovernorIds).toEqual([]);
    expect(chain?.unlinkedDocumentIds).toEqual(['mou-ashbritt', 'mou-phillips']);
    expect(ceiling).toMatchObject({ status: 'selected', amount: 100_000_000 });
  });

  it('MOUs or a change order without the base contract publish no ceiling until it is attached', () => {
    for (const documents of [[mouPhillips], [mouPhillips, mouAshBritt], [doc('co', 'Change Order No. 3')]]) {
      const { ceiling, chain } = determine({ documents, facts: { ...facts, co: { contract_ceiling: 5_780_250 } } });
      expect(chain).toBeNull();
      expect(ceiling).toMatchObject({ status: 'unavailable', reason: 'no_governing_contract' });
    }
  });

  it('an MOU or change order ranked by an operator still cannot govern without a base agreement or displace one', () => {
    const rankedOnly = { ...mouPhillips, operator_override_precedence: true, precedence_rank: 1 };
    const withoutBase = determine({ documents: [rankedOnly], facts });
    expect(withoutBase.precedenceFamilies.find((family) => family.family === 'contract')?.governing_document_id).toBeNull();
    expect(withoutBase.chain).toBeNull();
    expect(withoutBase.ceiling).toMatchObject({ status: 'unavailable', reason: 'no_governing_contract' });

    const withBase = determine({ documents: [swc, rankedOnly], facts });
    expect(withBase.precedenceFamilies.find((family) => family.family === 'contract')?.governing_document_id).toBe('swc');
    expect(withBase.chain?.governor.id).toBe('swc');
    expect(withBase.ceiling).toMatchObject({ status: 'selected', amount: 100_000_000 });
  });

  it("another contractor's MOU linked to the SWC contract is excluded on identity, not applied", () => {
    const { ceiling } = determine({
      documents: [swc, mouAshBritt], relationships: [amends('mou-ashbritt', 'swc')], facts,
    });
    expect(ceiling).toMatchObject({ status: 'selected', amount: 100_000_000 });
    expect(ceiling.excluded).toEqual([expect.objectContaining({ documentId: 'mou-ashbritt', reason: 'party_mismatch' })]);
  });
});

describe('Escambia: draft board minutes and proposed authorizations', () => {
  const panhandle = doc('panhandle', 'Panhandle Agreement PD 21-22.076');
  const minutes = doc('minutes', 'Board Minutes Aug 6 2026 DRAFT');
  const proposed = doc('proposed', 'Proposed Amendment 3 - CPI increase', { document_subtype: 'amendment' });
  const facts = {
    panhandle: { ...identity('Panhandle Land Services', 'PD 21-22.076'), contract_ceiling: 2_000_000 },
    minutes: { ...identity('Panhandle Land Services', 'PD 21-22.076'), contract_ceiling: 2_244_000 },
    proposed: { ...identity('Panhandle Land Services', 'PD 21-22.076'), contract_ceiling: 2_244_000, effective_date: '2026-08-06' },
  };

  it('neither the minutes nor the proposed amendment change the ceiling, even when linked', () => {
    const { ceiling, chain, findings } = determine({
      documents: [panhandle, minutes, proposed],
      relationships: [amends('minutes', 'panhandle'), amends('proposed', 'panhandle')],
      facts,
    });
    expect(chain?.competingGovernorIds).toEqual([]);
    expect(chain?.nonBindingDocumentIds).toEqual(['minutes', 'proposed']);
    expect(chain?.linked).toEqual([]);
    expect(ceiling).toMatchObject({ status: 'selected', amount: 2_000_000 });
    expect(ceiling.excluded.map((entry) => [entry.documentId, entry.reason]))
      .toEqual([['minutes', 'not_binding'], ['proposed', 'not_binding']]);
    const notes = Object.fromEntries(findings.filter((finding) => finding.field === 'ceiling_change_authority')
      .map((finding) => [finding.subject_id, finding.blocked_reason]));
    expect(notes.minutes).toContain('This draft or unapproved authorization record');
    expect(notes.proposed).toContain('This proposed or unexecuted instrument');
  });

  it('keeps the signed base governing beside a higher-ranked proposed replacement', () => {
    const proposedBase = doc('proposed-base', 'Draft Replacement Agreement', {
      document_subtype: 'base_contract', operator_override_precedence: true, precedence_rank: 1,
    });
    const { chain, ceiling } = determine({ documents: [panhandle, proposedBase], facts });
    expect(chain?.governor.id).toBe('panhandle');
    expect(ceiling).toMatchObject({ status: 'selected', amount: 2_000_000 });
  });

  it('a draft governing agreement establishes no ceiling, even when ranked', () => {
    const { ceiling } = determine({
      documents: [doc('draft', 'Draft Agreement (unsigned)', { operator_override_precedence: true, precedence_rank: 1 })],
      facts: {
        draft: { ...identity('Thompson Consulting Services, LLC', 'MVSU-1'), contract_ceiling: 25_255 },
      },
    });
    expect(ceiling).toMatchObject({ status: 'unavailable', reason: 'no_governing_contract' });
  });

  it('correspondence, proposals, and draft authorizations never establish binding rates, even when attached or ranked', () => {
    const attached = (from: string, to: string): DocumentRelationshipRecord => ({
      project_id: PROJECT, source_document_id: from, target_document_id: to, relationship_type: 'attached_to',
    });
    const emailRates = doc('email-rates', 'Fw: Updated Rate Schedule', {
      name: 'rates.eml', document_type: 'price_sheet', operator_override_precedence: true, precedence_rank: 1,
    });
    const draftRates = doc('draft-rates', 'Proposed Rate Schedule (DRAFT)', {
      name: 'draft-rates.xlsx', document_type: 'price_sheet', operator_override_precedence: true, precedence_rank: 2,
    });
    const minutesRates = doc('minutes-rates', 'Board Minutes Aug 6 2026 DRAFT - Rate Increase', {
      name: 'minutes-rates.pdf', document_type: 'price_sheet', operator_override_precedence: true, precedence_rank: 3,
    });
    const relationships = [
      attached('email-rates', 'panhandle'),
      attached('draft-rates', 'panhandle'),
      attached('minutes-rates', 'panhandle'),
    ];
    const precedenceFamilies = resolveDocumentPrecedence({
      documents: [panhandle, emailRates, draftRates, minutesRates],
      relationships,
    });
    expect(precedenceFamilies.find((family) => family.family === 'rate_sheet')?.governing_document_id).toBeNull();
    const categories = resolveDocumentTruthCategoryIds({ families: precedenceFamilies, relationships });
    expect(categories.pricing).toEqual(['panhandle']);

    const rateTrace = (rate: number) => ({
      classification: { family: 'rate_sheet' },
      facts: { rate_schedule_present: true, rate_row_count: 1 },
      contract_analysis: {
        pricing_model: { rate_schedule_present: { value: true, state: 'explicit' } },
        rate_schedule_rows: [{
          row_id: `row-${rate}`,
          item_code: 'VEG-1',
          description: 'Vegetative debris removal',
          unit_raw: 'CY',
          unit_normalized: 'cubic_yard',
          rate_raw: `$${rate.toFixed(2)}`,
          rate_numeric: rate,
          source_page: 1,
        }],
      },
    });
    const snapshot = deriveValidatorSourceSnapshot({
      project: { id: PROJECT, organization_id: 'org-1', name: 'Escambia', code: 'ESC' },
      documents: [panhandle, emailRates, draftRates, minutesRates].map((entry) => ({
        id: entry.id,
        project_id: PROJECT,
        organization_id: 'org-1',
        title: entry.title,
        name: entry.name,
        document_type: entry.document_type,
        created_at: entry.created_at,
        ...(entry.id === 'panhandle' ? {} : { intelligence_trace: rateTrace(99.5) }),
      })),
      precedenceFamilies,
      documentRelationships: relationships,
      ruleStateByRuleId: new Map(),
      mobileTickets: [],
      loadTickets: [],
      transactionData: null,
      factRows: [emailRates, draftRates, minutesRates].map((entry) => ({
        id: `${entry.id}:schedule`,
        document_id: entry.id,
        field_key: 'rate_schedule_items',
        field_value_json: [{ code: 'VEG-1', description: 'Vegetative debris removal', unit_type: 'CY', rate_amount: 99.5 }],
        field_type: 'json',
        confidence: 0.99,
        created_at: entry.created_at,
      })) as never,
      legacyRowsByDocumentId: new Map(),
      overrideRows: [],
      reviewRows: [],
      regionAssertionRows: [],
      sourceArtifactSnapshotResult: { entries: [], storeState: 'read', readError: null },
      contractUploadGuidance: [],
      invoiceLineRateLinkRows: [],
    } as never);
    const validatorInput = buildValidatorInputFromSourceSnapshot(snapshot);
    expect(validatorInput.assembledContractPricingRows ?? []).toEqual([]);
    expect(validatorInput.factLookups.rateScheduleItems).toEqual([]);
  });
});
