import { describe, expect, it } from 'vitest';
import { classifyLegacyEvidence, prepareGate3Backfill, type BackfillAssessment,
  type BackfillCheckpoint, type BackfillDocument, type BackfillEvidence } from './gate3BackfillPreparation';

const base: BackfillEvidence = { sourceBytesVerified: false, sourceArtifactId: null,
  sourceSha256: null, storageObjectVersion: null, claimEvidenceComplete: false,
  sourceRecoverable: false, needsOperatorReview: false, reason: 'missing bytes' };

describe('Gate 3 backfill preparation', () => {
  it('requires independent source and claim proof for evidence qualification', () => {
    expect(classifyLegacyEvidence({ ...base, sourceSha256: 'a'.repeat(64), storageObjectVersion: 'v1' }))
      .toBe('legacy_unverified');
    expect(classifyLegacyEvidence({ ...base, sourceRecoverable: true })).toBe('recoverable');
    expect(classifyLegacyEvidence({ ...base, needsOperatorReview: true })).toBe('requires_operator_review');
    expect(classifyLegacyEvidence({ ...base, sourceBytesVerified: true, sourceArtifactId: 'artifact',
      sourceSha256: 'a'.repeat(64), storageObjectVersion: 'v1', claimEvidenceComplete: true }))
      .toBe('evidence_qualified');
  });

  it('resumes after a durable checkpoint without re-assessing and isolates failures', async () => {
    const documents: BackfillDocument[] = ['a', 'b', 'c'].map(id => ({ id, organizationId: 'org' }));
    let checkpoint: BackfillCheckpoint | null = null;
    const assessments: BackfillAssessment[] = [];
    const failures: string[] = [];
    const store = {
      async loadCheckpoint() { return checkpoint; },
      async listDocuments(after: string | null, limit: number) {
        return documents.filter(row => after === null || row.id > after).slice(0, limit);
      },
      async verifyEvidence(row: BackfillDocument) {
        if (row.id === 'b') throw new Error('source unavailable');
        return base;
      },
      async recordAssessment(row: BackfillAssessment, next: BackfillCheckpoint) {
        assessments.push(row); checkpoint = next;
      },
      async recordFailure(row: BackfillDocument, reason: string, next: BackfillCheckpoint) {
        failures.push(`${row.id}:${reason}`); checkpoint = next;
      },
    };
    expect(await prepareGate3Backfill(store, 1)).toEqual({ afterDocumentId: 'c', assessed: 2, failed: 1 });
    expect(await prepareGate3Backfill(store, 1)).toEqual({ afterDocumentId: 'c', assessed: 2, failed: 1 });
    expect(assessments.map(row => row.document.id)).toEqual(['a', 'c']);
    expect(failures).toEqual(['b:source unavailable']);
  });
});
