// app/api/internal/validation-downstream-recovery/route.ts
// Re-synchronizes Validator publications whose post-commit synchronization
// (execution items, validator decisions, suppressed contract decision closure)
// failed or was abandoned. See lib/validator/validationDownstreamRecovery.ts.
//
// CRON_SECRET gated, same as the other internal sweeps. It is not scheduled in
// vercel.json: scheduling it is an operational activation decision. GET is the
// cron method; POST is retained for manual internal invocation and delegates to
// the same function.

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

async function recover(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return Response.json({ ok: false, error: 'recovery_not_configured' }, { status: 503 });
  }
  if (!authorized(request, secret)) {
    return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }
  try {
    const result = await recoverValidationDownstream();
    const failed = result.attempted.filter((entry) => entry.status === 'failed').length;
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
