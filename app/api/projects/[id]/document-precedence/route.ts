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
import { logActivityEvent } from '@/lib/server/activity/logActivityEvent';
import { enforceRequiredActivityEvent } from '@/lib/server/activity/requiredActivityEvent';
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
const UNIQUE_VIOLATION = '23505';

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

async function logTruthMutationActivity(params: {
  organizationId: string;
  projectId: string;
  entityType: 'document' | 'project';
  entityId: string;
  eventType:
    | 'governing_document_changed'
    | 'document_precedence_changed'
    | 'document_relationship_created'
    | 'document_relationship_changed'
    | 'document_subtype_updated';
  actorId: string;
  oldValue?: Record<string, unknown> | null;
  newValue?: Record<string, unknown> | null;
}) {
  const result = await logActivityEvent({
    organization_id: params.organizationId,
    project_id: params.projectId,
    entity_type: params.entityType,
    entity_id: params.entityId,
    event_type: params.eventType,
    changed_by: params.actorId,
    old_value: params.oldValue ?? null,
    new_value: params.newValue ?? null,
  });

  if (!result.ok) {
    console.error('[document-precedence] failed to log activity event', {
      projectId: params.projectId,
      entityType: params.entityType,
      entityId: params.entityId,
      eventType: params.eventType,
      error: result.error,
    });
  }
  return result;
}

/** The id of an existing relationship edge (a concurrent link may have won the unique index). */
async function existingRelationshipId(admin: SupabaseClient, params: {
  projectId: string; sourceDocumentId: string; targetDocumentId: string; relationshipType: string;
}): Promise<string | null> {
  const { data } = await admin.from('document_relationships').select('id')
    .eq('project_id', params.projectId).eq('source_document_id', params.sourceDocumentId)
    .eq('target_document_id', params.targetDocumentId).eq('relationship_type', params.relationshipType)
    .maybeSingle();
  return (data as { id?: string } | null)?.id ?? null;
}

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

type CanonicalRelationshipType =
  ReturnType<typeof canonicalizeRelationshipType> extends infer T
    ? Exclude<T, null>
    : never;

async function logGoverningDocumentDiffs(params: {
  organizationId: string;
  projectId: string;
  actorId: string;
  previousFamilies: Awaited<ReturnType<typeof loadProjectDocumentPrecedenceSnapshot>>['families'];
  nextFamilies: Awaited<ReturnType<typeof loadProjectDocumentPrecedenceSnapshot>>['families'];
  previousDocumentById: Map<string, { title?: string | null; name?: string | null }>;
  nextDocumentById: Map<string, { title?: string | null; name?: string | null }>;
}) {
  for (const nextFamily of params.nextFamilies) {
    const previousFamily =
      params.previousFamilies.find((candidate) => candidate.family === nextFamily.family) ?? null;
    const previousId = previousFamily?.governing_document_id ?? null;
    const nextId = nextFamily.governing_document_id ?? null;
    if (previousId === nextId) continue;

    const previousDocument = previousId
      ? params.previousDocumentById.get(previousId) ?? null
      : null;
    const nextDocument = nextId
      ? params.nextDocumentById.get(nextId) ?? null
      : null;

    await logTruthMutationActivity({
      organizationId: params.organizationId,
      projectId: params.projectId,
      entityType: nextId || previousId ? 'document' : 'project',
      entityId: nextId ?? previousId ?? params.projectId,
      eventType: 'governing_document_changed',
      actorId: params.actorId,
      oldValue: {
        family: nextFamily.family,
        family_label: titleize(nextFamily.family),
        governing_document_id: previousId,
        governing_document_title: previousDocument ? documentLabel(previousDocument) : null,
      },
      newValue: {
        family: nextFamily.family,
        family_label: titleize(nextFamily.family),
        governing_document_id: nextId,
        governing_document_title: nextDocument ? documentLabel(nextDocument) : null,
      },
    });
  }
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
}): Promise<NextResponse> {
  const { admin, organizationId, projectId, actorId, action, body, snapshot } = params;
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
  const events: GovernanceEvent[] = [primary!(nextFamilies)];
  for (const nextFamily of nextFamilies) {
    if (action === 'set_governing' && nextFamily.family === familyScope) continue;
    const previousId = snapshot.families.find((item) => item.family === nextFamily.family)?.governing_document_id ?? null;
    const nextId = nextFamily.governing_document_id ?? null;
    if (previousId === nextId) continue;
    events.push({
      entity_type: nextId || previousId ? 'document' : 'project',
      entity_id: nextId ?? previousId ?? projectId,
      event_type: 'governing_document_changed',
      old_value: { family: nextFamily.family, family_label: titleize(nextFamily.family), governing_document_id: previousId,
        governing_document_title: previousId ? documentLabel(documentById.get(previousId)) : null },
      new_value: { family: nextFamily.family, family_label: titleize(nextFamily.family), governing_document_id: nextId,
        governing_document_title: nextId ? documentLabel(documentById.get(nextId)) : null },
    });
  }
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
  const { error } = await admin.rpc('apply_document_precedence_decision', {
    p_organization_id: organizationId,
    p_project_id: projectId,
    p_actor_id: actorId,
    p_expected: expected,
    p_updates: updates,
    p_events: events,
  });
  if (error) {
    if (error.code === '55000') {
      return jsonError('Document precedence changed while this decision was being made. Reload and retry.', 409);
    }
    if (error.code === '42501') return jsonError('Document not found in project', 404);
    if (error.code === '22023') return jsonError(error.message, 400);
    return jsonError(error.message, 500);
  }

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
      });
    } catch (error) {
      return jsonError(error instanceof Error ? error.message : 'Failed to update document precedence', 500);
    }
  }
  let shouldRefreshValidator = false;
  let proposalReview: RecordRelationshipProposalReviewResult | null = null;
  let duplicateAuditAlreadyLogged = false;
  let truthMutationAuditPlan:
    | {
        kind: 'set_governing';
        family: GoverningDocumentFamily;
        documentId: string;
        previousGoverningDocumentId: string | null;
      }
    | {
        kind: 'move';
        family: GoverningDocumentFamily;
        documentId: string;
        direction: 'up' | 'down';
        previousOrder: string[];
      }
    | {
        kind: 'revert_to_automatic';
        family: GoverningDocumentFamily;
        previousOrder: string[];
        previousGoverningDocumentId: string | null;
      }
    | {
        kind: 'set_authority_status';
        documentId: string;
        previousAuthorityStatus: string | null;
        nextAuthorityStatus: AuthorityStatus;
      }
    | {
        kind: 'link_relationship';
        relationshipId: string;
        sourceDocumentId: string;
        targetDocumentId: string;
        relationshipType: CanonicalRelationshipType;
        reason: string | null;
        evidenceReference: string | null;
      }
    | {
        kind: 'delete_relationship';
        relationshipId: string;
        sourceDocumentId: string;
        targetDocumentId: string;
        relationshipType: CanonicalRelationshipType;
        reason: string | null;
        evidenceReference: string | null;
        createdBy: string | null;
        createdAt: string | null;
      }
    | {
        kind: 'set_document_subtype';
        documentId: string;
        previousDocumentSubtype: string | null;
        nextDocumentSubtype: DocumentSubtype | null;
      }
    | null = null;

  try {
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
          return jsonError('The duplicate document already points to a different original', 409);
        }
        if (duplicateRelationshipWouldCycle({
          sourceDocumentId,
          targetDocumentId,
          relationships: snapshot.relationships,
        })) {
          return jsonError('A duplicate disposition cannot create a cycle', 409);
        }
      }
      // P3.2: the operator may confirm a relationship proposal by linking it
      // here. The proposal is verified first and must match the link exactly;
      // the relationship itself is still created only by this human action.
      const forgewingProposalId = typeof body.forgewingProposalId === 'string' && body.forgewingProposalId.trim()
        ? body.forgewingProposalId.trim() : null;
      if (forgewingProposalId) {
        const proposal = await readProposalForLink(projectResult.admin, {
          organizationId: ctx.actor.organizationId, projectId, proposalId: forgewingProposalId,
        });
        if (!proposal) return jsonError('Relationship proposal not found', 404);
        if (proposal.source_document_id !== sourceDocumentId || proposal.target_document_id !== targetDocumentId
          || proposal.relationship_type !== canonicalRelationshipType) {
          return jsonError('The link does not match the relationship proposal', 409);
        }
        if (await relationshipProposalDecided(projectResult.admin, {
          organizationId: ctx.actor.organizationId, proposalId: forgewingProposalId })) {
          return jsonError('This relationship proposal is already decided', 409);
        }
      }
      const relationshipAlreadyExists = snapshot.relationships.some((relationship) =>
        relationship.source_document_id === sourceDocumentId &&
        relationship.target_document_id === targetDocumentId &&
        canonicalizeRelationshipType(relationship.relationship_type) === canonicalRelationshipType,
      );

      // Insert rather than upsert so this request learns whether it actually
      // created the edge. Audit compensation deletes by row id, and only the
      // request that created a row may delete it — an upsert cannot distinguish
      // its own insert from a concurrent one, and would also rewrite the
      // original row's `created_by` provenance.
      let createdRelationshipId: string | null = null;
      if (!relationshipAlreadyExists) {
        const insertResult = await projectResult.admin
          .from('document_relationships')
          .insert({
            organization_id: ctx.actor.organizationId,
            project_id: projectId,
            source_document_id: sourceDocumentId,
            target_document_id: targetDocumentId,
            relationship_type: canonicalRelationshipType,
            created_by: ctx.actor.actorId,
          })
          .select('id')
          .maybeSingle();

        if (insertResult.error) {
          // A concurrent request won the unique edge index. The edge the caller
          // asked for exists, so this is not an error, but this request did not
          // create it: it records no creation event and must never compensate
          // by deleting the winner's row.
          if (insertResult.error.code !== UNIQUE_VIOLATION) {
            return jsonError(insertResult.error.message, 500);
          }
        } else {
          createdRelationshipId = insertResult.data?.id ?? null;
        }
      }

      if (forgewingProposalId) {
        const linkedRelationshipId = createdRelationshipId
          ?? snapshot.relationships.find((relationship) => relationship.source_document_id === sourceDocumentId
            && relationship.target_document_id === targetDocumentId
            && canonicalizeRelationshipType(relationship.relationship_type) === canonicalRelationshipType)?.id
          ?? await existingRelationshipId(projectResult.admin, {
            projectId, sourceDocumentId, targetDocumentId, relationshipType: canonicalRelationshipType,
          });
        proposalReview = linkedRelationshipId
          ? await recordRelationshipProposalReview(projectResult.admin, {
            organizationId: ctx.actor.organizationId, proposalId: forgewingProposalId,
            disposition: createdRelationshipId ? 'accepted' : 'already_linked',
            relationshipId: linkedRelationshipId, reason, reviewerActorId: ctx.actor.actorId,
          })
          : { status: 'rejected', reason: 'linked relationship not found' };
        if (proposalReview.status !== 'recorded') {
          // The operator's link stands: it is the human decision. Only the
          // proposal's review record failed, and the response says so.
          console.warn('[document-precedence] relationship proposal review not recorded', {
            projectId, proposalId: forgewingProposalId, status: proposalReview.status,
          });
        }
      }

      if (createdRelationshipId) {
        truthMutationAuditPlan = {
          kind: 'link_relationship',
          relationshipId: createdRelationshipId,
          sourceDocumentId,
          targetDocumentId,
          relationshipType: canonicalRelationshipType,
          reason,
          evidenceReference,
        };
      }

      // Fire-and-forget so validation never blocks relationship saves.
      shouldRefreshValidator = true;
    } else if (action === 'delete_relationship') {
      const relationshipId = typeof body.relationshipId === 'string' ? body.relationshipId : null;
      if (!relationshipId) {
        return jsonError('relationshipId is required', 400);
      }

      const relationship = snapshot.relationships.find((candidate) => candidate.id === relationshipId) ?? null;
      if (!relationship?.id) {
        return jsonError('Relationship not found', 404);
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

      // Returning the deleted row proves this request is the one that removed
      // it. Without that, a request whose delete was a no-op (a concurrent
      // reversal got there first) would still compensate on audit failure and
      // resurrect a row the winner had legitimately removed.
      const { data: deletedRelationship, error } = await projectResult.admin
        .from('document_relationships')
        .delete()
        .eq('id', relationshipId)
        .eq('organization_id', ctx.actor.organizationId)
        .eq('project_id', projectId)
        .select('id')
        .maybeSingle();

      if (error) return jsonError(error.message, 500);
      if (!deletedRelationship) {
        return jsonError('Relationship not found', 404);
      }

      truthMutationAuditPlan = {
        kind: 'delete_relationship',
        relationshipId,
        sourceDocumentId: relationship.source_document_id,
        targetDocumentId: relationship.target_document_id,
        relationshipType,
        reason,
        evidenceReference,
        createdBy: relationship.created_by ?? null,
        createdAt: relationship.created_at ?? null,
      };
      shouldRefreshValidator = true;
    } else {
      return jsonError('Unsupported action', 400);
    }

    if (
      truthMutationAuditPlan?.kind === 'link_relationship'
      && truthMutationAuditPlan.relationshipType === 'duplicate_of'
    ) {
      const auditPlan = truthMutationAuditPlan;
      const documentById = new Map(snapshot.documents.map((document) => [document.id, document]));
      const activityResult = await logTruthMutationActivity({
        organizationId: ctx.actor.organizationId,
        projectId,
        entityType: 'document',
        entityId: auditPlan.sourceDocumentId,
        eventType: 'document_relationship_created',
        actorId: ctx.actor.actorId,
        oldValue: null,
        newValue: {
          source_document_id: auditPlan.sourceDocumentId,
          source_document_title: documentLabel(documentById.get(auditPlan.sourceDocumentId)),
          target_document_id: auditPlan.targetDocumentId,
          target_document_title: documentLabel(documentById.get(auditPlan.targetDocumentId)),
          affected_document_ids: [auditPlan.sourceDocumentId, auditPlan.targetDocumentId],
          relationship_type: 'duplicate_of',
          relationship_label: getDocumentRelationshipLabel('duplicate_of'),
          reason: auditPlan.reason,
          evidence_reference: auditPlan.evidenceReference,
        },
      });
      const requiredAudit = await enforceRequiredActivityEvent({
        activityResult,
        rollback: async () => {
          // Row-specific: this deletes the row this request inserted and no
          // other. Matching the edge tuple instead would let a compensating
          // request remove a concurrent request's successfully audited row.
          // Org and project stay on the predicate as defense in depth.
          const { error } = await projectResult.admin
            .from('document_relationships')
            .delete()
            .eq('id', auditPlan.relationshipId)
            .eq('organization_id', ctx.actor.organizationId)
            .eq('project_id', projectId);
          return { error };
        },
        auditFailureMessage: 'Duplicate disposition was not recorded because its audit event could not be retained',
        rollbackFailurePrefix: 'Duplicate disposition audit failed and rollback failed',
      });
      if (!requiredAudit.ok) return jsonError(requiredAudit.error, requiredAudit.status);
      duplicateAuditAlreadyLogged = true;
    } else if (
      truthMutationAuditPlan?.kind === 'delete_relationship'
      && truthMutationAuditPlan.relationshipType === 'duplicate_of'
    ) {
      const auditPlan = truthMutationAuditPlan;
      const documentById = new Map(snapshot.documents.map((document) => [document.id, document]));
      const activityResult = await logTruthMutationActivity({
        organizationId: ctx.actor.organizationId,
        projectId,
        entityType: 'document',
        entityId: auditPlan.sourceDocumentId,
        eventType: 'document_relationship_changed',
        actorId: ctx.actor.actorId,
        oldValue: {
          relationship_id: auditPlan.relationshipId,
          source_document_id: auditPlan.sourceDocumentId,
          source_document_title: documentLabel(documentById.get(auditPlan.sourceDocumentId)),
          target_document_id: auditPlan.targetDocumentId,
          target_document_title: documentLabel(documentById.get(auditPlan.targetDocumentId)),
          affected_document_ids: [auditPlan.sourceDocumentId, auditPlan.targetDocumentId],
          relationship_type: 'duplicate_of',
          relationship_label: getDocumentRelationshipLabel('duplicate_of'),
          relationship_created_by: auditPlan.createdBy,
          relationship_created_at: auditPlan.createdAt,
        },
        newValue: {
          action: 'removed',
          reason: auditPlan.reason,
          evidence_reference: auditPlan.evidenceReference,
        },
      });
      const requiredAudit = await enforceRequiredActivityEvent({
        activityResult,
        rollback: async () => {
          const { error } = await projectResult.admin
            .from('document_relationships')
            .insert({
              id: auditPlan.relationshipId,
              organization_id: ctx.actor.organizationId,
              project_id: projectId,
              source_document_id: auditPlan.sourceDocumentId,
              target_document_id: auditPlan.targetDocumentId,
              relationship_type: 'duplicate_of',
              created_by: auditPlan.createdBy,
              created_at: auditPlan.createdAt,
            });
          return { error };
        },
        auditFailureMessage: 'Duplicate disposition was not reversed because its audit event could not be retained',
        rollbackFailurePrefix: 'Duplicate disposition reversal audit failed and rollback failed',
      });
      if (!requiredAudit.ok) return jsonError(requiredAudit.error, requiredAudit.status);
      duplicateAuditAlreadyLogged = true;
    }

    const refreshed = await loadProjectDocumentPrecedenceSnapshot(projectResult.admin, {
      organizationId: ctx.actor.organizationId,
      projectId,
    });

    if (truthMutationAuditPlan) {
      const auditPlan = truthMutationAuditPlan;
      const documentById = new Map(refreshed.documents.map((document) => [document.id, document]));
      const previousDocumentById = new Map(snapshot.documents.map((document) => [document.id, document]));

      if (auditPlan.kind === 'link_relationship') {
        const sourceDocument = documentById.get(auditPlan.sourceDocumentId)
          ?? previousDocumentById.get(auditPlan.sourceDocumentId)
          ?? null;
        const targetDocument = documentById.get(auditPlan.targetDocumentId)
          ?? previousDocumentById.get(auditPlan.targetDocumentId)
          ?? null;

        if (!duplicateAuditAlreadyLogged) await logTruthMutationActivity({
          organizationId: ctx.actor.organizationId,
          projectId,
          entityType: 'document',
          entityId: auditPlan.sourceDocumentId,
          eventType: 'document_relationship_created',
          actorId: ctx.actor.actorId,
          oldValue: null,
          newValue: {
            source_document_id: auditPlan.sourceDocumentId,
            source_document_title: documentLabel(sourceDocument),
            target_document_id: auditPlan.targetDocumentId,
            target_document_title: documentLabel(targetDocument),
            affected_document_ids: [
              auditPlan.sourceDocumentId,
              auditPlan.targetDocumentId,
            ],
            relationship_type: auditPlan.relationshipType,
            relationship_label: getDocumentRelationshipLabel(auditPlan.relationshipType) ?? titleize(auditPlan.relationshipType),
            reason: auditPlan.reason,
            evidence_reference: auditPlan.evidenceReference,
          },
        });
      } else if (auditPlan.kind === 'delete_relationship') {
        const sourceDocument = documentById.get(auditPlan.sourceDocumentId)
          ?? previousDocumentById.get(auditPlan.sourceDocumentId)
          ?? null;
        const targetDocument = documentById.get(auditPlan.targetDocumentId)
          ?? previousDocumentById.get(auditPlan.targetDocumentId)
          ?? null;

        if (!duplicateAuditAlreadyLogged) await logTruthMutationActivity({
          organizationId: ctx.actor.organizationId,
          projectId,
          entityType: 'document',
          entityId: auditPlan.sourceDocumentId,
          eventType: 'document_relationship_changed',
          actorId: ctx.actor.actorId,
          oldValue: {
            relationship_id: auditPlan.relationshipId,
            source_document_id: auditPlan.sourceDocumentId,
            source_document_title: documentLabel(sourceDocument),
            target_document_id: auditPlan.targetDocumentId,
            target_document_title: documentLabel(targetDocument),
            affected_document_ids: [
              auditPlan.sourceDocumentId,
              auditPlan.targetDocumentId,
            ],
            relationship_type: auditPlan.relationshipType,
            relationship_label: getDocumentRelationshipLabel(auditPlan.relationshipType) ?? titleize(auditPlan.relationshipType),
            relationship_created_by: auditPlan.createdBy,
            relationship_created_at: auditPlan.createdAt,
          },
          newValue: {
            action: 'removed',
            reason: auditPlan.reason,
            evidence_reference: auditPlan.evidenceReference,
          },
        });
      }

      {
        await logGoverningDocumentDiffs({
          organizationId: ctx.actor.organizationId,
          projectId,
          actorId: ctx.actor.actorId,
          previousFamilies: snapshot.families,
          nextFamilies: refreshed.families,
          previousDocumentById,
          nextDocumentById: documentById,
        });
      }
    }

    if (shouldRefreshValidator) {
      // Revalidation begins only after required duplicate-disposition audit
      // delivery succeeds, so a compensated mutation cannot publish transient
      // authority state.
      void requestDocumentPrecedenceRevalidation({
        projectId,
        actorId: ctx.actor.actorId,
      });
    }

    return NextResponse.json({
      ok: true,
      documents: refreshed.documents,
      relationships: refreshed.relationships,
      families: refreshed.families,
      ...(proposalReview ? { proposalReview: proposalReview.status } : {}),
    });
  } catch (error) {
    return jsonError(
      error instanceof Error ? error.message : 'Failed to update document precedence',
      500,
    );
  }
}
