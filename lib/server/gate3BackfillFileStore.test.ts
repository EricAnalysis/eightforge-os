import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { createGate3BackfillFileStore } from './gate3BackfillFileStore';
import { prepareGate3Backfill } from './gate3BackfillPreparation';

describe('Gate 3 local backfill journal', () => {
  it('persists checkpoints across store instances and never invokes publication', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gate3-backfill-'));
    const path = join(directory, 'journal.json');
    const documents = ['a', 'b'].map(id => ({ id, organizationId: 'org' }));
    const seen: string[] = [];
    const make = () => createGate3BackfillFileStore({ path, documents,
      async verifyEvidence(document) {
        seen.push(document.id);
        return { sourceBytesVerified: false, sourceArtifactId: null, sourceSha256: null,
          storageObjectVersion: null, claimEvidenceComplete: false, sourceRecoverable: true,
          needsOperatorReview: false, reason: 'source fetch pending' };
      },
    });
    try {
      expect(await prepareGate3Backfill(make(), 1)).toEqual({ afterDocumentId: 'b', assessed: 2, failed: 0 });
      expect(await prepareGate3Backfill(make(), 1)).toEqual({ afterDocumentId: 'b', assessed: 2, failed: 0 });
      expect(seen).toEqual(['a', 'b']);
      const journal = JSON.parse(await readFile(path, 'utf8'));
      expect(journal.assessments.a.classification).toBe('recoverable');
      expect(journal.assessments.b.classification).toBe('recoverable');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
