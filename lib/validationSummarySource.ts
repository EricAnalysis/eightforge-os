/**
 * V1 final closure (Codex G-01, G-02): a stored validation summary is a
 * historical calculation over the sources its run read. Its document-sourced
 * contract facts (the contract ceiling, the contract document, the contract
 * analysis context) are current only while that document is still on the
 * source the run recorded. The Validator records each document's current
 * source SHA-256 (documents.current_source_sha256, publication first) in the
 * summary it writes; every reader compares it with the document's current
 * source. A summary without that record (written before it existed) is
 * history: its contract facts are held until the next validation run.
 */
export const VALIDATION_SUMMARY_SOURCE_IDENTITY_VERSION = 'validator_source_identity_v1';

export type ValidationSummarySourceIdentity = {
  version: typeof VALIDATION_SUMMARY_SOURCE_IDENTITY_VERSION;
  /** document id → the source SHA-256 the run read (null: the document had no source). */
  documents: Record<string, string | null>;
};

type SourcedDocument = { id: string; current_source_sha256?: string | null };

/** What the Validator records for its run (written into the summary). */
export function validationSummarySourceIdentity(documents: readonly SourcedDocument[]): ValidationSummarySourceIdentity {
  const recorded: Record<string, string | null> = {};
  for (const document of documents) recorded[document.id] = document.current_source_sha256 ?? null;
  return { version: VALIDATION_SUMMARY_SOURCE_IDENTITY_VERSION, documents: recorded };
}

export function readValidationSummarySourceIdentity(summary: unknown): ValidationSummarySourceIdentity | null {
  const record = summary && typeof summary === 'object' ? (summary as Record<string, unknown>).source_identity : null;
  if (!record || typeof record !== 'object') return null;
  const identity = record as Record<string, unknown>;
  if (identity.version !== VALIDATION_SUMMARY_SOURCE_IDENTITY_VERSION) return null;
  const documents = identity.documents;
  if (!documents || typeof documents !== 'object' || Array.isArray(documents)) return null;
  const out: Record<string, string | null> = {};
  for (const [id, sha] of Object.entries(documents as Record<string, unknown>)) {
    out[id] = typeof sha === 'string' ? sha : null;
  }
  return { version: VALIDATION_SUMMARY_SOURCE_IDENTITY_VERSION, documents: out };
}

/**
 * True only when the summary recorded this document's source and the
 * document is still on it. Unknown current source, an unrecorded document or
 * a changed source are all history (false).
 */
export function storedSummaryDocumentIsCurrent(
  summary: unknown,
  documentId: string | null | undefined,
  currentSourceSha256: string | null | undefined,
): boolean {
  if (!documentId || !currentSourceSha256) return false;
  const recorded = readValidationSummarySourceIdentity(summary)?.documents[documentId];
  return typeof recorded === 'string' && recorded === currentSourceSha256;
}

/** documents.current_source_sha256 by document id (documents without a source are absent). */
export function currentSourceShaByDocumentIdFrom(documents: readonly SourcedDocument[]): Map<string, string> {
  const current = new Map<string, string>();
  for (const document of documents) {
    if (document.current_source_sha256) current.set(document.id, document.current_source_sha256);
  }
  return current;
}
