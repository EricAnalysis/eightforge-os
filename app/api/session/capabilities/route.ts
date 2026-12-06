import { NextResponse } from 'next/server';
import { getActorContext } from '@/lib/server/getActorContext';

/**
 * Read-only session capability reflection backed by existing server-side
 * getActorContext() / public.is_platform_owner().
 *
 * Used strictly for navigation presentation so platform-owner-only engineering
 * destinations are not advertised to accounts that lack the existing grant.
 * Does not replace or modify any server-side authorization boundary.
 */
export async function GET(req: Request) {
  const ctx = await getActorContext(req);
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  }

  return NextResponse.json(
    {
      platformOwner: ctx.actor.platformOwner === true,
    },
    {
      headers: {
        'Cache-Control': 'private, max-age=60',
      },
    },
  );
}
