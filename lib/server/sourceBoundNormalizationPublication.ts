import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  normalizeToRow,
  type ExtractionFactInput,
  type ExtractionRow,
} from '@/lib/server/documentExtractions';
import { deriveA2FactCandidates, deriveExtractionFactCandidates } from '@/lib/server/extractionNormalizer';
import { claimSpanEvidenceRef } from '@/lib/extraction/claimEvidence/claimSpans';

export type SourceBoundNormalizationPublication = Readonly<{
  generationId: string;
  inserted: boolean;
  authorityVersion: string;
  outputDigestSha256: string;
  status: 'complete' | 'evidence_qualified_partial' | 'pending_evidence_review' | 'failed';
}>;

/** A deliberate A1 version/source refusal. Do not retry the same stale payload. */
export class NormalizationAuthorityConflict extends Error {
  readonly code = '55000';
  constructor(message: string) {
    super(`Normalized fact source authority changed: ${message}`);
    this.name = 'NormalizationAuthorityConflict';
  }
}

/** A retained failed generation needs a deliberate retry tied to its ID. */
export class NormalizationFailedGeneration extends Error {
  constructor(readonly generationId: string) {
    super(`Normalized facts failed in generation ${generationId}; explicit retry required`);
    this.name = 'NormalizationFailedGeneration';
  }
}

type SerializedFact = Pick<ExtractionRow,
  | 'field_key' | 'field_type' | 'field_value_text' | 'field_value_number'
  | 'field_value_date' | 'field_value_boolean' | 'source' | 'confidence'
  | 'data' | 'created_by'
>;

function decimalVersion(value: string | number): string {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    throw new Error('Invalid normalized fact authority version');
  }
  const text = String(value);
  if (!/^(0|[1-9]\d*)$/.test(text)) {
    throw new Error('Invalid normalized fact authority version');
  }
  return text;
}

function serializeFacts(
  facts: readonly ExtractionFactInput[],
  organizationId: string,
  documentId: string,
  bound = 900,
): SerializedFact[] {
  if (facts.length > bound) throw new Error('Normalized fact set exceeds publication bound');
  return facts.map((fact) => {
    if (fact.document_id !== documentId
      || (fact.organization_id != null && fact.organization_id !== organizationId)) {
      throw new Error('Normalized fact target identity differs from source authority');
    }
    const row = normalizeToRow(fact, organizationId);
    if (row.field_value_number != null && !Number.isFinite(row.field_value_number)) {
      throw new Error('Invalid normalized numeric fact');
    }
    return {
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
}

/**
 * Publishes one complete blob-backed normalized fact set under A1's locked
 * source identity. This is the existing normalization owner's write adapter,
 * not an extraction selector or a canonical business-rule implementation.
 */
export async function publishSourceBoundNormalization(
  admin: SupabaseClient,
  params: Readonly<{
    organizationId: string;
    documentId: string;
    sourceExtractionId: string;
    authorityVersion: string | number;
    publicationId: string;
    /** Explicit, reviewed retry of a non-complete generation on this publication. */
    retryOfGenerationId?: string;
    candidates: readonly Readonly<{
      fact: ExtractionFactInput;
      sourcePath: readonly string[];
      evidenceRef: string | null;
    }>[];
  }>,
): Promise<SourceBoundNormalizationPublication> {
  const version = decimalVersion(params.authorityVersion);
  const facts = serializeFacts(params.candidates.map((candidate) => candidate.fact),
    params.organizationId, params.documentId);
  const candidates = params.candidates.map((candidate, index) => ({
    fact: facts[index], source_path: candidate.sourcePath,
    evidence_ref: candidate.evidenceRef,
  }));
  const requestKey = `normalization:${createHash('sha256').update(JSON.stringify([
    params.organizationId, params.documentId, params.sourceExtractionId, version,
    params.publicationId, params.retryOfGenerationId ?? null, candidates,
  ])).digest('hex')}`;
  const { data, error } = await admin.rpc(params.retryOfGenerationId
    ? 'retry_evidence_qualified_normalization' : 'promote_evidence_qualified_normalization', {
    p_organization_id: params.organizationId,
    p_document_id: params.documentId,
    p_publication_id: params.publicationId,
    ...(params.retryOfGenerationId ? { p_previous_generation_id: params.retryOfGenerationId } : {}),
    p_request_key: requestKey,
    p_candidates: candidates,
  }).single();
  if (error) {
    // Recording is best effort: a hold, stale publication, or concurrent winner
    // may refuse the diagnostic. Never replace the original failure with it.
    // A claim-binding failure can use 55000 while A1 remains current, so let
    // the recorder verify that boundary rather than discarding its evidence.
    if (error.code !== '23505') {
      try {
        await admin.rpc('record_failed_evidence_qualified_normalization', {
          p_organization_id: params.organizationId,
          p_document_id: params.documentId,
          p_publication_id: params.publicationId,
          p_request_key: requestKey,
          p_candidates: candidates,
          p_failure_code: (error.code || 'unknown').slice(0, 16),
          p_failure_reason: (error.message || 'normalization failed').slice(0, 500),
          p_previous_generation_id: params.retryOfGenerationId ?? null,
        }).single();
      } catch { /* preserve the original promotion error */ }
    }
    if (error.code === '55000') throw new NormalizationAuthorityConflict(error.message);
    throw new Error(`Normalized fact publication failed (${error.code ?? 'unknown'}): ${error.message}`);
  }
  const result = data as Record<string, unknown> | null;
  if (!result || typeof result.generation_id !== 'string'
    || typeof result.inserted !== 'boolean'
    || typeof result.output_digest_sha256 !== 'string'
    || !['complete', 'evidence_qualified_partial', 'pending_evidence_review', 'failed']
      .includes(String(result.generation_status))) {
    throw new Error('Normalized fact publication returned an invalid acknowledgement');
  }
  const resultVersion = decimalVersion(result.authority_version as string | number);
  if (resultVersion !== version || !/^[0-9a-f]{64}$/.test(result.output_digest_sha256)) {
    throw new Error('Normalized fact publication acknowledgement differs from request');
  }
  if (result.generation_status === 'failed') {
    throw new NormalizationFailedGeneration(result.generation_id);
  }
  return {
    generationId: result.generation_id,
    inserted: result.inserted,
    authorityVersion: resultVersion,
    outputDigestSha256: result.output_digest_sha256,
    status: result.generation_status as SourceBoundNormalizationPublication['status'],
  };
}

/**
 * A PDF form observation can prove only the typed-field claim it names. Other
 * candidate families never borrow it, however similar their key (P-2); they
 * stay in the inventory without a reference and are withheld in SQL.
 */
function exactFormEvidenceRef(
  payload: Record<string, unknown>,
  fact: ExtractionFactInput,
  sourcePath: readonly string[],
  sourceArtifactId: string | null,
): string | null {
  if (!sourceArtifactId) return null;
  if (sourcePath.length !== 3 || sourcePath[0] !== 'fields' || sourcePath[1] !== 'typed_fields'
    || sourcePath[2] !== fact.field_key) return null;
  const extraction = payload.extraction as Record<string, unknown> | undefined;
  const layers = extraction?.content_layers_v1 as Record<string, unknown> | undefined;
  const pdf = layers?.pdf as Record<string, unknown> | undefined;
  const evidence = Array.isArray(pdf?.evidence) ? pdf.evidence : [];
  const value = fact.value instanceof Date ? fact.value.toISOString().slice(0, 10) : String(fact.value);
  const matching = evidence.filter((entry): entry is Record<string, unknown> => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const row = entry as Record<string, unknown>;
    const location = row.location as Record<string, unknown> | undefined;
    const label = typeof location?.label === 'string'
      ? location.label.replace(/[^a-zA-Z0-9]+/g, '_').toLowerCase() : '';
    return row.kind === 'form_field' && row.source_artifact_id === sourceArtifactId
      && row.source_document_id === fact.document_id && row.weak === false
      && typeof location?.page === 'number' && Number.isInteger(location.page) && location.page > 0
      && label === fact.field_key.toLowerCase() && String(row.value) === value;
  });
  return matching.length === 1 && typeof matching[0].id === 'string' ? matching[0].id : null;
}

/**
 * Contract typed fields under D1 semantic authority; mirrors
 * extraction_authority_private.a2_d1_contract_key for the typed-field family.
 */
export const D1_CONTRACT_FIELD_KEYS: ReadonlySet<string> = new Set([
  'contract_date', 'executed_date', 'effective_date', 'expiration_date',
  'owner_name', 'contractor_name', 'vendor_name',
  'insurance_requirements', 'bonding_requirements', 'termination_clause',
]);

function isD1ContractTypedField(payload: Record<string, unknown>, sourcePath: readonly string[]): boolean {
  const fields = payload.fields as Record<string, unknown> | undefined;
  const typed = fields?.typed_fields as Record<string, unknown> | undefined;
  return sourcePath.length === 3 && sourcePath[0] === 'fields' && sourcePath[1] === 'typed_fields'
    && typed?.schema_type === 'contract' && D1_CONTRACT_FIELD_KEYS.has(sourcePath[2]);
}

/**
 * The one evidence-reference rule for every A2 candidate path, used by the
 * authoritative binding and by shadow diagnostics alike: evidence_v1 values
 * carry a located-span claim proof; typed fields carry an exact form
 * observation or, failing that, a located-span claim proof (ADR-CLAIM-PROOF).
 */
function normalizationEvidenceRef(
  payload: Record<string, unknown>,
  fact: ExtractionFactInput,
  sourcePath: readonly string[],
  sourceArtifactId: string | null,
): string | null {
  const claimSpan = () => claimSpanEvidenceRef({ payload, sourcePath, fieldType: fact.field_type, value: fact.value });
  if (sourcePath[0] === 'extraction' && sourcePath[1] === 'evidence_v1') return claimSpan();
  // D1 (20261117210000): a form observation cannot establish a contract
  // field's role, obligation or clause boundary, so the database withholds
  // it. A located claim span is preferred for those fields so that an
  // ineligible form never masks a supported span.
  if (isD1ContractTypedField(payload, sourcePath)) {
    return claimSpan() ?? exactFormEvidenceRef(payload, fact, sourcePath, sourceArtifactId);
  }
  return exactFormEvidenceRef(payload, fact, sourcePath, sourceArtifactId) ?? claimSpan();
}

export type SerializedNormalizationCandidate = Readonly<{
  fact: SerializedFact;
  source_path: readonly string[];
  evidence_ref: string | null;
}>;

/**
 * The existing normalizer's candidate set for a stored payload, serialized
 * exactly as A2 promotion receives it. Shadow diagnostics use this same set,
 * so there is one derivation and one evidence-reference rule.
 */
export function buildNormalizationCandidates(params: Readonly<{
  organizationId: string;
  documentId: string;
  sourceArtifactId: string | null;
  payload: Record<string, unknown>;
}>): SerializedNormalizationCandidate[] {
  const derived = deriveA2FactCandidates({
    documentId: params.documentId,
    organizationId: params.organizationId,
    payload: params.payload as Parameters<typeof deriveExtractionFactCandidates>[0]['payload'],
  });
  const facts = serializeFacts(derived.map(({ fact }) => fact), params.organizationId, params.documentId);
  return derived.map(({ fact, sourcePath }, index) => ({
    fact: facts[index],
    source_path: sourcePath,
    evidence_ref: normalizationEvidenceRef(params.payload, fact, sourcePath, params.sourceArtifactId),
  }));
}

/**
 * The existing production fact rows (pre-Gate-3 normalizeExtraction ->
 * upsertManyExtractionFacts) for a payload, serialized for the shadow writer.
 */
export function buildLegacyFactRows(params: Readonly<{
  organizationId: string;
  documentId: string;
  payload: Record<string, unknown>;
}>): SerializedFact[] {
  const derived = deriveExtractionFactCandidates({
    documentId: params.documentId,
    organizationId: params.organizationId,
    payload: params.payload as Parameters<typeof deriveExtractionFactCandidates>[0]['payload'],
  });
  return serializeFacts(derived.map(({ fact }) => fact), params.organizationId, params.documentId, 5000);
}

/**
 * Binds the normalized fact set to the blob A1 just made preferred, at exactly
 * the authority version that publication committed. Every A1 publication
 * (insert or update) advances that version, so every one rebinds here; the
 * facts are always derived from the preferred blob's own stored data, never
 * from a newer candidate that A1 did not select. No preferred blob means no
 * source to bind to: existing facts are left as recorded evidence.
 */
export async function bindNormalizationToPublishedAuthority(
  admin: SupabaseClient,
  params: Readonly<{
    organizationId: string;
    documentId: string;
    authorityVersion: string | number;
    publicationId: string;
    sourceArtifactId: string | null;
    preferred: Readonly<{ id: string; data: Record<string, unknown> | null }> | null;
  }>,
): Promise<SourceBoundNormalizationPublication | null> {
  if (!params.preferred) return null;
  const payload = params.preferred.data ?? {};
  const candidates = deriveA2FactCandidates({
    documentId: params.documentId,
    organizationId: params.organizationId,
    payload: payload as Parameters<typeof deriveExtractionFactCandidates>[0]['payload'],
  });
  return publishSourceBoundNormalization(admin, {
    organizationId: params.organizationId,
    documentId: params.documentId,
    sourceExtractionId: params.preferred.id,
    authorityVersion: params.authorityVersion,
    publicationId: params.publicationId,
    candidates: candidates.map(({ fact, sourcePath }) => ({
      fact, sourcePath,
      evidenceRef: normalizationEvidenceRef(payload, fact, sourcePath, params.sourceArtifactId),
    })),
  });
}
