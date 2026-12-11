// app/api/internal/validation-downstream-recovery/route.ts
// Re-synchronizes Validator publications whose post-commit synchronization
// (execution items, validator decisions, suppressed contract decision closure)
// failed or was abandoned. See lib/validator/validationDownstreamRecovery.ts.
//
// CRON_SECRET gated, same as the other internal sweeps. It is not scheduled in
// vercel.json: scheduling it is an operational activation decision. GET is the
// cron method (default batch); POST is for operators and accepts an optional
// JSON body { runId, limit, dryRun } (see docs/runbooks/validation-publication.md).
// Overlapping invocations are safe: each synchronization runs under the
// project's downstream claim, and a claimed project is skipped as busy.

import { timingSafeEqual } from 'node:crypto';

import { recoverValidationDownstream } from '@/lib/validator/validationDownstreamRecovery';

export const runtime = 'nodejs';
export const maxDuration = 300;

function authorized(request: Request, secret: string): boolean {
  const provided = request.headers.get('authorization') ?? '';
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** POST body (all optional): { runId: uuid, limit: 1..50, dryRun: boolean }. */
async function parseRecoveryOptions(request: Request): Promise<
  | { ok: true; options: Parameters<typeof recoverValidationDownstream>[0] }
  | { ok: false; error: string }
> {
  const text = await request.text();
  if (text.trim().length === 0) return { ok: true, options: {} };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { ok: false, error: 'invalid_body' };
  const { runId, limit, dryRun } = body as Record<string, unknown>;
  if (runId !== undefined && (typeof runId !== 'string' || !UUID.test(runId))) return { ok: false, error: 'invalid_run_id' };
  if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50)) {
    return { ok: false, error: 'invalid_limit' };
  }
  if (dryRun !== undefined && typeof dryRun !== 'boolean') return { ok: false, error: 'invalid_dry_run' };
  return {
    ok: true,
    options: {
      ...(runId ? { runId } : {}),
      ...(limit ? { limit } : {}),
      ...(dryRun ? { dryRun } : {}),
    },
  };
}

async function recover(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return Response.json({ ok: false, error: 'recovery_not_configured' }, { status: 503 });
  }
  if (!authorized(request, secret)) {
    return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }
  let options: Parameters<typeof recoverValidationDownstream>[0] = {};
  if (request.method === 'POST') {
    const parsed = await parseRecoveryOptions(request);
    if (!parsed.ok) return Response.json({ ok: false, error: parsed.error }, { status: 400 });
    options = parsed.options;
  }
  try {
    const result = await recoverValidationDownstream(options);
    const failed = result.attempted.filter((entry) => entry.status === 'failed').length;
    // A busy (claimed) project is not a failure: its holder or the next sweep finishes it.
    return Response.json({ ok: failed === 0, attempted: result.attempted.length, failed, entries: result.attempted });
  } catch (error) {
    console.error('[validationDownstreamRecovery] sweep failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return Response.json({ ok: false, error: 'recovery_failed' }, { status: 503 });
  }
}

export async function GET(request: Request): Promise<Response> {
  return recover(request);
}

export async function POST(request: Request): Promise<Response> {
  return recover(request);
}
