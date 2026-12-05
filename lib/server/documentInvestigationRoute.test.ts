import { beforeEach, describe, expect, it, vi } from 'vitest';

const { actor, admin, readSource, eligibility, reserve, provider, model, observe, activation, currentSource } = vi.hoisted(() => ({
  actor: vi.fn(), admin: vi.fn(), readSource: vi.fn(), eligibility: vi.fn(),
  reserve: vi.fn(), provider: vi.fn(), model: vi.fn(), observe: vi.fn(), activation: vi.fn(), currentSource: vi.fn(),
}));

vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: actor }));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: admin }));
vi.mock('@/lib/server/documentInvestigationRead', () => ({ readDocumentInvestigationSource: readSource }));
vi.mock('@/lib/server/forgewingGates', () => ({
  extractionInvestigationActivation: activation,
  resolveForgewingWorkflowEligibility: eligibility, reserveForgewingProviderCall: reserve,
}));
vi.mock('@/lib/server/ai/claudeClient', () => ({ getClaudeClient: provider }));
vi.mock('@/lib/forgewing/runtime/modelConfig', () => ({ resolveForgewingModel: model }));
vi.mock('@/lib/server/forgewingProviderTelemetry', () => ({ recordForgewingProviderCallObservation: observe }));
vi.mock('@/lib/server/currentSourceIdentity', () => ({ loadCurrentSourceIdentityByDocumentId: currentSource }));

import { POST } from '@/app/api/projects/[id]/documents/[documentId]/investigate/route';

const params = { params: Promise.resolve({ id: 'project', documentId: 'doc' }) };
const request = (fieldKey = 'contract_effective_date') => new Request('http://localhost/investigate', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fieldKey }),
}) as never;

describe('document investigation route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    actor.mockResolvedValue({ ok: true, actor: { actorId: 'operator', organizationId: 'org' } });
    admin.mockReturnValue({});
    readSource.mockResolvedValue({ status: 'ok', source: {
      projectId: 'project', documentId: 'doc', fieldKey: 'contract_effective_date',
      sourceSha256: 'a'.repeat(64), sourceArtifactId: 'artifact', extractionId: 'extraction',
      machineValue: null, effectiveCorrection: null, heldCorrectionReasons: [],
      pages: [{ pageNumber: 1, text: 'Effective Date: March 1, 2026', sourceMethod: 'pdf_text' }],
      coverage: { suppliedPages: [1], totalPages: 1, limited: false },
    } });
    eligibility.mockResolvedValue({ eligible: false, reason: 'activation_disabled' });
    activation.mockReturnValue('disabled');
    model.mockReturnValue({ model: 'claude-sonnet-5-5', qualified: true });
    reserve.mockResolvedValue({ status: 'reserved', reservationId: 'reservation' });
    observe.mockResolvedValue(true);
    currentSource.mockResolvedValue(new Map([['doc', { sha256: 'a'.repeat(64), artifactId: 'artifact' }]]));
  });

  it('requires an authenticated operator before any document read', async () => {
    actor.mockResolvedValue({ ok: false, error: 'Unauthorized', status: 401 });
    const response = await POST(request(), params);
    expect(response.status).toBe(401);
    expect(readSource).not.toHaveBeenCalled();
  });

  it('rejects a document outside the selected project', async () => {
    readSource.mockResolvedValue({ status: 'not_found', reason: 'Document not found in this project.' });
    const response = await POST(request(), params);
    expect(response.status).toBe(404);
    expect(eligibility).not.toHaveBeenCalled();
  });

  it('keeps the unqualified provider gate closed and manual correction available', async () => {
    const response = await POST(request(), params);
    expect(response.status).toBe(200);
    expect((await response.json()).result).toMatchObject({
      status: 'UNAVAILABLE_OR_INCOMPLETE', fieldKey: 'contract_effective_date',
      recommendedAction: 'continue_manual_review', sourceIsCurrent: true,
    });
    expect(eligibility).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
  });

  it('also respects the shared workflow gate after independent qualification', async () => {
    activation.mockReturnValue('enabled');
    const response = await POST(request(), params);
    expect((await response.json()).result.status).toBe('UNAVAILABLE_OR_INCOMPLETE');
    expect(eligibility).toHaveBeenCalledWith({}, {
      organizationId: 'org', workflow: 'extraction_investigation', contentClasses: ['text_excerpts'],
    });
    expect(reserve).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
  });

  it('rejects an unsupported field before source retrieval', async () => {
    const response = await POST(request('delete_all_projects'), params);
    expect(response.status).toBe(400);
    expect(readSource).not.toHaveBeenCalled();
  });

  it('returns a verified suggestion without a correction write when a mocked provider is eligible', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-only');
    activation.mockReturnValue('enabled');
    eligibility.mockResolvedValue({ eligible: true, dailyCap: 1 });
    provider.mockReturnValue({ messages: { create: vi.fn(async () => ({
      content: [{ type: 'text', text: JSON.stringify({
        classification: 'FOUND_CANDIDATE', fieldKey: 'contract_effective_date',
        explanation: 'The source page names this effective date.', recommendedAction: 'open_correction_editor',
        candidates: [{ value: '2026-03-01', explanation: 'The effective date appears in the clause.',
          citations: [{ documentId: 'doc', pageNumber: 1, excerpt: 'Effective Date: March 1, 2026' }] }],
      }) }], model: 'claude-sonnet-5-5', stop_reason: 'end_turn',
      usage: { input_tokens: 100, output_tokens: 50 },
    })) } });
    const response = await POST(request(), params);
    expect((await response.json()).result).toMatchObject({
      status: 'FOUND_CANDIDATE',
      candidates: [{ value: '2026-03-01', documentId: 'doc', pageNumber: 1 }],
    });
    expect(reserve).toHaveBeenCalledOnce();
    expect(observe).toHaveBeenCalledWith({}, expect.objectContaining({ outcome: 'succeeded' }));
    vi.unstubAllEnvs();
  });

  it('v2 repair: requests structured output bound to the documented schema, not a free-form prompt', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-only');
    activation.mockReturnValue('enabled');
    eligibility.mockResolvedValue({ eligible: true, dailyCap: 1 });
    const create = vi.fn(async () => ({
      content: [{ type: 'text', text: JSON.stringify({
        classification: 'FOUND_CANDIDATE', fieldKey: 'contract_effective_date',
        explanation: 'Found.', recommendedAction: 'open_correction_editor',
        candidates: [{ value: '2026-03-01', explanation: 'On page one.',
          citations: [{ documentId: 'doc', pageNumber: 1, excerpt: 'Effective Date: March 1, 2026' }] }],
      }) }], model: 'claude-sonnet-5-5', stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 50 },
    }));
    provider.mockReturnValue({ messages: { create } });
    await POST(request(), params);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      output_config: { format: { type: 'json_schema',
        schema: expect.objectContaining({ type: 'object', additionalProperties: false }) } },
    }), expect.anything());
    vi.unstubAllEnvs();
  });

  it('v3/v4 repair: sends contract v4 with existingValue derived from the same record the verifier checks', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-only');
    activation.mockReturnValue('enabled');
    eligibility.mockResolvedValue({ eligible: true, dailyCap: 1 });
    const create = vi.fn(async (_body: { system: string; messages: Array<{ content: string }> }) => ({
      content: [{ type: 'text', text: '{}' }], model: 'claude-sonnet-5-5', stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 50 },
    }));
    provider.mockReturnValue({ messages: { create } });
    await POST(request(), params);
    const body = create.mock.calls[0][0];
    const context = JSON.parse(body.messages[0].content);
    expect(context.contractVersion).toBe('document_extraction_investigation_v5');
    expect(body.system).toContain('date: a string "YYYY-MM-DD"');
    expect(context).toHaveProperty('existingValue', null);
    expect(body.system).toContain('If existingValue is null, CONFIRMED_EXISTING is never valid');
    expect(body.system).toContain('FOUND_CANDIDATE, CONFIRMED_EXISTING and CONFLICTING_EVIDENCE must omit inspectedPages, limitations and reason entirely');
    vi.unstubAllEnvs();
  });

  it('v2 repair: a Markdown-fenced reply is not silently accepted (no fence stripper exists)', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-only');
    activation.mockReturnValue('enabled');
    eligibility.mockResolvedValue({ eligible: true, dailyCap: 1 });
    // Exactly the shape the paid qualification run actually returned (acc3b3d grading-report.json: FAIL,
    // response_not_json, all 3 cases) — this is the defect the v2 contract repairs at generation time, not here.
    provider.mockReturnValue({ messages: { create: vi.fn(async () => ({
      content: [{ type: 'text', text: '```json\n'
        + JSON.stringify({ classification: 'FOUND_CANDIDATE', fieldKey: 'contract_effective_date',
          explanation: 'Found.', recommendedAction: 'open_correction_editor',
          candidates: [{ value: '2026-03-01', explanation: 'On page one.',
            citations: [{ documentId: 'doc', pageNumber: 1, excerpt: 'Effective Date: March 1, 2026' }] }] })
        + '\n```' }],
      model: 'claude-sonnet-5-5', stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 50 },
    })) } });
    const response = await POST(request(), params);
    expect((await response.json()).result.status).toBe('UNAVAILABLE_OR_INCOMPLETE');
    expect(observe).toHaveBeenCalledWith({}, expect.objectContaining({ outcome: 'output_invalid' }));
    vi.unstubAllEnvs();
  });

  it('refuses a fabricated citation from a mocked provider', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-only');
    activation.mockReturnValue('enabled');
    eligibility.mockResolvedValue({ eligible: true, dailyCap: 1 });
    provider.mockReturnValue({ messages: { create: vi.fn(async () => ({
      content: [{ type: 'text', text: JSON.stringify({
        classification: 'FOUND_CANDIDATE', fieldKey: 'contract_effective_date',
        explanation: 'A date was found.', recommendedAction: 'open_correction_editor',
        candidates: [{ value: '2026-03-01', explanation: 'On a different page.',
          citations: [{ documentId: 'doc', pageNumber: 99, excerpt: 'Effective Date: March 1, 2026' }] }],
      }) }], model: 'claude-sonnet-5-5', stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 50 },
    })) } });
    const response = await POST(request(), params);
    expect((await response.json()).result.status).toBe('UNAVAILABLE_OR_INCOMPLETE');
    expect(observe).toHaveBeenCalledWith({}, expect.objectContaining({ outcome: 'output_invalid' }));
    vi.unstubAllEnvs();
  });

  it('refuses a valid answer from a different returned model', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-only');
    activation.mockReturnValue('enabled');
    eligibility.mockResolvedValue({ eligible: true, dailyCap: 1 });
    provider.mockReturnValue({ messages: { create: vi.fn(async () => ({
      content: [{ type: 'text', text: JSON.stringify({ classification: 'NOT_FOUND_IN_REVIEWED_EVIDENCE',
        fieldKey: 'contract_effective_date', explanation: 'Not located.', recommendedAction: 'review_source',
        inspectedPages: [1], limitations: 'Only page one examined.' }) }],
      model: 'different-model', stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 50 },
    })) } });
    expect((await (await POST(request(), params)).json()).result.status).toBe('UNAVAILABLE_OR_INCOMPLETE');
    expect(currentSource).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('never verifies an unmetered, truncated or refused response (shared completeness rule)', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-only');
    activation.mockReturnValue('enabled');
    eligibility.mockResolvedValue({ eligible: true, dailyCap: 1 });
    const answer = JSON.stringify({ classification: 'FOUND_CANDIDATE', fieldKey: 'contract_effective_date',
      explanation: 'Found date.', recommendedAction: 'open_correction_editor',
      candidates: [{ value: '2026-03-01', explanation: 'Source date.',
        citations: [{ documentId: 'doc', pageNumber: 1, excerpt: 'Effective Date: March 1, 2026' }] }] });
    for (const shape of [{ stop_reason: 'end_turn', usage: {} },
      { stop_reason: 'max_tokens', usage: { input_tokens: 100, output_tokens: 2_400 } },
      { stop_reason: 'refusal', usage: { input_tokens: 100, output_tokens: 0 } }]) {
      provider.mockReturnValue({ messages: { create: vi.fn(async () => ({
        content: [{ type: 'text', text: answer }], model: 'claude-sonnet-5-5', ...shape })) } });
      expect((await (await POST(request(), params)).json()).result.status).toBe('UNAVAILABLE_OR_INCOMPLETE');
    }
    vi.unstubAllEnvs();
  });

  it('marks the result historical if the source changed during the provider call', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-only');
    activation.mockReturnValue('enabled');
    eligibility.mockResolvedValue({ eligible: true, dailyCap: 1 });
    currentSource.mockResolvedValue(new Map([['doc', { sha256: 'b'.repeat(64), artifactId: 'new-artifact' }]]));
    provider.mockReturnValue({ messages: { create: vi.fn(async () => ({
      content: [{ type: 'text', text: JSON.stringify({ classification: 'FOUND_CANDIDATE',
        fieldKey: 'contract_effective_date', explanation: 'Found date.', recommendedAction: 'open_correction_editor',
        candidates: [{ value: '2026-03-01', explanation: 'Source date.',
          citations: [{ documentId: 'doc', pageNumber: 1, excerpt: 'Effective Date: March 1, 2026' }] }] }) }],
      model: 'claude-sonnet-5-5', stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 50 },
    })) } });
    expect((await (await POST(request(), params)).json()).result).toMatchObject({
      status: 'UNAVAILABLE_OR_INCOMPLETE', sourceIsCurrent: false, candidates: [],
    });
    vi.unstubAllEnvs();
  });
});
