import type { SupabaseClient } from '@supabase/supabase-js';
import type { ContractCeilingPresentation } from '@/lib/contracts/contractCeilingPresentation';
import { contractCeilingDocumentIds, sameContractCeilingAuthority } from '@/lib/documentPrecedence';
import { resolveGovernedContractCeiling } from '@/lib/projectFacts';
import { readScopedProjectCorrections, readScopedProjectFacts } from '@/lib/server/governedScopedFactRead';
import { loadContractCeilingPrecedence, loadProjectDocumentPrecedenceSnapshot } from '@/lib/server/documentPrecedence';

type PrecedenceSnapshot = Awaited<ReturnType<typeof loadProjectDocumentPrecedenceSnapshot>>;

/** The precedence read at the start is still current (documents, edges, qualifications). */
function samePrecedence(current: PrecedenceSnapshot, precedence: PrecedenceSnapshot, ids: string[]): boolean {
  // The same contract as Ask's final recheck, including a failed statement read.
  return sameContractCeilingAuthority(current, precedence, ids);
}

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
    if (ceiling.status === 'unresolved') {
      // A governing amendment qualifies the established ceiling without a
      // replacement amount: its own source sentence is the notice.
      const qualifying = ceiling.qualifications[0];
      const amendment = precedence.documents.find((document) => document.id === qualifying?.documentId);
      const stated = precedence.documents.find((document) => document.id === ceiling.documentId);
      const amendmentRead = governed.documents.find((document) => document.documentId === qualifying?.documentId);
      if (!qualifying || !qualifying.publicationId || !qualifying.generationId
        || !amendment || !stated || !amendmentRead
        || amendmentRead.publicationId !== qualifying.publicationId || amendmentRead.generationId !== qualifying.generationId
        || !Number.isFinite(ceiling.value.value) || ceiling.value.value <= 0) return null;
      const current = await loadContractCeilingPrecedence(admin, scope);
      if (!samePrecedence(current, precedence, ids)) return null;
      return {
        kind: 'applicability_unresolved',
        documentId: amendment.id,
        documentName: amendment.title || amendment.name,
        publicationId: qualifying.publicationId,
        generationId: qualifying.generationId,
        amountPage: qualifying.pageNumber ?? 1,
        condition: ceiling.qualifications.map((entry) => entry.sentence).join(' '),
        statedAmount: ceiling.value.value,
        statedDocumentId: stated.id,
        statedDocumentName: stated.title || stated.name,
        // V1 S3: a base correction does not settle an amendment-qualified ceiling,
        // and its value is shown as operator-corrected, not as the base's statement.
        ...(ceiling.value.origin === 'human_correction' ? { statedOrigin: 'human_correction' as const } : {}),
      };
    }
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

    const current = await loadContractCeilingPrecedence(admin, scope);
    if (!samePrecedence(current, precedence, ids)) return null;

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
