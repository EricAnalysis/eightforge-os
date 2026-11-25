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
import {
  isCurrentGoverningEligibleDocument,
  resolveDocumentPrecedence,
  resolveDocumentTruthCategoryIds,
  type DocumentPrecedenceRecord,
  type DocumentRelationshipRecord,
  type GoverningDocumentFamily,
  type ResolvedDocumentPrecedenceFamily,
} from '@/lib/documentPrecedence';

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

// ── V1 final authority acceptance (V1-A1/A2/A3): the summary's evidence set ──
//
// A matching contract SHA alone does not make a stored value current: the
// value may have come from an amendment, a different governor may now win, a
// relationship may have changed what governs, or (under guarded serving) the
// generation the run read may be revoked or replaced. The Validator records the
// evidence set its contract-derived values depend on; readers recompute the
// same quantities from the current documents and relationships with the same
// pure resolvers and serve a stored contract value only when all of them agree.
// Anything else is history: still stored and readable, never served as current.

export const VALIDATION_SUMMARY_EVIDENCE_SET_VERSION = 'validator_evidence_set_v1';

/** Families whose winners decide contract-derived values. */
const EVIDENCE_FAMILIES: readonly GoverningDocumentFamily[] = ['contract', 'rate_sheet'];

export type SummaryGenerationIdentity = { publication_id: string | null; generation_id: string | null };

export type ValidationSummaryEvidenceSet = {
  version: typeof VALIDATION_SUMMARY_EVIDENCE_SET_VERSION;
  /** 'guarded' when the run read guarded A2 facts (generation identities recorded). */
  authority_mode: 'legacy' | 'guarded';
  /** family → governing document id the run used. */
  governing: Record<string, string | null>;
  /** The resolver's truth categories for the run's documents and relationships. */
  categories: { contract_identity: string[]; amendments: string[]; pricing: string[] };
  /** The documents the stored values actually came from. */
  contributors: { nte_amount: string | null; contract_ceiling_type: string | null; contract_document_id: string | null };
  /** Every relationship the run read (id and endpoints). */
  relationships: Array<{ id: string; source_document_id: string; target_document_id: string; relationship_type: string }>;
  /** Guarded runs: the A1 publication and A2 generation each dependent document was read on. */
  generations: Record<string, SummaryGenerationIdentity> | null;
};

export type CurrentGenerationState = { status: string; publicationId: string | null; generationId: string | null };

/** The current state a reader compares a stored summary against. */
export type CurrentSummaryEvidence = {
  /** Every live project document with its precedence fields and current source (documents.current_source_sha256). */
  documents: readonly DocumentPrecedenceRecord[];
  relationships: readonly DocumentRelationshipRecord[];
  /** True when guarded A2 serving is on: generation identity is then the serving authority. */
  guardedServing?: boolean;
  /** Current A1/A2 state per document (guarded readers); null when the reader has none. */
  generations?: ReadonlyMap<string, CurrentGenerationState> | null;
};

function relationshipRecords(relationships: readonly DocumentRelationshipRecord[]) {
  return relationships
    .filter((relationship): relationship is DocumentRelationshipRecord & { id: string } => typeof relationship.id === 'string')
    .map((relationship) => ({ id: relationship.id, source_document_id: relationship.source_document_id,
      target_document_id: relationship.target_document_id, relationship_type: relationship.relationship_type }))
    .sort((left, right) => left.id.localeCompare(right.id));
}

function categoryLists(families: readonly ResolvedDocumentPrecedenceFamily[], relationships: readonly DocumentRelationshipRecord[]) {
  const categories = resolveDocumentTruthCategoryIds({ families, relationships: [...relationships] });
  return { contract_identity: [...categories.contract_identity], amendments: [...categories.amendments], pricing: [...categories.pricing] };
}

function dependentDocumentIds(evidence: Pick<ValidationSummaryEvidenceSet, 'categories' | 'contributors'>): string[] {
  const ids = new Set<string>([...evidence.categories.contract_identity, ...evidence.categories.amendments,
    ...evidence.categories.pricing]);
  for (const id of Object.values(evidence.contributors)) if (id) ids.add(id);
  return [...ids].sort();
}

/** What the Validator records for its run (written into the summary next to source_identity). */
export function validationSummaryEvidenceSet(params: {
  precedenceFamilies: readonly ResolvedDocumentPrecedenceFamily[];
  relationships: readonly DocumentRelationshipRecord[];
  contributors: ValidationSummaryEvidenceSet['contributors'];
  /** Guarded runs: the publication/generation per document the run read; null for legacy runs. */
  generations?: ReadonlyMap<string, { publicationId: string | null; generationId: string | null }> | null;
}): ValidationSummaryEvidenceSet {
  const governing: Record<string, string | null> = {};
  for (const family of EVIDENCE_FAMILIES) {
    governing[family] = params.precedenceFamilies.find((entry) => entry.family === family)?.governing_document_id ?? null;
  }
  const categories = categoryLists(params.precedenceFamilies, params.relationships);
  const partial = { categories, contributors: params.contributors };
  let generations: Record<string, SummaryGenerationIdentity> | null = null;
  if (params.generations) {
    generations = {};
    for (const id of dependentDocumentIds(partial)) {
      const read = params.generations.get(id);
      generations[id] = { publication_id: read?.publicationId ?? null, generation_id: read?.generationId ?? null };
    }
  }
  return {
    version: VALIDATION_SUMMARY_EVIDENCE_SET_VERSION,
    authority_mode: params.generations ? 'guarded' : 'legacy',
    governing,
    categories,
    contributors: { ...params.contributors },
    relationships: relationshipRecords(params.relationships),
    generations,
  };
}

const stringList = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string') ? [...value] as string[] : null;
const nullableString = (value: unknown): string | null => (typeof value === 'string' ? value : null);

export function readValidationSummaryEvidenceSet(summary: unknown): ValidationSummaryEvidenceSet | null {
  const record = summary && typeof summary === 'object' ? (summary as Record<string, unknown>).evidence_set : null;
  if (!record || typeof record !== 'object') return null;
  const evidence = record as Record<string, unknown>;
  if (evidence.version !== VALIDATION_SUMMARY_EVIDENCE_SET_VERSION) return null;
  if (evidence.authority_mode !== 'legacy' && evidence.authority_mode !== 'guarded') return null;
  const categories = evidence.categories as Record<string, unknown> | null;
  const contributors = evidence.contributors as Record<string, unknown> | null;
  const governing = evidence.governing as Record<string, unknown> | null;
  if (!categories || !contributors || !governing || !Array.isArray(evidence.relationships)) return null;
  const contractIdentity = stringList(categories.contract_identity);
  const amendments = stringList(categories.amendments);
  const pricing = stringList(categories.pricing);
  if (!contractIdentity || !amendments || !pricing) return null;
  const relationships: ValidationSummaryEvidenceSet['relationships'] = [];
  for (const entry of evidence.relationships as unknown[]) {
    const row = entry as Record<string, unknown> | null;
    if (!row || typeof row.id !== 'string' || typeof row.source_document_id !== 'string'
      || typeof row.target_document_id !== 'string' || typeof row.relationship_type !== 'string') return null;
    relationships.push({ id: row.id, source_document_id: row.source_document_id, target_document_id: row.target_document_id,
      relationship_type: row.relationship_type });
  }
  let generations: Record<string, SummaryGenerationIdentity> | null = null;
  if (evidence.generations && typeof evidence.generations === 'object') {
    generations = {};
    for (const [id, value] of Object.entries(evidence.generations as Record<string, unknown>)) {
      const row = value as Record<string, unknown> | null;
      generations[id] = { publication_id: nullableString(row?.publication_id), generation_id: nullableString(row?.generation_id) };
    }
  }
  const governingOut: Record<string, string | null> = {};
  for (const [family, id] of Object.entries(governing)) governingOut[family] = nullableString(id);
  return {
    version: VALIDATION_SUMMARY_EVIDENCE_SET_VERSION,
    authority_mode: evidence.authority_mode,
    governing: governingOut,
    categories: { contract_identity: contractIdentity, amendments, pricing },
    contributors: {
      nte_amount: nullableString(contributors.nte_amount),
      contract_ceiling_type: nullableString(contributors.contract_ceiling_type),
      contract_document_id: nullableString(contributors.contract_document_id),
    },
    relationships,
    generations,
  };
}

/** The documents a stored summary's contract-derived values depend on (empty when it recorded no evidence set). */
export function summaryEvidenceDependentDocumentIds(summary: unknown): string[] {
  const recorded = readValidationSummaryEvidenceSet(summary);
  return recorded ? dependentDocumentIds(recorded) : [];
}

export type StoredContractEvidenceState =
  | { state: 'current' }
  | { state: 'historical'; reason: 'unrecorded' | 'evidence_unavailable' | 'governor_changed' | 'contributors_changed'
      | 'relationships_changed' | 'source_changed' | 'ineligible' | 'generation_unbound' | 'generation_changed' };

const sameList = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((entry, index) => entry === right[index]);

/**
 * Whether a stored summary's contract-derived values (the ceiling and its
 * classification, the contract document, contract dates, rate-schedule and
 * pricing indicators) describe current governing truth. Fails closed: missing
 * evidence, missing current state, or any difference is history.
 */
export function storedContractEvidenceState(
  summary: unknown,
  current: CurrentSummaryEvidence | null | undefined,
): StoredContractEvidenceState {
  const recorded = readValidationSummaryEvidenceSet(summary);
  const recordedSources = readValidationSummarySourceIdentity(summary);
  if (!recorded || !recordedSources) return { state: 'historical', reason: 'unrecorded' };
  if (!current) return { state: 'historical', reason: 'evidence_unavailable' };

  const families = resolveDocumentPrecedence({ documents: [...current.documents], relationships: [...current.relationships] });
  for (const family of EVIDENCE_FAMILIES) {
    const winner = families.find((entry) => entry.family === family)?.governing_document_id ?? null;
    if ((recorded.governing[family] ?? null) !== winner) return { state: 'historical', reason: 'governor_changed' };
  }
  const categories = categoryLists(families, current.relationships);
  // Compared over the documents that still exist: readers differ on whether a
  // soft-deleted row is listed, and a removed winner or contributor is caught
  // by the winner and contributor checks.
  const present = new Set(current.documents.map((document) => document.id));
  const stillPresent = (ids: readonly string[]) => ids.filter((id) => present.has(id));
  if (!sameList(categories.contract_identity, stillPresent(recorded.categories.contract_identity))
    || !sameList(categories.amendments, stillPresent(recorded.categories.amendments))
    || !sameList(categories.pricing, stillPresent(recorded.categories.pricing))) {
    return { state: 'historical', reason: 'contributors_changed' };
  }
  // The contributors must still be inside the current contract evidence.
  const contractEvidence = new Set([...categories.contract_identity, ...categories.amendments]);
  for (const id of Object.values(recorded.contributors)) {
    if (id && !contractEvidence.has(id)) return { state: 'historical', reason: 'contributors_changed' };
  }

  const dependents = dependentDocumentIds(recorded);
  const dependentSet = new Set(dependents);
  const documentsById = new Map(current.documents.map((document) => [document.id, document]));
  for (const id of dependents) {
    const document = documentsById.get(id);
    const recordedSha = recordedSources.documents[id];
    if (!document || typeof recordedSha !== 'string' || !document.current_source_sha256
      || document.current_source_sha256 !== recordedSha) {
      return { state: 'historical', reason: 'source_changed' };
    }
  }
  for (const id of Object.values(recorded.contributors)) {
    const document = id ? documentsById.get(id) : null;
    if (document && !isCurrentGoverningEligibleDocument(document)) return { state: 'historical', reason: 'ineligible' };
  }

  const touching = (rows: ReadonlyArray<{ id?: string; source_document_id: string; target_document_id: string }>) =>
    rows.filter((row) => dependentSet.has(row.source_document_id) || dependentSet.has(row.target_document_id))
      .map((row) => row.id ?? '').sort();
  if (!sameList(touching(recorded.relationships), touching(current.relationships))) {
    return { state: 'historical', reason: 'relationships_changed' };
  }

  if (current.guardedServing) {
    if (recorded.authority_mode !== 'guarded' || !recorded.generations || !current.generations) {
      return { state: 'historical', reason: 'generation_unbound' };
    }
    for (const id of dependents) {
      const was = recorded.generations[id];
      const now = current.generations.get(id);
      if (!was || !now || now.status !== 'complete' || !was.generation_id
        || now.publicationId !== was.publication_id || now.generationId !== was.generation_id) {
        return { state: 'historical', reason: 'generation_changed' };
      }
    }
  }
  return { state: 'current' };
}

/** documents.current_source_sha256 by document id (documents without a source are absent). */
export function currentSourceShaByDocumentIdFrom(documents: readonly SourcedDocument[]): Map<string, string> {
  const current = new Map<string, string>();
  for (const document of documents) {
    if (document.current_source_sha256) current.set(document.id, document.current_source_sha256);
  }
  return current;
}
