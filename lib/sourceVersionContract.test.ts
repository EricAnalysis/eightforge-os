import { describe, expect, it } from 'vitest';
import {
  canonicalAuthorityVersion,
  classifySourceOutputGeneration,
  parseSourceVersionIdentity,
  sameSourceVersion,
  type SourceOutputGeneration,
} from './sourceVersionContract';

const blob = {
  organizationId: 'org-1', documentId: 'doc-1', sourceFamily: 'blob_extraction',
  sourceIdentity: 'extraction-a', sourceExtractionId: 'extraction-a', authorityVersion: '3',
} as const;
const complete: SourceOutputGeneration = {
  generationId: 'generation-a', source: blob, owner: 'normalization',
  status: 'complete', outputDigestSha256: 'a'.repeat(64), createdAt: '2026-11-10T00:00:00Z',
};

describe('source version contract', () => {
  it('retains a lossless A1 version and rejects unsafe or noncanonical versions', () => {
    expect(canonicalAuthorityVersion('9007199254740993')).toBe('9007199254740993');
    expect(canonicalAuthorityVersion(0)).toBe('0');
    for (const value of ['03', '-1', 1.5, Number.MAX_SAFE_INTEGER + 1, null]) {
      expect(canonicalAuthorityVersion(value)).toBeNull();
    }
  });

  it('binds blob source identity to the extraction and A1 version', () => {
    expect(parseSourceVersionIdentity(blob)).toEqual(blob);
    expect(parseSourceVersionIdentity({ ...blob, sourceIdentity: 'extraction-b' })).toBeNull();
    expect(parseSourceVersionIdentity({ ...blob, authorityVersion: null })).toBeNull();
    expect(sameSourceVersion(blob, { ...blob, authorityVersion: '4' })).toBe(false);
    expect(sameSourceVersion(blob, { ...blob, organizationId: 'org-2' })).toBe(false);
  });

  it('preserves an explicit non-blob identity without claiming A1 authority', () => {
    const spreadsheet = {
      organizationId: 'org-1', documentId: 'doc-1', sourceFamily: 'spreadsheet',
      sourceIdentity: 'artifact-1:revision-2', sourceExtractionId: null, authorityVersion: null,
    };
    expect(parseSourceVersionIdentity(spreadsheet)).toEqual(spreadsheet);
    expect(parseSourceVersionIdentity({ ...spreadsheet, authorityVersion: '1' })).toBeNull();
    expect(parseSourceVersionIdentity({ ...spreadsheet, sourceIdentity: '' })).toBeNull();
  });

  it('distinguishes current completion, failed attempt, stale history, pending and legacy output', () => {
    const input = { currentSource: blob, owner: 'normalization', legacyOutputPresent: false };
    expect(classifySourceOutputGeneration({ ...input, generations: [complete] }).status).toBe('complete');
    expect(classifySourceOutputGeneration({ ...input, generations: [{ ...complete, status: 'failed' }] }).status).toBe('failed');
    expect(classifySourceOutputGeneration({ ...input, currentSource: { ...blob, authorityVersion: '4' }, generations: [complete] }).status).toBe('stale');
    expect(classifySourceOutputGeneration({ ...input, generations: [] }).status).toBe('pending');
    expect(classifySourceOutputGeneration({ ...input, legacyOutputPresent: true, generations: [] }).status).toBe('legacy_unverified');
  });

  it('a later failure at the same version does not leave a prior success current', () => {
    const failed: SourceOutputGeneration = {
      ...complete, generationId: 'generation-b', status: 'failed', createdAt: '2026-11-10T01:00:00Z',
    };
    expect(classifySourceOutputGeneration({
      currentSource: blob, owner: 'normalization', legacyOutputPresent: false,
      generations: [complete, failed],
    }).status).toBe('failed');
  });
});
