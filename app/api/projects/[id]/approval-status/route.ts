import { NextResponse } from 'next/server';
import { getActorContext } from '@/lib/server/getActorContext';
import { getProjectApprovalStatus } from '@/lib/server/approvalEnforcement';
import { currentApprovalEligibility } from '@/lib/server/approvalEligibility';
import { loadScopedProject } from '@/lib/server/projectAdmin';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: projectId } = await params;
  if (!projectId) return jsonError('Project id is required', 400);

  const ctx = await getActorContext(request);
  if (!ctx.ok) return jsonError(ctx.error, ctx.status);

  const admin = getSupabaseAdmin();
  if (!admin) return jsonError('Server not configured', 503);

  // Verify project exists and user has access
  const project = await loadScopedProject(admin, {
    organizationId: ctx.actor.organizationId,
    projectId,
  });
  if (!project) return jsonError('Project not found', 404);

  try {
    const approvalStatus = await getProjectApprovalStatus(projectId);
    // V1 operator authority integrity (S4): the snapshot is history and is
    // returned unchanged; whether it is still a current approval is separate.
    const eligibility = approvalStatus
      ? await currentApprovalEligibility(projectId, { readLatestSnapshot: async () => approvalStatus })
      : null;
    return NextResponse.json({
      approval_status: approvalStatus,
      approval_current: eligibility ? eligibility.current : null,
      ...(eligibility && eligibility.current === false ? { approval_not_current_reason: eligibility.reason } : {}),
    });
  } catch (error) {
    console.error('[approval-status] Failed to fetch approval status:', {
      projectId,
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError('Failed to fetch approval status', 500);
  }
}
