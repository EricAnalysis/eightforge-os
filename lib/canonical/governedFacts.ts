/**
 * Gate 3 P-C: the governed scoped-fact contract.
 *
 * The database decides every authority question (A1 publication, current A2
 * generation, evidence verdicts, tenancy, duplicates) in
 * read_a2_scoped_project_facts / read_a2_scoped_contract_rate_rows. This module
 * only interprets those rows, checks their invariants (failing loudly on any
 * inconsistency) and states four SEPARATE completeness levels:
 *
 *   fact verification   governing | verified_scoped   (withheld facts carry no value)
 *   document coverage   complete | partial | unproven | nonserving
 *   inventory state     complete | incomplete | empty | unknown
 *   project completeness complete | incomplete | nonserving
 *
 * A verified fact never implies that other facts exist; a missing fact never
 * implies a negative (P-A); an empty inventory is never coverage. Human
 * corrections stay a read-time overlay (P-B) and never change coverage.
 */
import {
  correctionSourceBinding,
  displaySourceFromActionType,
  mapDocumentFactOverrideRow,
  type CorrectionSourceBinding,
  type DocumentFactDisplaySource,
  type DocumentFactOverrideRow,
} from '@/lib/documentFactOverrides';
import { deriveBillingRateKey, normalizeUnitEquivalenceClass } from '@/lib/validator/billingKeys';

export type ScopedProjectReadRow = {
  project_status: string;
  document_id: string | null;
  source_sha256: string | null;
  duplicate_of_document_id: string | null;
  publication_status: string | null;
  publication_id: string | null;
  generation_id: string | null;
  document_coverage: string | null;
  inventory_state: string | null;
  candidate_count: number | null;
  eligible_count: number | null;
  candidate_ordinal: number | null;
  candidate_id: string | null;
  field_key: string | null;
  fact_scope: string | null;
  evidence_verdict: string | null;
  withholding_reason: string | null;
  fact_id: string | null;
  field_type: string | null;
  field_value_text: string | null;
  field_value_number: number | string | null;
  field_value_date: string | null;
  field_value_boolean: boolean | null;
  source: string | null;
  confidence: number | string | null;
  data: Record<string, unknown> | null;
  created_by: string | null;
  fact_created_at: string | null;
  /** Absent from pre-A2-S2 reads; 'a2_s2_spreadsheet' for a spreadsheet transaction document. */
  coverage_source?: string | null;
};

export type GovernedFactScope = 'governing' | 'verified_scoped';
export type DocumentCoverage = 'complete' | 'partial' | 'unproven' | 'nonserving';
export type InventoryState = 'complete' | 'incomplete' | 'empty' | 'unknown';

export type GovernedFact = {
  /** document_extractions id (governing) or the candidate identity (verified_scoped). */
  id: string;
  documentId: string;
  scope: GovernedFactScope;
  publicationId: string;
  generationId: string;
  candidateOrdinal: number | null;
  fieldKey: string;
  fieldType: string;
  valueText: string | null;
  valueNumber: number | null;
  valueDate: string | null;
  valueBoolean: boolean | null;
  source: string | null;
  confidence: number | null;
  data: Record<string, unknown> | null;
};

export type WithheldFact = {
  documentId: string;
  fieldKey: string;
  candidateOrdinal: number;
  verdict: 'unsupported' | 'pending';
  reason: string | null;
};

export type HumanCorrection = {
  documentId: string;
  fieldKey: string;
  overrideId: string;
  value: unknown;
  displaySource: Exclude<DocumentFactDisplaySource, 'auto'>;
  /** What the machine record says underneath; never replaced, only overlaid. */
  machine: 'governing' | 'verified_scoped' | 'withheld' | 'absent';
  /**
   * V1 final closure: the correction against the document's current source.
   * Only 'current' may serve; the others are history awaiting re-approval.
   */
  sourceBinding: CorrectionSourceBinding;
};

export type GovernedDocument = {
  documentId: string;
  status: string;
  coverage: DocumentCoverage;
  inventory: { state: InventoryState; candidateCount: number | null; eligibleCount: number | null };
  publicationId: string | null;
  generationId: string | null;
  sourceSha256: string | null;
  /** Set when this document repeats an earlier project document's source bytes. */
  duplicateOfDocumentId: string | null;
  /**
   * Which authority decided coverage: A2 normalization of the A1 publication,
   * or (spreadsheet transaction documents) A2-S2's own publication reader.
   * A spreadsheet serves no facts here; its rows keep their existing path.
   */
  coverageSource: 'a2_normalization' | 'a2_s2_spreadsheet';
  facts: GovernedFact[];
  withheld: WithheldFact[];
};

export type GovernedProjectReadStatus = 'read' | 'not_found' | 'no_documents' | 'read_failed' | 'inconsistent';

export type GovernedProjectFacts = {
  projectId: string;
  status: GovernedProjectReadStatus;
  documents: GovernedDocument[];
};

export class GovernedReadInconsistent extends Error {
  constructor(readonly detail: string) {
    super(`governed scoped read is inconsistent: ${detail}`);
    this.name = 'GovernedReadInconsistent';
  }
}

const COVERAGE = new Set<DocumentCoverage>(['complete', 'partial', 'unproven', 'nonserving']);
const INVENTORY = new Set<InventoryState>(['complete', 'incomplete', 'empty', 'unknown']);
const COVERAGE_BY_STATUS: Record<string, DocumentCoverage> = {
  complete: 'complete',
  evidence_qualified_partial: 'partial',
  pending_evidence_review: 'unproven',
};
/** A2-S2 publication states and the coverage each may carry (serving eligibility decides complete vs partial). */
const SPREADSHEET_COVERAGE: Record<string, readonly DocumentCoverage[]> = {
  complete: ['complete', 'partial'],
  legacy_unverified: ['unproven'],
  pending: ['unproven'],
  stale: ['nonserving'],
  failed: ['nonserving'],
  shadow: ['nonserving'],
};

function num(value: number | string | null): number | null {
  if (value === null) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) throw new GovernedReadInconsistent(`non-numeric value ${String(value)}`);
  return parsed;
}

/**
 * Interpret one read_a2_scoped_project_facts result. Throws
 * GovernedReadInconsistent when the rows contradict the contract (mixed states
 * within a document, a value on a withheld row, a fact outside its scope, two
 * served facts for one field). Never returns a partial interpretation.
 */
export function interpretScopedProjectRead(projectId: string, rows: readonly ScopedProjectReadRow[]): GovernedProjectFacts {
  if (rows.length === 0) return { projectId, status: 'read_failed', documents: [] };
  const projectStatus = rows[0]!.project_status;
  if (rows.some((row) => row.project_status !== projectStatus)) throw new GovernedReadInconsistent('mixed project status');
  if (projectStatus === 'not_found' || projectStatus === 'no_documents') {
    if (rows.length !== 1 || rows[0]!.document_id !== null) throw new GovernedReadInconsistent(`${projectStatus} with rows`);
    return { projectId, status: projectStatus, documents: [] };
  }
  if (projectStatus !== 'read') throw new GovernedReadInconsistent(`unknown project status ${projectStatus}`);

  const byDocument = new Map<string, ScopedProjectReadRow[]>();
  for (const row of rows) {
    if (!row.document_id) throw new GovernedReadInconsistent('read row without document');
    byDocument.set(row.document_id, [...(byDocument.get(row.document_id) ?? []), row]);
  }
  const documents = [...byDocument.entries()].map(([documentId, documentRows]) => interpretDocument(documentId, documentRows));
  documents.sort((a, b) => a.documentId.localeCompare(b.documentId));
  return { projectId, status: 'read', documents };
}

function interpretDocument(documentId: string, rows: readonly ScopedProjectReadRow[]): GovernedDocument {
  const head = rows[0]!;
  for (const row of rows) {
    if (row.publication_status !== head.publication_status || row.publication_id !== head.publication_id
      || row.generation_id !== head.generation_id || row.document_coverage !== head.document_coverage
      || row.inventory_state !== head.inventory_state || row.duplicate_of_document_id !== head.duplicate_of_document_id
      || row.source_sha256 !== head.source_sha256) {
      throw new GovernedReadInconsistent(`document ${documentId} rows disagree`);
    }
  }
  const status = head.publication_status ?? 'read_failed';
  const coverage = head.document_coverage as DocumentCoverage;
  const inventoryState = head.inventory_state as InventoryState;
  if (rows.some((row) => (row.coverage_source ?? 'a2_normalization') !== (head.coverage_source ?? 'a2_normalization'))) {
    throw new GovernedReadInconsistent(`document ${documentId} rows disagree on coverage source`);
  }
  if (head.coverage_source === 'a2_s2_spreadsheet') {
    // A2-S2 decided coverage; this reader serves no spreadsheet fact.
    if (rows.length !== 1 || head.field_key !== null || head.publication_id !== null || head.source_sha256 !== null
      || head.duplicate_of_document_id !== null || !INVENTORY.has(inventoryState)
      || !(SPREADSHEET_COVERAGE[status] ?? []).includes(coverage)) {
      throw new GovernedReadInconsistent(`spreadsheet ${documentId} coverage ${String(coverage)} for ${status}`);
    }
    return {
      documentId, status, coverage,
      inventory: { state: inventoryState, candidateCount: null, eligibleCount: null },
      publicationId: null, generationId: head.generation_id, sourceSha256: null, duplicateOfDocumentId: null,
      coverageSource: 'a2_s2_spreadsheet', facts: [], withheld: [],
    };
  }
  if ((head.coverage_source ?? 'a2_normalization') !== 'a2_normalization') {
    throw new GovernedReadInconsistent(`document ${documentId} unknown coverage source ${String(head.coverage_source)}`);
  }
  if (!COVERAGE.has(coverage) || !INVENTORY.has(inventoryState)
    || coverage !== (COVERAGE_BY_STATUS[status] ?? 'nonserving')) {
    throw new GovernedReadInconsistent(`document ${documentId} coverage ${String(coverage)} for ${status}`);
  }
  if (rows.filter((row) => row.field_key === null).length !== 1) {
    throw new GovernedReadInconsistent(`document ${documentId} lacks exactly one state row`);
  }

  const facts: GovernedFact[] = [];
  const withheld: WithheldFact[] = [];
  const served = new Set<string>();
  const duplicate = head.duplicate_of_document_id !== null;
  for (const row of rows) {
    if (row.field_key === null) continue;
    const scope = row.fact_scope;
    if (scope === 'withheld') {
      if (row.candidate_ordinal === null || (row.evidence_verdict !== 'unsupported' && row.evidence_verdict !== 'pending')
        || row.field_type !== null || row.field_value_text !== null || row.field_value_number !== null
        || row.field_value_date !== null || row.field_value_boolean !== null || row.data !== null) {
        throw new GovernedReadInconsistent(`document ${documentId} withheld ${row.field_key} carries a value or verdict`);
      }
      withheld.push({ documentId, fieldKey: row.field_key, candidateOrdinal: row.candidate_ordinal,
        verdict: row.evidence_verdict, reason: row.withholding_reason });
      continue;
    }
    if (scope === 'duplicate_source') {
      if (!duplicate) throw new GovernedReadInconsistent(`document ${documentId} duplicate fact without duplicate source`);
      continue; // A repeated source contributes nothing.
    }
    if (duplicate) throw new GovernedReadInconsistent(`duplicate document ${documentId} served a fact`);
    const expected: GovernedFactScope | null = status === 'complete' ? 'governing'
      : status === 'evidence_qualified_partial' ? 'verified_scoped' : null;
    if (expected === null || scope !== expected || row.evidence_verdict !== 'verified' || !row.field_type
      || !row.publication_id || !row.generation_id) {
      throw new GovernedReadInconsistent(`document ${documentId} ${row.field_key} scope ${String(scope)} under ${status}`);
    }
    if (served.has(row.field_key)) throw new GovernedReadInconsistent(`document ${documentId} serves ${row.field_key} twice`);
    served.add(row.field_key);
    const id = scope === 'governing' ? row.fact_id : row.candidate_id
      ? `a2c:${row.generation_id}:${row.candidate_ordinal}` : null;
    if (!id || (scope === 'verified_scoped' && row.candidate_ordinal === null)) {
      throw new GovernedReadInconsistent(`document ${documentId} ${row.field_key} lacks identity`);
    }
    facts.push({
      id, documentId, scope: expected, publicationId: row.publication_id, generationId: row.generation_id,
      candidateOrdinal: row.candidate_ordinal, fieldKey: row.field_key, fieldType: row.field_type,
      valueText: row.field_value_text, valueNumber: num(row.field_value_number), valueDate: row.field_value_date,
      valueBoolean: row.field_value_boolean, source: row.source, confidence: num(row.confidence), data: row.data,
    });
  }
  facts.sort((a, b) => a.fieldKey.localeCompare(b.fieldKey));
  withheld.sort((a, b) => a.candidateOrdinal - b.candidateOrdinal);
  return {
    documentId, status, coverage,
    inventory: { state: inventoryState, candidateCount: head.candidate_count, eligibleCount: head.eligible_count },
    publicationId: head.publication_id, generationId: head.generation_id, sourceSha256: head.source_sha256,
    duplicateOfDocumentId: head.duplicate_of_document_id, coverageSource: 'a2_normalization', facts, withheld,
  };
}

export type ProjectCompleteness = {
  state: 'complete' | 'incomplete' | 'nonserving';
  /** Deterministic, sorted reasons; empty only when state is 'complete'. */
  reasons: string[];
  counts: { documents: number; contributing: number; complete: number; partial: number; unproven: number;
    nonserving: number; duplicates: number; verifiedFacts: number; withheldFacts: number };
};

/**
 * Project-level completeness. 'complete' requires at least one contributing
 * document, every contributing document's generation complete, and every
 * required source family present among them. Anything less is 'incomplete'
 * with explicit reasons; a scoped verified fact never upgrades it. Required
 * families come from the caller's existing source policy (the Validator's
 * phase rules), identified by the documents that represent each family.
 */
export function assessProjectCompleteness(
  read: GovernedProjectFacts,
  options: { requiredSources?: ReadonlyArray<{ family: string; documentIds: readonly string[] }> } = {},
): ProjectCompleteness {
  const counts = { documents: read.documents.length, contributing: 0, complete: 0, partial: 0, unproven: 0,
    nonserving: 0, duplicates: 0, verifiedFacts: 0, withheldFacts: 0 };
  if (read.status !== 'read' && read.status !== 'no_documents') {
    return { state: 'nonserving', reasons: [`project_${read.status}`], counts };
  }
  const reasons: string[] = [];
  const contributing = read.documents.filter((document) => document.duplicateOfDocumentId === null);
  counts.duplicates = read.documents.length - contributing.length;
  counts.contributing = contributing.length;
  if (contributing.length === 0) reasons.push('no_documents');
  for (const document of contributing) {
    counts[document.coverage] += 1;
    counts.verifiedFacts += document.facts.length;
    counts.withheldFacts += document.withheld.length;
    if (document.coverage === 'partial') reasons.push(`document_partial:${document.documentId}`);
    if (document.coverage === 'unproven') {
      reasons.push(`document_unproven:${document.documentId}${document.inventory.state === 'empty' ? ':empty_inventory' : ''}`);
    }
    if (document.coverage === 'nonserving') reasons.push(`document_nonserving:${document.documentId}:${document.status}`);
  }
  const contributingIds = new Set(contributing.map((document) => document.documentId));
  for (const required of options.requiredSources ?? []) {
    if (!required.documentIds.some((id) => contributingIds.has(id))) reasons.push(`required_source_missing:${required.family}`);
  }
  // Shadow: the database reports each document 'shadow'; nothing is authoritative.
  if (contributing.length > 0 && contributing.every((document) => document.status === 'shadow')) {
    return { state: 'nonserving', reasons: ['authority_shadow'], counts };
  }
  reasons.sort();
  return { state: reasons.length === 0 ? 'complete' : 'incomplete', reasons, counts };
}

/**
 * P-B overlay: the active human correction for a (document, field) takes
 * precedence at read time over whatever the machine record says, exactly as
 * the existing consumers apply document_fact_overrides. The machine record is
 * reported underneath and coverage is unchanged.
 */
export function overlayHumanCorrections(
  read: GovernedProjectFacts,
  overrides: readonly DocumentFactOverrideRow[],
): HumanCorrection[] {
  const documents = new Map(read.documents.map((document) => [document.documentId, document]));
  const newestFirst = [...overrides].map(mapDocumentFactOverrideRow)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  const seen = new Set<string>();
  const corrections: HumanCorrection[] = [];
  for (const override of newestFirst) {
    const key = `${override.documentId}\u0000${override.fieldKey}`;
    if (!override.isActive || seen.has(key)) continue;
    const document = documents.get(override.documentId);
    if (!document || document.duplicateOfDocumentId !== null) continue;
    seen.add(key);
    const fact = document.facts.find((candidate) => candidate.fieldKey === override.fieldKey);
    const machine = fact ? fact.scope
      : document.withheld.some((candidate) => candidate.fieldKey === override.fieldKey) ? 'withheld' : 'absent';
    corrections.push({ documentId: override.documentId, fieldKey: override.fieldKey, overrideId: override.id,
      value: override.valueJson, displaySource: displaySourceFromActionType(override.actionType), machine,
      sourceBinding: correctionSourceBinding(override.reviewedSourceSha256, document.sourceSha256) });
  }
  return corrections.sort((a, b) => a.documentId.localeCompare(b.documentId) || a.fieldKey.localeCompare(b.fieldKey));
}

// ---------------------------------------------------------------------------
// Rate rows
// ---------------------------------------------------------------------------

export type ScopedRateRowReadRow = {
  publication_status: string;
  publication_id: string | null;
  generation_id: string | null;
  schedule_authority: string;
  candidate_count: number | null;
  eligible_count: number | null;
  candidate_ordinal: number | null;
  row_scope: string | null;
  evidence_verdict: string | null;
  withholding_reason: string | null;
  row_fact: Record<string, unknown> | null;
};

export type GovernedRateRow = {
  ordinal: number;
  scope: 'governing' | 'verified_scoped' | 'review_required';
  verdict: string | null;
  reason: string | null;
  /** Present for governing and verified_scoped rows; review_required rows carry rate null. */
  fact: Record<string, unknown>;
};

export type GovernedRateSchedule = {
  documentId: string;
  status: string;
  /** Only 'complete' is a governing schedule; consumers needing complete authority must refuse the rest. */
  scheduleAuthority: 'complete' | 'incomplete' | 'nonserving';
  publicationId: string | null;
  generationId: string | null;
  candidateCount: number | null;
  eligibleCount: number | null;
  rows: GovernedRateRow[];
};

export function interpretScopedRateRows(documentId: string, rows: readonly ScopedRateRowReadRow[]): GovernedRateSchedule {
  const failed = (status: string): GovernedRateSchedule => ({ documentId, status, scheduleAuthority: 'nonserving',
    publicationId: null, generationId: null, candidateCount: null, eligibleCount: null, rows: [] });
  if (rows.length === 0) return failed('read_failed');
  const head = rows[0]!;
  if (rows.some((row) => row.publication_status !== head.publication_status || row.publication_id !== head.publication_id
    || row.generation_id !== head.generation_id || row.schedule_authority !== head.schedule_authority)) {
    return failed('inconsistent');
  }
  const authority = head.schedule_authority;
  if (authority !== 'complete' && authority !== 'incomplete' && authority !== 'nonserving') return failed('inconsistent');
  const out: GovernedRateRow[] = [];
  for (const row of rows) {
    if (row.candidate_ordinal === null) continue;
    const scope = row.row_scope;
    const allowed = scope === 'governing' ? authority === 'complete'
      : scope === 'verified_scoped' ? head.publication_status === 'evidence_qualified_partial' && row.evidence_verdict === 'verified'
        : scope === 'review_required';
    if (!allowed || !row.row_fact) return failed('inconsistent');
    if (scope === 'review_required' && row.row_fact.rate !== null) return failed('inconsistent');
    out.push({ ordinal: row.candidate_ordinal, scope: scope as GovernedRateRow['scope'], verdict: row.evidence_verdict,
      reason: row.withholding_reason, fact: row.row_fact });
  }
  return { documentId, status: head.publication_status, scheduleAuthority: authority, publicationId: head.publication_id,
    generationId: head.generation_id, candidateCount: head.candidate_count, eligibleCount: head.eligible_count, rows: out };
}

/** Project-truth summary of governed rate authority across the pricing documents. */
export type GovernedRateAuthoritySummary = {
  /**
   * 'governing': every pricing document's schedule is complete and their rows
   * agree; 'conflicting': complete schedules disagree on a rate for the same
   * item (no governing conclusion; both stay readable); 'incomplete': rows
   * exist but no complete schedule.
   */
  state: 'governing' | 'conflicting' | 'incomplete' | 'none' | 'nonserving';
  governingRows: number;
  verifiedScopedRows: number;
  reviewRequiredRows: number;
  incompleteDocumentIds: string[];
  /** Documents whose served rows disagree on a rate for the same item. */
  conflictingDocumentIds?: string[];
};

/**
 * V1 final closure (Codex G-03): the billing grain of a served rate row, with
 * the shared billing keys (lib/validator/billingKeys): the item is the billing
 * rate key (rate code, else normalized description), the unit is its approved
 * equivalence class ('Hour' and 'HR' are one unit; an unlisted unit equals only
 * itself), and the route band and category are grain dimensions too.
 */
type RateGrain = { item: string; unit: string | null; band: string | null; category: string | null };

function rateGrain(fact: Record<string, unknown>): RateGrain | null {
  const text = (value: unknown) => (typeof value === 'string' && value.trim()
    ? value.trim().toLowerCase().replace(/[\u2010-\u2015]/g, '-').replace(/\s+/g, ' ') : null);
  const item = deriveBillingRateKey({
    rate_code: typeof fact.rate_code === 'string' ? fact.rate_code : null,
    description: typeof fact.description === 'string' ? fact.description : null,
  });
  if (!item) return null;
  return {
    item,
    unit: normalizeUnitEquivalenceClass(fact.unit_type ?? fact.unit),
    band: text(fact.origin_destination ?? fact.route ?? fact.distance_band),
    category: text(fact.category),
  };
}

/**
 * Two rows overlap (price the same contractual item) unless a grain dimension
 * proves them distinct: a different unit class, route band or category on both
 * sides. A dimension present on one side only cannot prove the rows distinct,
 * so it overlaps (the conflict withholds rather than assuming they differ).
 */
function grainsOverlap(left: RateGrain, right: RateGrain): boolean {
  if (left.item !== right.item) return false;
  const distinct = (a: string | null, b: string | null) => a != null && b != null && a !== b;
  return !distinct(left.unit, right.unit) && !distinct(left.band, right.band) && !distinct(left.category, right.category);
}

/**
 * V1 final closure: served rows of different pricing documents that name the
 * same item and unit with different rates. Upload order, recency or row
 * agreement never settles this; the conflict withholds the governing
 * conclusion instead of merging incompatible prices.
 */
export function findConflictingRateDocuments(schedules: readonly GovernedRateSchedule[]): string[] {
  const served: Array<{ documentId: string; grain: RateGrain; rate: number }> = [];
  for (const schedule of schedules) {
    for (const row of schedule.rows) {
      if (row.scope === 'review_required') continue;
      const grain = rateGrain(row.fact);
      const rate = typeof row.fact.rate === 'number' ? row.fact.rate : Number(row.fact.rate);
      if (grain == null || !Number.isFinite(rate)) continue;
      served.push({ documentId: schedule.documentId, grain, rate });
    }
  }
  const conflicting = new Set<string>();
  for (let i = 0; i < served.length; i += 1) {
    for (let j = i + 1; j < served.length; j += 1) {
      const left = served[i]!;
      const right = served[j]!;
      if (left.documentId === right.documentId || left.rate === right.rate) continue;
      if (grainsOverlap(left.grain, right.grain)) {
        conflicting.add(left.documentId);
        conflicting.add(right.documentId);
      }
    }
  }
  return [...conflicting].sort((left, right) => left.localeCompare(right));
}

export function summarizeGovernedRateAuthority(schedules: readonly GovernedRateSchedule[]): GovernedRateAuthoritySummary {
  let governingRows = 0;
  let verifiedScopedRows = 0;
  let reviewRequiredRows = 0;
  const incomplete: string[] = [];
  let anyComplete = false;
  let anyServing = false;
  for (const schedule of schedules) {
    if (schedule.scheduleAuthority !== 'nonserving') anyServing = true;
    if (schedule.scheduleAuthority === 'complete') anyComplete = true;
    if (schedule.scheduleAuthority === 'incomplete') incomplete.push(schedule.documentId);
    for (const row of schedule.rows) {
      if (row.scope === 'governing') governingRows += 1;
      else if (row.scope === 'verified_scoped') verifiedScopedRows += 1;
      else reviewRequiredRows += 1;
    }
  }
  // A governing schedule needs EVERY pricing document's schedule complete:
  // one complete schedule beside an incomplete or unreadable one does not
  // establish which rates govern.
  const allComplete = schedules.every((schedule) => schedule.scheduleAuthority === 'complete');
  const conflictingDocumentIds = findConflictingRateDocuments(schedules);
  const state = schedules.length === 0 ? 'none'
    : !anyServing ? 'nonserving'
      : conflictingDocumentIds.length > 0 ? 'conflicting'
        : anyComplete && allComplete && governingRows > 0 ? 'governing'
          : governingRows + verifiedScopedRows + reviewRequiredRows > 0 || incomplete.length > 0 ? 'incomplete' : 'none';
  return { state, governingRows, verifiedScopedRows, reviewRequiredRows, incompleteDocumentIds: incomplete.sort(),
    conflictingDocumentIds };
}
