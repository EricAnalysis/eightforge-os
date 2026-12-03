import type { DocumentPrecedenceRecord, DocumentRelationshipRecord } from '@/lib/documentPrecedence';

/**
 * V1 final closure (Codex B-01, D-01A, D-02A): what the operator saw when
 * making a precedence or relationship decision, sent with the request. The
 * database commits the decision only if the project still matches this view
 * and each reviewed document is still on the source it was reviewed on.
 */
export type PrecedenceDecisionView = {
  reviewedSources: Record<string, string>;
  expectedDocuments: Array<{
    id: string;
    authority_status: string | null;
    operator_override_precedence: boolean;
    precedence_rank: number | null;
    document_subtype: string | null;
  }>;
  expectedRelationshipIds: string[];
};

export function buildPrecedenceDecisionView(
  documents: readonly DocumentPrecedenceRecord[],
  relationships: readonly DocumentRelationshipRecord[],
): PrecedenceDecisionView {
  const reviewedSources: Record<string, string> = {};
  for (const document of documents) {
    // A document without a processed source has nothing to review; a decision
    // that needs one is refused by the database.
    if (document.current_source_sha256) reviewedSources[document.id] = document.current_source_sha256;
  }
  return {
    reviewedSources,
    expectedDocuments: documents.map((document) => ({
      id: document.id,
      authority_status: document.authority_status ?? null,
      operator_override_precedence: document.operator_override_precedence === true,
      precedence_rank: document.precedence_rank ?? null,
      document_subtype: document.document_subtype ?? null,
    })),
    expectedRelationshipIds: relationships
      .map((relationship) => relationship.id)
      .filter((id): id is string => typeof id === 'string'),
  };
}
