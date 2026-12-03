#!/usr/bin/env bash
# V1 operational blocker closure V1-R1: admitted validation run ownership under
# REAL concurrent connections (20261117320500). DISPOSABLE WSL PostgreSQL only:
# creates a throwaway cluster under /tmp, replays every migration, runs, and
# removes it. Never point it at a persistent database.
#
#   wsl.exe -d Ubuntu -- bash /mnt/c/<repo>/scripts/verify-v1-validation-ownership-concurrency.sh
#
# OC1 concurrent recovery: two requests for the same abandoned run; one admits,
#     the other waits on the project lock and reports in_flight; the old run is
#     retired once, with one status event, and one new request journal is written.
# OC2 slow worker: a worker renewing its lease while admission tries to retire it
#     (the old lease already past) is not retired; admission waits on the run row
#     and then reports in_flight.
# OC3 stale completion: an old worker completing while admission retires its
#     run waits, then publishes nothing (complete returns false).
# Each overlap asserts that the second session actually waited on a lock.
set -euo pipefail
repo=${REPO:-$(cd "$(dirname "$0")/.." && pwd)}
bin=${V1_WSL_PGBIN:-/usr/lib/postgresql/18/bin}
scratch=$(mktemp -d /tmp/ef-v1-vo.XXXXXXXX)
cleanup() {
  "$bin/pg_ctl" -D "$scratch/data" -m immediate -w stop >/dev/null 2>&1 || true
  case "$scratch" in /tmp/ef-v1-vo.*) rm -rf -- "$scratch";; esac
}
trap cleanup EXIT
trap 'exit 130' INT TERM
export PGHOST="$scratch" PGPORT=$((56000 + RANDOM % 900)) PGUSER=postgres PGDATABASE=postgres
"$bin/initdb" -D "$scratch/data" -U postgres --auth=trust -E UTF8 --no-sync >/dev/null
"$bin/pg_ctl" -D "$scratch/data" -l "$scratch/pg.log" -w -o "-p $PGPORT -k $scratch -c listen_addresses='' -c fsync=off" start >/dev/null
psql() { "$bin/psql" -X -q -v ON_ERROR_STOP=1 "$@"; }
echo "repo $repo; $("$bin/postgres" --version)"
psql -f "$repo/scripts/sql/gate3-disposable-bootstrap.sql" > "$scratch/replay" 2>&1
applied=0
for m in "$repo"/supabase/migrations/*.sql; do
  psql -f "$m" >> "$scratch/replay" 2>&1 || { tail -35 "$scratch/replay"; exit 1; }
  applied=$((applied+1))
done
echo "REPLAY PASS $applied migrations (last $(basename "$m"))"

psql <<'FIXTURES'
INSERT INTO public.organizations(id, name) VALUES ('42000000-0000-4000-8000-000000000001', 'synthetic ownership org');
INSERT INTO public.projects(id, organization_id, name) VALUES
  ('42000000-0000-4000-8000-000000000002', '42000000-0000-4000-8000-000000000001', 'oc1'),
  ('42000000-0000-4000-8000-000000000003', '42000000-0000-4000-8000-000000000001', 'oc2'),
  ('42000000-0000-4000-8000-000000000004', '42000000-0000-4000-8000-000000000001', 'oc3');
CREATE FUNCTION public.vo_admit(p_project uuid, p_hash text) RETURNS text LANGUAGE sql AS $$
  SELECT public.admit_document_precedence_validation('42000000-0000-4000-8000-000000000001', p_project, NULL,
    p_hash, 'sync', 'test', NULL, NULL, NULL)->>'status' $$;
CREATE TABLE public.vo_fixture (k text PRIMARY KEY, run uuid, token uuid);
-- An admitted, claimed run per project whose worker is gone (OC1, OC3) or slow (OC2).
DO $$
DECLARE v_project uuid; v_run uuid; v_token uuid; v_k text;
BEGIN
  FOREACH v_k IN ARRAY ARRAY['oc1', 'oc2', 'oc3'] LOOP
    SELECT id INTO v_project FROM public.projects WHERE name = v_k;
    v_run := (public.admit_document_precedence_validation('42000000-0000-4000-8000-000000000001', v_project, NULL,
      repeat('a', 40), 'sync', 'test', NULL, NULL, NULL)->>'run_id')::uuid;
    v_token := public.claim_precedence_validation_run(v_project, v_run);
    INSERT INTO public.vo_fixture VALUES (v_k, v_run, v_token);
  END LOOP;
  UPDATE public.project_validation_runs SET lease_expires_at = clock_timestamp() - interval '1 second'
   WHERE id IN (SELECT run FROM public.vo_fixture WHERE k IN ('oc1', 'oc3'));
END $$;
FIXTURES

fail=0
waited() { # name, activity file, waiting application
  if grep -q "^$3:Lock:" "$2"; then echo "$1_LOCK_WAIT_OBSERVED=PASS"; else echo "$1_LOCK_WAIT_OBSERVED=FAIL ($(tr '\n' ' ' < "$2"))"; fail=1; fi
}
activity() { psql -At -c "SELECT application_name || ':' || coalesce(wait_event_type,'none') || ':' || coalesce(wait_event,'none')
  FROM pg_stat_activity WHERE application_name LIKE 'vo-%' ORDER BY application_name" > "$1"; }
expect() { # name, actual, expected
  if [ "$2" = "$3" ]; then echo "$1=PASS ($2)"; else echo "$1=FAIL (got $2, expected $3)"; fail=1; fi
}

# ── OC1 two concurrent recovery requests ───────────────────────────────────
( PGAPPNAME=vo-first psql -At <<'SQL'
BEGIN;
SELECT 'first:' || public.vo_admit('42000000-0000-4000-8000-000000000002', repeat('a', 40));
SELECT pg_sleep(4);
COMMIT;
SQL
) > "$scratch/oc1-first" 2>&1 & first=$!
sleep 1
( PGAPPNAME=vo-second psql -At <<'SQL'
SELECT 'second:' || public.vo_admit('42000000-0000-4000-8000-000000000002', repeat('a', 40));
SQL
) > "$scratch/oc1-second" 2>&1 & second=$!
sleep 2; activity "$scratch/oc1-activity"
wait "$first" || { cat "$scratch/oc1-first"; fail=1; }
wait "$second" || { cat "$scratch/oc1-second"; fail=1; }
waited OC1 "$scratch/oc1-activity" vo-second
expect OC1_ONE_ADMITS_ONE_IN_FLIGHT "$(grep -h -E '^(first|second):' "$scratch/oc1-first" "$scratch/oc1-second" | sort | tr '\n' ' ')" "first:admitted second:in_flight "
expect OC1_ONE_RETIREMENT_ONE_NEW_RUN_ONE_NEW_JOURNAL "$(psql -At -c "
  SELECT (SELECT count(*) FROM public.project_validation_runs WHERE project_id = '42000000-0000-4000-8000-000000000002'
            AND status = 'failed' AND terminal_reason = 'lease_expired') || '/' ||
         (SELECT count(*) FROM public.project_validation_runs WHERE project_id = '42000000-0000-4000-8000-000000000002'
            AND status = 'pending') || '/' ||
         (SELECT count(*) FROM public.activity_events WHERE project_id = '42000000-0000-4000-8000-000000000002'
            AND event_type = 'status_changed') || '/' ||
         (SELECT count(*) FROM public.activity_events WHERE project_id = '42000000-0000-4000-8000-000000000002'
            AND event_type = 'validation_run_requested')")" "1/1/1/2"

# ── OC2 a slow worker renewing while admission tries to retire it ──────────
# Its lease is about to lapse: the worker renews just in time, admission arrives after the old expiry.
psql -c "UPDATE public.project_validation_runs SET lease_expires_at = clock_timestamp() + interval '2 seconds'
  WHERE id = (SELECT run FROM public.vo_fixture WHERE k = 'oc2')" >/dev/null
( PGAPPNAME=vo-worker psql -At <<'SQL'
BEGIN;
SELECT 'renewed:' || public.renew_precedence_validation_lease('42000000-0000-4000-8000-000000000003',
  (SELECT run FROM public.vo_fixture WHERE k = 'oc2'), (SELECT token FROM public.vo_fixture WHERE k = 'oc2'));
SELECT pg_sleep(6);
COMMIT;
SQL
) > "$scratch/oc2-worker" 2>&1 & worker=$!
sleep 3
( PGAPPNAME=vo-admission psql -At <<'SQL'
SELECT 'admission:' || public.vo_admit('42000000-0000-4000-8000-000000000003', repeat('b', 40));
SQL
) > "$scratch/oc2-admission" 2>&1 & admission=$!
sleep 2; activity "$scratch/oc2-activity"
wait "$worker" || { cat "$scratch/oc2-worker"; fail=1; }
wait "$admission" || { cat "$scratch/oc2-admission"; fail=1; }
waited OC2 "$scratch/oc2-activity" vo-admission
expect OC2_RENEWING_WORKER_NOT_RETIRED "$(grep -h -E '^(renewed|admission):' "$scratch/oc2-worker" "$scratch/oc2-admission" | sort | tr '\n' ' ')$(psql -At -c "
  SELECT status || '/' || coalesce(terminal_reason, '-') FROM public.project_validation_runs
   WHERE id = (SELECT run FROM public.vo_fixture WHERE k = 'oc2')")" "admission:in_flight renewed:true running/-"

# ── OC3 an old worker completing while admission retires its run ────────────
( PGAPPNAME=vo-retire psql -At <<'SQL'
BEGIN;
SELECT 'retire:' || public.vo_admit('42000000-0000-4000-8000-000000000004', repeat('c', 40));
SELECT pg_sleep(4);
COMMIT;
SQL
) > "$scratch/oc3-retire" 2>&1 & retire=$!
sleep 1
( PGAPPNAME=vo-stale psql -At <<'SQL'
SELECT 'stale:' || public.complete_precedence_validation_run('42000000-0000-4000-8000-000000000004',
  (SELECT run FROM public.vo_fixture WHERE k = 'oc3'), (SELECT token FROM public.vo_fixture WHERE k = 'oc3'),
  'VALIDATED', '{"stale": true}'::jsonb, '{"findings_count":0,"critical_count":0,"warning_count":0,"info_count":0}'::jsonb,
  -- V1 R-3 (20261129020000): completion binds the inputs revision the worker read.
  (SELECT authority_input_revision FROM public.projects WHERE id = '42000000-0000-4000-8000-000000000004'));
SQL
) > "$scratch/oc3-stale" 2>&1 & stale=$!
sleep 2; activity "$scratch/oc3-activity"
wait "$retire" || { cat "$scratch/oc3-retire"; fail=1; }
wait "$stale" || { cat "$scratch/oc3-stale"; fail=1; }
waited OC3 "$scratch/oc3-activity" vo-stale
expect OC3_STALE_WORKER_PUBLISHES_NOTHING "$(grep -h -E '^(retire|stale):' "$scratch/oc3-retire" "$scratch/oc3-stale" | sort | tr '\n' ' ')$(psql -At -c "
  SELECT (SELECT status || '/' || terminal_reason FROM public.project_validation_runs WHERE id = (SELECT run FROM public.vo_fixture WHERE k = 'oc3'))
    || '/' || coalesce((SELECT validation_summary_json::text FROM public.projects WHERE id = '42000000-0000-4000-8000-000000000004'), 'none')")" "retire:admitted stale:false failed/lease_expired/none"

if [ "$fail" -ne 0 ]; then echo "VALIDATION OWNERSHIP CONCURRENCY: FAIL"; exit 1; fi
echo "VALIDATION OWNERSHIP CONCURRENCY: PASS"
