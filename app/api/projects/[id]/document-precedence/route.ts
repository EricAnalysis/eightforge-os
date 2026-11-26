import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AUTHORITY_STATUS_VALUES,
  DOCUMENT_RELATIONSHIP_TYPES,
  DOCUMENT_SUBTYPE_VALUES,
  GOVERNING_DOCUMENT_FAMILIES,
  canonicalizeRelationshipType,
  getDocumentRelationshipLabel,
  isCurrentGoverningEligibleDocument,
  resolveDocumentPrecedence,
  type AuthorityStatus,
  type DocumentRelationshipType,
  type DocumentSubtype,
  type GoverningDocumentFamily,
} from '@/lib/documentPrecedence';
import { getActorContext } from '@/lib/server/getActorContext';
import { loadProjectDocumentPrecedenceSnapshot } from '@/lib/server/documentPrecedence';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import {
  readProposalForLink,
  recordRelationshipProposalReview,
  relationshipProposalDecided,
  type RecordRelationshipProposalReviewResult,
} from '@/lib/server/relationshipProposals';
import { requestDocumentPrecedenceRevalidation } from '@/lib/validator/revalidationRequests';

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

function titleize(value: string | null | undefined): string {
  if (!value) return 'Unknown';
  return value
    .replace(/[_-]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function documentLabel(document: { title?: string | null; name?: string | null } | null | undefined): string {
  return document?.title?.trim() || document?.name || 'Document';
}

/**
 * Structural metadata only. The PATCH body carries operator-authored free text
 * — a duplicate disposition's `reason` and `evidenceReference` — which is
 * retained deliberately in the append-only activity record and must not be
 * copied into generic server logs. Identifiers and enum-shaped fields are
 * allow-listed here; nothing else from the body is logged.
 */
export function buildPatchLogMetadata(
  projectId: string,
  action: string,
  body: unknown,
): Record<string, unknown> {
  const source = (body ?? {}) as Record<string, unknown>;
  const identifier = (key: string): string | undefined =>
    typeof source[key] === 'string' ? (source[key] as string) : undefined;

  return {
    action,
    projectId,
    ...(identifier('documentId') ? { documentId: identifier('documentId') } : {}),
    ...(identifier('sourceDocumentId') ? { sourceDocumentId: identifier('sourceDocumentId') } : {}),
    ...(identifier('targetDocumentId') ? { targetDocumentId: identifier('targetDocumentId') } : {}),
    ...(identifier('relationshipId') ? { relationshipId: identifier('relationshipId') } : {}),
    ...(identifier('relationshipType') ? { relationshipType: identifier('relationshipType') } : {}),
    ...(typeof source.reason === 'string' ? { hasReason: true } : {}),
    ...(typeof source.evidenceReference === 'string' ? { hasEvidenceReference: true } : {}),
  };
}

/** Postgres unique_violation, raised when a concurrent request won the edge. */

function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function duplicateRelationshipWouldCycle(params: {
  sourceDocumentId: string;
  targetDocumentId: string;
  relationships: readonly { source_document_id: string; target_document_id: string; relationship_type: string }[];
}): boolean {
  const targetsBySource = new Map<string, Set<string>>();
  for (const relationship of params.relationships) {
    if (canonicalizeRelationshipType(relationship.relationship_type) !== 'duplicate_of') continue;
    const targets = targetsBySource.get(relationship.source_document_id) ?? new Set<string>();
    targets.add(relationship.target_document_id);
    targetsBySource.set(relationship.source_document_id, targets);
  }
  const proposedTargets = targetsBySource.get(params.sourceDocumentId) ?? new Set<string>();
  proposedTargets.add(params.targetDocumentId);
  targetsBySource.set(params.sourceDocumentId, proposedTargets);

  const pending = [params.targetDocumentId];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (current === params.sourceDocumentId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    pending.push(...(targetsBySource.get(current) ?? []));
  }
  return false;
}

function assertPrecedenceRank(value: unknown): asserts value is number | null {
  if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) {
    throw new Error('precedence_rank must be a number or null');
  }
}

function coercePrecedenceRank(value: unknown): number | null {
  const safePrecedenceRank =
    value === true ? 1
      : value === false ? null
        : typeof value === 'number' && Number.isFinite(value) ? value
          : null;

  assertPrecedenceRank(safePrecedenceRank);
  return safePrecedenceRank;
}

/** The id of an existing relationship edge (a concurrent link may have won the unique index). */
async function projectExists(
  projectId: string,
  organizationId: string,
): Promise<
  | { exists: true; admin: NonNullable<ReturnType<typeof getSupabaseAdmin>> }
  | { exists: false; error: string; status: number }
> {
  const admin = getSupabaseAdmin();
  if (!admin) return { error: 'Server not configured', status: 503 as const, exists: false };

  const { data, error } = await admin
    .from('projects')
    .select('id')
    .eq('id', projectId)
    .eq('organization_id', organizationId)
    .maybeSingle();

  if (error) return { error: error.message, status: 500 as const, exists: false };
  if (!data) return { error: 'Project not found', status: 404 as const, exists: false };

  return { exists: true as const, admin };
}

function isValidFamily(value: unknown): value is GoverningDocumentFamily {
  return typeof value === 'string' &&
    GOVERNING_DOCUMENT_FAMILIES.includes(value as GoverningDocumentFamily);
}

function isValidAuthorityStatus(value: unknown): value is AuthorityStatus {
  return typeof value === 'string' &&
    AUTHORITY_STATUS_VALUES.includes(value as AuthorityStatus);
}

function isValidRelationshipType(value: unknown): value is DocumentRelationshipType {
  return typeof value === 'string' &&
    DOCUMENT_RELATIONSHIP_TYPES.includes(value as DocumentRelationshipType);
}

function isValidDocumentSubtype(value: unknown): value is DocumentSubtype {
  return typeof value === 'string'
    && DOCUMENT_SUBTYPE_VALUES.includes(value as DocumentSubtype);
}

// ── V1 final closure: governance decisions are one atomic, journaled write ──
// set_governing, move, revert_to_automatic, set_authority_status and
// set_document_subtype compute the family update from the loaded snapshot,
// resolve the resulting families in memory (so the journal names the actual
// resulting governor), and commit the update with its journal through
// apply_document_precedence_decision: one transaction that locks the project
// and documents, refuses a concurrent change of any affected document, and
// writes nothing on failure. An ineligible target (reference-only, superseded,
// archived) is refused; a reorder that changes nothing writes nothing.
const GOVERNANCE_ACTIONS = new Set([
  'set_governing', 'move', 'revert_to_automatic', 'set_authority_status', 'set_document_subtype',
]);

type PrecedenceUpdate = {
  id: string;
  authority_status?: string | null;
  operator_override_precedence?: boolean;
  precedence_rank?: number | null;
  document_subtype?: string | null;
};

type GovernanceEvent = {
  entity_type: 'document' | 'project';
  entity_id: string;
  event_type: 'governing_document_changed' | 'document_precedence_changed' | 'document_subtype_updated';
  old_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
};

type PrecedenceSnapshot = Awaited<ReturnType<typeof loadProjectDocumentPrecedenceSnapshot>>;

// ── V1 final closure (Codex B-01, D-01A, D-02A): the operator's decision view ──
// Every authority-changing request carries what the operator saw: a stable
// request id for this intent, the source SHA-256 of each document they
// reviewed, every project document's authority fields and the relationship
// ids. The database commits only against that view (and those sources); a
// retry of the same request replays its recorded outcome.
type DecisionView = {
  requestId: string;
  reviewedSources: Record<string, string>;
  expectedDocuments: Array<{
    id: string;
    authority_status: string | null;
    operator_override_precedence: boolean;
    precedence_rank: number | null;
    document_subtype: string | null;
  }>;
  expectedRelationshipIds: string[];
};

const SHA256 = /^[0-9a-f]{64}$/;

function readDecisionView(body: Record<string, unknown>): DecisionView | string {
  const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
  if (!requestId || requestId.length > 200) return 'requestId is required';
  const reviewed = body.reviewedSources;
  if (!reviewed || typeof reviewed !== 'object' || Array.isArray(reviewed)) {
    return 'reviewedSources (the source each reviewed document was on) is required';
  }
  const reviewedSources: Record<string, string> = {};
  for (const [documentId, sha] of Object.entries(reviewed as Record<string, unknown>)) {
    if (typeof sha !== 'string' || !SHA256.test(sha)) return 'reviewedSources must map document ids to source SHA-256 values';
    reviewedSources[documentId] = sha;
  }
  if (!Array.isArray(body.expectedDocuments) || !Array.isArray(body.expectedRelationshipIds)) {
    return 'expectedDocuments and expectedRelationshipIds (the project as reviewed) are required';
  }
  const expectedDocuments: DecisionView['expectedDocuments'] = [];
  for (const item of body.expectedDocuments as unknown[]) {
    const record = item as Record<string, unknown> | null;
    if (!record || typeof record.id !== 'string') return 'expectedDocuments entries need an id';
    expectedDocuments.push({
      id: record.id,
      authority_status: typeof record.authority_status === 'string' ? record.authority_status : null,
      operator_override_precedence: record.operator_override_precedence === true,
      precedence_rank: typeof record.precedence_rank === 'number' ? record.precedence_rank : null,
      document_subtype: typeof record.document_subtype === 'string' ? record.document_subtype : null,
    });
  }
  const expectedRelationshipIds = (body.expectedRelationshipIds as unknown[])
    .filter((value): value is string => typeof value === 'string');
  if (expectedRelationshipIds.length !== (body.expectedRelationshipIds as unknown[]).length) {
    return 'expectedRelationshipIds must be relationship ids';
  }
  return { requestId, reviewedSources, expectedDocuments, expectedRelationshipIds };
}

/** The request as the operator sent it (receipts are keyed on this, not on the computed update). */
function decisionIntent(action: string, body: Record<string, unknown>): Record<string, unknown> {
  const intent: Record<string, unknown> = { action };
  for (const key of ['family', 'documentId', 'direction', 'authorityStatus', 'documentSubtype', 'sourceDocumentId',
    'targetDocumentId', 'relationshipType', 'relationshipId', 'reason', 'evidenceReference', 'forgewingProposalId']) {
    if (body[key] !== undefined) intent[key] = body[key];
  }
  return intent;
}

// V1-R1: the relationship decision's RPC arguments come from the request
// alone, so the original and an exact retry send byte-identical arguments and
// the receipt digest covers the operator's whole intent (reason, evidence
// reference and confirmed proposal included); a changed intent under the same
// request id is refused by the database.
function relationshipDecisionRequest(action: string, body: Record<string, unknown>):
  { rpcAction: 'link' | 'unlink'; rpcRelationship: Record<string, unknown> } | string {
  const reason = optionalText(body.reason);
  const evidenceReference = optionalText(body.evidenceReference);
  if (action === 'link_relationship') {
    const sourceDocumentId = typeof body.sourceDocumentId === 'string' ? body.sourceDocumentId : null;
    const targetDocumentId = typeof body.targetDocumentId === 'string' ? body.targetDocumentId : null;
    const relationshipType = typeof body.relationshipType === 'string' ? body.relationshipType : null;
    const canonicalRelationshipType = canonicalizeRelationshipType(relationshipType);
    if (!sourceDocumentId || !targetDocumentId || !isValidRelationshipType(relationshipType) || !canonicalRelationshipType) {
      return 'sourceDocumentId, targetDocumentId, and relationshipType are required';
    }
    const forgewingProposalId = typeof body.forgewingProposalId === 'string' && body.forgewingProposalId.trim()
      ? body.forgewingProposalId.trim() : null;
    return {
      rpcAction: 'link',
      rpcRelationship: { source_document_id: sourceDocumentId, target_document_id: targetDocumentId,
        relationship_type: canonicalRelationshipType, reason, evidence_reference: evidenceReference,
        forgewing_proposal_id: forgewingProposalId },
    };
  }
  const relationshipId = typeof body.relationshipId === 'string' ? body.relationshipId : null;
  if (!relationshipId) return 'relationshipId is required';
  return { rpcAction: 'unlink', rpcRelationship: { id: relationshipId, reason, evidence_reference: evidenceReference } };
}

function decisionErrorResponse(error: { code?: string; message: string }): NextResponse {
  if (error.code === '55000') {
    if (error.message.includes('reviewed source changed')) {
      return jsonError('A document\'s source changed after it was reviewed. Reload and review the current source.', 409);
    }
    if (error.message.includes('requires a current verified source')) {
      return jsonError('A governing decision needs a processed source document.', 409);
    }
    if (error.message.includes('request identity changed')) {
      return jsonError('This request id was already used for a different decision. Reload and retry.', 409);
    }
    if (error.message.includes('legacy decision receipt intent unverifiable')) {
      // A receipt from before intent hashing whose remaining intent no durable
      // record can confirm: the committed outcome stands; the operator reloads
      // and decides again under a new request rather than this one being assumed.
      return jsonError('This request was recorded before full request verification and cannot be confirmed. Reload to see the recorded outcome.', 409);
    }
    return jsonError('Document precedence changed while this decision was being made. Reload and retry.', 409);
  }
  if (error.code === '42501') return jsonError('Document not found in project', 404);
  if (error.code === 'P0002') return jsonError('Relationship not found', 404);
  if (error.code === '22023') return jsonError(error.message, 400);
  return jsonError(error.message, 500);
}

/** governing_document_changed events for every family whose governor the decision changes. */
function governingChangeEvents(params: {
  projectId: string;
  previousFamilies: PrecedenceSnapshot['families'];
  nextFamilies: PrecedenceSnapshot['families'];
  documentById: Map<string, { title?: string | null; name?: string | null }>;
  skipFamily?: GoverningDocumentFamily | null;
}): GovernanceEvent[] {
  const events: GovernanceEvent[] = [];
  for (const nextFamily of params.nextFamilies) {
    if (params.skipFamily && nextFamily.family === params.skipFamily) continue;
    const previousId = params.previousFamilies.find((item) => item.family === nextFamily.family)?.governing_document_id ?? null;
    const nextId = nextFamily.governing_document_id ?? null;
    if (previousId === nextId) continue;
    events.push({
      entity_type: nextId || previousId ? 'document' : 'project',
      entity_id: nextId ?? previousId ?? params.projectId,
      event_type: 'governing_document_changed',
      old_value: { family: nextFamily.family, family_label: titleize(nextFamily.family), governing_document_id: previousId,
        governing_document_title: previousId ? documentLabel(params.documentById.get(previousId)) : null },
      new_value: { family: nextFamily.family, family_label: titleize(nextFamily.family), governing_document_id: nextId,
        governing_document_title: nextId ? documentLabel(params.documentById.get(nextId)) : null },
    });
  }
  return events;
}

function manualOrderUpdates(
  documents: readonly PrecedenceSnapshot['documents'][number][],
  orderedDocumentIds: readonly string[],
): PrecedenceUpdate[] {
  const byId = new Map(documents.map((document) => [document.id, document]));
  return orderedDocumentIds.flatMap((documentId, index) => {
    const current = byId.get(documentId);
    const rank = coercePrecedenceRank(index === 0 ? 1 : 2);
    if (current && current.operator_override_precedence === true && (current.precedence_rank ?? null) === rank) return [];
    return [{ id: documentId, operator_override_precedence: true, precedence_rank: rank }];
  });
}

async function applyGovernanceDecision(params: {
  admin: SupabaseClient;
  organizationId: string;
  projectId: string;
  actorId: string;
  action: string;
  body: Record<string, unknown>;
  snapshot: PrecedenceSnapshot;
  view: DecisionView;
}): Promise<NextResponse> {
  const { admin, organizationId, projectId, actorId, action, body, snapshot, view } = params;
  const documentById = new Map(snapshot.documents.map((document) => [document.id, document]));
  let updates: PrecedenceUpdate[] = [];
  let primary: ((nextFamilies: PrecedenceSnapshot['families']) => GovernanceEvent) | null = null;
  let familyScope: GoverningDocumentFamily | null = null;

  if (action === 'set_governing') {
    const family = body.family;
    const documentId = typeof body.documentId === 'string' ? body.documentId : null;
    if (!isValidFamily(family) || !documentId) return jsonError('family and documentId are required', 400);
    const familySnapshot = snapshot.families.find((item) => item.family === family);
    if (!familySnapshot) return jsonError('Family not found', 404);
    if (!familySnapshot.documents.some((document) => document.id === documentId)) {
      return jsonError('Document not found in family', 404);
    }
    const target = documentById.get(documentId);
    if (!target || !isCurrentGoverningEligibleDocument(target)) {
      return jsonError('A reference-only, superseded or archived document cannot be selected as governing. Change its authority status first.', 409);
    }
    familyScope = family;
    if (family === 'contract') {
      const selectedDocumentType = typeof target.document_type === 'string' ? target.document_type : null;
      if (!selectedDocumentType) return jsonError('Document type is required to scope governing update', 400);
      const scoped = snapshot.documents.filter((document) => document.document_type === selectedDocumentType).map((document) => document.id);
      updates = manualOrderUpdates(snapshot.documents, [documentId, ...scoped.filter((id) => id !== documentId)]);
    } else {
      const ordered = familySnapshot.documents.map((document) => document.id);
      updates = manualOrderUpdates(snapshot.documents, [documentId, ...ordered.filter((id) => id !== documentId)]);
    }
    primary = (nextFamilies) => {
      const next = nextFamilies.find((item) => item.family === family);
      const nextId = next?.governing_document_id ?? null;
      return {
        entity_type: 'document', entity_id: documentId, event_type: 'governing_document_changed',
        old_value: { family, family_label: titleize(family), governing_document_id: familySnapshot.governing_document_id ?? null,
          governing_document_title: familySnapshot.governing_document_id
            ? documentLabel(documentById.get(familySnapshot.governing_document_id)) : null },
        new_value: { family, family_label: titleize(family), requested_document_id: documentId, governing_document_id: nextId,
          governing_document_title: nextId ? documentLabel(documentById.get(nextId)) : null,
          ordered_document_ids: next?.documents.map((document) => document.id) ?? [] },
      };
    };
  } else if (action === 'move') {
    const family = body.family;
    const documentId = typeof body.documentId === 'string' ? body.documentId : null;
    const direction = body.direction === 'up' || body.direction === 'down' ? body.direction : null;
    if (!isValidFamily(family) || !documentId || !direction) {
      return jsonError('family, documentId, and direction are required', 400);
    }
    const familySnapshot = snapshot.families.find((item) => item.family === family);
    if (!familySnapshot) return jsonError('Family not found', 404);
    const previousOrder = familySnapshot.documents.map((document) => document.id);
    const currentIndex = previousOrder.indexOf(documentId);
    if (currentIndex === -1) return jsonError('Document not found in family', 404);
    const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;
    familyScope = family;
    if (targetIndex >= 0 && targetIndex < previousOrder.length) {
      const nextOrder = [...previousOrder];
      const [moved] = nextOrder.splice(currentIndex, 1);
      nextOrder.splice(targetIndex, 0, moved!);
      updates = manualOrderUpdates(snapshot.documents, nextOrder);
    }
    primary = (nextFamilies) => ({
      entity_type: 'document', entity_id: documentId, event_type: 'document_precedence_changed',
      old_value: { family, family_label: titleize(family), document_id: documentId,
        document_title: documentLabel(documentById.get(documentId)), ordered_document_ids: previousOrder },
      new_value: { family, family_label: titleize(family), document_id: documentId,
        document_title: documentLabel(documentById.get(documentId)), direction,
        ordered_document_ids: nextFamilies.find((item) => item.family === family)?.documents.map((document) => document.id) ?? previousOrder },
    });
  } else if (action === 'revert_to_automatic') {
    const family = body.family;
    if (!isValidFamily(family)) return jsonError('family is required', 400);
    const familySnapshot = snapshot.families.find((item) => item.family === family);
    if (!familySnapshot) return jsonError('Family not found', 404);
    familyScope = family;
    updates = familySnapshot.documents
      .filter((document) => document.operator_override_precedence === true || document.precedence_rank != null)
      .map((document) => ({ id: document.id, operator_override_precedence: false, precedence_rank: null }));
    primary = (nextFamilies) => {
      const next = nextFamilies.find((item) => item.family === family);
      return {
        entity_type: 'project', entity_id: projectId, event_type: 'document_precedence_changed',
        old_value: { family, family_label: titleize(family), ordered_document_ids: familySnapshot.documents.map((document) => document.id),
          governing_document_id: familySnapshot.governing_document_id ?? null, precedence_mode: 'manual' },
        new_value: { family, family_label: titleize(family), ordered_document_ids: next?.documents.map((document) => document.id) ?? [],
          governing_document_id: next?.governing_document_id ?? null, precedence_mode: 'automatic' },
      };
    };
  } else if (action === 'set_authority_status') {
    const documentId = typeof body.documentId === 'string' ? body.documentId : null;
    const authorityStatus = body.authorityStatus;
    if (!documentId || !isValidAuthorityStatus(authorityStatus)) {
      return jsonError('documentId and authorityStatus are required', 400);
    }
    const current = documentById.get(documentId);
    if (!current) return jsonError('Document not found', 404);
    // A-03: a selection is bound to the classification it was made under; any
    // status change retires this document's own override flag and rank.
    const statusChanged = (current.authority_status ?? null) !== authorityStatus;
    const retire = statusChanged || authorityStatus === 'superseded';
    const next: PrecedenceUpdate = {
      id: documentId,
      authority_status: authorityStatus,
      operator_override_precedence: retire ? false : current.operator_override_precedence ?? false,
      precedence_rank: coercePrecedenceRank(retire ? null : current.precedence_rank ?? null),
    };
    const unchanged = !statusChanged && next.operator_override_precedence === (current.operator_override_precedence ?? false)
      && next.precedence_rank === (current.precedence_rank ?? null);
    updates = unchanged ? [] : [next];
    primary = () => ({
      entity_type: 'document', entity_id: documentId, event_type: 'document_precedence_changed',
      old_value: { document_id: documentId, document_title: documentLabel(current), authority_status: current.authority_status ?? null },
      new_value: { document_id: documentId, document_title: documentLabel(current), authority_status: authorityStatus },
    });
  } else {
    const documentId = typeof body.documentId === 'string' ? body.documentId : null;
    const rawDocumentSubtype = body.documentSubtype;
    const documentSubtype = rawDocumentSubtype == null ? null : isValidDocumentSubtype(rawDocumentSubtype) ? rawDocumentSubtype : null;
    if (!documentId || (rawDocumentSubtype != null && documentSubtype == null)) {
      return jsonError('documentId and a valid documentSubtype are required', 400);
    }
    const current = documentById.get(documentId);
    if (!current) return jsonError('Document not found', 404);
    updates = (current.document_subtype ?? null) === documentSubtype ? [] : [{ id: documentId, document_subtype: documentSubtype }];
    primary = () => ({
      entity_type: 'document', entity_id: documentId, event_type: 'document_subtype_updated',
      old_value: { document_id: documentId, document_title: documentLabel(current), document_subtype: current.document_subtype ?? null },
      new_value: { document_id: documentId, document_title: documentLabel(current), document_subtype: documentSubtype },
    });
  }

  if (updates.length === 0) {
    return NextResponse.json({ ok: true, unchanged: true, documents: snapshot.documents,
      relationships: snapshot.relationships, families: snapshot.families });
  }

  const updatesById = new Map(updates.map((update) => [update.id, update]));
  const nextDocuments = snapshot.documents.map((document) => {
    const update = updatesById.get(document.id);
    if (!update) return document;
    const { id: _id, ...fields } = update;
    return { ...document, ...fields };
  });
  const nextFamilies = resolveDocumentPrecedence({ documents: nextDocuments, relationships: snapshot.relationships });
  const events: GovernanceEvent[] = [primary!(nextFamilies), ...governingChangeEvents({
    projectId, previousFamilies: snapshot.families, nextFamilies, documentById,
    skipFamily: action === 'set_governing' ? familyScope : null,
  })];
  const expected = updates.map((update) => {
    const current = documentById.get(update.id)!;
    return {
      id: update.id,
      authority_status: current.authority_status ?? null,
      operator_override_precedence: current.operator_override_precedence ?? false,
      precedence_rank: current.precedence_rank ?? null,
      document_subtype: current.document_subtype ?? null,
    };
  });

  console.log('[document-precedence decision]', { action, projectId, documentIds: updates.map((update) => update.id) });
  // Committed only against the operator's view and the sources they reviewed
  // (B-01, D-02A); the same request id replays its recorded outcome.
  const { error } = await admin.rpc('apply_document_precedence_decision', {
    p_organization_id: organizationId,
    p_project_id: projectId,
    p_actor_id: actorId,
    p_request_id: view.requestId,
    p_intent: decisionIntent(action, body),
    p_expected: expected,
    p_updates: updates,
    p_events: events,
    p_expected_documents: view.expectedDocuments,
    p_expected_relationship_ids: view.expectedRelationshipIds,
    p_reviewed_sources: view.reviewedSources,
  });
  if (error) return decisionErrorResponse(error);

  const refreshed = await loadProjectDocumentPrecedenceSnapshot(admin, { organizationId, projectId });
  // Revalidation is requested only after the decision and its journal committed.
  void requestDocumentPrecedenceRevalidation({ projectId, actorId });
  return NextResponse.json({ ok: true, documents: refreshed.documents, relationships: refreshed.relationships,
    families: refreshed.families });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: projectId } = await params;
  const ctx = await getActorContext(request);
  if (!ctx.ok) return jsonError(ctx.error, ctx.status);

  const projectResult = await projectExists(projectId, ctx.actor.organizationId);
  if (!projectResult.exists) return jsonError(projectResult.error, projectResult.status);

  try {
    const snapshot = await loadProjectDocumentPrecedenceSnapshot(projectResult.admin, {
      organizationId: ctx.actor.organizationId,
      projectId,
    });
    return NextResponse.json({
      ok: true,
      documents: snapshot.documents,
      relationships: snapshot.relationships,
      families: snapshot.families,
    });
  } catch (error) {
    return jsonError(
      error instanceof Error ? error.message : 'Failed to load document precedence',
      500,
    );
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: projectId } = await params;
  const ctx = await getActorContext(request);
  if (!ctx.ok) return jsonError(ctx.error, ctx.status);

  const projectResult = await projectExists(projectId, ctx.actor.organizationId);
  if (!projectResult.exists) return jsonError(projectResult.error, projectResult.status);

  const body = await request.json().catch(() => ({}));
  const action = typeof body?.action === 'string' ? body.action : null;
  if (!action) return jsonError('action is required', 400);

  console.log('[document-precedence PATCH]', buildPatchLogMetadata(projectId, action, body));

  const snapshot = await loadProjectDocumentPrecedenceSnapshot(projectResult.admin, {
    organizationId: ctx.actor.organizationId,
    projectId,
  });
  const isRelationshipAction = action === 'link_relationship' || action === 'delete_relationship';
  if (!GOVERNANCE_ACTIONS.has(action) && !isRelationshipAction) return jsonError('Unsupported action', 400);
  const view = readDecisionView((body ?? {}) as Record<string, unknown>);
  if (typeof view === 'string') return jsonError(view, 400);

  if (GOVERNANCE_ACTIONS.has(action)) {
    try {
      return await applyGovernanceDecision({
        admin: projectResult.admin,
        organizationId: ctx.actor.organizationId,
        projectId,
        actorId: ctx.actor.actorId,
        action,
        body: (body ?? {}) as Record<string, unknown>,
        snapshot,
        view,
      });
    } catch (error) {
      return jsonError(error instanceof Error ? error.message : 'Failed to update document precedence', 500);
    }
  }

  // ── Relationship decisions (D-01A): the edge and its journal are one write ──
  // The events (the relationship event and every resulting governing change)
  // are computed in memory from the resolved next families and committed with
  // the edge by apply_document_relationship_decision. Nothing is compensated.
  const intent = relationshipDecisionRequest(action, (body ?? {}) as Record<string, unknown>);
  if (typeof intent === 'string') return jsonError(intent, 400);
  try {
    type DecisionOutcome = { relationship_id?: string; changed?: boolean; replayed?: boolean };
    const rpcProposalId = typeof intent.rpcRelationship.forgewing_proposal_id === 'string'
      ? intent.rpcRelationship.forgewing_proposal_id : null;
    const rpcReason = typeof intent.rpcRelationship.reason === 'string' ? intent.rpcRelationship.reason : null;

    // Follow-up work after a committed decision. Every step is idempotent, so an
    // exact retry completes what the original request did not (a refresh or
    // review failure after commit), and repeating it duplicates nothing:
    // revalidation is skipped when its inputs are unchanged or a run is in
    // flight, and a proposal has at most one final review (a second attempt is
    // 'already_decided').
    const finish = async (outcome: DecisionOutcome, proposalId: string | null, reason: string | null) => {
      if (outcome.changed) {
        void requestDocumentPrecedenceRevalidation({ projectId, actorId: ctx.actor.actorId });
      }
      let proposalReview: RecordRelationshipProposalReviewResult | null = null;
      if (proposalId && outcome.relationship_id) {
        // P3.2: the operator's link is the human decision; the proposal's review
        // record is written after it committed and never changes it.
        proposalReview = await recordRelationshipProposalReview(projectResult.admin, {
          organizationId: ctx.actor.organizationId, proposalId,
          disposition: outcome.changed ? 'accepted' : 'already_linked',
          relationshipId: outcome.relationship_id, reason, reviewerActorId: ctx.actor.actorId,
        });
        if (proposalReview.status !== 'recorded' && proposalReview.status !== 'already_decided') {
          console.warn('[document-precedence] relationship proposal review not recorded', {
            projectId, proposalId, status: proposalReview.status,
          });
        }
      }
      const refreshed = await loadProjectDocumentPrecedenceSnapshot(projectResult.admin, {
        organizationId: ctx.actor.organizationId,
        projectId,
      });
      return NextResponse.json({
        ok: true,
        ...(outcome.changed === false ? { unchanged: true } : {}),
        ...(outcome.replayed ? { replayed: true } : {}),
        documents: refreshed.documents,
        relationships: refreshed.relationships,
        families: refreshed.families,
        ...(proposalReview ? { proposalReview: proposalReview.status } : {}),
      });
    };

    // V1-R1: an exact retry reaches the receipt. The original request may
    // already have removed the edge or decided the proposal, so the state
    // checks below would refuse it; the RPC replays the committed outcome (or
    // refuses a changed intent under the same request id) before any of them.
    const replayCommitted = async () => {
      const { data: replayedDecision, error: replayError } = await projectResult.admin.rpc('apply_document_relationship_decision', {
        p_organization_id: ctx.actor.organizationId,
        p_project_id: projectId,
        p_actor_id: ctx.actor.actorId,
        p_request_id: view.requestId,
        p_action: intent.rpcAction,
        p_relationship: intent.rpcRelationship,
        p_expected_documents: view.expectedDocuments,
        p_expected_relationship_ids: view.expectedRelationshipIds,
        p_reviewed_sources: view.reviewedSources,
        p_events: [],
      });
      if (replayError) return decisionErrorResponse(replayError);
      const replayed = (replayedDecision ?? {}) as DecisionOutcome;
      if (!replayed.replayed) {
        // A receipt exists, so the RPC must replay; anything else is not this request's outcome.
        return jsonError('The decision receipt could not be replayed. Reload and retry.', 409);
      }
      return finish(replayed, rpcProposalId, rpcReason);
    };
    const receiptRecorded = async () => {
      const { data: receiptKind, error: receiptError } = await projectResult.admin.rpc('authority_decision_receipt_kind', {
        p_organization_id: ctx.actor.organizationId,
        p_request_id: view.requestId,
      });
      if (receiptError) throw new Error('Failed to read the decision receipt');
      return Boolean(receiptKind);
    };
    // A refusal that depends on project state is checked against the receipt
    // again first: an identical request that committed meanwhile (after this
    // request's first receipt probe) is this request's outcome, not a conflict.
    const refuseUnlessCommitted = async (message: string, status: number) =>
      (await receiptRecorded()) ? replayCommitted() : jsonError(message, status);

    if (await receiptRecorded()) return await replayCommitted();

    const { rpcAction, rpcRelationship } = intent;
    const documentById = new Map(snapshot.documents.map((document) => [document.id, document]));
    let nextRelationships: PrecedenceSnapshot['relationships'];
    let relationshipEvent: Record<string, unknown>;
    let forgewingProposalId: string | null = null;
    let linkReason: string | null = null;

    if (action === 'link_relationship') {
      const sourceDocumentId = typeof body.sourceDocumentId === 'string' ? body.sourceDocumentId : null;
      const targetDocumentId = typeof body.targetDocumentId === 'string' ? body.targetDocumentId : null;
      const relationshipType = body.relationshipType;
      const reason = optionalText(body.reason);
      const evidenceReference = optionalText(body.evidenceReference);
      const canonicalRelationshipType = canonicalizeRelationshipType(
        typeof relationshipType === 'string' ? relationshipType : null,
      );

      if (
        !sourceDocumentId
        || !targetDocumentId
        || !isValidRelationshipType(relationshipType)
        || !canonicalRelationshipType
      ) {
        return jsonError('sourceDocumentId, targetDocumentId, and relationshipType are required', 400);
      }
      if (sourceDocumentId === targetDocumentId) {
        return jsonError('A document cannot relate to itself', 400);
      }
      if (canonicalRelationshipType === 'duplicate_of' && !reason) {
        return jsonError('A reason is required for a duplicate disposition', 400);
      }

      const documentIds = new Set(snapshot.documents.map((document) => document.id));
      if (!documentIds.has(sourceDocumentId) || !documentIds.has(targetDocumentId)) {
        return jsonError('Related documents must belong to the project', 400);
      }
      if (canonicalRelationshipType === 'duplicate_of') {
        const conflictingDisposition = snapshot.relationships.some((relationship) =>
          relationship.source_document_id === sourceDocumentId
          && canonicalizeRelationshipType(relationship.relationship_type) === 'duplicate_of'
          && relationship.target_document_id !== targetDocumentId,
        );
        if (conflictingDisposition) {
          return await refuseUnlessCommitted('The duplicate document already points to a different original', 409);
        }
        if (duplicateRelationshipWouldCycle({
          sourceDocumentId,
          targetDocumentId,
          relationships: snapshot.relationships,
        })) {
          return await refuseUnlessCommitted('A duplicate disposition cannot create a cycle', 409);
        }
      }
      // P3.2: the operator may confirm a relationship proposal by linking it
      // here. The proposal is verified first and must match the link exactly;
      // the relationship itself is still created only by this human action.
      forgewingProposalId = typeof body.forgewingProposalId === 'string' && body.forgewingProposalId.trim()
        ? body.forgewingProposalId.trim() : null;
      if (forgewingProposalId) {
        const proposal = await readProposalForLink(projectResult.admin, {
          organizationId: ctx.actor.organizationId, projectId, proposalId: forgewingProposalId,
        });
        if (!proposal) return await refuseUnlessCommitted('Relationship proposal not found', 404);
        if (proposal.source_document_id !== sourceDocumentId || proposal.target_document_id !== targetDocumentId
          || proposal.relationship_type !== canonicalRelationshipType) {
          return await refuseUnlessCommitted('The link does not match the relationship proposal', 409);
        }
        if (await relationshipProposalDecided(projectResult.admin, {
          organizationId: ctx.actor.organizationId, proposalId: forgewingProposalId })) {
          return await refuseUnlessCommitted('This relationship proposal is already decided', 409);
        }
      }
      linkReason = reason;
      nextRelationships = [...snapshot.relationships, {
        id: 'pending', project_id: projectId, source_document_id: sourceDocumentId, target_document_id: targetDocumentId,
        relationship_type: canonicalRelationshipType,
      }];
      relationshipEvent = {
        entity_type: 'document', entity_id: sourceDocumentId, event_type: 'document_relationship_created', old_value: null,
        new_value: {
          source_document_id: sourceDocumentId,
          source_document_title: documentLabel(documentById.get(sourceDocumentId)),
          target_document_id: targetDocumentId,
          target_document_title: documentLabel(documentById.get(targetDocumentId)),
          affected_document_ids: [sourceDocumentId, targetDocumentId],
          relationship_type: canonicalRelationshipType,
          relationship_label: getDocumentRelationshipLabel(canonicalRelationshipType) ?? titleize(canonicalRelationshipType),
          reason,
          evidence_reference: evidenceReference,
        },
      };
    } else {
      const relationshipId = typeof body.relationshipId === 'string' ? body.relationshipId : null;
      if (!relationshipId) {
        return jsonError('relationshipId is required', 400);
      }

      const relationship = snapshot.relationships.find((candidate) => candidate.id === relationshipId) ?? null;
      if (!relationship?.id) {
        return await refuseUnlessCommitted('Relationship not found', 404);
      }

      const relationshipType = canonicalizeRelationshipType(relationship.relationship_type);
      if (!relationshipType) {
        return jsonError('Relationship type is invalid', 400);
      }
      const reason = optionalText(body.reason);
      const evidenceReference = optionalText(body.evidenceReference);
      if (relationshipType === 'duplicate_of' && !reason) {
        return jsonError('A reason is required to reverse a duplicate disposition', 400);
      }
      if (relationshipType === 'duplicate_of' && !relationship.created_at) {
        return jsonError('Duplicate disposition history is incomplete and cannot be reversed safely', 500);
      }

      nextRelationships = snapshot.relationships.filter((candidate) => candidate.id !== relationshipId);
      relationshipEvent = {
        entity_type: 'document', entity_id: relationship.source_document_id, event_type: 'document_relationship_changed',
        old_value: {
          relationship_id: relationshipId,
          source_document_id: relationship.source_document_id,
          source_document_title: documentLabel(documentById.get(relationship.source_document_id)),
          target_document_id: relationship.target_document_id,
          target_document_title: documentLabel(documentById.get(relationship.target_document_id)),
          affected_document_ids: [relationship.source_document_id, relationship.target_document_id],
          relationship_type: relationshipType,
          relationship_label: getDocumentRelationshipLabel(relationshipType) ?? titleize(relationshipType),
          relationship_created_by: relationship.created_by ?? null,
          relationship_created_at: relationship.created_at ?? null,
        },
        new_value: { action: 'removed', reason, evidence_reference: evidenceReference },
      };
    }

    const nextFamilies = resolveDocumentPrecedence({ documents: snapshot.documents, relationships: nextRelationships });
    const events = [relationshipEvent, ...governingChangeEvents({
      projectId, previousFamilies: snapshot.families, nextFamilies, documentById,
    })];
    console.log('[document-precedence relationship decision]', { action, projectId });
    const { data: decided, error: decisionError } = await projectResult.admin.rpc('apply_document_relationship_decision', {
      p_organization_id: ctx.actor.organizationId,
      p_project_id: projectId,
      p_actor_id: ctx.actor.actorId,
      p_request_id: view.requestId,
      p_action: rpcAction,
      p_relationship: rpcRelationship,
      p_expected_documents: view.expectedDocuments,
      p_expected_relationship_ids: view.expectedRelationshipIds,
      p_reviewed_sources: view.reviewedSources,
      p_events: events,
    });
    if (decisionError) return decisionErrorResponse(decisionError);
    const outcome = (decided ?? {}) as DecisionOutcome;
    // Revalidation is requested only after the relationship and its journal
    // committed, and before any step that could still fail.
    return await finish(outcome, forgewingProposalId, linkReason);
  } catch (error) {
    return jsonError(
      error instanceof Error ? error.message : 'Failed to update document precedence',
      500,
    );
  }
}
