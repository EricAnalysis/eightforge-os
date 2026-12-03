// lib/server/extractionNormalizer.ts
// Bridge between blob-style document extractions (ExtractionPayload) and
// normalized field_key rows used by the deterministic rule engine.
//
// Pure derivation only. The derived set is published solely through A1/A2
// source-bound promotion (bindNormalizationToPublishedAuthority), from the
// A1-preferred blob's stored data, at the exact published authority version.

import type { ExtractionFactInput } from '@/lib/server/documentExtractions';

type TypedFields = Record<string, unknown>;

type ExtractionBlob = {
  fields?: {
    typed_fields?: TypedFields | null;
    detected_document_type?: string | null;
    file_name?: string;
    title?: string | null;
    rate_mentions?: string[];
    material_mentions?: string[];
    scope_mentions?: string[];
    compliance_mentions?: string[];
  };
  extraction?: {
    detected_document_type?: string | null;
    evidence_v1?: {
      structured_fields?: Record<string, unknown>;
      section_signals?: Record<string, unknown>;
    };
  };
};

/**
 * An exact, real ISO calendar date (YYYY-MM-DD, year >= 1). Anything else that
 * merely starts with a date pattern, such as a range or a timestamp, stays text
 * so its source wording is preserved. Mirrored in SQL by
 * extraction_authority_private.a2_is_iso_calendar_date.
 */
export function isIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number(value.slice(0, 4)) < 1) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function inferType(value: unknown): 'text' | 'number' | 'boolean' | 'date' {
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (value instanceof Date) return 'date';
  if (typeof value === 'string') {
    if (isIsoCalendarDate(value)) return 'date';
    const n = Number(value);
    if (!isNaN(n) && value.trim() !== '') return 'number';
  }
  return 'text';
}

function coerceValue(value: unknown, type: string): string | number | boolean | Date | null {
  if (value === null || value === undefined) return null;
  switch (type) {
    case 'number':
      return typeof value === 'number' ? value : Number(value);
    case 'boolean':
      return Boolean(value);
    case 'date':
      return value instanceof Date ? value : new Date(String(value));
    default:
      return String(value);
  }
}

function flattenTypedFields(
  obj: TypedFields,
  prefix = '',
): Array<{ key: string; value: unknown; path: string[] }> {
  const out: Array<{ key: string; value: unknown; path: string[] }> = [];

  for (const [rawKey, value] of Object.entries(obj)) {
    if (rawKey === 'schema_type') continue;
    const key = prefix ? `${prefix}_${rawKey}` : rawKey;

    if (value === null || value === undefined) continue;

    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      if (typeof value[0] === 'string' || typeof value[0] === 'number') {
        out.push({ key, value: value.join(', '), path: [rawKey] });
      }
      continue;
    }

    if (typeof value === 'object' && !(value instanceof Date)) {
      continue;
    }

    out.push({ key, value, path: [rawKey] });
  }

  return out;
}

/**
 * P-D (founder policy, 2026-11-16): document type and mention signals are
 * diagnostic unless they drive decisions. No reader consumes these fact rows
 * (the classified document type, the has_*_mentions flags, and the
 * keyword-mention typed fields), so they are not canonical A2 fact
 * candidates: they stay in the published blob and in the legacy rows, are
 * never served from A2, and never block a complete generation. Mirrored by
 * extraction_authority_private.a2_is_diagnostic_path in SQL.
 */
const A2_DIAGNOSTIC_SOURCE_PATHS: ReadonlySet<string> = new Set([
  ['fields', 'detected_document_type'],
  ['extraction', 'detected_document_type'],
  ['fields', 'rate_mentions'],
  ['fields', 'compliance_mentions'],
  ['fields', 'typed_fields', 'material_types'],
  ['fields', 'typed_fields', 'fema_reference'],
  ['fields', 'typed_fields', 'report_type'],
  ['fields', 'typed_fields', 'compliance_status'],
  // Gate 3 section signals (20261117160000): rate-structure page-scoring
  // heuristics (rate presence is governed by the contract_rate_rows authority)
  // and the consumer-less insurance/federal keyword signals.
  ['extraction', 'evidence_v1', 'section_signals', 'rate_section_present'],
  ['extraction', 'evidence_v1', 'section_signals', 'rate_section_label'],
  ['extraction', 'evidence_v1', 'section_signals', 'rate_section_pages'],
  ['extraction', 'evidence_v1', 'section_signals', 'rate_items_detected'],
  ['extraction', 'evidence_v1', 'section_signals', 'rate_units_detected'],
  ['extraction', 'evidence_v1', 'section_signals', 'unit_price_structure_present'],
  ['extraction', 'evidence_v1', 'section_signals', 'insurance_requirements_present'],
  ['extraction', 'evidence_v1', 'section_signals', 'federal_clause_signals'],
].map((path) => JSON.stringify(path)));

export function isA2DiagnosticSourcePath(path: readonly string[]): boolean {
  return A2_DIAGNOSTIC_SOURCE_PATHS.has(JSON.stringify(path));
}

/** The A2 canonical candidate set: the shared derivation minus P-D diagnostics. */
export function deriveA2FactCandidates(
  params: Parameters<typeof deriveExtractionFactCandidates>[0],
): ReturnType<typeof deriveExtractionFactCandidates> {
  return deriveExtractionFactCandidates(params).filter((candidate) => !isA2DiagnosticSourcePath(candidate.sourcePath));
}

/**
 * Normalize a blob extraction payload into field_key rows.
 * Extracts typed_fields from the payload and creates fact rows
 * that the deterministic rule engine can query.
 */
export function deriveExtractionFactCandidates(params: {
  documentId: string;
  organizationId: string;
  payload: ExtractionBlob;
}): Array<{ fact: ExtractionFactInput; sourcePath: string[] }> {
  const { documentId, organizationId, payload } = params;
  const candidates: Array<{ fact: ExtractionFactInput; sourcePath: string[] }> = [];
  const push = (fact: ExtractionFactInput, sourcePath: string[]) =>
    candidates.push({ fact, sourcePath });

  const typedFields = payload.fields?.typed_fields;
  if (typedFields && typeof typedFields === 'object') {
    const flat = flattenTypedFields(typedFields as TypedFields);
    for (const { key, value, path } of flat) {
      const type = inferType(value);
      push({
        document_id: documentId,
        organization_id: organizationId,
        field_key: key,
        field_type: type,
        value: coerceValue(value, type),
        source: 'heuristic_extraction',
        confidence: 0.7,
      }, ['fields', 'typed_fields', ...path]);
    }
  }

  // Evidence v1: deterministic structured fields + section signals.
  const evidence = payload.extraction?.evidence_v1 ?? null;
  const evidenceFields: Array<[string, unknown, string]> = [];
  if (evidence?.structured_fields && typeof evidence.structured_fields === 'object') {
    for (const [k, v] of Object.entries(evidence.structured_fields)) {
      evidenceFields.push([k, v, 'structured_fields']);
    }
  }
  if (evidence?.section_signals && typeof evidence.section_signals === 'object') {
    for (const [k, v] of Object.entries(evidence.section_signals)) {
      evidenceFields.push([k, v, 'section_signals']);
    }
  }

  for (const [key, value, family] of evidenceFields) {
    if (value === null || value === undefined) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      const joined = value
        .map((x) => (typeof x === 'string' || typeof x === 'number' ? String(x) : ''))
        .filter(Boolean)
        .join(', ');
      if (!joined) continue;
      push({
        document_id: documentId,
        organization_id: organizationId,
        field_key: key,
        field_type: 'text',
        value: joined,
        source: 'evidence_v1',
        confidence: 0.85,
      }, ['extraction', 'evidence_v1', family, key]);
      continue;
    }
    if (typeof value === 'object') continue;
    const type = inferType(value);
    push({
      document_id: documentId,
      organization_id: organizationId,
      field_key: key,
      field_type: type,
      value: coerceValue(value, type),
      source: 'evidence_v1',
      confidence: 0.85,
    }, ['extraction', 'evidence_v1', family, key]);
  }

  const detectedType = payload.fields?.detected_document_type
    || payload.extraction?.detected_document_type;
  if (detectedType) {
    push({
      document_id: documentId,
      organization_id: organizationId,
      field_key: 'document_type',
      field_type: 'text',
      value: detectedType,
      source: 'heuristic_extraction',
      confidence: 0.8,
    }, payload.fields?.detected_document_type
      ? ['fields', 'detected_document_type'] : ['extraction', 'detected_document_type']);
  }

  if (Array.isArray(payload.fields?.rate_mentions) && payload.fields.rate_mentions.length > 0) {
    push({
      document_id: documentId,
      organization_id: organizationId,
      field_key: 'has_rate_mentions',
      field_type: 'boolean',
      value: true,
      source: 'heuristic_extraction',
    }, ['fields', 'rate_mentions']);
  }

  if (Array.isArray(payload.fields?.compliance_mentions) && payload.fields.compliance_mentions.length > 0) {
    push({
      document_id: documentId,
      organization_id: organizationId,
      field_key: 'has_compliance_mentions',
      field_type: 'boolean',
      value: true,
      source: 'heuristic_extraction',
    }, ['fields', 'compliance_mentions']);
  }

  return candidates;
}

export function deriveExtractionFacts(params: Parameters<typeof deriveExtractionFactCandidates>[0]): ExtractionFactInput[] {
  return deriveExtractionFactCandidates(params).map(({ fact }) => fact);
}
