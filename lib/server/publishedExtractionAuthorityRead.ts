import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';

/** Source identity only. A published identity does not establish downstream reconciliation. */
export type PublishedExtractionAuthorityRead =
  | Readonly<{ status: 'not_configured' | 'not_found' | 'uninitialized' | 'read_failed' }>
  | Readonly<{
      status: 'published';
      documentId: string;
      preferredExtractionId: string | null;
      /** PostgreSQL bigint is returned as a decimal string to avoid precision loss. */
      authorityVersion: string;
    }>;

type ReadResult = { data: unknown; error: unknown };
type ReadQuery = {
  eq(column: string, value: string): ReadQuery;
  maybeSingle(): PromiseLike<ReadResult>;
};
export type PublishedExtractionAuthorityReadClient = {
  from(table: string): { select(columns: string): ReadQuery };
};

function decimalVersion(value: unknown): string | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
  }
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) return null;
  return value;
}

/**
 * Read the published source identity for an owned document. A missing authority
 * row is distinct from a published null preferred ID (a document with no blob).
 * Callers must provide the organization from authenticated server context.
 */
export async function readPublishedExtractionAuthority(
  query: Readonly<{ organizationId: string; documentId: string }>,
  admin: PublishedExtractionAuthorityReadClient | null = getSupabaseAdmin() as PublishedExtractionAuthorityReadClient | null,
): Promise<PublishedExtractionAuthorityRead> {
  if (!admin) return { status: 'not_configured' };

  const document = await admin.from('documents').select('id, organization_id')
    .eq('id', query.documentId).eq('organization_id', query.organizationId).maybeSingle();
  if (document.error) return { status: 'read_failed' };
  const owned = document.data as { id?: unknown; organization_id?: unknown } | null;
  if (owned?.id !== query.documentId || owned.organization_id !== query.organizationId) {
    return { status: 'not_found' };
  }

  const authority = await admin.from('document_extraction_authority')
    .select('document_id, organization_id, preferred_extraction_id, authority_version')
    .eq('document_id', query.documentId).eq('organization_id', query.organizationId).maybeSingle();
  if (authority.error) return { status: 'read_failed' };
  if (authority.data == null) return { status: 'uninitialized' };

  const row = authority.data as Record<string, unknown>;
  const version = decimalVersion(row.authority_version);
  const preferredId = row.preferred_extraction_id;
  if (row.document_id !== query.documentId || row.organization_id !== query.organizationId
    || version === null || (preferredId !== null && (typeof preferredId !== 'string' || !preferredId))) {
    return { status: 'read_failed' };
  }
  return {
    status: 'published',
    documentId: query.documentId,
    preferredExtractionId: preferredId,
    authorityVersion: version,
  };
}
