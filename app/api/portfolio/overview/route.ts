/**
 * app/api/portfolio/overview/route.ts
 * Full portfolio command center data for the dedicated portfolio page.
 * Uses the latest approval snapshots and summary tables only — does not re-run validators.
 */

import { buildPortfolioCommandCenter } from '@/lib/server/portfolioCommandCenter';
import { getActorContext } from '@/lib/server/getActorContext';
import { redactSupabaseServerCredentials } from '@/lib/server/supabaseServerCredential.mjs';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const organizationId = searchParams.get('organizationId');

  if (!organizationId) {
    return Response.json({ error: 'organizationId is required' }, { status: 400 });
  }

  try {
    const context = await getActorContext(request);
    if (!context.ok) return Response.json({ error: context.error }, { status: context.status });
    if (organizationId !== context.actor.organizationId) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    const portfolio = await buildPortfolioCommandCenter(organizationId);

    if (!portfolio) {
      return Response.json({ error: 'Failed to build portfolio' }, { status: 500 });
    }

    return Response.json(portfolio, {
      headers: {
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    console.error('[api/portfolio/overview] Error:', redactSupabaseServerCredentials(err instanceof Error ? err.message : 'Unknown error'));
    return Response.json({ error: 'Internal error' }, { status: 500 });
  }
}
