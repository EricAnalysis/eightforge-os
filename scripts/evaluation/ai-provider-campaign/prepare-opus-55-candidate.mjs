/** Write-once, zero-call Opus 5.5 candidate from the frozen Sonnet 5.5 gates. */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const [sourceRoot, outputRoot] = process.argv.slice(2);
if (!sourceRoot || !outputRoot || !path.isAbsolute(sourceRoot) || !path.isAbsolute(outputRoot)) {
  throw new Error('usage: prepare-opus-55-candidate <absolute-sonnet-root> <absolute-new-output-root>');
}
if (execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()) {
  throw new Error('candidate_commit_requires_clean_worktree');
}
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const source = (name) => readFileSync(path.join(sourceRoot, name));
const parse = (name) => JSON.parse(source(name).toString('utf8'));
const write = (name, value) => {
  const bytes = `${JSON.stringify(value, null, 2)}\n`;
  writeFileSync(path.join(outputRoot, name), bytes, { flag: 'wx' });
  return sha(bytes);
};
const model = 'claude-opus-5-5';
const price = { inputUsdPerMtok: 4, outputUsdPerMtok: 20 };
const gates = [
  ['gate1-provider-smoke.manifest.json', 0.01, 45_000],
  ['gate2-capability-smoke.manifest.json', 0.08, 90_000],
  ['gate3-investigator.manifest.json', 0.28, 180_000],
];
mkdirSync(outputRoot, { recursive: false });
let reserved = 0;
const identities = gates.map(([name, ceilingUsd, timeoutMs]) => {
  const original = parse(name);
  const cases = original.cases.map((item) => {
    if (item.model !== 'claude-sonnet-5-5' || item.body.model !== item.model) {
      throw new Error(`unexpected_source_model:${item.id}`);
    }
    const body = { ...item.body, model };
    // Opus 5.5 uses adaptive thinking by default; the Sonnet-only
    // between_tools setting is not part of its documented request contract.
    delete body.thinking;
    const requestSha256 = sha(JSON.stringify(body));
    return { ...item, model, timeoutMs, body, requestSha256,
      maxInputTokens: Math.max(item.maxInputTokens, Buffer.byteLength(JSON.stringify(body), 'utf8')) };
  });
  const manifest = { ...original, ceilingUsd, prices: { [model]: price }, cases };
  const maximumReservedUsd = cases.reduce((sum, item) => sum
    + (item.maxInputTokens * price.inputUsdPerMtok
      + item.maxOutputTokens * price.outputUsdPerMtok) / 1_000_000, 0);
  if (maximumReservedUsd > ceilingUsd) throw new Error(`gate_budget_exceeded:${name}`);
  reserved += maximumReservedUsd;
  return { name, sourceSha256: sha(source(name)), manifestSha256: write(name, manifest),
    calls: cases.length, maximumReservedUsd };
});
if (reserved > 0.36) throw new Error('aggregate_budget_exceeded');
const originalGrading = parse('gate3-investigator.grading.json');
const gate3 = parse('gate3-investigator.manifest.json');
const newGate3 = JSON.parse(readFileSync(path.join(outputRoot, 'gate3-investigator.manifest.json'), 'utf8'));
const expectedIds = ['inv-04-missing-evidence-nte', 'inv-07-unsupported-citation',
  'inv-02-incorrect-contractor'];
if (originalGrading.expectations.length !== 3
  || JSON.stringify(gate3.cases.map((item) => item.id)) !== JSON.stringify(expectedIds)) {
  throw new Error('unexpected_investigator_cohort');
}
const grading = { ...originalGrading, cohort: 'opus-55-investigator-candidate-2026-12-03',
  manifestSha256: identities[2].manifestSha256, model,
  note: 'Candidate only. Independent source-backed expectations are unchanged; no provider call or grade has occurred.',
  expectations: originalGrading.expectations.map((entry) => {
    const next = newGate3.cases.find((item) => item.id === entry.caseId);
    if (!next) throw new Error(`grading_case_missing:${entry.caseId}`);
    return { ...entry, requestSha256: next.requestSha256 };
  }) };
const gradingSha256 = write('gate3-investigator.grading.json', grading);
write('candidate-identity.json', { candidateCommit: commit, candidateTree: tree,
  sourceRoot, model, price, gates: identities, gradingSha256,
  providerRequestDifference: 'Omitted Sonnet between_tools thinking setting; Opus default adaptive thinking applies.',
  retryPolicy: 'zero SDK retries, one attempt per case',
  stopConditions: ['preflight_failure', 'provider_error', 'missing_usage', 'returned_model_mismatch',
    'budget_exhausted', 'failed_gate_verdict'],
  maximumCalls: 6, aggregateCeilingUsd: 0.36, maximumReservedUsd: reserved,
  status: 'zero_call_candidate_pending_explicit_paid_authorization' });
console.log(JSON.stringify({ candidateCommit: commit, candidateTree: tree,
  maximumCalls: 6, maximumReservedUsd: reserved, gates: identities, providerCalls: 0 }));
