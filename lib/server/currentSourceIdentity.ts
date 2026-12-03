import type { SupabaseClient } from '@supabase/supabase-js';

import { correctionSourceBinding } from '@/lib/documentFactOverrides';

/**
 * V1 final closure: each document's current source identity, read from
 * documents.current_source_sha256 / current_source_artifact_id. Those columns
 * are extraction_authority_private.document_current_source (the current A1
 * publication, else the latest source artifact), maintained by the
 * source-changing writes (migration 20261117280000). Every reader that
 * presents a human decision, a reviewed region value or a stored summary as
 * current compares against this one identity; none computes its own.
 */
export type CurrentSourceIdentity = { readonly sha256: string | null; readonly artifactId: string | null };

/** null when the read fails: the caller cannot tell the current source and must hold (fail closed). */
export async function loadCurrentSourceIdentityByDocumentId(
  admin: SupabaseClient,
  organizationId: string,
  documentIds: readonly string[],
): Promise<ReadonlyMap<string, CurrentSourceIdentity> | null> {
  if (documentIds.length === 0) return new Map();
  const { data, error } = await admin
    .from('documents')
    .select('id, current_source_sha256, current_source_artifact_id')
    .eq('organization_id', organizationId)
    .in('id', [...documentIds]);
  if (error || !Array.isArray(data)) return null;
  const identities = new Map<string, CurrentSourceIdentity>();
  for (const row of data as Array<{ id: string; current_source_sha256: string | null; current_source_artifact_id: string | null }>) {
    identities.set(row.id, { sha256: row.current_source_sha256 ?? null, artifactId: row.current_source_artifact_id ?? null });
  }
  return identities;
}

/**
 * Each document's current source SHA-256. A failed read yields an empty map, so
 * every decision is then 'source_unavailable' and held (fail closed).
 */
export async function loadCurrentSourceShaByDocumentId(
  admin: SupabaseClient,
  organizationId: string,
  documentIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const identities = await loadCurrentSourceIdentityByDocumentId(admin, organizationId, documentIds);
  const current = new Map<string, string>();
  for (const [documentId, identity] of identities ?? []) {
    if (identity.sha256) current.set(documentId, identity.sha256);
  }
  return current;
}

/** Only decisions bound to their document's current source; the rest stay history. */
export function sourceBoundDecisions<T extends { document_id: string; reviewed_source_sha256?: string | null }>(
  rows: readonly T[],
  currentShaByDocumentId: ReadonlyMap<string, string>,
): T[] {
  return rows.filter((row) =>
    correctionSourceBinding(row.reviewed_source_sha256, currentShaByDocumentId.get(row.document_id)) === 'current');
}
