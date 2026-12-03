/**
 * Prints one qualification case's built request, floor digest and transmitted
 * context digest. Read-only diagnostic for reviewing an authority correction to
 * a sealed freeze (no provider call, no writes).
 *
 *   npx vite-node --config vitest.config.ts scripts/evaluation/operator-guidance/dumpCaseRequest.ts flagged-04
 */
import { createHash } from 'node:crypto';

import { hashCanonical } from '@/lib/extraction/domain/hash';

import { QUALIFICATION_CASES } from './corpus';
import { materializeCase } from './harness';

const caseId = process.argv[2];
const item = QUALIFICATION_CASES.find((candidate) => candidate.caseId === caseId);
if (!item) {
  console.error(`unknown case ${caseId ?? '(none)'}`);
  process.exit(2);
}
const built = await materializeCase(item);
console.log(JSON.stringify({
  caseId,
  bodySha256: createHash('sha256').update(JSON.stringify(built.request)).digest('hex'),
  floorDigest: hashCanonical(built.floor),
  contextTransmittedDigest: built.approvedContext.transmittedDigest,
  request: built.request,
}, null, 2));
