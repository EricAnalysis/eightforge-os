import type { SupabaseClient } from '@supabase/supabase-js';
import { pickPreferredExtractionBlob } from '@/lib/blobExtractionSelection';
import { guardedA2ServingEnabled } from '@/lib/server/guardedA2FactRead';
import type { RelatedDocInput } from '@/lib/documentIntelligence';
import {
  inferGoverningDocumentFamily,
  resolveDocumentPrecedence,
  type ContractCeilingQualification,
  type DocumentPrecedenceRecord,
  type DocumentRelationshipRecord,
  type ResolvedDocumentPrecedenceFamily,
  type ResolvedDocumentPrecedenceRecord,
} from '@/lib/documentPrecedence';

export const DOCUMENT_PRECEDENCE_SELECT = [
  'id',
  'project_id',
  'title',
  'name',
  'document_type',
  'created_at',
  'document_role',
  'document_subtype',
  'authority_status',
  'effective_date',
  'precedence_rank',
  'operator_override_precedence',
  // V1 final closure: the document's current source identity (publication
  // first), which the operator's decision is bound to.
  'current_source_sha256',
  // V1 acceptance: the effective authority revision (computed field) a stored
  // validation summary is compared with.
  'authority_revision',
].join(', ');

const LEGACY_SUPPORT_DOCUMENT_TYPES = new Set([
  'payment rec',
  'disposal checklist',
  'dms checklist',
  'kickoff',
  'kickoff checklist',
  'daily ops',
  'ops report',
]);

export type ProjectDocumentPrecedenceSnapshot = {
  documents: DocumentPrecedenceRecord[];
  relationships: DocumentRelationshipRecord[];
  families: ResolvedDocumentPrecedenceFamily[];
  /**
   * Ceiling applicability statements in current publications (cross-document).
   * Read only by loadContractCeilingPrecedence, for the consumers that decide
   * the contract ceiling.
   */
  ceilingQualifications?: ContractCeilingQualification[];
  /** The statements could not be read: an amended ceiling is then unavailable. */
  ceilingQualificationsUnavailable?: boolean;
};

/**
 * The project's current-publication sentences that call a contract ceiling
 * provisional or estimated. Whether one governs is decided by precedence
 * (resolveContractCeilingSource); an unreadable set is an error, never "none".
 */
export async function loadContractCeilingQualifications(
  admin: SupabaseClient,
  params: { organizationId: string; projectId: string },
): Promise<ContractCeilingQualification[]> {
  const { data, error } = await admin.rpc('read_contract_ceiling_qualifications', {
    p_organization_id: params.organizationId,
    p_project_id: params.projectId,
  });
  if (error || !Array.isArray(data)) throw new Error(error?.message ?? 'ceiling qualifications unavailable');
  return (data as Array<Record<string, unknown>>).flatMap((row): ContractCeilingQualification[] => {
    if (typeof row.document_id !== 'string') return [];
    const status = typeof row.generation_status === 'string' ? row.generation_status : null;
    // A present document whose authority cannot be read: identity and status only, never its text.
    if (row.availability === 'unavailable') {
      return [{
        documentId: row.document_id,
        publicationId: typeof row.publication_id === 'string' ? row.publication_id : null,
        generationId: typeof row.generation_id === 'string' ? row.generation_id : null,
        pageNumber: null, sentence: '', availability: 'unavailable', generationStatus: status,
      }];
    }
    return typeof row.publication_id === 'string' && typeof row.generation_id === 'string'
      && typeof row.sentence === 'string' && row.sentence.trim()
      ? [{
        documentId: row.document_id,
        publicationId: row.publication_id,
        generationId: row.generation_id,
        pageNumber: Number.isInteger(row.page_number) ? row.page_number as number : null,
        sentence: row.sentence,
        availability: 'current',
        generationStatus: status,
      }]
      : [];
  });
}


function normalizeText(value: string | null | undefined): string {
  return (value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ');
}

/**
 * Whether a read failed because the relationships table does not exist: Postgres
 * undefined_table, or PostgREST's report of the same thing, which is what this
 * client receives for a table absent from the schema cache. Decided by the exact
 * code, never the message: a permission, network or query error also names the
 * table, and treating one as "no relationships" silently drops real links.
 */
export function isMissingRelationshipTable(error: { code?: string | null } | null | undefined): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205';
}

function shouldIncludeLegacySupportDocument(document: DocumentPrecedenceRecord): boolean {
  return LEGACY_SUPPORT_DOCUMENT_TYPES.has(normalizeText(document.document_type));
}

async function loadExtractionMap(
  admin: SupabaseClient,
  documentIds: string[],
): Promise<Map<string, Record<string, unknown> | null>> {
  if (documentIds.length === 0) return new Map();

  const { data, error } = await admin
    .from('document_extractions')
    .select('document_id, data, created_at')
    .in('document_id', documentIds)
    .is('field_key', null)
    .order('created_at', { ascending: false });

  if (error || !data) return new Map();

  const candidatesByDocumentId = new Map<string, Array<{ data?: Record<string, unknown> | null }>>();
  for (const row of data) {
    const documentId = row.document_id as string;
    const candidates = candidatesByDocumentId.get(documentId) ?? [];
    candidates.push(row as { data?: Record<string, unknown> | null });
    candidatesByDocumentId.set(documentId, candidates);
  }

  const extractionMap = new Map<string, Record<string, unknown> | null>();
  for (const [documentId, candidates] of candidatesByDocumentId.entries()) {
    extractionMap.set(documentId, pickPreferredExtractionBlob(candidates)?.data ?? null);
  }

  return extractionMap;
}

export async function loadProjectDocumentPrecedenceSnapshot(
  admin: SupabaseClient,
  params: {
    organizationId: string;
    projectId: string;
  },
): Promise<ProjectDocumentPrecedenceSnapshot> {
  const { organizationId, projectId } = params;

  const { data: documentsWithPrecedence, error: documentsError } = await admin
    .from('documents')
    .select(DOCUMENT_PRECEDENCE_SELECT)
    .eq('organization_id', organizationId)
    .eq('project_id', projectId)
    .order('created_at', { ascending: false });

  if (documentsError) {
    throw new Error(documentsError.message);
  }

  const { data: relationships, error: relationshipsError } = await admin
    .from('document_relationships')
    .select('id, project_id, source_document_id, target_document_id, relationship_type, created_by, created_at')
    .eq('organization_id', organizationId)
    .eq('project_id', projectId)
    .order('created_at', { ascending: false });

  const safeDocuments = (documentsWithPrecedence ?? []) as unknown as DocumentPrecedenceRecord[];
  let safeRelationships: DocumentRelationshipRecord[] = [];
  if (relationshipsError) {
    if (!isMissingRelationshipTable(relationshipsError)) {
      throw new Error(relationshipsError.message);
    }
  } else {
    safeRelationships = (relationships ?? []) as unknown as DocumentRelationshipRecord[];
  }

  return {
    documents: safeDocuments,
    relationships: safeRelationships,
    families: resolveDocumentPrecedence({
      documents: safeDocuments,
      relationships: safeRelationships,
    }),
  };
}

/**
 * The precedence snapshot plus the project's ceiling applicability statements,
 * for every consumer that decides the current contract ceiling. A failed read
 * is recorded, never treated as "no statements": the resolver then holds any
 * ceiling that an applicable amendment could qualify.
 */
export { sameContractCeilingAuthority } from '@/lib/documentPrecedence';

export async function loadContractCeilingPrecedence(
  admin: SupabaseClient,
  params: { organizationId: string; projectId: string },
): Promise<ProjectDocumentPrecedenceSnapshot> {
  const snapshot = await loadProjectDocumentPrecedenceSnapshot(admin, params);
  // The statements are A1/A2 evidence; under legacy serving nothing is governed
  // by A2, so there is nothing to read (and no call is made).
  if (!guardedA2ServingEnabled()) return { ...snapshot, ceilingQualifications: [] };
  try {
    return { ...snapshot, ceilingQualifications: await loadContractCeilingQualifications(admin, params) };
  } catch {
    return { ...snapshot, ceilingQualifications: [], ceilingQualificationsUnavailable: true };
  }
}

function buildResolvedDocumentMap(
  families: ResolvedDocumentPrecedenceFamily[],
): Map<string, ResolvedDocumentPrecedenceRecord> {
  const resolvedById = new Map<string, ResolvedDocumentPrecedenceRecord>();
  for (const family of families) {
    for (const document of family.documents) {
      resolvedById.set(document.id, document);
    }
  }
  return resolvedById;
}

function sortDocumentsByCreatedAt(
  documents: DocumentPrecedenceRecord[],
): DocumentPrecedenceRecord[] {
  return [...documents].sort((left, right) => {
    const leftTimestamp = new Date(left.created_at).getTime();
    const rightTimestamp = new Date(right.created_at).getTime();
    if (leftTimestamp !== rightTimestamp) return rightTimestamp - leftTimestamp;
    return (left.title ?? left.name).localeCompare(right.title ?? right.name, 'en-US');
  });
}

function toRelatedDocInput(
  document: DocumentPrecedenceRecord,
  extraction: Record<string, unknown> | null,
  resolved: ResolvedDocumentPrecedenceRecord | null,
  relationshipToCurrent: DocumentRelationshipRecord | null,
): RelatedDocInput {
  return {
    id: document.id,
    document_type: document.document_type ?? null,
    name: document.name,
    title: document.title ?? null,
    extraction,
    relationship_type: relationshipToCurrent?.relationship_type ?? null,
    relationship_source_document_id: relationshipToCurrent?.source_document_id ?? null,
    relationship_target_document_id: relationshipToCurrent?.target_document_id ?? null,
    document_role: document.document_role ?? null,
    document_subtype: document.document_subtype ?? null,
    authority_status: document.authority_status ?? null,
    effective_date: document.effective_date ?? null,
    precedence_rank: document.precedence_rank ?? null,
    operator_override_precedence: Boolean(document.operator_override_precedence),
    governing_family: resolved?.family ?? null,
    governing_reason: resolved?.governing_reason ?? null,
    governing_reason_detail: resolved?.governing_reason_detail ?? null,
    governing_document_id: resolved?.governing_document_id ?? null,
    considered_document_ids: resolved?.considered_document_ids ?? [],
    is_governing: resolved?.is_governing ?? false,
  };
}

export async function loadPrecedenceAwareRelatedDocs(
  admin: SupabaseClient,
  params: {
    organizationId: string;
    projectId: string;
    currentDocumentId?: string | null;
  },
): Promise<RelatedDocInput[]> {
  const snapshot = await loadProjectDocumentPrecedenceSnapshot(admin, {
    organizationId: params.organizationId,
    projectId: params.projectId,
  });

  const resolvedById = buildResolvedDocumentMap(snapshot.families);
  const familyDocumentsInOrder = snapshot.families.flatMap((family) => family.documents);
  const familyDocumentIds = new Set(familyDocumentsInOrder.map((document) => document.id));
  const currentDocumentId = params.currentDocumentId ?? null;
  const relationshipsByRelatedDocumentId = new Map<string, DocumentRelationshipRecord>();
  if (currentDocumentId) {
    for (const relationship of snapshot.relationships) {
      if (relationship.source_document_id === currentDocumentId) {
        relationshipsByRelatedDocumentId.set(relationship.target_document_id, relationship);
      } else if (relationship.target_document_id === currentDocumentId) {
        relationshipsByRelatedDocumentId.set(relationship.source_document_id, relationship);
      }
    }
  }

  const orderedDocuments: DocumentPrecedenceRecord[] = [
    ...familyDocumentsInOrder,
    ...sortDocumentsByCreatedAt(
      snapshot.documents.filter((document) =>
        !familyDocumentIds.has(document.id) &&
        shouldIncludeLegacySupportDocument(document),
      ),
    ),
  ].filter((document) => document.id !== currentDocumentId);

  const extractionMap = await loadExtractionMap(
    admin,
    orderedDocuments.map((document) => document.id),
  );

  return orderedDocuments.map((document) =>
    toRelatedDocInput(
      document,
      extractionMap.get(document.id) ?? null,
      resolvedById.get(document.id) ?? null,
      relationshipsByRelatedDocumentId.get(document.id) ?? null,
    ),
  );
}

export function resolveDocumentFamilyForProjectDocument(
  document: DocumentPrecedenceRecord,
): ReturnType<typeof inferGoverningDocumentFamily> {
  return inferGoverningDocumentFamily(document);
}
