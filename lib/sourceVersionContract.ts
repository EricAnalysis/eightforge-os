/** Identity of the evidence that produced one owner-scoped output generation. */
export type SourceVersionIdentity = Readonly<{
  organizationId: string;
  documentId: string;
  sourceFamily: string;
  sourceIdentity: string;
  sourceExtractionId: string | null;
  /** A1's lossless decimal version is applicable only to blob extractions. */
  authorityVersion: string | null;
}>;

export type SourceOutputGeneration = Readonly<{
  generationId: string;
  source: SourceVersionIdentity;
  owner: string;
  status: 'complete' | 'failed';
  outputDigestSha256: string;
  createdAt: string;
}>;

export type SourceOutputReadState =
  | 'complete'
  | 'pending'
  | 'failed'
  | 'stale'
  | 'legacy_unverified';

export type SourceOutputRead = Readonly<{
  status: SourceOutputReadState;
  currentSource: SourceVersionIdentity;
  generation: SourceOutputGeneration | null;
}>;

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value === value.trim();
}

/** PostgreSQL bigint values must never be rounded through an unsafe JS number. */
export function canonicalAuthorityVersion(value: unknown): string | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
  }
  return typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) ? value : null;
}

/** Non-blob source families retain their own source identity, never an A1 version. */
export function parseSourceVersionIdentity(value: unknown): SourceVersionIdentity | null {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (!nonempty(row.organizationId) || !nonempty(row.documentId)
    || !nonempty(row.sourceFamily) || !nonempty(row.sourceIdentity)) return null;

  if (row.sourceFamily === 'blob_extraction') {
    const version = canonicalAuthorityVersion(row.authorityVersion);
    if (!nonempty(row.sourceExtractionId) || row.sourceIdentity !== row.sourceExtractionId
      || version === null) return null;
    return {
      organizationId: row.organizationId,
      documentId: row.documentId,
      sourceFamily: 'blob_extraction',
      sourceIdentity: row.sourceIdentity,
      sourceExtractionId: row.sourceExtractionId,
      authorityVersion: version,
    };
  }

  if (row.sourceExtractionId !== null || row.authorityVersion !== null) return null;
  return {
    organizationId: row.organizationId,
    documentId: row.documentId,
    sourceFamily: row.sourceFamily,
    sourceIdentity: row.sourceIdentity,
    sourceExtractionId: null,
    authorityVersion: null,
  };
}

export function sameSourceVersion(left: SourceVersionIdentity, right: SourceVersionIdentity): boolean {
  return left.organizationId === right.organizationId
    && left.documentId === right.documentId
    && left.sourceFamily === right.sourceFamily
    && left.sourceIdentity === right.sourceIdentity
    && left.sourceExtractionId === right.sourceExtractionId
    && left.authorityVersion === right.authorityVersion;
}

/** Classification only. A serving read must pin authority and output in one DB snapshot. */
export function classifySourceOutputGeneration(input: Readonly<{
  currentSource: SourceVersionIdentity;
  owner: string;
  generations: readonly SourceOutputGeneration[];
  legacyOutputPresent: boolean;
}>): SourceOutputRead {
  const relevant = input.generations.filter((row) => row.owner === input.owner);
  const current = relevant.filter((row) => sameSourceVersion(row.source, input.currentSource));
  const latest = [...current].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt) || b.generationId.localeCompare(a.generationId))[0] ?? null;
  if (latest) {
    return { status: latest.status, currentSource: input.currentSource, generation: latest };
  }
  return {
    status: relevant.length > 0 ? 'stale' : input.legacyOutputPresent ? 'legacy_unverified' : 'pending',
    currentSource: input.currentSource,
    generation: null,
  };
}
