/**
 * Test fixture: a stored validation summary whose recorded evidence is current
 * for a one-contract project, built with the production builders
 * (resolveDocumentPrecedence, validationSummaryEvidenceSet), so a test that
 * models "a current summary" states every fact the reader checks.
 */
import { resolveDocumentPrecedence, type DocumentPrecedenceRecord } from '@/lib/documentPrecedence';
import {
  validationSummaryEvidenceSet,
  type CurrentSummaryEvidence,
  type ValidationSummaryEvidenceSet,
  type ValidationSummarySourceIdentity,
} from '@/lib/validationSummarySource';

/** The effective authority revision a fixture document is on unless it states one. */
export const FIXTURE_REVISION = 'legacy:revision-1';

export function currentContractSummaryEvidence(params: {
  contractDocumentId: string;
  sha256: string;
  projectId?: string;
  /** Other live project documents (recorded on their current source). */
  otherDocuments?: readonly DocumentPrecedenceRecord[];
  /** The contract's effective authority revision (default 'legacy:revision-1'). */
  authorityRevision?: string;
}): {
  source_identity: ValidationSummarySourceIdentity;
  evidence_set: ValidationSummaryEvidenceSet;
  currentEvidence: CurrentSummaryEvidence;
  documents: DocumentPrecedenceRecord[];
} {
  const documents: DocumentPrecedenceRecord[] = [
    { id: params.contractDocumentId, project_id: params.projectId ?? 'project-1', title: 'Contract', name: 'contract.pdf',
      document_type: 'contract', created_at: '2026-01-01T00:00:00Z', current_source_sha256: params.sha256,
      authority_revision: params.authorityRevision ?? 'legacy:revision-1' },
    ...(params.otherDocuments ?? []),
  ];
  const families = resolveDocumentPrecedence({ documents, relationships: [] });
  const recorded: Record<string, string | null> = {};
  for (const document of documents) recorded[document.id] = document.current_source_sha256 ?? null;
  return {
    source_identity: { version: 'validator_source_identity_v1', documents: recorded },
    evidence_set: validationSummaryEvidenceSet({
      precedenceFamilies: families,
      relationships: [],
      contributors: { nte_amount: params.contractDocumentId, contract_ceiling_type: null,
        contract_document_id: params.contractDocumentId },
      documents,
    }),
    currentEvidence: { documents, relationships: [], servingMode: 'legacy' },
    documents,
  };
}

/**
 * The evidence set a run over exactly these test documents (and relationships)
 * records, with `contractDocumentId` as the ceiling's and contract identity's
 * source. Documents are normalized the way canonicalSummaryEvidence normalizes
 * Project Truth inputs, so the reader recomputes the same quantities.
 */
export function summaryEvidenceOver(
  documents: ReadonlyArray<Record<string, unknown> & { id: string }>,
  contractDocumentId: string,
  relationships: ReadonlyArray<Record<string, unknown>> = [],
  options: { ceilingTypeContributor?: string | null } = {},
): ValidationSummaryEvidenceSet {
  const normalized = documents.map((document) => ({ ...document, project_id: (document.project_id as string | null) ?? null,
    document_type: (document.document_type as string | null) ?? null, created_at: (document.created_at as string) ?? '',
    // A fixture document without a stated revision is on revision 'legacy:revision-1'.
    authority_revision: (document.authority_revision as string | null | undefined) ?? FIXTURE_REVISION }));
  const edges = relationships.map((relationship) => ({ ...relationship, project_id: (relationship.project_id as string | null) ?? null }));
  return validationSummaryEvidenceSet({
    precedenceFamilies: resolveDocumentPrecedence({ documents: normalized as never, relationships: edges as never }),
    relationships: edges as never,
    contributors: { nte_amount: contractDocumentId, contract_ceiling_type: options.ceilingTypeContributor ?? null,
      contract_document_id: contractDocumentId },
    documents: normalized,
  });
}

/**
 * Test fixture: Project Truth inputs whose document traces describe each
 * document's current source (stamped as the trace writer stamps them), so a
 * fixture modelling a current trace states the fact the reader checks.
 */
export function withCurrentTraces<T extends { documents?: ReadonlyArray<Record<string, unknown>>; servingMode?: string;
  governedAuthority?: unknown }>(inputs: T): T {
  if (!inputs.documents) return inputs;
  return {
    ...inputs,
    // A legacy-serving read unless the fixture states a mode or a governed read.
    servingMode: inputs.servingMode ?? (inputs.governedAuthority ? undefined : 'legacy'),
    documents: inputs.documents.map((raw) => {
      const document: Record<string, unknown> = { ...raw, authority_revision: (raw.authority_revision as string | undefined) ?? FIXTURE_REVISION };
      const trace = document.intelligence_trace;
      if (!trace || typeof trace !== 'object') return document;
      const sha = (document.current_source_sha256 as string | null | undefined) ?? 'f'.repeat(64);
      return { ...document, current_source_sha256: sha,
        intelligence_trace: { ...(trace as Record<string, unknown>),
          source_identity: { version: 'trace_source_identity_v2', source_sha256: sha } } };
    }),
  };
}
