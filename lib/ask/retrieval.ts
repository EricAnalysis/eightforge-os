import { reviewValueMayApply } from '@/lib/factReviewAuthority';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  loadCurrentSourceShaByDocumentId, sourceBoundDecisions,
} from '@/lib/server/currentSourceIdentity';
import { A2AuthorityUnavailable, guardedA2ServingEnabled, readGuardedA2DocumentFacts, readGuardedA2DocumentRead } from '@/lib/server/guardedA2FactRead';
import { resolveContractCeilingSource, resolveDocumentPrecedence } from '@/lib/documentPrecedence';
import { loadContractCeilingPrecedence, loadProjectDocumentPrecedenceSnapshot } from '@/lib/server/documentPrecedence';
import { summaryEvidenceDependentDocumentIds, type CurrentGenerationState, type CurrentSummaryEvidence } from '@/lib/validationSummarySource';
import { canonicalEffectiveFactKey } from '@/lib/effectiveFacts';
import { resolveActiveExtractionFacts, type ActiveExtractionFactConflict } from '@/lib/extraction/activeFactConflicts';
import { isMissingProjectIdColumnError } from '@/lib/isMissingProjectIdColumnError';
import { buildAskRelationships, detectReasoningCase, type AskReasoningCase } from '@/lib/ask/reasoning';
import { buildValidatorContext } from '@/lib/ask/validatorIntegration';
import { resolveCanonicalProjectValidationSnapshot } from '@/lib/projectFacts';
import { buildProjectExecutionSummary } from '@/lib/execution/executionSummary';
import type { ProjectExecutionItemRow } from '@/lib/executionItems';
import type {
  AskDocument,
  AskProjectRecord,
  ClassifiedQuestion,
  DecisionRecord,
  RetrievalResult,
  StructuredFact,
  ValidatorFinding,
} from '@/lib/ask/types';
import {
  isDocumentFactAnchorsTableUnavailableError,
  type DocumentFactAnchorRow,
} from '@/lib/documentFactAnchors';
import {
  isDocumentFactOverridesTableUnavailableError,
  type DocumentFactOverrideRow,
} from '@/lib/documentFactOverrides';
import {
  isDocumentFactReviewsTableUnavailableError,
  type DocumentFactReviewRow,
} from '@/lib/documentFactReviews';

type ExtractionFactRow = {
  id: string;
  document_id: string;
  field_key: string;
  source?: string | null;
  status?: string;
  field_type: string | null;
  field_value_text: string | null;
  field_value_number: number | null;
  field_value_date: string | null;
  field_value_boolean: boolean | null;
  confidence: number | null;
  created_at: string;
  documents?: {
    id: string;
    project_id: string;
    organization_id: string;
    title: string | null;
    name: string;
  } | Array<{
    id: string;
    project_id: string;
    organization_id: string;
    title: string | null;
    name: string;
  }> | null;
};

function isContractCeilingField(fieldKey: string): boolean {
  const key = canonicalEffectiveFactKey(fieldKey);
  return key === 'nte_amount' || key === 'contract_ceiling';
}

async function guardedProjectExtractionRows(params: {
  admin: SupabaseClient;
  orgId: string;
  projectId: string;
  fieldKeys?: readonly string[];
  ceilingPrecedence: Parameters<typeof resolveContractCeilingSource>[0] | null;
}): Promise<ExtractionFactRow[]> {
  const { data: documents, error } = await params.admin.from('documents')
    .select('id, project_id, organization_id, title, name')
    .eq('organization_id', params.orgId)
    .eq('project_id', params.projectId)
    .limit(1001);
  if (error || !documents || documents.length >= 1001) {
    throw new Error(`Failed to load complete project documents for A2 authority: ${error?.message ?? 'row bound'}`);
  }
  const results = await Promise.all(documents.map(async (document) => {
    const facts = await readGuardedA2DocumentFacts(document.id).catch((error: unknown) => {
      // A document whose guarded generation holds contributes no machine
      // facts. A transport failure or invalid read still fails the lookup.
      if (error instanceof A2AuthorityUnavailable && [
        'not_found', 'shadow', 'uninitialized', 'pending', 'stale', 'failed',
        'pending_evidence_review', 'evidence_qualified_partial',
      ].includes(error.status)) return [];
      throw error;
    });
    return facts.filter((fact) => !params.fieldKeys || params.fieldKeys.includes(fact.field_key))
      .map((fact) => ({ ...fact, documents: document }));
  }));
  const rows = results.flat() as ExtractionFactRow[];
  const ceiling = params.ceilingPrecedence && resolveContractCeilingSource(params.ceilingPrecedence, (id) => {
    const amounts = rows.filter((row) => row.document_id === id && row.field_key === 'nte_amount');
    return amounts.length === 1 ? amounts[0].field_value_number : null;
  });
  return rows.filter((row) => !isContractCeilingField(row.field_key ?? '')
    || (ceiling?.status === 'selected' && row.document_id === ceiling.documentId && row.field_key === 'nte_amount'));
}

type ProjectValidationFindingRow = {
  id: string;
  run_id: string;
  rule_id: string;
  category: string;
  severity: 'critical' | 'warning' | 'info';
  status: string;
  subject_type: string;
  subject_id: string;
  field: string | null;
  expected: string | null;
  actual: string | null;
  blocked_reason: string | null;
  linked_decision_id: string | null;
  linked_action_id: string | null;
  created_at: string;
  updated_at: string;
};

type ProjectValidationEvidenceRow = {
  id: string;
  finding_id: string;
  source_document_id: string | null;
  source_page: number | null;
  fact_id: string | null;
  field_name: string | null;
  field_value: string | null;
  note: string | null;
};

type ProjectValidationRunRow = {
  id: string;
  run_at: string;
  completed_at: string | null;
};

type DecisionRow = {
  id: string;
  project_id?: string | null;
  document_id: string | null;
  title: string;
  summary: string | null;
  severity: string;
  status: string;
  confidence: number | null;
  created_at: string;
  last_detected_at: string | null;
  due_at: string | null;
  details: Record<string, unknown> | null;
  documents?: {
    id: string;
    title: string | null;
    name: string;
  } | Array<{
    id: string;
    title: string | null;
    name: string;
  }> | null;
};

type DocumentRow = {
  id: string;
  title: string | null;
  name: string;
  document_type: string | null;
  processing_status: string | null;
  created_at: string;
  processed_at: string | null;
};

type DocumentFactsViewRow = Record<string, unknown>;

const FACT_FIELD_ALIASES: Array<{
  phrases: string[];
  fieldKeys: string[];
}> = [
  {
    phrases: ['contract ceiling', 'ceiling amount', 'not to exceed', 'nte'],
    fieldKeys: ['contract_ceiling', 'nte_amount'],
  },
  {
    phrases: ['billed amount', 'invoice amount', 'amount due', 'invoice total'],
    fieldKeys: ['total_billed', 'billed_amount', 'invoice_total', 'total_amount', 'current_amount_due'],
  },
  {
    phrases: ['approved amount', 'recommended amount', 'payment recommendation'],
    fieldKeys: ['approved_amount', 'recommended_amount'],
  },
  {
    phrases: ['contractor', 'vendor', 'payee'],
    fieldKeys: ['contractor_name', 'vendor_name'],
  },
  {
    phrases: ['invoice number', 'invoice reference'],
    fieldKeys: ['invoice_number', 'invoice_reference'],
  },
];

const REASONING_FIELD_KEYS: Record<AskReasoningCase, string[]> = {
  ceiling_vs_billed: [
    'contract_ceiling',
    'nte_amount',
    'total_billed',
    'billed_amount',
    'invoice_total',
    'total_amount',
    'current_amount_due',
  ],
  contractor_mismatch: [
    'contractor_name',
    'vendor_name',
  ],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function firstRelation<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^a-z0-9$%/. ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function humanizeLabel(value: string): string {
  return value
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeConfidence(value: number | null | undefined, fallback = 55): number {
  if (value == null || Number.isNaN(value)) return fallback;
  if (value <= 1) return Math.round(value * 100);
  return Math.round(value);
}

function extractionValue(row: ExtractionFactRow): string | number | null {
  if (row.field_value_number != null) return row.field_value_number;
  if (row.field_value_text != null) return row.field_value_text;
  if (row.field_value_date != null) return row.field_value_date;
  if (row.field_value_boolean != null) return row.field_value_boolean ? 'Yes' : 'No';
  return null;
}

function overrideValue(value: unknown): string | number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (isRecord(value)) {
    const scalar = value.value ?? value.raw ?? value.text ?? value.amount;
    return overrideValue(scalar);
  }
  return null;
}

function selectFactAlias(question: ClassifiedQuestion): {
  fieldKeys: string[];
  phrases: string[];
} {
  const normalized = normalizeText(question.originalQuestion);
  const matches = FACT_FIELD_ALIASES.filter((alias) =>
    alias.phrases.some((phrase) => normalized.includes(phrase)),
  );

  return {
    fieldKeys: Array.from(new Set(matches.flatMap((alias) => alias.fieldKeys))),
    phrases: Array.from(new Set(matches.flatMap((alias) => alias.phrases))),
  };
}

function scoreMatch(params: {
  text: string;
  keywords: string[];
  exactTerms?: string[];
  preferredFieldKeys?: string[];
}): number {
  const haystack = normalizeText(params.text);
  if (!haystack) return 0;

  let score = 0;

  for (const term of params.exactTerms ?? []) {
    if (term && haystack.includes(normalizeText(term))) {
      score += 28;
    }
  }

  for (const keyword of params.keywords) {
    if (!keyword) continue;
    if (haystack.includes(normalizeText(keyword))) {
      score += keyword.length > 5 ? 16 : 12;
    }
  }

  for (const fieldKey of params.preferredFieldKeys ?? []) {
    if (haystack.includes(normalizeText(fieldKey))) {
      score += 24;
    }
  }

  return score;
}

function sortByScore<T>(rows: Array<{ score: number; row: T }>): T[] {
  return rows
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score)
    .map((entry) => entry.row);
}

function rankFacts(params: {
  facts: StructuredFact[];
  question: ClassifiedQuestion;
  alias?: ReturnType<typeof selectFactAlias>;
}): StructuredFact[] {
  const alias = params.alias ?? selectFactAlias(params.question);

  return sortByScore(
    params.facts.map((fact) => {
      const baseScore = scoreMatch({
        text: factSearchText(fact),
        keywords: params.question.keywords,
        exactTerms: alias.phrases,
        preferredFieldKeys: alias.fieldKeys,
      });

      return {
        row: fact,
        score: baseScore > 0 ? baseScore + factSourceRankBoost(fact) : 0,
      };
    }),
  );
}

function factSourceRankBoost(fact: StructuredFact): number {
  switch (fact.sourceKind) {
    case 'canonical_project_fact':
      return 64;
    case 'human_override':
      return 58;
    case 'human_review':
      return 54;
    case 'document_fact':
      return 46;
    default:
      return 0;
  }
}

function structuredFactsSourceForFact(
  fact: StructuredFact | undefined,
): 'canonical_project_facts' | 'document_facts' | 'document_extractions' {
  if (fact?.sourceKind === 'canonical_project_fact') return 'canonical_project_facts';
  if (
    fact?.sourceKind === 'human_override' ||
    fact?.sourceKind === 'human_review' ||
    fact?.sourceKind === 'document_fact'
  ) {
    return 'document_facts';
  }
  return 'document_extractions';
}

function factSearchText(row: StructuredFact): string {
  return [
    row.label,
    row.fieldKey,
    String(row.value),
    row.documentName,
  ]
    .filter(Boolean)
    .join(' ');
}

function mapDocumentFactsRows(rows: DocumentFactsViewRow[]): StructuredFact[] {
  return rows
    .map((row): StructuredFact | null => {
      const value = overrideValue(
        row.value
        ?? row.value_json
        ?? row.value_number
        ?? row.value_text
        ?? row.raw_value
        ?? null,
      );
      const documentId = readString(row.document_id) ?? readString(row.extracted_from);
      const label = readString(row.label) ?? readString(row.field_key);
      const fieldKey = readString(row.field_key) ?? label;
      if (value == null || !documentId || !label || !fieldKey) return null;

      return {
        id: readString(row.id) ?? `${documentId}:${fieldKey}`,
        label: humanizeLabel(label),
        value,
        unit: readString(row.unit) ?? undefined,
        extractedFrom: documentId,
        documentName: readString(row.document_name) ?? undefined,
        page:
          typeof row.page === 'number'
            ? row.page
            : typeof row.page_number === 'number'
              ? row.page_number
              : undefined,
        confidence: normalizeConfidence(
          typeof row.confidence === 'number' ? row.confidence : null,
        ),
        timestamp:
          readString(row.timestamp)
          ?? readString(row.created_at)
          ?? new Date(0).toISOString(),
        anchorId: readString(row.anchor_id) ?? undefined,
        factId: readString(row.fact_id) ?? readString(row.id) ?? undefined,
        fieldKey,
        sourceKind: 'document_fact',
        sourceLabel: 'Canonical document fact',
      };
    })
    .filter((row): row is StructuredFact => row != null);
}

/**
 * V1 final closure (Codex G-01) and acceptance (V1-A3): the stored summary's
 * contract ceiling is current evidence only while the evidence set its run
 * recorded is current — the same winning contract (the precedence resolver,
 * not eligibility alone), the same contributing contract and amendments, the
 * same relationships and sources and, under guarded serving, the same complete
 * A2 generation for every document it depends on. Otherwise it is history and
 * is not offered as the governing contract's value. A failed read is no
 * evidence (fail closed).
 */
async function currentSummaryEvidence(admin: SupabaseClient, orgId: string, project: AskProjectRecord):
  Promise<CurrentSummaryEvidence | null> {
  try {
    const precedence = await loadContractCeilingPrecedence(admin, { organizationId: orgId, projectId: project.id });
    const guardedServing = guardedA2ServingEnabled();
    let generations: Map<string, CurrentGenerationState> | null = null;
    if (guardedServing) {
      generations = new Map();
      for (const documentId of summaryEvidenceDependentDocumentIds(project.validationSummary)) {
        try {
          const read = await readGuardedA2DocumentRead(documentId);
          generations.set(documentId, { status: 'complete', publicationId: read.publicationId, generationId: read.generationId });
        } catch (error) {
          generations.set(documentId, { status: error instanceof A2AuthorityUnavailable ? error.status : 'read_failed',
            publicationId: null, generationId: null });
        }
      }
    }
    return { documents: precedence.documents, relationships: precedence.relationships,
      ceilingQualifications: precedence.ceilingQualifications,
      ceilingQualificationsUnavailable: precedence.ceilingQualificationsUnavailable,
      servingMode: guardedServing ? 'guarded' : 'legacy', generations };
  } catch {
    return null;
  }
}

function currentCeilingPrecedence(evidence: CurrentSummaryEvidence | null) {
  if (!evidence) return null;
  return {
    families: resolveDocumentPrecedence({ documents: [...evidence.documents], relationships: [...evidence.relationships] }),
    relationships: evidence.relationships,
    ceilingQualifications: evidence.ceilingQualifications,
    ceilingQualificationsUnavailable: evidence.ceilingQualificationsUnavailable,
  };
}

function buildCanonicalProjectFacts(project: AskProjectRecord, currentEvidence: CurrentSummaryEvidence | null): StructuredFact[] {
  const snapshot = resolveCanonicalProjectValidationSnapshot({
    validationStatus: project.validationStatus,
    validationSummary: project.validationSummary,
    currentEvidence,
  });
  const timestamp = snapshot.facts.last_run_at ?? new Date(0).toISOString();
  const projectSourceId = `project:${project.id}`;
  const projectLabel = `${project.name} project truth`;
  const facts: StructuredFact[] = [];

  if (snapshot.facts.nte_amount != null) {
    const sourceDocumentId = snapshot.facts.contract_document_id ?? projectSourceId;
    facts.push({
      id: `${projectSourceId}:nte_amount`,
      label: 'Contract ceiling (NTE)',
      value: snapshot.facts.nte_amount,
      extractedFrom: sourceDocumentId,
      documentName: snapshot.facts.contract_document_id ? 'Governing contract' : projectLabel,
      confidence: 96,
      timestamp,
      factId: `${projectSourceId}:nte_amount`,
      fieldKey: 'nte_amount',
      sourceKind: 'canonical_project_fact',
      sourceLabel: 'Canonical project validation snapshot',
    });
  }

  if (snapshot.facts.total_billed != null) {
    facts.push({
      id: `${projectSourceId}:total_billed`,
      label: 'Project invoice total rollup',
      value: snapshot.facts.total_billed,
      extractedFrom: projectSourceId,
      documentName: projectLabel,
      confidence: 96,
      timestamp,
      factId: `${projectSourceId}:total_billed`,
      fieldKey: 'total_billed',
      sourceKind: 'canonical_project_fact',
      sourceLabel: 'Canonical project validation snapshot',
    });
  }

  for (const [index, invoice] of snapshot.invoice_summaries.entries()) {
    if (invoice.billed_amount == null) continue;
    const invoiceNumber = invoice.invoice_number ?? `invoice-${index + 1}`;
    facts.push({
      id: `${projectSourceId}:invoice:${invoiceNumber}:billed_amount`,
      label: `Invoice ${invoiceNumber} contribution`,
      value: invoice.billed_amount,
      extractedFrom: projectSourceId,
      documentName: projectLabel,
      confidence: 94,
      timestamp,
      factId: `${projectSourceId}:invoice:${invoiceNumber}:billed_amount`,
      fieldKey: 'invoice_total',
      sourceKind: 'canonical_project_fact',
      sourceLabel: 'Canonical project invoice rollup lineage',
    });
  }

  return facts;
}

function decisionSearchText(row: DecisionRecord): string {
  return [
    row.title,
    row.summary,
    row.severity,
    row.status,
    row.documentName,
    row.details ? JSON.stringify(row.details) : null,
  ]
    .filter(Boolean)
    .join(' ');
}

function documentSearchText(row: AskDocument): string {
  return [
    row.title,
    row.documentName,
    row.documentType,
    row.processingStatus,
    row.snippet,
  ]
    .filter(Boolean)
    .join(' ');
}

function findingSearchText(row: ValidatorFinding): string {
  return [
    row.description,
    row.blockedReason,
    row.category,
    row.documentName,
    row.snippet,
  ]
    .filter(Boolean)
    .join(' ');
}

async function loadFactEnhancements(params: {
  admin: SupabaseClient;
  orgId: string;
  facts: StructuredFact[];
}): Promise<StructuredFact[]> {
  if (params.facts.length === 0) return params.facts;

  const documentIds = Array.from(new Set(params.facts.map((fact) => fact.extractedFrom)));
  const fieldKeys = Array.from(
    new Set(
      params.facts
        .map((fact) => fact.fieldKey)
        .filter((value): value is string => Boolean(value)),
    ),
  );

  const [overridesResult, reviewsResult, anchorsResult] = await Promise.all([
    params.admin
      .from('document_fact_overrides')
      .select('id, document_id, field_key, value_json, raw_value, created_at, is_active, reviewed_source_sha256')
      .eq('organization_id', params.orgId)
      .eq('is_active', true)
      .in('document_id', documentIds)
      .in('field_key', fieldKeys),
    params.admin
      .from('document_fact_reviews')
      .select('id, document_id, field_key, review_status, reviewed_value_json, reviewed_at, notes, reviewed_source_sha256')
      .eq('organization_id', params.orgId)
      .in('document_id', documentIds)
      .in('field_key', fieldKeys)
      .order('reviewed_at', { ascending: false }),
    params.admin
      .from('document_fact_anchors')
      .select('id, document_id, field_key, page_number, snippet, quote_text, is_primary, created_at')
      .eq('organization_id', params.orgId)
      .in('document_id', documentIds)
      .in('field_key', fieldKeys)
      .order('is_primary', { ascending: false })
      .order('created_at', { ascending: false }),
  ]);

  // V1 final closure (Audit B): only decisions bound to the document's current source are current.
  const currentShaByDocumentId = await loadCurrentSourceShaByDocumentId(params.admin, params.orgId, documentIds);
  const overrides = isDocumentFactOverridesTableUnavailableError(overridesResult.error)
    ? []
    : sourceBoundDecisions((overridesResult.data ?? []) as DocumentFactOverrideRow[], currentShaByDocumentId);
  const reviews = isDocumentFactReviewsTableUnavailableError(reviewsResult.error)
    ? []
    : sourceBoundDecisions((reviewsResult.data ?? []) as DocumentFactReviewRow[], currentShaByDocumentId);
  const anchors = isDocumentFactAnchorsTableUnavailableError(anchorsResult.error)
    ? []
    : ((anchorsResult.data ?? []) as DocumentFactAnchorRow[]);

  const overrideByKey = new Map<string, DocumentFactOverrideRow>();
  const reviewByKey = new Map<string, DocumentFactReviewRow>();
  const anchorByKey = new Map<string, DocumentFactAnchorRow>();

  for (const row of overrides) {
    overrideByKey.set(`${row.document_id}:${row.field_key}`, row);
  }

  for (const row of reviews) {
    const key = `${row.document_id}:${row.field_key}`;
    if (!reviewByKey.has(key)) {
      reviewByKey.set(key, row);
    }
  }

  for (const row of anchors) {
    const key = `${row.document_id}:${row.field_key}`;
    if (!anchorByKey.has(key)) {
      anchorByKey.set(key, row);
    }
  }

  const machineValuesByKey = new Map<string, unknown[]>();
  for (const fact of params.facts) {
    if (!fact.fieldKey) continue;
    const key = `${fact.extractedFrom}:${fact.fieldKey}`;
    machineValuesByKey.set(key, [...(machineValuesByKey.get(key) ?? []), fact.value]);
  }

  return params.facts.map((fact) => {
    const key = fact.fieldKey ? `${fact.extractedFrom}:${fact.fieldKey}` : null;
    const override = key ? overrideByKey.get(key) ?? null : null;
    const review = key ? reviewByKey.get(key) ?? null : null;
    const anchor = key ? anchorByKey.get(key) ?? null : null;
    const overriddenValue = override ? overrideValue(override.value_json) ?? override.raw_value : null;
    // A source-current transcription does not qualify a guarded monetary limit.
    const guardedCeiling = guardedA2ServingEnabled() && isContractCeilingField(fact.fieldKey ?? fact.label);
    // V1 R-10: a review never supplies a value; a confirmation may only
    // re-affirm the value already on the fact.
    const acceptedReview = !guardedCeiling && review && reviewValueMayApply({
      reviewStatus: review.review_status, reviewedValue: review.reviewed_value_json,
      machineValues: key ? machineValuesByKey.get(key) ?? [fact.value] : [fact.value],
    }) ? review : null;
    const reviewedValue = acceptedReview ? overrideValue(acceptedReview.reviewed_value_json) : null;

    return {
      ...fact,
      value: overriddenValue ?? reviewedValue ?? fact.value,
      sourceKind: override && overriddenValue != null
        ? 'human_override'
        : acceptedReview && reviewedValue != null
          ? 'human_review'
          : fact.sourceKind,
      sourceLabel: override && overriddenValue != null
        ? 'Manual override'
        : acceptedReview && reviewedValue != null
          ? 'Reviewed document fact'
          : fact.sourceLabel,
      reviewStatus: review?.review_status ?? fact.reviewStatus,
      overrideId: override?.id ?? fact.overrideId,
      confidence: override && overriddenValue != null
        ? 100
        : acceptedReview && reviewedValue != null
          ? Math.max(fact.confidence, 95)
          : fact.confidence,
      timestamp: override?.created_at ?? acceptedReview?.reviewed_at ?? fact.timestamp,
      page: anchor?.page_number ?? fact.page,
      anchorId: anchor?.id ?? fact.anchorId,
    };
  });
}

function askFactKey(documentId: string, fieldKey: string): string {
  return `${documentId}:${canonicalEffectiveFactKey(fieldKey)}`;
}

/** Keep observations inspectable while withholding every effective machine fallback. */
async function resolveAskMachineFacts(params: {
  admin: SupabaseClient;
  orgId: string;
  rows: ExtractionFactRow[];
  facts: StructuredFact[];
}): Promise<{ facts: StructuredFact[]; conflicts: ActiveExtractionFactConflict[] }> {
  const { conflicts } = resolveActiveExtractionFacts(params.rows);
  const projectFacts = params.facts.filter((fact) => fact.extractedFrom.startsWith('project:'));
  const documentFacts = params.facts.filter((fact) => !fact.extractedFrom.startsWith('project:'));
  const enhanced = [...projectFacts, ...await loadFactEnhancements({ ...params, facts: documentFacts })];
  // V1 R-10: only a source-bound correction resolves a conflict. A review
  // never selects among conflicting machine values.
  const humanKeys = new Set(enhanced
    .filter((fact) => fact.sourceKind === 'human_override')
    .map((fact) => askFactKey(fact.extractedFrom, fact.fieldKey ?? fact.label)));
  const unresolved = conflicts.filter((conflict) => !humanKeys.has(askFactKey(conflict.documentId ?? '', conflict.fieldKey)));
  const conflictKeys = new Set(conflicts.map((conflict) => askFactKey(conflict.documentId ?? '', conflict.fieldKey)));
  const unique = new Map<string, StructuredFact>();
  // Preserve the existing stable ranking/lineage order for non-conflicting facts.
  for (const fact of enhanced) {
    const key = askFactKey(fact.extractedFrom, fact.fieldKey ?? fact.label);
    if (conflictKeys.has(key) && fact.sourceKind !== 'human_override') continue;
    const identity = `${key}:${fact.sourceKind}:${JSON.stringify(fact.value)}`;
    if (!unique.has(identity)) unique.set(identity, fact);
  }
  return { facts: [...unique.values()], conflicts: unresolved };
}

async function loadStructuredFacts(params: {
  admin: SupabaseClient;
  projectId: string;
  orgId: string;
  question: ClassifiedQuestion;
  project: AskProjectRecord;
}): Promise<{
  source: 'canonical_project_facts' | 'document_facts' | 'document_extractions';
  facts: StructuredFact[];
  conflicts: ActiveExtractionFactConflict[];
}> {
  const alias = selectFactAlias(params.question);
  const evidence = await currentSummaryEvidence(params.admin, params.orgId, params.project);
  const canonicalFacts = buildCanonicalProjectFacts(params.project, evidence);
  const documentFactsResult = await params.admin
    .from('document_facts')
    .select('*')
    .eq('organization_id', params.orgId)
    .eq('project_id', params.projectId)
    .limit(400);
  const documentFacts = documentFactsResult.error
    ? []
    : mapDocumentFactsRows((documentFactsResult.data ?? []) as DocumentFactsViewRow[])
      .filter((fact) => !guardedA2ServingEnabled() || !isContractCeilingField(fact.fieldKey ?? fact.label));

  const extractionResult = guardedA2ServingEnabled()
    ? { data: await guardedProjectExtractionRows({ ...params, ceilingPrecedence: currentCeilingPrecedence(evidence) }), error: null }
    : await params.admin
    .from('document_extractions')
    .select(
      'id, document_id, field_key, field_type, field_value_text, field_value_number, field_value_date, field_value_boolean, source, status, confidence, created_at, documents!inner(id, project_id, organization_id, title, name)',
    )
    .eq('organization_id', params.orgId)
    .eq('status', 'active')
    .not('field_key', 'is', null)
    .eq('documents.project_id', params.projectId)
    .eq('documents.organization_id', params.orgId)
    .limit(500);

  if (extractionResult.error) {
    throw new Error(`Failed to load structured facts: ${extractionResult.error.message}`);
  }
  if ((extractionResult.data?.length ?? 0) >= 500) {
    throw new Error('Structured extraction facts reached the read bound; complete conflict verification requires review.');
  }

  const mapped = ((extractionResult.data ?? []) as ExtractionFactRow[])
    .filter((row) => row.status == null || row.status === 'active')
    .map((row): StructuredFact | null => {
      const document = firstRelation(row.documents);
      const value = extractionValue(row);
      if (value == null || !row.field_key) return null;

      return {
        id: row.id,
        label: humanizeLabel(row.field_key),
        value,
        extractedFrom: row.document_id,
        documentName: document?.title ?? document?.name ?? undefined,
        confidence: normalizeConfidence(row.confidence),
        timestamp: row.created_at,
        factId: row.id,
        fieldKey: row.field_key,
        sourceKind: 'document_extraction',
        sourceLabel: 'Machine extraction',
      };
    })
    .filter((row): row is StructuredFact => row != null);

  const resolved = await resolveAskMachineFacts({
    admin: params.admin,
    orgId: params.orgId,
    rows: (extractionResult.data ?? []) as ExtractionFactRow[],
    facts: mergeFacts(mergeFacts(canonicalFacts, documentFacts), mapped),
  });
  const conflicts = resolved.conflicts.filter((conflict) => scoreMatch({
    text: humanizeLabel(conflict.fieldKey), keywords: params.question.keywords,
    exactTerms: alias.phrases, preferredFieldKeys: alias.fieldKeys,
  }) > 0);

  const ranked = rankFacts({
    facts: resolved.facts,
    question: params.question,
    alias,
  });

  if (ranked.length > 0) {
    return {
      source: structuredFactsSourceForFact(ranked[0]),
      facts: ranked.slice(0, 6),
      conflicts,
    };
  }

  return {
    source: 'document_extractions',
    facts: [],
    conflicts,
  };
}

export async function loadFactsByFieldKeys(params: {
  admin: SupabaseClient;
  projectId: string;
  orgId: string;
  fieldKeys: string[];
  project: AskProjectRecord;
}): Promise<{
  source: 'canonical_project_facts' | 'document_facts' | 'document_extractions';
  facts: StructuredFact[];
  conflicts: ActiveExtractionFactConflict[];
}> {
  if (params.fieldKeys.length === 0) {
    return {
      source: 'document_extractions',
      facts: [],
      conflicts: [],
    };
  }
  const evidence = await currentSummaryEvidence(params.admin, params.orgId, params.project);
  const canonicalFacts = buildCanonicalProjectFacts(params.project, evidence)
    .filter((fact) => params.fieldKeys.includes(fact.fieldKey ?? ''));
  const documentFactsResult = await params.admin
    .from('document_facts')
    .select('*')
    .eq('organization_id', params.orgId)
    .eq('project_id', params.projectId)
    .in('field_key', params.fieldKeys)
    .limit(1000);
  const documentFacts = documentFactsResult.error
    ? []
    : mapDocumentFactsRows((documentFactsResult.data ?? []) as DocumentFactsViewRow[])
      .filter((fact) => !guardedA2ServingEnabled() || !isContractCeilingField(fact.fieldKey ?? fact.label));

  const extractionResult = guardedA2ServingEnabled()
    ? { data: await guardedProjectExtractionRows({ ...params, ceilingPrecedence: currentCeilingPrecedence(evidence) }), error: null }
    : await params.admin
    .from('document_extractions')
    .select(
      'id, document_id, field_key, field_type, field_value_text, field_value_number, field_value_date, field_value_boolean, source, status, confidence, created_at, documents!inner(id, project_id, organization_id, title, name)',
    )
    .eq('organization_id', params.orgId)
    .eq('status', 'active')
    .eq('documents.project_id', params.projectId)
    .eq('documents.organization_id', params.orgId)
    .in('field_key', params.fieldKeys)
    .limit(1000);

  if (extractionResult.error) {
    throw new Error(`Failed to load reasoning facts: ${extractionResult.error.message}`);
  }
  if ((extractionResult.data?.length ?? 0) >= 1000) {
    throw new Error('Reasoning extraction facts reached the read bound; complete conflict verification requires review.');
  }

  const mapped = ((extractionResult.data ?? []) as ExtractionFactRow[])
    .filter((row) => row.status == null || row.status === 'active')
    .map((row): StructuredFact | null => {
      const document = firstRelation(row.documents);
      const value = extractionValue(row);
      if (value == null || !row.field_key) return null;

      return {
        id: row.id,
        label: humanizeLabel(row.field_key),
        value,
        extractedFrom: row.document_id,
        documentName: document?.title ?? document?.name ?? undefined,
        confidence: normalizeConfidence(row.confidence),
        timestamp: row.created_at,
        factId: row.id,
        fieldKey: row.field_key,
        sourceKind: 'document_extraction',
        sourceLabel: 'Machine extraction',
      };
    })
    .filter((row): row is StructuredFact => row != null);

  const resolved = await resolveAskMachineFacts({
    admin: params.admin,
    orgId: params.orgId,
    rows: (extractionResult.data ?? []) as ExtractionFactRow[],
    facts: mergeFacts(mergeFacts(canonicalFacts, documentFacts), mapped),
  });
  const primaryFacts = resolved.facts;
  if (primaryFacts.length > 0) {
    return {
      source: structuredFactsSourceForFact(primaryFacts[0]),
      facts: primaryFacts,
      conflicts: resolved.conflicts,
    };
  }

  return {
    source: 'document_extractions',
    facts: [],
    conflicts: resolved.conflicts,
  };
}

function mergeFacts(primary: StructuredFact[], supplemental: StructuredFact[]): StructuredFact[] {
  const merged = new Map<string, StructuredFact>();

  for (const fact of [...primary, ...supplemental]) {
    const key = `${fact.extractedFrom}:${fact.fieldKey ?? fact.label}:${fact.factId ?? fact.id}`;
    if (!merged.has(key)) {
      merged.set(key, fact);
    }
  }

  return Array.from(merged.values());
}

export async function loadValidatorFindings(params: {
  admin: SupabaseClient;
  projectId: string;
  orgId: string;
  question: ClassifiedQuestion;
  project: AskProjectRecord;
}): Promise<{
  matched: ValidatorFinding[];
  all: ValidatorFinding[];
  latestRunAt: string | null;
}> {
  const [findingsResult, latestRunResult] = await Promise.all([
    params.admin
      .from('project_validation_findings')
      .select('id, run_id, rule_id, category, severity, status, subject_type, subject_id, field, expected, actual, blocked_reason, linked_decision_id, linked_action_id, created_at, updated_at')
      .eq('project_id', params.projectId)
      .eq('status', 'open')
      .order('updated_at', { ascending: false }),
    params.admin
      .from('project_validation_runs')
      .select('id, run_at, completed_at')
      .eq('project_id', params.projectId)
      .order('run_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  if (findingsResult.error) {
    throw new Error(`Failed to load validator findings: ${findingsResult.error.message}`);
  }

  const findingRows = (findingsResult.data ?? []) as ProjectValidationFindingRow[];
  const findingIds = findingRows.map((row) => row.id);

  const evidenceResult = findingIds.length === 0
    ? { data: [], error: null }
    : await params.admin
        .from('project_validation_evidence')
        .select('id, finding_id, source_document_id, source_page, fact_id, field_name, field_value, note')
        .in('finding_id', findingIds);

  if (evidenceResult.error) {
    throw new Error(`Failed to load validator evidence: ${evidenceResult.error.message}`);
  }

  const evidenceRows = (evidenceResult.data ?? []) as ProjectValidationEvidenceRow[];
  const evidenceByFindingId = new Map<string, ProjectValidationEvidenceRow[]>();
  for (const row of evidenceRows) {
    const current = evidenceByFindingId.get(row.finding_id) ?? [];
    current.push(row);
    evidenceByFindingId.set(row.finding_id, current);
  }

  const sourceDocumentIds = Array.from(
    new Set(
      evidenceRows
        .map((row) => row.source_document_id)
        .filter((value): value is string => Boolean(value)),
    ),
  );

  const documentsResult = sourceDocumentIds.length === 0
    ? { data: [], error: null }
    : await params.admin
        .from('documents')
        .select('id, title, name')
        .in('id', sourceDocumentIds);

  if (documentsResult.error) {
    throw new Error(`Failed to load validator source documents: ${documentsResult.error.message}`);
  }

  const documentNameById = new Map<string, string>();
  for (const row of (documentsResult.data ?? []) as Array<{ id: string; title: string | null; name: string }>) {
    documentNameById.set(row.id, row.title ?? row.name);
  }

  const all = findingRows.map((row) => {
    const evidence = evidenceByFindingId.get(row.id) ?? [];
    const primaryEvidence = evidence[0] ?? null;
    const descriptionParts = [
      row.blocked_reason,
      row.actual && row.expected
        ? `${humanizeLabel(row.field ?? row.rule_id)} expected ${row.expected} but recorded ${row.actual}`
        : row.actual
          ? `${humanizeLabel(row.field ?? row.rule_id)} recorded ${row.actual}`
          : null,
      humanizeLabel(row.rule_id),
    ].filter((value): value is string => Boolean(value && value.trim().length > 0));

    return {
      id: row.id,
      severity: row.severity,
      category: row.category,
      description: descriptionParts[0] ?? humanizeLabel(row.rule_id),
      blocksProject: row.severity === 'critical' || Boolean(row.blocked_reason),
      lastRun: row.updated_at,
      timestamp: row.updated_at,
      status: row.status,
      blockedReason: row.blocked_reason,
      documentId: primaryEvidence?.source_document_id ?? null,
      documentName: primaryEvidence?.source_document_id
        ? documentNameById.get(primaryEvidence.source_document_id) ?? null
        : null,
      page: primaryEvidence?.source_page ?? null,
      snippet: primaryEvidence?.note ?? primaryEvidence?.field_value ?? undefined,
      linkedDecisionId: row.linked_decision_id,
      linkedActionId: row.linked_action_id,
      factId: primaryEvidence?.fact_id ?? null,
      ruleId: row.rule_id,
      subjectId: row.subject_id,
      field: row.field,
      expected: row.expected,
      actual: row.actual,
      evidenceDocumentIds: [...new Set(evidence.flatMap((entry) => entry.source_document_id ? [entry.source_document_id] : []))],
      searchText: [
        ...descriptionParts,
        row.category,
        row.subject_type,
        row.subject_id,
        row.field,
        primaryEvidence?.field_name,
        primaryEvidence?.field_value,
        primaryEvidence?.note,
      ]
        .filter(Boolean)
        .join(' '),
    } satisfies ValidatorFinding;
  });

  const ranked = sortByScore(
    all.map((finding) => ({
      row: finding,
      score: scoreMatch({
        text: findingSearchText(finding),
        keywords: params.question.keywords,
        exactTerms: params.question.intent === 'missing_data'
          ? ['missing', 'required source', 'gap']
          : params.question.intent === 'validator_question'
            ? ['blocked', 'validator', 'finding']
            : [],
      }) + (finding.blocksProject ? 18 : 0),
    })),
  );

  const matched = ranked.length > 0
    ? ranked.slice(0, 6)
    : all
        .sort((left, right) => {
          const severityRank = { critical: 0, warning: 1, info: 2 };
          const severityDelta = severityRank[left.severity] - severityRank[right.severity];
          if (severityDelta !== 0) return severityDelta;
          return new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime();
        })
        .slice(0, 6);

  const latestRun = (latestRunResult.data ?? null) as ProjectValidationRunRow | null;

  return {
    matched,
    all,
    latestRunAt: latestRun?.completed_at ?? latestRun?.run_at ?? null,
  };
}

export async function loadProjectDocuments(params: {
  admin: SupabaseClient;
  projectId: string;
  orgId: string;
  question: ClassifiedQuestion;
}): Promise<{
  matched: AskDocument[];
  all: AskDocument[];
  totalCount: number;
  processedCount: number;
}> {
  const result = await params.admin
    .from('documents')
    .select('id, title, name, document_type, processing_status, created_at, processed_at')
    .eq('organization_id', params.orgId)
    .eq('project_id', params.projectId)
    .order('created_at', { ascending: false })
    .limit(100);

  if (result.error) {
    throw new Error(`Failed to load project documents: ${result.error.message}`);
  }

  const rows = (result.data ?? []) as DocumentRow[];
  const documents = rows.map((row) => ({
    id: row.id,
    title: row.title ?? row.name,
    documentName: row.name,
    documentType: row.document_type,
    processingStatus: row.processing_status,
    createdAt: row.created_at,
    processedAt: row.processed_at,
  } satisfies AskDocument));

  const exactTerms =
    params.question.intent === 'document_lookup'
      ? ['contract', 'invoice', 'ticket', 'permit', 'rate']
      : params.question.intent === 'status_check'
        ? ['processed', 'pending', 'review']
        : [];

  const ranked = sortByScore(
    documents.map((document) => ({
      row: document,
      score: scoreMatch({
        text: documentSearchText(document),
        keywords: params.question.keywords,
        exactTerms,
      }),
    })),
  );

  const processedCount = documents.filter((document) =>
    Boolean(document.processedAt)
    || ['decisioned', 'extracted', 'failed'].includes(document.processingStatus ?? ''),
  ).length;

  const matched = ranked.length > 0
    ? ranked.slice(0, 6)
    : documents.slice(0, 6);

  return {
    matched,
    all: documents,
    totalCount: documents.length,
    processedCount,
  };
}

async function loadProjectDocumentIds(params: {
  admin: SupabaseClient;
  projectId: string;
  orgId: string;
}): Promise<string[]> {
  const result = await params.admin
    .from('documents')
    .select('id')
    .eq('organization_id', params.orgId)
    .eq('project_id', params.projectId)
    .limit(200);

  if (result.error) {
    throw new Error(`Failed to load project document ids: ${result.error.message}`);
  }

  return ((result.data ?? []) as Array<{ id: string }>).map((row) => row.id);
}

export async function loadDecisions(params: {
  admin: SupabaseClient;
  projectId: string;
  orgId: string;
  question: ClassifiedQuestion;
}): Promise<DecisionRecord[]> {
  const projectScopedResult = await params.admin
    .from('decisions')
    .select('id, project_id, document_id, title, summary, severity, status, confidence, created_at, last_detected_at, due_at, details, documents(id, title, name)')
    .eq('organization_id', params.orgId)
    .eq('project_id', params.projectId)
    .order('last_detected_at', { ascending: false })
    .limit(100);

  let rows: DecisionRow[] = [];

  if (projectScopedResult.error && isMissingProjectIdColumnError(projectScopedResult.error)) {
    const projectDocumentIds = await loadProjectDocumentIds({
      admin: params.admin,
      projectId: params.projectId,
      orgId: params.orgId,
    });

    if (projectDocumentIds.length === 0) {
      return [];
    }

    const fallbackResult = await params.admin
      .from('decisions')
      .select('id, document_id, title, summary, severity, status, confidence, created_at, last_detected_at, due_at, details, documents(id, title, name)')
      .eq('organization_id', params.orgId)
      .in('document_id', projectDocumentIds)
      .order('last_detected_at', { ascending: false })
      .limit(100);

    if (fallbackResult.error) {
      throw new Error(`Failed to load project decisions: ${fallbackResult.error.message}`);
    }

    rows = (fallbackResult.data ?? []) as DecisionRow[];
  } else if (projectScopedResult.error) {
    throw new Error(`Failed to load project decisions: ${projectScopedResult.error.message}`);
  } else {
    rows = (projectScopedResult.data ?? []) as DecisionRow[];
  }

  const mapped = rows.map((row) => {
    const document = firstRelation(row.documents);

    return {
      id: row.id,
      title: row.title,
      status: row.status,
      severity: row.severity,
      summary: row.summary,
      documentId: row.document_id,
      documentName: document?.title ?? document?.name ?? null,
      confidence: row.confidence,
      createdAt: row.created_at,
      detectedAt: row.last_detected_at,
      dueAt: row.due_at,
      details: row.details,
      searchText: decisionSearchText({
        id: row.id,
        title: row.title,
        status: row.status,
        severity: row.severity,
        summary: row.summary,
        documentId: row.document_id,
        documentName: document?.title ?? document?.name ?? null,
        confidence: row.confidence,
        createdAt: row.created_at,
        detectedAt: row.last_detected_at,
        dueAt: row.due_at,
        details: row.details,
      }),
    } satisfies DecisionRecord;
  });

  const ranked = sortByScore(
    mapped.map((decision) => ({
      row: decision,
      score: scoreMatch({
        text: decision.searchText ?? '',
        keywords: params.question.keywords,
        exactTerms:
          params.question.intent === 'action_needed'
            ? ['decision', 'action', 'pending', 'open']
            : params.question.intent === 'missing_data'
              ? ['missing', 'gap']
              : [],
      }) + (
        ['open', 'in_review'].includes(decision.status) ? 18 : 0
      ),
    })),
  );

  return (ranked.length > 0 ? ranked : mapped)
    .sort((left, right) => new Date(right.detectedAt ?? right.createdAt).getTime() - new Date(left.detectedAt ?? left.createdAt).getTime())
    .slice(0, 8);
}

async function loadProjectExecutionSummary(params: {
  admin: SupabaseClient;
  projectId: string;
  orgId: string;
}) {
  const result = await params.admin
    .from('execution_items')
    .select('*')
    .eq('organization_id', params.orgId)
    .eq('project_id', params.projectId)
    .order('updated_at', { ascending: false });

  if (result.error) {
    throw new Error(`Failed to load project execution summary: ${result.error.message}`);
  }

  return buildProjectExecutionSummary((result.data ?? []) as ProjectExecutionItemRow[]);
}

export async function retrieveProjectTruth(params: {
  admin: SupabaseClient;
  question: ClassifiedQuestion;
  projectId: string;
  orgId: string;
  project: AskProjectRecord;
}): Promise<RetrievalResult> {
  const reasoningCase = detectReasoningCase(params.question);
  const result: RetrievalResult = {
    facts: [],
    validatorFindings: [],
    decisions: [],
    documents: [],
    relationships: [],
    rawData: {
      project: params.project,
      matchedLayer: 'documents',
      totalDocumentCount: 0,
      processedDocumentCount: 0,
      openDecisionCount: 0,
      executionSummary: null,
      reasoningCase: reasoningCase ?? undefined,
    },
  };

  result.rawData.executionSummary = await loadProjectExecutionSummary({
    admin: params.admin,
    projectId: params.projectId,
    orgId: params.orgId,
  });

  const factResult = await loadStructuredFacts({
    admin: params.admin,
    projectId: params.projectId,
    orgId: params.orgId,
    question: params.question,
    project: params.project,
  });

  result.facts = factResult.facts;
  result.factConflicts = factResult.conflicts;
  result.rawData.structuredFactsSource = factResult.source;

  if (reasoningCase) {
    const reasoningFactsResult = await loadFactsByFieldKeys({
      admin: params.admin,
      projectId: params.projectId,
      orgId: params.orgId,
      fieldKeys: REASONING_FIELD_KEYS[reasoningCase],
      project: params.project,
    });

    result.rawData.reasoningFacts = mergeFacts(result.facts, reasoningFactsResult.facts);
    const conflictMap = new Map([...factResult.conflicts, ...reasoningFactsResult.conflicts]
      .map((conflict) => [askFactKey(conflict.documentId ?? '', conflict.fieldKey), conflict]));
    result.factConflicts = [...conflictMap.values()];
  }

  const shouldLoadValidator =
    params.question.intent === 'validator_question'
    || params.question.intent === 'missing_data'
    || params.question.intent === 'status_check'
    || params.question.intent === 'action_needed'
    || Boolean(reasoningCase)
    || result.facts.length === 0;

  if (shouldLoadValidator) {
    const validatorResult = await loadValidatorFindings({
      admin: params.admin,
      projectId: params.projectId,
      orgId: params.orgId,
      question: params.question,
      project: params.project,
    });

    result.validatorFindings = validatorResult.matched;
    result.rawData.validatorContext = buildValidatorContext({
      project: params.project,
      validationSummary: params.project.validationSummary,
      latestRunAt: validatorResult.latestRunAt,
      criticalFindings: validatorResult.all.filter((finding) => finding.severity === 'critical').slice(0, 5),
    });

    if (
      (params.question.intent === 'validator_question' || params.question.intent === 'missing_data')
      && result.validatorFindings.length > 0
    ) {
      result.rawData.matchedLayer = 'validator';
      return result;
    }
  }

  const shouldLoadDecisions =
    params.question.intent === 'action_needed'
    || params.question.intent === 'status_check'
    || params.question.intent === 'missing_data'
    || reasoningCase === 'ceiling_vs_billed'
    || (result.facts.length === 0 && result.validatorFindings.length === 0);

  if (shouldLoadDecisions) {
    result.decisions = await loadDecisions({
      admin: params.admin,
      projectId: params.projectId,
      orgId: params.orgId,
      question: params.question,
    });
    result.rawData.openDecisionCount = result.decisions.filter((decision) =>
      ['open', 'in_review'].includes(decision.status),
    ).length;

    if (params.question.intent === 'action_needed' && result.decisions.length > 0) {
      result.rawData.matchedLayer = 'decisions';
      return result;
    }
  }

  if (reasoningCase) {
    const reasoningFacts = result.rawData.reasoningFacts ?? result.facts;
    result.relationships = buildAskRelationships({
      question: params.question,
      facts: reasoningFacts,
      decisions: result.decisions,
    });

    if (result.relationships.length > 0) {
      result.rawData.matchedLayer = 'relationships';
      return result;
    }
  }

  if (params.question.intent === 'fact_question' && result.facts.length > 0) {
    result.rawData.matchedLayer = 'facts';
    return result;
  }

  const shouldLoadDocuments =
    params.question.intent === 'document_lookup'
    || params.question.intent === 'status_check'
    || (result.facts.length === 0 && result.validatorFindings.length === 0 && result.decisions.length === 0);

  if (shouldLoadDocuments) {
    const documentsResult = await loadProjectDocuments({
      admin: params.admin,
      projectId: params.projectId,
      orgId: params.orgId,
      question: params.question,
    });

    result.documents = documentsResult.matched;
    result.rawData.totalDocumentCount = documentsResult.totalCount;
    result.rawData.processedDocumentCount = documentsResult.processedCount;

    if (result.facts.length === 0 && result.validatorFindings.length === 0 && result.decisions.length === 0) {
      result.rawData.matchedLayer = 'documents';
    }
  }

  if (result.rawData.matchedLayer === 'documents') {
    if (result.facts.length > 0) {
      result.rawData.matchedLayer = 'facts';
    } else if (result.validatorFindings.length > 0) {
      result.rawData.matchedLayer = 'validator';
    } else if (result.decisions.length > 0) {
      result.rawData.matchedLayer = 'decisions';
    }
  }

  return result;
}
