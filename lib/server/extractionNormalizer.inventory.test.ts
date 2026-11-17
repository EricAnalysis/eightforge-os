import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { deriveA2FactCandidates, deriveExtractionFactCandidates, isIsoCalendarDate } from './extractionNormalizer';

type Case = { name: string; payload: unknown; paths: string[][]; a2_paths?: string[][] };
const cases = JSON.parse(readFileSync(fileURLToPath(new URL('../../scripts/fixtures/a2-inventory-parity.json', import.meta.url)), 'utf8')) as Case[];
const sorted = (paths: string[][]) => paths.map((path) => JSON.stringify(path)).sort();

describe('A2 candidate inventory parity fixture', () => {
  it.each(cases)('$name', ({ payload, paths }) => {
    const actual = deriveExtractionFactCandidates({
      documentId: 'document',
      organizationId: 'organization',
      payload: payload as Parameters<typeof deriveExtractionFactCandidates>[0]['payload'],
    }).map((candidate) => candidate.sourcePath);
    expect(sorted(actual)).toEqual(sorted(paths));
  });

  // The SQL a2_expected_paths parity script asserts a2_paths ?? paths.
  it.each(cases)('A2 inventory (P-D diagnostics excluded): $name', ({ payload, paths, a2_paths: a2Paths }) => {
    const actual = deriveA2FactCandidates({
      documentId: 'document',
      organizationId: 'organization',
      payload: payload as Parameters<typeof deriveA2FactCandidates>[0]['payload'],
    }).map((candidate) => candidate.sourcePath);
    expect(sorted(actual)).toEqual(sorted(a2Paths ?? paths));
  });
});

describe('P-3 date classification', () => {
  const typeOf = (value: string) => deriveExtractionFactCandidates({
    documentId: 'document', organizationId: 'organization',
    payload: { fields: { typed_fields: { v: value } } },
  })[0].fact;
  it.each([
    ['2024-01-15', 'date', '2024-01-15'],
    ['2024-02-29', 'date', '2024-02-29'],
    ['2024-01-15 to 2024-02-15', 'text', '2024-01-15 to 2024-02-15'],
    ['2024-02-30', 'text', '2024-02-30'],
    ['2023-02-29', 'text', '2023-02-29'],
    ['2024-13-45', 'text', '2024-13-45'],
    ['2024-01-15T10:00:00Z', 'text', '2024-01-15T10:00:00Z'],
    ['0000-01-01', 'text', '0000-01-01'],
  ])('%s is %s and keeps its exact value', (input, type, value) => {
    const fact = typeOf(input);
    expect(fact.field_type).toBe(type);
    const out = fact.value instanceof Date ? fact.value.toISOString().slice(0, 10) : fact.value;
    expect(out).toBe(value);
  });
  it('rejects non-calendar shapes', () => {
    expect(['2024-1-5', ' 2024-01-15', '20240115', '9999-12-31'].map(isIsoCalendarDate))
      .toEqual([false, false, false, true]);
  });
});
