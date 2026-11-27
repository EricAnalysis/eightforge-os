import { NextResponse } from 'next/server';
import { getActorContext } from '@/lib/server/getActorContext';
import { guardedA2ServingEnabled } from '@/lib/server/guardedA2FactRead';
import { isRateAuthorityEligibleDocument, rateDocumentsSetAsideByOperatorSelection } from '@/lib/documentPrecedence';
import { readContractCeilingPresentation } from '@/lib/server/contractCeilingPresentation';
import { readGovernedProjectAuthority } from '@/lib/server/governedScopedFactRead';
import { loadScopedProject } from '@/lib/server/projectAdmin';
import { getSupabaseAdmin } from '@/lib/server/supabaseAdmin';
import { loadContractCeilingPrecedence } from '@/lib/server/documentPrecedence';

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

/**
 * Gate 3 P-C: the governed project truth (scoped verified facts, withheld
 * facts, document coverage, project completeness, rate authority, human
 * corrections). Outside guarded serving it reports mode 'legacy' and the
 * caller keeps its existing behaviour.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: projectId } = await params;
  if (!projectId) return jsonError('Project id is required', 400);

  const ctx = await getActorContext(request);
  if (!ctx.ok) return jsonError(ctx.error, ctx.status);

  if (!guardedA2ServingEnabled()) return NextResponse.json({ mode: 'legacy' });

  const admin = getSupabaseAdmin();
  if (!admin) return jsonError('Server not configured', 503);

  const project = await loadScopedProject(admin, { organizationId: ctx.actor.organizationId, projectId });
  if (!project) return jsonError('Project not found', 404);

  // Contract and rate-sheet documents are always read for rate authority, so a
  // pricing document with no published rate rows keeps the schedule incomplete.
  // This only ever adds documents to the fenced set; it never grants authority.
  const { data: pricingRows, error } = await admin.from('documents')
    .select('id, document_type, authority_status, operator_override_precedence, precedence_rank')
    .eq('organization_id', ctx.actor.organizationId)
    .eq('project_id', projectId)
    .is('deleted_at', null);
  if (error) return jsonError('Governed facts unavailable', 503);
  // Every live document is read for its authority fields (A-04: a document of
  // any type can hold rate rows); only contracts and rate sheets are named.
  const projectRows = (pricingRows ?? []) as Array<{ id: string; document_type: string | null; authority_status: string | null;
    operator_override_precedence: boolean | null; precedence_rank: number | null }>;
  const rows = projectRows.filter((row) => row.document_type === 'contract' || row.document_type === 'rate_sheet');

  // V1 final closure (Codex G-03): the same project decision the Validator
  // honours. An explicit operator selection in the rate-sheet family sets its
  // other members aside as rate sources (their rows remain evidence).
  const precedence = await loadContractCeilingPrecedence(admin, { organizationId: ctx.actor.organizationId, projectId });
  const setAsideByDecision = new Set(rateDocumentsSetAsideByOperatorSelection(precedence.families));
  const authority = await readGovernedProjectAuthority(admin, {
    organizationId: ctx.actor.organizationId,
    projectId,
    pricingDocumentIds: rows.map((row) => row.id),
    // A-04: the same precedence eligibility as contract selection and the Validator.
    rateIneligibleDocumentIds: projectRows
      .filter((row) => !isRateAuthorityEligibleDocument(row) || setAsideByDecision.has(row.id)).map((row) => row.id),
    // A contract is always required (the Validator's SOURCES_NO_CONTRACT). This
    // can only keep a project incomplete; phase-dependent families stay with
    // the Validator's own rules.
    requiredSources: [{ family: 'contract', documentIds: rows.filter((row) => row.document_type === 'contract').map((row) => row.id) }],
  });
  const ceilingPresentation = await readContractCeilingPresentation(
    admin, { organizationId: ctx.actor.organizationId, projectId }, precedence, {
      facts: authority.facts,
      corrections: authority.completeness.reasons.includes('corrections_read_failed') ? null : authority.corrections,
    },
  );
  return NextResponse.json({ mode: 'governed', ...authority, ceilingPresentation,
    // The same applicability statements the ceiling decision used.
    ceilingQualifications: precedence.ceilingQualifications,
    ceilingQualificationsUnavailable: precedence.ceilingQualificationsUnavailable === true });
}
