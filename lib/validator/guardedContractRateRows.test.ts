import { describe, expect, it } from 'vitest';
import type { ContractRateScheduleRow } from '@/lib/contracts/types';
import type { DocumentRelationshipRecord, ResolvedDocumentPrecedenceFamily } from '@/lib/documentPrecedence';
import { buildContractPricingExecution, buildDocumentIdsByFamily } from '@/lib/validator/projectValidator';
import { runAuthoredRateRowQuarantineRules } from '@/lib/validator/rulePacks/authoredRateRowQuarantine';
import type {
  ProjectValidatorInput,
  ValidatorDocumentRow,
  ValidatorFactRecord,
  ValidatorLegacyExtractionRow,
  ValidatorSourceArtifactSnapshotEntry,
} from '@/lib/validator/shared';
import { governContractRateRows, type GuardedContractRateRowRead } from './guardedContractRateRows';

const CONTRACT_ID = 'contract-doc';
const SHEET_A = 'aaaa-price-sheet';
const SHEET_B = 'bbbb-price-sheet';
const ROW_ID = 'structural_table:pdf:table:p2:t3:r1';

/** The Goodlettsville row shape (anchored, categorised) the assembler emits. */
function rateRow(overrides: Record<string, unknown> = {}): ContractRateScheduleRow {
  return {
    row_id: ROW_ID,
    description: 'Vegetative Collect, Remove & Haul from Unincorporated Neighborhood ROW to DMS 0 to 15 Miles',
    unit: 'Cubic Yard', rate: 27, category: 'Vegetative Collect, Remove & Haul',
    source_category: 'Vegetative Collect, Remove & Haul', canonical_category: 'vegetative', category_confidence: 0.92,
    page: 2, source_anchor_ids: ['anchor:p2:t3:r1'],
    rate_raw: 'Vegetative Collect, Remove & Haul | from Unincorporated Neighborhood ROW to DMS 0 to 15 Miles | Cubic Yard | $27.00',
    material_type: 'Vegetative Collect, Remove & Haul', unit_type: 'Cubic Yard', rate_amount: 27,
    ...overrides,
  } as unknown as ContractRateScheduleRow;
}

function verified(documentId: string, row: ContractRateScheduleRow, status = 'complete'): GuardedContractRateRowRead {
  return { documentId, status, publicationId: `pub-${documentId}`, generationId: `gen-${documentId}`, rows: [{
    ordinal: 0, verdict: 'verified', reason: null, withheld: null,
    fact: { status: 'priced', row_id: row.row_id, description: row.description, unit: row.unit, rate: row.rate, page: row.page },
  }] };
}

function reviewRequired(documentId: string): GuardedContractRateRowRead {
  return { documentId, status: 'pending_evidence_review', publicationId: `pub-${documentId}`, generationId: `gen-${documentId}`,
    rows: [{ ordinal: 0, verdict: 'unsupported', reason: 'rate_review_required', fact: null,
      withheld: { status: 'unbound', row_id: ROW_ID, rate: null, candidate_rate: 27, rate_status: 'review_required' } }] };
}

describe('guarded contract rate-row gate', () => {
  it('serves only a row the current generation verified with the same values', () => {
    const row = rateRow();
    expect(governContractRateRows(SHEET_A, [row], verified(SHEET_A, row))).toEqual({ rows: [row], withheld: [] });
    const changed = governContractRateRows(SHEET_A, [rateRow({ rate: 28 })], verified(SHEET_A, row));
    expect(changed.rows).toEqual([]);
    expect(changed.withheld.map((entry) => entry.reason)).toEqual(['rate_row_differs_from_verified_fact']);
  });

  it('withholds a review-required scanned row with its reason and candidate, never a rate', () => {
    const result = governContractRateRows(SHEET_A, [rateRow()], reviewRequired(SHEET_A));
    expect(result.rows).toEqual([]);
    expect(result.withheld).toEqual([expect.objectContaining({
      documentId: SHEET_A, rowId: ROW_ID, reason: 'rate_review_required', status: 'pending_evidence_review', candidateRate: 27,
    })]);
  });

  it('fails closed on a nonserving, unread or unbound document', () => {
    const row = rateRow();
    const reasons = (read: GuardedContractRateRowRead | undefined) =>
      governContractRateRows(SHEET_A, [row], read).withheld.map((entry) => entry.reason);
    expect(reasons(undefined)).toEqual(['rate_authority_not_loaded']);
    expect(reasons({ ...verified(SHEET_A, row), status: 'stale' })).toEqual(['rate_authority_stale']);
    expect(reasons({ ...verified(SHEET_A, row), rows: [] })).toEqual(['rate_row_not_in_bound_generation']);
    // P-C: a partial generation is never pricing authority, even for its verified rows.
    expect(reasons(verified(SHEET_A, row, 'evidence_qualified_partial'))).toEqual(['rate_authority_evidence_qualified_partial']);
  });
});

// ── Through the Validator's single pricing chokepoint ─────────────────────────
function sheet(id: string): ValidatorDocumentRow {
  return { id, project_id: 'project-1', title: 'Goodlettsville price sheet', name: 'price-sheet.pdf',
    document_type: 'price_sheet', created_at: '2026-06-16T00:00:00.000Z',
    intelligence_trace: { classification: { family: 'pricing' }, contract_analysis: { rate_schedule_rows: [rateRow()] } },
  } as unknown as ValidatorDocumentRow;
}
function contract(): ValidatorDocumentRow {
  return { id: CONTRACT_ID, project_id: 'project-1', title: 'Base contract', name: 'contract.pdf', document_type: 'contract',
    created_at: '2026-05-01T00:00:00.000Z',
    intelligence_trace: { classification: { family: 'contract' }, contract_analysis: { rate_schedule_rows: [] } },
  } as unknown as ValidatorDocumentRow;
}
function attached(id: string): DocumentRelationshipRecord {
  return { source_document_id: id, target_document_id: CONTRACT_ID, relationship_type: 'attached_to' } as DocumentRelationshipRecord;
}
function family(ids: readonly string[]): ResolvedDocumentPrecedenceFamily {
  return { family: 'contract', label: 'Contract', governing_document_id: CONTRACT_ID, governing_reason: null,
    governing_reason_detail: null, has_operator_override: false, considered_document_ids: [...ids],
    documents: ids.map((id) => ({ id, resolved_subtype: id === CONTRACT_ID ? 'base_contract' : 'pricing_schedule',
      document_type: id === CONTRACT_ID ? 'contract' : 'price sheet', authority_status: null, effective_date: null })),
  } as unknown as ResolvedDocumentPrecedenceFamily;
}
function artifact(documentId: string, sha: string): ValidatorSourceArtifactSnapshotEntry {
  return { documentId, documentType: 'price_sheet', documentRole: null, storagePath: `documents/${documentId}.pdf`,
    sourceArtifactId: `artifact-${documentId}`, sourceSha256: sha, storageObjectVersion: `version-${documentId}`,
    mediaTypeSniffed: 'application/pdf', byteLength: 100, artifactCreatedAt: '2026-08-11T00:00:00.000Z',
    exactSourceIdentity: `artifact-${documentId}:${sha}:version-${documentId}` };
}
function execute(sheets: readonly string[], guarded: ReadonlyMap<string, GuardedContractRateRowRead> | null, sha?: string) {
  const documents = [contract(), ...sheets.map(sheet)];
  const relationships = sheets.map(attached);
  const families = [family([CONTRACT_ID, ...sheets])];
  const { truthCategoryDocumentIds } = buildDocumentIdsByFamily(documents, families, relationships);
  return buildContractPricingExecution({
    documents, factsByDocumentId: new Map<string, ValidatorFactRecord[]>(),
    legacyRowsByDocumentId: new Map<string, ValidatorLegacyExtractionRow>(), truthCategoryDocumentIds,
    precedenceFamilies: families, documentRelationships: relationships, excludedValidationDocumentIds: new Set<string>(),
    sourceIdentityStoreState: 'read', sourceIdentityReadError: null,
    sourceArtifactSnapshot: sha ? sheets.map((id) => artifact(id, sha)) : undefined,
    guardedContractRateRows: guarded,
  });
}

describe('guarded rate rows in Validator pricing', () => {
  it('is inert when guarded serving is off', () => {
    const execution = execute([SHEET_A], null);
    expect(execution.assembly.selectedRows).toHaveLength(1);
    expect(execution.guardedRateRowWithheld).toEqual([]);
  });

  it('prices a verified row and withholds a review-required one as an unverified-rate finding', () => {
    expect(execute([SHEET_A], new Map([[SHEET_A, verified(SHEET_A, rateRow())]])).assembly.selectedRows).toHaveLength(1);

    const withheld = execute([SHEET_A], new Map([[SHEET_A, reviewRequired(SHEET_A)]]));
    expect(withheld.assembly.selectedRows).toEqual([]);
    expect(withheld.guardedRateRowWithheld.map((entry) => [entry.documentId, entry.reason, entry.candidateRate]))
      .toEqual([[SHEET_A, 'rate_review_required', 27]]);
    const findings = runAuthoredRateRowQuarantineRules({
      project: { id: 'project-1' }, factLookups: { rateScheduleItems: [] },
      guardedRateRowWithheld: withheld.guardedRateRowWithheld,
    } as unknown as ProjectValidatorInput);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ rule_id: 'FINANCIAL_AUTHORED_RATE_ROW_UNVERIFIED', severity: 'critical',
      subject_id: `${SHEET_A}:${ROW_ID}` });
  });

  it('never double-counts a byte-identical re-upload, priced or withheld', () => {
    const sha = 'a'.repeat(64);
    const priced = execute([SHEET_A, SHEET_B], new Map([[SHEET_A, verified(SHEET_A, rateRow())],
      [SHEET_B, verified(SHEET_B, rateRow())]]), sha);
    expect(priced.assembly.selectedRows).toHaveLength(1);
    expect(priced.guardedRateRowWithheld).toEqual([]);

    // One upload verified, its twin still pending: priced once, nothing flagged.
    const mixed = execute([SHEET_A, SHEET_B], new Map([[SHEET_A, verified(SHEET_A, rateRow())],
      [SHEET_B, reviewRequired(SHEET_B)]]), sha);
    expect(mixed.assembly.selectedRows).toHaveLength(1);
    expect(mixed.guardedRateRowWithheld).toEqual([]);

    // Both scanned (Goodlettsville uploaded twice): one finding per physical row.
    const scanned = execute([SHEET_A, SHEET_B], new Map([[SHEET_A, reviewRequired(SHEET_A)],
      [SHEET_B, reviewRequired(SHEET_B)]]), sha);
    expect(scanned.assembly.selectedRows).toEqual([]);
    expect(scanned.guardedRateRowWithheld.map((entry) => [entry.documentId, entry.aliasDocumentIds]))
      .toEqual([[SHEET_A, [SHEET_B]]]);
  });
});
