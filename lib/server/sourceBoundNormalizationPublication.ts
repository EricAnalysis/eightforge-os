import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  normalizeToRow,
  type ExtractionFactInput,
  type ExtractionRow,
} from '@/lib/server/documentExtractions';
import { deriveExtractionFacts } from '@/lib/server/extractionNormalizer';

export type SourceBoundNormalizationPublication = Readonly<{
  generationId: string;
  inserted: boolean;
  authorityVersion: string;
  outputDigestSha256: string;
}>;

/** A deliberate A1 version/source refusal. Do not retry the same stale payload. */
export class NormalizationAuthorityConflict extends Error {
  readonly code = '55000';
  constructor(message: string) {
    super(`Normalized fact source authority changed: ${message}`);
    this.name = 'NormalizationAuthorityConflict';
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
): SerializedFact[] {
  if (facts.length > 900) throw new Error('Normalized fact set exceeds publication bound');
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
    facts: readonly ExtractionFactInput[];
  }>,
): Promise<SourceBoundNormalizationPublication> {
  const version = decimalVersion(params.authorityVersion);
  const facts = serializeFacts(params.facts, params.organizationId, params.documentId);
  const requestKey = `normalization:${createHash('sha256').update(JSON.stringify([
    params.organizationId, params.documentId, params.sourceExtractionId, version,
  ])).digest('hex')}`;
  const { data, error } = await admin.rpc('promote_source_bound_normalized_facts', {
    p_organization_id: params.organizationId,
    p_document_id: params.documentId,
    p_source_extraction_id: params.sourceExtractionId,
    p_authority_version: version,
    p_request_key: requestKey,
    p_facts: facts,
  }).single();
  if (error) {
    if (error.code === '55000') throw new NormalizationAuthorityConflict(error.message);
    throw new Error(`Normalized fact publication failed (${error.code ?? 'unknown'}): ${error.message}`);
  }
  const result = data as Record<string, unknown> | null;
  if (!result || typeof result.generation_id !== 'string'
    || typeof result.inserted !== 'boolean'
    || typeof result.output_digest_sha256 !== 'string') {
    throw new Error('Normalized fact publication returned an invalid acknowledgement');
  }
  const resultVersion = decimalVersion(result.authority_version as string | number);
  if (resultVersion !== version || !/^[0-9a-f]{64}$/.test(result.output_digest_sha256)) {
    throw new Error('Normalized fact publication acknowledgement differs from request');
  }
  return {
    generationId: result.generation_id,
    inserted: result.inserted,
    authorityVersion: resultVersion,
    outputDigestSha256: result.output_digest_sha256,
  };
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
    preferred: Readonly<{ id: string; data: Record<string, unknown> | null }> | null;
  }>,
): Promise<SourceBoundNormalizationPublication | null> {
  if (!params.preferred) return null;
  const facts = deriveExtractionFacts({
    documentId: params.documentId,
    organizationId: params.organizationId,
    payload: (params.preferred.data ?? {}) as Parameters<typeof deriveExtractionFacts>[0]['payload'],
  });
  return publishSourceBoundNormalization(admin, {
    organizationId: params.organizationId,
    documentId: params.documentId,
    sourceExtractionId: params.preferred.id,
    authorityVersion: params.authorityVersion,
    facts,
  });
}
