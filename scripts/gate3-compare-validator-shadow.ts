/** Offline, read-only Gate 3 Validator comparison over frozen JSON captures. */
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { compareA1A2ValidatorSnapshots, type ShadowSnapshot } from '@/lib/validator/a1a2ShadowComparison';

type CohortEntry = Readonly<{
  label: string;
  legacy: string;
  a2: string;
  repeatLegacy: string;
  repeatA2: string;
}>;

async function readSnapshot(base: string, path: string): Promise<ShadowSnapshot> {
  const value: unknown = JSON.parse(await readFile(resolve(base, path), 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid snapshot: ${path}`);
  const row = value as Record<string, unknown>;
  if (typeof row.projectId !== 'string' || typeof row.inputDigest !== 'string'
      || !Array.isArray(row.generationIds) || !Array.isArray(row.operatorDecisionIds)) {
    throw new Error(`Invalid frozen snapshot identity: ${path}`);
  }
  for (const field of ['normalizedInputs', 'materialFindings', 'quantities', 'rates']) {
    if (!Array.isArray(row[field])) throw new Error(`Missing ${field}: ${path}`);
  }
  return row as ShadowSnapshot;
}

export async function compareFrozenCohort(manifestPath: string) {
  const manifest: unknown = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!Array.isArray(manifest) || manifest.length === 0) throw new Error('Cohort manifest must be a nonempty array');
  const base = dirname(resolve(manifestPath));
  const results = [];
  for (const entry of manifest as CohortEntry[]) {
    if (!entry.label || !entry.legacy || !entry.a2 || !entry.repeatLegacy || !entry.repeatA2) {
      throw new Error('Each cohort entry requires four frozen captures');
    }
    const [legacy, a2, repeatLegacy, repeatA2] = await Promise.all([
      readSnapshot(base, entry.legacy), readSnapshot(base, entry.a2),
      readSnapshot(base, entry.repeatLegacy), readSnapshot(base, entry.repeatA2),
    ]);
    const first = compareA1A2ValidatorSnapshots(legacy, a2);
    const second = compareA1A2ValidatorSnapshots(repeatLegacy, repeatA2);
    if (JSON.stringify(first) !== JSON.stringify(second)) {
      throw new Error(`Shadow comparison is not repeatable for ${entry.label}`);
    }
    results.push({ label: entry.label, ...first });
  }
  return results;
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/gate3-compare-validator-shadow.ts')) {
  const manifest = process.argv[2];
  if (!manifest) throw new Error('Usage: npx tsx scripts/gate3-compare-validator-shadow.ts <manifest.json>');
  void compareFrozenCohort(manifest).then(result => {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }).catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
