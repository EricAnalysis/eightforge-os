#!/usr/bin/env bash
set -Eeuo pipefail

database_name=''
migration_replay_root=''
migration_replay_parent=''
cleanup() {
  if [[ -n "${migration_replay_root}" ]]; then
    local resolved_replay_root
    resolved_replay_root="$(realpath -- "${migration_replay_root}")"
    case "${resolved_replay_root}" in
      "${migration_replay_parent}"/eightforge-migration-replay.*)
        rm -rf -- "${resolved_replay_root}"
        ;;
      *)
        echo "REFUSING UNSAFE MIGRATION REPLAY CLEANUP: ${resolved_replay_root}" >&2
        ;;
    esac
  fi
  if [[ -n "${database_name}" ]]; then
    runuser -u postgres -- dropdb --if-exists "${database_name}" >/dev/null
  fi
}
trap cleanup EXIT

if [[ -n "${STEP0_REPLAY_DATABASE_URL:-}" ]]; then
  replay_database_url="${STEP0_REPLAY_DATABASE_URL}"
  psql=(psql -X -v ON_ERROR_STOP=1 "${STEP0_REPLAY_DATABASE_URL}")
else
  database_name="eightforge_step0_replay_${$}"
  replay_database_url="postgresql:///${database_name}"
  runuser -u postgres -- createdb "${database_name}"
  psql=(runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 --dbname "${database_name}")
fi

"${psql[@]}" <<'SQL'
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text);
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE
AS $$ SELECT current_setting('request.jwt.claim.role', true) $$;
DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- BYPASSRLS mirrors hosted Supabase. Dependency-closure checks are separately
-- hardened against caller RLS visibility; keep both protections so replay
-- fidelity and database-integrity correctness remain independently enforced.
DO $$ BEGIN CREATE ROLE service_role NOLOGIN BYPASSRLS; EXCEPTION WHEN duplicate_object THEN ALTER ROLE service_role BYPASSRLS; END $$;
DO $$ BEGIN CREATE ROLE extraction_rls_test_role NOLOGIN NOBYPASSRLS; EXCEPTION WHEN duplicate_object THEN ALTER ROLE extraction_rls_test_role NOBYPASSRLS; END $$;
GRANT authenticated TO extraction_rls_test_role;
GRANT USAGE ON SCHEMA auth TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION auth.uid(), auth.role() TO authenticated, anon, service_role;
SQL

# The disposable default database models the managed Storage RLS surface so
# the exact migration policy can be exercised against permissive browser access.
# Never manufacture or modify a managed table in an externally supplied database.
if [[ -n "${database_name}" ]]; then
  "${psql[@]}" <<'SQL'
CREATE SCHEMA storage;
CREATE TABLE storage.objects (id uuid PRIMARY KEY, bucket_id text NOT NULL, name text NOT NULL);
COMMENT ON TABLE storage.objects IS 'eightforge_disposable_storage_rls_fixture';
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO anon,authenticated,service_role;
CREATE POLICY replay_permissive_storage ON storage.objects FOR ALL TO anon,authenticated USING (true) WITH CHECK (true);
SQL
fi

mapfile -t migrations < <(find supabase/migrations -maxdepth 1 -type f -name '*.sql' | sort)
if [[ "${#migrations[@]}" -eq 0 ]]; then
  echo "FRESH REPLAY: FAILED AT no migration files found"
  exit 1
fi
a1_migration='supabase/migrations/20261109130000_document_extraction_authority_publication.sql'
if [[ ! -f "${a1_migration}" ]]; then
  echo "FRESH REPLAY: FAILED AT A1 authority migration missing" >&2
  exit 1
fi
repository_root="$(pwd -P)"
migration_replay_parent="$(realpath -- "${TMPDIR:-/tmp}")"
case "${migration_replay_parent}/" in
  "${repository_root}/"*)
    echo "FRESH REPLAY: FAILED AT temporary replay parent is inside repository" >&2
    exit 1
    ;;
esac
migration_replay_root="$(mktemp -d -- "${migration_replay_parent}/eightforge-migration-replay.XXXXXX")"
resolved_replay_root="$(realpath -- "${migration_replay_root}")"
case "${resolved_replay_root}" in
  "${migration_replay_parent}"/eightforge-migration-replay.*) ;;
  *)
    echo "FRESH REPLAY: FAILED AT unsafe temporary replay path" >&2
    exit 1
    ;;
esac
migration_replay_root="${resolved_replay_root}"
chmod 0711 -- "${migration_replay_root}"

"${psql[@]}" <<'SQL'
CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
  version text PRIMARY KEY,
  statements text[] NOT NULL DEFAULT '{}',
  name text NOT NULL
);
SQL
apply_migration() {
  local migration="$1"
  migration_file="$(basename "${migration}" .sql)"
  normalized_migration="${migration_replay_root}/${migration_file}.sql"
  # PostgreSQL retains SQL-function body line endings in pg_proc.prosrc. Feed
  # platform-invariant LF bytes to psql without changing tracked source files.
  LC_ALL=C perl -0777 -pe 's/\r\n/\n/g' -- "${migration}" > "${normalized_migration}"
  chmod 0644 -- "${normalized_migration}"
  "${psql[@]}" --file "${normalized_migration}" >/dev/null
  migration_version="${migration_file%%_*}"
  migration_name="${migration_file#*_}"
  "${psql[@]}" \
    --set="migration_version=${migration_version}" \
    --set="migration_name=${migration_name}" <<'SQL' >/dev/null
INSERT INTO supabase_migrations.schema_migrations(version, name)
VALUES (:'migration_version', :'migration_name');
SQL
  echo "MIGRATION APPLIED: ${migration_file}"
}

run_fixture() {
  local fixture="$1"
  local fixture_status
  echo "FIXTURE START: ${fixture}"
  if "${psql[@]}" --file "${fixture}"; then
    echo "FIXTURE PASS: ${fixture}"
  else
    fixture_status=$?
    echo "FIXTURE FAILED: ${fixture} (exit ${fixture_status})" >&2
    return "${fixture_status}"
  fi
}

historical_migration_count=0
for migration in "${migrations[@]}"; do
  if [[ "${migration}" == "${a1_migration}" ]]; then break; fi
  apply_migration "${migration}"
  historical_migration_count=$((historical_migration_count + 1))
done

"${psql[@]}" --set="expected_migration_count=${historical_migration_count}" <<'SQL'
SELECT 1 / CASE WHEN
  (SELECT count(*) FROM supabase_migrations.schema_migrations)
    = :'expected_migration_count'::integer
  AND (SELECT count(DISTINCT version) FROM supabase_migrations.schema_migrations)
    = :'expected_migration_count'::integer
  AND (SELECT count(*) FROM supabase_migrations.schema_migrations
       WHERE version = '20260812192944'
         AND name = 'phase1b_physical_page_provenance') = 1
  THEN 1 ELSE 0 END AS migration_ledger_complete;
SQL

# Execute the effective workflow RPCs. Replay alone cannot catch PL/pgSQL
# ambiguity or a lifetime-cap race because those function bodies are analyzed
# on execution and concurrency spans transactions.
run_fixture scripts/sql/verify-workflow-database-authority.sql
run_fixture scripts/sql/verify-workflow-intake-v2.sql
run_fixture scripts/sql/verify-workflow-assessment-evidence.sql
run_fixture scripts/sql/verify-fde-plan-approval.sql
run_fixture scripts/sql/verify-workflow-assessment-gates.sql
run_fixture scripts/sql/verify-workflow-assessment-claim-fencing.sql
LC_ALL=C perl -0777 -pe 's/\r\n/\n/g' -- \
  scripts/verify-workflow-assessment-claim-fencing-concurrency.sh \
  > "${migration_replay_root}/claim-fencing-concurrency.sh"
WA_FENCE_DATABASE_URL="${replay_database_url}" \
  bash "${migration_replay_root}/claim-fencing-concurrency.sh"
run_fixture scripts/sql/verify-repository-plan-v2-persistence.sql
run_fixture scripts/sql/verify-repository-plan-engineering-review.sql
run_fixture scripts/sql/verify-document-extraction-fact-status.sql

# Hold each first transaction open after the SECURITY DEFINER call so the
# second real PostgreSQL session must contend on the migration's advisory lock.
b3_plan_race_sql="BEGIN; DO \$\$ DECLARE v_base jsonb; v_env jsonb; v_full jsonb; v_digest text; BEGIN SELECT plan_v2_canonical_json::jsonb INTO STRICT v_base FROM public.workflow_repository_plan_v2_runs WHERE repository_commit_sha=repeat('a',40) AND guidance_input_digest_sha256=repeat('6',64); v_env:=jsonb_set(v_base-'digest','{source,reviewPin,assessmentId}',to_jsonb('97000000-0000-4000-8000-000000000001'::text)); v_env:=jsonb_set(v_env,'{source,guidanceInputDigestSha256}',to_jsonb(repeat('e',64))); v_env:=jsonb_set(v_env,'{guidance,sourceGuidanceInputDigestSha256}',to_jsonb(repeat('e',64))); v_env:=jsonb_set(v_env,'{providerProvenance,guidanceInputDigestSha256}',to_jsonb(repeat('e',64))); v_env:=jsonb_set(v_env,'{providerProvenance,callCount}','0'::jsonb); v_env:=jsonb_set(v_env,'{providerProvenance,rawOutputSha256}','null'::jsonb); v_env:=jsonb_set(v_env,'{rawOutputSha256}','null'::jsonb); v_digest:=encode(extensions.digest(convert_to(v_env::text,'UTF8'),'sha256'),'hex'); v_full:=v_env||jsonb_build_object('digest',jsonb_build_object('algorithm','sha256','encoding','recursive-key-sorted-json-v1','value',v_digest)); PERFORM * FROM public.record_workflow_repository_plan_v2_run(NULL,NULL,v_full::text,v_env::text); END \$\$; SELECT pg_sleep(3); COMMIT;"
"${psql[@]}" --command "SET application_name='b3_plan_race_a'; ${b3_plan_race_sql}" >/dev/null &
b3_plan_first_pid=$!
b3_plan_overlap=false
for _ in {1..100}; do
  if [[ "$("${psql[@]}" -Atc "SELECT count(*) FROM pg_stat_activity WHERE application_name='b3_plan_race_a' AND wait_event='PgSleep'")" == "1" ]]; then b3_plan_overlap=true; break; fi
  sleep 0.02
done
if [[ "${b3_plan_overlap}" != true ]]; then echo "PHASE 11E B3A CONCURRENCY: FAILED (no overlap)"; wait "${b3_plan_first_pid}"; exit 1; fi
"${psql[@]}" --command "SET application_name='b3_plan_race_b'; ${b3_plan_race_sql}" >/dev/null &
b3_plan_second_pid=$!
wait "${b3_plan_first_pid}"
wait "${b3_plan_second_pid}"
"${psql[@]}" --command "DO \$\$ BEGIN IF (SELECT count(*) FROM public.workflow_repository_plan_v2_runs WHERE assessment_id='97000000-0000-4000-8000-000000000001')<>1 THEN RAISE EXCEPTION 'concurrent identical Plan V2 persistence did not converge'; END IF; END \$\$;" >/dev/null

b3_review_call="SELECT * FROM public.record_workflow_repository_plan_recommendation_review((SELECT id FROM public.workflow_repository_plan_v2_runs WHERE repository_commit_sha=repeat('a',40) AND guidance_input_digest_sha256=repeat('6',64)),(SELECT plan_v2_digest_sha256 FROM public.workflow_repository_plan_v2_runs WHERE repository_commit_sha=repeat('a',40) AND guidance_input_digest_sha256=repeat('6',64)),'rec_'||repeat('b',64),'96000000-0000-4000-8000-000000000001','accepted','reusable_platform_capability','Concurrent review qualification.',NULL,repeat('5',64))"
"${psql[@]}" --command "SET application_name='b3_review_race_a'; SET ROLE service_role; SET request.jwt.claim.role='service_role'; BEGIN; ${b3_review_call}; SELECT pg_sleep(3); COMMIT;" >/dev/null &
b3_review_first_pid=$!
b3_review_overlap=false
for _ in {1..100}; do
  if [[ "$("${psql[@]}" -Atc "SELECT count(*) FROM pg_stat_activity WHERE application_name='b3_review_race_a' AND wait_event='PgSleep'")" == "1" ]]; then b3_review_overlap=true; break; fi
  sleep 0.02
done
if [[ "${b3_review_overlap}" != true ]]; then echo "PHASE 11E B3B CONCURRENCY: FAILED (no overlap)"; wait "${b3_review_first_pid}"; exit 1; fi
b3_review_second_call="SELECT * FROM public.record_workflow_repository_plan_recommendation_review((SELECT id FROM public.workflow_repository_plan_v2_runs WHERE repository_commit_sha=repeat('a',40) AND guidance_input_digest_sha256=repeat('6',64)),(SELECT plan_v2_digest_sha256 FROM public.workflow_repository_plan_v2_runs WHERE repository_commit_sha=repeat('a',40) AND guidance_input_digest_sha256=repeat('6',64)),'rec_'||repeat('b',64),'96000000-0000-4000-8000-000000000001','accepted','reusable_platform_capability','Concurrent review qualification.',NULL,repeat('6',64))"
"${psql[@]}" --command "SET application_name='b3_review_race_b'; SET ROLE service_role; SET request.jwt.claim.role='service_role'; ${b3_review_second_call};" >/dev/null &
b3_review_second_pid=$!
wait "${b3_review_first_pid}"
wait "${b3_review_second_pid}"
"${psql[@]}" --command "DO \$\$ BEGIN IF (SELECT array_agg(review_version ORDER BY review_version) FROM public.workflow_repository_plan_recommendation_reviews WHERE review_request_digest_sha256 IN (repeat('5',64),repeat('6',64))) IS DISTINCT FROM ARRAY[5,6] THEN RAISE EXCEPTION 'concurrent review version allocation did not serialize'; END IF; END \$\$;" >/dev/null
echo "PHASE 11E B3A/B3B CONCURRENCY: PASS"
run_final_plan_fixtures() {
run_fixture scripts/sql/verify-repository-plan-generation-jobs.sql

# Hold the winning transaction open after its claim. The overlapping second
# session must receive no job, proving one claim token per pending job.
"${psql[@]}" --command "SET application_name='repository_plan_job_race_a'; SET ROLE forgewing_engineering_worker; BEGIN; CREATE TEMP TABLE repository_plan_job_race AS SELECT * FROM public.claim_workflow_repository_plan_generation_job(); SELECT 1 / CASE WHEN count(*)=1 THEN 1 ELSE 0 END FROM repository_plan_job_race; SELECT pg_sleep(3); COMMIT;" >/dev/null &
repository_plan_job_race_a_pid=$!
repository_plan_job_overlap=false
for _ in {1..100}; do
  if [[ "$("${psql[@]}" -Atc "SELECT count(*) FROM pg_stat_activity WHERE application_name='repository_plan_job_race_a' AND wait_event='PgSleep'")" == "1" ]]; then repository_plan_job_overlap=true; break; fi
  sleep 0.02
done
if [[ "${repository_plan_job_overlap}" != true ]]; then echo "REPOSITORY PLAN JOB CLAIM RACE: FAILED (no overlap)"; wait "${repository_plan_job_race_a_pid}"; exit 1; fi
"${psql[@]}" --command "SET ROLE forgewing_engineering_worker; CREATE TEMP TABLE repository_plan_job_race AS SELECT * FROM public.claim_workflow_repository_plan_generation_job(); SELECT 1 / CASE WHEN count(*)=0 THEN 1 ELSE 0 END FROM repository_plan_job_race;" >/dev/null &
repository_plan_job_race_b_pid=$!
wait "${repository_plan_job_race_a_pid}"
wait "${repository_plan_job_race_b_pid}"
"${psql[@]}" --command "DO \$\$ BEGIN IF (SELECT count(*) FROM public.workflow_repository_plan_generation_jobs WHERE implementation_plan_v1_digest_sha256=repeat('d',64) AND status='claimed' AND claim_generation=1)<>1 THEN RAISE EXCEPTION 'concurrent repository plan job claim did not converge'; END IF; END \$\$;" >/dev/null
echo "REPOSITORY PLAN JOB CLAIM RACE: PASS"
PHASE11E_B3_DATABASE_URL="${replay_database_url}" \
WSLENV="${WSLENV:+${WSLENV}:}PHASE11E_B3_DATABASE_URL" \
  npx --no-install vite-node --config vitest.config.ts scripts/verify-approved-engineering-request-from-postgres.ts

run_fixture scripts/sql/verify-linear-projection-delivery.sql
}

workflow_exclusions="ARRAY['93000000-0000-4000-8000-000000000010'::uuid,'93000000-0000-4000-8000-000000000011'::uuid,'93000000-0000-4000-8000-000000000012'::uuid,'93000000-0000-4000-8000-000000000013'::uuid,'93000000-0000-4000-8000-000000000014'::uuid,'93000000-0000-4000-8000-000000000015'::uuid,'93000000-0000-4000-8000-000000000020'::uuid,'93000000-0000-4000-8000-000000000021'::uuid,'93000000-0000-4000-8000-000000000023'::uuid,'93000000-0000-4000-8000-000000000030'::uuid,'93000000-0000-4000-8000-000000000031'::uuid]"

# Claim tokens are returned once; the matrix keeps them so it can finalize the
# attempts it created through the claim-fenced failure path.
"${psql[@]}" --command "CREATE SCHEMA workflow_replay_fixture; CREATE TABLE workflow_replay_fixture.claim_tokens (attempt_id uuid PRIMARY KEY, claim_token uuid NOT NULL); GRANT USAGE ON SCHEMA workflow_replay_fixture TO service_role; GRANT SELECT, INSERT ON workflow_replay_fixture.claim_tokens TO service_role;"

run_claim_race() {
  local first_sql="$1"
  local second_sql="$2"
  local expected_attempt="${3:-1}"
  # Keep the first real PostgreSQL session's intake lock open until the second
  # session has executed. Observing PgSleep proves the overlap; starting two
  # short processes alone could accidentally test only serial execution.
  "${psql[@]}" --command "SET application_name = 'workflow_claim_race_a'; SET ROLE service_role; SET request.jwt.claim.role = 'service_role'; BEGIN; CREATE TEMP TABLE workflow_race_result AS ${first_sql} INSERT INTO workflow_replay_fixture.claim_tokens SELECT attempt_id, claim_token FROM workflow_race_result; SELECT 1 / CASE WHEN count(*) = 1 AND min(attempt_number) = ${expected_attempt} THEN 1 ELSE 0 END AS winning_claim_correct, count(*) AS returned_claims, min(attempt_number) AS returned_attempt FROM workflow_race_result; SELECT pg_sleep(3); COMMIT;" &
  local first_pid=$!
  local overlap_seen=false
  for _ in {1..100}; do
    if [[ "$("${psql[@]}" -Atc "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'workflow_claim_race_a' AND wait_event = 'PgSleep'")" == "1" ]]; then
      overlap_seen=true
      break
    fi
    sleep 0.02
  done
  if [[ "${overlap_seen}" != true ]]; then
    echo "WORKFLOW CLAIM RACE: FAILED (no concurrent lock-holding session observed)"
    wait "${first_pid}"
    return 1
  fi
  "${psql[@]}" --command "SET ROLE service_role; SET request.jwt.claim.role = 'service_role'; CREATE TEMP TABLE workflow_race_result AS ${second_sql} SELECT 1 / CASE WHEN count(*) = 0 THEN 1 ELSE 0 END AS losing_claim_unavailable, count(*) AS returned_claims FROM workflow_race_result;" &
  local second_pid=$!
  wait "${first_pid}"
  wait "${second_pid}"
}

# concurrent retry after attempt 1 failed: exactly one attempt 2, never 3
run_claim_race \
  "SELECT * FROM public.claim_fenced_workflow_assessment_attempt(2, '93000000-0000-4000-8000-000000000020'::uuid, NULL, ARRAY['93000000-0000-4000-8000-0000000000a1'::uuid], 100);" \
  "SELECT * FROM public.claim_fenced_workflow_assessment_attempt(2, '93000000-0000-4000-8000-000000000020'::uuid, NULL, ARRAY['93000000-0000-4000-8000-0000000000a1'::uuid], 100);" 2

# manual/manual first-claim race
run_claim_race \
  "SELECT * FROM public.claim_fenced_workflow_assessment_attempt(2, '93000000-0000-4000-8000-000000000021'::uuid, NULL, ARRAY['93000000-0000-4000-8000-0000000000a1'::uuid], 100);" \
  "SELECT * FROM public.claim_fenced_workflow_assessment_attempt(2, '93000000-0000-4000-8000-000000000021'::uuid, NULL, ARRAY['93000000-0000-4000-8000-0000000000a1'::uuid], 100);"

# sweep/sweep race, narrowed only by same-sweep exclusions
run_claim_race \
  "SELECT * FROM public.claim_fenced_workflow_assessment_attempt(2, NULL, ${workflow_exclusions}, ARRAY['93000000-0000-4000-8000-0000000000a1'::uuid], 100);" \
  "SELECT * FROM public.claim_fenced_workflow_assessment_attempt(2, NULL, ${workflow_exclusions}, ARRAY['93000000-0000-4000-8000-0000000000a1'::uuid], 100);"

# sweep/manual race on a separate submission
mixed_exclusions="ARRAY['93000000-0000-4000-8000-000000000010'::uuid,'93000000-0000-4000-8000-000000000011'::uuid,'93000000-0000-4000-8000-000000000012'::uuid,'93000000-0000-4000-8000-000000000013'::uuid,'93000000-0000-4000-8000-000000000014'::uuid,'93000000-0000-4000-8000-000000000015'::uuid,'93000000-0000-4000-8000-000000000020'::uuid,'93000000-0000-4000-8000-000000000021'::uuid,'93000000-0000-4000-8000-000000000022'::uuid,'93000000-0000-4000-8000-000000000030'::uuid,'93000000-0000-4000-8000-000000000031'::uuid]"
run_claim_race \
  "SELECT * FROM public.claim_fenced_workflow_assessment_attempt(2, NULL, ${mixed_exclusions}, ARRAY['93000000-0000-4000-8000-0000000000a1'::uuid], 100);" \
  "SELECT * FROM public.claim_fenced_workflow_assessment_attempt(2, '93000000-0000-4000-8000-000000000023'::uuid, NULL, ARRAY['93000000-0000-4000-8000-0000000000a1'::uuid], 100);"

"${psql[@]}" <<'SQL'
DO $$
BEGIN
  IF (SELECT count(*) FROM public.workflow_assessment_attempts
      WHERE source_submission_id = '93000000-0000-4000-8000-000000000020') <> 2
    OR (SELECT max(attempt_number) FROM public.workflow_assessment_attempts
      WHERE source_submission_id = '93000000-0000-4000-8000-000000000020') <> 2 THEN
    RAISE EXCEPTION 'concurrent retry did not produce exactly attempts 1 and 2';
  END IF;
  IF EXISTS (SELECT 1 FROM public.workflow_assessment_attempts WHERE attempt_number > 2) THEN
    RAISE EXCEPTION 'attempt 3 exists';
  END IF;
  IF EXISTS (
    SELECT source_submission_id FROM public.workflow_assessment_attempts
    WHERE source_submission_id IN (
      '93000000-0000-4000-8000-000000000021',
      '93000000-0000-4000-8000-000000000022',
      '93000000-0000-4000-8000-000000000023'
    )
    GROUP BY source_submission_id HAVING count(*) <> 1 OR max(attempt_number) <> 1
  ) OR (SELECT count(DISTINCT source_submission_id) FROM public.workflow_assessment_attempts
    WHERE source_submission_id IN (
      '93000000-0000-4000-8000-000000000021',
      '93000000-0000-4000-8000-000000000022',
      '93000000-0000-4000-8000-000000000023'
    )) <> 3 THEN
    RAISE EXCEPTION 'first-claim concurrency matrix failed';
  END IF;
END $$;
SET ROLE service_role;
DO $$
DECLARE retry_attempt uuid;
  retry_token uuid;
BEGIN
  SELECT attempt.id, token.claim_token INTO STRICT retry_attempt, retry_token
  FROM public.workflow_assessment_attempts AS attempt
  JOIN workflow_replay_fixture.claim_tokens AS token ON token.attempt_id = attempt.id
  WHERE attempt.source_submission_id = '93000000-0000-4000-8000-000000000020'
    AND attempt.attempt_number = 2;
  PERFORM public.fail_workflow_assessment_attempt(retry_attempt, retry_token, 'persist_failed');
  IF (SELECT count(*) FROM public.workflow_assessment_attempts AS attempt
      WHERE attempt.source_submission_id = '93000000-0000-4000-8000-000000000020'
        AND attempt.status = 'failed' AND attempt.failure_class = 'persist_failed'
        AND attempt.completed_at IS NOT NULL) <> 2 THEN
    RAISE EXCEPTION 'both persistence failures must remain auditable';
  END IF;
  IF EXISTS (SELECT 1 FROM public.claim_fenced_workflow_assessment_attempt(2, '93000000-0000-4000-8000-000000000020', NULL, ARRAY['93000000-0000-4000-8000-0000000000a1'::uuid], 100)) THEN
    RAISE EXCEPTION 'exhausted persistence failures incorrectly allowed attempt 3';
  END IF;
END $$;
RESET ROLE;
SELECT 'WORKFLOW DATABASE AUTHORITY CONCURRENCY MATRIX: PASS' AS result;
SQL

run_fixture scripts/sql/verify-phase1b-physical-page-provenance.sql

phase1b_migration="${migration_replay_root}/20260812192944_phase1b_physical_page_provenance.sql"
"${psql[@]}" --file "${phase1b_migration}" >/dev/null

run_phase1b_drift_negative() {
  local label="$1"
  local expected_message="$2"
  local setup_sql="$3"
  local drift_output
  local drift_status

  set +e
  drift_output=$("${psql[@]}" --set=VERBOSITY=verbose --single-transaction \
    --command "${setup_sql}" --file "${phase1b_migration}" 2>&1)
  drift_status=$?
  set -e
  if [[ "${drift_status}" -eq 0
    || "${drift_output}" != *"23514"*
    || "${drift_output}" != *"${expected_message}"* ]]; then
    echo "PHASE 1B MIGRATION DRIFT ${label}: FAILED"
    echo "${drift_output}"
    exit 1
  fi
}

run_phase1b_drift_negative \
  constraint \
  'has an incompatible physical-page constraint' \
  "ALTER TABLE public.extraction_page_artifacts DROP CONSTRAINT extraction_page_artifacts_physical_page_coordinate_check; ALTER TABLE public.extraction_page_artifacts ADD CONSTRAINT extraction_page_artifacts_physical_page_coordinate_check CHECK (physical_page_coordinate IS NULL) NOT VALID;"
run_phase1b_drift_negative \
  validator-helper \
  'is_valid_physical_page_coordinate has an incompatible definition' \
  "CREATE OR REPLACE FUNCTION public.is_valid_physical_page_coordinate(coordinate jsonb, expected_document_id uuid, expected_artifact_id uuid, expected_page integer) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS 'SELECT true';"
run_phase1b_drift_negative \
  enforcement-helper \
  'enforce_v2_physical_page_coordinate has an incompatible definition' \
  "CREATE OR REPLACE FUNCTION public.enforce_v2_physical_page_coordinate() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS 'BEGIN RETURN NEW; END';"
run_phase1b_drift_negative \
  publisher \
  'publish_extraction_step1_shadow has an incompatible definition' \
  "ALTER FUNCTION public.publish_extraction_step1_shadow(jsonb) SECURITY INVOKER;"
run_phase1b_drift_negative \
  publisher-body \
  'publish_extraction_step1_shadow has an incompatible definition' \
  "CREATE OR REPLACE FUNCTION public.publish_extraction_step1_shadow(payload jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS 'BEGIN RETURN jsonb_build_object(); END';"

# A second compatible reapply proves every expected-failure transaction rolled
# back its deliberate drift rather than contaminating the shared replay DB.
"${psql[@]}" --file "${phase1b_migration}" >/dev/null

"${psql[@]}" <<'SQL'
DO $$
BEGIN
  IF NOT has_function_privilege(
      'service_role', 'public.publish_extraction_step1_shadow(jsonb)', 'EXECUTE'
    )
    OR has_function_privilege(
      'anon', 'public.publish_extraction_step1_shadow(jsonb)', 'EXECUTE'
    )
    OR has_function_privilege(
      'authenticated', 'public.publish_extraction_step1_shadow(jsonb)', 'EXECUTE'
    ) THEN
    RAISE EXCEPTION 'compatible reapply or drift probes changed publisher grants';
  END IF;
END;
$$;
SQL

"${psql[@]}" <<'SQL'
SET request.jwt.claim.role = 'service_role';
INSERT INTO public.organizations (id, name)
VALUES
  ('10000000-0000-0000-0000-000000000001', 'Step 0 replay'),
  ('10000000-0000-0000-0000-000000000002', 'Other tenant');
INSERT INTO public.documents (
  id, organization_id, name, storage_path
) VALUES (
  '20000000-0000-0000-0000-000000000001',
  '10000000-0000-0000-0000-000000000001',
  'source.pdf',
  'step0/source.pdf'
);

SET ROLE service_role;
SELECT public.publish_extraction_compliance_shadow(
  '{
    "organization_id":"10000000-0000-0000-0000-000000000001",
    "source_document_id":"20000000-0000-0000-0000-000000000001",
    "source_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "storage_object_version":"object-1:2026-07-23T00:00:00Z",
    "media_type_sniffed":"application/pdf",
    "byte_length":100,
    "parser_manifest":{"artifact_schema_version":"extraction-artifact-v1"},
    "parser_manifest_hash":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "artifact_schema_version":"extraction-artifact-v1",
    "idempotency_key":"analysis-job:replay-1",
    "started_at":"2026-07-23T00:00:00Z",
    "completed_at":"2026-07-23T00:00:01Z",
    "gap_key":"legacy-payload-missing-geometry-v1",
    "gap_detail":"Legacy payload has no complete geometry.",
    "gap_dependency_hash":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    "artifact_root_hash":"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
    "content_extraction_fingerprint":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    "interpreter_manifest_hash":"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    "entity_resolver_version":"step0-entity-resolution-disabled",
    "effective_truth_set_hash":"1111111111111111111111111111111111111111111111111111111111111111",
    "interpretation_output_root_hash":"2222222222222222222222222222222222222222222222222222222222222222",
    "projection_schema_version":"step0-shadow-projection-v1"
  }'::jsonb
);
SELECT public.publish_extraction_compliance_shadow(
  '{
    "organization_id":"10000000-0000-0000-0000-000000000001",
    "source_document_id":"20000000-0000-0000-0000-000000000001",
    "source_sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "storage_object_version":"object-1:2026-07-23T00:00:00Z",
    "media_type_sniffed":"application/pdf",
    "byte_length":100,
    "parser_manifest":{"artifact_schema_version":"extraction-artifact-v1"},
    "parser_manifest_hash":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "artifact_schema_version":"extraction-artifact-v1",
    "idempotency_key":"analysis-job:replay-1",
    "started_at":"2026-07-23T00:00:00Z",
    "completed_at":"2026-07-23T00:00:01Z",
    "gap_key":"legacy-payload-missing-geometry-v1",
    "gap_detail":"Legacy payload has no complete geometry.",
    "gap_dependency_hash":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    "artifact_root_hash":"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
    "content_extraction_fingerprint":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    "interpreter_manifest_hash":"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    "entity_resolver_version":"step0-entity-resolution-disabled",
    "effective_truth_set_hash":"1111111111111111111111111111111111111111111111111111111111111111",
    "interpretation_output_root_hash":"2222222222222222222222222222222222222222222222222222222222222222",
    "projection_schema_version":"step0-shadow-projection-v1"
  }'::jsonb
);
RESET ROLE;

SET ROLE service_role;
SELECT (
  public.resolve_extraction_step1_source(
    jsonb_build_object(
      'organization_id', '10000000-0000-0000-0000-000000000001',
      'source_document_id', '20000000-0000-0000-0000-000000000001',
      'source_sha256', repeat('6', 64),
      'storage_object_version', 'step1-object:1',
      'media_type_sniffed', 'application/pdf',
      'byte_length', 200
    )
  )
)->>'source_artifact_id' AS step1_source_id \gset
SELECT 1 / CASE WHEN (
  public.resolve_extraction_step1_source(
    jsonb_build_object(
      'organization_id', '10000000-0000-0000-0000-000000000001',
      'source_document_id', '20000000-0000-0000-0000-000000000001',
      'source_sha256', repeat('6', 64),
      'storage_object_version', 'step1-object:1',
      'media_type_sniffed', 'application/pdf',
      'byte_length', 200
    )
  )
)->>'source_artifact_id' = :'step1_source_id' THEN 1 ELSE 0 END
  AS step1_source_resolution_idempotent;

RESET ROLE;
CREATE UNLOGGED TABLE public.step1_replay_payloads (
  name text PRIMARY KEY,
  payload jsonb NOT NULL
);
GRANT SELECT ON public.step1_replay_payloads TO service_role;
INSERT INTO step1_replay_payloads (name, payload)
VALUES (
  'valid',
  jsonb_build_object(
    'organization_id', '10000000-0000-0000-0000-000000000001',
    'source_document_id', '20000000-0000-0000-0000-000000000001',
    'source_artifact_id', :'step1_source_id',
    'source_sha256', repeat('6', 64),
    'parser_manifest', jsonb_build_object(
      'artifact_schema_version', 'extraction-artifact-v1',
      'step', 'phase3-step1-replay'
    ),
    'parser_manifest_hash', repeat('7', 64),
    'artifact_schema_version', 'extraction-artifact-v1',
    'run_id', '70000000-0000-0000-0000-000000000010',
    'snapshot_id', '70000000-0000-0000-0000-000000000011',
    'idempotency_key', 'step1:replay:valid',
    'run_status', 'partial_terminal',
    'run_state_reason', 'source-grounded-field-with-quarantined-gap',
    'snapshot_status', 'partial',
    'started_at', '2026-07-24T00:00:00Z',
    'completed_at', '2026-07-24T00:00:01Z',
    'content_extraction_fingerprint', repeat('8', 64),
    'artifact_root_hash', repeat('9', 64),
    'pages', jsonb_build_array(jsonb_build_object(
      'id', '70000000-0000-0000-0000-000000000001',
      'page', 1, 'width', 612, 'height', 792, 'rotation_degrees', 0,
      'render_sha256', repeat('a', 64),
      'parser', jsonb_build_object(
        'stage', 'page_render', 'name', 'step1-replay',
        'version', '1', 'configuration_hash', repeat('b', 64)
      ),
      'status', 'processed'
    )),
    'fragments', jsonb_build_array(jsonb_build_object(
      'id', '70000000-0000-0000-0000-000000000002',
      'page_artifact_id', '70000000-0000-0000-0000-000000000001',
      'kind', 'token', 'page', 1,
      'bounding_box', jsonb_build_object(
        'x0', 0.1, 'y0', 0.1, 'x1', 0.2, 'y1', 0.2, 'rotation', 0
      ),
      'raw_text', '123.45',
      'parser', jsonb_build_object(
        'stage', 'native_text', 'name', 'step1-replay',
        'version', '1', 'configuration_hash', repeat('c', 64)
      ),
      'recognition_confidence', 0.99,
      'reading_order', 1,
      'artifact_data', '{}'::jsonb
    )),
    'candidates', jsonb_build_array(jsonb_build_object(
      'id', '70000000-0000-0000-0000-000000000003',
      'source_fragment_ids', jsonb_build_array(
        '70000000-0000-0000-0000-000000000002'
      ),
      'source_fragment_dependencies', jsonb_build_array(jsonb_build_object(
        'fragment_artifact_id', '70000000-0000-0000-0000-000000000002',
        'dependency_role', 'content'
      )),
      'raw_text', '123.45', 'primitive_kind', 'decimal',
      'proposed_value', jsonb_build_object('type', 'decimal', 'value', '123.45'),
      'transformations', '[]'::jsonb,
      'parser', jsonb_build_object(
        'stage', 'primitive_parse', 'name', 'step1-replay',
        'version', '1', 'configuration_hash', repeat('d', 64)
      ),
      'confidence', jsonb_build_object('version', 'extraction-confidence-v1', 'overall', 0.99),
      'status', 'candidate'
    )),
    'verified_fields', jsonb_build_array(jsonb_build_object(
      'id', '70000000-0000-0000-0000-000000000004',
      'candidate_id', '70000000-0000-0000-0000-000000000003',
      'source_fragment_ids', jsonb_build_array(
        '70000000-0000-0000-0000-000000000002'
      ),
      'raw_text', '123.45',
      'normalized_value', jsonb_build_object('type', 'decimal', 'value', '123.45'),
      'transformations', '[]'::jsonb,
      'verifier', jsonb_build_object(
        'stage', 'field_verification', 'name', 'step1-replay',
        'version', '1', 'configuration_hash', repeat('e', 64)
      ),
      'confidence', jsonb_build_object('version', 'extraction-confidence-v1', 'overall', 0.99)
    )),
    'gaps', jsonb_build_array(jsonb_build_object(
      'id', '70000000-0000-0000-0000-000000000005',
      'gap_key', 'step1-no-source-span:secondary-field',
      'page', 1,
      'bounding_box', jsonb_build_object(
        'x0', 0.3, 'y0', 0.3, 'x1', 0.4, 'y1', 0.4, 'rotation', 0
      ),
      'stage', 'field_verification', 'reason', 'no_source_span',
      'retryable', false, 'attempts', 1,
      'detail', 'Secondary candidate lacked a verifiable source span.',
      'upstream_artifact_ids', jsonb_build_array(
        '70000000-0000-0000-0000-000000000002'
      )
    )),
    'snapshot_members', jsonb_build_array(
      jsonb_build_object(
        'member_kind', 'page', 'page_artifact_id', '70000000-0000-0000-0000-000000000001',
        'dependency_hash', repeat('1', 64), 'sequence', 1
      ),
      jsonb_build_object(
        'member_kind', 'fragment', 'fragment_artifact_id', '70000000-0000-0000-0000-000000000002',
        'dependency_hash', repeat('2', 64), 'sequence', 2
      ),
      jsonb_build_object(
        'member_kind', 'candidate', 'field_candidate_id', '70000000-0000-0000-0000-000000000003',
        'dependency_hash', repeat('3', 64), 'sequence', 3
      ),
      jsonb_build_object(
        'member_kind', 'verified_field', 'verified_field_id', '70000000-0000-0000-0000-000000000004',
        'dependency_hash', repeat('4', 64), 'sequence', 4
      ),
      jsonb_build_object(
        'member_kind', 'gap', 'processing_gap_id', '70000000-0000-0000-0000-000000000005',
        'dependency_hash', repeat('5', 64), 'sequence', 5
      )
    )
  )
);

SET ROLE service_role;
SELECT public.publish_extraction_step1_shadow(payload) AS first_step1_result
FROM step1_replay_payloads WHERE name = 'valid' \gset
SELECT public.publish_extraction_step1_shadow(payload) AS replayed_step1_result
FROM step1_replay_payloads WHERE name = 'valid' \gset
SELECT 1 / CASE WHEN
  (:'first_step1_result'::jsonb->>'source_artifact_id') = :'step1_source_id'
  AND (:'first_step1_result'::jsonb->>'extraction_run_id')
    = '70000000-0000-0000-0000-000000000010'
  AND (:'first_step1_result'::jsonb->>'extraction_snapshot_id')
    = '70000000-0000-0000-0000-000000000011'
  AND (:'first_step1_result'::jsonb->>'reused')::boolean = false
  AND (:'replayed_step1_result'::jsonb->>'source_artifact_id') = :'step1_source_id'
  AND (:'replayed_step1_result'::jsonb->>'extraction_run_id')
    = '70000000-0000-0000-0000-000000000010'
  AND (:'replayed_step1_result'::jsonb->>'extraction_snapshot_id')
    = '70000000-0000-0000-0000-000000000011'
  AND (:'replayed_step1_result'::jsonb->>'reused')::boolean = true
  THEN 1 ELSE 0 END AS step1_rpc_result_and_reuse_ok;
RESET ROLE;

DO $$
DECLARE
  valid_payload jsonb;
  atomic_payload jsonb;
  omitted_member_payload jsonb;
  foreign_member_payload jsonb;
  divergent_field_payload jsonb;
  raw_span_payload jsonb;
  transformation_payload jsonb;
  invalid_gap_box_payload jsonb;
  mixed_role_payload jsonb;
  changed_role_payload jsonb;
  corroboration_text_payload jsonb;
  only_corroboration_payload jsonb;
  unsupported_role_payload jsonb;
  corroboration_geometry_payload jsonb;
  mixed_result jsonb;
  new_manifest_payload jsonb;
  new_source_payload jsonb;
  resolved_source jsonb;
BEGIN
  SELECT payload INTO valid_payload
  FROM step1_replay_payloads WHERE name = 'valid';

  IF (SELECT count(*) FROM public.extraction_runs
      WHERE idempotency_key = 'step1:replay:valid') <> 1
    OR (SELECT count(*) FROM public.extraction_page_artifacts
        WHERE id = '70000000-0000-0000-0000-000000000001') <> 1
    OR (SELECT count(*) FROM public.extraction_fragment_artifacts
        WHERE id = '70000000-0000-0000-0000-000000000002') <> 1
    OR (SELECT count(*) FROM public.extraction_field_candidates
        WHERE id = '70000000-0000-0000-0000-000000000003') <> 1
    OR (SELECT count(*) FROM public.extraction_verified_fields
        WHERE id = '70000000-0000-0000-0000-000000000004') <> 1
    OR (SELECT count(*) FROM public.extraction_processing_gaps
        WHERE id = '70000000-0000-0000-0000-000000000005') <> 1 THEN
    RAISE EXCEPTION 'Step 1 publisher is not idempotent';
  END IF;

  mixed_role_payload := replace(
    valid_payload::text, '70000000-', '7b000000-'
  )::jsonb;
  mixed_role_payload := jsonb_set(
    jsonb_set(
      jsonb_set(
        jsonb_set(
          mixed_role_payload,
          '{idempotency_key}', '"step1:replay:mixed-roles"'::jsonb
        ),
        '{parser_manifest_hash}', to_jsonb(repeat('a', 64))
      ),
      '{content_extraction_fingerprint}', to_jsonb(repeat('b', 64))
    ),
    '{artifact_root_hash}', to_jsonb(repeat('c', 64))
  );
  mixed_role_payload := jsonb_set(
    mixed_role_payload,
    '{fragments}',
    (mixed_role_payload->'fragments') || jsonb_build_array(
      jsonb_set(
        jsonb_set(
          jsonb_set(
            mixed_role_payload#>'{fragments,0}',
            '{id}', '"7b000000-0000-0000-0000-000000000006"'::jsonb
          ),
          '{raw_text}', '"CORROBORATION"'::jsonb
        ),
        '{reading_order}', '2'::jsonb
      )
    )
  );
  mixed_role_payload := jsonb_set(
    jsonb_set(
      jsonb_set(
        mixed_role_payload,
        '{candidates,0,source_fragment_ids}',
        jsonb_build_array(
          '7b000000-0000-0000-0000-000000000002',
          '7b000000-0000-0000-0000-000000000006'
        )
      ),
      '{candidates,0,source_fragment_dependencies}',
      jsonb_build_array(
        jsonb_build_object(
          'fragment_artifact_id', '7b000000-0000-0000-0000-000000000002',
          'dependency_role', 'content'
        ),
        jsonb_build_object(
          'fragment_artifact_id', '7b000000-0000-0000-0000-000000000006',
          'dependency_role', 'corroboration'
        )
      )
    ),
    '{verified_fields,0,source_fragment_ids}',
    jsonb_build_array(
      '7b000000-0000-0000-0000-000000000002',
      '7b000000-0000-0000-0000-000000000006'
    )
  );
  mixed_role_payload := jsonb_set(
    mixed_role_payload,
    '{snapshot_members}',
    (mixed_role_payload->'snapshot_members') || jsonb_build_array(
      jsonb_build_object(
        'member_kind', 'fragment',
        'fragment_artifact_id', '7b000000-0000-0000-0000-000000000006',
        'dependency_hash', repeat('6', 64),
        'sequence', 6
      )
    )
  );

  mixed_result := public.publish_extraction_step1_shadow(mixed_role_payload);
  IF (mixed_result->>'reused')::boolean
    OR (public.publish_extraction_step1_shadow(mixed_role_payload)->>'reused')::boolean
      IS DISTINCT FROM true
    OR (
      SELECT array_agg(dependency_role ORDER BY sequence)
      FROM public.extraction_field_candidate_sources
      WHERE field_candidate_id = '7b000000-0000-0000-0000-000000000003'
    ) IS DISTINCT FROM ARRAY['content', 'corroboration']::text[] THEN
    RAISE EXCEPTION 'mixed dependency roles did not publish and replay exactly';
  END IF;

  changed_role_payload := jsonb_set(
    mixed_role_payload,
    '{candidates,0,source_fragment_dependencies,1,dependency_role}',
    '"content"'::jsonb
  );
  BEGIN
    PERFORM public.publish_extraction_step1_shadow(changed_role_payload);
    RAISE EXCEPTION 'idempotent replay accepted divergent dependency roles';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;

  corroboration_text_payload := replace(
    mixed_role_payload::text, '7b000000-', '7c000000-'
  )::jsonb;
  corroboration_text_payload := jsonb_set(
    jsonb_set(
      jsonb_set(
        jsonb_set(
          jsonb_set(
            corroboration_text_payload,
            '{idempotency_key}', '"step1:replay:corroboration-in-raw"'::jsonb
          ),
          '{parser_manifest_hash}', to_jsonb(repeat('b', 64))
        ),
        '{content_extraction_fingerprint}', to_jsonb(repeat('d', 64))
      ),
      '{artifact_root_hash}', to_jsonb(repeat('e', 64))
    ),
    '{candidates,0,raw_text}', '"123.45CORROBORATION"'::jsonb
  );
  corroboration_text_payload := jsonb_set(
    corroboration_text_payload,
    '{verified_fields,0,raw_text}', '"123.45CORROBORATION"'::jsonb
  );
  BEGIN
    PERFORM public.publish_extraction_step1_shadow(corroboration_text_payload);
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'candidate raw text included corroboration text';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;

  only_corroboration_payload := replace(
    valid_payload::text, '70000000-', '7d000000-'
  )::jsonb;
  only_corroboration_payload := jsonb_set(
    jsonb_set(
      jsonb_set(
        jsonb_set(
          jsonb_set(
            only_corroboration_payload,
            '{idempotency_key}', '"step1:replay:only-corroboration"'::jsonb
          ),
          '{parser_manifest_hash}', to_jsonb(repeat('c', 64))
        ),
        '{content_extraction_fingerprint}', to_jsonb(repeat('1', 64))
      ),
      '{artifact_root_hash}', to_jsonb(repeat('2', 64))
    ),
    '{candidates,0,source_fragment_dependencies,0,dependency_role}',
    '"corroboration"'::jsonb
  );
  BEGIN
    PERFORM public.publish_extraction_step1_shadow(only_corroboration_payload);
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'candidate with only corroboration fragments succeeded';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;

  unsupported_role_payload := replace(
    valid_payload::text, '70000000-', '7e000000-'
  )::jsonb;
  unsupported_role_payload := jsonb_set(
    jsonb_set(
      jsonb_set(
        jsonb_set(
          jsonb_set(
            unsupported_role_payload,
            '{idempotency_key}', '"step1:replay:unsupported-role"'::jsonb
          ),
          '{parser_manifest_hash}', to_jsonb(repeat('d', 64))
        ),
        '{content_extraction_fingerprint}', to_jsonb(repeat('3', 64))
      ),
      '{artifact_root_hash}', to_jsonb(repeat('4', 64))
    ),
    '{candidates,0,source_fragment_dependencies,0,dependency_role}',
    '"unsupported"'::jsonb
  );
  BEGIN
    PERFORM public.publish_extraction_step1_shadow(unsupported_role_payload);
    RAISE EXCEPTION 'unsupported dependency role succeeded';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;

  corroboration_geometry_payload := replace(
    mixed_role_payload::text, '7b000000-', '7f000000-'
  )::jsonb;
  corroboration_geometry_payload := jsonb_set(
    jsonb_set(
      jsonb_set(
        jsonb_set(
          jsonb_set(
            corroboration_geometry_payload,
            '{idempotency_key}', '"step1:replay:corroboration-geometry"'::jsonb
          ),
          '{parser_manifest_hash}', to_jsonb(repeat('e', 64))
        ),
        '{content_extraction_fingerprint}', to_jsonb(repeat('5', 64))
      ),
      '{artifact_root_hash}', to_jsonb(repeat('6', 64))
    ),
    '{fragments,1,bounding_box,x1}', '1.1'::jsonb
  );
  BEGIN
    PERFORM public.publish_extraction_step1_shadow(corroboration_geometry_payload);
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'invalid corroboration geometry succeeded';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;

  IF EXISTS (
    SELECT 1 FROM public.extraction_runs
    WHERE idempotency_key IN (
      'step1:replay:corroboration-in-raw',
      'step1:replay:only-corroboration',
      'step1:replay:unsupported-role',
      'step1:replay:corroboration-geometry'
    )
  ) THEN
    RAISE EXCEPTION 'dependency-role rejection left a partial graph';
  END IF;

  omitted_member_payload := replace(
    valid_payload::text, '70000000-', '75000000-'
  )::jsonb;
  omitted_member_payload := jsonb_set(
    jsonb_set(
      jsonb_set(
        omitted_member_payload #- '{snapshot_members,2}',
        '{idempotency_key}', '"step1:replay:omitted-member"'::jsonb
      ),
      '{content_extraction_fingerprint}', to_jsonb(repeat('a', 64))
    ),
    '{artifact_root_hash}', to_jsonb(repeat('b', 64))
  );
  BEGIN
    PERFORM public.publish_extraction_step1_shadow(omitted_member_payload);
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'Step 1 snapshot omitted an inserted artifact';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;
  IF EXISTS (
    SELECT 1 FROM public.extraction_runs
    WHERE idempotency_key = 'step1:replay:omitted-member'
  ) THEN
    RAISE EXCEPTION 'omitted-member Step 1 rejection left partial records';
  END IF;

  foreign_member_payload := replace(
    valid_payload::text, '70000000-', '76000000-'
  )::jsonb;
  foreign_member_payload := jsonb_set(
    jsonb_set(
      jsonb_set(
        jsonb_set(
          foreign_member_payload,
          '{idempotency_key}', '"step1:replay:foreign-member"'::jsonb
        ),
        '{content_extraction_fingerprint}', to_jsonb(repeat('c', 64))
      ),
      '{artifact_root_hash}', to_jsonb(repeat('d', 64))
    ),
    '{snapshot_members,0,page_artifact_id}',
    '"70000000-0000-0000-0000-000000000001"'::jsonb
  );
  BEGIN
    PERFORM public.publish_extraction_step1_shadow(foreign_member_payload);
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'Step 1 snapshot included an artifact outside its run';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;
  IF EXISTS (
    SELECT 1 FROM public.extraction_runs
    WHERE idempotency_key = 'step1:replay:foreign-member'
  ) THEN
    RAISE EXCEPTION 'foreign-member Step 1 rejection left partial records';
  END IF;

  divergent_field_payload := replace(
    valid_payload::text, '70000000-', '77000000-'
  )::jsonb;
  divergent_field_payload := jsonb_set(
    jsonb_set(
      jsonb_set(
        jsonb_set(
          divergent_field_payload,
          '{idempotency_key}', '"step1:replay:divergent-field"'::jsonb
        ),
        '{content_extraction_fingerprint}', to_jsonb(repeat('e', 64))
      ),
      '{artifact_root_hash}', to_jsonb(repeat('f', 64))
    ),
    '{verified_fields,0,raw_text}', '"different"'::jsonb
  );
  BEGIN
    PERFORM public.publish_extraction_step1_shadow(divergent_field_payload);
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'Step 1 verified field diverged from its candidate';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;
  IF EXISTS (
    SELECT 1 FROM public.extraction_runs
    WHERE idempotency_key = 'step1:replay:divergent-field'
  ) THEN
    RAISE EXCEPTION 'divergent-field Step 1 rejection left partial records';
  END IF;

  raw_span_payload := replace(
    valid_payload::text, '70000000-', '78000000-'
  )::jsonb;
  raw_span_payload := jsonb_set(
    jsonb_set(
      jsonb_set(
        jsonb_set(
          jsonb_set(
            raw_span_payload,
            '{idempotency_key}', '"step1:replay:raw-span"'::jsonb
          ),
          '{content_extraction_fingerprint}', to_jsonb(repeat('1', 64))
        ),
        '{artifact_root_hash}', to_jsonb(repeat('2', 64))
      ),
      '{candidates,0,raw_text}', '"different"'::jsonb
    ),
    '{verified_fields,0,raw_text}', '"different"'::jsonb
  );
  BEGIN
    PERFORM public.publish_extraction_step1_shadow(raw_span_payload);
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'Step 1 candidate raw text diverged from ordered fragments';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;

  transformation_payload := replace(
    valid_payload::text, '70000000-', '79000000-'
  )::jsonb;
  transformation_payload := jsonb_set(
    jsonb_set(
      jsonb_set(
        transformation_payload,
        '{idempotency_key}', '"step1:replay:transformation-trace"'::jsonb
      ),
      '{content_extraction_fingerprint}', to_jsonb(repeat('3', 64))
    ),
    '{artifact_root_hash}', to_jsonb(repeat('4', 64))
  );
  transformation_payload := jsonb_set(
    jsonb_set(
      transformation_payload,
      '{candidates,0,transformations}',
      jsonb_build_array(jsonb_build_object(
        'sequence', 1,
        'operation', 'join_ordered_fragments',
        'implementation_version', '1',
        'input_sha256', repeat('0', 64),
        'output_sha256',
          encode(sha256(convert_to('123.45', 'UTF8')), 'hex'),
        'input_text', '123.45',
        'output_text', '123.45',
        'lossless', true,
        'rationale', 'integration test'
      ))
    ),
    '{verified_fields,0,transformations}',
    jsonb_build_array(jsonb_build_object(
      'sequence', 1,
      'operation', 'join_ordered_fragments',
      'implementation_version', '1',
      'input_sha256', repeat('0', 64),
      'output_sha256', encode(sha256(convert_to('123.45', 'UTF8')), 'hex'),
      'input_text', '123.45',
      'output_text', '123.45',
      'lossless', true,
      'rationale', 'integration test'
    ))
  );
  BEGIN
    PERFORM public.publish_extraction_step1_shadow(transformation_payload);
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'Step 1 accepted an inconsistent transformation trace';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;

  invalid_gap_box_payload := replace(
    valid_payload::text, '70000000-', '7a000000-'
  )::jsonb;
  invalid_gap_box_payload := jsonb_set(
    jsonb_set(
      jsonb_set(
        jsonb_set(
          invalid_gap_box_payload,
          '{idempotency_key}', '"step1:replay:invalid-gap-box"'::jsonb
        ),
        '{content_extraction_fingerprint}', to_jsonb(repeat('5', 64))
      ),
      '{artifact_root_hash}', to_jsonb(repeat('6', 64))
    ),
    '{gaps,0,bounding_box,x1}', '1.1'::jsonb
  );
  BEGIN
    PERFORM public.publish_extraction_step1_shadow(invalid_gap_box_payload);
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'Step 1 accepted an invalid normalized gap box';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;

  BEGIN
    PERFORM public.publish_extraction_step1_shadow(
      jsonb_set(valid_payload, '{artifact_root_hash}', to_jsonb(repeat('f', 64)))
    );
    RAISE EXCEPTION 'divergent Step 1 idempotency reuse unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;

  -- Give the atomicity case fresh identities so it fails only after the run,
  -- page, fragment, and candidate inserts have executed.
  atomic_payload := replace(
    replace(
      replace(
        replace(
          replace(
            replace(
              replace(
                replace(valid_payload::text,
                  'step1:replay:valid', 'step1:replay:atomic'),
                repeat('7', 64), repeat('c', 64)),
              repeat('8', 64), repeat('d', 64)),
            repeat('9', 64), repeat('e', 64)),
          '70000000-0000-0000-0000-000000000001',
          '71000000-0000-0000-0000-000000000001'),
        '70000000-0000-0000-0000-000000000002',
        '71000000-0000-0000-0000-000000000002'),
      '70000000-0000-0000-0000-000000000003',
      '71000000-0000-0000-0000-000000000003'),
    '70000000-0000-0000-0000-000000000004',
    '71000000-0000-0000-0000-000000000004')::jsonb;
  atomic_payload := replace(
    atomic_payload::text,
    '70000000-0000-0000-0000-000000000005',
    '71000000-0000-0000-0000-000000000005'
  )::jsonb;
  atomic_payload := replace(
    replace(
      atomic_payload::text,
      '70000000-0000-0000-0000-000000000010',
      '71000000-0000-0000-0000-000000000010'
    ),
    '70000000-0000-0000-0000-000000000011',
    '71000000-0000-0000-0000-000000000011'
  )::jsonb;
  atomic_payload := jsonb_set(
    jsonb_set(
      atomic_payload,
      '{candidates,0,source_fragment_ids,0}',
      '"71000000-0000-0000-0000-000000000099"'::jsonb
    ),
    '{candidates,0,source_fragment_dependencies,0,fragment_artifact_id}',
    '"71000000-0000-0000-0000-000000000099"'::jsonb
  );

  BEGIN
    PERFORM public.publish_extraction_step1_shadow(atomic_payload);
    RAISE EXCEPTION 'invalid Step 1 dependency unexpectedly succeeded';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;
  IF EXISTS (
    SELECT 1 FROM public.extraction_runs
    WHERE idempotency_key = 'step1:replay:atomic'
  ) OR EXISTS (
    SELECT 1 FROM public.extraction_page_artifacts
    WHERE id = '71000000-0000-0000-0000-000000000001'
  ) OR EXISTS (
    SELECT 1 FROM public.extraction_fragment_artifacts
    WHERE id = '71000000-0000-0000-0000-000000000002'
  ) OR EXISTS (
    SELECT 1 FROM public.extraction_field_candidates
    WHERE id = '71000000-0000-0000-0000-000000000003'
  ) THEN
    RAISE EXCEPTION 'failed Step 1 publication left partial records';
  END IF;

  new_manifest_payload := replace(
    valid_payload::text, '70000000-', '73000000-'
  )::jsonb;
  new_manifest_payload := jsonb_set(
    jsonb_set(
      jsonb_set(
        jsonb_set(
          new_manifest_payload,
          '{idempotency_key}', '"step1:replay:new-manifest"'::jsonb
        ),
        '{parser_manifest_hash}', to_jsonb(repeat('3', 64))
      ),
      '{content_extraction_fingerprint}', to_jsonb(repeat('4', 64))
    ),
    '{artifact_root_hash}', to_jsonb(repeat('5', 64))
  );
  PERFORM public.publish_extraction_step1_shadow(new_manifest_payload);
  IF NOT EXISTS (
    SELECT 1 FROM public.extraction_snapshots
    WHERE id = '73000000-0000-0000-0000-000000000011'
      AND parser_manifest_hash = repeat('3', 64)
  ) THEN
    RAISE EXCEPTION 'Step 1 new-manifest snapshot was not published';
  END IF;

  resolved_source := public.resolve_extraction_step1_source(jsonb_build_object(
    'organization_id', '10000000-0000-0000-0000-000000000001',
    'source_document_id', '20000000-0000-0000-0000-000000000001',
    'source_sha256', repeat('4', 64),
    'storage_object_version', 'step1-object:2',
    'media_type_sniffed', 'application/pdf',
    'byte_length', 201
  ));
  new_source_payload := replace(
    valid_payload::text, '70000000-', '74000000-'
  )::jsonb;
  new_source_payload := jsonb_set(
    jsonb_set(
      jsonb_set(
        jsonb_set(
          jsonb_set(
            jsonb_set(
              new_source_payload,
              '{idempotency_key}', '"step1:replay:new-source"'::jsonb
            ),
            '{content_extraction_fingerprint}', to_jsonb(repeat('6', 64))
          ),
          '{artifact_root_hash}', to_jsonb(repeat('a', 64))
        ),
        '{source_artifact_id}', resolved_source->'source_artifact_id'
      ),
      '{source_sha256}', to_jsonb(repeat('4', 64))
    ),
    '{completed_at}', '"2026-07-24T00:00:03Z"'::jsonb
  );
  PERFORM public.publish_extraction_step1_shadow(new_source_payload);
  IF NOT EXISTS (
    SELECT 1 FROM public.extraction_snapshots
    WHERE id = '74000000-0000-0000-0000-000000000011'
      AND source_artifact_id = (resolved_source->>'source_artifact_id')::uuid
  ) THEN
    RAISE EXCEPTION 'Step 1 new-source snapshot was not published';
  END IF;
  PERFORM public.publish_extraction_step1_shadow(jsonb_set(
    new_manifest_payload,
    '{idempotency_key}',
    '"step1:replay:stale-semantic-retry"'::jsonb
  ));
  IF NOT EXISTS (
    SELECT 1
    FROM public.document_extraction_snapshot_assignments
    WHERE organization_id = '10000000-0000-0000-0000-000000000001'
      AND source_document_id = '20000000-0000-0000-0000-000000000001'
      AND source_artifact_id = (resolved_source->>'source_artifact_id')::uuid
      AND extraction_snapshot_id = '74000000-0000-0000-0000-000000000011'
      AND activation_mode = 'shadow'
  ) THEN
    RAISE EXCEPTION 'older Step 1 retry replaced the newer shadow assignment';
  END IF;

  BEGIN
    PERFORM public.resolve_extraction_step1_source(jsonb_build_object(
      'organization_id', '10000000-0000-0000-0000-000000000001',
      'source_document_id', '20000000-0000-0000-0000-000000000001',
      'source_sha256', repeat('4', 64),
      'storage_object_version', 'step1-object:2',
      'media_type_sniffed', 'application/pdf',
      'byte_length', 999
    ));
    RAISE EXCEPTION 'divergent Step 1 source metadata unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;

  BEGIN
    PERFORM public.publish_extraction_step1_shadow(
      jsonb_set(
        valid_payload,
        '{organization_id}',
        '"10000000-0000-0000-0000-000000000002"'::jsonb
      )
    );
    RAISE EXCEPTION 'cross-tenant Step 1 publication unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.canonical_document_facts)
    OR (SELECT count(*) FROM public.document_projection_stamps) <> 1 THEN
    RAISE EXCEPTION 'Step 1 shadow publication changed canonical or projection truth';
  END IF;
END;
$$;
RESET ROLE;

DO $$
DECLARE
  base_payload jsonb;
  step3_payload jsonb;
  parser_identity jsonb := jsonb_build_object(
    'stage', 'layout', 'name', 'step3-replay',
    'version', '1', 'configuration_hash', repeat('3', 64)
  );
  source_id text;
BEGIN
  SELECT payload INTO base_payload
  FROM public.step1_replay_payloads WHERE name = 'valid';
  source_id := base_payload->>'source_artifact_id';
  step3_payload := replace(
    base_payload::text, '70000000-', '7d000000-'
  )::jsonb || jsonb_build_object(
    'parser_manifest', jsonb_build_object(
      'artifact_schema_version', 'extraction-artifact-v1',
      'step', 'phase3-step3-nonempty-replay'
    ),
    'parser_manifest_hash', repeat('3', 63) || 'a',
    'idempotency_key', 'step3:replay:valid-nonempty',
    'content_extraction_fingerprint', repeat('4', 64),
    'artifact_root_hash', repeat('5', 64)
  );
  step3_payload := step3_payload || jsonb_build_object(
    'fragments', (step3_payload->'fragments') || jsonb_build_array(
      jsonb_build_object(
        'id', '7d000000-0000-0000-0000-000000000025',
        'page_artifact_id', '7d000000-0000-0000-0000-000000000001',
        'kind', 'token', 'page', 1,
        'bounding_box', jsonb_build_object(
          'x0', 0.1, 'y0', 0.105, 'x1', 0.35, 'y1', 0.205, 'rotation', 0
        ),
        'raw_text', 'USD', 'parser', parser_identity,
        'recognition_confidence', 0.99, 'reading_order', 1,
        'artifact_data', '{}'::jsonb
      ),
      jsonb_build_object(
        'id', '7d000000-0000-0000-0000-000000000026',
        'page_artifact_id', '7d000000-0000-0000-0000-000000000001',
        'kind', 'token', 'page', 1,
        'bounding_box', jsonb_build_object(
          'x0', 0.1, 'y0', 0.25, 'x1', 0.25, 'y1', 0.3, 'rotation', 0
        ),
        'raw_text', 'Total', 'parser', parser_identity,
        'recognition_confidence', 0.99, 'reading_order', 3,
        'artifact_data', '{}'::jsonb
      ),
      jsonb_build_object(
        'id', '7d000000-0000-0000-0000-000000000020',
        'page_artifact_id', '7d000000-0000-0000-0000-000000000001',
        'kind', 'cell', 'page', 1,
        'bounding_box', jsonb_build_object(
          'x0', 0.1, 'y0', 0.1, 'x1', 0.35, 'y1', 0.3, 'rotation', 0
        ),
        'raw_text', E'123.45 USD\nTotal', 'parser', parser_identity,
        'recognition_confidence', 0.99, 'reading_order', 4,
        'artifact_data', jsonb_build_object(
          'structure', 'ordinary', 'content_token_ids',
          jsonb_build_array(
            '7d000000-0000-0000-0000-000000000002',
            '7d000000-0000-0000-0000-000000000025',
            '7d000000-0000-0000-0000-000000000026'
          ),
          'line_break_offsets', jsonb_build_array(10),
          'reconstruction_policy', jsonb_build_object(
            'name', 'generic-geometric-table-reconstruction',
            'version', 'v2', 'row_center_tolerance', 0.018
          )
        )
      ),
      jsonb_build_object(
        'id', '7d000000-0000-0000-0000-000000000021',
        'page_artifact_id', '7d000000-0000-0000-0000-000000000001',
        'kind', 'region', 'page', 1,
        'bounding_box', jsonb_build_object(
          'x0', 0.1, 'y0', 0.2, 'x1', 0.3, 'y1', 0.3, 'rotation', 0
        ),
        'raw_text', '123.45', 'parser', parser_identity,
        'recognition_confidence', null, 'reading_order', 3,
        'artifact_data', jsonb_build_object('region_role', 'table_row')
      ),
      jsonb_build_object(
        'id', '7d000000-0000-0000-0000-000000000022',
        'page_artifact_id', '7d000000-0000-0000-0000-000000000001',
        'kind', 'region', 'page', 1,
        'bounding_box', jsonb_build_object(
          'x0', 0.1, 'y0', 0.2, 'x1', 0.4, 'y1', 0.4, 'rotation', 0
        ),
        'raw_text', '123.45', 'parser', parser_identity,
        'recognition_confidence', null, 'reading_order', 4,
        'artifact_data', jsonb_build_object('region_role', 'table')
      ),
      jsonb_build_object(
        'id', '7d000000-0000-0000-0000-000000000023',
        'page_artifact_id', '7d000000-0000-0000-0000-000000000001',
        'kind', 'region', 'page', 1,
        'bounding_box', jsonb_build_object(
          'x0', 0.1, 'y0', 0.45, 'x1', 0.4, 'y1', 0.65, 'rotation', 0
        ),
        'raw_text', '123.45', 'parser', parser_identity,
        'recognition_confidence', null, 'reading_order', 5,
        'artifact_data', jsonb_build_object('region_role', 'table')
      ),
      jsonb_build_object(
        'id', '7d000000-0000-0000-0000-000000000024',
        'page_artifact_id', '7d000000-0000-0000-0000-000000000001',
        'kind', 'region', 'page', 1,
        'bounding_box', jsonb_build_object(
          'x0', 0.1, 'y0', 0.1, 'x1', 0.2, 'y1', 0.2, 'rotation', 0
        ),
        'raw_text', '123.45', 'parser', parser_identity,
        'recognition_confidence', 0.99, 'reading_order', 6,
        'artifact_data', jsonb_build_object('region_role', 'candidate')
      )
    ),
    'fragment_dependencies', jsonb_build_array(
      jsonb_build_object(
        'fragment_artifact_id', '7d000000-0000-0000-0000-000000000020',
        'dependency_fragment_ids', jsonb_build_array(
          '7d000000-0000-0000-0000-000000000002',
          '7d000000-0000-0000-0000-000000000025',
          '7d000000-0000-0000-0000-000000000026'
        )
      ),
      jsonb_build_object(
        'fragment_artifact_id', '7d000000-0000-0000-0000-000000000021',
        'dependency_fragment_ids', jsonb_build_array(
          '7d000000-0000-0000-0000-000000000020'
        )
      ),
      jsonb_build_object(
        'fragment_artifact_id', '7d000000-0000-0000-0000-000000000022',
        'dependency_fragment_ids', jsonb_build_array(
          '7d000000-0000-0000-0000-000000000021'
        )
      ),
      jsonb_build_object(
        'fragment_artifact_id', '7d000000-0000-0000-0000-000000000023',
        'dependency_fragment_ids', jsonb_build_array(
          '7d000000-0000-0000-0000-000000000021'
        )
      ),
      jsonb_build_object(
        'fragment_artifact_id', '7d000000-0000-0000-0000-000000000024',
        'dependency_fragment_ids', jsonb_build_array(
          '7d000000-0000-0000-0000-000000000002'
        )
      )
    ),
    'continuation_links', jsonb_build_array(jsonb_build_object(
      'id', '7d000000-0000-0000-0000-000000000030',
      'parser', parser_identity,
      'from_segment_id', '7d000000-0000-0000-0000-000000000022',
      'to_segment_id', '7d000000-0000-0000-0000-000000000023',
      'basis', jsonb_build_object('version', 'continuation-v1'),
      'score', jsonb_build_object('value', 0.9),
      'decision', 'linked',
      'basis_fragments', jsonb_build_array(
        jsonb_build_object(
          'basis_kind', 'column_band_similarity',
          'fragment_artifact_id', '7d000000-0000-0000-0000-000000000022',
          'sequence', 1
        ),
        jsonb_build_object(
          'basis_kind', 'edge_proximity',
          'fragment_artifact_id', '7d000000-0000-0000-0000-000000000023',
          'sequence', 1
        )
      )
    )),
    'table_chains', jsonb_build_array(
      jsonb_build_object(
        'id', '7d000000-0000-0000-0000-000000000031',
        'parser', parser_identity, 'completeness', 'partial',
        'segment_ids', jsonb_build_array(
          '7d000000-0000-0000-0000-000000000022',
          '7d000000-0000-0000-0000-000000000023'
        ),
        'continuation_link_ids', jsonb_build_array(
          '7d000000-0000-0000-0000-000000000030'
        ),
        'gap_ids', jsonb_build_array(
          '7d000000-0000-0000-0000-000000000005'
        )
      ),
      jsonb_build_object(
        'id', '7d000000-0000-0000-0000-000000000032',
        'parser', parser_identity, 'completeness', 'complete',
        'segment_ids', jsonb_build_array(
          '7d000000-0000-0000-0000-000000000023'
        ),
        'continuation_link_ids', '[]'::jsonb, 'gap_ids', '[]'::jsonb
      )
    ),
    'table_sections', jsonb_build_array(jsonb_build_object(
      'id', '7d000000-0000-0000-0000-000000000033',
      'parser', parser_identity,
      'table_chain_id', '7d000000-0000-0000-0000-000000000031',
      'header_row_id', '7d000000-0000-0000-0000-000000000021',
      'sequence', 1,
      'member_row_ids', jsonb_build_array(
        '7d000000-0000-0000-0000-000000000021'
      ),
      'child_table_chain_ids', jsonb_build_array(
        '7d000000-0000-0000-0000-000000000032'
      )
    )),
    'arbitration_decisions', jsonb_build_array(jsonb_build_object(
      'id', '7d000000-0000-0000-0000-000000000034',
      'parser', parser_identity,
      'page_artifact_id', '7d000000-0000-0000-0000-000000000001',
      'physical_region_id', '7d000000-0000-0000-0000-000000000024',
      'processing_gap_id', null,
      'agreement', null, 'decision', 'single_source',
      'diagnostics', '[]'::jsonb,
      'candidates', jsonb_build_array(jsonb_build_object(
        'candidate_fragment_id', '7d000000-0000-0000-0000-000000000024',
        'disposition', 'accepted', 'sequence', 1
      ))
    )),
    'interpretation_snapshot', jsonb_build_object(
      'id', '7d000000-0000-0000-0000-000000000040',
      'interpreter_manifest_hash', repeat('6', 64),
      'entity_resolver_version', 'not-applicable-step3',
      'effective_truth_set_hash', repeat('7', 64),
      'status', 'partial', 'output_root_hash', repeat('8', 64),
      'published_at', '2026-07-27T00:00:01Z'
    ),
    'semantic_column_mappings', jsonb_build_array(jsonb_build_object(
      'id', '7d000000-0000-0000-0000-000000000041',
      'table_chain_id', '7d000000-0000-0000-0000-000000000031',
      'column_index', 0, 'domain_role', 'quantity',
      'assessment', jsonb_build_object('rule', 'quantity-v1'),
      'status', 'resolved',
      'interpretation_rule_id', 'semantic-column-role',
      'interpretation_rule_version', '1',
      'header_verified_field_ids', '[]'::jsonb,
      'cell_verified_field_ids', jsonb_build_array(
        '7d000000-0000-0000-0000-000000000004'
      )
    )),
    'interpretation_records', jsonb_build_array(
      jsonb_build_object(
        'id', '7d000000-0000-0000-0000-000000000042',
        'record_type', 'semantic_column_mapping',
        'semantic_column_mapping_id', '7d000000-0000-0000-0000-000000000041',
        'record_data', '{}'::jsonb, 'sequence', 1
      ),
      jsonb_build_object(
        'id', '7d000000-0000-0000-0000-000000000043',
        'record_type', 'gap',
        'processing_gap_id', '7d000000-0000-0000-0000-000000000005',
        'record_data', jsonb_build_object('reason', 'table_structure_unresolved'),
        'sequence', 2
      )
    )
  );
  -- The first two same-line tokens deliberately share x0 while center-y and
  -- reading order disagree. SQL must match the TypeScript stable ordering.
  step3_payload := jsonb_set(
    step3_payload, '{fragments,0,reading_order}', '10'::jsonb
  );
  step3_payload := step3_payload || jsonb_build_object(
    'snapshot_members', (step3_payload->'snapshot_members') || jsonb_build_array(
      jsonb_build_object(
        'member_kind', 'fragment',
        'fragment_artifact_id', '7d000000-0000-0000-0000-000000000025',
        'dependency_hash', repeat('a', 64), 'sequence', 6
      ),
      jsonb_build_object(
        'member_kind', 'fragment',
        'fragment_artifact_id', '7d000000-0000-0000-0000-000000000026',
        'dependency_hash', repeat('b', 64), 'sequence', 7
      ),
      jsonb_build_object(
        'member_kind', 'fragment',
        'fragment_artifact_id', '7d000000-0000-0000-0000-000000000020',
        'dependency_hash', repeat('c', 64), 'sequence', 8
      ),
      jsonb_build_object(
        'member_kind', 'fragment',
        'fragment_artifact_id', '7d000000-0000-0000-0000-000000000021',
        'dependency_hash', repeat('d', 64), 'sequence', 9
      ),
      jsonb_build_object(
        'member_kind', 'fragment',
        'fragment_artifact_id', '7d000000-0000-0000-0000-000000000022',
        'dependency_hash', repeat('e', 64), 'sequence', 10
      ),
      jsonb_build_object(
        'member_kind', 'fragment',
        'fragment_artifact_id', '7d000000-0000-0000-0000-000000000023',
        'dependency_hash', repeat('f', 64), 'sequence', 11
      ),
      jsonb_build_object(
        'member_kind', 'fragment',
        'fragment_artifact_id', '7d000000-0000-0000-0000-000000000024',
        'dependency_hash', repeat('0', 64), 'sequence', 12
      ),
      jsonb_build_object(
        'member_kind', 'continuation_link',
        'continuation_link_id', '7d000000-0000-0000-0000-000000000030',
        'dependency_hash', repeat('1', 64), 'sequence', 13
      ),
      jsonb_build_object(
        'member_kind', 'table_chain',
        'table_chain_id', '7d000000-0000-0000-0000-000000000031',
        'dependency_hash', repeat('2', 64), 'sequence', 14
      ),
      jsonb_build_object(
        'member_kind', 'table_chain',
        'table_chain_id', '7d000000-0000-0000-0000-000000000032',
        'dependency_hash', repeat('3', 64), 'sequence', 15
      ),
      jsonb_build_object(
        'member_kind', 'table_section',
        'table_section_id', '7d000000-0000-0000-0000-000000000033',
        'dependency_hash', repeat('4', 64), 'sequence', 16
      ),
      jsonb_build_object(
        'member_kind', 'arbitration_decision',
        'arbitration_decision_id', '7d000000-0000-0000-0000-000000000034',
        'dependency_hash', repeat('5', 64), 'sequence', 17
      )
    )
  );
  INSERT INTO public.step1_replay_payloads(name, payload)
  VALUES ('step3_valid_nonempty', step3_payload);
END;
$$;

SET request.jwt.claim.role = 'service_role';
SET ROLE service_role;
SELECT public.publish_extraction_step1_shadow(payload)
FROM public.step1_replay_payloads
WHERE name = 'step3_valid_nonempty';
RESET ROLE;

DO $$
DECLARE
  valid_payload jsonb;
  invalid_payload jsonb;
  prefix text;
  invalid_idempotency text;
  mutation text;
  mutation_index integer := 0;
BEGIN
  SELECT payload INTO valid_payload
  FROM public.step1_replay_payloads
  WHERE name = 'step3_valid_nonempty';

  -- Identical replay must reuse the complete graph.
  PERFORM public.publish_extraction_step1_shadow(valid_payload);

  -- Divergence under the same idempotency identity must reject without
  -- replacing the receipt or changing the already-complete Step 3 graph.
  invalid_payload := jsonb_set(
    valid_payload, '{fragments,3,raw_text}', '"divergent replay"'::jsonb
  );
  BEGIN
    PERFORM public.publish_extraction_step1_shadow(invalid_payload);
    RAISE EXCEPTION 'divergent Step 3 cell replay unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;
  IF (
    SELECT count(*) FROM public.extraction_step3_publication_receipts
    WHERE extraction_run_id = '7d000000-0000-0000-0000-000000000010'
  ) <> 1 OR (
    SELECT count(*) FROM public.extraction_fragment_artifacts
    WHERE extraction_run_id = '7d000000-0000-0000-0000-000000000010'
      AND kind = 'cell'
      AND raw_text = E'123.45 USD\nTotal'
  ) <> 1 THEN
    RAISE EXCEPTION 'divergent Step 3 replay changed the persisted graph or receipt';
  END IF;

  FOREACH mutation IN ARRAY ARRAY[
    'altered_raw_text',
    'altered_token_order',
    'missing_token',
    'foreign_run_token',
    'duplicate_token',
    'invalid_line_break_offsets'
  ] LOOP
    mutation_index := mutation_index + 1;
    prefix := '9' || mutation_index::text || '000000-';
    invalid_idempotency := 'step3:cell-reconstruction:' || mutation;
    invalid_payload := replace(valid_payload::text, '7d000000-', prefix)::jsonb
      || jsonb_build_object(
        'parser_manifest', jsonb_build_object(
          'artifact_schema_version', 'extraction-artifact-v1',
          'step', 'phase3-step3-cell-reconstruction-' || mutation
        ),
        'parser_manifest_hash', repeat(mutation_index::text, 64),
        'idempotency_key', invalid_idempotency,
        'content_extraction_fingerprint', repeat((mutation_index + 1)::text, 64),
        'artifact_root_hash', repeat((mutation_index + 2)::text, 64)
      );
    IF mutation = 'altered_raw_text' THEN
      invalid_payload := jsonb_set(
        invalid_payload, '{fragments,3,raw_text}', '"divergent"'::jsonb
      );
    ELSIF mutation = 'altered_token_order' THEN
      invalid_payload := jsonb_set(
        invalid_payload, '{fragment_dependencies,0,dependency_fragment_ids}',
        jsonb_build_array(
          prefix || '0000-0000-0000-000000000025',
          prefix || '0000-0000-0000-000000000002',
          prefix || '0000-0000-0000-000000000026'
        )
      );
    ELSIF mutation = 'missing_token' THEN
      invalid_payload := jsonb_set(
        invalid_payload, '{fragment_dependencies,0,dependency_fragment_ids}',
        jsonb_build_array(
          prefix || '0000-0000-0000-000000000002',
          prefix || '0000-0000-0000-000000000025'
        )
      );
    ELSIF mutation = 'foreign_run_token' THEN
      invalid_payload := jsonb_set(
        invalid_payload, '{fragment_dependencies,0,dependency_fragment_ids,1}',
        '"7d000000-0000-0000-0000-000000000025"'::jsonb
      );
    ELSIF mutation = 'duplicate_token' THEN
      invalid_payload := jsonb_set(
        invalid_payload, '{fragment_dependencies,0,dependency_fragment_ids,1}',
        to_jsonb(prefix || '0000-0000-0000-000000000002')
      );
    ELSE
      invalid_payload := jsonb_set(
        invalid_payload, '{fragments,3,artifact_data,line_break_offsets}',
        jsonb_build_array(9)
      );
    END IF;

    BEGIN
      PERFORM public.publish_extraction_step1_shadow(invalid_payload);
      SET CONSTRAINTS ALL IMMEDIATE;
      RAISE EXCEPTION 'invalid Step 3 cell reconstruction unexpectedly succeeded: %',
        mutation;
    EXCEPTION WHEN SQLSTATE '23514' THEN
      NULL;
    END;
    IF EXISTS (
      SELECT 1 FROM public.extraction_runs
      WHERE idempotency_key = invalid_idempotency
    ) OR EXISTS (
      SELECT 1 FROM public.extraction_step3_publication_receipts receipt
      JOIN public.extraction_runs run ON run.id = receipt.extraction_run_id
      WHERE run.idempotency_key = invalid_idempotency
    ) THEN
      RAISE EXCEPTION 'invalid Step 3 cell reconstruction left a partial graph: %',
        mutation;
    END IF;
  END LOOP;

  -- Persistence closure independently rejects a valid-UUID authored/foreign
  -- stand-in that was never dependency-verified into this snapshot.
  invalid_payload := replace(valid_payload::text, '7d000000-', '98000000-')::jsonb
    || jsonb_build_object(
      'parser_manifest', jsonb_build_object(
        'artifact_schema_version', 'extraction-artifact-v1',
        'step', 'phase3-step3-quarantine-closure'
      ),
      'parser_manifest_hash', repeat('8', 64),
      'idempotency_key', 'step3:quarantine:foreign-verified-field',
      'content_extraction_fingerprint', repeat('9', 64),
      'artifact_root_hash', repeat('a', 64)
    );
  invalid_payload := jsonb_set(
    invalid_payload,
    '{semantic_column_mappings,0,cell_verified_field_ids,0}',
    '"89000000-0000-0000-0000-000000000001"'::jsonb
  );
  BEGIN
    PERFORM public.publish_extraction_step1_shadow(invalid_payload);
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'unverified authored-row stand-in unexpectedly satisfied mapping closure';
  EXCEPTION
    WHEN foreign_key_violation OR check_violation THEN NULL;
  END;
  IF EXISTS (
    SELECT 1 FROM public.extraction_runs
    WHERE idempotency_key = 'step3:quarantine:foreign-verified-field'
  ) THEN
    RAISE EXCEPTION 'quarantine persistence rejection left a partial Step 3 graph';
  END IF;
END;
$$;

DO $$
BEGIN
  IF (SELECT count(*) FROM public.extraction_table_continuation_links
      WHERE extraction_run_id = '7d000000-0000-0000-0000-000000000010') <> 1
    OR (SELECT count(*) FROM public.extraction_table_chains
        WHERE extraction_run_id = '7d000000-0000-0000-0000-000000000010') <> 2
    OR (SELECT count(*) FROM public.extraction_table_sections
        WHERE extraction_run_id = '7d000000-0000-0000-0000-000000000010') <> 1
    OR (SELECT count(*) FROM public.extraction_arbitration_decisions
        WHERE extraction_run_id = '7d000000-0000-0000-0000-000000000010') <> 1
    OR (SELECT count(*) FROM public.semantic_column_mappings
        WHERE interpretation_snapshot_id =
          '7d000000-0000-0000-0000-000000000040') <> 1
    OR (SELECT count(*) FROM public.semantic_column_mapping_fields
        WHERE interpretation_snapshot_id =
          '7d000000-0000-0000-0000-000000000040') <> 1 THEN
    RAISE EXCEPTION 'valid nonempty Step 3 graph did not publish completely';
  END IF;
  IF (SELECT raw_text FROM public.extraction_fragment_artifacts
      WHERE id = '7d000000-0000-0000-0000-000000000020')
      IS DISTINCT FROM E'123.45 USD\nTotal'
    OR (SELECT artifact_data->'line_break_offsets'
        FROM public.extraction_fragment_artifacts
        WHERE id = '7d000000-0000-0000-0000-000000000020')
      IS DISTINCT FROM '[10]'::jsonb THEN
    RAISE EXCEPTION 'valid Step 3 cell reconstruction was not preserved';
  END IF;
END;
$$;

SET request.jwt.claim.role = 'authenticated';
DO $$
DECLARE
  valid_payload jsonb;
BEGIN
  SELECT payload INTO valid_payload
  FROM public.step1_replay_payloads WHERE name = 'valid';
  BEGIN
    PERFORM public.resolve_extraction_step1_source(jsonb_build_object(
      'organization_id', '10000000-0000-0000-0000-000000000001',
      'source_document_id', '20000000-0000-0000-0000-000000000001',
      'source_sha256', repeat('6', 64),
      'storage_object_version', 'step1-object:1',
      'media_type_sniffed', 'application/pdf',
      'byte_length', 200
    ));
    RAISE EXCEPTION 'non-service role resolved a Step 1 source';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;
  BEGIN
    PERFORM public.publish_extraction_step1_shadow(valid_payload);
    RAISE EXCEPTION 'non-service role published a Step 1 snapshot';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;
END;
$$;

SET request.jwt.claim.role = 'service_role';
SET ROLE service_role;
DO $$
BEGIN
  BEGIN
    PERFORM public.resolve_extraction_step1_source(jsonb_build_object(
      'organization_id', '10000000-0000-0000-0000-000000000002',
      'source_document_id', '20000000-0000-0000-0000-000000000001',
      'source_sha256', repeat('6', 64),
      'storage_object_version', 'step1-object:mismatched-document',
      'media_type_sniffed', 'application/pdf',
      'byte_length', 200
    ));
    RAISE EXCEPTION 'mismatched organization/document Step 1 source resolved';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;
END;
$$;
RESET ROLE;

DO $$
BEGIN
  IF (SELECT count(*) FROM public.extraction_runs
      WHERE idempotency_key = 'analysis-job:replay-1') <> 1
    OR (SELECT count(*)
        FROM public.extraction_processing_gaps gap
        JOIN public.extraction_runs run ON run.id = gap.extraction_run_id
        WHERE run.idempotency_key = 'analysis-job:replay-1') <> 1
    OR (SELECT count(*)
        FROM public.extraction_snapshots snapshot
        JOIN public.extraction_runs run ON run.id = snapshot.producing_run_id
        WHERE run.idempotency_key = 'analysis-job:replay-1') <> 1
    OR (SELECT count(*) FROM public.document_projection_stamps) <> 1 THEN
    RAISE EXCEPTION 'transactional publisher is not idempotent';
  END IF;

  BEGIN
    UPDATE public.extraction_runs SET initial_status = 'failed';
    RAISE EXCEPTION 'append-only UPDATE unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    NULL;
  END;
  BEGIN
    DELETE FROM public.extraction_processing_gaps;
    RAISE EXCEPTION 'append-only DELETE unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    NULL;
  END;
END;
$$;

BEGIN;
INSERT INTO public.extraction_page_artifacts (
  id, organization_id, extraction_run_id, source_artifact_id, source_document_id,
  source_sha256, parser_manifest_hash, page, width, height, rotation_degrees,
  render_sha256, parser, status
) SELECT
  '30000000-0000-0000-0000-000000000001', organization_id, id, source_artifact_id,
  '20000000-0000-0000-0000-000000000001',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  parser_manifest_hash, 1, 100, 100, 0,
  '3333333333333333333333333333333333333333333333333333333333333333',
  '{"stage":"native_text","name":"test","version":"1","configuration_hash":"4444444444444444444444444444444444444444444444444444444444444444"}',
  'processed'
FROM public.extraction_runs WHERE idempotency_key = 'analysis-job:replay-1';
INSERT INTO public.extraction_fragment_artifacts (
  id, organization_id, extraction_run_id, source_artifact_id, page_artifact_id,
  source_document_id, source_sha256, parser_manifest_hash, kind, page,
  bbox_x0, bbox_y0, bbox_x1, bbox_y1, raw_text, parser, reading_order
) SELECT
  '30000000-0000-0000-0000-000000000002', organization_id, id, source_artifact_id,
  '30000000-0000-0000-0000-000000000001',
  '20000000-0000-0000-0000-000000000001',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  parser_manifest_hash, 'token', 1, 0.1, 0.1, 0.2, 0.2, '123',
  '{"stage":"native_text","name":"test","version":"1","configuration_hash":"4444444444444444444444444444444444444444444444444444444444444444"}',
  1
FROM public.extraction_runs WHERE idempotency_key = 'analysis-job:replay-1';
INSERT INTO public.extraction_field_candidates (
  id, organization_id, extraction_run_id, source_artifact_id, source_document_id,
  source_sha256, parser_manifest_hash, raw_text, primitive_kind, proposed_value,
  parser, confidence, status
) SELECT
  '30000000-0000-0000-0000-000000000003', organization_id, id, source_artifact_id,
  '20000000-0000-0000-0000-000000000001',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  parser_manifest_hash, '123', 'text', '{"type":"text","value":"123"}',
  '{"stage":"primitive_parse","name":"test","version":"1","configuration_hash":"4444444444444444444444444444444444444444444444444444444444444444"}',
  '{}', 'candidate'
FROM public.extraction_runs WHERE idempotency_key = 'analysis-job:replay-1';
INSERT INTO public.extraction_field_candidate_sources (
  organization_id, extraction_run_id, field_candidate_id, fragment_artifact_id, sequence
) SELECT organization_id, id,
  '30000000-0000-0000-0000-000000000003',
  '30000000-0000-0000-0000-000000000002', 1
FROM public.extraction_runs WHERE idempotency_key = 'analysis-job:replay-1';
INSERT INTO public.extraction_verified_fields (
  id, organization_id, extraction_run_id, source_artifact_id, source_document_id,
  source_sha256, parser_manifest_hash, candidate_id, raw_text, normalized_value,
  verifier, confidence
) SELECT
  '30000000-0000-0000-0000-000000000004', organization_id, id, source_artifact_id,
  '20000000-0000-0000-0000-000000000001',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  parser_manifest_hash, '30000000-0000-0000-0000-000000000003', '123',
  '{"type":"text","value":"123"}',
  '{"stage":"field_verification","name":"test","version":"1","configuration_hash":"4444444444444444444444444444444444444444444444444444444444444444"}',
  '{}'
FROM public.extraction_runs WHERE idempotency_key = 'analysis-job:replay-1';
INSERT INTO public.extraction_verified_field_sources (
  organization_id, extraction_run_id, verified_field_id, fragment_artifact_id, sequence
) SELECT organization_id, id,
  '30000000-0000-0000-0000-000000000004',
  '30000000-0000-0000-0000-000000000002', 1
FROM public.extraction_runs WHERE idempotency_key = 'analysis-job:replay-1';
COMMIT;

DO $$
DECLARE
  closure_owner text;
  closure_is_definer boolean;
  closure_config text[];
  protected_table text;
  protected_privilege text;
BEGIN
  SELECT owner.rolname, proc.prosecdef, proc.proconfig
    INTO closure_owner, closure_is_definer, closure_config
  FROM pg_catalog.pg_proc proc
  JOIN pg_catalog.pg_roles owner ON owner.oid = proc.proowner
  WHERE proc.oid = 'public.check_extraction_dependency_closure()'::regprocedure;

  IF closure_owner <> 'postgres'
    OR NOT closure_is_definer
    OR closure_config IS NULL
    OR NOT (closure_config @> ARRAY['search_path=pg_catalog']) THEN
    RAISE EXCEPTION 'dependency-closure function is not hardened: owner %, definer %, config %',
      closure_owner, closure_is_definer, closure_config;
  END IF;
  IF has_function_privilege(
      'anon', 'public.check_extraction_dependency_closure()', 'EXECUTE'
    ) OR has_function_privilege(
      'authenticated', 'public.check_extraction_dependency_closure()', 'EXECUTE'
    ) OR has_function_privilege(
      'service_role', 'public.check_extraction_dependency_closure()', 'EXECUTE'
    ) OR has_function_privilege(
      'extraction_rls_test_role',
      'public.check_extraction_dependency_closure()', 'EXECUTE'
    ) THEN
    RAISE EXCEPTION 'dependency-closure trigger function remains directly executable';
  END IF;
  IF NOT (SELECT rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = 'service_role')
    OR (SELECT rolbypassrls FROM pg_catalog.pg_roles
        WHERE rolname = 'extraction_rls_test_role') THEN
    RAISE EXCEPTION 'dependency-closure caller role classes are not configured correctly';
  END IF;
  FOREACH protected_table IN ARRAY ARRAY[
    'extraction_field_candidates', 'extraction_field_candidate_sources'
  ] LOOP
    FOREACH protected_privilege IN ARRAY ARRAY[
      'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'
    ] LOOP
      IF has_table_privilege(
        'extraction_rls_test_role', format('public.%I', protected_table),
        protected_privilege
      ) THEN
        RAISE EXCEPTION 'RLS-constrained caller gained % on %',
          protected_privilege, protected_table;
      END IF;
    END LOOP;
  END LOOP;
END;
$$;

INSERT INTO auth.users (id, email)
VALUES ('60000000-0000-0000-0000-000000000003', 'closure-rls@example.test');
INSERT INTO public.user_profiles (id, organization_id)
VALUES (
  '60000000-0000-0000-0000-000000000003',
  '10000000-0000-0000-0000-000000000002'
);
CREATE SCHEMA closure_caller_spoof AUTHORIZATION extraction_rls_test_role;
SET request.jwt.claim.sub = '60000000-0000-0000-0000-000000000003';
SET request.jwt.claim.role = 'authenticated';
SET ROLE extraction_rls_test_role;
CREATE TABLE closure_caller_spoof.extraction_field_candidate_sources (
  organization_id uuid,
  field_candidate_id uuid
);
SELECT 1 / CASE WHEN public.get_current_user_org_id() =
  '10000000-0000-0000-0000-000000000002'::uuid THEN 1 ELSE 0 END
  AS constrained_caller_org_is_explicit;
SELECT 1 / CASE WHEN (
  SELECT count(*)
  FROM public.extraction_field_candidate_sources
  WHERE field_candidate_id = '30000000-0000-0000-0000-000000000003'
) = 0 THEN 1 ELSE 0 END AS hidden_closure_row_remains_hidden;
RESET ROLE;

-- Valid closure and deferred completion under the hosted-equivalent BYPASSRLS
-- role: the candidate is queued before its source and succeeds at commit.
BEGIN;
INSERT INTO public.extraction_field_candidates (
  id, organization_id, extraction_run_id, source_artifact_id, source_document_id,
  source_sha256, parser_manifest_hash, raw_text, primitive_kind, proposed_value,
  parser, confidence, status
) SELECT
  '31000000-0000-0000-0000-000000000001', organization_id, id, source_artifact_id,
  '20000000-0000-0000-0000-000000000001',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  parser_manifest_hash, '123', 'text',
  '{"type":"text","value":"123"}',
  '{"stage":"primitive_parse","name":"closure-security-test","version":"1","configuration_hash":"4444444444444444444444444444444444444444444444444444444444444444"}',
  '{}', 'candidate'
FROM public.extraction_runs WHERE idempotency_key = 'analysis-job:replay-1';
INSERT INTO public.extraction_field_candidate_sources (
  organization_id, extraction_run_id, field_candidate_id, fragment_artifact_id, sequence
) SELECT organization_id, id,
  '31000000-0000-0000-0000-000000000001',
  '30000000-0000-0000-0000-000000000002', 1
FROM public.extraction_runs WHERE idempotency_key = 'analysis-job:replay-1';
-- Isolate the closure trigger's caller context from the separate retained
-- SECURITY INVOKER content invariant, which is outside this hardening phase.
SET CONSTRAINTS trg_extraction_field_candidates_content IMMEDIATE;
SET LOCAL ROLE service_role;
SET CONSTRAINTS trg_extraction_field_candidates_closure IMMEDIATE;
COMMIT;

-- The same physical closure succeeds for a caller that cannot SELECT its
-- source edge, even with a caller-owned spoof relation first in search_path.
BEGIN;
INSERT INTO public.extraction_field_candidates (
  id, organization_id, extraction_run_id, source_artifact_id, source_document_id,
  source_sha256, parser_manifest_hash, raw_text, primitive_kind, proposed_value,
  parser, confidence, status
) SELECT
  '32000000-0000-0000-0000-000000000001', organization_id, id, source_artifact_id,
  '20000000-0000-0000-0000-000000000001',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  parser_manifest_hash, '123', 'text',
  '{"type":"text","value":"123"}',
  '{"stage":"primitive_parse","name":"closure-security-test","version":"1","configuration_hash":"4444444444444444444444444444444444444444444444444444444444444444"}',
  '{}', 'candidate'
FROM public.extraction_runs WHERE idempotency_key = 'analysis-job:replay-1';
INSERT INTO public.extraction_field_candidate_sources (
  organization_id, extraction_run_id, field_candidate_id, fragment_artifact_id, sequence
) SELECT organization_id, id,
  '32000000-0000-0000-0000-000000000001',
  '30000000-0000-0000-0000-000000000002', 1
FROM public.extraction_runs WHERE idempotency_key = 'analysis-job:replay-1';
SET CONSTRAINTS trg_extraction_field_candidates_content IMMEDIATE;
SET LOCAL ROLE extraction_rls_test_role;
SET LOCAL search_path = closure_caller_spoof, public;
SET CONSTRAINTS trg_extraction_field_candidates_closure IMMEDIATE;
COMMIT;

DO $$
DECLARE
  run_row public.extraction_runs%ROWTYPE;
  snapshot_id uuid;
BEGIN
  SELECT * INTO run_row FROM public.extraction_runs
    WHERE idempotency_key = 'analysis-job:replay-1';
  SELECT id INTO snapshot_id FROM public.extraction_snapshots
    WHERE producing_run_id = run_row.id;
  BEGIN
    INSERT INTO public.extraction_verified_fields (
      id, organization_id, extraction_run_id, source_artifact_id, source_document_id,
      source_sha256, parser_manifest_hash, candidate_id, raw_text, normalized_value,
      verifier, confidence
    ) VALUES (
      '30000000-0000-0000-0000-000000000005',
      run_row.organization_id, run_row.id, run_row.source_artifact_id,
      '20000000-0000-0000-0000-000000000001',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      run_row.parser_manifest_hash,
      '30000000-0000-0000-0000-000000000003', '123',
      '{"type":"text","value":"replacement"}',
      '{"stage":"field_verification","name":"test","version":"1","configuration_hash":"4444444444444444444444444444444444444444444444444444444444444444"}',
      '{}'
    );
    RAISE EXCEPTION 'verified-field replacement value unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;
  BEGIN
    INSERT INTO public.canonical_document_facts (
      organization_id, source_document_id, extraction_snapshot_id,
      extraction_run_id, fact_key, normalized_value, primary_verified_field_id,
      interpretation_rule_id, interpretation_rule_version, confidence
    ) VALUES (
      run_row.organization_id, '20000000-0000-0000-0000-000000000001',
      snapshot_id, run_row.id, 'amount',
      '{"type":"text","value":"replacement"}',
      '30000000-0000-0000-0000-000000000004', 'rule', '1', '{}'
    );
    RAISE EXCEPTION 'canonical replacement value unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;
  BEGIN
    INSERT INTO public.canonical_document_facts (
      id, organization_id, source_document_id, extraction_snapshot_id,
      extraction_run_id, fact_key, normalized_value, primary_verified_field_id,
      interpretation_rule_id, interpretation_rule_version, confidence
    ) VALUES (
      '30000000-0000-0000-0000-000000000006',
      run_row.organization_id, '20000000-0000-0000-0000-000000000001',
      snapshot_id, run_row.id, 'amount',
      '{"type":"text","value":"123"}',
      '30000000-0000-0000-0000-000000000004', 'rule', '1', '{}'
    );
    INSERT INTO public.canonical_document_fact_sources (
      organization_id, canonical_fact_id, extraction_run_id,
      verified_field_id, is_primary, sequence
    ) VALUES (
      run_row.organization_id, '30000000-0000-0000-0000-000000000006',
      run_row.id, '30000000-0000-0000-0000-000000000004', true, 1
    );
    SET CONSTRAINTS trg_canonical_document_facts_closure IMMEDIATE;
    RAISE EXCEPTION 'canonical snapshot-closure bypass unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;
END;
$$;

INSERT INTO public.documents (id, organization_id, name, storage_path)
VALUES (
  '20000000-0000-0000-0000-000000000002',
  '10000000-0000-0000-0000-000000000002',
  'other.pdf', 'step0/other.pdf'
);
INSERT INTO public.extraction_source_artifacts (
  organization_id, source_document_id, source_sha256, storage_object_version,
  media_type_sniffed, byte_length
) VALUES (
  '10000000-0000-0000-0000-000000000002',
  '20000000-0000-0000-0000-000000000002',
  '5555555555555555555555555555555555555555555555555555555555555555',
  'other-object:1', 'application/pdf', 1
);
INSERT INTO auth.users (id, email)
VALUES
  ('60000000-0000-0000-0000-000000000001', 'step0@example.test'),
  ('60000000-0000-0000-0000-000000000002', 'step0-other@example.test');
INSERT INTO public.user_profiles (id, organization_id)
VALUES
  (
    '60000000-0000-0000-0000-000000000001',
    '10000000-0000-0000-0000-000000000001'
  ),
  (
    '60000000-0000-0000-0000-000000000002',
    '10000000-0000-0000-0000-000000000002'
  );
SET request.jwt.claim.sub = '60000000-0000-0000-0000-000000000001';
SET ROLE authenticated;
SELECT auth.uid() AS rls_test_user, public.get_current_user_org_id() AS rls_test_org;
SELECT organization_id AS visible_source_org
FROM public.extraction_source_artifacts
ORDER BY organization_id;
SELECT 1 / CASE WHEN count(*) >= 1
  AND count(DISTINCT organization_id) = 1
  AND min(organization_id::text) = '10000000-0000-0000-0000-000000000001'
  THEN 1 ELSE 0 END AS tenant_rls_ok
FROM public.extraction_source_artifacts;
DO $$
DECLARE table_name text; visible_count integer;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'extraction_table_continuation_links',
    'extraction_table_continuation_link_basis_fragments',
    'extraction_table_chains', 'extraction_table_chain_segments',
    'extraction_table_chain_links', 'extraction_table_chain_gaps',
    'extraction_table_sections', 'extraction_table_section_rows',
    'extraction_table_section_child_chains',
    'extraction_arbitration_decisions',
    'extraction_arbitration_decision_candidates',
    'semantic_column_mappings', 'semantic_column_mapping_fields',
    'extraction_step3_publication_receipts'
  ] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', table_name)
      INTO visible_count;
    IF visible_count = 0 THEN
      RAISE EXCEPTION 'own-organization RLS hid all Step 3 rows from %', table_name;
    END IF;
  END LOOP;
END;
$$;
RESET ROLE;
SET request.jwt.claim.sub = '60000000-0000-0000-0000-000000000002';
SET ROLE authenticated;
DO $$
DECLARE table_name text; visible_count integer;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'extraction_table_continuation_links',
    'extraction_table_continuation_link_basis_fragments',
    'extraction_table_chains', 'extraction_table_chain_segments',
    'extraction_table_chain_links', 'extraction_table_chain_gaps',
    'extraction_table_sections', 'extraction_table_section_rows',
    'extraction_table_section_child_chains',
    'extraction_arbitration_decisions',
    'extraction_arbitration_decision_candidates',
    'semantic_column_mappings', 'semantic_column_mapping_fields',
    'extraction_step3_publication_receipts'
  ] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', table_name)
      INTO visible_count;
    IF visible_count <> 0 THEN
      RAISE EXCEPTION 'cross-organization RLS exposed Step 3 rows from %', table_name;
    END IF;
  END LOOP;
END;
$$;
RESET ROLE;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'extraction_table_continuation_links',
    'extraction_table_continuation_link_basis_fragments',
    'extraction_table_chains', 'extraction_table_chain_segments',
    'extraction_table_chain_links', 'extraction_table_chain_gaps',
    'extraction_table_sections', 'extraction_table_section_rows',
    'extraction_table_section_child_chains',
    'extraction_arbitration_decisions',
    'extraction_arbitration_decision_candidates',
    'semantic_column_mappings', 'semantic_column_mapping_fields',
    'extraction_step3_publication_receipts'
  ] LOOP
    BEGIN
      EXECUTE format(
        'UPDATE public.%I SET organization_id = organization_id WHERE true',
        table_name
      );
      RAISE EXCEPTION 'append-only UPDATE unexpectedly succeeded on %', table_name;
    EXCEPTION WHEN SQLSTATE '55000' THEN
      NULL;
    END;
    BEGIN
      EXECUTE format('DELETE FROM public.%I WHERE true', table_name);
      RAISE EXCEPTION 'append-only DELETE unexpectedly succeeded on %', table_name;
    EXCEPTION WHEN SQLSTATE '55000' THEN
      NULL;
    END;
  END LOOP;
END;
$$;

SET ROLE service_role;
DO $$
BEGIN
  BEGIN
    EXECUTE 'TRUNCATE TABLE public.extraction_runs CASCADE';
    RAISE EXCEPTION 'service_role TRUNCATE unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END;
$$;
RESET ROLE;

DO $$
DECLARE
  table_name text;
BEGIN
  IF has_table_privilege(
    'service_role',
    'public.document_extraction_snapshot_assignments',
    'INSERT'
  ) OR has_table_privilege(
    'service_role',
    'public.document_extraction_snapshot_assignments',
    'UPDATE'
  ) THEN
    RAISE EXCEPTION 'service_role retains direct assignment write privileges';
  END IF;
  IF NOT has_table_privilege(
    'service_role',
    'public.document_extraction_snapshot_assignments',
    'SELECT'
  ) THEN
    RAISE EXCEPTION 'service_role lost assignment read privilege';
  END IF;
  IF NOT has_function_privilege(
    'service_role',
    'public.publish_extraction_compliance_shadow(jsonb)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'service_role lost shadow publisher execute privilege';
  END IF;
  IF NOT has_function_privilege(
    'service_role',
    'public.resolve_extraction_step1_source(jsonb)',
    'EXECUTE'
  ) OR NOT has_function_privilege(
    'service_role',
    'public.publish_extraction_step1_shadow(jsonb)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'service_role lost Step 1 RPC execute privilege';
  END IF;
  FOREACH table_name IN ARRAY ARRAY[
    'extraction_source_artifacts',
    'extraction_runs',
    'extraction_run_states',
    'extraction_page_artifacts',
    'extraction_fragment_artifacts',
    'extraction_fragment_dependencies',
    'extraction_field_candidates',
    'extraction_field_candidate_sources',
    'extraction_verified_fields',
    'extraction_verified_field_sources',
    'extraction_processing_gaps',
    'extraction_gap_sources',
    'extraction_snapshots',
    'extraction_snapshot_members',
    'document_extraction_snapshot_assignments',
    'extraction_table_continuation_links',
    'extraction_table_continuation_link_basis_fragments',
    'extraction_table_chains',
    'extraction_table_chain_segments',
    'extraction_table_chain_links',
    'extraction_table_chain_gaps',
    'extraction_table_sections',
    'extraction_table_section_rows',
    'extraction_table_section_child_chains',
    'extraction_arbitration_decisions',
    'extraction_arbitration_decision_candidates',
    'semantic_column_mappings',
    'semantic_column_mapping_fields',
    'extraction_step3_publication_receipts'
  ] LOOP
    IF has_table_privilege(
      'service_role',
      format('public.%I', table_name),
      'INSERT,UPDATE,DELETE,TRUNCATE'
    ) THEN
      RAISE EXCEPTION 'service_role retains direct write privilege on %', table_name;
    END IF;
  END LOOP;
END;
$$;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'extraction_table_continuation_links',
    'extraction_table_continuation_link_basis_fragments',
    'extraction_table_chains',
    'extraction_table_chain_segments',
    'extraction_table_chain_links',
    'extraction_table_chain_gaps',
    'extraction_table_sections',
    'extraction_table_section_rows',
    'extraction_table_section_child_chains',
    'extraction_arbitration_decisions',
    'extraction_arbitration_decision_candidates',
    'semantic_column_mappings',
    'semantic_column_mapping_fields',
    'extraction_step3_publication_receipts'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_class relation
      JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
      WHERE namespace.nspname = 'public'
        AND relation.relname = table_name
        AND relation.relrowsecurity
    ) THEN
      RAISE EXCEPTION 'Step 3 table % is missing RLS', table_name;
    END IF;
    IF has_table_privilege(
      'service_role', format('public.%I', table_name),
      'INSERT,UPDATE,DELETE,TRUNCATE'
    ) THEN
      RAISE EXCEPTION 'service_role retains direct Step 3 write privilege on %',
        table_name;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger trigger_row
      JOIN pg_class relation ON relation.oid = trigger_row.tgrelid
      JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
      WHERE namespace.nspname = 'public'
        AND relation.relname = table_name
        AND trigger_row.tgname = left(
          'trg_' || table_name || '_append_only',
          63
        )
        AND NOT trigger_row.tgisinternal
    ) THEN
      RAISE EXCEPTION 'Step 3 table % is missing append-only enforcement',
        table_name;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'document_interpretation_records_mapping_fkey'
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'extraction_snapshot_members_chain_fkey'
  ) THEN
    RAISE EXCEPTION 'Step 3 interpretation/snapshot closure constraints are missing';
  END IF;

  IF position(
    'semantic_column_mapping'
    IN pg_get_constraintdef((
      SELECT oid FROM pg_constraint
      WHERE conname = 'document_interpretation_records_type_check'
    ))
  ) = 0 THEN
    RAISE EXCEPTION 'semantic column mapping record type was not installed';
  END IF;
END;
$$;

SET request.jwt.claim.role = 'service_role';
DO $$
DECLARE
  valid_payload jsonb;
  divergent_payload jsonb;
BEGIN
  SELECT payload INTO valid_payload
  FROM public.step1_replay_payloads
  WHERE name = 'valid';
  divergent_payload := jsonb_set(
    valid_payload,
    '{table_chains}',
    jsonb_build_array(jsonb_build_object(
      'id', '7f000000-0000-0000-0000-000000000001',
      'completeness', 'complete'
    ))
  );
  BEGIN
    PERFORM public.publish_extraction_step1_shadow(divergent_payload);
    RAISE EXCEPTION 'divergent Step 3 table content unexpectedly reused an idempotency key';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;
  IF EXISTS (
    SELECT 1
    FROM public.extraction_table_chains
    WHERE id = '7f000000-0000-0000-0000-000000000001'
  ) THEN
    RAISE EXCEPTION 'divergent Step 3 publication left a partial table chain';
  END IF;
END;
$$;
DO $$
DECLARE
  base_payload jsonb;
  identical_payload jsonb;
  divergent_a jsonb;
  divergent_b jsonb;
BEGIN
  SELECT payload INTO base_payload
  FROM public.step1_replay_payloads
  WHERE name = 'step3_valid_nonempty';

  identical_payload := replace(
    base_payload::text, '7d000000-', '7e000000-'
  )::jsonb || jsonb_build_object(
    'parser_manifest', jsonb_build_object(
      'artifact_schema_version', 'extraction-artifact-v1',
      'step', 'phase3-step3-concurrent-identical'
    ),
    'parser_manifest_hash', repeat('a', 63) || '1',
    'idempotency_key', 'step3:concurrent:identical',
    'content_extraction_fingerprint', repeat('b', 64),
    'artifact_root_hash', repeat('c', 64)
  );
  divergent_a := replace(
    base_payload::text, '7d000000-', '7f000000-'
  )::jsonb || jsonb_build_object(
    'parser_manifest', jsonb_build_object(
      'artifact_schema_version', 'extraction-artifact-v1',
      'step', 'phase3-step3-concurrent-divergent'
    ),
    'parser_manifest_hash', repeat('d', 63) || '2',
    'idempotency_key', 'step3:concurrent:divergent',
    'content_extraction_fingerprint', repeat('e', 64),
    'artifact_root_hash', repeat('f', 64)
  );
  divergent_b := jsonb_set(
    divergent_a,
    '{table_chains,0,completeness}',
    '"ambiguous"'::jsonb
  );
  INSERT INTO public.step1_replay_payloads(name, payload) VALUES
    ('step3_concurrent_identical', identical_payload),
    ('step3_divergent_a', divergent_a),
    ('step3_divergent_b', divergent_b);
END;
$$;
SQL

run_missing_closure_negative() {
  local caller_role="$1"
  local candidate_id="$2"
  local closure_output
  local closure_status

  set +e
  closure_output=$("${psql[@]}" 2>&1 <<SQL
\set VERBOSITY verbose
BEGIN;
INSERT INTO public.extraction_field_candidates (
  id, organization_id, extraction_run_id, source_artifact_id, source_document_id,
  source_sha256, parser_manifest_hash, raw_text, primitive_kind, proposed_value,
  parser, confidence, status
) SELECT
  '${candidate_id}', organization_id, id, source_artifact_id,
  '20000000-0000-0000-0000-000000000001',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  parser_manifest_hash, '123', 'text',
  '{"type":"text","value":"123"}',
  '{"stage":"primitive_parse","name":"closure-security-test","version":"1","configuration_hash":"4444444444444444444444444444444444444444444444444444444444444444"}',
  '{}', 'candidate'
FROM public.extraction_runs WHERE idempotency_key = 'analysis-job:replay-1';
SET LOCAL ROLE ${caller_role};
SET CONSTRAINTS trg_extraction_field_candidates_closure IMMEDIATE;
COMMIT;
SQL
  )
  closure_status=$?
  set -e

  if [[ "${closure_status}" -eq 0
    || "${closure_output}" != *"23514"*
    || "${closure_output}" != *"extraction_field_candidates requires a non-empty valid dependency closure"* ]]; then
    echo "DATABASE DEPENDENCY CLOSURE MISSING NEGATIVE: FAILED (${caller_role})"
    echo "${closure_output}"
    exit 1
  fi
}

run_mismatched_closure_negative() {
  local caller_role="$1"
  local target_candidate_id="$2"
  local other_candidate_id="$3"
  local closure_output
  local closure_status

  set +e
  closure_output=$("${psql[@]}" 2>&1 <<SQL
\set VERBOSITY verbose
BEGIN;
INSERT INTO public.extraction_field_candidates (
  id, organization_id, extraction_run_id, source_artifact_id, source_document_id,
  source_sha256, parser_manifest_hash, raw_text, primitive_kind, proposed_value,
  parser, confidence, status
) SELECT candidate_id, organization_id, id, source_artifact_id,
  '20000000-0000-0000-0000-000000000001',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  parser_manifest_hash, '123', 'text',
  '{"type":"text","value":"123"}',
  '{"stage":"primitive_parse","name":"closure-security-test","version":"1","configuration_hash":"4444444444444444444444444444444444444444444444444444444444444444"}',
  '{}', 'candidate'
FROM public.extraction_runs
CROSS JOIN (VALUES
  ('${target_candidate_id}'::uuid),
  ('${other_candidate_id}'::uuid)
) candidates(candidate_id)
WHERE idempotency_key = 'analysis-job:replay-1';
INSERT INTO public.extraction_field_candidate_sources (
  organization_id, extraction_run_id, field_candidate_id, fragment_artifact_id, sequence
) SELECT organization_id, id,
  '${other_candidate_id}', '30000000-0000-0000-0000-000000000002', 1
FROM public.extraction_runs WHERE idempotency_key = 'analysis-job:replay-1';
SET LOCAL ROLE ${caller_role};
SET CONSTRAINTS trg_extraction_field_candidates_closure IMMEDIATE;
COMMIT;
SQL
  )
  closure_status=$?
  set -e

  if [[ "${closure_status}" -eq 0
    || "${closure_output}" != *"23514"*
    || "${closure_output}" != *"extraction_field_candidates requires a non-empty valid dependency closure"* ]]; then
    echo "DATABASE DEPENDENCY CLOSURE MISMATCH NEGATIVE: FAILED (${caller_role})"
    echo "${closure_output}"
    exit 1
  fi
}

run_missing_closure_negative \
  service_role 33000000-0000-0000-0000-000000000001
run_missing_closure_negative \
  extraction_rls_test_role 34000000-0000-0000-0000-000000000001
run_mismatched_closure_negative \
  service_role \
  35000000-0000-0000-0000-000000000001 \
  35000000-0000-0000-0000-000000000002
run_mismatched_closure_negative \
  extraction_rls_test_role \
  36000000-0000-0000-0000-000000000001 \
  36000000-0000-0000-0000-000000000002

"${psql[@]}" <<'SQL'
INSERT INTO public.documents (id, organization_id, name, storage_path)
VALUES (
  '20000000-0000-0000-0000-000000000003',
  '10000000-0000-0000-0000-000000000001',
  'p2-source.pdf', 'step0/p2-source.pdf'
);
SET request.jwt.claim.role = 'service_role';
DO $$
DECLARE
  first_result jsonb;
  retry_result jsonb;
  identity_payload jsonb := jsonb_build_object(
    'organization_id', '10000000-0000-0000-0000-000000000001',
    'source_document_id', '20000000-0000-0000-0000-000000000003',
    'source_sha256', repeat('7', 64),
    'storage_object_version', 'p2-object:1',
    'storage_bucket', 'documents',
    'storage_path', 'step0/p2-source.pdf',
    'media_type_sniffed', 'application/pdf',
    'byte_length', 7,
    'identity_origin', 'upload'
  );
BEGIN
  first_result := public.record_extraction_source_artifact_identity(identity_payload);
  retry_result := public.record_extraction_source_artifact_identity(identity_payload);
  IF first_result->>'outcome' <> 'newly_populated'
    OR retry_result->>'outcome' <> 'already_populated'
    OR first_result->>'source_artifact_id' <> retry_result->>'source_artifact_id'
    OR (SELECT count(*) FROM public.extraction_source_artifacts
        WHERE source_document_id = '20000000-0000-0000-0000-000000000003') <> 1 THEN
    RAISE EXCEPTION 'P2 immutable source identity retry did not converge';
  END IF;
  IF has_function_privilege(
      'anon',
      'public.record_extraction_source_artifact_identity(jsonb)',
      'EXECUTE'
    ) OR has_function_privilege(
      'authenticated',
      'public.record_extraction_source_artifact_identity(jsonb)',
      'EXECUTE'
    ) THEN
    RAISE EXCEPTION 'P2 source identity recorder leaked execute privilege';
  END IF;
END;
$$;
SQL

set +e
p2_conflict_output=$("${psql[@]}" --set=VERBOSITY=verbose 2>&1 <<'SQL'
SET request.jwt.claim.role = 'service_role';
SELECT public.record_extraction_source_artifact_identity(jsonb_build_object(
  'organization_id', '10000000-0000-0000-0000-000000000001',
  'source_document_id', '20000000-0000-0000-0000-000000000003',
  'source_sha256', repeat('8', 64),
  'storage_object_version', 'p2-object:1',
  'storage_bucket', 'documents',
  'storage_path', 'step0/p2-source.pdf',
  'media_type_sniffed', 'application/pdf',
  'byte_length', 7,
  'identity_origin', 'backfill'
));
SQL
)
p2_conflict_status=$?
set -e
if [[ "${p2_conflict_status}" -eq 0
  || "${p2_conflict_output}" != *"23514"*
  || "${p2_conflict_output}" != *"immutable source artifact identity conflict"* ]]; then
  echo "DATABASE P2 IMMUTABLE SOURCE IDENTITY CONFLICT: FAILED"
  echo "${p2_conflict_output}"
  exit 1
fi

concurrent_step1_sql=$'SET request.jwt.claim.role = \'service_role\';\nSELECT public.publish_extraction_step1_shadow(payload) FROM public.step1_replay_payloads WHERE name = \'valid\';'
"${psql[@]}" --command "${concurrent_step1_sql}" >/dev/null &
step1_pid_one=$!
"${psql[@]}" --command "${concurrent_step1_sql}" >/dev/null &
step1_pid_two=$!
wait "${step1_pid_one}"
wait "${step1_pid_two}"
concurrent_step3_identical_sql=$'SET request.jwt.claim.role = \'service_role\';\nSELECT public.publish_extraction_step1_shadow(payload) FROM public.step1_replay_payloads WHERE name = \'step3_concurrent_identical\';'
"${psql[@]}" --command "${concurrent_step3_identical_sql}" >/dev/null &
step3_identical_pid_one=$!
"${psql[@]}" --command "${concurrent_step3_identical_sql}" >/dev/null &
step3_identical_pid_two=$!
wait "${step3_identical_pid_one}"
wait "${step3_identical_pid_two}"
set +e
concurrent_step3_a_sql=$'SET request.jwt.claim.role = \'service_role\';\nSELECT public.publish_extraction_step1_shadow(payload) FROM public.step1_replay_payloads WHERE name = \'step3_divergent_a\';'
concurrent_step3_b_sql=$'SET request.jwt.claim.role = \'service_role\';\nSELECT public.publish_extraction_step1_shadow(payload) FROM public.step1_replay_payloads WHERE name = \'step3_divergent_b\';'
"${psql[@]}" --command "${concurrent_step3_a_sql}" >/dev/null 2>&1 &
step3_pid_one=$!
"${psql[@]}" --command "${concurrent_step3_b_sql}" >/dev/null 2>&1 &
step3_pid_two=$!
wait "${step3_pid_one}"
step3_status_one=$?
wait "${step3_pid_two}"
step3_status_two=$?
set -e
if [[ "${step3_status_one}" -eq "${step3_status_two}" ]]; then
  echo "DATABASE STEP3 CONCURRENT DIVERGENCE: FAILED (expected one winner and one safe rejection)"
  exit 1
fi
"${psql[@]}" --command "DO \$\$ BEGIN
  IF (SELECT count(*) FROM public.extraction_runs
      WHERE idempotency_key = 'step3:concurrent:divergent') <> 1
    OR (SELECT count(*) FROM public.extraction_step3_publication_receipts
        WHERE extraction_run_id =
          '7f000000-0000-0000-0000-000000000010') <> 1
    OR (SELECT count(*) FROM public.extraction_table_chains
        WHERE extraction_run_id =
          '7f000000-0000-0000-0000-000000000010') <> 2 THEN
    RAISE EXCEPTION 'concurrent divergent Step 3 publication did not converge atomically';
  END IF;
END \$\$;" >/dev/null
"${psql[@]}" --command "DROP TABLE public.step1_replay_payloads" >/dev/null

# Phase 12 recovery persistence is a privileged authority seam. Exercise the
# actual RPCs, table ACLs, immutable records, exact pins and tenant negatives.
run_fixture scripts/sql/verify-phase12-recovery-review.sql

# Phase 13 additively reuses the Phase 12 tables and human-review authority.
# Prove V1 compatibility plus closed-candidate V2 RPC behavior on the replayed schema.
run_fixture scripts/sql/verify-phase13-recovery-v2.sql

"${psql[@]}" --command "CREATE TABLE public.phase12_proposal_concurrency_results(
  session_name text PRIMARY KEY, proposal_row_id uuid NOT NULL, inserted boolean NOT NULL);
  GRANT INSERT, SELECT ON public.phase12_proposal_concurrency_results TO service_role;" >/dev/null
phase12_proposal_call="SELECT * FROM public.record_forgewing_recovery_proposal(
  'a1000000-0000-4000-8000-000000000001','a2000000-0000-4000-8000-000000000001',
  'a3000000-0000-4000-8000-000000000001','phase12-concurrent-snapshot',7,
  'forgewing-proposal-pricing-rate-cluster-' || pg_catalog.md5('proposal-concurrency'),repeat('9',64),
  'forgewing-pricing-rate-cluster-recovery-v1','obs:selected','8.75','8.75',repeat('9',64),
  jsonb_build_array(
    jsonb_build_object('observationId','obs:selected','sourceLayer','pdf_native_text','rawText','8.75',
      'boundingBox',jsonb_build_object('xMin',0.1,'xMax',0.2,'yMin',0.3,'yMax',0.4),'eligible',true),
    jsonb_build_object('observationId','obs:alternate','sourceLayer','ocr','rawText','52.50',
      'boundingBox',jsonb_build_object('xMin',0.5,'xMax',0.6,'yMin',0.3,'yMax',0.4),'eligible',true)),
  jsonb_build_array('obs:alternate'::text),0.9,'explicit_currency_marker','no-provider-qualification',
  'forgewing.pricing_rate_cluster_recovery','v1',NULL)"
phase12_proposal_a="SET ROLE service_role; SET request.jwt.claim.role='service_role'; BEGIN;
  INSERT INTO public.phase12_proposal_concurrency_results
    SELECT 'a', proposal_row_id, inserted FROM (${phase12_proposal_call}) result;
  SELECT pg_sleep(3); COMMIT;"
phase12_proposal_b="SET ROLE service_role; SET request.jwt.claim.role='service_role';
  INSERT INTO public.phase12_proposal_concurrency_results
    SELECT 'b', proposal_row_id, inserted FROM (${phase12_proposal_call}) result;"
"${psql[@]}" --command "SET application_name='phase12_proposal_race_a'; ${phase12_proposal_a}" >/dev/null &
phase12_proposal_a_pid=$!
phase12_proposal_a_sleeping=false
for _ in {1..100}; do
  if [[ "$("${psql[@]}" -Atc "SELECT count(*) FROM pg_stat_activity WHERE application_name='phase12_proposal_race_a' AND wait_event='PgSleep'")" == "1" ]]; then phase12_proposal_a_sleeping=true; break; fi
  sleep 0.02
done
if [[ "${phase12_proposal_a_sleeping}" != true ]]; then
  echo "PHASE 12 PROPOSAL CONCURRENCY: FAILED (first session did not hold transaction)"
  wait "${phase12_proposal_a_pid}"
  exit 1
fi
"${psql[@]}" --command "SET application_name='phase12_proposal_race_b'; ${phase12_proposal_b}" >/dev/null &
phase12_proposal_b_pid=$!
phase12_proposal_b_blocked=false
for _ in {1..100}; do
  if [[ "$("${psql[@]}" -Atc "SELECT count(*) FROM pg_stat_activity WHERE application_name='phase12_proposal_race_b' AND wait_event_type='Lock'")" == "1" ]]; then phase12_proposal_b_blocked=true; break; fi
  sleep 0.02
done
if [[ "${phase12_proposal_b_blocked}" != true ]]; then
  echo "PHASE 12 PROPOSAL CONCURRENCY: FAILED (second session did not block on advisory lock)"
  wait "${phase12_proposal_a_pid}"
  wait "${phase12_proposal_b_pid}"
  exit 1
fi
wait "${phase12_proposal_a_pid}"
wait "${phase12_proposal_b_pid}"
"${psql[@]}" --command "DO \$\$ BEGIN
  IF (SELECT count(*) FROM public.phase12_proposal_concurrency_results) <> 2
    OR (SELECT count(*) FROM public.phase12_proposal_concurrency_results WHERE inserted) <> 1
    OR (SELECT count(*) FROM public.phase12_proposal_concurrency_results WHERE NOT inserted) <> 1
    OR (SELECT count(DISTINCT proposal_row_id) FROM public.phase12_proposal_concurrency_results) <> 1
    OR (SELECT count(*) FROM public.forgewing_recovery_proposals
        WHERE proposal_digest_sha256=repeat('9',64)) <> 1 THEN
    RAISE EXCEPTION 'Phase 12 concurrent proposal idempotency did not converge';
  END IF;
END \$\$; DROP TABLE public.phase12_proposal_concurrency_results;" >/dev/null
echo "PHASE 12 PROPOSAL CONCURRENCY: PASS"

phase12_review_a="SET ROLE service_role; SET request.jwt.claim.role='service_role'; BEGIN; SELECT * FROM public.record_forgewing_recovery_proposal_review('a1000000-0000-4000-8000-000000000001',(SELECT proposal_id FROM public.forgewing_recovery_proposals WHERE proposal_digest_sha256=repeat('0',64)),repeat('0',64),'a6000000-0000-4000-8000-000000000001','accepted','obs:selected','Concurrent accepted review.',repeat('7',64)); SELECT pg_sleep(3); COMMIT;"
phase12_review_b="SET ROLE service_role; SET request.jwt.claim.role='service_role'; SELECT * FROM public.record_forgewing_recovery_proposal_review('a1000000-0000-4000-8000-000000000001',(SELECT proposal_id FROM public.forgewing_recovery_proposals WHERE proposal_digest_sha256=repeat('0',64)),repeat('0',64),'a6000000-0000-4000-8000-000000000001','rejected',NULL,'Concurrent rejected review.',repeat('8',64));"
"${psql[@]}" --command "SET application_name='phase12_review_race_a'; ${phase12_review_a}" >/dev/null &
phase12_review_a_pid=$!
phase12_review_overlap=false
for _ in {1..100}; do
  if [[ "$("${psql[@]}" -Atc "SELECT count(*) FROM pg_stat_activity WHERE application_name='phase12_review_race_a' AND wait_event='PgSleep'")" == "1" ]]; then phase12_review_overlap=true; break; fi
  sleep 0.02
done
if [[ "${phase12_review_overlap}" != true ]]; then
  echo "PHASE 12 REVIEW CONCURRENCY: FAILED (no overlap)"
  wait "${phase12_review_a_pid}"
  exit 1
fi
"${psql[@]}" --command "SET application_name='phase12_review_race_b'; ${phase12_review_b}" >/dev/null &
phase12_review_b_pid=$!
phase12_review_b_blocked=false
for _ in {1..100}; do
  if [[ "$("${psql[@]}" -Atc "SELECT count(*) FROM pg_stat_activity WHERE application_name='phase12_review_race_b' AND wait_event_type='Lock'")" == "1" ]]; then phase12_review_b_blocked=true; break; fi
  sleep 0.02
done
if [[ "${phase12_review_b_blocked}" != true ]]; then
  echo "PHASE 12 REVIEW CONCURRENCY: FAILED (second session did not block on advisory lock)"
  wait "${phase12_review_a_pid}"
  wait "${phase12_review_b_pid}"
  exit 1
fi
wait "${phase12_review_a_pid}"
wait "${phase12_review_b_pid}"
"${psql[@]}" --command "DO \$\$ BEGIN IF (SELECT array_agg(review_version ORDER BY review_version) FROM public.forgewing_recovery_proposal_reviews WHERE proposal_digest_sha256=repeat('0',64)) IS DISTINCT FROM ARRAY[1,2] OR (SELECT count(DISTINCT review_version) FROM public.forgewing_recovery_proposal_reviews WHERE proposal_digest_sha256=repeat('0',64))<>2 THEN RAISE EXCEPTION 'Phase 12 concurrent review version allocation did not serialize'; END IF; END \$\$;" >/dev/null
echo "PHASE 12 REVIEW CONCURRENCY: PASS"

PHASE12_DATABASE_URL="${replay_database_url}" \
WSLENV="${WSLENV:+${WSLENV}:}PHASE12_DATABASE_URL" \
  npx --no-install vite-node --config vitest.config.ts \
    scripts/verify-phase12-effective-recovery-from-postgres.ts

# Phase 13 candidate ids are digests over their own source closure, so the
# candidate-bearing qualification runs through the real contract and resolver
# rather than through SQL literals.
PHASE13_DATABASE_URL="${replay_database_url}" \
WSLENV="${WSLENV:+${WSLENV}:}PHASE13_DATABASE_URL" \
  npx --no-install vite-node --config vitest.config.ts \
    scripts/verify-phase13-recovery-v2-from-postgres.ts

# Phase 14 keeps historical V2 candidates readable while optionally binding
# continuation target context. Prove both shapes through persistence, review,
# and resolution against the freshly replayed schema.
PHASE14_DATABASE_URL="${replay_database_url}" \
WSLENV="${WSLENV:+${WSLENV}:}PHASE14_DATABASE_URL" \
  npx --no-install vite-node --config vitest.config.ts \
    scripts/verify-phase14-recovery-target-context-from-postgres.ts

# Phase 15 persists only the recovery-generation outcomes that previously
# disappeared. Qualify its immutable RPC seam through the real TypeScript adapter.
PHASE15_DATABASE_URL="${replay_database_url}" \
WSLENV="${WSLENV:+${WSLENV}:}PHASE15_DATABASE_URL" \
  npx --no-install vite-node --config vitest.config.ts \
    scripts/verify-phase15-diagnostics-from-postgres.ts

# B3 persists region-bound human-reviewed values on the existing assertion ledger.
run_fixture scripts/sql/verify-region-bound-human-fact-assertions.sql
B3_DATABASE_URL="${replay_database_url}" \
WSLENV="${WSLENV:+${WSLENV}:}B3_DATABASE_URL" \
  npx --no-install vite-node --config vitest.config.ts \
    scripts/verify-region-bound-assertions-from-postgres.ts

# B4.1 gates: default-deny data policy and the durable provider-call budget.
run_fixture scripts/sql/verify-forgewing-gates.sql
run_fixture scripts/sql/verify-forgewing-provider-telemetry.sql
run_fixture scripts/sql/verify-forgewing-relationship-proposals.sql
run_fixture scripts/sql/verify-forgewing-case-investigations.sql
run_fixture scripts/sql/verify-forgewing-shadow-recovery-budgets.sql

# B4.2 value-reading proposals: immutable, non-authoritative, promoted only by
# a database-verified human fact assertion.
run_fixture scripts/sql/verify-forgewing-value-reading.sql
# C1B source-region guard: same fictional B4.2 identities, rollback-only.
# ON_ERROR_STOP makes a failed assertion fail the PR migration replay job.
run_fixture scripts/sql/verify-c1b-proposal-region-integrity.sql
B42_DATABASE_URL="${replay_database_url}" \
WSLENV="${WSLENV:+${WSLENV}:}B42_DATABASE_URL" \
  npx --no-install vite-node --config vitest.config.ts \
    scripts/verify-value-reading-from-postgres.ts

# B4.3's extraction fixture is inserted before A1's publication guard. The
# engine assertion runs after current-source identity is added by the full replay.
run_fixture scripts/sql/verify-forgewing-value-reading-outcomes.sql
B42_DATABASE_URL="${replay_database_url}" \
WSLENV="${WSLENV:+${WSLENV}:}B42_DATABASE_URL:B43_PRE_A1_SEED" B43_PRE_A1_SEED=1 \
  npx --no-install vite-node --config vitest.config.ts \
    scripts/verify-value-reading-engine-from-postgres.ts

# B4.4 disposition enforcement: two real SQL sessions observe shared row locks.
B42_DATABASE_URL="${replay_database_url}" \
WSLENV="${WSLENV:+${WSLENV}:}B42_DATABASE_URL" \
  npx --no-install vite-node --config vitest.config.ts \
    scripts/verify-value-reading-disposition-concurrency.ts
run_fixture scripts/sql/verify-customer-header-mapping-lifecycle.sql
run_fixture scripts/sql/verify-assertion-source-provenance.sql

# Historical fixed extraction identity must exist before the A1 direct-write
# guard. Current refusal and improvement fixtures run only after final replay.
run_fixture scripts/sql/seed-improvement-measurement-source-pre-a1.sql
post_a1=false
a2_s1_migration='supabase/migrations/20261110220125_spreadsheet_source_contribution_authority.sql'
for migration in "${migrations[@]}"; do
  if [[ "${migration}" == "${a1_migration}" ]]; then post_a1=true; fi
  if [[ "${post_a1}" == true ]]; then
    apply_migration "${migration}"
    if [[ "${migration}" == "${a2_s1_migration}" ]]; then
      run_fixture scripts/sql/verify-a2-s1-spreadsheet-authority.sql
    fi
  fi
done
B42_DATABASE_URL="${replay_database_url}" \
WSLENV="${WSLENV:+${WSLENV}:}B42_DATABASE_URL" \
  npx --no-install vite-node --config vitest.config.ts \
    scripts/verify-value-reading-engine-from-postgres.ts
"${psql[@]}" --set="expected_migration_count=${#migrations[@]}" <<'SQL'
SELECT 1 / CASE WHEN
  (SELECT count(*) FROM supabase_migrations.schema_migrations)
    = :'expected_migration_count'::integer
  AND (SELECT count(DISTINCT version) FROM supabase_migrations.schema_migrations)
    = :'expected_migration_count'::integer
  THEN 1 ELSE 0 END AS final_migration_ledger_complete;
SQL
run_fixture scripts/sql/verify-blob-extraction-authority.sql
run_fixture scripts/sql/publish-improvement-measurement-source-a1.sql
run_fixture scripts/sql/verify-fde-plan-approval.sql
run_final_plan_fixtures
run_fixture scripts/sql/verify-triaged-signal-plan-source.sql
run_fixture scripts/sql/verify-improvement-lifecycle.sql
run_fixture scripts/sql/verify-improvement-measurement.sql
run_fixture scripts/sql/verify-improvement-recurrence.sql
run_fixture scripts/sql/verify-rpc-refusals-not-retryable.sql
run_fixture scripts/sql/verify-rpc-refusals-final-behavior.sql
run_fixture scripts/sql/verify-c1b-proposal-region-integrity.sql
run_fixture scripts/sql/verify-a2-normalization-promotion.sql
run_fixture scripts/sql/verify-a2-current-generation-read.sql
run_fixture scripts/sql/verify-a2-s2-spreadsheet-publication.sql
# Gate 3 final-contract suites. Each is self-contained and rolls back; the
# authority suites switch to authoritative mode only inside their own
# transaction, so the deployed shadow mode is what the next one sees.
run_fixture scripts/sql/verify-gate3-shadow-isolation.sql
run_fixture scripts/sql/verify-gate3-legacy-backfill.sql
run_fixture scripts/sql/verify-gate3-a2-claim-binding.sql
run_fixture scripts/sql/verify-gate3-a1-pointer-consistency.sql
run_fixture scripts/sql/verify-gate3-a2-p1-p3.sql
run_fixture scripts/sql/verify-gate3-claim-span-proofs.sql
echo "A1 VERIFIED PUBLICATION / SHADOW MODE / ACL / DIRECT-WRITE GUARD / RETIRED BACKFILL: PASS"
echo "GATE 3 SHADOW ISOLATION / LEGACY ASSESSMENT + BOOTSTRAP / A2 CLAIM BINDING / A1 POINTER / P-1..P-3: PASS"
echo "B8.2 CUSTOMER MAPPING LIFECYCLE / ACL / HISTORY / HISTORICAL PINS: PASS"
echo "FRESH REPLAY: PASS (${#migrations[@]} migrations)"
echo "PHASE 1B MIGRATION LEDGER / OBJECT REPLAY: PASS"
echo "PHASE 1B PAGE / FRAGMENT PROVENANCE INSERT / UPDATE MATRIX: PASS"
echo "PHASE 1B COMPATIBLE REAPPLY / INCOMPATIBLE DRIFT DETECTION: PASS"
echo "PHASE 1B PUBLISHER CATALOG / GRANT / RPC ROUND TRIP: PASS"
echo "DATABASE APPEND-ONLY / IDEMPOTENCY: PASS"
echo "DATABASE VERIFIED/CANONICAL ANTI-CAST / SNAPSHOT CLOSURE / TENANT RLS: PASS"
echo "DATABASE SERVICE-ROLE RPC-ONLY WRITE / TRUNCATE REJECTION: PASS"
echo "DATABASE DEPENDENCY CLOSURE RLS-INDEPENDENCE / PRIVILEGE ISOLATION: PASS"
echo "DATABASE DEPENDENCY CLOSURE MISSING / MISMATCHED NEGATIVES: PASS"
echo "DATABASE STEP1 SHADOW IDEMPOTENCY / DIVERGENCE / ATOMICITY: PASS"
echo "DATABASE STEP1 CONCURRENT RETRY CONVERGENCE: PASS"
echo "DATABASE P2 IMMUTABLE SOURCE IDENTITY / RETRY / CONFLICT: PASS"
echo "PHASE 11E B3A/B3B DIRECT POSTGRESQL QUALIFICATION: PASS"
echo "DATABASE LINEAR PROJECTION ACL / CLAIM / RECOVERY / WITHDRAWAL: PASS"
echo "DATABASE STEP3 TABLE ARTIFACT RLS / APPEND-ONLY / RPC-ONLY SCHEMA: PASS"
echo "DATABASE STEP3 CELL RECONSTRUCTION / QUARANTINE CLOSURE / ATOMICITY: PASS"
echo "DATABASE STEP3 SEMANTIC DIVERGENCE / ATOMIC ROLLBACK: PASS"
echo "DATABASE STEP3 CONCURRENT DIVERGENCE / PARTIAL-ROW REJECTION: PASS"
echo "PHASE 12 RECOVERY DATABASE AUTHORITY / IDEMPOTENCY / ACL: PASS"
echo "PHASE 12 EFFECTIVE CONFIRMATION / CONCURRENCY: PASS"
echo "PHASE 15 RECOVERY GENERATION OUTCOME / ACL / IMMUTABILITY: PASS"
echo "B3 REGION-BOUND HUMAN ASSERTION ACL / IDEMPOTENCY / CHAIN / IMMUTABILITY: PASS"
echo "B3 REGION-BOUND ASSERTION TYPESCRIPT ADAPTER ROUND TRIP: PASS"
echo "B4.2 VALUE-READING PROPOSAL IMMUTABILITY / VERIFIED HUMAN PROMOTION / ONE ROAD TO TRUTH: PASS"
echo "B4.2 VALUE-READING TYPESCRIPT ADAPTER ROUND TRIP: PASS"
echo "B4.3 VALUE-READING OUTCOMES: ONE PER REQUEST / TYPED / GATE-COHERENT / SCOPED / IMMUTABLE: PASS"
echo "B4.3 VALUE-READING ENGINE FIXTURE ROUND TRIP: PASS"
echo "B4.5 VALUE-READING RENDER-DIGEST BINDING / UNRENDERED EVIDENCE OUTCOME: PASS"
