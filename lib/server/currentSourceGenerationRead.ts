import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import {
  canonicalAuthorityVersion,
  classifySourceOutputGeneration,
  parseSourceVersionIdentity,
  type SourceOutputGeneration,
  type SourceOutputRead,
  type SourceVersionIdentity,
} from '@/lib/sourceVersionContract';
import { readPublishedExtractionAuthority } from './publishedExtractionAuthorityRead';

type ReadResult = { data: unknown; error: unknown };
type ObservedReadQuery = {
  eq(column: string, value: string): ObservedReadQuery;
  maybeSingle(): PromiseLike<ReadResult>;
  order(column: string, options: { ascending: boolean }): ObservedReadQuery;
  limit(count: number): PromiseLike<ReadResult>;
};
export type ObservedSourceGenerationClient = {
  from(table: string): { select(columns: string): ObservedReadQuery };
};

type GenerationRow = Record<string, unknown>;
const MAX_GENERATION_ROWS = 100;
const SHA256 = /^[0-9a-f]{64}$/;

/**
 * An informational read only. Authority and output are fetched in separate
 * PostgREST transactions; this result must never authorize a write or make
 * an output current-serving. Serving needs one database-pinned generation read.
 */
export type ObservedSourceGenerationRead =
  | SourceOutputRead
  | Readonly<{ status: 'not_configured' | 'not_found' | 'uninitialized' | 'read_failed' | 'no_source' }>;

function generationFromRow(row: unknown): SourceOutputGeneration | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const value = row as GenerationRow;
  const source = parseSourceVersionIdentity({
    organizationId: value.organization_id,
    documentId: value.document_id,
    sourceFamily: value.source_family,
    sourceIdentity: value.source_identity,
    sourceExtractionId: value.source_extraction_id,
    authorityVersion: value.authority_version == null
      ? null : canonicalAuthorityVersion(value.authority_version),
  });
  if (!source || typeof value.id !== 'string' || !value.id
    || typeof value.owner !== 'string' || !value.owner
    || (value.status !== 'complete' && value.status !== 'failed')
    || typeof value.output_digest_sha256 !== 'string'
    || !SHA256.test(value.output_digest_sha256)
    || typeof value.created_at !== 'string' || !value.created_at) return null;
  return {
    generationId: value.id,
    source,
    owner: value.owner,
    status: value.status,
    outputDigestSha256: value.output_digest_sha256,
    createdAt: value.created_at,
  };
}

async function readGenerations(
  admin: ObservedSourceGenerationClient,
  query: Readonly<{ organizationId: string; documentId: string; owner: string }>,
): Promise<SourceOutputGeneration[] | null> {
  const { data, error } = await admin.from('source_output_generations')
    .select('id, organization_id, document_id, source_family, source_identity, source_extraction_id, authority_version, owner, status, output_digest_sha256, created_at')
    .eq('organization_id', query.organizationId)
    .eq('document_id', query.documentId)
    .eq('owner', query.owner)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(MAX_GENERATION_ROWS + 1);
  if (error || !Array.isArray(data) || data.length > MAX_GENERATION_ROWS) return null;
  const rows = data.map(generationFromRow);
  if (rows.some((row) => row === null)) return null;
  if (rows.some((row) => row!.source.organizationId !== query.organizationId
    || row!.source.documentId !== query.documentId || row!.owner !== query.owner)) return null;
  return rows as SourceOutputGeneration[];
}

/**
 * Classifies blob output observed against A1 authority. When legacy presence is
 * unknown, an absent ledger is conservatively `legacy_unverified`.
 */
export async function readObservedBlobSourceGeneration(
  query: Readonly<{
    organizationId: string;
    documentId: string;
    owner: string;
    legacyOutputPresent?: boolean;
  }>,
  admin: ObservedSourceGenerationClient | null = getSupabaseAdmin() as ObservedSourceGenerationClient | null,
): Promise<ObservedSourceGenerationRead> {
  if (!admin) return { status: 'not_configured' };
  const authority = await readPublishedExtractionAuthority(query, admin);
  if (authority.status !== 'published') return { status: authority.status };
  if (!authority.preferredExtractionId) return { status: 'no_source' };
  const generations = await readGenerations(admin, query);
  if (!generations) return { status: 'read_failed' };
  const currentSource: SourceVersionIdentity = {
    organizationId: query.organizationId,
    documentId: query.documentId,
    sourceFamily: 'blob_extraction',
    sourceIdentity: authority.preferredExtractionId,
    sourceExtractionId: authority.preferredExtractionId,
    authorityVersion: authority.authorityVersion,
  };
  return classifySourceOutputGeneration({
    currentSource, owner: query.owner, generations,
    legacyOutputPresent: query.legacyOutputPresent !== false,
  });
}

/** Non-blob callers must establish their source authority independently of A1. */
export async function readObservedNonBlobSourceGeneration(
  query: Readonly<{
    currentSource: SourceVersionIdentity;
    owner: string;
    legacyOutputPresent?: boolean;
  }>,
  admin: ObservedSourceGenerationClient | null = getSupabaseAdmin() as ObservedSourceGenerationClient | null,
): Promise<ObservedSourceGenerationRead> {
  if (!admin) return { status: 'not_configured' };
  const currentSource = parseSourceVersionIdentity(query.currentSource);
  if (!currentSource || currentSource.sourceFamily === 'blob_extraction') return { status: 'read_failed' };
  const generations = await readGenerations(admin, {
    organizationId: currentSource.organizationId,
    documentId: currentSource.documentId,
    owner: query.owner,
  });
  if (!generations) return { status: 'read_failed' };
  return classifySourceOutputGeneration({
    currentSource, owner: query.owner, generations,
    legacyOutputPresent: query.legacyOutputPresent !== false,
  });
}
