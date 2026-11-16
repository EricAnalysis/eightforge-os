/** Read-only Gate 3 backfill preparation. No method in this contract publishes authority. */
export type LegacyEvidenceClass =
  | 'evidence_qualified'
  | 'recoverable'
  | 'requires_operator_review'
  | 'legacy_unverified';

export type BackfillDocument = Readonly<{ id: string; organizationId: string }>;
export type BackfillEvidence = Readonly<{
  sourceBytesVerified: boolean;
  sourceArtifactId: string | null;
  sourceSha256: string | null;
  storageObjectVersion: string | null;
  claimEvidenceComplete: boolean;
  sourceRecoverable: boolean;
  needsOperatorReview: boolean;
  reason: string;
}>;
export type BackfillAssessment = Readonly<{
  document: BackfillDocument;
  classification: LegacyEvidenceClass;
  evidence: BackfillEvidence;
}>;
export type BackfillCheckpoint = Readonly<{
  afterDocumentId: string | null;
  assessed: number;
  failed: number;
}>;

export type BackfillPreparationStore = Readonly<{
  loadCheckpoint(): Promise<BackfillCheckpoint | null>;
  listDocuments(afterDocumentId: string | null, limit: number): Promise<BackfillDocument[]>;
  // Implementations must independently verify source bytes and claim evidence.
  verifyEvidence(document: BackfillDocument): Promise<BackfillEvidence>;
  // Save assessment and checkpoint atomically under a stable document key.
  recordAssessment(assessment: BackfillAssessment, checkpoint: BackfillCheckpoint): Promise<void>;
  recordFailure(document: BackfillDocument, reason: string, checkpoint: BackfillCheckpoint): Promise<void>;
}>;

export function classifyLegacyEvidence(evidence: BackfillEvidence): LegacyEvidenceClass {
  if (evidence.sourceBytesVerified && evidence.sourceArtifactId && evidence.sourceSha256
      && evidence.storageObjectVersion && evidence.claimEvidenceComplete) return 'evidence_qualified';
  if (evidence.needsOperatorReview) return 'requires_operator_review';
  if (evidence.sourceRecoverable) return 'recoverable';
  return 'legacy_unverified';
}

export async function prepareGate3Backfill(
  store: BackfillPreparationStore,
  pageSize = 100,
): Promise<BackfillCheckpoint> {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) {
    throw new Error('Invalid backfill page size');
  }
  let checkpoint = await store.loadCheckpoint() ?? { afterDocumentId: null, assessed: 0, failed: 0 };
  for (;;) {
    const page = await store.listDocuments(checkpoint.afterDocumentId, pageSize);
    if (page.length > pageSize) throw new Error('Backfill page exceeded its bound');
    if (page.length === 0) return checkpoint;
    for (const document of page) {
      if (!document.id || !document.organizationId
          || (checkpoint.afterDocumentId !== null && document.id <= checkpoint.afterDocumentId)) {
        throw new Error('Backfill documents must have organization identity and strict ID order');
      }
      try {
        const evidence = await store.verifyEvidence(document);
        const next = { afterDocumentId: document.id, assessed: checkpoint.assessed + 1, failed: checkpoint.failed };
        await store.recordAssessment({ document, classification: classifyLegacyEvidence(evidence), evidence }, next);
        checkpoint = next;
      } catch (error) {
        const next = { afterDocumentId: document.id, assessed: checkpoint.assessed, failed: checkpoint.failed + 1 };
        // A failed assessment is durable and reviewable, never silently promoted.
        await store.recordFailure(document, error instanceof Error ? error.message : String(error), next);
        checkpoint = next;
      }
    }
  }
}
