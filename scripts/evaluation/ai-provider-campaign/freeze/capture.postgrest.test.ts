/**
 * Freeze capture: drive the real Project Ask and extraction-investigation routes
 * against a disposable PostgREST + PostgreSQL replay and record the exact
 * provider request body each route would send. The Claude client is replaced by
 * a stub that records the body and throws, so no provider call is possible.
 *
 * Only the per-request gates (actor, workflow eligibility, budget reservation,
 * telemetry) are stubbed; they decide whether a call happens, never what it
 * contains. Context, model, sampling, prompt and max_tokens come from the routes.
 *
 * Run only through freeze-v1-cohort.py (it sets FREEZE_* and tears down the
 * disposable stack). Skipped otherwise.
 */
import { createHmac } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

import { createClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

type PlanItem = Readonly<{
  caseId: string;
  kind: 'ask' | 'investigate';
  projectId: string;
  documentId?: string;
  question?: string;
  fieldKey?: string;
}>;
type Plan = Readonly<{ organizationId: string; actorId: string; items: readonly PlanItem[] }>;

const h = vi.hoisted(() => ({ captured: [] as unknown[] }));

const env = process.env;
const enabled = Boolean(env.FREEZE_URL && env.FREEZE_JWT_SECRET && env.FREEZE_PLAN && env.FREEZE_OUT);
const plan: Plan | null = enabled ? JSON.parse(readFileSync(env.FREEZE_PLAN!, 'utf8')) as Plan : null;

function base64url(input: string): string {
  return Buffer.from(input).toString('base64url');
}

function serviceRoleJwt(secret: string): string {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64url(JSON.stringify({ role: 'service_role', iss: 'freeze-capture',
    exp: Math.floor(Date.now() / 1000) + 3600 }));
  const signature = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

vi.mock('@/lib/server/ai/claudeClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/ai/claudeClient')>();
  return {
    ...actual,
    getClaudeClient: () => ({
      messages: {
        create: async (body: unknown) => {
          h.captured.push(structuredClone(body));
          throw new Error('freeze_capture_no_provider_call');
        },
      },
    }),
  };
});

vi.mock('@/lib/server/getActorContext', () => ({
  getActorContext: async () => ({
    ok: true,
    actor: { actorId: plan!.actorId, organizationId: plan!.organizationId, displayName: null,
      role: 'member', email: null, platformOwner: false },
  }),
}));

// The production admin client shape (lib/server/supabaseAdmin.ts) against bare
// PostgREST: the /rest/v1 prefix is rewritten, as in lib/server/contractRateRows.postgrest.test.ts.
vi.mock('@/lib/server/supabaseAdmin', async () => {
  const { withDocumentProcessingAdmissionHeader } = await import('@/lib/server/documentProcessingAdmissionContext');
  let admin: ReturnType<typeof createClient> | null = null;
  return {
    getSupabaseAdmin: () => admin ??= createClient('http://disposable.invalid', serviceRoleJwt(process.env.FREEZE_JWT_SECRET!), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: withDocumentProcessingAdmissionHeader((input, init) => fetch(
        String(input instanceof Request ? input.url : input)
          .replace('http://disposable.invalid/rest/v1', process.env.FREEZE_URL!.replace(/\/$/, '')), init)) },
    }),
  };
});

vi.mock('@/lib/server/forgewingGates', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/forgewingGates')>();
  return {
    ...actual,
    extractionInvestigationActivation: () => 'enabled',
    resolveForgewingWorkflowEligibility: async () => ({ eligible: true, dailyCap: 1 }),
    reserveForgewingProviderCall: async () => ({ status: 'reserved', reservationId: 'freeze-capture' }),
  };
});

vi.mock('@/lib/server/forgewingProviderTelemetry', () => ({
  recordForgewingProviderCallObservation: async () => undefined,
}));

describe.skipIf(!enabled)('freeze capture (disposable stack only)', () => {
  it('captures exactly one provider request body per planned case', async () => {
    const ask = await import('@/app/api/projects/[id]/ask/route');
    const investigate = await import('@/app/api/projects/[id]/documents/[documentId]/investigate/route');
    const { getSupabaseAdmin } = await import('@/lib/server/supabaseAdmin');
    const probe = await getSupabaseAdmin()!.from('projects')
      .select('id, name, validation_status, validation_summary_json').eq('organization_id', plan!.organizationId);
    expect(probe.error, `project probe: ${JSON.stringify(probe.error)}`).toBeNull();
    expect(probe.data, 'project probe: replay project missing').toHaveLength(1);
    const records: unknown[] = [];
    for (const item of plan!.items) {
      const before = h.captured.length;
      const response = item.kind === 'ask'
        ? await ask.POST(new Request('http://freeze.local/ask', {
          method: 'POST', body: JSON.stringify({ question: item.question }),
        }), { params: Promise.resolve({ id: item.projectId }) })
        : await investigate.POST(new Request('http://freeze.local/investigate', {
          method: 'POST', body: JSON.stringify({ fieldKey: item.fieldKey }),
        }) as never, { params: Promise.resolve({ id: item.projectId, documentId: item.documentId! }) });
      const routeResponse = await response.json().catch(() => null);
      const bodies = h.captured.slice(before);
      records.push({ caseId: item.caseId, routeStatus: response.status, routeResponse, bodies });
      expect(bodies, `${item.caseId}: ${JSON.stringify(routeResponse)}`).toHaveLength(1);
    }
    writeFileSync(env.FREEZE_OUT!, `${JSON.stringify({ captures: records }, null, 2)}\n`, { flag: 'wx' });
  }, 120_000);
});
