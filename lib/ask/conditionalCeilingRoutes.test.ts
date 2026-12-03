import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as askDocument } from '@/app/api/ask/document/route';
import { POST as askProject } from '@/app/api/ask/project/route';
import { POST as askProjectOverview } from '@/app/api/projects/[id]/ask/route';
import { resolveDocumentPrecedence, type DocumentPrecedenceRecord, type DocumentRelationshipRecord } from '@/lib/documentPrecedence';
import type { GovernedDocument } from '@/lib/canonical/governedFacts';

const { readNote, readFacts, readCorrections, readPrecedence, retrieve, eligibility, documentRecords, reviewRows } = vi.hoisted(() => ({
  readNote: vi.fn(),
  readCorrections: vi.fn(async () => [] as object[]),
  readFacts: vi.fn(),
  readPrecedence: vi.fn(),
  retrieve: vi.fn(),
  eligibility: vi.fn(),
  documentRecords: new Map<string, object>(),
  reviewRows: [] as object[],
}));

vi.mock('@/lib/server/contractCeilingPresentation', () => ({ readContractCeilingPresentation: readNote }));
vi.mock('@/lib/server/documentPrecedence', () => ({ loadProjectDocumentPrecedenceSnapshot: readPrecedence,
  loadContractCeilingPrecedence: readPrecedence }));
vi.mock('@/lib/server/governedScopedFactRead', () => ({
  readScopedProjectFacts: readFacts, readScopedProjectCorrections: () => readCorrections(),
}));
vi.mock('@/lib/server/guardedA2FactRead', () => ({ guardedA2ServingEnabled: () => true }));
vi.mock('@/lib/ask/retrieval', () => ({ retrieveProjectTruth: retrieve }));
vi.mock('@/lib/server/forgewingGates', () => ({ resolveForgewingWorkflowEligibility: eligibility }));
vi.mock('@/lib/server/getActorContext', () => ({
  getActorContext: async () => ({ ok: true, actor: { organizationId: 'org-1' } }),
}));
vi.mock('@/lib/server/currentSourceIdentity', () => ({
  loadCurrentSourceShaByDocumentId: async () => new Map(),
  sourceBoundDecisions: (rows: unknown[]) => rows,
}));
vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      let id: string | undefined;
      const chain = {
        select: () => chain,
        eq: (key: string, value: string) => {
          if (key === 'id') id = value;
          return chain;
        },
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => ({
          error: null,
          data: table === 'projects' ? { id: 'project-1', name: 'Project' } : documentRecords.get(id ?? ''),
        }),
        then: (resolve: (result: { data: readonly object[]; error: null }) => unknown) =>
          resolve({ data: table === 'document_fact_reviews' ? reviewRows : [], error: null }),
      };
      return chain;
    },
  }),
}));

const post = (path: string, body: Record<string, string>) => new Request('http://localhost/api/ask/' + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

const base: DocumentPrecedenceRecord = {
  id: 'document-1', title: 'Signed agreement', name: 'Contract.pdf', document_type: 'contract',
  project_id: 'project-1', created_at: '2025-01-01T00:00:00Z', authority_status: 'active', document_subtype: 'base_contract',
};
const amendment: DocumentPrecedenceRecord = {
  ...base, id: 'amendment-1', name: 'Amendment.pdf', title: 'Executed amendment', document_subtype: 'amendment',
  created_at: '2026-01-01T00:00:00Z',
};
const amendmentEdge: DocumentRelationshipRecord = {
  id: 'edge', project_id: 'project-1', source_document_id: amendment.id, target_document_id: base.id, relationship_type: 'amends',
};
const note = {
  documentId: base.id, documentName: 'Signed agreement', publicationId: 'pub-1',
  generationId: 'gen-1', amountPage: 2,
};

function setPrecedence(documents = [base], relationships: DocumentRelationshipRecord[] = []) {
  readPrecedence.mockResolvedValue({ documents, relationships, families: resolveDocumentPrecedence({ documents, relationships }) });
  for (const doc of documents) documentRecords.set(doc.id, { ...doc, intelligence_trace: {
    facts: { contract_ceiling: 900000 }, evidence: [], decisions: [], flow_tasks: [],
  } });
}

function observed(id: string, status: string, amount: number | null, scope: 'governing' | 'verified_scoped' = 'governing'): GovernedDocument {
  return {
    documentId: id, status, coverage: status === 'complete' ? 'complete' : 'partial',
    inventory: { state: 'complete', candidateCount: 1, eligibleCount: amount == null ? 0 : 1 },
    publicationId: 'pub-1', generationId: 'gen-1', sourceSha256: 'a'.repeat(64), duplicateOfDocumentId: null,
    coverageSource: 'a2_normalization', withheld: [],
    facts: amount == null ? [] : [{
      id: 'fact-' + id, documentId: id, scope, publicationId: 'pub-1', generationId: 'gen-1',
      candidateOrdinal: scope === 'verified_scoped' ? 1 : null, fieldKey: 'nte_amount', fieldType: 'number',
      valueNumber: amount, valueText: null, valueDate: null, valueBoolean: null, source: 'evidence_v1', confidence: 0.9, data: null,
    }],
  };
}

function setFacts(...documents: GovernedDocument[]) {
  readFacts.mockResolvedValue({ projectId: base.project_id, status: 'read', documents });
}

const documentQuestion = (documentId = base.id, question = 'What is the contract ceiling?') =>
  askDocument(post('document', { documentId, question }));

describe('guarded Ask ceiling authority', () => {
  beforeEach(() => {
    setPrecedence();
    setFacts(observed(base.id, 'pending_evidence_review', null));
    readNote.mockResolvedValue(null);
    readCorrections.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.resetAllMocks();
    documentRecords.clear();
    reviewRows.length = 0;
  });

  it.each([
    'Are invoices above the contract ceiling?',
    'What is our maximum payable under the contract?',
    'What is the N.T.E.?',
    'What is the not‑to‑exceed?',
  ])('returns conditional evidence instead of an invoice authorization for %s', async (question) => {
    readNote.mockResolvedValue({ ...note, kind: 'authorization_conditional', statedAmount: 69750.25,
      condition: 'The stated ceiling applies only after the Board authorizes funding.' });
    const response = await askProject(post('project', { projectId: 'project-1', question }));
    expect(response.status).toBe(200);
    const answer = await response.json();
    expect(answer.answer).toContain('Authorization conditional · Stated NTE $69,750.25');
    expect(answer.answer).toContain('Board authorizes funding');
    expect(answer.sources[0]).toMatchObject({ documentId: 'document-1', page: 2 });
    expect(answer.relationships).toBeUndefined();
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('V1 S3: describes an operator-corrected ceiling as an operator correction, never as the documents own statement', async () => {
    setFacts(observed(base.id, 'complete', 833640));
    readCorrections.mockResolvedValue([{ documentId: base.id, fieldKey: 'nte_amount', overrideId: 'o1', value: 840000,
      displaySource: 'human_corrected', machine: 'governing', sourceBinding: 'current' }]);
    const question = 'What contract ceiling can I use to approve this invoice?';
    for (const response of [
      await askProject(post('project', { projectId: 'project-1', question })),
      await askProjectOverview(post('overview', { question }), { params: Promise.resolve({ id: 'project-1' }) }),
    ]) {
      const { answer } = await response.json();
      expect(answer).toContain('Operator-corrected contract ceiling: $840,000');
      expect(answer).toContain('Recorded by an operator as a correction on Signed agreement');
      expect(answer).not.toContain('Current authorized contract ceiling');
    }
    const document = await documentQuestion();
    const body = await document.json();
    expect(body.answer).toContain('Operator-corrected contract ceiling: $840,000');
    // The source document stays named as where the correction was recorded, not as stating the value.
    expect(JSON.stringify(body)).toContain('Recorded by an operator as a correction on Signed agreement');
    expect(JSON.stringify(body)).not.toContain('Current authorized contract ceiling');
  });

  it('V1 S3: a machine-verified ceiling keeps its current-authority wording', async () => {
    setFacts(observed(base.id, 'complete', 833640));
    const { answer } = await (await askProject(post('project', { projectId: 'project-1',
      question: 'What contract ceiling can I use to approve this invoice?' }))).json();
    expect(answer).toContain('Current authorized contract ceiling: $833,640');
    expect(answer).not.toContain('Operator-corrected');
  });

  it('directs a partial-document operator correction to the current Validator without denying its authority', async () => {
    setFacts(observed(base.id, 'pending_evidence_review', null));
    readCorrections.mockResolvedValue([{ documentId: base.id, fieldKey: 'nte_amount', overrideId: 'o1', value: 410000,
      displaySource: 'human_corrected', machine: null, sourceBinding: 'current' }]);
    const { answer, relationships } = await (await askProject(post('project', { projectId: 'project-1',
      question: 'What contract ceiling can I use to approve this invoice?' }))).json();
    expect(answer).toContain('Operator-corrected contract ceiling: $410,000');
    expect(answer).toContain('Review the current Validator result');
    expect(answer).not.toContain('Complete authority for billing comparisons and enforcement is unavailable.');
    expect(relationships).toBeUndefined();
  });

  it('returns an unresolved-applicability notice, not an authorization, when the source calls the ceiling estimated', async () => {
    readNote.mockResolvedValue({ ...note, kind: 'applicability_unresolved', statedAmount: 833640,
      condition: 'Increasing this estimated NTE requires Board approval.' });
    const question = 'What contract ceiling can I use to approve this invoice?';
    for (const response of [
      await askProject(post('project', { projectId: 'project-1', question })),
      await askProjectOverview(post('overview', { question }), { params: Promise.resolve({ id: 'project-1' }) }),
    ]) {
      const answer = await response.json();
      expect(answer.answer).toContain('Contractual applicability unresolved · Stated NTE $833,640.00');
      expect(answer.answer).toContain('Increasing this estimated NTE requires Board approval.');
      expect(answer.answer).toContain('The authorized ceiling is unavailable for billing comparisons and enforcement.');
      expect(answer.answer).not.toContain('Current authorized contract ceiling');
      expect(answer.relationships).toBeUndefined();
    }
    const document = await documentQuestion();
    expect(await document.json()).toMatchObject({
      answer: 'Contractual applicability unresolved · Stated NTE $833,640.00',
      support: expect.arrayContaining(['Increasing this estimated NTE requires Board approval.']),
    });
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('answers Document Ask on the base with the governing amendment that leaves its ceiling unresolved', async () => {
    readNote.mockResolvedValue({ ...note, kind: 'applicability_unresolved', statedAmount: 833640,
      documentId: 'amendment-2', documentName: 'Executed Amendment 2', amountPage: 1,
      statedDocumentId: base.id, statedDocumentName: 'Signed agreement',
      condition: 'The base agreement ceiling of $833,640 is provisional; final compensation will be set in a later signed schedule.' });
    const document = await documentQuestion(base.id);
    expect(await document.json()).toMatchObject({
      answer: 'Contractual applicability unresolved · Stated NTE $833,640.00',
      support: expect.arrayContaining([
        'Executed Amendment 2 · Qualification on page 1 · Ceiling stated in Signed agreement',
        'The authorized ceiling is unavailable for billing comparisons and enforcement.',
      ]),
    });
    const other = await documentQuestion('unrelated-document');
    expect(JSON.stringify(await other.json())).not.toContain('Stated NTE');
  });

  it('returns the verified scoped ceiling and existing increase condition on both project routes and Document Ask', async () => {
    setFacts(observed(base.id, 'evidence_qualified_partial', 150000, 'verified_scoped'));
    readNote.mockResolvedValue({ ...note, kind: 'future_increase',
      condition: 'Any increase to the ceiling requires mutual written agreement.' });
    const question = 'What contract ceiling can I use to approve this invoice?';
    const projects = await Promise.all([
      askProject(post('project', { projectId: 'project-1', question })),
      askProjectOverview(post('overview', { question }), { params: Promise.resolve({ id: 'project-1' }) }),
    ]);
    for (const response of projects) {
      const { answer } = await response.json();
      expect(answer).toContain('Verified scoped contract ceiling: $150,000');
      expect(answer).toContain('Any increase to the ceiling requires mutual written agreement.');
      expect(answer).toContain('Complete authority for billing comparisons and enforcement is unavailable.');
    }
    const document = await documentQuestion();
    const { answer, support } = await document.json();
    expect(answer).toContain('Verified scoped contract ceiling: $150,000');
    expect(support).toContain('Additional authorization required for an increase');
    expect(eligibility).not.toHaveBeenCalled();
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('uses the conditional presentation before a source-current local transcription or intelligence trace', async () => {
    reviewRows.push({ document_id: base.id, field_key: 'contract_ceiling', review_status: 'confirmed',
      reviewed_value_json: 384621.75, reviewed_source_sha256: 'a'.repeat(64) });
    readNote.mockResolvedValue({ ...note, kind: 'authorization_conditional', statedAmount: 235750,
      condition: 'Payment up to the stated ceiling requires the County to appropriate funds.' });
    const conditional = await documentQuestion();
    expect(await conditional.json()).toMatchObject({ answer: 'Authorization conditional · Stated NTE $235,750.00',
      support: expect.arrayContaining(['Signed agreement · Ceiling on page 2']) });
    readNote.mockResolvedValue(null);
    const withheld = await documentQuestion();
    expect(await withheld.json()).toMatchObject({ answer: 'The authorized contract ceiling is unavailable.' });
  });

  it.each(['archived', 'superseded'])('keeps the %s document fact historical on request', async (authority_status) => {
    setPrecedence([base, { ...amendment, authority_status }], [amendmentEdge]);
    setFacts(observed(base.id, 'complete', 180000), observed(amendment.id, 'complete', 172990.25));
    const currentQuestion = await documentQuestion(amendment.id);
    expect(await currentQuestion.json()).toMatchObject({ answer: 'The authorized contract ceiling is unavailable.' });
    const history = await documentQuestion(amendment.id, 'What was the historical ceiling in this contract?');
    expect(await history.json()).toMatchObject({
      answer: 'Historical document ceiling: $172,990.25.',
      support: expect.arrayContaining(['Retained document evidence only. Current governing authority is separate.']),
    });
  });

  it('does not substitute a current value for a requested historical generation', async () => {
    setFacts(observed(base.id, 'complete', 180000));
    const history = await documentQuestion(base.id, 'What was the previous contract ceiling before the amendment?');
    expect(await history.json()).toMatchObject({
      answer: 'Verified historical ceiling evidence is unavailable for this document.',
    });
  });

  it('keeps the established billed comparison when the same governing amount qualifies', async () => {
    setFacts(observed(base.id, 'complete', 180000));
    const relationship = { type: 'ceiling_vs_billed', ceiling: 180000, billed: 185000, delta: 5000, status: 'over',
      message: 'Billed amount exceeds the ceiling by $5,000.' };
    retrieve.mockResolvedValue({ relationships: [relationship] });
    const answer = await askProject(post('project', { projectId: 'project-1', question: 'Are invoices above the contract ceiling?' }));
    expect(await answer.json()).toMatchObject({
      answer: expect.stringContaining('Billed amount exceeds the ceiling by $5,000.'), relationships: [relationship],
    });

    retrieve.mockResolvedValue({ relationships: [{ ...relationship, ceiling: 170000 }] });
    const changed = await askProject(post('project', { projectId: 'project-1', question: 'Are invoices above the contract ceiling?' }));
    const body = await changed.json();
    expect(body.answer).toContain('Current authorized contract ceiling: $180,000.');
    expect(body.relationships).toBeUndefined();
    expect(body.answer).not.toContain('exceeds');

    retrieve.mockImplementation(async () => {
      setFacts({ ...observed(base.id, 'complete', 180000), publicationId: 'pub-2', generationId: 'gen-2' });
      return { relationships: [relationship] };
    });
    const republished = await askProject(post('project', { projectId: 'project-1', question: 'Are invoices above the contract ceiling?' }));
    const fresh = await republished.json();
    expect(fresh.answer).toContain('Current authorized contract ceiling: $180,000.');
    expect(fresh.relationships).toBeUndefined();
  });

  it('serves the qualifying amendment after linkage and holds detached, supplemental, and proposed values', async () => {
    setFacts(observed(base.id, 'complete', 180000), observed(amendment.id, 'complete', 190000));
    for (const relationships of [[], [{ ...amendmentEdge, relationship_type: 'supplements' }]]) {
      setPrecedence([base, amendment], relationships);
      expect(await (await documentQuestion(amendment.id)).json()).toMatchObject({ answer: 'The authorized contract ceiling is unavailable.' });
      expect(await (await documentQuestion()).json()).toMatchObject({ answer: 'Current authorized contract ceiling: $180,000.' });
    }

    setPrecedence([base, amendment], [amendmentEdge]);
    expect(await (await documentQuestion(amendment.id)).json()).toMatchObject({ answer: 'Current authorized contract ceiling: $190,000.' });

    setFacts(observed(base.id, 'complete', 180000), observed(amendment.id, 'pending_evidence_review', null));
    expect(await (await documentQuestion(amendment.id)).json()).toMatchObject({ answer: 'The authorized contract ceiling is unavailable.' });
  });

  it.each(['stale', 'pending', 'pending_evidence_review'])('withholds the project amount during generation state %s', async (status) => {
    setFacts(observed(base.id, status, null));
    const response = await askProjectOverview(post('overview', { question: 'What is the contract ceiling?' }),
      { params: Promise.resolve({ id: 'project-1' }) });
    expect(await response.json()).toEqual({ answer: 'The authorized contract ceiling is unavailable.', model: null });
    expect(eligibility).not.toHaveBeenCalled();
  });
});
