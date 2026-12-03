import { describe, expect, it } from 'vitest';
import type { ContractRateScheduleRow } from '@/lib/contracts/types';
import type { DocumentRelationshipRecord, ResolvedDocumentPrecedenceFamily } from '@/lib/documentPrecedence';
import {
  buildValidatorInputFromSourceSnapshot,
  deriveValidatorSourceSnapshot,
  executeProjectValidation,
  type ValidatorSourceReads,
} from '@/lib/validator/projectValidator';
import type { ValidatorDocumentRow } from '@/lib/validator/shared';
import {
  governedRatePagesDisplay,
  governedRateScheduleAuthority,
  type GuardedContractRateRowRead,
} from './guardedContractRateRows';

// Gate 3: under guarded serving the Validator's rate-schedule state comes from
// the governed rate-row reader and the pricing gate only; tested through the
// public source-snapshot boundary (reads in, findings out, no database).
const CONTRACT_ID = 'contract-doc';
const SHEET_ID = 'aaaa-price-sheet';
const ROW_ID = 'structural_table:pdf:table:p2:t3:r1';
const DESCRIPTION = 'Vegetative Collect, Remove & Haul from Unincorporated Neighborhood ROW to DMS 0 to 15 Miles';
const SCHEDULE_REQUIRED = 'FINANCIAL_RATE_BASED_SCHEDULE_REQUIRED';

/** The anchored, categorised row shape the assembler emits (as in guardedContractRateRows.test.ts). */
function rateRow(): ContractRateScheduleRow {
  return { row_id: ROW_ID, description: DESCRIPTION, unit: 'Cubic Yard', rate: 27, category: 'Vegetative Collect, Remove & Haul',
    source_category: 'Vegetative Collect, Remove & Haul', canonical_category: 'vegetative', category_confidence: 0.92,
    page: 2, source_anchor_ids: ['anchor:p2:t3:r1'],
    rate_raw: 'Vegetative Collect, Remove & Haul | from Unincorporated Neighborhood ROW to DMS 0 to 15 Miles | Cubic Yard | $27.00',
    material_type: 'Vegetative Collect, Remove & Haul', unit_type: 'Cubic Yard', rate_amount: 27,
  } as unknown as ContractRateScheduleRow;
}
const read = (documentId: string, status: string, rows: GuardedContractRateRowRead['rows']): GuardedContractRateRowRead =>
  ({ documentId, status, publicationId: `pub-${documentId}`, generationId: `gen-${documentId}`, rows });
const VERIFIED_FACT = { status: 'priced', row_id: ROW_ID, description: DESCRIPTION, unit: 'Cubic Yard', rate: 27, page: 2 };
/** Complete generation, the row verified: governing. */
const COMPLETE = read(SHEET_ID, 'complete', [{ ordinal: 0, verdict: 'verified', reason: null, withheld: null, fact: VERIFIED_FACT }]);
/** Post Disaster shape: the row verified, a subtotal row unresolved, so the generation is partial. */
const PARTIAL = read(SHEET_ID, 'evidence_qualified_partial', [
  { ordinal: 0, verdict: 'verified', reason: null, fact: null, withheld: { row_id: ROW_ID, rate: null } },
  { ordinal: 1, verdict: 'unsupported', reason: 'aggregate_row_unresolved', fact: null, withheld: { row_id: 'subtotal', rate: null } }]);
/** Goodlettsville shape: an OCR rate row awaiting review, nothing verified. */
const REVIEW = read(SHEET_ID, 'pending_evidence_review', [{ ordinal: 0, verdict: 'pending', reason: 'rate_review_required',
  fact: null, withheld: { row_id: ROW_ID, rate: null, candidate_rate: 27, rate_status: 'review_required' } }]);

function contract(): ValidatorDocumentRow {
  return { id: CONTRACT_ID, project_id: 'project-1', title: 'Contract', name: 'contract.pdf', document_type: 'contract',
    created_at: '2026-05-01T00:00:00.000Z',
    intelligence_trace: { classification: { family: 'contract' }, contract_analysis: {
      rate_schedule_rows: [],
      contract_identity: {},
      term_model: {},
      activation_model: {},
      pricing_model: {
        // The analysis BLOB claims a schedule; under guarded serving it must not count.
        rate_schedule_present: { value: true, state: 'explicit', source_fact_ids: [] },
        contract_ceiling_type: { value: 'rate_based', state: 'explicit', source_fact_ids: [] },
      },
    } },
  } as unknown as ValidatorDocumentRow;
}
function sheet(withRows: boolean): ValidatorDocumentRow {
  return { id: SHEET_ID, project_id: 'project-1', title: 'Rates', name: 'rates.pdf', document_type: 'price_sheet',
    created_at: '2026-05-02T00:00:00.000Z',
    intelligence_trace: { classification: { family: 'pricing' }, contract_analysis: { rate_schedule_rows: withRows ? [rateRow()] : [] } },
  } as unknown as ValidatorDocumentRow;
}
const FAMILY = { family: 'contract', label: 'Contract', governing_document_id: CONTRACT_ID, governing_reason: null,
  governing_reason_detail: null, has_operator_override: false, considered_document_ids: [CONTRACT_ID, SHEET_ID],
  documents: [{ id: CONTRACT_ID, resolved_subtype: 'base_contract', document_type: 'contract', authority_status: null,
    effective_date: null }, { id: SHEET_ID, resolved_subtype: 'pricing_schedule', document_type: 'price_sheet',
    authority_status: null, effective_date: null }] } as unknown as ResolvedDocumentPrecedenceFamily;

function reads(guarded: ReadonlyMap<string, GuardedContractRateRowRead> | null, withRows = true): ValidatorSourceReads {
  const documents = [contract(), sheet(withRows)];
  return {
    project: { id: 'project-1', organization_id: 'org-1', name: 'Rate authority', code: null },
    documents, factRows: [], legacyRowsByDocumentId: new Map(), overrideRows: [], reviewRows: [],
    ruleStateByRuleId: new Map(), mobileTickets: [], loadTickets: [], transactionData: null,
    sourceArtifactSnapshotResult: { storeState: 'read', readError: null, entries: [] },
    regionAssertionRows: [], precedenceFamilies: [FAMILY],
    documentRelationships: [{ source_document_id: SHEET_ID, target_document_id: CONTRACT_ID,
      relationship_type: 'attached_to' }] as DocumentRelationshipRecord[],
    contractUploadGuidance: null, invoiceLineRateLinkRows: [], guardedContractRateRows: guarded,
  } as unknown as ValidatorSourceReads;
}
/** The contract has no rate-row generation of its own (its rates live on the sheet). */
const CONTRACT_PENDING = read(CONTRACT_ID, 'pending_evidence_review', []);
const guardedWith = (sheetRead: GuardedContractRateRowRead | null) => new Map<string, GuardedContractRateRowRead>(
  sheetRead ? [[SHEET_ID, sheetRead], [CONTRACT_ID, CONTRACT_PENDING]] : [[CONTRACT_ID, CONTRACT_PENDING]]);

function run(guarded: ReadonlyMap<string, GuardedContractRateRowRead> | null, withRows = true) {
  const snapshot = deriveValidatorSourceSnapshot(reads(guarded, withRows));
  const { result } = executeProjectValidation(buildValidatorInputFromSourceSnapshot(snapshot));
  // A rule pack that throws is recorded as "<pack>:failed" and its findings vanish;
  // every assertion below would then pass vacuously.
  expect(result.rulesApplied.filter((pack) => pack.endsWith(':failed'))).toEqual([]);
  const ruleFindings = (ruleId: string) => result.findings.filter((finding) => finding.rule_id === ruleId);
  return { lookups: snapshot.baseFactLookups, findings: result.findings, ruleFindings };
}

describe('governedRateScheduleAuthority (projection of the rate-row reader and gate)', () => {
  const at = (sheetRead: GuardedContractRateRowRead | null, priceable = 0, withheld = 0, rateDocumentIds = [CONTRACT_ID, SHEET_ID]) =>
    governedRateScheduleAuthority({ rateDocumentIds, reads: guardedWith(sheetRead),
      priceableItems: Array.from({ length: priceable }, () => ({ source_document_id: SHEET_ID, record_id: ROW_ID })),
      withheldRowCount: withheld });

  it('names each state distinctly; only "missing" is an evidence-qualified absence', () => {
    expect(at(COMPLETE, 1).authority).toBe('governing');
    expect(at(PARTIAL).authority).toBe('verified_incomplete');
    expect(at(REVIEW).authority).toBe('review_required');
    expect(at(read(SHEET_ID, 'complete', []), 0, 1).authority).toBe('review_required');
    for (const status of ['pending', 'stale', 'read_failed', 'inconsistent', 'shadow', 'uninitialized']) {
      expect(at(read(SHEET_ID, status, [])).authority).toBe('unknown');
    }
    // An empty inventory is not evidence of absence (P-A).
    expect(at(read(SHEET_ID, 'pending_evidence_review', [])).authority).toBe('unknown');
    expect(at(null, 0, 0, []).authority).toBe('missing');
  });

  it('references verified pages by document, page and row; human-reviewed items by their assertion', () => {
    const { pages } = governedRateScheduleAuthority({ rateDocumentIds: [SHEET_ID], reads: guardedWith(COMPLETE),
      priceableItems: [{ source_document_id: SHEET_ID, record_id: ROW_ID },
        { source_document_id: SHEET_ID, record_id: 'reviewed-row', human_review: { assertion_id: 'assertion-1',
          source_document_id: SHEET_ID, physical_page_number: 4 } }],
      withheldRowCount: 0 });
    expect(pages).toEqual([
      { documentId: SHEET_ID, page: 2, rowId: ROW_ID, basis: 'verified_rate_row', generationId: `gen-${SHEET_ID}`, assertionId: null },
      { documentId: SHEET_ID, page: 4, rowId: 'reviewed-row', basis: 'human_reviewed', generationId: null, assertionId: 'assertion-1' },
    ]);
    expect(governedRatePagesDisplay(pages)).toBe(`p.2 (${SHEET_ID} / ${ROW_ID}); p.4 (${SHEET_ID} / reviewed-row)`);
  });
});

describe('Validator rate-schedule state through the source snapshot', () => {
  it('legacy (flag off) is unchanged: the blob presence stands and no state is projected', () => {
    const { lookups } = run(null);
    expect(lookups.rateSchedulePresent).toBe(true);
    expect(lookups.rateScheduleAuthority).toBeUndefined();
    expect(lookups.governedRatePages).toBeUndefined();
  });

  it('a complete verified schedule governs: pages are source-qualified, units and count from priceable rows', () => {
    const { lookups, ruleFindings } = run(guardedWith(COMPLETE));
    expect(lookups).toMatchObject({ rateScheduleAuthority: 'governing', rateSchedulePresent: true, rateRowCount: 1,
      rateSchedulePresentFact: null, rateSchedulePagesFact: null, rateUnitsDetected: ['Cubic Yard'],
      rateSchedulePagesDisplay: `p.2 (${SHEET_ID} / ${ROW_ID})` });
    expect(ruleFindings(SCHEDULE_REQUIRED)).toEqual([]);
    expect(ruleFindings('FINANCIAL_RATE_BASED_PAGES_REQUIRED')).toEqual([]);
    // The presence-gated row-count rule runs on the governed priceable count.
    expect(ruleFindings('FINANCIAL_RATE_BASED_ROWS_REQUIRED')).toEqual([expect.objectContaining({ actual: '1' })]);
  });

  it.each([
    ['Post Disaster: verified rows in an incomplete generation', PARTIAL, 'verified_incomplete', 'verified_rows_schedule_incomplete'],
    ['Goodlettsville: rate rows awaiting review', REVIEW, 'review_required', 'rate_rows_review_required'],
  ])('%s: the blob claim does not make it present, and it is never "missing"', (_label, sheetRead, state, actual) => {
    const { lookups, ruleFindings, findings } = run(guardedWith(sheetRead));
    expect(lookups).toMatchObject({ rateScheduleAuthority: state, rateSchedulePresent: null, rateRowCount: null,
      rateSchedulePagesDisplay: null, rateUnitsDetected: [], hasRateScheduleFacts: false });
    const required = ruleFindings(SCHEDULE_REQUIRED);
    expect(required).toHaveLength(1);
    expect(required[0]).toMatchObject({ actual, severity: 'critical' });
    // Presence-gated rules never run on an ungoverned schedule.
    for (const ruleId of ['FINANCIAL_RATE_BASED_ROWS_REQUIRED', 'FINANCIAL_RATE_BASED_PAGES_REQUIRED']) {
      expect(ruleFindings(ruleId)).toEqual([]);
    }
    // The withheld row keeps its own finding.
    expect(findings.some((finding) => finding.rule_id === 'FINANCIAL_AUTHORED_RATE_ROW_UNVERIFIED')).toBe(true);
  });

  it('an unread authority with no known rate row is unknown, not missing', () => {
    const { lookups, ruleFindings } = run(guardedWith(read(SHEET_ID, 'read_failed', [])), false);
    expect(lookups.rateScheduleAuthority).toBe('unknown');
    expect(ruleFindings(SCHEDULE_REQUIRED)[0]).toMatchObject({ actual: 'rate_authority_unknown' });
  });
});
