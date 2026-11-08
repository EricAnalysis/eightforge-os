#!/usr/bin/env bash
# Workflow Assessment claim fencing: two-session concurrency qualification
# (20261108120000). Each probe holds one session inside its transaction and
# waits for the other to be observed on a PostgreSQL lock (or to finish),
# rather than assuming a timing race. Disposable database only: it creates
# fixtures under its own identities and backdates leases as the table owner.
#
#   WA_FENCE_DATABASE_URL=postgresql://... bash scripts/verify-workflow-assessment-claim-fencing-concurrency.sh
set -Eeuo pipefail

db="${WA_FENCE_DATABASE_URL:?WA_FENCE_DATABASE_URL is required}"
tmp="$(mktemp -d)"
trap 'rm -rf -- "${tmp}"' EXIT
svc="SET ROLE service_role; SET request.jwt.claim.role = 'service_role';"
ORG1='9a120000-0000-4000-8000-0000000000a1'
ORG2='9a120000-0000-4000-8000-0000000000a2'
ELIG1="ARRAY['${ORG1}'::uuid]"
ELIG2="ARRAY['${ORG2}'::uuid]"
sub() { printf '9a120000-0000-4000-8000-0000000000%02d' "$1"; }

q() { psql -X -q -v ON_ERROR_STOP=1 -At --dbname "${db}" "$@"; }
fail() { echo "WA CLAIM FENCING CONCURRENCY: FAILED AT $*" >&2; exit 1; }
check() { [[ "$(q -c "$1")" == "t" ]] || fail "$2"; }
until_true() { # sql label
  local i
  for i in $(seq 1 400); do [[ "$(q -c "$1")" == "t" ]] && return 0; sleep 0.05; done
  fail "timed out waiting for $2"
}
ready() { until_true "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '$1_ready')" "$1 ready"; }
blocked() {
  until_true "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '$1' AND wait_event_type = 'Lock')" "$1 to wait on a lock"
}
release() { q -c "INSERT INTO wa_fence_test.signal (k) VALUES ('$1')"; }
hold() { # SQL a holding session runs after its work: announce, then wait for release
  printf "SET application_name = '%s_ready';\nDO \$\$ BEGIN WHILE NOT EXISTS (SELECT 1 FROM wa_fence_test.signal WHERE k = '%s') LOOP PERFORM pg_sleep(0.05); END LOOP; END \$\$;\n" "$1" "$1"
}
bg() { # name sql : run a session in the background
  local name="$1" sql="$2"
  ( set +e; psql -X -q -v ON_ERROR_STOP=1 -At --dbname "${db}" \
      >"${tmp}/${name}.out" 2>"${tmp}/${name}.err" <<<"SET application_name = '${name}';
${sql}"; echo $? >"${tmp}/${name}.rc" ) &
  echo $! >"${tmp}/${name}.pid"
}
finish() { # name -> its exit code, once the session has ended (safe inside $(...))
  local i
  for i in $(seq 1 1200); do [[ -s "${tmp}/$1.rc" ]] && { cat "${tmp}/$1.rc"; return 0; }; sleep 0.05; done
  fail "session $1 did not finish"
}
claim() { # submission -> "attempt|token"
  q -c "${svc} SELECT attempt_id || '|' || claim_token FROM public.claim_fenced_workflow_assessment_attempt(2, '$1', NULL, $2, 10);"
}
expire() { # attempt interval-ago  (owner-only time travel)
  q <<SQL
BEGIN;
SET CONSTRAINTS public.workflow_assessment_attempts_success_requires_assessment IMMEDIATE;
ALTER TABLE public.workflow_assessment_attempts DISABLE TRIGGER workflow_assessment_attempts_lifecycle;
UPDATE public.workflow_assessment_attempts SET lease_expires_at = clock_timestamp() - interval '$2',
  claimed_at = clock_timestamp() - interval '$2' - public.workflow_assessment_claim_lease() WHERE id = '$1';
ALTER TABLE public.workflow_assessment_attempts ENABLE TRIGGER workflow_assessment_attempts_lifecycle;
COMMIT;
SQL
}
payload() {
  printf "jsonb_build_object('schemaVersion','workflow_assessment_v1','sourceSubmissionId','%s','authority','non_authoritative','requiresHumanReview',true,'workflowSteps',jsonb_build_array(jsonb_build_object('stepId','step-01-check','classification','RULE')))" "$1"
}
begin_call() { # attempt token stage batch -> call id
  q -c "${svc} SELECT call_id FROM public.begin_workflow_assessment_provider_call('$1', '$2', '$3', $4, 'claude-sonnet-4-6', repeat('a', 64), $([[ $3 == A ]] && echo 400000 || echo 200000));"
}
record_ok() { # attempt token call request
  q -c "${svc} SELECT public.record_workflow_assessment_provider_call_result('$1', '$2', '$3', 'succeeded', 'claude-sonnet-4-6', '$4', 'end_turn', 10, 10, 10);" >/dev/null
}

# ---- fixtures -------------------------------------------------------------
q <<SQL
CREATE SCHEMA wa_fence_test;
CREATE TABLE wa_fence_test.signal (k text PRIMARY KEY);
GRANT USAGE ON SCHEMA wa_fence_test TO service_role;
GRANT SELECT, INSERT ON wa_fence_test.signal TO service_role;
INSERT INTO public.organizations (id, name) VALUES ('${ORG1}', 'Fencing concurrency one'), ('${ORG2}', 'Fencing concurrency two');
INSERT INTO public.workflow_intake_submissions (id, workflow_description, documents_involved, manual_checks,
  frequency_and_volume, exceptions, human_decisions, submitted_at, organization_id)
SELECT ('9a120000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid, 'concurrency ' || n, 'docs', 'checks', 'daily',
  'none', 'review', now() - make_interval(mins => 60 - n), CASE WHEN n >= 20 THEN '${ORG2}' ELSE '${ORG1}' END::uuid
FROM generate_series(1, 22) AS n;
SQL

# ---- 1. Concurrent claims of one submission: fenced/fenced and legacy/fenced ----
bg c1a "${svc} BEGIN; SELECT count(*) FROM public.claim_fenced_workflow_assessment_attempt(2, '$(sub 1)', NULL, ${ELIG1}, 10);
$(hold c1a) COMMIT;"
ready c1a
[[ "$(q -c "${svc} SELECT count(*) FROM public.claim_fenced_workflow_assessment_attempt(2, '$(sub 1)', NULL, ${ELIG1}, 10);")" == 0 ]] \
  || fail "a second fenced claim of a held submission"
[[ "$(q -c "${svc} SELECT count(*) FROM public.claim_workflow_assessment_attempt(2, '$(sub 1)', NULL, ${ELIG1}, 10);")" == 0 ]] \
  || fail "a legacy claim of a submission held by a fenced claim"
release c1a; [[ "$(finish c1a)" == 0 ]] || fail "holding claim session failed: $(cat "${tmp}/c1a.err")"
check "SELECT count(*) = 1 FROM public.workflow_assessment_attempts WHERE source_submission_id = '$(sub 1)'" "exactly one attempt after the claim race"
# Unheld races in both directions settle on exactly one attempt each.
bg c1b "${svc} SELECT count(*) FROM public.claim_workflow_assessment_attempt(2, '$(sub 2)', NULL, ${ELIG1}, 10);"
bg c1c "${svc} SELECT count(*) FROM public.claim_fenced_workflow_assessment_attempt(2, '$(sub 2)', NULL, ${ELIG1}, 10);"
finish c1b >/dev/null; finish c1c >/dev/null
check "SELECT count(*) = 1 FROM public.workflow_assessment_attempts WHERE source_submission_id = '$(sub 2)'" "legacy/fenced race produced exactly one attempt"
check "SELECT count(*) = 2 FROM public.forgewing_provider_call_reservations WHERE organization_id = '${ORG1}'" "one reservation per attempt after the races"

# ---- 2. Budget exhaustion under concurrency (per-organization advisory lock) ----
bg c2a "${svc} BEGIN; SELECT count(*) FROM public.claim_fenced_workflow_assessment_attempt(2, '$(sub 20)', NULL, ${ELIG2}, 1);
$(hold c2a) COMMIT;"
ready c2a
bg c2b "${svc} SELECT count(*) FROM public.claim_fenced_workflow_assessment_attempt(2, '$(sub 21)', NULL, ${ELIG2}, 1);"
blocked c2b
release c2a; finish c2a >/dev/null
[[ "$(finish c2b)" == 0 && "$(cat "${tmp}/c2b.out")" == 0 ]] || fail "a claim beyond a cap of one was granted under concurrency"
check "SELECT count(*) = 1 FROM public.forgewing_provider_call_reservations WHERE organization_id = '${ORG2}'
  AND NOT EXISTS (SELECT 1 FROM public.workflow_assessment_attempts WHERE source_submission_id = '$(sub 21)')" \
  "budget exhaustion left a reservation or attempt behind"

# ---- 3. Parallel stage-B begins and a duplicate begin --------------------
IFS='|' read -r A3 T3 <<<"$(claim "$(sub 3)" "${ELIG1}")"
CA3="$(begin_call "${A3}" "${T3}" A 0)"; record_ok "${A3}" "${T3}" "${CA3}" req_a3
bg c3a "${svc} BEGIN; SELECT call_id FROM public.begin_workflow_assessment_provider_call('${A3}', '${T3}', 'B', 0, 'claude-sonnet-4-6', repeat('b', 64), 200000);
$(hold c3a) COMMIT;"
ready c3a
bg c3b "${svc} SELECT call_id FROM public.begin_workflow_assessment_provider_call('${A3}', '${T3}', 'B', 1, 'claude-sonnet-4-6', repeat('c', 64), 200000);"
blocked c3b
bg c3c "${svc} SELECT call_id FROM public.begin_workflow_assessment_provider_call('${A3}', '${T3}', 'B', 0, 'claude-sonnet-4-6', repeat('b', 64), 200000);"
blocked c3c
release c3a
[[ "$(finish c3a)" == 0 && "$(finish c3b)" == 0 ]] || fail "parallel stage-B begins did not both succeed"
[[ "$(finish c3c)" != 0 ]] && grep -q workflow_assessment_call_already_begun "${tmp}/c3c.err" \
  || fail "a duplicate stage-B begin was not refused: $(cat "${tmp}/c3c.err")"
check "SELECT count(*) = 3 FROM public.workflow_assessment_provider_calls WHERE attempt_id = '${A3}'" "exactly three logical calls"

# ---- 4. Duplicate completion requests -------------------------------------
CB30="$(q -c "SELECT id FROM public.workflow_assessment_provider_calls WHERE attempt_id = '${A3}' AND stage = 'B' AND stage_batch = 0")"
CB31="$(q -c "SELECT id FROM public.workflow_assessment_provider_calls WHERE attempt_id = '${A3}' AND stage = 'B' AND stage_batch = 1")"
bg c4a "${svc} BEGIN; SELECT public.record_workflow_assessment_provider_call_result('${A3}', '${T3}', '${CB30}', 'succeeded', 'claude-sonnet-4-6', 'req_b30', 'end_turn', 10, 10, 10);
$(hold c4a) COMMIT;"
ready c4a
bg c4b "${svc} SELECT public.record_workflow_assessment_provider_call_result('${A3}', '${T3}', '${CB30}', 'succeeded', 'claude-sonnet-4-6', 'req_b30', 'end_turn', 10, 10, 10);"
blocked c4b
release c4a
[[ "$(finish c4a)" == 0 && "$(cat "${tmp}/c4a.out")" == recorded ]] || fail "first completion not recorded"
[[ "$(finish c4b)" == 0 && "$(cat "${tmp}/c4b.out")" == already_recorded ]] || fail "duplicate completion not idempotent: $(cat "${tmp}/c4b.out" "${tmp}/c4b.err")"
record_ok "${A3}" "${T3}" "${CB31}" req_b31
check "SELECT count(*) = 3 FROM public.forgewing_provider_call_observations o
  JOIN public.workflow_assessment_provider_calls c ON c.observation_id = o.id WHERE c.attempt_id = '${A3}'" \
  "duplicate completion inflated the observation count"

# ---- 5. Duplicate success requests ----------------------------------------
SUCCEED3="SELECT assessment_version FROM public.succeed_workflow_assessment_attempt('${A3}', '${T3}', $(payload "$(sub 3)"), repeat('d', 64), 'claude-sonnet-4-6', 'forgewing-workflow-assessment-decomposed', 'v2');"
bg c5a "${svc} BEGIN; ${SUCCEED3}
$(hold c5a) COMMIT;"
ready c5a
bg c5b "${svc} ${SUCCEED3}"
blocked c5b
release c5a
[[ "$(finish c5a)" == 0 ]] || fail "first success failed: $(cat "${tmp}/c5a.err")"
[[ "$(finish c5b)" != 0 ]] && grep -q workflow_assessment_claim_terminal "${tmp}/c5b.err" || fail "a duplicate success was not refused"
check "SELECT count(*) = 1 FROM public.workflow_assessments WHERE source_submission_id = '$(sub 3)'
  AND source_attempt_id = '${A3}'" "duplicate success produced other than one linked assessment"

# ---- 6. Two concurrent recovery workers ----------------------------------
IFS='|' read -r A4 T4 <<<"$(claim "$(sub 4)" "${ELIG1}")"
IFS='|' read -r A5 T5 <<<"$(claim "$(sub 5)" "${ELIG1}")"
expire "${A4}" '600 seconds'; expire "${A5}" '590 seconds'
bg c6a "${svc} BEGIN; SELECT attempt_id FROM public.recover_abandoned_workflow_assessment_attempts(1, 'worker_a') WHERE source_submission_id::text LIKE '9a120000-%';
$(hold c6a) COMMIT;"
ready c6a
[[ "$(q -c "${svc} SELECT string_agg(attempt_id::text, ',') FROM public.recover_abandoned_workflow_assessment_attempts(10, 'worker_b') WHERE source_submission_id::text LIKE '9a120000-%';")" == "${A5}" ]] \
  || fail "the second recovery worker did not skip the locked attempt"
release c6a
[[ "$(finish c6a)" == 0 && "$(cat "${tmp}/c6a.out")" == "${A4}" ]] || fail "the first recovery worker did not recover its attempt"
check "SELECT (SELECT recovered_by FROM public.workflow_assessment_attempts WHERE id = '${A4}') = 'worker_a'
  AND (SELECT recovered_by FROM public.workflow_assessment_attempts WHERE id = '${A5}') = 'worker_b'" "each attempt recovered exactly once"
[[ -z "$(q -c "${svc} SELECT attempt_id FROM public.recover_abandoned_workflow_assessment_attempts(10, 'worker_c') WHERE source_submission_id::text LIKE '9a120000-%';")" ]] \
  || fail "recovery is not idempotent"

# ---- 7. Recovery versus a late owner write (lock fencing) -----------------
IFS='|' read -r A6 T6 <<<"$(claim "$(sub 6)" "${ELIG1}")"
CA6="$(begin_call "${A6}" "${T6}" A 0)"
expire "${A6}" '600 seconds'
bg c7a "${svc} BEGIN; SELECT failure_class FROM public.recover_abandoned_workflow_assessment_attempts(10, 'worker_a') WHERE attempt_id = '${A6}';
$(hold c7a) COMMIT;"
ready c7a
bg c7b "${svc} SELECT public.record_workflow_assessment_provider_call_result('${A6}', '${T6}', '${CA6}', 'succeeded', 'claude-sonnet-4-6', 'req_late', 'end_turn', 10, 10, 10);"
blocked c7b
release c7a
[[ "$(finish c7a)" == 0 && "$(cat "${tmp}/c7a.out")" == claim_abandoned_dispatch_unknown ]] || fail "recovery did not declare the dispatched call unknown"
[[ "$(finish c7b)" != 0 ]] && grep -q workflow_assessment_claim_terminal "${tmp}/c7b.err" \
  || fail "a late owner write after recovery was not fenced: $(cat "${tmp}/c7b.out" "${tmp}/c7b.err")"
check "SELECT status = 'outcome_unknown' AND resolved_by = 'recovery' FROM public.workflow_assessment_provider_calls WHERE id = '${CA6}'" \
  "the late response overwrote the recorded unknown outcome"

# ---- 8. Owner success versus recovery while the lease is live -------------
IFS='|' read -r A7 T7 <<<"$(claim "$(sub 7)" "${ELIG1}")"
CA7="$(begin_call "${A7}" "${T7}" A 0)"; record_ok "${A7}" "${T7}" "${CA7}" req_a7
CB7="$(begin_call "${A7}" "${T7}" B 0)"; record_ok "${A7}" "${T7}" "${CB7}" req_b7
bg c8a "${svc} BEGIN; SELECT assessment_version FROM public.succeed_workflow_assessment_attempt('${A7}', '${T7}', $(payload "$(sub 7)"), repeat('d', 64), 'claude-sonnet-4-6', 'forgewing-workflow-assessment-decomposed', 'v2');
$(hold c8a) COMMIT;"
ready c8a
[[ -z "$(q -c "${svc} SELECT attempt_id FROM public.recover_abandoned_workflow_assessment_attempts(10, 'worker_b') WHERE attempt_id = '${A7}';")" ]] \
  || fail "recovery touched a live claim"
release c8a; [[ "$(finish c8a)" == 0 ]] || fail "owner success failed"
check "SELECT status = 'succeeded' AND recovered_at IS NULL FROM public.workflow_assessment_attempts WHERE id = '${A7}'" "live success was not preserved"

# ---- 9. A recovered submission versus the automatic sweep claim ----------
bg c9a "${svc} SELECT count(*) FROM public.claim_fenced_workflow_assessment_attempt(2, NULL, NULL, ${ELIG1}, 100);"
bg c9b "${svc} SELECT count(*) FROM public.claim_workflow_assessment_attempt(2, NULL, NULL, ${ELIG1}, 100);"
finish c9a >/dev/null; finish c9b >/dev/null
check "SELECT NOT EXISTS (SELECT 1 FROM public.workflow_assessment_attempts WHERE source_submission_id IN ('$(sub 4)', '$(sub 5)', '$(sub 6)')
  AND recovered_at IS NULL)" "a sweep claimed a recovered submission"

# ---- invariants over every fixture ----------------------------------------
check "SELECT NOT EXISTS (SELECT 1 FROM public.workflow_assessment_attempts a WHERE a.status = 'succeeded'
  AND a.source_submission_id::text LIKE '9a120000-%'
  AND (SELECT count(*) FROM public.workflow_assessments w WHERE w.source_attempt_id = a.id) <> 1)" "succeeded without exactly one assessment"
check "SELECT NOT EXISTS (SELECT 1 FROM public.workflow_assessment_provider_calls c
  WHERE c.source_submission_id::text LIKE '9a120000-%' AND c.status <> 'intent'
  AND (SELECT count(*) FROM public.forgewing_provider_call_observations o WHERE o.id = c.observation_id) <> 1)" "a resolved call without exactly one observation"
q -c "DROP SCHEMA wa_fence_test CASCADE" >/dev/null
echo 'WORKFLOW ASSESSMENT CLAIM FENCING CONCURRENCY: PASS'
