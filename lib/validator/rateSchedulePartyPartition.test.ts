import { describe, expect, it } from 'vitest';

import {
  indexRateScheduleItemsByCanonicalKeys,
  matchRateScheduleItemForInvoiceLine,
} from '@/lib/validator/billingKeys';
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
    expect(run('Acme Debris Removal Inc', 'Acme Debris Removal Services Inc')).toBe(1);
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

