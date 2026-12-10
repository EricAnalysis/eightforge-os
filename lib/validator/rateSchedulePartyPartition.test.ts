import { describe, expect, it } from 'vitest';

import {
  indexRateScheduleItemsByCanonicalKeys,
  matchRateScheduleItemForInvoiceLine,
} from '@/lib/validator/billingKeys';
import {
  buildComparisonSourceSnapshot,
  CONTRACT_DOCUMENT_ID,
  INVOICE_DOCUMENT_ID,
  pricingAssemblyRow,
  RATE_EXHIBIT_DOCUMENT_ID,
  rateItem,
} from '@/lib/canonical/comparison/__fixtures__/authorityComparisonFixtures';
import { buildValidatorInputFromSourceSnapshot } from '@/lib/validator/projectValidator';
import { evaluateCrossDocumentRateVerification } from '@/lib/validator/rulePacks/crossDocumentRateVerification';
import { adaptProjectTruthPublicationSource } from '@/lib/canonical/publication/projectTruthShadowAdapter';
import { sourceFromInput } from '@/lib/canonical/publication/publishProjectTruthShadow';
import { partitionRateScheduleItemsByParty } from '@/lib/validator/rateSchedulePartyPartition';
import type { RateScheduleItem, ValidatorFactRecord } from '@/lib/validator/shared';

// V1-11 / R-25: rates from competing parties' documents price only the project contractor.

function item(documentId: string, recordId: string): RateScheduleItem {
  return { source_document_id: documentId, record_id: recordId, rate_code: null, unit_type: 'CY', rate_amount: 10,
    material_type: null, description: 'Vegetative debris', raw_value: null };
}

function contractor(documentId: string, value: string, extra: Partial<ValidatorFactRecord> = {}): ValidatorFactRecord {
  return { id: `${documentId}:contractor`, document_id: documentId, key: 'contractor_name', value,
    source: 'normalized_row' as ValidatorFactRecord['source'], field_type: 'text', evidence: [], ...extra };
}

function facts(entries: ValidatorFactRecord[]): Map<string, ValidatorFactRecord[]> {
  const map = new Map<string, ValidatorFactRecord[]>();
  for (const entry of entries) map.set(entry.document_id, [...(map.get(entry.document_id) ?? []), entry]);
  return map;
}

const ITEMS = [item('sheet-a', 'a1'), item('sheet-a', 'a2'), item('sheet-b', 'b1'), item('sheet-c', 'c1')];

describe('rate schedule party partition (V1-11)', () => {
  it('keeps every row when all rate documents name the same party', () => {
    const result = partitionRateScheduleItemsByParty({
      items: ITEMS.slice(0, 3),
      factsByDocumentId: facts([contractor('contract', 'Acme Debris LLC'), contractor('sheet-a', 'ACME DEBRIS'),
        contractor('sheet-b', 'Acme Debris, LLC')]),
      contractDocumentIds: ['contract'],
    });
    expect(result.items).toHaveLength(3);
    expect(result.withheld).toEqual([]);
  });

  it('keeps every row when no rate document names a party (no partition exists)', () => {
    const result = partitionRateScheduleItemsByParty({ items: ITEMS, factsByDocumentId: facts([]), contractDocumentIds: [] });
    expect(result.items).toHaveLength(4);
    expect(result.withheld).toEqual([]);
  });

  it('prices only the project contractor\'s sheet and reports the other bidder and the unattributed sheet', () => {
    const result = partitionRateScheduleItemsByParty({
      items: ITEMS,
      factsByDocumentId: facts([contractor('contract', 'Acme Debris LLC'), contractor('sheet-a', 'Acme Debris LLC'),
        contractor('sheet-b', 'Bayou Recovery Inc')]),
      contractDocumentIds: ['contract'],
    });
    expect(result.items.map((row) => row.record_id)).toEqual(['a1', 'a2']);
    expect(result.withheld).toEqual([
      { documentId: 'sheet-b', reason: 'other_party', documentContractor: 'Bayou Recovery Inc',
        projectContractor: 'Acme Debris LLC', withheldRowIds: ['b1'] },
      { documentId: 'sheet-c', reason: 'party_unattributed', documentContractor: null,
        projectContractor: 'Acme Debris LLC', withheldRowIds: ['c1'] },
    ]);
  });

  it('withholds all competing rows when the project contractor is not established', () => {
    const result = partitionRateScheduleItemsByParty({
      items: ITEMS.slice(0, 3),
      factsByDocumentId: facts([contractor('sheet-a', 'Acme Debris LLC'), contractor('sheet-b', 'Bayou Recovery Inc'),
        contractor('contract', 'Acme Debris LLC', { extractionConflict: {} as never })]),
      contractDocumentIds: ['contract'],
    });
    expect(result.items).toEqual([]);
    expect(result.withheld.map((entry) => entry.reason)).toEqual(['project_contractor_unknown', 'project_contractor_unknown']);
  });

  it('follows an operator correction: the current contractor fact decides', () => {
    const corrected = partitionRateScheduleItemsByParty({
      items: ITEMS.slice(0, 3),
      factsByDocumentId: facts([contractor('contract', 'Bayou Recovery Inc'), contractor('sheet-a', 'Acme Debris LLC'),
        contractor('sheet-b', 'Bayou Recovery Inc')]),
      contractDocumentIds: ['contract'],
    });
    expect(corrected.items.map((row) => row.record_id)).toEqual(['b1']);
  });

  // FRI acceptance (2026-12-06): Codex relational controls.
  const awarded = () => facts([contractor('base', 'Awarded Hauling Inc'), contractor('awarded', 'Awarded Hauling Inc'),
    contractor('other-bidder', 'Other Bidder Inc')]);
  const split = (documentIds: string[]) => {
    const result = partitionRateScheduleItemsByParty({
      items: documentIds.map((documentId) => item(documentId, `rate-${documentId}`)),
      factsByDocumentId: awarded(),
      contractDocumentIds: ['base'],
    });
    return { used: result.items.map((row) => row.source_document_id),
      withheld: result.withheld.map((entry) => [entry.documentId, entry.reason]) };
  };

  it('withholds a lone rate document from another party', () => {
    expect(split(['other-bidder'])).toEqual({ used: [], withheld: [['other-bidder', 'other_party']] });
  });

  it('withholds an unattributed sheet beside the sole named bidder', () => {
    expect(split(['awarded', 'blank'])).toEqual({ used: ['awarded'], withheld: [['blank', 'party_unattributed']] });
  });

  it('withholds several unattributed sheets outside the governing contract', () => {
    expect(split(['blank-1', 'blank-2']).used).toEqual([]);
  });

  it("keeps the governing contract's own rows and a lone unattributed sheet when no other party is in play", () => {
    expect(split(['base'])).toEqual({ used: ['base'], withheld: [] });
    expect(split(['blank'])).toEqual({ used: ['blank'], withheld: [] });
  });
});

// Recovery onto main: the same-party rule rides on the Validator's own
// vendor-name normalization, and a withheld bidder row never reaches matching.
describe('party partition on main', () => {
  const run = (projectName: string, sheetName: string) => partitionRateScheduleItemsByParty({
    items: [item('sheet', 's1')],
    factsByDocumentId: facts([contractor('contract', projectName), contractor('sheet', sheetName)]),
    contractDocumentIds: ['contract'],
  }).items.length;

  it('treats case, punctuation, a leading "The" and entity suffixes as the same party', () => {
    expect(run('Acme Debris LLC', 'THE ACME DEBRIS, L.L.C.')).toBe(1);
    expect(run('Acme Debris Removal Inc', 'Acme Debris Removal Services Inc')).toBe(0);
  });

  it('does not treat a one-word prefix or a different company as the same party', () => {
    expect(run('Acme Debris LLC', 'Acme Recovery LLC')).toBe(0);
    expect(run('Acme LLC', 'Acme Debris LLC')).toBe(0);
  });

  it('a competing bidder row cannot price the line, even when the billed rate equals it', () => {
    const awarded = { ...item('awarded', 'awarded-row'), rate_code: 'D01', rate_amount: 27 };
    const bidder = { ...item('bidder', 'bidder-row'), rate_code: 'D01', rate_amount: 31 };
    const partition = partitionRateScheduleItemsByParty({
      items: [awarded, bidder],
      factsByDocumentId: facts([contractor('contract', 'Acme Debris LLC'), contractor('awarded', 'Acme Debris LLC'),
        contractor('bidder', 'Bayou Recovery Inc')]),
      contractDocumentIds: ['contract'],
    });
    const result = matchRateScheduleItemForInvoiceLine(
      { rate_code: 'D01', description: 'Vegetative debris', unit_type: 'CY', unit_price: 31 },
      indexRateScheduleItemsByCanonicalKeys(partition.items),
    );
    expect(result.match?.record_id).toBe('awarded-row');
    expect(result.match?.rate_amount).toBe(27);
    expect(partition.withheld.map((entry) => [entry.documentId, entry.reason])).toEqual([['bidder', 'other_party']]);
  });
});


describe('governing pricing in the shared Validator input', () => {
  it.each(['legacy', 'canonical'] as const)('withholds a same-party wrong-instrument rate in %s authority', (authorityMode) => {
    const projectId = 'contract-scope';
    const description = 'HAUL 0-15 MILES';
    const authored = { rowId: 'haul', description, unit: 'CY', category: 'Vegetative Collect, Remove & Haul' };
    const snapshot = buildComparisonSourceSnapshot({
      projectId,
      legacyRateScheduleItems: [
        { ...rateItem({ ...authored, recordId: 'base-haul', rateCode: null, rate: 12.5 }), canonical_category: 'vegetative_removal' },
        rateItem({ ...authored, recordId: 'wrong-instrument-haul', documentId: RATE_EXHIBIT_DOCUMENT_ID, rateCode: null, rate: 30 }),
      ],
      assembledContractPricingRows: [
        pricingAssemblyRow({ ...authored, rowId: 'base-haul', rate: 12.5 }),
        { ...pricingAssemblyRow({ ...authored, rowId: 'wrong-instrument-haul', rate: 30 }), sourceDocumentId: RATE_EXHIBIT_DOCUMENT_ID },
      ],
      // The schedule's asserted link is to a different instrument, not to this contract.
      documentRelationships: [{
        source_document_id: RATE_EXHIBIT_DOCUMENT_ID,
        target_document_id: 'other-contract',
        relationship_type: 'attached_to',
      }],
    });
    const input = buildValidatorInputFromSourceSnapshot({
      ...snapshot,
      factsByDocumentId: facts([
        contractor(CONTRACT_DOCUMENT_ID, 'Awarded Hauling LLC'),
        contractor(RATE_EXHIBIT_DOCUMENT_ID, 'Awarded Hauling LLC'),
      ]),
      invoiceLines: [{
        ...snapshot.invoiceLines[0], source_document_id: INVOICE_DOCUMENT_ID,
        unit_price: 30, material: 'Vegetative',
      }],
    }, { authorityMode });
    expect(input.assembledContractPricingRows).toHaveLength(2);
    expect(input.factLookups.rateScheduleItems.map((row) => row.source_document_id)).toEqual([CONTRACT_DOCUMENT_ID]);
    expect(input.rateSchedulePartyWithheld).toEqual([expect.objectContaining({
      documentId: RATE_EXHIBIT_DOCUMENT_ID, reason: 'contract_applicability_unproven',
    })]);
    expect(input.invoiceLineToRateMap.values().next().value?.rate_amount).toBe(12.5);
    const verification = evaluateCrossDocumentRateVerification(input).summary.validation_units[0];
    expect(verification?.contract_rate).toBe(12.5);
    expect(verification?.comparison_status).not.toBe('match');

    const publication = adaptProjectTruthPublicationSource(sourceFromInput({
      projectId: input.project.id,
      runId: 'run-party-pub',
      triggerSource: 'manual',
      inputsSnapshotHash: 'hash-party-pub',
      validatorInput: input,
      effectiveResult: { status: 'VALIDATED', blocked_reasons: [], findings: [], rulesApplied: [], summary: {} } as never,
      persistedFindings: [],
    }));
    expect(publication.inputCounts.assembledPricingRows).toBe(2);
    expect(publication.outputCounts.pricingRows).toBe(1);
  });

  it('withholds a competing bidder attached schedule in canonical mode even when legacy rate items are empty', () => {
    const projectId = 'canonical-bidder-only-assembled';
    const authored = { rowId: 'haul', description: 'HAUL 0-15 MILES', unit: 'CY', category: 'Vegetative Collect, Remove & Haul' };
    const snapshot = buildComparisonSourceSnapshot({
      projectId,
      legacyRateScheduleItems: [],
      assembledContractPricingRows: [
        { ...pricingAssemblyRow({ ...authored, rowId: 'awarded-haul', rate: 12.5 }), id: 'awarded-haul' },
        { ...pricingAssemblyRow({ ...authored, rowId: 'bidder-haul', rate: 8.25 }), id: 'bidder-haul', sourceDocumentId: RATE_EXHIBIT_DOCUMENT_ID },
      ],
      documentRelationships: [{
        source_document_id: RATE_EXHIBIT_DOCUMENT_ID,
        target_document_id: CONTRACT_DOCUMENT_ID,
        relationship_type: 'attached_to',
      }],
    });
    const input = buildValidatorInputFromSourceSnapshot({
      ...snapshot,
      factsByDocumentId: facts([
        contractor(CONTRACT_DOCUMENT_ID, 'Awarded Hauling LLC'),
        contractor(RATE_EXHIBIT_DOCUMENT_ID, 'Competing Bidder Inc'),
      ]),
    }, { authorityMode: 'canonical' });
    expect(input.factLookups.rateScheduleItems.map((row) => row.rate_amount)).toEqual([12.5]);
    expect(input.rateSchedulePartyWithheld).toEqual([expect.objectContaining({
      documentId: RATE_EXHIBIT_DOCUMENT_ID,
      reason: 'other_party',
      withheldRowIds: ['bidder-haul'],
    })]);
  });

  it('holds a canonical manual link when an attached rate sheet is reprocessed at the same price while the governing contract is unchanged', () => {
    const projectId = 'canonical-attached-sheet-freshness';
    const authored = { rowId: 'haul', description: 'HAUL 0-15 MILES', unit: 'CY', category: 'Vegetative Collect, Remove & Haul' };
    const baseSnapshot = buildComparisonSourceSnapshot({
      projectId,
      legacyRateScheduleItems: [
        rateItem({ ...authored, recordId: 'sheet-haul', documentId: RATE_EXHIBIT_DOCUMENT_ID, rateCode: null, rate: 14.5 }),
      ],
      assembledContractPricingRows: [
        {
          ...pricingAssemblyRow({ ...authored, rowId: 'sheet-haul', rate: 14.5 }),
          id: 'sheet-haul',
          sourceDocumentId: RATE_EXHIBIT_DOCUMENT_ID,
          authoredValueCorrection: false,
        },
      ],
      documentRelationships: [{
        source_document_id: RATE_EXHIBIT_DOCUMENT_ID,
        target_document_id: CONTRACT_DOCUMENT_ID,
        relationship_type: 'attached_to',
      }],
    });
    const allDocuments = baseSnapshot.documents.map((doc) => (
      doc.id === RATE_EXHIBIT_DOCUMENT_ID
        ? { ...doc, processed_at: '2026-06-20T00:00:00.000Z' }
        : { ...doc, processed_at: '2026-06-01T00:00:00.000Z' }
    ));
    const sourceArtifactSnapshot = baseSnapshot.sourceArtifactSnapshot.map((entry) => ({
      ...entry,
      artifactCreatedAt: entry.documentId === RATE_EXHIBIT_DOCUMENT_ID
        ? '2026-06-20T00:00:00.000Z'
        : '2026-06-01T00:00:00.000Z',
    }));
    const firstPass = buildValidatorInputFromSourceSnapshot({
      ...baseSnapshot,
      documents: allDocuments,
      sourceArtifactSnapshot,
      sourceIdentityStoreState: 'read',
      factsByDocumentId: facts([
        contractor(CONTRACT_DOCUMENT_ID, 'Awarded Hauling LLC'),
        contractor(RATE_EXHIBIT_DOCUMENT_ID, 'Awarded Hauling LLC'),
      ]),
    }, { authorityMode: 'canonical' });
    const canonicalSheetItem = firstPass.factLookups.rateScheduleItems[0]!;
    expect(canonicalSheetItem.source_document_id).toBe(CONTRACT_DOCUMENT_ID);
    expect(canonicalSheetItem.physical_source_document_id).toBe(RATE_EXHIBIT_DOCUMENT_ID);

    const lineId = String((baseSnapshot.invoiceLines[0] as Record<string, unknown>).id ?? 'invoice-line-1');
    const withStaleLink = buildValidatorInputFromSourceSnapshot({
      ...baseSnapshot,
      documents: allDocuments,
      sourceArtifactSnapshot,
      sourceIdentityStoreState: 'read',
      factsByDocumentId: facts([
        contractor(CONTRACT_DOCUMENT_ID, 'Awarded Hauling LLC'),
        contractor(RATE_EXHIBIT_DOCUMENT_ID, 'Awarded Hauling LLC'),
      ]),
      invoiceLineRateLinkRows: [{
        id: 'link-canonical-sheet',
        organization_id: baseSnapshot.project.organization_id,
        project_id: projectId,
        invoice_document_id: INVOICE_DOCUMENT_ID,
        invoice_line_subject_id: lineId,
        contract_document_id: CONTRACT_DOCUMENT_ID,
        contract_rate_row_id: canonicalSheetItem.record_id,
        rate_row_description: canonicalSheetItem.description,
        rate_row_unit_type: canonicalSheetItem.unit_type,
        rate_row_rate_amount: canonicalSheetItem.rate_amount,
        reason: 'Linked before rate sheet reprocessing.',
        created_at: '2026-06-15T00:00:00.000Z',
        is_active: true,
        superseded_by: null,
      }],
    }, { authorityMode: 'canonical' });

    expect(withStaleLink.manualRateLinkOverrides?.size ?? 0).toBe(0);
    expect(withStaleLink.manualRateLinksHeld).toEqual([
      expect.objectContaining({ linkId: 'link-canonical-sheet', reason: 'source_changed' }),
    ]);
  });
});
