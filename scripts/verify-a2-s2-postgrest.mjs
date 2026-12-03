// One-shot contract/concurrency proof against synthetic disposable PostgREST.
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';

const endpoint = process.env.A2_S2_POSTGREST_URL;
const secret = process.env.A2_S2_JWT_SECRET;
if (!endpoint || !secret) throw new Error('Disposable PostgREST URL and JWT secret required');
const enc = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = role => {
  const head = enc({ alg: 'HS256', typ: 'JWT' });
  const body = enc({ role, sub: 'a2530000-0000-4000-8000-000000000001',
    exp: Math.floor(Date.now() / 1000) + 3600 });
  const signed = `${head}.${body}`;
  return `${signed}.${createHmac('sha256', secret).update(signed).digest('base64url')}`;
};
const call = async (role, fn, payload) => {
  const response = await fetch(new URL(`/rpc/${fn}`, endpoint), {
    method: 'POST', headers: { authorization: `Bearer ${token(role)}`,
      'content-type': 'application/json' }, body: JSON.stringify(payload),
  });
  return { status: response.status, body: await response.json() };
};
const sha = value => createHash('sha256').update(value, 'utf8').digest('hex');
const org = 'a2530000-0000-4000-8000-000000000101';
const project = 'a2530000-0000-4000-8000-000000000201';
const document = 'a2530000-0000-4000-8000-000000000301';
const artifact1 = 'a2530000-0000-4000-8000-000000000401';
const artifact2 = 'a2530000-0000-4000-8000-000000000402';
const select = (artifact, version, key) => ({ p_document_id: document,
  p_source_artifact_id: artifact, p_expected_version: version,
  p_reason: 'Synthetic source selection', p_request_key: key });
const selected = await call('authenticated', 'select_spreadsheet_source', select(artifact1, 0, 'rest-select-one'));
assert.equal(selected.status, 200, JSON.stringify(selected.body));
const row = n => ({ id: `transaction:sheet:${n}`, evidence_ref: `sheet:sheet:row:${n}`,
  source_sheet_name: 'Sheet', source_row_number: n, raw_row: { A: `value ${n}` },
  invoice_number: `I-${n}`, extended_cost: n });
const batchText = [JSON.stringify([row(2)]), JSON.stringify([row(3)])];
const digests = batchText.map(sha);
const manifest = sha(digests.join('\n'));
const beginPayload = key => ({ p_organization_id: org, p_project_id: project,
  p_document_id: document, p_source_artifact_id: artifact1,
  p_source_authority_version: 1, p_expected_row_count: 2,
  p_expected_batch_count: 2, p_expected_manifest_sha256: manifest, p_request_key: key });
const foreign = await call('service_role', 'begin_spreadsheet_transaction_generation', {
  ...beginPayload('rest-foreign'), p_organization_id: 'a2530000-0000-4000-8000-000000000999',
});
assert.equal(foreign.body.code, '42501', JSON.stringify(foreign));
const begun = await Promise.all([
  call('service_role', 'begin_spreadsheet_transaction_generation', beginPayload('rest-gen-one')),
  call('service_role', 'begin_spreadsheet_transaction_generation', beginPayload('rest-gen-one')),
]);
assert.deepEqual(begun.map(x => x.status), [200, 200], JSON.stringify(begun));
assert.deepEqual(begun.map(x => x.body[0].replayed).sort(), [false, true]);
const generation = begun[0].body[0].generation_id;
assert.equal(generation, begun[1].body[0].generation_id);
const batch = index => ({ p_generation_id: generation, p_batch_index: index,
  p_rows_text: batchText[index], p_payload_sha256: digests[index] });
const firstBatch = await Promise.all([
  call('service_role', 'stage_spreadsheet_transaction_batch', batch(0)),
  call('service_role', 'stage_spreadsheet_transaction_batch', batch(0)),
]);
assert.deepEqual(firstBatch.map(x => x.status), [200, 200], JSON.stringify(firstBatch));
assert.deepEqual(firstBatch.map(x => x.body[0].replayed).sort(), [false, true]);
const incomplete = await call('service_role', 'complete_spreadsheet_transaction_generation',
  { p_generation_id: generation, p_expected_manifest_sha256: manifest });
assert.equal(incomplete.body.code, '55000', JSON.stringify(incomplete));
const pending = await call('service_role', 'read_spreadsheet_generation_publication',
  { p_organization_id: org, p_document_id: document });
assert.equal(pending.body[0].publication_state, 'pending');
assert.equal(pending.body[0].serving_eligible, false);
assert.equal((await call('service_role', 'stage_spreadsheet_transaction_batch', batch(1))).status, 200);
const completed = await Promise.all([
  call('service_role', 'complete_spreadsheet_transaction_generation',
    { p_generation_id: generation, p_expected_manifest_sha256: manifest }),
  call('service_role', 'complete_spreadsheet_transaction_generation',
    { p_generation_id: generation, p_expected_manifest_sha256: manifest }),
]);
assert.deepEqual(completed.map(x => x.status), [200, 200], JSON.stringify(completed));
assert.deepEqual(completed.map(x => x.body[0].replayed).sort(), [false, true]);
const noAutoContribution = await call('service_role', 'read_spreadsheet_generation_publication',
  { p_organization_id: org, p_document_id: document });
assert.equal(noAutoContribution.body[0].publication_state, 'complete');
assert.equal(noAutoContribution.body[0].serving_eligible, false);
assert.equal(noAutoContribution.body[0].contribution_state, null);
const included = await call('authenticated', 'decide_spreadsheet_contribution', {
  p_project_id: project, p_document_id: document, p_action: 'include',
  p_generation_id: generation, p_replacement_document_id: null,
  p_expected_version: 0, p_reason: 'Synthetic human inclusion', p_request_key: 'rest-include-one',
});
assert.equal(included.status, 200, JSON.stringify(included));
const unassessed = await call('service_role', 'read_spreadsheet_generation_publication',
  { p_organization_id: org, p_document_id: document });
assert.equal(unassessed.body[0].coverage_state, 'unassessed');
assert.equal(unassessed.body[0].serving_eligible, false);
const nextSource = await call('authenticated', 'select_spreadsheet_source',
  select(artifact2, 1, 'rest-select-two'));
assert.equal(nextSource.status, 200, JSON.stringify(nextSource));
const stale = await call('service_role', 'read_spreadsheet_generation_publication',
  { p_organization_id: org, p_document_id: document });
assert.equal(stale.body[0].publication_state, 'stale');
assert.equal(stale.body[0].serving_eligible, false);
const historicalReplay = await call('service_role', 'complete_spreadsheet_transaction_generation',
  { p_generation_id: generation, p_expected_manifest_sha256: manifest });
assert.equal(historicalReplay.body[0].replayed, true);
const staleNew = await call('service_role', 'begin_spreadsheet_transaction_generation',
  beginPayload('rest-stale-new'));
assert.equal(staleNew.body.code, '55000');
const failedBegin = await call('service_role', 'begin_spreadsheet_transaction_generation', {
  ...beginPayload('rest-gen-failed'), p_source_artifact_id: artifact2,
  p_source_authority_version: 2, p_expected_row_count: 0,
  p_expected_batch_count: 0, p_expected_manifest_sha256: sha(''),
});
assert.equal(failedBegin.status, 200, JSON.stringify(failedBegin));
const failedGeneration = failedBegin.body[0].generation_id;
const failed = await call('service_role', 'fail_spreadsheet_transaction_generation', {
  p_generation_id: failedGeneration, p_reason: 'Synthetic interrupted publication',
});
assert.equal(failed.status, 200, JSON.stringify(failed));
const failedReplay = await call('service_role', 'fail_spreadsheet_transaction_generation', {
  p_generation_id: failedGeneration, p_reason: 'Synthetic interrupted publication',
});
assert.equal(failedReplay.body[0].replayed, true);
const changedFailure = await call('service_role', 'fail_spreadsheet_transaction_generation', {
  p_generation_id: failedGeneration, p_reason: 'Changed failure reason',
});
assert.equal(changedFailure.body.code, '23505');
const wrongRole = await call('authenticated', 'begin_spreadsheet_transaction_generation',
  beginPayload('rest-unauthorized'));
assert.equal(wrongRole.body.code, '42501');
console.log(JSON.stringify({ begin: begun.map(x => x.body[0].replayed),
  foreign: foreign.body.code, stage: firstBatch.map(x => x.body[0].replayed), incomplete: incomplete.body.code,
  complete: completed.map(x => x.body[0].replayed), pending: pending.body[0].publication_state,
  unassessed: unassessed.body[0].coverage_state, stale: stale.body[0].publication_state,
  staleNew: staleNew.body.code, failed: failed.body[0].replayed,
  changedFailure: changedFailure.body.code, wrongRole: wrongRole.body.code }));
