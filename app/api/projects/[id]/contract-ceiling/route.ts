import { NextResponse } from 'next/server';
import { getActorContext } from '@/lib/server/getActorContext';
import { readProjectContractCeiling } from '@/lib/validator/projectValidator';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await getActorContext(request);
  if (!actor.ok) return NextResponse.json({ error: actor.error }, { status: actor.status });
  const { id } = await params;
  try {
    const ceiling = await readProjectContractCeiling({ projectId: id, organizationId: actor.actor.organizationId });
    return NextResponse.json(ceiling, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'Contractual ceiling unavailable.' }, { status: 503 });
  }
}
