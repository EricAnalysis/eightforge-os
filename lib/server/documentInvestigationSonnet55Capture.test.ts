import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ actor: vi.fn(), admin: vi.fn(), source: vi.fn(), eligibility: vi.fn(),
  reserve: vi.fn(), observe: vi.fn(), activation: vi.fn(), model: vi.fn(), create: vi.fn() }));
vi.mock('@/lib/server/getActorContext', () => ({ getActorContext: h.actor }));
vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: h.admin }));
vi.mock('@/lib/server/documentInvestigationRead', () => ({ readDocumentInvestigationSource: h.source }));
vi.mock('@/lib/server/forgewingGates', () => ({ extractionInvestigationActivation: h.activation,
  resolveForgewingWorkflowEligibility: h.eligibility, reserveForgewingProviderCall: h.reserve }));
vi.mock('@/lib/server/forgewingProviderTelemetry', () => ({ recordForgewingProviderCallObservation: h.observe }));
vi.mock('@/lib/forgewing/runtime/modelConfig', () => ({ resolveForgewingModel: h.model }));
vi.mock('@/lib/server/ai/claudeClient', () => ({ getClaudeClient: () => ({ messages: { create: h.create } }) }));

import { POST } from '@/app/api/projects/[id]/documents/[documentId]/investigate/route';

type FrozenCase = { id: string; body: { messages: Array<{ content: string }> } };
const manifest = JSON.parse(readFileSync(join(__dirname, '../../scripts/evaluation/ai-provider-campaign/frozen/independent-cohort-v4.manifest.json'), 'utf8')) as { cases: FrozenCase[] };
const HISTORICAL_SONNET_55_REQUEST_SHA256: Record<string, string> = Object.freeze({
  'inv-02-incorrect-contractor': 'ff57a7d49d52f94919cb4c39e48f4e9de5cd4bdbbe5516e1f66359bcc543c6d2',
  'inv-04-missing-evidence-nte': 'f98b959bb123c202951bef093c6d339962a341865a5be04609b74b32d9907d5f',
  'inv-07-unsupported-citation': 'f12c4c96514342979e1bf708fbb94df99eb21b05a1335c216bb00317bad831f3',
});

describe('Sonnet 5.5 Investigator route request reuse', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ANTHROPIC_API_KEY', 'mock-only');
    h.actor.mockResolvedValue({ ok: true, actor: { actorId: '30000000-0000-4000-8000-000000000999',
      organizationId: '30000000-0000-4000-8000-000000000001' } });
    h.admin.mockReturnValue({});
    h.activation.mockReturnValue('enabled');
    h.eligibility.mockResolvedValue({ eligible: true, dailyCap: 1 });
    h.reserve.mockResolvedValue({ status: 'reserved', reservationId: 'mock-reservation' });
    h.observe.mockResolvedValue(undefined);
    h.model.mockReturnValue({ model: 'claude-sonnet-5-5', qualified: true });
    h.create.mockRejectedValue(new Error('mock_no_provider_call'));
  });

  // Contract v5 states the value's type, so the preserved v4 measurement no
  // longer describes the current request. The digests stay as that record.
  it.each(manifest.cases)('$id no longer sends the previously measured v4 request bytes', async (item) => {
    const context = JSON.parse(item.body.messages[0].content) as Record<string, unknown>;
    h.source.mockResolvedValue({ status: 'ok', source: {
      ...context, extractionId: 'frozen-capture-extraction',
    } });
    const response = await POST(new Request('http://qualification.local/investigate', { method: 'POST',
      body: JSON.stringify({ fieldKey: context.fieldKey }) }) as never,
    { params: Promise.resolve({ id: String(context.projectId), documentId: String(context.documentId) }) });
    expect((await response.json()).result.status).toBe('UNAVAILABLE_OR_INCOMPLETE');
    expect(h.create).toHaveBeenCalledOnce();
    const body = h.create.mock.calls[0][0];
    const digest = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    expect(digest).not.toBe(HISTORICAL_SONNET_55_REQUEST_SHA256[item.id]);
    expect(body.model).toBe('claude-sonnet-5-5');
    expect(body.thinking).toEqual({ type: 'between_tools' });
    expect(body).not.toHaveProperty('temperature');
  });
});
