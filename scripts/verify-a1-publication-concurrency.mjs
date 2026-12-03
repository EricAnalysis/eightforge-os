import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// This harness intentionally knows only the dedicated disposable container.
const container = 'a1-authority-db';
const database = process.env.A1_PSQL_DATABASE ?? 'postgres';
if (process.env.A1_DISPOSABLE_DB !== '1'
  || !/^(postgres|a1_full_replay[0-9]*|a1_cumulative)$/.test(database)) {
  throw new Error('A1_DISPOSABLE_DB=1 is required for the disposable concurrency harness.');
}

function sql(statement) {
  return new Promise((resolve, reject) => {
    const child = execFile('docker', [
      'exec', '-i', container, 'psql', '-X', '-A', '-t', '-q',
      '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose',
      '-U', 'postgres', '-d', database,
    ], { timeout: 30000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message));
      else resolve(stdout.trim());
    });
    child.stdin.end(statement);
  });
}

async function row(statement) {
  const output = await sql(`SET request.jwt.claim.role='service_role';\nSELECT row_to_json(x) FROM (${statement}) x;`);
  const last = output.split(/\r?\n/).filter(Boolean).at(-1);
  if (!last) throw new Error('Expected one database row');
  return JSON.parse(last);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function reserve(doc, org, operation, data, target = null, base = null) {
  return row(`SELECT * FROM public.reserve_blob_extraction_publication(
    '${doc}'::uuid, '${org}'::uuid, '${operation}', '${JSON.stringify(data)}'::jsonb,
    ${target ? `'${target}'::uuid` : 'NULL::uuid'},
    ${base ? `'${JSON.stringify(base)}'::jsonb` : 'NULL::jsonb'})`);
}

async function publish(reservation, ids, preferred) {
  return row(`SELECT * FROM public.publish_blob_extraction_reservation(
    '${reservation.reservation_id}'::uuid, ${reservation.authority_version}::bigint,
    ARRAY[${ids.map(id => `'${id}'::uuid`).join(',')}]::uuid[], '${preferred}'::uuid)`);
}

async function assertOneWinner(promises, label) {
  const outcomes = await Promise.allSettled(promises);
  const winners = outcomes.filter(item => item.status === 'fulfilled');
  const failures = outcomes.filter(item => item.status === 'rejected');
  assert(winners.length === 1 && failures.length === 1, `${label}: expected one commit and one rejection`);
  assert(/ERROR:\s+55000: stale blob authority version/.test(String(failures[0].reason)),
    `${label}: losing transaction did not fail with SQLSTATE 55000 on authority version`);
  return winners[0].value;
}

async function waitForSleep(applicationName) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const state = await row(`SELECT EXISTS (
      SELECT 1 FROM pg_stat_activity
      WHERE application_name='${applicationName}' AND wait_event='PgSleep'
    ) AS sleeping`);
    if (state.sleeping) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`${applicationName} did not reach its held transaction point`);
}

const org = randomUUID();
const doc = randomUUID();
const failedDoc = randomUUID();
const visibilityDoc = randomUUID();
const deletionDoc = randomUUID();
const backfillDoc = randomUUID();
const concurrentBackfillDoc = randomUUID();
const original = { extraction: { text_preview: 'source A' } };
let cleanupNeeded = false;
try {
  const version = await sql('SHOW server_version_num;');
  assert(Number(version) >= 170000 && Number(version) < 180000, 'PostgreSQL 17 required');
  await sql(`INSERT INTO public.organizations(id,name) VALUES ('${org}','A1 concurrency');
    INSERT INTO public.documents(id,organization_id,name,storage_path)
    VALUES ('${doc}','${org}','A1 concurrent document','a1/concurrent'),
           ('${failedDoc}','${org}','A1 failed publication','a1/failed'),
           ('${visibilityDoc}','${org}','A1 visibility','a1/visibility'),
           ('${deletionDoc}','${org}','A1 deletion','a1/deletion'),
           ('${backfillDoc}','${org}','A1 backfill race','a1/backfill'),
           ('${concurrentBackfillDoc}','${org}','A1 concurrent backfill','a1/backfill-concurrent');`);
  cleanupNeeded = true;

  const failedReserve = await reserve(failedDoc, org, 'insert', original);
  let rejected = false;
  try {
    await publish(failedReserve, [], failedReserve.candidate_id);
  } catch (error) {
    rejected = /ERROR:\s+55000: incomplete or invalid blob candidate selection/.test(String(error));
  }
  assert(rejected, 'failed first publication did not reject incomplete candidates');
  const unpublished = await row(`SELECT
    (SELECT count(*)::int FROM public.document_extraction_authority
     WHERE document_id='${failedDoc}') AS authority_rows,
    (SELECT count(*)::int FROM public.document_extractions
     WHERE document_id='${failedDoc}' AND field_key IS NULL) AS blobs`);
  assert(unpublished.authority_rows === 0 && unpublished.blobs === 0,
    'failed first publication left partial authority or blob state');

  // An abandoned reservation is temporary state only; a subsequent reserve
  // for the document removes it after expiry without publishing authority.
  await sql(`UPDATE extraction_authority_private.reservations
    SET expires_at=clock_timestamp()-interval '1 second'
    WHERE id='${failedReserve.reservation_id}';`);
  const replacement = await reserve(failedDoc, org, 'insert', original);
  const abandoned = await row(`SELECT count(*)::int AS stale FROM extraction_authority_private.reservations
    WHERE id='${failedReserve.reservation_id}'`);
  assert(abandoned.stale === 0 && replacement.reservation_id !== failedReserve.reservation_id,
    'expired reservation was not removed by next reserve');

  const first = await reserve(doc, org, 'insert', original);
  const second = await reserve(doc, org, 'insert', { extraction: { text_preview: 'source B' } });
  assert(first.authority_version === second.authority_version, 'insert reservations did not share a version');
  const insertWinner = await assertOneWinner([
    publish(first, [first.candidate_id], first.candidate_id),
    publish(second, [second.candidate_id], second.candidate_id),
  ], 'concurrent inserts');
  const countAfterInsert = await row(`SELECT count(*)::int AS blobs,
    max(a.authority_version)::text AS authority_version,
    max(a.preferred_extraction_id::text) AS preferred_id
    FROM public.document_extractions e JOIN public.document_extraction_authority a
      ON a.document_id=e.document_id
    WHERE e.document_id='${doc}' AND e.field_key IS NULL`);
  assert(countAfterInsert.blobs === 1 && countAfterInsert.authority_version === '1',
    'concurrent inserts created duplicate or partial state');
  const winnerId = insertWinner.extraction_id;
  const winnerBase = winnerId === first.candidate_id
    ? original : { extraction: { text_preview: 'source B' } };

  const update1 = await reserve(doc, org, 'update', { extraction: { text_preview: 'updated 1' } }, winnerId, winnerBase);
  const update2 = await reserve(doc, org, 'update', { extraction: { text_preview: 'updated 2' } }, winnerId, winnerBase);
  const updateWinner = await assertOneWinner([
    publish(update1, [winnerId], winnerId),
    publish(update2, [winnerId], winnerId),
  ], 'concurrent JSON updates');
  assert(updateWinner.authority_version === 2, 'concurrent JSON updates did not increment once');
  const current = await row(`SELECT data FROM public.document_extractions WHERE id='${winnerId}'`);
  assert(['updated 1', 'updated 2'].includes(current.data.extraction.text_preview),
    'concurrent JSON updates lost committed data');

  const insert = await reserve(doc, org, 'insert', { fields: { detected_document_type: 'contract' } });
  const update = await reserve(doc, org, 'update',
    { extraction: { text_preview: 'updated 3' } }, winnerId, current.data);
  assert(insert.authority_version === update.authority_version, 'insert/update reservations did not share a version');
  const mixedWinner = await assertOneWinner([
    publish(insert, [insert.candidate_id, winnerId], winnerId),
    publish(update, [winnerId], winnerId),
  ], 'insert versus update');
  const final = await row(`SELECT a.authority_version::text AS authority_version,
    a.preferred_extraction_id::text AS preferred_id,
    (SELECT count(*)::int FROM public.document_extractions e
     WHERE e.document_id='${doc}' AND e.field_key IS NULL) AS blobs
    FROM public.document_extraction_authority a WHERE a.document_id='${doc}'`);
  assert(final.authority_version === '3' && final.preferred_id === winnerId,
    'insert/update produced stale or wrong authority');
  assert(final.blobs === (mixedWinner.extraction_id === insert.candidate_id ? 2 : 1),
    'insert/update left a partial candidate mutation');

  // A read on another connection must see only the last committed authority
  // while publication is held open, then the new pointer after commit.
  const visibleA = await reserve(visibilityDoc, org, 'insert', original);
  await publish(visibleA, [visibleA.candidate_id], visibleA.candidate_id);
  const visibleB = await reserve(visibilityDoc, org, 'insert',
    { extraction: { text_preview: 'source B' } });
  const heldPublish = sql(`BEGIN; SET request.jwt.claim.role='service_role';
    SET application_name='a1_visibility_hold';
    SELECT * FROM public.publish_blob_extraction_reservation(
      '${visibleB.reservation_id}'::uuid, 1,
      ARRAY['${visibleB.candidate_id}'::uuid,'${visibleA.candidate_id}'::uuid],
      '${visibleB.candidate_id}'::uuid);
    SELECT pg_sleep(2); COMMIT;`);
  await waitForSleep('a1_visibility_hold');
  const beforeCommit = await row(`SELECT authority_version::text AS version,
    preferred_extraction_id::text AS preferred FROM public.document_extraction_authority
    WHERE document_id='${visibilityDoc}'`);
  assert(beforeCommit.version === '1' && beforeCommit.preferred === visibleA.candidate_id,
    'reader observed uncommitted authority');
  await heldPublish;
  const afterCommit = await row(`SELECT authority_version::text AS version,
    preferred_extraction_id::text AS preferred FROM public.document_extraction_authority
    WHERE document_id='${visibilityDoc}'`);
  assert(afterCommit.version === '2' && afterCommit.preferred === visibleB.candidate_id,
    'reader failed to observe committed authority');

  // Deletion holds the same parent row that publication locks. The queued
  // publisher must reject after deletion instead of recreating authority.
  const deleteReservation = await reserve(deletionDoc, org, 'insert', original);
  const heldDelete = sql(`BEGIN; SET application_name='a1_delete_hold';
    DELETE FROM public.documents WHERE id='${deletionDoc}';
    SELECT pg_sleep(2); COMMIT;`);
  await waitForSleep('a1_delete_hold');
  const raced = await Promise.allSettled([
    heldDelete,
    publish(deleteReservation, [deleteReservation.candidate_id], deleteReservation.candidate_id),
  ]);
  assert(raced[0].status === 'fulfilled' && raced[1].status === 'rejected'
    && /ERROR:\s+42501: source document outside organization/.test(String(raced[1].reason)),
    'concurrent deletion did not reject publication');
  const afterDelete = await row(`SELECT
    (SELECT count(*)::int FROM public.document_extraction_authority
     WHERE document_id='${deletionDoc}') AS authorities,
    (SELECT count(*)::int FROM public.document_extractions
     WHERE document_id='${deletionDoc}') AS extractions,
    (SELECT count(*)::int FROM extraction_authority_private.reservations
     WHERE document_id='${deletionDoc}') AS reservations`);
  assert(afterDelete.authorities === 0 && afterDelete.extractions === 0 && afterDelete.reservations === 0,
    'concurrent deletion left orphaned authority, extraction, or reservation');

  // A pending reservation is not a blob. Initial no-blob backfill may commit
  // first, then the reserved publication must still use the current version.
  const backfillReserve = await reserve(backfillDoc, org, 'insert', original);
  const emptyBackfill = await row(`SELECT * FROM public.backfill_blob_extraction_authority(
    '${backfillDoc}'::uuid, '${org}'::uuid, '{}'::uuid[], NULL::uuid)`);
  assert(emptyBackfill.changed === true && emptyBackfill.authority_version === 0,
    'backfill did not publish null before reserved extraction');
  await publish(backfillReserve, [backfillReserve.candidate_id], backfillReserve.candidate_id);
  let staleBackfillRejected = false;
  try {
    await row(`SELECT * FROM public.backfill_blob_extraction_authority(
      '${backfillDoc}'::uuid, '${org}'::uuid, '{}'::uuid[], NULL::uuid)`);
  } catch (error) {
    staleBackfillRejected = /ERROR:\s+55000: incomplete or invalid backfill candidates/.test(String(error));
  }
  assert(staleBackfillRejected, 'stale backfill overwrote a newly published extraction');

  const concurrentReserve = await reserve(concurrentBackfillDoc, org, 'insert', original);
  const backfillAndPublish = await Promise.allSettled([
    row(`SELECT * FROM public.backfill_blob_extraction_authority(
      '${concurrentBackfillDoc}'::uuid, '${org}'::uuid, '{}'::uuid[], NULL::uuid)`),
    publish(concurrentReserve, [concurrentReserve.candidate_id], concurrentReserve.candidate_id),
  ]);
  assert(backfillAndPublish[1].status === 'fulfilled',
    'concurrent backfill prevented valid publication');
  if (backfillAndPublish[0].status === 'rejected') {
    assert(/ERROR:\s+55000: incomplete or invalid backfill candidates/.test(String(backfillAndPublish[0].reason)),
      'concurrent backfill failed for an unexpected reason');
  }
  const concurrentFinal = await row(`SELECT a.authority_version::text AS version,
    a.preferred_extraction_id::text AS preferred,
    (SELECT count(*)::int FROM public.document_extractions e
     WHERE e.document_id='${concurrentBackfillDoc}' AND e.field_key IS NULL) AS blobs
    FROM public.document_extraction_authority a WHERE a.document_id='${concurrentBackfillDoc}'`);
  assert(concurrentFinal.version === '1'
    && concurrentFinal.preferred === concurrentReserve.candidate_id
    && concurrentFinal.blobs === 1,
  'concurrent backfill and publication committed inconsistent authority');

  process.stdout.write(JSON.stringify({ postgres: version, concurrentInserts: 'one winner',
    concurrentUpdates: 'one winner', insertVsUpdate: 'one winner',
    readerVisibility: 'committed versions only', concurrentDeletion: 'publication rejected',
    expiredReservation: 'removed', backfillRace: 'stale backfill rejected',
    concurrentBackfill: backfillAndPublish[0].status, final }) + '\n');
} finally {
  if (cleanupNeeded) await sql(`DELETE FROM public.documents WHERE organization_id='${org}';
    DELETE FROM public.organizations WHERE id='${org}';`);
}
