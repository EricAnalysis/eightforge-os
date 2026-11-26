import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as askDocument } from '@/app/api/ask/document/route';
import { POST as askProject } from '@/app/api/ask/project/route';
import { POST as askProjectOverview } from '@/app/api/projects/[id]/ask/route';

const { readNote, readFacts, retrieve, eligibility } = vi.hoisted(() => ({
  readNote: vi.fn(),
  readFacts: vi.fn(),
  retrieve: vi.fn(),
  eligibility: vi.fn(),
}));

vi.mock('@/lib/server/contractCeilingPresentation', () => ({ readCurrentContractCeilingPresentation: readNote }));
vi.mock('@/lib/server/guardedA2FactRead', () => ({
  guardedA2ServingEnabled: () => true, readGuardedA2DocumentFacts: readFacts,
}));
vi.mock('@/lib/ask/retrieval', () => ({ retrieveProjectTruth: retrieve }));
vi.mock('@/lib/server/forgewingGates', () => ({ resolveForgewingWorkflowEligibility: eligibility }));

vi.mock('@/lib/server/getActorContext', () => ({
  getActorContext: async () => ({ ok: true, actor: { organizationId: 'org-1' } }),
}));
vi.mock('@/lib/server/currentSourceIdentity', () => ({
  loadCurrentSourceShaByDocumentId: async () => new Map(),
  sourceBoundDecisions: () => [],
}));
vi.mock('@/lib/server/supabaseAdmin', () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      const chain = {
        select: () => chain, eq: () => chain, order: () => chain, limit: () => chain,
        maybeSingle: async () => ({
          error: null,
          data: table === 'projects' ? { id: 'project-1', name: 'Project' } : {
            id: 'document-1', title: 'Signed agreement', project_id: 'project-1',
            intelligence_trace: { facts: { contract_ceiling: 900000 } },
          },
        }),
        then: (resolve: (result: { data: never[]; error: null }) => unknown) => resolve({ data: [], error: null }),
      };
      return chain;
    },
  }),
}));

const post = (path: string, body: Record<string, string>) => new Request('http://localhost/api/ask/' + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

const note = {
  documentId: 'document-1', documentName: 'Signed agreement', publicationId: 'pub-1',
  generationId: 'gen-1', amountPage: 2,
};

describe('guarded Ask ceiling presentation', () => {
  beforeEach(() => {
    readFacts.mockResolvedValue([]);
    retrieve.mockResolvedValue({
      facts: [], validatorFindings: [], decisions: [], documents: [], relationships: [],
      rawData: { matchedLayer: 'documents' },
    });
  });

  afterEach(() => vi.resetAllMocks());

  it('answers a project ceiling comparison with a conditional citation and no comparison', async () => {
    readNote.mockResolvedValue({ ...note, kind: 'authorization_conditional', statedAmount: 69750.25,
      condition: 'The stated ceiling applies only after the Board authorizes funding.' });
    const response = await askProject(post('project', { projectId: 'project-1', question: 'Are invoices above the contract ceiling?' }));
    expect(response.status).toBe(200);
    const answer = await response.json();
    expect(answer.answer).toContain('Authorization conditional · Stated NTE $69,750.25');
    expect(answer.answer).toContain('Board authorizes funding');
    expect(answer.sources[0]).toMatchObject({ documentId: 'document-1', page: 2 });
    expect(answer.relationships).toBeUndefined();
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('answers a conditional ceiling from Project Overview without provider context or budget', async () => {
    readNote.mockResolvedValue({ ...note, kind: 'authorization_conditional', statedAmount: 283000,
      condition: 'Contractor compensation is subject to Board approval.' });
    const response = await askProjectOverview(post('overview', { question: 'What is the contract ceiling?' }), {
      params: Promise.resolve({ id: 'project-1' }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      answer: expect.stringContaining('Authorization conditional · Stated NTE $283,000.00'),
      model: null,
    });
    expect(eligibility).not.toHaveBeenCalled();
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('keeps the verified project ceiling and the future increase note on Project Overview', async () => {
    readNote.mockResolvedValue({ ...note, kind: 'future_increase',
      condition: 'Any increase in the stated ceiling requires a written amendment.' });
    retrieve.mockResolvedValue({
      facts: [{ id: 'current-nte', fieldKey: 'nte_amount', label: 'Contract ceiling', value: 182500,
        extractedFrom: 'document-1', documentName: 'Signed agreement', confidence: 96,
        timestamp: '2026-10-01T00:00:00Z', sourceKind: 'canonical_project_fact' }],
      validatorFindings: [], decisions: [], documents: [], relationships: [],
      rawData: { matchedLayer: 'facts' },
    });
    const response = await askProjectOverview(post('overview', { question: 'What is the contract ceiling?' }), {
      params: Promise.resolve({ id: 'project-1' }),
    });
    const result = await response.json();
    expect(result.answer).toMatch(/182[,.]?500/);
    expect(result.answer).toContain('Any increase in the stated ceiling requires a written amendment.');
    expect(result.model).toBeNull();
    expect(eligibility).not.toHaveBeenCalled();
  });

  it('shows the same condition on the document Ask and holds the trace when the note is unavailable', async () => {
    readNote.mockResolvedValueOnce({ ...note, kind: 'authorization_conditional', statedAmount: 235750,
      condition: 'Payment up to the stated ceiling requires the County to appropriate funds.' });
    const query = () => askDocument(post('document', { documentId: 'document-1', question: 'What is the contract ceiling?' }));
    const conditional = await (await query()).json();
    expect(conditional.answer).toContain('Authorization conditional · Stated NTE $235,750.00');
    expect(conditional.support).toContain('Signed agreement · Ceiling on page 2');

    readNote.mockResolvedValueOnce(null);
    const unavailable = await (await query()).json();
    expect(unavailable.answer).toBe('The authorized contract ceiling is unavailable.');
  });

  it('keeps the guarded ceiling in the document answer and adds the future increase condition', async () => {
    readFacts.mockResolvedValue([{ field_key: 'nte_amount', field_value_number: 182500 }]);
    readNote.mockResolvedValue({ ...note, kind: 'future_increase',
      condition: 'Any increase in the stated ceiling requires a written amendment.' });
    const answer = await (await askDocument(post('document', { documentId: 'document-1', question: 'What is the contract ceiling?' }))).json();
    expect(answer.answer).toContain('$182,500');
    expect(answer.support).toContain('Any increase in the stated ceiling requires a written amendment.');
  });
});
