import { describe, expect, it } from 'vitest';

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
});
