import {
  classifyContractualAuthority,
  type ContractualAuthorityClass,
} from '@/lib/contracts/instrumentAuthority';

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

/**
 * A native email never infers a family (inferGoverningDocumentFamily), so it
 * cannot govern anything. When the operator has linked one as amending or
 * superseding a contract-family document, it joins that family as a linked
 * document so the contract ceiling path can see it, classify it as
 * correspondence (lib/contracts/instrumentAuthority.ts), exclude it and say
 * why. The link never makes it binding.
 */
function emailFamiliesFromOperatorLinks(
  documents: readonly DocumentPrecedenceRecord[],
  relationships: readonly DocumentRelationshipRecord[],
  inferred: ReadonlyMap<string, GoverningDocumentFamily | null>,
): Map<string, GoverningDocumentFamily> {
  const byId = new Map(documents.map((document) => [document.id, document] as const));
  const joined = new Map<string, GoverningDocumentFamily>();
  for (const edge of relationships) {
    const type = canonicalizeRelationshipType(edge.relationship_type);
    if (type !== 'amends' && type !== 'supersedes') continue;
    const source = byId.get(edge.source_document_id);
    const target = byId.get(edge.target_document_id);
    if (!source || !target || source.id === target.id || inferred.get(source.id) != null
      || !isEmailOriginDocument(source) || inferred.get(target.id) !== 'contract'
      || source.project_id == null || source.project_id !== target.project_id
      || (edge.project_id != null && edge.project_id !== source.project_id)) continue;
    joined.set(source.id, 'contract');
  }
  return joined;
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

/**
 * Contractual authority from the document's own identity
 * (lib/contracts/instrumentAuthority.ts) bounds its rank in the contract
 * family: a change order, amendment or memorandum of understanding filed as a
 * contract ranks as an amendment, and correspondence, proposals and
 * authorization records rank as supporting documents. A later upload of one of
 * them never outranks the base contract it depends on. Operator overrides sort
 * ahead of role priority and are unaffected.
 */
function contractAuthorityPriority(
  document: DocumentPrecedenceRecord,
  family: GoverningDocumentFamily,
  priority: number,
): number {
  if (family !== 'contract') return priority;
  const authority = classifyContractualAuthority(document);
  if (!authority.binding) return Math.max(priority, rolePriority('contract', 'supporting_attachment', 'supporting_document'));
  if (authority.dependent) return Math.max(priority, rolePriority('contract', 'contract_amendment', 'amendment'));
  return priority;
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

function buildRelationshipStats(
  documents: EnrichedDocument[],
  relationships: DocumentRelationshipRecord[],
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
  const authority = classifyContractualAuthority(document);
  if (authority.dependent || authority.authorityClass === 'correspondence' || authority.authorityClass === 'authorization_record') {
    return false;
  }
  switch (document.resolved_subtype) {
    case 'base_contract':
      return true;
    case 'replacement_contract':
      return (relationshipStats.get(document.id)?.outgoing_supersedes ?? 0) > 0
        || Boolean(document.operator_override_precedence);
    case 'pricing_schedule':
    case 'compliance_requirements':
      return Boolean(document.operator_override_precedence) && authority.binding;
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

  if (family === 'rate_sheet') {
    const bindingRateSheets = eligibleDocuments.filter(
      (document) => classifyContractualAuthority(document).binding,
    );
    return bindingRateSheets[0] ?? null;
  }

  if (family !== 'contract') return eligibleDocuments[0] ?? null;

  const candidates = eligibleDocuments.filter((document) =>
    isContractGoverningCandidate(document, relationshipStats),
  );

  return candidates[0] ?? null;
}

function isInactiveAuthorityTier(
  document: Pick<ResolvedDocumentPrecedenceRecord, 'authority_status'>,
): boolean {
  return normalizeAuthorityStatus(document.authority_status ?? null) === 'superseded'
    || normalizeAuthorityStatus(document.authority_status ?? null) === 'archived';
}

function orderedFamilyDocumentIds(
  documents: readonly ResolvedDocumentPrecedenceRecord[],
): string[] {
  const active = documents.filter((document) => !isInactiveAuthorityTier(document));
  const ordered = active.length > 0 ? active : [...documents];
  return ordered.map((document) => document.id);
}

export function resolveDocumentTruthCategoryIds(params: {
  families: readonly ResolvedDocumentPrecedenceFamily[];
  relationships?: readonly DocumentRelationshipRecord[];
}): ResolvedDocumentTruthCategoryIds {
  const { families, relationships = [] } = params;
  const familyByKey = new Map(families.map((family) => [family.family, family] as const));
  const allPrecedenceById = new Map(
    families.flatMap((family) => family.documents.map((document) => [document.id, document] as const)),
  );
  const authorityOf = (document: Pick<ResolvedDocumentPrecedenceRecord, 'title' | 'name' | 'document_type' | 'authority_status'>) =>
    classifyContractualAuthority(document);
  const contractDocs = familyByKey.get('contract')?.documents ?? [];
  const rateDocs = familyByKey.get('rate_sheet')?.documents ?? [];
  const contractIdentity = orderedFamilyDocumentIds(
    contractDocs.filter((document) => {
      const authority = authorityOf(document);
      if (authority.dependent || authority.authorityClass === 'correspondence' || authority.authorityClass === 'authorization_record') {
        return false;
      }
      return document.resolved_subtype === 'base_contract'
        || document.resolved_subtype === 'replacement_contract';
    }),
  );
  const amendmentIds = orderedFamilyDocumentIds(
    contractDocs.filter((document) => {
      const authority = authorityOf(document);
      if (!authority.binding) return false;
      return document.resolved_subtype === 'amendment' || authority.dependent;
    }),
  );
  const complianceIds = orderedFamilyDocumentIds(
    contractDocs.filter((document) => document.resolved_subtype === 'compliance_requirements'),
  );
  const pricingIds = Array.from(new Set([
    ...orderedFamilyDocumentIds(
      contractDocs.filter((document) =>
        normalizeText(document.document_type) === 'price sheet' && authorityOf(document).binding,
      ),
    ),
    ...orderedFamilyDocumentIds(
      contractDocs.filter((document) =>
        document.resolved_subtype === 'pricing_schedule' && authorityOf(document).binding,
      ),
    ),
    ...orderedFamilyDocumentIds(
      rateDocs.filter((document) => authorityOf(document).binding),
    ),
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
  const isBindingKnownDocumentId = (documentId: string): boolean => {
    const record = allPrecedenceById.get(documentId);
    return record ? authorityOf(record).binding : true;
  };
  const linkedPricingIds = relationshipLinkedDocumentIds(['attached_to']).filter(isBindingKnownDocumentId);
  const linkedComplianceIds = relationshipLinkedDocumentIds(['supplements']);
  const linkedAmendmentIds = relationshipLinkedDocumentIds(['amends']).filter(isBindingKnownDocumentId);

  const duplicateDocumentIds = new Set(
    resolveDuplicateDocumentIdsForAuthority(
      relationships,
      resolveDuplicateResolutionEligibleIds(families.flatMap((family) => family.documents)),
    ),
  );
  const withoutDuplicateRepresentations = (documentIds: readonly string[]): string[] =>
    documentIds.filter((documentId) => !duplicateDocumentIds.has(documentId));

  return {
    contract_identity: withoutDuplicateRepresentations(contractIdentity),
    pricing: withoutDuplicateRepresentations(Array.from(new Set([
      ...linkedPricingIds,
      ...prioritizeByRelationship(pricingIds, ['attached_to']),
      ...pricingIds,
      ...contractIdentity,
    ]))),
    compliance: withoutDuplicateRepresentations(Array.from(new Set([
      ...linkedComplianceIds,
      ...prioritizeByRelationship(complianceIds, ['supplements']),
      ...complianceIds,
      ...contractIdentity,
    ]))),
    amendments: withoutDuplicateRepresentations(Array.from(new Set([
      ...linkedAmendmentIds,
      ...prioritizeByRelationship(amendmentIds, ['amends']),
      ...amendmentIds,
      ...contractIdentity,
    ]))),
  };
}

export type ContractCeilingChainAmendment = Readonly<{
  document: ResolvedDocumentPrecedenceRecord;
  /** The documents this amendment directly amends (the base or another linked amendment). */
  amendsDocumentIds: readonly string[];
}>;

export type ContractCeilingChain = Readonly<{
  governor: ResolvedDocumentPrecedenceRecord;
  competingGovernorIds?: readonly string[];
  /** Eligible amendments connected to the governing contract by `amends` edges, directly or through each other. */
  linked: readonly ContractCeilingChainAmendment[];
  /** Eligible amendments of this project with no `amends` path to the governing contract. */
  unlinkedDocumentIds: readonly string[];
  /** Amendment-classified correspondence (an email or letter): a proposal, never an instrument. */
  correspondenceDocumentIds: readonly string[];
  /**
   * Proposed, draft or unexecuted instruments and authorization records
   * (minutes, agendas, resolutions): never an instrument, even when linked.
   */
  nonBindingDocumentIds?: readonly string[];
}>;

/**
 * The structure a contract ceiling may follow: the governing contract and the
 * amendments connected to it by `amends` relationships. Structure only, no
 * dates, values or parties: an amendment joins the chain through a
 * relationship (operator-confirmed or accepted from a proposal), never because
 * it was uploaded last. Only same-project, active, non-duplicate amendments
 * count; superseded, archived, draft and reference-only records never do.
 *
 * Contractual authority comes from the document's own identity
 * (lib/contracts/instrumentAuthority.ts): correspondence, proposals and
 * authorization records never govern and never join the chain. A change
 * order, amendment or memorandum of understanding filed as a base contract is
 * a dependent instrument, not a competing governing contract: it joins only
 * through an `amends` link.
 */
export function resolveContractCeilingChain(params: {
  families: readonly ResolvedDocumentPrecedenceFamily[];
  relationships?: readonly DocumentRelationshipRecord[];
}): ContractCeilingChain | null {
  const { families, relationships = [] } = params;
  const family = families.find((entry) => entry.family === 'contract');
  const governor = family?.documents.find((document) => document.id === family.governing_document_id);
  if (!family || !governor || !governor.project_id
    || authorityTier(normalizeAuthorityStatus(governor.authority_status ?? null)) !== 0) return null;
  // Only a binding base agreement governs the ceiling. A dependent instrument
  // (MOU, change order, amendment) modifies an agreement that is missing when
  // no base contract is present; neither upload recency nor operator ranking
  // turns a dependent or non-binding record into a base agreement.
  const governorAuthority = classifyContractualAuthority(governor);
  if (!governorAuthority.binding || governorAuthority.dependent) return null;

  const duplicateIds = new Set(resolveDuplicateDocumentIdsForAuthority(
    [...relationships],
    resolveDuplicateResolutionEligibleIds(families.flatMap((entry) => entry.documents)),
  ));
  const superseded = new Set(relationships.filter((edge) =>
    edge.project_id === governor.project_id && edge.source_document_id === governor.id
      && canonicalizeRelationshipType(edge.relationship_type) === 'supersedes')
    .map((edge) => edge.target_document_id));
  const authority = new Map(family.documents.map((document) =>
    [document.id, classifyContractualAuthority(document).authorityClass] as const));
  const competingGovernorIds = family.documents.filter((document) =>
    document.id !== governor.id && document.project_id === governor.project_id
      && document.resolved_subtype === 'base_contract' && authority.get(document.id) === 'unclassified'
      && authorityTier(normalizeAuthorityStatus(document.authority_status ?? null)) === 0
      && !duplicateIds.has(document.id) && !superseded.has(document.id)
      && (!governor.operator_override_precedence || (document.operator_override_precedence
        && (document.precedence_rank ?? Infinity) <= (governor.precedence_rank ?? Infinity)))
      && !relationships.some((edge) => edge.project_id === governor.project_id
        && edge.source_document_id === document.id && edge.target_document_id === governor.id
        && canonicalizeRelationshipType(edge.relationship_type) === 'attached_to'))
    .map((document) => document.id).sort(compareStrings);
  const amendmentCandidates = family.documents.filter((document) =>
    document.id !== governor.id
      && (document.resolved_subtype === 'amendment'
        || (document.resolved_subtype === 'base_contract' && authority.get(document.id) !== 'unclassified'))
      && document.project_id != null
      && document.project_id === governor.project_id
      && authorityTier(normalizeAuthorityStatus(document.authority_status ?? null)) === 0
      && !duplicateIds.has(document.id));
  // A non-binding document the operator linked as amending or superseding a
  // family document is reported whatever its authority status (an uploaded
  // email is stored reference_only), so the exclusion is explained, not silent.
  const familyIds = new Set(family.documents.map((document) => document.id));
  const operatorLinkedIds = new Set(relationships.filter((edge) =>
    edge.project_id === governor.project_id && familyIds.has(edge.target_document_id)
      && ['amends', 'supersedes'].includes(canonicalizeRelationshipType(edge.relationship_type) ?? ''))
    .map((edge) => edge.source_document_id));
  const idsOf = (classes: readonly ContractualAuthorityClass[]) => family.documents
    .filter((document) => classes.includes(authority.get(document.id)!)
      && (amendmentCandidates.includes(document)
        || (operatorLinkedIds.has(document.id) && document.id !== governor.id
          && document.project_id === governor.project_id && !duplicateIds.has(document.id))))
    .map((document) => document.id)
    .sort(compareStrings);
  const correspondenceDocumentIds = idsOf(['correspondence']);
  const nonBindingDocumentIds = idsOf(['proposal', 'authorization_record']);
  const amendments = amendmentCandidates.filter((document) =>
    !['correspondence', 'proposal', 'authorization_record'].includes(authority.get(document.id)!));
  const amendmentIds = new Set(amendments.map((document) => document.id));
  const scoped = relationships.filter((edge) =>
    edge.project_id === governor.project_id
      && edge.source_document_id !== edge.target_document_id
      && canonicalizeRelationshipType(edge.relationship_type) === 'amends'
      && amendmentIds.has(edge.source_document_id)
      && (amendmentIds.has(edge.target_document_id) || edge.target_document_id === governor.id));

  // Direction matters: an amendment modifies the base, possibly through another
  // linked amendment. Nothing is inherited from a detached or other-project endpoint.
  const linked = new Set<string>([governor.id]);
  let lastSize = -1;
  while (lastSize !== linked.size) {
    lastSize = linked.size;
    for (const edge of scoped) {
      if (linked.has(edge.target_document_id)) linked.add(edge.source_document_id);
    }
  }
  const amendsBySource = new Map<string, Set<string>>();
  for (const edge of scoped) {
    if (!linked.has(edge.source_document_id) || !linked.has(edge.target_document_id)) continue;
    const targets = amendsBySource.get(edge.source_document_id) ?? new Set<string>();
    targets.add(edge.target_document_id);
    amendsBySource.set(edge.source_document_id, targets);
  }

  return {
    governor,
    competingGovernorIds,
    linked: amendments
      .filter((document) => linked.has(document.id))
      .sort((left, right) => compareStrings(left.id, right.id))
      .map((document) => ({
        document,
        amendsDocumentIds: [...(amendsBySource.get(document.id) ?? [])].sort(compareStrings),
      })),
    unlinkedDocumentIds: amendments
      .filter((document) => !linked.has(document.id))
      .map((document) => document.id)
      .sort(compareStrings),
    correspondenceDocumentIds,
    nonBindingDocumentIds,
  };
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

  const inferredFamilies = new Map(documents.map((document) => [document.id, inferGoverningDocumentFamily(document)] as const));
  const linkedEmailFamilies = emailFamiliesFromOperatorLinks(documents, relationships, inferredFamilies);
  for (const document of documents) {
    const family = inferredFamilies.get(document.id) ?? linkedEmailFamilies.get(document.id) ?? null;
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
      role_priority: contractAuthorityPriority(document, family, rolePriority(family, resolvedRole, resolvedSubtype)),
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
      if (effectiveCompare !== 0) return effectiveCompare;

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
