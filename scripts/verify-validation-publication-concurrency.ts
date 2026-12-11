import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { psqlServiceRoleClient, sqlLiteral } from './lib/psqlServiceRoleClient';

/**
 * Disposable two-session qualification of publish_validation_run and
 * claim_validation_downstream (20261210010000), extended by the authority-input
 * fence (20261211120000). Each case holds one call open in a real transaction,
 * observes the second session waiting on the lock (the project row for a
 * publication, a binding or an input write; the project's advisory lock for a
 * downstream claim), then commits and checks what the second session was
 * allowed to do.
 *
 * Every run binds its inputs (mark_validation_inputs_read) before the
 * publication it reads, as the application does, and publishes with the lease
 * token the binding returned.
 */
const databaseUrl = process.env.PUBLICATION_DATABASE_URL;
if (!databaseUrl) throw new Error('PUBLICATION_DATABASE_URL is required');
const db = psqlServiceRoleClient(databaseUrl);
const q = sqlLiteral;
const ORG = randomUUID();
const PROJECT = randomUUID();
const ACTOR = randomUUID();
const DOCUMENT = randomUUID();
const runs = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'e2', 'f', 'g', 'h', 'i'].map((key) => [key, randomUUID()])) as Record<string, string>;
// Lease tokens returned by each run's binding.
const tokens: Record<string, string> = {};
const FINDING = randomUUID();
const CHECK_KEY = `FINANCIAL_NTE_EXCEEDED:${PROJECT}`;

function check(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(`VALIDATION PUBLICATION CONCURRENCY FAIL: ${label}`);
}

function session(name: string, asOwner = false) {
  const child = spawn('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-At',
    '--dbname', databaseUrl!], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = ''; let stderr = ''; let finished = false;
  child.stdout.on('data', (data) => { stdout += String(data); });
  child.stderr.on('data', (data) => { stderr += String(data); });
  const complete = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    child.on('error', (error) => { stderr += String(error); });
    child.on('close', (code) => { finished = true; resolve({ code, stdout, stderr }); });
  });
  child.stdin.write(`SET application_name=${q(name)}; SET statement_timeout='60s';
    SET idle_in_transaction_session_timeout='60s';${asOwner ? '' : " SET ROLE service_role; SET request.jwt.claim.role='service_role';"}\n`);
  return { child, complete, output: () => stdout, finished: () => finished };
}

async function until(predicate: () => boolean, label: string) {
  const deadline = Date.now() + 30_000;
  while (!predicate()) {
    check(Date.now() < deadline, `timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function waiting(name: string): boolean {
  return (db.runSql(`SELECT json_build_object('waiting', EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_activity WHERE application_name=${q(name)} AND wait_event_type='Lock'))`) as { waiting: boolean }).waiting;
}

function item(existing: string | null): string {
  return JSON.stringify([{
    ordinal: 0, id: existing ?? FINDING, existing_finding_id: existing, rule_id: 'FINANCIAL_NTE_EXCEEDED',
    check_key: CHECK_KEY, category: 'financial_integrity', severity: 'critical', status: 'open',
    subject_type: 'project', subject_id: PROJECT, decision_eligible: false, action_eligible: false,
    evidence: [{ evidence_type: 'fact', note: 'concurrency evidence' }],
  }]);
}

/** The run event every publication must carry; run 'a' also creates FINDING. */
function activity(run: string): string {
  const events: object[] = [{
    entity_type: 'project_validation_run', entity_id: runs[run], event_type: 'validation_run_completed',
    old_value: null, new_value: { status: 'BLOCKED' },
  }];
  if (run === 'a') {
    events.push({
      entity_type: 'project_validation_finding', entity_id: FINDING, event_type: 'validation_finding_generated',
      old_value: null, new_value: { status: 'open' },
    });
  }
  return JSON.stringify(events);
}

/** Binds a run's inputs as the server does (service_role), keeping its lease token. */
function bind(run: string): { inputs_authority_revision: number; inputs_publication_run_id: string | null } {
  const binding = db.runSql(`SET ROLE service_role; SET request.jwt.claim.role='service_role';
    SELECT public.mark_validation_inputs_read(${q(ORG)}, ${q(PROJECT)}, ${q(runs[run])});`) as {
    lease_token: string; inputs_authority_revision: number; inputs_publication_run_id: string | null;
  };
  tokens[run] = binding.lease_token;
  return binding;
}

function revision(): number {
  return (db.runSql(`SELECT json_build_object('r', authority_input_revision) FROM public.projects WHERE id=${q(PROJECT)}`) as { r: number }).r;
}

/** An input write as the application makes it: an operator fact override on a project document. */
function overrideWrite(key: string): string {
  return `INSERT INTO public.document_fact_overrides(organization_id, document_id, field_key, value_json, action_type, created_by)
    VALUES (${q(ORG)}, ${q(DOCUMENT)}, ${q(key)}, '1'::jsonb, 'add', ${q(ACTOR)});`;
}

/** An evidence anchor recorded through the #332 boundary (service_role). */
function anchorWrite(key: string): string {
  return `SELECT count(*) FROM public.record_document_fact_anchor(${q(ORG)}, ${q(DOCUMENT)}, ${q(ACTOR)}, ${q(key)}, NULL, 'text', 1, 1,
    'snippet', 'quote', NULL, NULL, NULL);`;
}

function publish(run: string, readPublication: string | null, existing: string | null): string {
  return `SELECT public.publish_validation_run(${q(ORG)}, ${q(PROJECT)}, ${q(runs[run])}, ${q(tokens[run])}::uuid,
    ${q(readPublication ? runs[readPublication] : null)}::uuid, ARRAY['financial_integrity'], 'BLOCKED',
    jsonb_build_object('marker', ${q(run)}), '{"findings_count":1,"critical_count":1,"warning_count":0,"info_count":0}'::jsonb,
    ${q(item(existing))}::jsonb, ARRAY[]::uuid[], ARRAY[]::uuid[], ${q(activity(run))}::jsonb)::text;`;
}

function state() {
  return db.runSql(`SELECT json_build_object(
    'open', (SELECT count(*) FROM public.project_validation_findings WHERE project_id=${q(PROJECT)} AND status='open'),
    'evidence', (SELECT count(*) FROM public.project_validation_evidence e JOIN public.project_validation_findings f ON f.id=e.finding_id
                 WHERE f.project_id=${q(PROJECT)}),
    'marker', (SELECT validation_summary_json->>'marker' FROM public.projects WHERE id=${q(PROJECT)}),
    'published', (SELECT count(*) FROM public.project_validation_publications WHERE project_id=${q(PROJECT)} AND outcome='published'),
    'activity', (SELECT count(*) FROM public.activity_events WHERE project_id=${q(PROJECT)}),
    'claims', (SELECT count(*) FROM public.project_validation_publications WHERE project_id=${q(PROJECT)} AND downstream_claim_token IS NOT NULL))`) as {
    open: number; evidence: number; marker: string | null; published: number; activity: number; claims: number;
  };
}

function runStatus(run: string): string {
  return (db.runSql(`SELECT json_build_object('s', status) FROM public.project_validation_runs WHERE id=${q(runs[run])}`) as { s: string }).s;
}

/** Holds `held` open in a transaction, starts `contender`, observes it waiting, commits, returns the contender's result. */
// Input writes run as the table owner (the server's own writers are covered
// by verify-validation-authority-input-fence.sql); bindings and publications
// run as service_role.
async function race(label: string, held: string, contender: string,
  options: { holderAsOwner?: boolean; contenderAsOwner?: boolean } = {}) {
  const holder = session(`pub-holder-${label}`, options.holderAsOwner);
  const contenderName = `pub-contender-${label}`;
  let other: ReturnType<typeof session> | null = null;
  try {
    holder.child.stdin.write(`BEGIN; ${held}\n\\echo PUBLICATION_LOCK_HELD\n`);
    await until(() => holder.output().includes('PUBLICATION_LOCK_HELD') || holder.finished(), `${label} holder`);
    check(holder.output().includes('PUBLICATION_LOCK_HELD'), `${label}: holder published inside its transaction`);
    other = session(contenderName, options.contenderAsOwner); other.child.stdin.end(contender);
    await until(() => waiting(contenderName) || other!.finished(), `${label} contender waiting`);
    check(!other.finished() && waiting(contenderName), `${label}: contender waits on the project lock`);
    holder.child.stdin.end('COMMIT;\n');
    const committed = await holder.complete;
    check(committed.code === 0, `${label}: holder committed: ${committed.stderr}`);
    return await other.complete;
  } finally {
    holder.child.kill(); other?.child.kill();
  }
}

db.runSql(`
  INSERT INTO public.organizations(id, name) VALUES (${q(ORG)}, 'publication concurrency');
  INSERT INTO public.projects(id, organization_id, name) VALUES (${q(PROJECT)}, ${q(ORG)}, 'publication concurrency');
  INSERT INTO auth.users(id) VALUES (${q(ACTOR)});
  INSERT INTO public.user_profiles(id, organization_id, role) VALUES (${q(ACTOR)}, ${q(ORG)}, 'member');
  INSERT INTO public.documents(id, organization_id, project_id, name, storage_path)
    VALUES (${q(DOCUMENT)}, ${q(ORG)}, ${q(PROJECT)}, 'concurrency invoice', 'concurrency/invoice');
  INSERT INTO public.project_validation_runs(id, project_id, triggered_by, triggered_by_user_id, rule_version, status)
  SELECT r, ${q(PROJECT)}, 'manual', ${q(ACTOR)}, '1.0.0', 'running'
    FROM unnest(ARRAY[${Object.values(runs).map((id) => q(id)).join(',')}]::uuid[]) r;
  SELECT json_build_object('ok', true);`);

// C1: the same run published concurrently twice (a retried request): one
// publication, the other an exact replay. No duplicate finding or evidence.
{
  bind('a');
  const replay = await race('same-run', publish('a', null, null), publish('a', null, null));
  check(replay.code === 0 && /already_published/.test(replay.stdout), `C1 replay: ${replay.stdout} ${replay.stderr}`);
  const after = state();
  check(after.open === 1 && after.evidence === 1 && after.published === 1 && after.marker === 'a' && after.activity === 2,
    `C1 state ${JSON.stringify(after)}`);
}
console.log('C1 CONCURRENT SAME-RUN PUBLICATION: ONE RESULT, ONE AUDIT, EXACT REPLAY: PASS');

// C2: a newer attempt holds the lock; an older one waits, then is refused as
// superseded and changes nothing. Both read publication a; c read first.
{
  bind('c'); bind('b');
  const refused = await race('superseded', publish('b', 'a', FINDING), publish('c', 'a', FINDING));
  check(refused.code === 0 && /refused_superseded/.test(refused.stdout), `C2 refusal: ${refused.stdout} ${refused.stderr}`);
  const after = state();
  check(after.marker === 'b' && after.open === 1 && after.published === 2 && after.activity === 3, `C2 state ${JSON.stringify(after)}`);
  check(runStatus('c') === 'failed', 'C2 older run marked failed');
}
console.log('C2 CONCURRENT OLDER ATTEMPT REFUSED AS SUPERSEDED: PASS');

// C3: two attempts that read the same publication; the second to commit read
// a summary (and findings) the first replaced. Since 20261211120000 the fence
// refuses it before the stale-read check: refused_inputs_changed, recorded,
// nothing applied; the re-execution binds the new publication and publishes.
{
  bind('d'); bind('e');
  const stale = await race('stale', publish('d', 'b', FINDING), publish('e', 'b', FINDING));
  check(stale.code === 0 && /refused_inputs_changed/.test(stale.stdout) && stale.stdout.includes(runs.d),
    `C3 refusal: ${stale.stdout} ${stale.stderr}`);
  check(state().marker === 'd' && runStatus('e') === 'failed', 'C3 refused attempt applied nothing');
  check(bind('e2').inputs_publication_run_id === runs.d, 'C3 re-execution binds the new publication');
  const retried = session('pub-retry-stale'); retried.child.stdin.end(publish('e2', 'd', FINDING));
  const done = await retried.complete;
  check(done.code === 0 && /"status": "published"/.test(done.stdout), `C3 retry: ${done.stdout} ${done.stderr}`);
  const after = state();
  check(after.marker === 'e2' && after.open === 1 && after.evidence === 1 && after.published === 4 && after.activity === 5,
    `C3 state ${JSON.stringify(after)}`);
}
console.log('C3 CONCURRENT STALE READ REFUSED BY THE FENCE, RE-EXECUTION PUBLISHES ONE RESULT: PASS');

// C4: two downstream synchronizations of the latest publication start at once
// (a request and a recovery sweep, or two sweeps). The second waits on the
// project's claim lock, then finds the claim held: exactly one runs.
{
  const claim = (who: string) =>
    `SELECT public.claim_validation_downstream(${q(runs.e2)}, ${q(who)}, 900)::text;`;
  const second = await race('claim', claim('request'), claim('recovery'));
  check(second.code === 0 && /"status": "busy"/.test(second.stdout) && second.stdout.includes(runs.e2),
    `C4 second claim: ${second.stdout} ${second.stderr}`);
  const after = state();
  check(after.claims === 1, `C4 claims ${JSON.stringify(after)}`);
  const holder = db.runSql(`SELECT json_build_object('by', downstream_claimed_by, 'status', downstream_status)
    FROM public.project_validation_publications WHERE run_id=${q(runs.e2)}`) as { by: string; status: string };
  check(holder.by === 'request' && holder.status === 'pending', `C4 holder ${JSON.stringify(holder)}`);
}
console.log('C4 CONCURRENT DOWNSTREAM CLAIMS: ONE SYNCHRONIZATION PER PROJECT: PASS');

// C5: an input write is in flight when a bound run publishes. The publisher
// waits on the project row the write's revision bump holds, then sees the
// committed revision and refuses: nothing published, the refusal recorded.
{
  const before = revision();
  bind('f');
  const held = await race('input-first', overrideWrite('c5'), publish('f', 'e2', FINDING), { holderAsOwner: true });
  check(held.code === 0 && /refused_inputs_changed/.test(held.stdout), `C5 publisher: ${held.stdout} ${held.stderr}`);
  check(revision() === before + 1 && runStatus('f') === 'failed' && state().marker === 'e2', 'C5 nothing published');
}
console.log('C5 INPUT WRITE IN FLIGHT BEFORE PUBLICATION: PUBLISHER WAITS, THEN REFUSES: PASS');

// C6: a publication holds the project row when an input write arrives. The
// write waits, then commits after the publication and bumps the revision: the
// publication stands (its inputs were current when it committed) and the next
// run binds the new revision.
{
  const binding = bind('g');
  const writer = await race('publication-first', publish('g', 'e2', FINDING), overrideWrite('c6'), { contenderAsOwner: true });
  check(writer.code === 0, `C6 writer: ${writer.stdout} ${writer.stderr}`);
  const ledger = db.runSql(`SELECT json_build_object('outcome', outcome, 'inputs', inputs_authority_revision, 'decided', decided_authority_revision)
    FROM public.project_validation_publications WHERE run_id=${q(runs.g)}`) as { outcome: string; inputs: number; decided: number };
  check(ledger.outcome === 'published' && ledger.inputs === binding.inputs_authority_revision && ledger.decided === binding.inputs_authority_revision,
    `C6 ledger ${JSON.stringify(ledger)}`);
  check(revision() === binding.inputs_authority_revision + 1 && state().marker === 'g', 'C6 write ordered after the publication');
}
console.log('C6 PUBLICATION HOLDS THE PROJECT: INPUT WRITE ORDERED AFTER IT, PUBLICATION STANDS: PASS');

// C7: a binding waits for an input write in flight and binds the revision that
// includes it, so a run never reads inputs older than its bound revision.
{
  const before = revision();
  const binder = session('bind-after-write');
  const writer = session('write-before-bind', true);
  try {
    writer.child.stdin.write(`BEGIN; ${overrideWrite('c7')}\n\\echo INPUT_LOCK_HELD\n`);
    await until(() => writer.output().includes('INPUT_LOCK_HELD') || writer.finished(), 'C7 writer');
    binder.child.stdin.end(`SELECT public.mark_validation_inputs_read(${q(ORG)}, ${q(PROJECT)}, ${q(runs.h)})::text;`);
    await until(() => waiting('bind-after-write') || binder.finished(), 'C7 binder waiting');
    check(!binder.finished() && waiting('bind-after-write'), 'C7 binding waits on the input write');
    writer.child.stdin.end('COMMIT;\n');
    check((await writer.complete).code === 0, 'C7 writer committed');
    const bound = await binder.complete;
    check(bound.code === 0 && bound.stdout.includes(`"inputs_authority_revision": ${before + 1}`), `C7 binding ${bound.stdout} ${bound.stderr}`);
  } finally {
    binder.child.kill(); writer.child.kill();
  }
}
console.log('C7 BINDING WAITS FOR AN INPUT WRITE IN FLIGHT AND BINDS ITS REVISION: PASS');

// C8: an evidence anchor recorded (#332) while a bound run publishes: the
// publisher waits, then refuses.
{
  bind('i');
  const held = await race('anchor-first', anchorWrite('c8'), publish('i', 'g', FINDING));
  check(held.code === 0 && /refused_inputs_changed/.test(held.stdout), `C8 publisher: ${held.stdout} ${held.stderr}`);
  check(state().marker === 'g', 'C8 nothing published');
}
console.log('C8 ANCHOR RECORDED DURING EXECUTION: PUBLISHER WAITS, THEN REFUSES: PASS');
