import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { readScopedProjectFacts } from '@/lib/server/governedScopedFactRead';

type GuardedFactRow = {
  publication_status: string;
  publication_id: string | null;
  generation_id: string | null;
  fact_id: string | null;
  fact_created_at: string | null;
  field_key: string | null;
  field_type: string | null;
  field_value_text: string | null;
  field_value_number: number | null;
  field_value_date: string | null;
  field_value_boolean: boolean | null;
  source: string | null;
  confidence: number | null;
  data: Record<string, unknown> | null;
  created_by: string | null;
};

export class A2AuthorityUnavailable extends Error {
  /**
   * V1 D-4: the publication and generation the refused read pinned, when it
   * pinned one, so an operator admission can be bound to exactly that state.
   */
  constructor(readonly documentId: string, readonly status: string,
    readonly pinned: Readonly<{ publicationId: string | null; generationId: string | null }> | null = null,
    /**
     * V1 D-4: when the document could be admitted on operator corrections, the
     * fields still needing a current source-bound correction (empty: any one
     * correction the operator can verify). Null when corrections cannot admit it.
     */
    readonly correctableFieldKeys: readonly string[] | null = null) {
    super(`A2 authority for document ${documentId} is ${status}`);
    this.name = 'A2AuthorityUnavailable';
  }
}

/** The release owner enables this only after independent A1/A2 qualification. */
export function guardedA2ServingEnabled(): boolean {
  return process.env.EIGHTFORGE_A2_GUARDED_SERVING_ENABLED === 'true';
}

/**
 * One RPC pins the current A1 publication, complete A2 generation, and facts
 * in a single database snapshot. A nonserving state is an error, never an
 * apparently clean empty fact set.
 */
export async function readGuardedA2DocumentFacts(documentId: string): Promise<GuardedA2DocumentFact[]> {
  return (await readGuardedA2DocumentRead(documentId)).facts;
}

/**
 * V1 final authority acceptance: the same read, keeping the A1 publication and
 * A2 generation it pinned, so a stored summary can record which generation its
 * values came from.
 */
export async function readGuardedA2DocumentRead(documentId: string): Promise<{
  facts: GuardedA2DocumentFact[];
  publicationId: string | null;
  generationId: string | null;
}> {
  const admin = getSupabaseAdmin();
  if (!admin) throw new A2AuthorityUnavailable(documentId, 'not_configured');
  const { data: document, error: documentError } = await admin.from('documents')
    .select('id, organization_id').eq('id', documentId).single();
  if (documentError || !document?.organization_id) {
    throw new A2AuthorityUnavailable(documentId, 'document_unavailable');
  }
  const { data, error } = await admin.rpc('read_a2_current_document_facts', {
    p_organization_id: document.organization_id,
    p_document_id: documentId,
  });
  if (error || !Array.isArray(data) || data.length === 0) {
    throw new A2AuthorityUnavailable(documentId, 'read_failed');
  }
  const rows = data as GuardedFactRow[];
  if (rows.some((row) => row.publication_status !== 'complete'
    || row.publication_id !== rows[0].publication_id
    || row.generation_id !== rows[0].generation_id)) {
    const consistent = rows.every((row) => row.publication_id === rows[0].publication_id
      && row.generation_id === rows[0].generation_id);
    throw new A2AuthorityUnavailable(documentId, rows[0]?.publication_status ?? 'inconsistent',
      consistent ? { publicationId: rows[0].publication_id, generationId: rows[0].generation_id } : null);
  }
  const facts = rows.filter((row) => row.fact_id !== null).map((row) => {
    if (!row.fact_id || !row.field_key || !row.field_type || !row.fact_created_at) {
      throw new A2AuthorityUnavailable(documentId, 'invalid_fact');
    }
    return {
      id: row.fact_id,
      created_at: row.fact_created_at,
      document_id: documentId,
      status: 'active' as const,
      field_key: row.field_key,
      field_type: row.field_type,
      field_value_text: row.field_value_text,
      field_value_number: row.field_value_number,
      field_value_date: row.field_value_date,
      field_value_boolean: row.field_value_boolean,
      source: row.source,
      confidence: row.confidence,
      data: row.data,
      created_by: row.created_by,
    };
  });
  return { facts, publicationId: rows[0].publication_id, generationId: rows[0].generation_id };
}

type GuardedA2DocumentFact = {
  id: string;
  created_at: string;
  document_id: string;
  status: 'active';
  field_key: string;
  field_type: string;
  field_value_text: string | null;
  field_value_number: number | null;
  field_value_date: string | null;
  field_value_boolean: boolean | null;
  source: string | null;
  confidence: number | null;
  data: Record<string, unknown> | null;
  created_by: string | null;
};

/**
 * V1 D-4: the withheld field keys of every project document at the publication
 * and generation the governed scoped read pinned (one database snapshot,
 * interpreted and invariant-checked by readScopedProjectFacts). Only keys leave
 * here: no scoped value becomes a complete-authority fact. Null when the read
 * is not a clean 'read'.
 */
export async function readGuardedWithheldStates(organizationId: string, projectId: string): Promise<ReadonlyMap<string, Readonly<{
  status: string; publicationId: string | null; generationId: string | null; withheldFieldKeys: readonly string[];
}>> | null> {
  const admin = getSupabaseAdmin();
  if (!admin) return null;
  const read = await readScopedProjectFacts(admin, organizationId, projectId);
  if (read.status !== 'read') return null;
  return new Map(read.documents.map((document) => [document.documentId, {
    status: document.status,
    publicationId: document.publicationId,
    generationId: document.generationId,
    withheldFieldKeys: [...new Set(document.withheld.map((fact) => fact.fieldKey))].sort(),
  }] as const));
}
