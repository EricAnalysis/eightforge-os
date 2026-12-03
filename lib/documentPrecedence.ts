export const DOCUMENT_ROLE_VALUES = [
  'base_contract',
  'contract_amendment',
  'rate_sheet',
  'permit',
  'ticket_export',
  'invoice',
  'invoice_revision',
  'supporting_attachment',
  'other',
] as const;

export const DOCUMENT_SUBTYPE_VALUES = [
  'base_contract',
  'pricing_schedule',
  'compliance_requirements',
  'amendment',
  'replacement_contract',
  'supporting_document',
  'invoice',
  'transaction_data',
  'reference',
] as const;

export const AUTHORITY_STATUS_VALUES = [
  'active',
  'superseded',
  'draft',
  'archived',
  'reference_only',
] as const;

export const DOCUMENT_RELATIONSHIP_TYPES = [
  'duplicate_of',
  'attached_to',
  'supplements',
  'supersedes',
  'amends',
  'governs',
  'replaces',
  'supports',
  'applies_to',
] as const;

export const CANONICAL_DOCUMENT_RELATIONSHIP_TYPES = [
  'duplicate_of',
  'attached_to',
  'supplements',
  'amends',
  'supersedes',
] as const;

export const GOVERNING_DOCUMENT_FAMILIES = [
  'contract',
  'rate_sheet',
  'permit',
  'invoice',
  'ticket_support',
] as const;

export type DocumentRole = (typeof DOCUMENT_ROLE_VALUES)[number];
export type DocumentSubtype = (typeof DOCUMENT_SUBTYPE_VALUES)[number];
export type AuthorityStatus = (typeof AUTHORITY_STATUS_VALUES)[number];
export type DocumentRelationshipType = (typeof DOCUMENT_RELATIONSHIP_TYPES)[number];
export type CanonicalDocumentRelationshipType =
  (typeof CANONICAL_DOCUMENT_RELATIONSHIP_TYPES)[number];
export type GoverningDocumentFamily = (typeof GOVERNING_DOCUMENT_FAMILIES)[number];
export type DocumentPrecedenceReason =
  | 'operator_override'
  | 'duplicate_disposition'
  | 'supersedes_relationship'
  | 'amends_relationship'
  | 'role_priority'
  | 'effective_date'
  | 'upload_recency_fallback';

export type DocumentPrecedenceRecord = {
  id: string;
  project_id: string | null;
  title: string | null;
  name: string;
  document_type: string | null;
  created_at: string;
  document_role?: string | null;
  document_subtype?: string | null;
  authority_status?: string | null;
  effective_date?: string | null;
  precedence_rank?: number | null;
  operator_override_precedence?: boolean | null;
  /** V1 final closure: documents.current_source_sha256 (publication first). */
  current_source_sha256?: string | null;
  /** V1 acceptance: public.authority_revision(documents), the effective authority revision. */
  authority_revision?: string | null;
};

export type DocumentRelationshipRecord = {
  id?: string;
  project_id: string | null;
  source_document_id: string;
  target_document_id: string;
  relationship_type: string;
  created_by?: string | null;
  created_at?: string | null;
};

export type ResolvedDocumentPrecedenceRecord = DocumentPrecedenceRecord & {
  family: GoverningDocumentFamily;
  resolved_role: DocumentRole;
  resolved_subtype: DocumentSubtype;
  resolved_order: number;
  is_governing: boolean;
  governing_document_id: string | null;
  governing_reason: DocumentPrecedenceReason | null;
  governing_reason_detail: string | null;
  considered_document_ids: string[];
  relationship_summary: string[];
};

export type ResolvedDocumentPrecedenceFamily = {
  family: GoverningDocumentFamily;
  label: string;
  governing_document_id: string | null;
  governing_reason: DocumentPrecedenceReason | null;
  governing_reason_detail: string | null;
  has_operator_override: boolean;
  considered_document_ids: string[];
  documents: ResolvedDocumentPrecedenceRecord[];
};

type EnrichedDocument = DocumentPrecedenceRecord & {
  family: GoverningDocumentFamily;
  resolved_role: DocumentRole;
  resolved_subtype: DocumentSubtype;
  authority_tier: number;
  role_priority: number;
  effective_timestamp: number | null;
  created_timestamp: number;
};

type RelationshipStats = {
  incoming_weight: number;
  outgoing_weight: number;
  outgoing_supersedes: number;
};

export type ResolvedDocumentTruthCategoryIds = {
  contract_identity: string[];
  pricing: string[];
  compliance: string[];
  amendments: string[];
};

const FAMILY_LABELS: Record<GoverningDocumentFamily, string> = {
  contract: 'Contract',
  rate_sheet: 'Rate Sheet',
  permit: 'Permit',
  invoice: 'Invoice',
  ticket_support: 'Ticket Support',
};

export const DOCUMENT_RELATIONSHIP_LABELS: Record<CanonicalDocumentRelationshipType, string> = {
  duplicate_of: 'Duplicate Of',
  attached_to: 'Attached To',
  supplements: 'Adds Requirements',
  amends: 'Modifies Contract',
  supersedes: 'Replaces Contract',
};

const PRECEDENCE_RELATIONSHIP_WEIGHTS: Partial<Record<CanonicalDocumentRelationshipType, number>> = {
  supersedes: 4,
};

function normalizeText(value: string | null | undefined): string {
  return (value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function normalizeRole(value: string | null | undefined): DocumentRole | null {
  return DOCUMENT_ROLE_VALUES.includes(value as DocumentRole)
    ? (value as DocumentRole)
    : null;
}

function normalizeSubtype(value: string | null | undefined): DocumentSubtype | null {
  return DOCUMENT_SUBTYPE_VALUES.includes(value as DocumentSubtype)
    ? (value as DocumentSubtype)
    : null;
}

function normalizeAuthorityStatus(value: string | null | undefined): AuthorityStatus | null {
  return AUTHORITY_STATUS_VALUES.includes(value as AuthorityStatus)
    ? (value as AuthorityStatus)
    : null;
}

export function canonicalizeRelationshipType(
  value: string | null | undefined,
): CanonicalDocumentRelationshipType | null {
  const normalized = DOCUMENT_RELATIONSHIP_TYPES.includes(value as DocumentRelationshipType)
    ? (value as DocumentRelationshipType)
    : null;

  switch (normalized) {
    case 'duplicate_of':
      return 'duplicate_of';
    case 'attached_to':
    case 'governs':
    case 'applies_to':
      return 'attached_to';
    case 'supplements':
    case 'supports':
      return 'supplements';
    case 'amends':
      return 'amends';
    case 'supersedes':
    case 'replaces':
      return 'supersedes';
    default:
      return null;
  }
}

/**
 * Returns document records that have an unambiguous, acyclic `duplicate_of`
 * path to another eligible document. The relationship source is the duplicate
 * record and the terminal target is the original record that remains eligible.
 *
 * Conflicting targets, cycles, self-links, and links to documents outside the
 * evaluated authority set fail closed and do not remove any source.
 */
export function resolveDuplicateDocumentIdsForAuthority(
  relationships: readonly DocumentRelationshipRecord[],
  eligibleDocumentIds: readonly string[],
): readonly string[] {
  const eligible = new Set(eligibleDocumentIds);
  const targetsBySource = new Map<string, Set<string>>();

  for (const relationship of relationships) {
    if (canonicalizeRelationshipType(relationship.relationship_type) !== 'duplicate_of') continue;
    const source = relationship.source_document_id;
    const target = relationship.target_document_id;
    if (!eligible.has(source)) continue;
    const targets = targetsBySource.get(source) ?? new Set<string>();
    targets.add(target);
    targetsBySource.set(source, targets);
  }

  const memo = new Map<string, boolean>();
  const resolvesToOriginal = (source: string, visiting: Set<string>): boolean => {
    const cached = memo.get(source);
    if (cached != null) return cached;
    if (visiting.has(source)) return false;

    const targets = targetsBySource.get(source);
    if (!targets || targets.size !== 1) {
      memo.set(source, false);
      return false;
    }

    const target = [...targets][0]!;
    if (!eligible.has(target) || target === source) {
      memo.set(source, false);
      return false;
    }
    const nextVisiting = new Set(visiting);
    nextVisiting.add(source);
    const targetTargets = targetsBySource.get(target);
    const resolved = !targetTargets || targetTargets.size === 0
      ? true
      : resolvesToOriginal(target, nextVisiting);
    memo.set(source, resolved);
    return resolved;
  };

  return Object.freeze(
    [...targetsBySource.keys()]
      .filter((documentId) => resolvesToOriginal(documentId, new Set()))
      .sort((left, right) => left.localeCompare(right, 'en-US')),
  );
}

/**
 * The single eligibility predicate for duplicate resolution, shared by
 * governing selection, truth-category assembly, and the validator.
 *
 * It must stay shared. When these paths derived eligibility independently they
 * disagreed on draft and reference-only records, so a disposition could be
 * honoured on one path and ignored on another — the duplicate was dropped from
 * pricing while still governing its family. Only superseded and archived
 * records drop out here; a draft or reference-only original still anchors its
 * duplicate.
 */
export function resolveDuplicateResolutionEligibleIds(
  documents: readonly Pick<ResolvedDocumentPrecedenceRecord, 'id' | 'authority_status'>[],
): string[] {
  return documents
    .filter((document) => !isInactiveAuthorityTier(document))
    .map((document) => document.id);
}

export function getDocumentRelationshipLabel(
  value: string | null | undefined,
): string | null {
  const canonicalType = canonicalizeRelationshipType(value);
  return canonicalType ? DOCUMENT_RELATIONSHIP_LABELS[canonicalType] : null;
}

function parseTimestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

function authorityTier(status: AuthorityStatus | null): number {
  switch (status) {
    case 'draft':
    case 'reference_only':
      return 1;
    case 'superseded':
      return 2;
    case 'archived':
      return 3;
    case 'active':
    default:
      return 0;
  }
}

function inferFamilyFromRole(role: DocumentRole | null): GoverningDocumentFamily | null {
  switch (role) {
    case 'base_contract':
    case 'contract_amendment':
      return 'contract';
    case 'rate_sheet':
      return 'rate_sheet';
    case 'permit':
      return 'permit';
    case 'invoice':
    case 'invoice_revision':
      return 'invoice';
    case 'ticket_export':
      return 'ticket_support';
    default:
      return null;
  }
}

function inferFamilyFromSubtype(subtype: DocumentSubtype | null): GoverningDocumentFamily | null {
  switch (subtype) {
    case 'base_contract':
    case 'amendment':
    case 'replacement_contract':
    case 'compliance_requirements':
      return 'contract';
    case 'pricing_schedule':
      return 'rate_sheet';
    case 'invoice':
      return 'invoice';
    case 'transaction_data':
      return 'ticket_support';
    default:
      return null;
  }
}

/** A document whose stored file is an RFC 5322 message (.eml). */
export function isEmailOriginDocument(document: Pick<DocumentPrecedenceRecord, 'name'>): boolean {
  return /\.eml$/i.test(document.name ?? '');
}

export function inferGoverningDocumentFamily(
  document: Pick<DocumentPrecedenceRecord, 'document_role' | 'document_subtype' | 'document_type' | 'title' | 'name'>,
): GoverningDocumentFamily | null {
  const explicitSubtype = normalizeSubtype(document.document_subtype ?? null);
  const familyFromSubtype = inferFamilyFromSubtype(explicitSubtype);
  if (familyFromSubtype) return familyFromSubtype;

  const explicitRole = normalizeRole(document.document_role ?? null);
  const familyFromRole = inferFamilyFromRole(explicitRole);
  if (familyFromRole) return familyFromRole;

  // V1 native email: correspondence never infers a governing family from its
  // document type, title or name (an email titled "Contract Amendment" or
  // uploaded as type contract is still correspondence). Only an explicit
  // operator subtype or role above can place it in a family.
  if (isEmailOriginDocument(document)) return null;

  const documentType = normalizeText(document.document_type);
  const combinedText = normalizeText(`${document.title ?? ''} ${document.name}`);

  if (
    documentType === 'contract' ||
    documentType === 'williamson contract' ||
    combinedText.includes('contract amendment') ||
    combinedText.includes('amendment') ||
    combinedText.includes('addendum')
  ) {
    return 'contract';
  }

  if (
    documentType === 'spreadsheet' ||
    documentType === 'price sheet' ||
    combinedText.includes('rate sheet') ||
    combinedText.includes('rate schedule') ||
    combinedText.includes('pricing schedule') ||
    combinedText.includes('schedule of values') ||
    combinedText.includes('sov ')
  ) {
    return 'rate_sheet';
  }

  if (
    documentType === 'permit' ||
    combinedText.includes('permit') ||
    combinedText.includes('tdec')
  ) {
    return 'permit';
  }

  if (
    documentType === 'invoice' ||
    combinedText.includes('invoice revision') ||
    combinedText.includes('revised invoice') ||
    combinedText.includes('invoice')
  ) {
    return 'invoice';
  }

  if (
    documentType === 'ticket' ||
    documentType === 'debris ticket' ||
    combinedText.includes('ticket export') ||
    combinedText.includes('ticket')
  ) {
    return 'ticket_support';
  }

  return null;
}

function inferDocumentSubtype(
  document: Pick<DocumentPrecedenceRecord, 'document_role' | 'document_subtype' | 'document_type' | 'title' | 'name'>,
  family: GoverningDocumentFamily,
  resolvedRole: DocumentRole,
): DocumentSubtype {
  const explicitSubtype = normalizeSubtype(document.document_subtype ?? null);
  if (explicitSubtype) return explicitSubtype;

  const documentType = normalizeText(document.document_type);
  const combinedText = normalizeText(`${document.title ?? ''} ${document.name}`);

  if (
    combinedText.includes('replacement contract') ||
    combinedText.includes('superseding contract')
  ) {
    return 'replacement_contract';
  }

  if (
    combinedText.includes('pricing schedule') ||
    combinedText.includes('rate schedule') ||
    combinedText.includes('rate sheet') ||
    combinedText.includes('schedule of values')
  ) {
    return 'pricing_schedule';
  }

  if (
    combinedText.includes('federal guidance') ||
    combinedText.includes('fema') ||
    combinedText.includes('compliance requirement') ||
    combinedText.includes('federal requirement')
  ) {
    return 'compliance_requirements';
  }

  switch (family) {
    case 'contract':
      if (resolvedRole === 'contract_amendment') return 'amendment';
      if (resolvedRole === 'base_contract') return 'base_contract';
      if (documentType === 'reference') return 'reference';
      return 'supporting_document';
    case 'rate_sheet':
      return 'pricing_schedule';
    case 'invoice':
      return 'invoice';
    case 'ticket_support':
      return 'transaction_data';
    case 'permit':
      return documentType === 'reference' ? 'reference' : 'supporting_document';
    default:
      return 'supporting_document';
  }
}

function inferDocumentRole(
  document: Pick<DocumentPrecedenceRecord, 'document_role' | 'document_subtype' | 'document_type' | 'title' | 'name'>,
  family: GoverningDocumentFamily,
): DocumentRole {
  const explicitRole = normalizeRole(document.document_role ?? null);
  if (explicitRole) return explicitRole;

  const explicitSubtype = normalizeSubtype(document.document_subtype ?? null);
  if (explicitSubtype === 'amendment') return 'contract_amendment';
  if (explicitSubtype === 'pricing_schedule') return 'rate_sheet';
  if (explicitSubtype === 'invoice') return 'invoice';
  if (explicitSubtype === 'transaction_data') return 'ticket_export';

  const documentType = normalizeText(document.document_type);
  const combinedText = normalizeText(`${document.title ?? ''} ${document.name}`);

  switch (family) {
    case 'contract':
      if (
        combinedText.includes('amendment') ||
        combinedText.includes('addendum') ||
        combinedText.includes('change order') ||
        combinedText.includes('revision')
      ) {
        return 'contract_amendment';
      }
      return 'base_contract';
    case 'rate_sheet':
      return 'rate_sheet';
    case 'permit':
      return 'permit';
    case 'invoice':
      if (
        combinedText.includes('revision') ||
        combinedText.includes('revised') ||
        combinedText.includes('corrected') ||
        combinedText.includes('supplement')
      ) {
        return 'invoice_revision';
      }
      return 'invoice';
    case 'ticket_support':
      if (
        documentType === 'ticket' ||
        documentType === 'debris ticket' ||
        combinedText.includes('export')
      ) {
        return 'ticket_export';
      }
      return 'supporting_attachment';
    default:
      return 'other';
  }
}

function rolePriority(
  family: GoverningDocumentFamily,
  role: DocumentRole,
  subtype: DocumentSubtype,
): number {
  switch (family) {
    case 'contract':
      switch (subtype) {
        case 'base_contract':
          return 0;
        case 'replacement_contract':
          return 1;
        case 'amendment':
          return 2;
        case 'compliance_requirements':
          return 3;
        case 'pricing_schedule':
          return 4;
        case 'supporting_document':
          return 5;
        case 'reference':
          return 6;
        default:
          break;
      }
      if (role === 'base_contract') return 0;
      if (role === 'contract_amendment') return 2;
      if (role === 'supporting_attachment') return 5;
      return 6;
    case 'invoice':
      if (role === 'invoice_revision') return 0;
      if (role === 'invoice') return 1;
      if (role === 'supporting_attachment') return 2;
      return 3;
    case 'ticket_support':
      if (role === 'ticket_export') return 0;
      if (role === 'supporting_attachment') return 1;
      return 2;
    case 'rate_sheet':
      if (role === 'rate_sheet') return 0;
      if (role === 'supporting_attachment') return 1;
      return 2;
    case 'permit':
      if (role === 'permit') return 0;
      if (role === 'supporting_attachment') return 1;
      return 2;
    default:
      return 9;
  }
}

function compareStrings(left: string, right: string): number {
  return left.localeCompare(right, 'en-US');
}

function compareNullableNumbers(left: number | null, right: number | null, descending = false): number {
  if (left == null && right == null) return 0;
  if (left == null) return 1;
  if (right == null) return -1;
  return descending ? right - left : left - right;
}

/** The same authority criteria are shared by family and amendment selection. */
function compareAuthorityPrecedence(
  left: EnrichedDocument, right: EnrichedDocument,
  relationshipStats: Map<string, RelationshipStats>, hasOperatorOverride: boolean,
): number {
  if (hasOperatorOverride) {
    const leftOverride = Boolean(left.operator_override_precedence);
    const rightOverride = Boolean(right.operator_override_precedence);
    if (leftOverride !== rightOverride) return leftOverride ? -1 : 1;
    if (leftOverride && rightOverride) {
      const manualRankCompare = compareNullableNumbers(
        left.precedence_rank ?? null,
        right.precedence_rank ?? null,
      );
      if (manualRankCompare !== 0) return manualRankCompare;
    }
  }

  if (left.authority_tier !== right.authority_tier) {
    return left.authority_tier - right.authority_tier;
  }

  const leftRelationshipStats = relationshipStats.get(left.id);
  const rightRelationshipStats = relationshipStats.get(right.id);
  const incomingCompare = compareNullableNumbers(
    leftRelationshipStats?.incoming_weight ?? 0,
    rightRelationshipStats?.incoming_weight ?? 0,
  );
  if (incomingCompare !== 0) return incomingCompare;

  const outgoingCompare = compareNullableNumbers(
    leftRelationshipStats?.outgoing_weight ?? 0,
    rightRelationshipStats?.outgoing_weight ?? 0,
    true,
  );
  if (outgoingCompare !== 0) return outgoingCompare;

  if (left.role_priority !== right.role_priority) {
    return left.role_priority - right.role_priority;
  }

  const effectiveCompare = compareNullableNumbers(
    left.effective_timestamp,
    right.effective_timestamp,
    true,
  );
  return effectiveCompare;
}

function buildRelationshipStats(
  documents: readonly Pick<DocumentPrecedenceRecord, 'id'>[],
  relationships: readonly DocumentRelationshipRecord[],
): Map<string, RelationshipStats> {
  const documentIds = new Set(documents.map((document) => document.id));
  const stats = new Map<string, RelationshipStats>();

  for (const document of documents) {
    stats.set(document.id, {
      incoming_weight: 0,
      outgoing_weight: 0,
      outgoing_supersedes: 0,
    });
  }

  for (const relationship of relationships) {
    const type = canonicalizeRelationshipType(relationship.relationship_type);
    const weight = type ? PRECEDENCE_RELATIONSHIP_WEIGHTS[type] ?? 0 : 0;
    if (!documentIds.has(relationship.source_document_id) || !documentIds.has(relationship.target_document_id)) {
      continue;
    }

    const sourceStats = stats.get(relationship.source_document_id);
    const targetStats = stats.get(relationship.target_document_id);
    if (!sourceStats || !targetStats) continue;

    if (weight > 0) {
      sourceStats.outgoing_weight += weight;
      targetStats.incoming_weight += weight;
    }

    if (type === 'supersedes') {
      sourceStats.outgoing_supersedes += 1;
    }
  }

  return stats;
}

function relationshipSummary(
  document: EnrichedDocument,
  documentLabelsById: Map<string, Pick<DocumentPrecedenceRecord, 'title' | 'name'>>,
  relationships: DocumentRelationshipRecord[],
): string[] {
  const summary: string[] = [];

  for (const relationship of relationships) {
    const type = canonicalizeRelationshipType(relationship.relationship_type);
    if (!type) continue;

    if (relationship.source_document_id === document.id) {
      const target = documentLabelsById.get(relationship.target_document_id);
      if (!target) continue;
      summary.push(`${type.replace(/_/g, ' ')} ${target.title ?? target.name}`);
    }

    if (relationship.target_document_id === document.id) {
      const source = documentLabelsById.get(relationship.source_document_id);
      if (!source) continue;
      summary.push(`${source.title ?? source.name} ${type.replace(/_/g, ' ')} this document`);
    }
  }

  return summary.slice(0, 3);
}

function determineReason(params: {
  winner: EnrichedDocument;
  sortedDocuments: EnrichedDocument[];
  relationshipStats: Map<string, RelationshipStats>;
  hasOperatorOverride: boolean;
  duplicateDispositionChangedWinner: boolean;
  duplicateDocumentIds: ReadonlySet<string>;
}): DocumentPrecedenceReason {
  const {
    winner,
    sortedDocuments,
    relationshipStats,
    hasOperatorOverride,
    duplicateDispositionChangedWinner,
    duplicateDocumentIds,
  } = params;
  if (hasOperatorOverride && winner.operator_override_precedence) {
    return 'operator_override';
  }

  const stats = relationshipStats.get(winner.id);
  if ((stats?.outgoing_supersedes ?? 0) > 0) {
    return 'supersedes_relationship';
  }

  if (duplicateDispositionChangedWinner) return 'duplicate_disposition';

  // Compare against the candidates the winner actually beat. A disposed
  // duplicate is not one of them, and leaving it in reports the tie-break
  // against a discarded copy of the winner instead of the real discriminator.
  const comparableDocuments = sortedDocuments.filter(
    (document) =>
      document.id !== winner.id &&
      !duplicateDocumentIds.has(document.id) &&
      document.authority_tier === winner.authority_tier,
  );
  const comparisonDocument = comparableDocuments[0] ?? null;

  if (!comparisonDocument) {
    if (winner.effective_timestamp != null) return 'effective_date';
    if (winner.resolved_role !== 'other') return 'role_priority';
    return 'upload_recency_fallback';
  }

  if (winner.role_priority !== comparisonDocument.role_priority) {
    return 'role_priority';
  }

  if (
    winner.effective_timestamp != null &&
    winner.effective_timestamp !== comparisonDocument.effective_timestamp
  ) {
    return 'effective_date';
  }

  return 'upload_recency_fallback';
}

function buildReasonDetail(params: {
  family: GoverningDocumentFamily;
  winner: EnrichedDocument;
  reason: DocumentPrecedenceReason;
  sortedDocuments: EnrichedDocument[];
  relationshipStats: Map<string, RelationshipStats>;
}): string {
  const { family, winner, reason, sortedDocuments, relationshipStats } = params;
  const familyLabel = FAMILY_LABELS[family].toLowerCase();
  const authorityNote = sortedDocuments.some(
    (document) =>
      document.id !== winner.id &&
      document.authority_tier > winner.authority_tier,
  )
    ? ' Lower-authority records marked draft, superseded, reference-only, or archived were deprioritized.'
    : '';

  switch (reason) {
    case 'operator_override':
      return `Selected by operator override for the ${familyLabel} family.` + authorityNote;
    case 'duplicate_disposition':
      return `Selected after an explicit duplicate disposition removed a duplicate representation from the ${familyLabel} candidates.` + authorityNote;
    case 'supersedes_relationship': {
      const count = relationshipStats.get(winner.id)?.outgoing_supersedes ?? 0;
      return `Selected because it explicitly supersedes ${count} ${familyLabel} document${count === 1 ? '' : 's'}.` + authorityNote;
    }
    case 'role_priority':
      return `Selected because its ${familyLabel} role outranks the other candidate documents.` + authorityNote;
    case 'effective_date':
      return `Selected because it has the strongest effective date among the active ${familyLabel} candidates.` + authorityNote;
    case 'upload_recency_fallback':
    default:
      return `Selected by upload recency fallback after override, relationship, role, and effective-date checks.` + authorityNote;
  }
}

const EMPTY_DOCUMENT_ID_SET: ReadonlySet<string> = new Set<string>();

function isContractGoverningCandidate(
  document: EnrichedDocument,
  relationshipStats: Map<string, RelationshipStats>,
): boolean {
  switch (document.resolved_subtype) {
    case 'base_contract':
      return true;
    case 'replacement_contract':
      return (relationshipStats.get(document.id)?.outgoing_supersedes ?? 0) > 0
        || Boolean(document.operator_override_precedence);
    case 'pricing_schedule':
    case 'compliance_requirements':
      return Boolean(document.operator_override_precedence);
    default:
      return false;
  }
}

function selectGoverningDocument(params: {
  family: GoverningDocumentFamily;
  sortedDocuments: EnrichedDocument[];
  relationshipStats: Map<string, RelationshipStats>;
  relationships: DocumentRelationshipRecord[];
  duplicateDocumentIds: ReadonlySet<string>;
}): EnrichedDocument | null {
  const { family, sortedDocuments, relationshipStats, relationships, duplicateDocumentIds } = params;
  if (sortedDocuments.length === 0) return null;

  // Attached documents are contextual and must not become governing over the
  // document they are attached to (when that target is available and active).
  const activeDocumentIds = new Set(
    sortedDocuments
      .filter((document) => document.authority_tier === 0)
      .map((document) => document.id),
  );
  const blockedByAttachment = new Set<string>();
  for (const relationship of relationships) {
    const canonicalType = canonicalizeRelationshipType(relationship.relationship_type);
    if (canonicalType !== 'attached_to') continue;
    if (!activeDocumentIds.has(relationship.target_document_id)) continue;
    blockedByAttachment.add(relationship.source_document_id);
  }

  const eligibleDocuments = sortedDocuments.filter((document) =>
    !blockedByAttachment.has(document.id) && !duplicateDocumentIds.has(document.id),
  );
  if (eligibleDocuments.length === 0) return null;

  // V1 authority closure (A-03, OD-1): every family selects only among
  // documents with current governing eligibility. A reference-only document is
  // evidence; a superseded or archived document is history. Neither becomes
  // the current governing source by ranking, override flag, recency or the
  // absence of an active document. Both stay listed and considered.
  const currentDocuments = eligibleDocuments.filter(isCurrentGoverningEligibleDocument);
  if (family !== 'contract') return currentDocuments[0] ?? null;

  const candidates = currentDocuments.filter((document) =>
    isContractGoverningCandidate(document, relationshipStats),
  );

  return candidates[0] ?? null;
}

/**
 * F-2 / A-03: an explicit `reference_only` classification is evidence, never
 * governing authority, in every family.
 *
 * History: F-2 and A-04 let an operator's own selection (override flag plus
 * manual rank 1) make a reference-only document governing. The independent V1
 * audit (A-03) showed that rank 1 is not an authorized, auditable decision:
 * generic reorder assigns rank 1 even when the order is unchanged, a
 * reclassification to reference-only kept the old rank, the precedence route
 * checks no actor permission, the audit event is written after the mutation and
 * best-effort, and nothing binds the selection to the document's current
 * source. No existing decision record can express an authorized governing
 * selection of a reference-only document, so this fails closed: the override
 * flag and rank are ignored here. An operator who decides a document governs
 * reclassifies it out of `reference_only` (a separately audited status change)
 * and it then competes under ordinary precedence.
 *
 * The parameter type still admits the override fields so existing callers are
 * unchanged; they no longer affect the result.
 */
export function isReferenceOnlyWithoutOperatorAuthority(
  document: Pick<DocumentPrecedenceRecord, 'authority_status'>
    & Partial<Pick<DocumentPrecedenceRecord, 'operator_override_precedence' | 'precedence_rank'>>,
): boolean {
  return normalizeAuthorityStatus(document.authority_status ?? null) === 'reference_only';
}

/**
 * The single current-governing eligibility predicate (A-03, A-04, OD-1).
 *
 * Owner decision OD-1: a superseded or archived document is never selected as
 * the current governing source merely because no active document exists. It
 * remains evidence for history and diagnostics (listed, considered, readable),
 * but every current consumer — precedence winners, truth categories, Project
 * Truth contract selection, Validator pricing, and the governed rate authority —
 * goes through this predicate. Draft and unclassified (legacy) documents keep
 * their existing eligibility.
 */
/**
 * V1 final closure (Codex G-03): the pricing documents an explicit operator
 * selection set aside. When the rate-sheet family's governor was chosen by the
 * operator (a source-bound manual rank), its other members are not governing
 * rate sources, exactly as the Validator's family selection treats them; their
 * rows stay readable as evidence. An automatic ordering (recency, status)
 * never settles a rate conflict and sets nothing aside.
 */
export function rateDocumentsSetAsideByOperatorSelection(
  families: readonly Pick<ResolvedDocumentPrecedenceFamily, 'family' | 'governing_document_id' | 'governing_reason' | 'documents'>[],
): string[] {
  const setAside: string[] = [];
  for (const family of families) {
    if (family.family !== 'rate_sheet' || family.governing_reason !== 'operator_override' || !family.governing_document_id) continue;
    for (const document of family.documents) {
      if (document.id !== family.governing_document_id) setAside.push(document.id);
    }
  }
  return setAside.sort((left, right) => left.localeCompare(right));
}

export function isCurrentGoverningEligibleDocument(
  document: Pick<DocumentPrecedenceRecord, 'authority_status'>
    & Partial<Pick<DocumentPrecedenceRecord, 'operator_override_precedence' | 'precedence_rank'>>,
): boolean {
  return !isInactiveAuthorityTier(document) && !isReferenceOnlyWithoutOperatorAuthority(document);
}

/**
 * A-04: may this document's verified rate rows count toward the governing rate
 * authority? Only with current governing eligibility. Verified rate rows are
 * evidence of what a document says, never proof that the document governs; its
 * rows stay readable as evidence.
 */
export function isRateAuthorityEligibleDocument(
  document: Pick<DocumentPrecedenceRecord, 'authority_status'>
    & Partial<Pick<DocumentPrecedenceRecord, 'operator_override_precedence' | 'precedence_rank'>>,
): boolean {
  return isCurrentGoverningEligibleDocument(document);
}

function isInactiveAuthorityTier(
  document: Pick<DocumentPrecedenceRecord, 'authority_status'>,
): boolean {
  return normalizeAuthorityStatus(document.authority_status ?? null) === 'superseded'
    || normalizeAuthorityStatus(document.authority_status ?? null) === 'archived';
}

/**
 * Current truth-category membership. OD-1: inactive documents are never a
 * fallback when no active document exists; the family's `documents` and
 * `considered_document_ids` keep them as historical evidence.
 */
function orderedFamilyDocumentIds(
  documents: readonly ResolvedDocumentPrecedenceRecord[],
): string[] {
  return documents
    .filter((document) => !isInactiveAuthorityTier(document))
    .map((document) => document.id);
}

export function resolveDocumentTruthCategoryIds(params: {
  families: readonly ResolvedDocumentPrecedenceFamily[];
  relationships?: readonly DocumentRelationshipRecord[];
}): ResolvedDocumentTruthCategoryIds {
  const { families, relationships = [] } = params;
  const familyByKey = new Map(families.map((family) => [family.family, family] as const));
  const contractDocs = familyByKey.get('contract')?.documents ?? [];
  const rateDocs = familyByKey.get('rate_sheet')?.documents ?? [];
  // F-2: a reference-only document is never a contract-identity source (the
  // validator reads contract_identity[0] as the contract document).
  const contractIdentity = orderedFamilyDocumentIds(
    contractDocs.filter((document) =>
      !isReferenceOnlyWithoutOperatorAuthority(document) && (
        document.resolved_subtype === 'base_contract' ||
        document.resolved_subtype === 'replacement_contract'
      ),
    ),
  );
  const complianceIds = orderedFamilyDocumentIds(
    contractDocs.filter((document) => document.resolved_subtype === 'compliance_requirements'),
  );
  const pricingIds = Array.from(new Set([
    ...orderedFamilyDocumentIds(
      contractDocs.filter((document) => normalizeText(document.document_type) === 'price sheet'),
    ),
    ...orderedFamilyDocumentIds(
      contractDocs.filter((document) => document.resolved_subtype === 'pricing_schedule'),
    ),
    ...orderedFamilyDocumentIds(rateDocs),
  ]));

  const contractIdentitySet = new Set(contractIdentity);
  const relationshipLinkedDocumentIds = (
    relationshipTypes: readonly CanonicalDocumentRelationshipType[],
  ): string[] => {
    const allowedTypes = new Set(relationshipTypes);
    return Array.from(new Set(
      relationships.flatMap((relationship) => {
        const relationshipType = canonicalizeRelationshipType(relationship.relationship_type);
        if (!relationshipType || !allowedTypes.has(relationshipType)) return [];

        const sourceIsContractIdentity = contractIdentitySet.has(relationship.source_document_id);
        const targetIsContractIdentity = contractIdentitySet.has(relationship.target_document_id);
        if (!sourceIsContractIdentity && !targetIsContractIdentity) return [];

        return [
          targetIsContractIdentity ? relationship.source_document_id : null,
          sourceIsContractIdentity ? relationship.target_document_id : null,
        ].filter((value): value is string => value != null && value.length > 0);
      }),
    ));
  };
  const prioritizeByRelationship = (
    candidateIds: readonly string[],
    relationshipTypes: readonly CanonicalDocumentRelationshipType[],
  ): string[] => {
    const allowedTypes = new Set(relationshipTypes);
    return Array.from(new Set(
      relationships
        .filter((relationship) => {
          const relationshipType = canonicalizeRelationshipType(relationship.relationship_type);
          if (!relationshipType || !allowedTypes.has(relationshipType)) {
            return false;
          }
          return contractIdentitySet.has(relationship.target_document_id)
            && candidateIds.includes(relationship.source_document_id);
        })
        .map((relationship) => relationship.source_document_id),
    ));
  };
  const linkedPricingIds = relationshipLinkedDocumentIds(['attached_to']);
  const linkedComplianceIds = relationshipLinkedDocumentIds(['supplements']);

  const duplicateDocumentIds = new Set(
    resolveDuplicateDocumentIdsForAuthority(
      relationships,
      resolveDuplicateResolutionEligibleIds(families.flatMap((family) => family.documents)),
    ),
  );
  const withoutDuplicateRepresentations = (documentIds: readonly string[]): string[] =>
    documentIds.filter((documentId) => !duplicateDocumentIds.has(documentId));
  // V1 final closure (re-audit A-04/OD-1): a relationship edge is evidence of
  // how documents relate, never authority. The linked merges below prepend
  // relationship endpoints, so current eligibility is re-applied to the merged
  // pricing categories: a reference-only, superseded or archived
  // endpoint stays in its family (history) but supplies no current pricing or
  // amended terms, however it is linked.
  const ineligibleDocumentIds = new Set(
    families.flatMap((family) => family.documents)
      .filter((document) => !isCurrentGoverningEligibleDocument(document))
      .map((document) => document.id),
  );
  const currentlyEligible = (documentIds: readonly string[]): string[] =>
    documentIds.filter((documentId) => !ineligibleDocumentIds.has(documentId));

  return {
    contract_identity: withoutDuplicateRepresentations(contractIdentity),
    pricing: currentlyEligible(withoutDuplicateRepresentations(Array.from(new Set([
      ...linkedPricingIds,
      ...prioritizeByRelationship(pricingIds, ['attached_to']),
      ...pricingIds,
      ...contractIdentity,
    ])))),
    compliance: withoutDuplicateRepresentations(Array.from(new Set([
      ...linkedComplianceIds,
      ...prioritizeByRelationship(complianceIds, ['supplements']),
      ...complianceIds,
      ...contractIdentity,
    ]))),
    amendments: currentlyEligible(withoutDuplicateRepresentations(Array.from(new Set([
      ...relationshipLinkedDocumentIds(['amends']),
      ...prioritizeByRelationship(orderedFamilyDocumentIds(contractDocs.filter((document) =>
        document.resolved_subtype === 'amendment' && !isReferenceOnlyWithoutOperatorAuthority(document))), ['amends']),
      ...orderedFamilyDocumentIds(contractDocs.filter((document) =>
        document.resolved_subtype === 'amendment' && !isReferenceOnlyWithoutOperatorAuthority(document))),
      ...contractIdentity,
    ])))),
  };
}

/**
 * A source sentence in a document's current A1 publication that describes a
 * contract ceiling as provisional, estimated or the like
 * (read_contract_ceiling_qualifications). It changes a ceiling's
 * applicability only through the precedence below: an applicable governing
 * amendment, never a detached, supplemental, archived or other document.
 */
export type ContractCeilingQualification = {
  documentId: string;
  publicationId: string | null;
  generationId: string | null;
  pageNumber: number | null;
  sentence: string;
  /**
   * 'unavailable': the document's current read is not serviceable (stale,
   * failed, unpublished) or its own ceiling evidence is not governing, so its
   * effect on the ceiling cannot be determined. Absent means 'current'.
   */
  availability?: 'current' | 'unavailable';
  generationStatus?: string | null;
};

export function isUnavailableCeilingSource(entry: ContractCeilingQualification): boolean {
  return entry.availability === 'unavailable';
}

type ContractCeilingPrecedence = Parameters<typeof resolveDocumentTruthCategoryIds>[0] & {
  ceilingQualifications?: readonly ContractCeilingQualification[];
  /** The qualifications could not be read: an amended ceiling cannot be settled. */
  ceilingQualificationsUnavailable?: boolean;
};

function applicableCeilingDocuments({ families, relationships = [] }: ContractCeilingPrecedence) {
  const family = families.find((entry) => entry.family === 'contract');
  const governor = family?.documents.find((document) => document.id === family.governing_document_id);
  if (!family || !governor) return null;

  const duplicateIds = new Set(resolveDuplicateDocumentIdsForAuthority(
    relationships, resolveDuplicateResolutionEligibleIds(families.flatMap((entry) => entry.documents)),
  ));
  const amendments = family.documents.filter((document) =>
    document.id !== governor.id && document.resolved_subtype === 'amendment'
      && document.project_id === governor.project_id && isCurrentGoverningEligibleDocument(document)
      && normalizeAuthorityStatus(document.authority_status) !== 'draft' && !duplicateIds.has(document.id),
  );
  const amendmentIds = new Set(amendments.map((document) => document.id));
  const scoped = relationships.filter((edge) => edge.project_id === governor.project_id
    && edge.source_document_id !== edge.target_document_id && amendmentIds.has(edge.source_document_id)
    && (amendmentIds.has(edge.target_document_id) || edge.target_document_id === governor.id));

  // Direction matters. An eligible amendment modifies the current base (possibly through
  // another applicable amendment). No detached, supplemental, or other-project endpoint is inherited.
  const linked = new Set([governor.id]);
  let lastCount = 0;
  while (lastCount !== linked.size) {
    lastCount = linked.size;
    for (const edge of scoped) {
      if (linked.has(edge.target_document_id) && canonicalizeRelationshipType(edge.relationship_type) === 'amends') {
        linked.add(edge.source_document_id);
      }
    }
  }
  const applicable = amendments.filter((document) => linked.has(document.id)).map((document): EnrichedDocument => ({
    ...document,
    authority_tier: authorityTier(normalizeAuthorityStatus(document.authority_status)),
    role_priority: rolePriority(document.family, document.resolved_role, document.resolved_subtype),
    effective_timestamp: parseTimestamp(document.effective_date),
    created_timestamp: parseTimestamp(document.created_at) ?? 0,
  }));
  const relationshipStats = buildRelationshipStats(applicable, scoped);
  const hasOverride = applicable.some((document) => document.operator_override_precedence);
  const compare = (left: EnrichedDocument, right: EnrichedDocument) =>
    compareAuthorityPrecedence(left, right, relationshipStats, hasOverride);

  // Stable inventory order. IDs only keep the evidence set stable; they never settle a conflict.
  applicable.sort((left, right) => compare(left, right) || compareStrings(left.id, right.id));
  return { governor, applicable, compare };
}

/** Every dependency, including contenders without a currently verified ceiling and the base. */
export function contractCeilingDocumentIds(params: ContractCeilingPrecedence): string[] {
  const scope = applicableCeilingDocuments(params);
  return scope ? [...scope.applicable.map((document) => document.id), scope.governor.id] : [];
}

export type CeilingHoldSource = Readonly<{
  documentId: string;
  /** The document's display name, from the precedence record. */
  documentName: string | null;
  /** A generation status (stale, failed, uninitialized, pending_evidence_review, …), or why else it holds. */
  reason: string;
}>;

/**
 * V1 operational continuity (C-1/C-2): the documents responsible for an
 * UNAVAILABLE contract ceiling, from the same scope and qualification markers
 * the resolver used (no second decision). Governing amendments whose authority
 * cannot be read come first, in precedence order; when the qualifications
 * could not be read at all the governing contract is named. Detached,
 * supplemental or ineligible documents never appear: they do not decide the
 * ceiling. An empty list means no governing source is unavailable (the ceiling
 * is simply not stated or not verified).
 */
export function unavailableCeilingSources(params: ContractCeilingPrecedence): CeilingHoldSource[] {
  const scope = applicableCeilingDocuments(params);
  if (!scope) return [];
  const name = (document: { title?: string | null; name?: string | null }) => document.title?.trim() || document.name?.trim() || null;
  if (params.ceilingQualificationsUnavailable) {
    return [{ documentId: scope.governor.id, documentName: name(scope.governor), reason: 'qualification_read_failed' }];
  }
  const markers = new Map((params.ceilingQualifications ?? []).filter(isUnavailableCeilingSource)
    .map((entry) => [entry.documentId, entry.generationStatus ?? 'unavailable'] as const));
  return [...scope.applicable, scope.governor]
    .filter((document) => markers.has(document.id))
    .map((document) => ({ documentId: document.id, documentName: name(document), reason: markers.get(document.id)! }));
}

/**
 * The ceiling authority a reader relied on is still current: the same ceiling
 * documents, revisions, relationships and applicability statements (including
 * unavailable sources), and the final statement read itself succeeded. A failed
 * required recheck is never treated as unchanged.
 */
type CeilingAuthoritySnapshot = {
  documents: readonly { id: string; authority_revision?: string | null }[];
  relationships: readonly DocumentRelationshipRecord[];
  families: readonly ResolvedDocumentPrecedenceFamily[];
  ceilingQualifications?: readonly ContractCeilingQualification[];
  ceilingQualificationsUnavailable?: boolean;
};

export function sameContractCeilingAuthority(
  current: CeilingAuthoritySnapshot,
  initial: CeilingAuthoritySnapshot,
  ids: readonly string[],
  options: { historical?: boolean } = {},
): boolean {
  if (current.ceilingQualificationsUnavailable || initial.ceilingQualificationsUnavailable) return false;
  const currentSources = new Map(current.documents.map((doc) => [doc.id, doc]));
  const initialSources = new Map(initial.documents.map((doc) => [doc.id, doc]));
  const requiredDocuments = new Set(ids);
  const requiredQualifications = (snapshot: CeilingAuthoritySnapshot) =>
    (snapshot.ceilingQualifications ?? []).filter((entry) => requiredDocuments.has(entry.documentId));
  return (options.historical || JSON.stringify(contractCeilingDocumentIds(current)) === JSON.stringify(ids))
    && ids.every((id) => currentSources.has(id)
      && currentSources.get(id)?.authority_revision === initialSources.get(id)?.authority_revision)
    && (options.historical || JSON.stringify(current.relationships) === JSON.stringify(initial.relationships))
    && JSON.stringify(requiredQualifications(current)) === JSON.stringify(requiredQualifications(initial));
}

/** Select a verified ceiling without settling contradictory terms on upload or relationship row order. */
export function resolveContractCeilingSource<T>(
  params: ContractCeilingPrecedence,
  readValue: (documentId: string, isBase: boolean) => T | null,
): { status: 'selected'; documentId: string; value: T }
  | { status: 'conflict'; documentIds: string[] }
  | { status: 'unresolved'; documentId: string; value: T; qualifications: ContractCeilingQualification[] }
  | { status: 'unavailable' } {
  const scope = applicableCeilingDocuments(params);
  if (!scope) return { status: 'unavailable' };
  // Fail closed: with unreadable qualifications, an applicable amendment may
  // qualify the ceiling, so nothing is settled; an unamended base is unaffected.
  if (params.ceilingQualificationsUnavailable && scope.applicable.length > 0) return { status: 'unavailable' };
  const qualificationsOf = (documentId: string) => (params.ceilingQualifications ?? [])
    .filter((entry) => entry.documentId === documentId && !isUnavailableCeilingSource(entry));
  const unavailableOf = (documentId: string) => (params.ceilingQualifications ?? [])
    .some((entry) => entry.documentId === documentId && isUnavailableCeilingSource(entry));
  // An applicable governing amendment either replaces the ceiling (a value) or,
  // without a value, qualifies the ceiling it amends (a source sentence calling
  // it provisional or estimated). The highest-precedence one decides. An
  // applicable amendment whose authority cannot be read (stale, failed,
  // unpublished, or a non-governing ceiling of its own) is not absent: it
  // decides too, and nothing is settled.
  type Candidate = { document: (typeof scope.applicable)[number]; value: T | null;
    qualifications: ContractCeilingQualification[]; unavailable: boolean };
  const candidates = scope.applicable.flatMap((document): Candidate[] => {
    const value = readValue(document.id, false);
    if (value !== null) return [{ document, value, qualifications: [], unavailable: false }];
    const qualifications = qualificationsOf(document.id);
    if (qualifications.length > 0) return [{ document, value: null, qualifications, unavailable: false }];
    return unavailableOf(document.id) ? [{ document, value: null, qualifications: [], unavailable: true }] : [];
  });
  const first = candidates[0];
  if (first) {
    const competing = candidates.filter(({ document }) => scope.compare(first.document, document) === 0);
    if (competing.length > 1) return { status: 'conflict', documentIds: competing.map(({ document }) => document.id) };
    if (first.value !== null) return { status: 'selected', documentId: first.document.id, value: first.value };
    if (first.unavailable) return { status: 'unavailable' };
    // The amendment does not establish a replacement amount; the ceiling it
    // amends keeps its stated amount but is not unconditionally governing.
    // That ceiling is the next applicable one below it (a lower amendment's
    // amount, else the base), resolved the same way.
    // Unreadable lower amendments still hold it.
    const amended = resolveContractCeilingSource({ ...params,
      ceilingQualifications: (params.ceilingQualifications ?? [])
        .filter((entry) => isUnavailableCeilingSource(entry) && entry.documentId !== first.document.id) },
      (documentId, isBase) => documentId === first.document.id ? null : readValue(documentId, isBase));
    if (amended.status === 'selected') {
      return { status: 'unresolved', documentId: amended.documentId, value: amended.value, qualifications: first.qualifications };
    }
    return amended.status === 'conflict' ? amended : { status: 'unavailable' };
  }
  const base = readValue(scope.governor.id, true);
  return base === null ? { status: 'unavailable' } : { status: 'selected', documentId: scope.governor.id, value: base };
}

export function resolveDocumentPrecedence(params: {
  documents: DocumentPrecedenceRecord[];
  relationships?: DocumentRelationshipRecord[];
}): ResolvedDocumentPrecedenceFamily[] {
  const { documents, relationships = [] } = params;
  const documentLabelsById = new Map(
    documents.map((document) => [
      document.id,
      {
        title: document.title,
        name: document.name,
      },
    ] as const),
  );
  const documentsById = new Map<string, EnrichedDocument>();
  const familyBuckets = new Map<GoverningDocumentFamily, EnrichedDocument[]>();

  for (const document of documents) {
    const family = inferGoverningDocumentFamily(document);
    if (!family) continue;

    const resolvedRole = inferDocumentRole(document, family);
    const resolvedSubtype = inferDocumentSubtype(document, family, resolvedRole);
    const normalizedAuthorityStatus = normalizeAuthorityStatus(document.authority_status ?? null);
    const enriched: EnrichedDocument = {
      ...document,
      family,
      resolved_role: resolvedRole,
      resolved_subtype: resolvedSubtype,
      authority_tier: authorityTier(normalizedAuthorityStatus),
      role_priority: rolePriority(family, resolvedRole, resolvedSubtype),
      effective_timestamp: parseTimestamp(document.effective_date ?? null),
      created_timestamp: parseTimestamp(document.created_at) ?? 0,
    };

    documentsById.set(document.id, enriched);
    const existing = familyBuckets.get(family) ?? [];
    existing.push(enriched);
    familyBuckets.set(family, existing);
  }

  // Resolved once, project-wide, over every relationship. Scoping this per
  // family would silently ignore a disposition whose two copies classified into
  // different families — the common shape when OCR variance shifts one upload's
  // inferred type — and would disagree with the validator's global view.
  const duplicateDocumentIds = new Set(
    resolveDuplicateDocumentIdsForAuthority(
      relationships,
      resolveDuplicateResolutionEligibleIds([...documentsById.values()]),
    ),
  );

  return GOVERNING_DOCUMENT_FAMILIES.flatMap((family) => {
    const familyDocuments = familyBuckets.get(family) ?? [];
    if (familyDocuments.length === 0) return [];
    const familyDocumentIds = new Set(familyDocuments.map((document) => document.id));

    const familyRelationships = relationships.filter((relationship) => {
      if (relationship.project_id == null) return false;
      if (relationship.project_id !== familyDocuments[0]?.project_id) return false;
      if (
        !documentLabelsById.has(relationship.source_document_id)
        || !documentLabelsById.has(relationship.target_document_id)
      ) {
        return false;
      }
      return familyDocumentIds.has(relationship.source_document_id)
        || familyDocumentIds.has(relationship.target_document_id);
    });
    const relationshipStats = buildRelationshipStats(familyDocuments, familyRelationships);
    const hasOperatorOverride = familyDocuments.some((document) => document.operator_override_precedence);

    const sortedDocuments = [...familyDocuments].sort((left, right) => {
      const authorityCompare = compareAuthorityPrecedence(left, right, relationshipStats, hasOperatorOverride);
      if (authorityCompare !== 0) return authorityCompare;

      if (left.created_timestamp !== right.created_timestamp) {
        return right.created_timestamp - left.created_timestamp;
      }

      const titleCompare = compareStrings(left.title ?? left.name, right.title ?? right.name);
      if (titleCompare !== 0) return titleCompare;

      return compareStrings(left.id, right.id);
    });

    const winner = selectGoverningDocument({
      family,
      sortedDocuments,
      relationshipStats,
      relationships: familyRelationships,
      duplicateDocumentIds,
    });
    // A disposition only explains the selection when removing the duplicate
    // actually changed it. Attributing every winner that happens to be a
    // disposition target would credit the disposition for selections it did not
    // cause, and would hide the real discriminator against other candidates.
    const winnerIgnoringDuplicateDisposition = duplicateDocumentIds.size > 0
      ? selectGoverningDocument({
          family,
          sortedDocuments,
          relationshipStats,
          relationships: familyRelationships,
          duplicateDocumentIds: EMPTY_DOCUMENT_ID_SET,
        })
      : winner;
    const duplicateDispositionChangedWinner =
      winner != null && winnerIgnoringDuplicateDisposition?.id !== winner.id;

    const governingReason = winner
      ? determineReason({
          winner,
          sortedDocuments,
          relationshipStats,
          hasOperatorOverride,
          duplicateDispositionChangedWinner,
          duplicateDocumentIds,
        })
      : null;
    const governingReasonDetail = winner && governingReason
      ? buildReasonDetail({
          family,
          winner,
          reason: governingReason,
          sortedDocuments,
          relationshipStats,
        })
      : null;
    const governingDocumentId = winner?.id ?? null;
    const consideredDocumentIds = sortedDocuments.map((document) => document.id);

    return [{
      family,
      label: FAMILY_LABELS[family],
      governing_document_id: governingDocumentId,
      governing_reason: governingReason,
      governing_reason_detail: governingReasonDetail,
      has_operator_override: hasOperatorOverride,
      considered_document_ids: consideredDocumentIds,
      documents: sortedDocuments.map((document, index) => ({
        ...document,
        resolved_order: index,
        is_governing: document.id === governingDocumentId,
        governing_document_id: governingDocumentId,
        governing_reason: governingReason,
        governing_reason_detail: governingReasonDetail,
        considered_document_ids: consideredDocumentIds,
        relationship_summary: relationshipSummary(document, documentLabelsById, familyRelationships),
      })),
    }];
  });
}
