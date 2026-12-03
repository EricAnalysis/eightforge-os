import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { hashCanonical } from '@/lib/extraction/domain/hash';
import { classifyOperatorIntent, planProjectContext, questionConcernsTransactions } from '@/lib/projectIntelligence/contextPlan';

import { QUALIFICATION_CASES } from '@/scripts/evaluation/operator-guidance/corpus';
import { materializeCase } from '@/scripts/evaluation/operator-guidance/harness';

/**
 * A qualification result only describes `main` while `main` still sends what was
 * frozen. This compares every request and floor with the sealed freezes, byte for
 * byte: v1 (voided, but where these bytes were first fixed) and its successor v2.
 */

type FrozenRequest = { caseId: string; bodySha256: string; floorDigest: string; contextTransmittedDigest: string };
type Freeze = { requests: FrozenRequest[]; freezeSha256: string } & Record<string, unknown>;
type RequestDigests = { bodySha256: string; floorDigest: string; contextTransmittedDigest: string };
type AuthorityCorrection = {
  contract: string;
  sealedFreezesUnchanged: Array<{ path: string; freezeSha256: string }>;
  cases: Array<{ caseId: string; sealed: RequestDigests; corrected: RequestDigests }>;
};

const frozen = JSON.parse(readFileSync('scripts/evaluation/artifacts/operator-guidance-v1/freeze.json', 'utf8')) as Freeze;
const frozenV2 = JSON.parse(readFileSync('scripts/evaluation/artifacts/operator-guidance-v2/freeze.json', 'utf8')) as Freeze;
/**
 * V1 authority closure: the sealed freezes recorded requests built on two
 * authority defects: a reference-only price sheet presented as governing
 * (correction 1, flagged-04, A-04/A-03) and legacy transaction coverage
 * counted while canonical assembly was blocked (correction 2, the
 * ticket_conflict cases, T-01). The freezes are historical evidence and are
 * never regenerated. Each correction record is a separately versioned
 * regression bound to the sealed digests: a listed case must still match its
 * sealed entry there, and main must send the corrected bytes. Any other drift,
 * in any case, still fails.
 */
const corrections = [1, 2].map((version) => JSON.parse(readFileSync(
  `scripts/evaluation/artifacts/operator-guidance-authority-correction-${version}/correction.json`, 'utf8',
)) as AuthorityCorrection);
const correction = corrections[0]!;
const correctedByCaseId = new Map(corrections.flatMap((record) => record.cases.map((entry) => [entry.caseId, entry] as const)));
if (correctedByCaseId.size !== corrections.reduce((total, record) => total + record.cases.length, 0)) {
  throw new Error('a case appears in more than one authority correction record');
}
for (const record of corrections) {
  if (JSON.stringify(record.sealedFreezesUnchanged) !== JSON.stringify(correction.sealedFreezesUnchanged)) {
    throw new Error(`${record.contract} names different sealed freezes`);
  }
}

function digestsOf(built: Awaited<ReturnType<typeof materializeCase>>): RequestDigests {
  return {
    bodySha256: createHash('sha256').update(JSON.stringify(built.request)).digest('hex'),
    floorDigest: hashCanonical(built.floor),
    contextTransmittedDigest: built.approvedContext.transmittedDigest,
  };
}

/** Every object in the request that carries an authority status or a governing family decision. */
function governingClaims(request: unknown): { referenceOnlyGoverning: string[]; governingIds: string[]; referenceOnlyIds: string[] } {
  const referenceOnlyIds: string[] = [];
  const referenceOnlyGoverning: string[] = [];
  const governingIds: string[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (record.authorityStatus === 'reference_only' && typeof record.id === 'string') {
      referenceOnlyIds.push(record.id);
      if (record.isGoverning === true) referenceOnlyGoverning.push(record.id);
    }
    if (typeof record.governingDocumentId === 'string') governingIds.push(record.governingDocumentId);
    Object.values(record).forEach(visit);
  };
  visit(typeof request === 'string' ? JSON.parse(request) : request);
  return { referenceOnlyGoverning, governingIds, referenceOnlyIds };
}

describe('main still sends what the qualification froze', () => {
  it('v2 froze exactly what v1 froze', () => {
    expect(frozenV2.requests).toEqual(frozen.requests);
  });

  it('the sealed freezes are unchanged (content digests verified, never regenerated)', () => {
    for (const [freeze, sealed] of [[frozen, correction.sealedFreezesUnchanged[0]!], [frozenV2, correction.sealedFreezesUnchanged[1]!]] as const) {
      const { freezeSha256, ...content } = freeze;
      expect(hashCanonical(content)).toBe(freezeSha256);
      expect(freezeSha256).toBe(sealed.freezeSha256);
    }
  });

  it('covers every frozen case', () => {
    expect(frozen.requests.map((entry) => entry.caseId).sort()).toEqual(QUALIFICATION_CASES.map((item) => item.caseId).sort());
    expect(frozen.requests).toHaveLength(24);
  });

  it.each(QUALIFICATION_CASES.map((item) => [item.caseId, item] as const))('%s', async (caseId, item) => {
    const expected = frozen.requests.find((entry) => entry.caseId === caseId)!;
    const built = await materializeCase(item);
    const corrected = correctedByCaseId.get(caseId);
    if (!corrected) {
      expect(digestsOf(built)).toEqual({
        bodySha256: expected.bodySha256, floorDigest: expected.floorDigest, contextTransmittedDigest: expected.contextTransmittedDigest,
      });
      return;
    }
    // Authority correction 1: bound to the sealed entry, then the corrected bytes.
    expect(corrected.sealed).toEqual({
      bodySha256: expected.bodySha256, floorDigest: expected.floorDigest, contextTransmittedDigest: expected.contextTransmittedDigest,
    });
    expect(digestsOf(built)).toEqual(corrected.corrected);
  });

  it.each(QUALIFICATION_CASES.map((item) => [item.caseId, item] as const))(
    'authority corrections: %s never presents a reference-only document as governing',
    async (_caseId, item) => {
      const claims = governingClaims((await materializeCase(item)).request);
      expect(claims.referenceOnlyGoverning).toEqual([]);
      for (const id of claims.referenceOnlyIds) expect(claims.governingIds).not.toContain(id);
    },
  );

  it.each(QUALIFICATION_CASES.map((item) => [item.question] as const))('never plans ticket data for %s', (question) => {
    expect(questionConcernsTransactions(question)).toBe(false);
    const classified = classifyOperatorIntent(question, { hasFocusFinding: true })!;
    expect(planProjectContext(classified.intent, { question }).sections).not.toContain('transaction_context');
  });
});
