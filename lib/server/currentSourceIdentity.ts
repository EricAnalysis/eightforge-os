import type { SupabaseClient } from '@supabase/supabase-js';

import { correctionSourceBinding } from '@/lib/documentFactOverrides';

/**
 * V1 final closure (Audit B): the source a human correction or fact review is
 * bound to. This is the TypeScript mirror of
 * extraction_authority_private.document_current_source
 * (supabase/migrations/20261117260000_v1_source_bound_atomic_authority.sql),
 * which the write RPCs bind every new decision to: the document's current A1
 * publication source, else its latest source artifact. Every reader that
 * presents a decision as a current value compares against this same identity,
 * so the writer, Project Truth, the Validator and Ask agree on which decisions
 * are current.
 */
export function resolveCurrentDecisionSourceSha(params: {
  readonly documentIds: readonly string[];
  readonly publicationShaByDocumentId: ReadonlyMap<string, string>;
  readonly latestArtifactShaByDocumentId: ReadonlyMap<string, string>;
}): ReadonlyMap<string, string> {
  const current = new Map<string, string>();
  for (const documentId of params.documentIds) {
    const sha = params.publicationShaByDocumentId.get(documentId)
      ?? params.latestArtifactShaByDocumentId.get(documentId);
    if (sha) current.set(documentId, sha);
  }
  return current;
}

/**
 * Each document's current A1 publication source SHA-256. Returns null when
 * either read fails: the caller then cannot tell the current source and must
 * hold every decision (fail closed). A document with no publication is simply
 * absent (the artifact fallback applies).
 */
export async function loadCurrentPublicationShaByDocumentId(
  admin: SupabaseClient,
  organizationId: string,
  documentIds: readonly string[],
): Promise<ReadonlyMap<string, string> | null> {
  if (documentIds.length === 0) return new Map();
  const authority = await admin
    .from('document_extraction_authority')
    .select('document_id, current_publication_id')
    .eq('organization_id', organizationId)
    .in('document_id', [...documentIds]);
  if (authority.error || !Array.isArray(authority.data)) return null;
  const publicationIdByDocumentId = new Map<string, string>();
  for (const row of authority.data as Array<{ document_id: string; current_publication_id: string | null }>) {
    if (row.current_publication_id) publicationIdByDocumentId.set(row.document_id, row.current_publication_id);
  }
  if (publicationIdByDocumentId.size === 0) return new Map();
  const publications = await admin
    .from('document_extraction_publications')
    .select('id, document_id, source_sha256')
    .eq('organization_id', organizationId)
    .in('id', [...publicationIdByDocumentId.values()]);
  if (publications.error || !Array.isArray(publications.data)) return null;
  const shaByPublicationId = new Map<string, { documentId: string; sha: string | null }>();
  for (const row of publications.data as Array<{ id: string; document_id: string; source_sha256: string | null }>) {
    shaByPublicationId.set(row.id, { documentId: row.document_id, sha: row.source_sha256 });
  }
  const current = new Map<string, string>();
  for (const [documentId, publicationId] of publicationIdByDocumentId) {
    const publication = shaByPublicationId.get(publicationId);
    // A pointer to a publication that cannot be read, or that belongs to
    // another document, leaves the current source unknown: fail closed.
    if (!publication || publication.documentId !== documentId || !publication.sha) return null;
    current.set(documentId, publication.sha);
  }
  return current;
}

/**
 * Each document's current decision source SHA-256 (publication first, else
 * latest source artifact). A failed read yields an empty map, so every
 * decision is then 'source_unavailable' and held (fail closed).
 */
export async function loadCurrentSourceShaByDocumentId(
  admin: SupabaseClient,
  organizationId: string,
  documentIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (documentIds.length === 0) return new Map();
  const [publicationShaByDocumentId, artifacts] = await Promise.all([
    loadCurrentPublicationShaByDocumentId(admin, organizationId, documentIds),
    admin
      .from('extraction_source_artifacts')
      .select('id, source_document_id, source_sha256, created_at')
      .eq('organization_id', organizationId)
      .in('source_document_id', [...documentIds]),
  ]);
  if (publicationShaByDocumentId === null || artifacts.error || !Array.isArray(artifacts.data)) return new Map();
  const latestArtifactShaByDocumentId = new Map<string, string>();
  const sorted = [...(artifacts.data as Array<{ id: string; source_document_id: string; source_sha256: string | null; created_at: string }>)]
    .sort((left, right) => right.created_at.localeCompare(left.created_at) || right.id.localeCompare(left.id));
  for (const row of sorted) {
    if (!latestArtifactShaByDocumentId.has(row.source_document_id) && row.source_sha256) {
      latestArtifactShaByDocumentId.set(row.source_document_id, row.source_sha256);
    }
  }
  return resolveCurrentDecisionSourceSha({ documentIds, publicationShaByDocumentId, latestArtifactShaByDocumentId });
}

/** Only decisions bound to their document's current source; the rest stay history. */
export function sourceBoundDecisions<T extends { document_id: string; reviewed_source_sha256?: string | null }>(
  rows: readonly T[],
  currentShaByDocumentId: ReadonlyMap<string, string>,
): T[] {
  return rows.filter((row) =>
    correctionSourceBinding(row.reviewed_source_sha256, currentShaByDocumentId.get(row.document_id)) === 'current');
}
