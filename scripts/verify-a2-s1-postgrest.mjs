// Disposable A2-S1 PostgREST boundary proof. Requires the synthetic rows from
// verify-a2-s1-spreadsheet-authority.sql's setup section in a throwaway DB.
import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';

const url = process.env.A2_S1_POSTGREST_URL;
const secret = process.env.A2_S1_JWT_SECRET;
if (!url || !secret) throw new Error('Disposable PostgREST URL and JWT secret required');
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function token(role, sub) {
  const value = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ role, sub, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${value}.${createHmac('sha256', secret).update(value).digest('base64url')}`;
}
async function request(path, role, body, sub = 'a2510000-0000-4000-8000-000000000001') {
  const response = await fetch(new URL(path, url), {
    method: 'POST',
    headers: { authorization: `Bearer ${token(role, sub)}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
const doc = 'a2510000-0000-4000-8000-000000000301';
const artifact = 'a2510000-0000-4000-8000-000000000401';
const input = { p_document_id: doc, p_source_artifact_id: artifact,
  p_expected_version: 0, p_reason: 'PostgREST selection', p_request_key: 'rest-s1' };
const initial = await request('/rpc/select_spreadsheet_source', 'authenticated', input);
assert.equal(initial.status, 200, JSON.stringify(initial));
assert.equal(initial.body[0].authority_version, 1);
assert.equal(initial.body[0].replayed, false);
const replay = await request('/rpc/select_spreadsheet_source', 'authenticated', input);
assert.equal(replay.body[0].replayed, true);
const changed = await request('/rpc/select_spreadsheet_source', 'authenticated', { ...input, p_reason: 'Changed' });
assert.equal(changed.body.code, '23505');
const stale = await request('/rpc/select_spreadsheet_source', 'authenticated', { ...input, p_request_key: 'rest-s2' });
assert.equal(stale.body.code, '55000');
const foreign = await request('/rpc/select_spreadsheet_source', 'authenticated',
  { ...input, p_source_artifact_id: 'a2510000-0000-4000-8000-000000000404', p_expected_version: 1, p_request_key: 'rest-s3' });
assert.equal(foreign.body.code, '42501');
const anonymous = await request('/rpc/select_spreadsheet_source', 'anon', input);
assert.equal(anonymous.body.code, '42501');
const direct = await request('/spreadsheet_source_authority', 'authenticated',
  { document_id: doc, organization_id: 'a2510000-0000-4000-8000-000000000101' });
assert.notEqual(direct.status, 201);
const incomplete = await request('/rpc/decide_spreadsheet_contribution', 'authenticated', {
  p_project_id: 'a2510000-0000-4000-8000-000000000201', p_document_id: doc,
  p_action: 'include', p_generation_id: 'a2510000-0000-4000-8000-000000000503',
  p_replacement_document_id: null, p_expected_version: 0,
  p_reason: 'Incomplete must fail', p_request_key: 'rest-c1',
});
assert.equal(incomplete.body.code, '55000');
console.log(JSON.stringify({ initial: initial.status, replay: replay.status,
  changed: changed.body.code, stale: stale.body.code, foreign: foreign.body.code,
  anonymous: anonymous.body.code, direct: direct.status,
  incomplete: incomplete.body.code }));
