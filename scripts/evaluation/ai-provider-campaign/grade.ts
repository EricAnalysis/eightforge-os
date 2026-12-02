/**
 * Offline grader CLI for a frozen Extraction Investigator cohort.
 *
 *   vite-node --config vitest.config.ts scripts/evaluation/ai-provider-campaign/grade.ts \
 *     -- grade <manifest.json> <responses-dir> [grading-contract.json]
 *
 * It reads the frozen manifest, the grading contract and the saved per-call
 * response records, and prints a deterministic grade. No Anthropic API, no
 * network, no database, no Docker and no server. The raw response files are
 * read, never modified; the report is written next to them.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { gradeCampaign, type GradingContract, type SavedRecord } from '@/lib/evaluation/aiProviderCampaign/grader';
import type { FrozenManifest } from '@/lib/evaluation/aiProviderCampaign/runner';

const [mode, manifestArg, responsesArg, contractArg] = process.argv.slice(2).filter((arg) => arg !== '--');
if (mode !== 'grade' || !manifestArg || !responsesArg) {
  throw new Error('usage: grade <manifest.json> <responses-dir> [grading-contract.json]');
}

const manifestPath = path.resolve(manifestArg);
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as FrozenManifest;
const manifestSha256 = createHash('sha256').update(readFileSync(manifestPath)).digest('hex');

const contractPath = contractArg
  ? path.resolve(contractArg)
  : path.join(path.dirname(manifestPath), 'independent-cohort-v1.grading.json');
const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as GradingContract;

const responsesDir = path.resolve(responsesArg);
const records: SavedRecord[] = readdirSync(responsesDir)
  .filter((name) => /^\d{4}\.json$/u.test(name))
  .map((name) => JSON.parse(readFileSync(path.join(responsesDir, name), 'utf8')) as SavedRecord);

const grade = gradeCampaign({ manifest, manifestSha256, contract, records });
const reportPath = path.join(responsesDir, 'grading-report.json');
writeFileSync(reportPath, `${JSON.stringify(grade, null, 2)}\n`, { flag: 'w' });
console.log(JSON.stringify(grade.status === 'graded'
  ? { status: grade.status, overall: grade.overall, passed: grade.passed, failed: grade.failed,
    manifestSha256: grade.manifestSha256, report: reportPath }
  : grade));
if (grade.status !== 'graded' || grade.overall !== 'pass') process.exitCode = 1;
