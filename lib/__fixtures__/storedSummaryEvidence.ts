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

export function currentContractSummaryEvidence(params: {
  contractDocumentId: string;
  sha256: string;
  projectId?: string;
  /** Other live project documents (recorded on their current source). */
  otherDocuments?: readonly DocumentPrecedenceRecord[];
}): {
  source_identity: ValidationSummarySourceIdentity;
  evidence_set: ValidationSummaryEvidenceSet;
  currentEvidence: CurrentSummaryEvidence;
  documents: DocumentPrecedenceRecord[];
} {
  const documents: DocumentPrecedenceRecord[] = [
    { id: params.contractDocumentId, project_id: params.projectId ?? 'project-1', title: 'Contract', name: 'contract.pdf',
      document_type: 'contract', created_at: '2026-01-01T00:00:00Z', current_source_sha256: params.sha256 },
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
    }),
    currentEvidence: { documents, relationships: [] },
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
): ValidationSummaryEvidenceSet {
  const normalized = documents.map((document) => ({ ...document, project_id: (document.project_id as string | null) ?? null,
    document_type: (document.document_type as string | null) ?? null, created_at: (document.created_at as string) ?? '' }));
  const edges = relationships.map((relationship) => ({ ...relationship, project_id: (relationship.project_id as string | null) ?? null }));
  return validationSummaryEvidenceSet({
    precedenceFamilies: resolveDocumentPrecedence({ documents: normalized as never, relationships: edges as never }),
    relationships: edges as never,
    contributors: { nte_amount: contractDocumentId, contract_ceiling_type: null, contract_document_id: contractDocumentId },
  });
}
