import type { SupabaseClient } from '@supabase/supabase-js';
import type { ContractCeilingPresentation } from '@/lib/contracts/contractCeilingPresentation';
import { contractCeilingDocumentIds } from '@/lib/documentPrecedence';
import { resolveGovernedContractCeiling } from '@/lib/projectFacts';
import { readScopedProjectCorrections, readScopedProjectFacts } from '@/lib/server/governedScopedFactRead';
import { loadProjectDocumentPrecedenceSnapshot } from '@/lib/server/documentPrecedence';

export async function readContractCeilingPresentation(
  admin: SupabaseClient,
  scope: { organizationId: string; projectId: string },
  precedence: Awaited<ReturnType<typeof loadProjectDocumentPrecedenceSnapshot>>,
  read?: {
    facts: Awaited<ReturnType<typeof readScopedProjectFacts>>;
    corrections: Readonly<Awaited<ReturnType<typeof readScopedProjectCorrections>>>;
  },
): Promise<ContractCeilingPresentation | null> {
  const ids = contractCeilingDocumentIds(precedence);
  const governorId = ids.at(-1);
  if (!governorId) return null;

  try {
    const governed = read?.facts ?? await readScopedProjectFacts(admin, scope.organizationId, scope.projectId);
    if (governed.status !== 'read') return null;
    const corrections = read ? read.corrections : await readScopedProjectCorrections(admin, scope.organizationId, governed);
    if (!corrections) return null;
    const ceiling = resolveGovernedContractCeiling(precedence, { documents: governed.documents, corrections });
    if (ceiling.status === 'conflict'
      || (ceiling.status === 'selected' && ceiling.value.origin === 'human_correction')) return null;
    const sourceId = ceiling.status === 'selected' ? ceiling.documentId : governorId;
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
    if (!Number.isFinite(statedAmount) || statedAmount <= 0) return null;
    if (row.kind === 'authorization_conditional') return { ...evidence, kind: 'authorization_conditional', statedAmount };
    if (row.kind === 'applicability_unresolved') return { ...evidence, kind: 'applicability_unresolved', statedAmount };
    return null;
  } catch {
    return null;
  }
}
