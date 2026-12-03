/**
 * Duplicate dispositions (duplicate_of relationships) under the V1 final
 * closure (Codex D-01A). A disposition and its mandatory journal entry are one
 * database transaction (apply_document_relationship_decision); the route
 * writes no relationship row itself and compensates nothing. The database
 * half (audit-failure rollback, duplicate-request replay, an existing edge is
 * unchanged, concurrent change refused) is verify-v1-reviewed-source-authority.sql
 * RS5. This file proves the route's half: validation before any write, and one
 * call carrying the disposition, its reasoned journal entry and the view.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

const {
  getActorContextMock,
  getSupabaseAdminMock,
  loadSnapshotMock,
  logActivityEventMock,
  requestRevalidationMock,
} = vi.hoisted(() => ({
  getActorContextMock: vi.fn(),
  getSupabaseAdminMock: vi.fn(),
  loadSnapshotMock: vi.fn(),
  logActivityEventMock: vi.fn(),
  requestRevalidationMock: vi.fn(),
}));

vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: getActorContextMock }));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: getSupabaseAdminMock }));
vi.mock('@/lib/server/documentPrecedence', () => ({
  loadProjectDocumentPrecedenceSnapshot: loadSnapshotMock,
}));
vi.mock('@/lib/server/activity/logActivityEvent', () => ({
  logActivityEvent: logActivityEventMock,
}));
vi.mock('@/lib/validator/revalidationRequests', () => ({
  requestDocumentPrecedenceRevalidation: requestRevalidationMock,
}));

import { PATCH, buildPatchLogMetadata } from '@/app/api/projects/[id]/document-precedence/route';
import { buildPrecedenceDecisionView } from '@/lib/precedenceDecisionView';

const ORG_ID = 'org-1';
const PROJECT_ID = 'project-1';
const DUPLICATE_ID = 'doc-duplicate';
const ORIGINAL_ID = 'doc-original';

type RelationshipRow = {
  id: string;
  organization_id: string;
  project_id: string;
  source_document_id: string;
  target_document_id: string;
  relationship_type: string;
  created_by: string | null;
  created_at: string | null;
};

const documents = [
  { id: DUPLICATE_ID, title: 'Scan copy', name: 'Scan copy', project_id: PROJECT_ID, document_type: 'invoice',
    created_at: '2026-08-01T00:00:00Z', current_source_sha256: createHash('sha256').update(DUPLICATE_ID).digest('hex') },
  { id: ORIGINAL_ID, title: 'Original', name: 'Original', project_id: PROJECT_ID, document_type: 'invoice',
    created_at: '2026-08-01T00:00:00Z', current_source_sha256: createHash('sha256').update(ORIGINAL_ID).digest('hex') },
];
const existingDisposition: RelationshipRow = {
  id: 'rel-dup', organization_id: ORG_ID, project_id: PROJECT_ID, source_document_id: DUPLICATE_ID,
  target_document_id: ORIGINAL_ID, relationship_type: 'duplicate_of', created_by: 'actor-a', created_at: '2026-08-01T00:00:00Z',
};

let relationships: RelationshipRow[];
let calls: Array<{ name: string; args: Record<string, unknown> }>;
let rpcResult: { data: unknown; error: { code: string; message: string } | null };

function patch(body: Record<string, unknown>) {
  return PATCH(new Request(`http://localhost/api/projects/${PROJECT_ID}/document-precedence`, {
    method: 'PATCH',
    body: JSON.stringify({ requestId: 'disposition-1', ...buildPrecedenceDecisionView(documents as never, relationships as never), ...body }),
  }), { params: Promise.resolve({ id: PROJECT_ID }) });
}

beforeEach(() => {
  relationships = [];
  calls = [];
  rpcResult = { data: { relationship_id: 'rel-new', changed: true, replayed: false }, error: null };
  getActorContextMock.mockResolvedValue({
    ok: true,
    actor: { actorId: 'actor-b', organizationId: ORG_ID, displayName: 'B', role: 'admin' },
  });
  loadSnapshotMock.mockImplementation(async () => ({ documents: documents.map((d) => ({ ...d })),
    relationships: relationships.map((row) => ({ ...row })), families: [] }));
  getSupabaseAdminMock.mockReturnValue({
    from(name: string) {
      assert.equal(name, 'projects', 'relationship writes go through the atomic decision only');
      return { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: PROJECT_ID }, error: null }) }) }) }) };
    },
    async rpc(name: string, args: Record<string, unknown>) {
      if (name === 'authority_decision_receipt_kind') return { data: null, error: null };
      calls.push({ name, args });
      return rpcResult;
    },
  });
  requestRevalidationMock.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('a duplicate disposition is one atomic, journaled decision', () => {
  it('records the disposition and its reasoned journal entry in one call, writing no row itself', async () => {
    const response = await patch({ action: 'link_relationship', sourceDocumentId: DUPLICATE_ID, targetDocumentId: ORIGINAL_ID,
      relationshipType: 'duplicate_of', reason: 'same scan uploaded twice' });
    assert.equal(response.status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.name, 'apply_document_relationship_decision');
    assert.equal(calls[0]!.args.p_action, 'link');
    // The whole intent is in the receipt digest (V1-R1); the RPC reads the endpoints and type.
    assert.deepEqual(calls[0]!.args.p_relationship, { source_document_id: DUPLICATE_ID, target_document_id: ORIGINAL_ID,
      relationship_type: 'duplicate_of', reason: 'same scan uploaded twice', evidence_reference: null, forgewing_proposal_id: null });
    const [event] = calls[0]!.args.p_events as Array<{ event_type: string; new_value: Record<string, unknown> }>;
    assert.equal(event!.event_type, 'document_relationship_created');
    assert.equal(event!.new_value.reason, 'same scan uploaded twice');
    assert.equal(logActivityEventMock.mock.calls.length, 0, 'no journal entry is written outside the transaction');
  });

  it('refuses a disposition without a reason, before any write', async () => {
    const response = await patch({ action: 'link_relationship', sourceDocumentId: DUPLICATE_ID, targetDocumentId: ORIGINAL_ID,
      relationshipType: 'duplicate_of' });
    assert.equal(response.status, 400);
    assert.equal(calls.length, 0);
  });

  it('refuses a disposition to a different original, and one that would cycle, before any write', async () => {
    relationships = [{ ...existingDisposition, target_document_id: 'doc-third' }];
    const different = await patch({ action: 'link_relationship', sourceDocumentId: DUPLICATE_ID, targetDocumentId: ORIGINAL_ID,
      relationshipType: 'duplicate_of', reason: 'r' });
    assert.equal(different.status, 409);
    relationships = [existingDisposition];
    const cycle = await patch({ action: 'link_relationship', sourceDocumentId: ORIGINAL_ID, targetDocumentId: DUPLICATE_ID,
      relationshipType: 'duplicate_of', reason: 'r' });
    assert.equal(cycle.status, 409);
    assert.equal(calls.length, 0);
  });

  it('a reversal needs a reason and is one atomic unlink with its journal entry', async () => {
    relationships = [existingDisposition];
    const unreasoned = await patch({ action: 'delete_relationship', relationshipId: 'rel-dup' });
    assert.equal(unreasoned.status, 400);
    assert.equal(calls.length, 0);
    const response = await patch({ action: 'delete_relationship', relationshipId: 'rel-dup', reason: 'not a duplicate' });
    assert.equal(response.status, 200);
    assert.equal(calls[0]!.args.p_action, 'unlink');
    assert.deepEqual(calls[0]!.args.p_relationship, { id: 'rel-dup', reason: 'not a duplicate', evidence_reference: null });
    const [event] = calls[0]!.args.p_events as Array<{ event_type: string; new_value: Record<string, unknown> }>;
    assert.equal(event!.event_type, 'document_relationship_changed');
    assert.deepEqual(event!.new_value, { action: 'removed', reason: 'not a duplicate', evidence_reference: null });
  });

  it('a refused decision (journal failure, concurrent change) is not reported as saved and requests no revalidation', async () => {
    rpcResult = { data: null, error: { code: '58000', message: 'injected journal failure' } };
    const response = await patch({ action: 'link_relationship', sourceDocumentId: DUPLICATE_ID, targetDocumentId: ORIGINAL_ID,
      relationshipType: 'duplicate_of', reason: 'r' });
    assert.equal(response.status, 500);
    assert.equal(requestRevalidationMock.mock.calls.length, 0);
  });
});

describe('PATCH logging metadata', () => {
  it('never carries operator-authored reason or evidence text', () => {
    const metadata = buildPatchLogMetadata(PROJECT_ID, 'link_relationship', {
      action: 'link_relationship',
      sourceDocumentId: DUPLICATE_ID,
      targetDocumentId: ORIGINAL_ID,
      relationshipType: 'duplicate_of',
      reason: 'contains confidential counterparty detail',
      evidenceReference: 'https://internal.example/case/4471',
    });

    const serialized = JSON.stringify(metadata);
    assert.equal(serialized.includes('confidential counterparty detail'), false);
    assert.equal(serialized.includes('internal.example'), false);
    assert.deepEqual(metadata, {
      action: 'link_relationship',
      projectId: PROJECT_ID,
      sourceDocumentId: DUPLICATE_ID,
      targetDocumentId: ORIGINAL_ID,
      relationshipType: 'duplicate_of',
      hasReason: true,
      hasEvidenceReference: true,
    });
  });

  it('drops unrecognized body fields rather than passing them through', () => {
    const metadata = buildPatchLogMetadata(PROJECT_ID, 'set_governing', {
      action: 'set_governing',
      documentId: ORIGINAL_ID,
      note: 'free text an operator pasted',
      authorization: 'Bearer secret-token',
    });

    const serialized = JSON.stringify(metadata);
    assert.equal(serialized.includes('free text'), false);
    assert.equal(serialized.includes('secret-token'), false);
    assert.deepEqual(metadata, {
      action: 'set_governing',
      projectId: PROJECT_ID,
      documentId: ORIGINAL_ID,
    });
  });
});
