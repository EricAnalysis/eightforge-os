import type { SupabaseClient } from '@supabase/supabase-js';
import {
  assessProjectCompleteness,
  GovernedReadInconsistent,
  interpretScopedProjectRead,
  interpretScopedRateRows,
  overlayHumanCorrections,
  summarizeGovernedRateAuthority,
  type GovernedProjectFacts,
  type GovernedRateAuthoritySummary,
  type GovernedRateSchedule,
  type HumanCorrection,
  type ProjectCompleteness,
  type ScopedProjectReadRow,
  type ScopedRateRowReadRow,
} from '@/lib/canonical/governedFacts';
import {
  isDocumentFactOverridesTableUnavailableError,
  type DocumentFactOverrideRow,
} from '@/lib/documentFactOverrides';

/**
 * Gate 3 P-C server readers. One RPC reads a whole project in one database
 * snapshot (read_a2_scoped_project_facts); rate rows are read per pricing
 * document (read_a2_scoped_contract_rate_rows). A failed or inconsistent read
 * is a nonserving status, never an apparently clean empty result.
 *
 * These readers are for INSPECTION and project-truth reporting. Consumers that
 * need complete authority (Validator, billing, pricing) keep the complete-only
 * readers (readGuardedA2DocumentFacts, readGuardedContractRateRows).
 */
export async function readScopedProjectFacts(
  admin: SupabaseClient,
  organizationId: string,
  projectId: string,
): Promise<GovernedProjectFacts> {
  const { data, error } = await admin.rpc('read_a2_scoped_project_facts', {
    p_organization_id: organizationId,
    p_project_id: projectId,
  });
  if (error || !Array.isArray(data)) return { projectId, status: 'read_failed', documents: [] };
  try {
    return interpretScopedProjectRead(projectId, data as ScopedProjectReadRow[]);
  } catch (caught) {
    if (caught instanceof GovernedReadInconsistent) return { projectId, status: 'inconsistent', documents: [] };
    throw caught;
  }
}

export async function readScopedContractRateRows(
  admin: SupabaseClient,
  organizationId: string,
  documentId: string,
): Promise<GovernedRateSchedule> {
  const { data, error } = await admin.rpc('read_a2_scoped_contract_rate_rows', {
    p_organization_id: organizationId,
    p_document_id: documentId,
  });
  if (error || !Array.isArray(data)) return interpretScopedRateRows(documentId, []);
  return interpretScopedRateRows(documentId, data as ScopedRateRowReadRow[]);
}

export type GovernedProjectAuthority = {
  facts: GovernedProjectFacts;
  completeness: ProjectCompleteness;
  rateSchedules: GovernedRateSchedule[];
  rateAuthority: GovernedRateAuthoritySummary;
  corrections: HumanCorrection[];
};

/**
 * The governed project read used by project truth.
 *
 * Rate schedules: every caller-named pricing document, plus every live project
 * document that has a rate-row generation. For a named pricing document even a
 * missing generation ('pending') counts, so it keeps the schedule incomplete;
 * for any other document 'pending' only means no rate rows were produced.
 */
export async function readGovernedProjectAuthority(
  admin: SupabaseClient,
  params: {
    organizationId: string;
    projectId: string;
    pricingDocumentIds?: readonly string[];
    requiredSources?: ReadonlyArray<{ family: string; documentIds: readonly string[] }>;
    /**
     * A-04: documents whose rate rows must not count toward the governing rate
     * authority (reference-only without operator selection, superseded,
     * archived). Their facts stay in the project read as evidence.
     */
    rateIneligibleDocumentIds?: readonly string[];
  },
): Promise<GovernedProjectAuthority> {
  const facts = await readScopedProjectFacts(admin, params.organizationId, params.projectId);
  const completeness = assessProjectCompleteness(facts, { requiredSources: params.requiredSources });
  const rateIneligible = new Set(params.rateIneligibleDocumentIds ?? []);
  const contributing = facts.documents.filter((document) => document.duplicateOfDocumentId === null
    && !rateIneligible.has(document.documentId));
  const pricing = new Set((params.pricingDocumentIds ?? []).filter((id) => !rateIneligible.has(id)));
  const reads = await Promise.all(contributing.map((document) =>
    readScopedContractRateRows(admin, params.organizationId, document.documentId)));
  const rateSchedules = reads.filter((schedule) => pricing.has(schedule.documentId) || schedule.status !== 'pending');
  // A named pricing document outside the project read is unreadable, not absent.
  for (const documentId of pricing) {
    if (!contributing.some((document) => document.documentId === documentId)
      && !facts.documents.some((document) => document.documentId === documentId)) {
      rateSchedules.push(interpretScopedRateRows(documentId, []));
    }
  }
  rateSchedules.sort((a, b) => a.documentId.localeCompare(b.documentId));
  const rateAuthority = facts.status === 'read' || facts.status === 'no_documents'
    ? summarizeGovernedRateAuthority(rateSchedules)
    : { state: 'nonserving' as const, governingRows: 0, verifiedScopedRows: 0, reviewRequiredRows: 0, incompleteDocumentIds: [],
      conflictingDocumentIds: [] };

  const corrections = await readScopedProjectCorrections(admin, params.organizationId, facts);
  if (corrections == null) {
    // Corrections are part of the truth; an unreadable overlay is not "no corrections".
    return { facts, completeness: { ...completeness, state: 'nonserving', reasons: ['corrections_read_failed'] },
      rateSchedules, rateAuthority, corrections: [] };
  }
  return { facts, completeness, rateSchedules, rateAuthority, corrections };
}

export async function readScopedProjectCorrections(
  admin: SupabaseClient,
  organizationId: string,
  facts: GovernedProjectFacts,
): Promise<HumanCorrection[] | null> {
  const documentIds = facts.documents.map((document) => document.documentId);
  if (documentIds.length === 0) return [];
  const { data, error } = await admin.from('document_fact_overrides')
    .select('id, organization_id, document_id, field_key, value_json, raw_value, action_type, reason, created_by, created_at, is_active, supersedes_override_id, reviewed_source_sha256')
    .eq('organization_id', organizationId)
    .in('document_id', documentIds);
  if (error && !isDocumentFactOverridesTableUnavailableError(error)) return null;
  return overlayHumanCorrections(facts, (data ?? []) as DocumentFactOverrideRow[]);
}
