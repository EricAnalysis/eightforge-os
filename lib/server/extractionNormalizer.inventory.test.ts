import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { deriveExtractionFactCandidates } from './extractionNormalizer';

type Case = { name: string; payload: unknown; paths: string[][] };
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
});
