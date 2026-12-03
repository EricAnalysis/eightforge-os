import { z } from 'zod';

export const InvestigationValueTypeSchema = z.enum(['text', 'number', 'date', 'boolean']);
export type InvestigationValueType = z.infer<typeof InvestigationValueTypeSchema>;

/** Scalar fields currently supported by the document correction review surface. */
export const INVESTIGATION_FIELD_TYPES = Object.freeze({
  contract_effective_date: 'date', effective_date: 'date', executed_date: 'date',
  expiration_date: 'date', term_start_date: 'date', term_end_date: 'date',
  invoice_date: 'date', period_start_date: 'date', period_end_date: 'date',
  period_start: 'date', period_end: 'date',
  nte_amount: 'number', billed_amount: 'number',
  contractor_name: 'text', owner_name: 'text', invoice_number: 'text',
} as const satisfies Record<string, InvestigationValueType>);

export function isSupportedInvestigationFieldKey(value: unknown): value is keyof typeof INVESTIGATION_FIELD_TYPES {
  return typeof value === 'string' && Object.hasOwn(INVESTIGATION_FIELD_TYPES, value);
}

export function investigationFieldValueType(fieldKey: keyof typeof INVESTIGATION_FIELD_TYPES): InvestigationValueType {
  return INVESTIGATION_FIELD_TYPES[fieldKey];
}

const EvidenceCitationSchema = z.object({
  documentId: z.string().min(1),
  pageNumber: z.number().int().positive(),
  excerpt: z.string().trim().min(1).max(1_000),
  observationId: z.string().min(1).optional(),
}).strict();

const CandidateSchema = z.object({
  value: z.union([z.string().max(1_000), z.number().finite(), z.boolean()]),
  citations: z.array(EvidenceCitationSchema).min(1).max(5),
  explanation: z.string().trim().min(1).max(2_000),
}).strict();

const BaseResultSchema = z.object({
  fieldKey: z.string().min(1).max(200),
  explanation: z.string().trim().min(1).max(2_000),
  recommendedAction: z.enum([
    'review_source', 'open_correction_editor', 'review_conflict',
    'review_reapproval', 'reprocess_document', 'upload_document',
    'continue_manual_review', 'none',
  ]),
});

export const DocumentInvestigationModelResultSchema = z.discriminatedUnion('classification', [
  BaseResultSchema.extend({
    classification: z.literal('FOUND_CANDIDATE'),
    candidates: z.tuple([CandidateSchema]),
  }).strict(),
  BaseResultSchema.extend({
    classification: z.literal('CONFIRMED_EXISTING'),
    candidates: z.tuple([CandidateSchema]),
  }).strict(),
  BaseResultSchema.extend({
    classification: z.literal('CONFLICTING_EVIDENCE'),
    candidates: z.array(CandidateSchema).min(2).max(5),
  }).strict(),
  BaseResultSchema.extend({
    classification: z.literal('NOT_FOUND_IN_REVIEWED_EVIDENCE'),
    inspectedPages: z.array(z.number().int().positive()).min(1).max(100),
    limitations: z.string().trim().min(1).max(2_000),
  }).strict(),
  BaseResultSchema.extend({
    classification: z.literal('UNAVAILABLE_OR_INCOMPLETE'),
    reason: z.enum(['document_unavailable', 'page_text_unavailable', 'ocr_incomplete',
      'access_refused', 'model_unavailable', 'evidence_retrieval_failed', 'context_limit']),
    inspectedPages: z.array(z.number().int().positive()).max(100),
    limitations: z.string().trim().min(1).max(2_000),
  }).strict(),
]);

export type DocumentInvestigationModelResult = z.infer<typeof DocumentInvestigationModelResultSchema>;

/**
 * Anthropic structured-output companion to the schema above. It is a hint to
 * the provider's generation grammar only; `DocumentInvestigationModelResultSchema`
 * and `verifyDocumentInvestigation` below remain the one verifier, unchanged,
 * and still reject anything this schema lets through.
 *
 * One flat object, not the discriminated union above: the provider's
 * structured-output grammar rejects `oneOf`/`anyOf` unions of fully-typed
 * variants, `uniqueItems`, array `maxItems`, and numeric `minimum`/`maximum`
 * (claude-sonnet-4-6, 2026-11-06 probes; the same constraint applies to every
 * other structured-output JSON Schema this codebase sends the provider).
 * `required` here lists only the fields every classification shares; the
 * per-classification fields (candidates / inspectedPages / limitations /
 * reason) are typed but optional at this layer, so a reply can be well-formed
 * here and still fail downstream with `invalid_result_schema` because it is
 * wrong for its own classification. That downstream check is deliberate, not
 * a gap: this schema cannot express the union, so it never tries to.
 */
export const DOCUMENT_INVESTIGATION_OUTPUT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['classification', 'fieldKey', 'explanation', 'recommendedAction'],
  // Property order is deliberate: the provider emits properties in schema
  // order (observed on every 2026-12-03 paid-run record), so explanation is
  // written before classification and the enum follows the stated reasoning.
  properties: {
    fieldKey: { type: 'string', minLength: 1, maxLength: 200 },
    explanation: { type: 'string', minLength: 1, maxLength: 2_000 },
    classification: { type: 'string', enum: [
      'FOUND_CANDIDATE', 'CONFIRMED_EXISTING', 'CONFLICTING_EVIDENCE',
      'NOT_FOUND_IN_REVIEWED_EVIDENCE', 'UNAVAILABLE_OR_INCOMPLETE',
    ] },
    recommendedAction: { type: 'string', enum: [
      'review_source', 'open_correction_editor', 'review_conflict',
      'review_reapproval', 'reprocess_document', 'upload_document',
      'continue_manual_review', 'none',
    ] },
    candidates: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object', additionalProperties: false,
        required: ['value', 'citations', 'explanation'],
        properties: {
          value: { type: ['string', 'number', 'boolean'] },
          explanation: { type: 'string', minLength: 1, maxLength: 2_000 },
          citations: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object', additionalProperties: false,
              required: ['documentId', 'pageNumber', 'excerpt'],
              properties: {
                documentId: { type: 'string', minLength: 1 },
                pageNumber: { type: 'integer' },
                excerpt: { type: 'string', minLength: 1, maxLength: 1_000 },
                observationId: { type: 'string', minLength: 1 },
              },
            },
          },
        },
      },
    },
    inspectedPages: { type: 'array', minItems: 1, items: { type: 'integer' } },
    limitations: { type: 'string', minLength: 1, maxLength: 2_000 },
    reason: { type: 'string', enum: [
      'document_unavailable', 'page_text_unavailable', 'ocr_incomplete',
      'access_refused', 'model_unavailable', 'evidence_retrieval_failed', 'context_limit',
    ] },
  },
} as const;

export type InvestigationPage = Readonly<{
  pageNumber: number;
  text: string;
  sourceMethod: string;
  observationIds?: readonly string[];
}>;

export type InvestigationScope = Readonly<{
  projectId: string;
  documentId: string;
  sourceSha256: string;
  sourceArtifactId: string | null;
  sourceIsCurrent: boolean;
  fieldKey: string;
  valueType: InvestigationValueType;
  machineValue: string | number | boolean | null;
  /** Effective reviewed value only; a held correction must not be passed here. */
  effectiveCorrection: string | number | boolean | null;
  pages: readonly InvestigationPage[];
}>;

/** The value already on record that CONFIRMED_EXISTING / FOUND_CANDIDATE are judged against. */
export function investigationExistingValue(
  scope: Pick<InvestigationScope, 'machineValue' | 'effectiveCorrection'>,
): string | number | boolean | null {
  return scope.effectiveCorrection ?? scope.machineValue;
}

export type VerifiedDocumentInvestigation = Readonly<{
  result: DocumentInvestigationResult;
  projectId: string;
  documentId: string;
  sourceSha256: string;
  sourceArtifactId: string | null;
  sourceIsCurrent: boolean;
  evidenceVerified: true;
}>;

export type DocumentInvestigationResult = Readonly<{
  status: DocumentInvestigationModelResult['classification'];
  fieldKey: string;
  candidates: readonly Readonly<{
    value: string | number | boolean;
    documentId: string;
    pageNumber: number;
    excerpt: string;
    observationId?: string;
    explanation: string;
  }>[];
  explanation: string;
  recommendedAction: DocumentInvestigationModelResult['recommendedAction'];
  coverage: Readonly<{ inspectedPages: readonly number[]; limitations: string | null }>;
  sourceSha256: string;
  sourceArtifactId: string | null;
  sourceIsCurrent: boolean;
}>;

export type InvestigationVerification =
  | Readonly<{ ok: true; investigation: VerifiedDocumentInvestigation }>
  | Readonly<{ ok: false; reason: string }>;

/** Only whitespace/case normalization is allowed. No fuzzy or semantic citation match. */
export function normalizeInvestigationExcerpt(value: string): string {
  return value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLocaleLowerCase('en-US');
}

function valueMatchesType(value: string | number | boolean, type: InvestigationValueType): boolean {
  if (type === 'text') return typeof value === 'string' && value.trim().length > 0;
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'boolean') return typeof value === 'boolean';
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value)
    && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

function sameValue(left: string | number | boolean, right: string | number | boolean): boolean {
  return typeof left === typeof right && (typeof left === 'string'
    ? normalizeInvestigationExcerpt(left) === normalizeInvestigationExcerpt(right as string)
    : left === right);
}

/** Bounded literal forms only; this does not infer a value from surrounding prose. */
export function valueAppearsInInvestigationExcerpt(
  value: string | number | boolean,
  type: InvestigationValueType,
  excerpt: string,
): boolean {
  const normalized = normalizeInvestigationExcerpt(excerpt);
  if (type === 'date' && typeof value === 'string') {
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    const longMonth = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' }).format(date).toLowerCase();
    const shortMonth = longMonth.slice(0, 3);
    const forms = [value, `${month}/${day}/${year}`, `${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}/${year}`,
      `${longMonth} ${day}, ${year}`, `${shortMonth} ${day}, ${year}`];
    return forms.some((form) => normalized.includes(normalizeInvestigationExcerpt(form)));
  }
  if (type === 'number' && typeof value === 'number') {
    const forms = [String(value), value.toLocaleString('en-US'),
      value.toFixed(2), value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })];
    return forms.some((form) => {
      let index = normalized.indexOf(form);
      while (index >= 0) {
        const before = normalized[index - 1] ?? '';
        const after = normalized[index + form.length] ?? '';
        if (!/[\d.,]/u.test(before) && !/[\d.,]/u.test(after)) return true;
        index = normalized.indexOf(form, index + 1);
      }
      return false;
    });
  }
  if (type === 'boolean' && typeof value === 'boolean') {
    return new RegExp(`\\b${value ? 'true' : 'false'}\\b`, 'u').test(normalized);
  }
  return typeof value === 'string' && normalized.includes(normalizeInvestigationExcerpt(value));
}

/** Verify a model result against the exact bounded evidence supplied in this request. */
export function verifyDocumentInvestigation(
  raw: unknown,
  scope: InvestigationScope,
): InvestigationVerification {
  const parsed = DocumentInvestigationModelResultSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: 'invalid_result_schema' };
  const result = parsed.data;
  if (result.fieldKey !== scope.fieldKey || !isSupportedInvestigationFieldKey(scope.fieldKey)) {
    return { ok: false, reason: 'unsupported_field_key' };
  }
  if (scope.valueType !== investigationFieldValueType(scope.fieldKey)) {
    return { ok: false, reason: 'unsupported_value_type' };
  }
  if (!scope.projectId || !scope.documentId || !/^[a-f0-9]{64}$/iu.test(scope.sourceSha256)) {
    return { ok: false, reason: 'invalid_source_scope' };
  }
  const pages = new Map(scope.pages.map((page) => [page.pageNumber, page]));
  if (pages.size !== scope.pages.length || scope.pages.some((page) => !Number.isInteger(page.pageNumber)
    || page.pageNumber <= 0)) return { ok: false, reason: 'invalid_supplied_pages' };

  if ('candidates' in result) {
    for (const candidate of result.candidates) {
      if (!valueMatchesType(candidate.value, scope.valueType)) {
        return { ok: false, reason: 'unsupported_value_type' };
      }
      for (const citation of candidate.citations) {
        if (citation.documentId !== scope.documentId) return { ok: false, reason: 'citation_outside_document_scope' };
        const page = pages.get(citation.pageNumber);
        if (!page) return { ok: false, reason: 'invalid_page_reference' };
        if (!normalizeInvestigationExcerpt(page.text).includes(normalizeInvestigationExcerpt(citation.excerpt))) {
          return { ok: false, reason: 'unsupported_excerpt' };
        }
        if (!valueAppearsInInvestigationExcerpt(candidate.value, scope.valueType, citation.excerpt)) {
          return { ok: false, reason: 'value_not_in_cited_excerpt' };
        }
        if (citation.observationId && !page.observationIds?.includes(citation.observationId)) {
          return { ok: false, reason: 'unsupported_observation' };
        }
      }
    }
    if (result.classification === 'CONFLICTING_EVIDENCE'
      && new Set(result.candidates.map((candidate) => JSON.stringify(candidate.value))).size < 2) {
      return { ok: false, reason: 'conflict_values_not_distinct' };
    }
    const effective = investigationExistingValue(scope);
    if (result.classification === 'CONFIRMED_EXISTING'
      && (effective === null || !sameValue(result.candidates[0].value, effective))) {
      return { ok: false, reason: 'confirmed_value_mismatch' };
    }
    if (result.classification === 'FOUND_CANDIDATE'
      && effective !== null && sameValue(result.candidates[0].value, effective)) {
      return { ok: false, reason: 'duplicate_existing_value' };
    }
  } else {
    if (result.inspectedPages.some((page) => !pages.has(page))) {
      return { ok: false, reason: 'unexamined_page_claimed' };
    }
    if (result.classification === 'NOT_FOUND_IN_REVIEWED_EVIDENCE'
      && result.inspectedPages.some((page) => !pages.get(page)?.text.trim())) {
      return { ok: false, reason: 'unreadable_page_claimed_examined' };
    }
  }
  const candidates = 'candidates' in result
    ? result.candidates.flatMap((candidate) => candidate.citations.map((citation) => ({
      value: candidate.value, documentId: citation.documentId, pageNumber: citation.pageNumber,
      excerpt: citation.excerpt, ...(citation.observationId ? { observationId: citation.observationId } : {}),
      explanation: candidate.explanation,
    }))) : [];
  const publicResult: DocumentInvestigationResult = {
    status: result.classification, fieldKey: result.fieldKey, candidates,
    explanation: result.explanation, recommendedAction: result.recommendedAction,
    coverage: {
      inspectedPages: 'inspectedPages' in result ? result.inspectedPages
        : [...new Set(candidates.map((candidate) => candidate.pageNumber))].sort((a, b) => a - b),
      limitations: 'limitations' in result ? result.limitations : null,
    },
    sourceSha256: scope.sourceSha256, sourceArtifactId: scope.sourceArtifactId,
    sourceIsCurrent: scope.sourceIsCurrent,
  };
  return { ok: true, investigation: {
    result: publicResult, projectId: scope.projectId, documentId: scope.documentId,
    sourceSha256: scope.sourceSha256, sourceArtifactId: scope.sourceArtifactId,
    sourceIsCurrent: scope.sourceIsCurrent, evidenceVerified: true,
  } };
}
