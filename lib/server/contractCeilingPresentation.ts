import type { SupabaseClient } from '@supabase/supabase-js';
import type { ContractCeilingPresentation } from '@/lib/contracts/contractCeilingPresentation';
import { contractCeilingDocumentIds } from '@/lib/documentPrecedence';
import type { GovernedProjectFacts, HumanCorrection } from '@/lib/canonical/governedFacts';
import { readScopedProjectCorrections, readScopedProjectFacts } from '@/lib/server/governedScopedFactRead';
import { loadProjectDocumentPrecedenceSnapshot } from '@/lib/server/documentPrecedence';

export async function readContractCeilingPresentation(
  admin: SupabaseClient,
  scope: { organizationId: string; projectId: string },
  precedence: Awaited<ReturnType<typeof loadProjectDocumentPrecedenceSnapshot>>,
  read?: { facts: GovernedProjectFacts; corrections: readonly HumanCorrection[] | null },
): Promise<ContractCeilingPresentation | null> {
  const ids = contractCeilingDocumentIds(precedence);
  const governorId = ids.at(-1);
  if (!governorId) return null;

  try {
    const governed = read?.facts ?? await readScopedProjectFacts(admin, scope.organizationId, scope.projectId);
    if (governed.status !== 'read') return null;
    const corrections = read ? read.corrections : await readScopedProjectCorrections(admin, scope.organizationId, governed);
    if (!corrections || corrections.some((correction) => correction.sourceBinding === 'current'
      && ids.includes(correction.documentId) && ['nte_amount', 'contract_ceiling'].includes(correction.fieldKey))) return null;
    const sourceId = ids.find((id) => governed.documents.some((document) => document.documentId === id
      && document.facts.some((fact) => fact.fieldKey === 'nte_amount'
        && (id === governorId || fact.scope === 'governing')))) ?? governorId;
    const source = precedence.documents.find((document) => document.id === sourceId);
    const observed = governed.documents.find((document) => document.documentId === sourceId);
    if (!source || !observed) return null;

    const { data, error } = await admin.rpc('read_contract_ceiling_presentation', {
      p_organization_id: scope.organizationId,
      p_project_id: scope.projectId,
      p_document_id: source.id,
    });
    if (error || !Array.isArray(data) || data.length !== 1) return null;
    const row = data[0];
    if (typeof row.condition !== 'string' || !row.condition.trim() || !Number.isInteger(row.amount_page)
      || row.amount_page < 1 || row.publication_id !== observed.publicationId
      || row.generation_id !== observed.generationId) return null;

    const current = await loadProjectDocumentPrecedenceSnapshot(admin, scope);
    if (JSON.stringify(contractCeilingDocumentIds(current)) !== JSON.stringify(ids)
      || ids.some((id) => current.documents.find((document) => document.id === id)?.authority_revision
        !== precedence.documents.find((document) => document.id === id)?.authority_revision)
      || JSON.stringify(current.relationships) !== JSON.stringify(precedence.relationships)) return null;

    const evidence = {
      documentId: source.id,
      documentName: source.title || source.name,
      publicationId: row.publication_id as string,
      generationId: row.generation_id as string,
      amountPage: row.amount_page as number,
      condition: row.condition as string,
    };
    if (row.kind === 'future_increase') return { ...evidence, kind: 'future_increase' };
    const statedAmount = Number(row.stated_amount);
    return row.kind === 'authorization_conditional' && Number.isFinite(statedAmount) && statedAmount > 0
      ? { ...evidence, kind: 'authorization_conditional', statedAmount }
      : null;
  } catch {
    return null;
  }
}

export async function readCurrentContractCeilingPresentation(
  admin: SupabaseClient,
  scope: { organizationId: string; projectId: string },
): Promise<ContractCeilingPresentation | null> {
  const precedence = await loadProjectDocumentPrecedenceSnapshot(admin, scope).catch(() => null);
  return precedence ? readContractCeilingPresentation(admin, scope, precedence) : null;
}
