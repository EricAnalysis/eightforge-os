import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { BackfillAssessment, BackfillCheckpoint, BackfillDocument,
  BackfillEvidence, BackfillPreparationStore } from './gate3BackfillPreparation';

type RecordedFailure = Readonly<{ document: BackfillDocument; reason: string }>;
type State = {
  checkpoint: BackfillCheckpoint;
  assessments: Record<string, BackfillAssessment>;
  failures: Record<string, RecordedFailure>;
};

const empty = (): State => ({ checkpoint: { afterDocumentId: null, assessed: 0, failed: 0 },
  assessments: {}, failures: {} });

/**
 * Local, single-process durable preparation journal. Its verifier is supplied
 * by the caller; this store never assumes a path or recorded hash proves bytes.
 * It has no publication API and is not a production database checkpoint.
 */
export function createGate3BackfillFileStore(params: Readonly<{
  path: string;
  documents: readonly BackfillDocument[];
  verifyEvidence(document: BackfillDocument): Promise<BackfillEvidence>;
}>): BackfillPreparationStore {
  const documents = [...params.documents].sort((a, b) => a.id.localeCompare(b.id, 'en-US'));
  if (new Set(documents.map(row => row.id)).size !== documents.length) {
    throw new Error('Backfill manifest has duplicate document IDs');
  }
  let state: State | null = null;
  async function load(): Promise<State> {
    if (state) return state;
    try {
      state = JSON.parse(await readFile(params.path, 'utf8')) as State;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      state = empty();
    }
    return state;
  }
  async function save(next: State): Promise<void> {
    await mkdir(dirname(params.path), { recursive: true });
    const temporary = `${params.path}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(next, null, 2), { flag: 'wx' });
    await rename(temporary, params.path);
    state = next;
  }
  return {
    async loadCheckpoint() { return (await load()).checkpoint; },
    async listDocuments(afterDocumentId, limit) {
      return documents.filter(row => afterDocumentId === null || row.id > afterDocumentId).slice(0, limit);
    },
    verifyEvidence: params.verifyEvidence,
    async recordAssessment(assessment, checkpoint) {
      const current = await load();
      await save({ checkpoint, assessments: {
        ...current.assessments, [assessment.document.id]: assessment,
      }, failures: current.failures });
    },
    async recordFailure(document, reason, checkpoint) {
      const current = await load();
      await save({ checkpoint, assessments: current.assessments, failures: {
        ...current.failures, [document.id]: { document, reason },
      } });
    },
  };
}
