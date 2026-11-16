import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { compareFrozenCohort } from '@/scripts/gate3-compare-validator-shadow';

describe('offline Gate 3 shadow cohort', () => {
  it('compares two independently frozen runs and refuses drift', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gate3-shadow-'));
    const snapshot = { projectId: 'golden', inputDigest: 'source-digest', generationIds: ['generation-1'],
      normalizedInputs: [], materialFindings: [], quantities: [], rates: [], operatorDecisionIds: ['decision-1'] };
    const manifest = [{ label: 'Golden Project', legacy: 'legacy.json', a2: 'a2.json',
      repeatLegacy: 'legacy-repeat.json', repeatA2: 'a2-repeat.json' }];
    try {
      for (const file of ['legacy.json', 'a2.json', 'legacy-repeat.json', 'a2-repeat.json']) {
        await writeFile(join(directory, file), JSON.stringify(snapshot));
      }
      await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
      expect(await compareFrozenCohort(join(directory, 'manifest.json'))).toEqual([
        expect.objectContaining({ label: 'Golden Project', differences: [] }),
      ]);
      await writeFile(join(directory, 'a2-repeat.json'), JSON.stringify({ ...snapshot,
        rates: [{ key: 'rate-1', value: 1, sourceEvidence: [] }] }));
      await expect(compareFrozenCohort(join(directory, 'manifest.json'))).rejects.toThrow('not repeatable');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
