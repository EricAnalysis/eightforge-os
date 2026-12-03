// Run once against a fresh, synthetic disposable A2-S1 PostgREST database.
import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';

const url = process.env.A2_S1_POSTGREST_URL;
const secret = process.env.A2_S1_JWT_SECRET;
if (!url || !secret) throw new Error('Disposable PostgREST URL and JWT secret required');
const encode = x => Buffer.from(JSON.stringify(x)).toString('base64url');
const head = encode({ alg: 'HS256', typ: 'JWT' });
const body = encode({ role: 'authenticated', sub: 'a2510000-0000-4000-8000-000000000001',
  exp: Math.floor(Date.now() / 1000) + 3600 });
const signed = `${head}.${body}`;
const jwt = `${signed}.${createHmac('sha256', secret).update(signed).digest('base64url')}`;
const call = async (fn, payload) => {
  const response = await fetch(new URL(`/rpc/${fn}`, url), {
    method: 'POST', headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: await response.json() };
};
const project = 'a2510000-0000-4000-8000-000000000201';
const jan = 'a2510000-0000-4000-8000-000000000301';
const janfeb = 'a2510000-0000-4000-8000-000000000302';
const oldArtifact = 'a2510000-0000-4000-8000-000000000402';
const newArtifact = 'a2510000-0000-4000-8000-000000000403';
const source = (artifact, version, key) => ({ p_document_id: janfeb,
  p_source_artifact_id: artifact, p_expected_version: version,
  p_reason: 'Concurrent source decision', p_request_key: key });
const sameSource = await Promise.all([
  call('select_spreadsheet_source', source(oldArtifact, 0, 'race-same')),
  call('select_spreadsheet_source', source(oldArtifact, 0, 'race-same')),
]);
assert.deepEqual(sameSource.map(x => x.status), [200, 200]);
assert.deepEqual(sameSource.map(x => x.body[0].replayed).sort(), [false, true]);
const conflictSource = await Promise.all([
  call('select_spreadsheet_source', source(newArtifact, 1, 'race-new')),
  call('select_spreadsheet_source', source(oldArtifact, 1, 'race-old')),
]);
assert.equal(conflictSource.filter(x => x.status === 200).length, 1);
assert.equal(conflictSource.filter(x => x.body?.code === '55000').length, 1);
const contribution = (document, action, generation, version, key) => ({
  p_project_id: project, p_document_id: document, p_action: action,
  p_generation_id: generation, p_replacement_document_id: null,
  p_expected_version: version, p_reason: 'Concurrent contribution decision',
  p_request_key: key,
});
const sameContribution = await Promise.all([
  call('decide_spreadsheet_contribution', contribution(jan, 'include',
    'a2510000-0000-4000-8000-000000000501', 0, 'race-c-same')),
  call('decide_spreadsheet_contribution', contribution(jan, 'include',
    'a2510000-0000-4000-8000-000000000501', 0, 'race-c-same')),
]);
assert.deepEqual(sameContribution.map(x => x.status), [200, 200]);
assert.deepEqual(sameContribution.map(x => x.body[0].replayed).sort(), [false, true]);
const conflictContribution = await Promise.all([
  call('decide_spreadsheet_contribution', contribution(jan, 'exclude', null, 1, 'race-c-exclude')),
  call('decide_spreadsheet_contribution', contribution(janfeb, 'include',
    'a2510000-0000-4000-8000-000000000502', 1, 'race-c-include')),
]);
assert.equal(conflictContribution.filter(x => x.status === 200).length, 1);
assert.equal(conflictContribution.filter(x => x.body?.code === '55000').length, 1);
console.log(JSON.stringify({ sourceIdentical: sameSource.map(x => x.body[0].replayed),
  sourceConflict: conflictSource.map(x => x.body?.code ?? 'accepted'),
  contributionIdentical: sameContribution.map(x => x.body[0].replayed),
  contributionConflict: conflictContribution.map(x => x.body?.code ?? 'accepted') }));
