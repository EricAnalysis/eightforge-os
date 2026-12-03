/** A read-only comparison over already frozen inputs. It never calls a database writer. */
export type ShadowRecord = Readonly<{
  key: string;
  value: unknown;
  sourceEvidence: readonly string[];
}>;
export type ShadowSnapshot = Readonly<{
  projectId: string;
  inputDigest: string;
  generationIds: readonly string[];
  normalizedInputs: readonly ShadowRecord[];
  materialFindings: readonly ShadowRecord[];
  quantities: readonly ShadowRecord[];
  rates: readonly ShadowRecord[];
  operatorDecisionIds: readonly string[];
}>;
export type ShadowDifference = Readonly<{
  boundary: 'normalized_inputs' | 'material_findings' | 'quantities' | 'rates';
  key: string;
  kind: 'missing' | 'additional' | 'changed' | 'duplicate';
  legacyValue: unknown;
  a2Value: unknown;
  sourceEvidence: readonly string[];
  classification: 'expected' | 'unexplained' | 'requires_review';
}>;
export type ShadowComparison = Readonly<{
  projectId: string;
  inputDigest: string;
  generationIds: readonly string[];
  differences: readonly ShadowDifference[];
}>;

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const fields = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right, 'en-US'));
    return `{${fields.map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

export function compareA1A2ValidatorSnapshots(
  legacy: ShadowSnapshot,
  a2: ShadowSnapshot,
): ShadowComparison {
  if (legacy.projectId !== a2.projectId || legacy.inputDigest !== a2.inputDigest
      || stable([...legacy.operatorDecisionIds].sort()) !== stable([...a2.operatorDecisionIds].sort())) {
    throw new Error('Shadow comparison requires identical frozen project inputs and operator decisions');
  }
  if (a2.generationIds.length === 0 || new Set(a2.generationIds).size !== a2.generationIds.length) {
    throw new Error('A2 shadow generation identity is incomplete');
  }
  const differences: ShadowDifference[] = [];
  const boundaries = [
    ['normalized_inputs', 'normalizedInputs'],
    ['material_findings', 'materialFindings'],
    ['quantities', 'quantities'],
    ['rates', 'rates'],
  ] as const;
  for (const [boundary, field] of boundaries) {
    const oldRows = new Map<string, ShadowRecord>();
    const newRows = new Map<string, ShadowRecord>();
    for (const [rows, target] of [[legacy[field], oldRows], [a2[field], newRows]] as const) {
      for (const row of rows) {
        if (!row.key) throw new Error(`Shadow ${boundary} contains an empty key`);
        if (target.has(row.key)) {
          differences.push({ boundary, key: row.key, kind: 'duplicate',
            legacyValue: null, a2Value: null, sourceEvidence: row.sourceEvidence,
            classification: 'requires_review' });
        } else target.set(row.key, row);
      }
    }
    const keys = [...new Set([...oldRows.keys(), ...newRows.keys()])].sort();
    for (const key of keys) {
      const before = oldRows.get(key);
      const after = newRows.get(key);
      if (before && after && stable(before.value) === stable(after.value)) continue;
      const evidence = [...new Set([...(before?.sourceEvidence ?? []), ...(after?.sourceEvidence ?? [])])].sort();
      differences.push({ boundary, key,
        kind: !before ? 'additional' : !after ? 'missing' : 'changed',
        legacyValue: before?.value ?? null, a2Value: after?.value ?? null,
        sourceEvidence: evidence,
        classification: evidence.length ? 'requires_review' : 'unexplained' });
    }
  }
  differences.sort((a, b) => `${a.boundary}:${a.key}:${a.kind}`.localeCompare(`${b.boundary}:${b.key}:${b.kind}`, 'en-US'));
  return { projectId: legacy.projectId, inputDigest: legacy.inputDigest,
    generationIds: [...a2.generationIds].sort(), differences };
}
