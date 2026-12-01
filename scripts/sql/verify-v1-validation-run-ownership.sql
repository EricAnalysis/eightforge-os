-- V1 operational blocker closure V1-R1: admitted precedence validation run
-- ownership (20261117320500). DISPOSABLE databases only; rolls back.
-- Ages leases and reservations by rewriting their timestamps (no wall-clock waits).
-- VO1  normal claim, renewal and fenced completion; an exact repeat completion is a no-op
-- VO2  a worker that dies before claiming: its reservation expires, the next request admits
-- VO3  a worker that dies after running: the expired lease is retired with its history kept
-- VO4  a partial result (findings) from the abandoned attempt stays attached to it
-- VO5  a slow worker inside its lease is never retired (no silent cancellation)
-- VO6  after transfer the old worker can neither renew nor complete nor fail the successor
-- VO7  new inputs while the old run is abandoned are admitted; exact duplicates dedupe
-- VO8  completion is atomic: a rejected summary leaves the run running and the project unchanged
-- VO9  tenant and project scoping; service-only grants
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO public.organizations (id, name) VALUES
  ('eaf26500-0000-4000-8000-000000000001', 'Validation ownership'),
  ('eaf26500-0000-4000-8000-000000000009', 'Other organization');
INSERT INTO public.projects (id, organization_id, name) VALUES
  ('eaf26500-0000-4000-8000-000000000002', 'eaf26500-0000-4000-8000-000000000001', 'Validation ownership'),
  ('eaf26500-0000-4000-8000-000000000003', 'eaf26500-0000-4000-8000-000000000001', 'Second project');

CREATE FUNCTION pg_temp.admit(p_hash text, p_project uuid DEFAULT 'eaf26500-0000-4000-8000-000000000002') RETURNS jsonb
LANGUAGE sql AS $$
  SELECT public.admit_document_precedence_validation('eaf26500-0000-4000-8000-000000000001', p_project, NULL,
    p_hash, 'sync', 'test', NULL, NULL, NULL) $$;
CREATE FUNCTION pg_temp.p() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT 'eaf26500-0000-4000-8000-000000000002'::uuid $$;
CREATE FUNCTION pg_temp.complete(p_run uuid, p_token uuid, p_status text DEFAULT 'VALIDATED') RETURNS boolean LANGUAGE sql AS $$
  -- V1 R-3 (20261129020000): completion binds the project's current inputs revision.
  SELECT public.complete_precedence_validation_run(pg_temp.p(), p_run, p_token, p_status,
    jsonb_build_object('status', p_status, 'run', p_run), '{"findings_count":1,"critical_count":0,"warning_count":1,"info_count":0}',
    (SELECT authority_input_revision FROM public.projects WHERE id = pg_temp.p())) $$;
CREATE FUNCTION pg_temp.expire(p_run uuid) RETURNS void LANGUAGE sql AS $$
  UPDATE public.project_validation_runs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = p_run $$;

DO $$
DECLARE v jsonb; v_run uuid; v_token uuid; v_token2 uuid; v_run2 uuid; v_events integer;
BEGIN
  -- VO1
  v := pg_temp.admit(repeat('a', 40)); v_run := (v->>'run_id')::uuid;
  v_token := public.claim_precedence_validation_run(pg_temp.p(), v_run);
  IF v_token IS NULL OR public.claim_precedence_validation_run(pg_temp.p(), v_run) IS NOT NULL THEN
    RAISE EXCEPTION 'VO1 claim is not exclusive';
  END IF;
  IF NOT public.renew_precedence_validation_lease(pg_temp.p(), v_run, v_token)
     OR public.renew_precedence_validation_lease(pg_temp.p(), v_run, gen_random_uuid()) THEN
    RAISE EXCEPTION 'VO1 renewal not bound to the token';
  END IF;
  -- Each mutating call is its own statement (a single expression reads one snapshot).
  IF NOT pg_temp.complete(v_run, v_token) THEN RAISE EXCEPTION 'VO1 owner could not complete'; END IF;
  IF NOT pg_temp.complete(v_run, v_token) THEN RAISE EXCEPTION 'VO1 exact repeat completion refused'; END IF;
  IF (SELECT validation_summary_json->>'run' FROM public.projects WHERE id = pg_temp.p()) IS DISTINCT FROM v_run::text
     OR (SELECT status || '/' || findings_count FROM public.project_validation_runs WHERE id = v_run) IS DISTINCT FROM 'complete/1'
     OR (pg_temp.admit(repeat('a', 40)))->>'status' IS DISTINCT FROM 'unchanged' THEN
    RAISE EXCEPTION 'VO1 fenced completion or its idempotent repeat failed';
  END IF;
  RAISE NOTICE 'VO1_NORMAL_COMPLETION_FENCED_AND_IDEMPOTENT=PASS';

  -- VO2 dies before claiming
  v := pg_temp.admit(repeat('b', 40)); v_run := (v->>'run_id')::uuid;
  IF (pg_temp.admit(repeat('b', 40)))->>'status' IS DISTINCT FROM 'in_flight' THEN RAISE EXCEPTION 'VO2 fresh reservation not in flight'; END IF;
  UPDATE public.project_validation_runs SET run_at = clock_timestamp() - interval '1 minute' WHERE id = v_run;
  v := pg_temp.admit(repeat('b', 40)); v_run2 := (v->>'run_id')::uuid;
  IF v->>'status' IS DISTINCT FROM 'admitted' OR v_run2 = v_run
     OR (SELECT status || '/' || terminal_reason FROM public.project_validation_runs WHERE id = v_run) IS DISTINCT FROM 'failed/reservation_expired'
     OR public.claim_precedence_validation_run(pg_temp.p(), v_run) IS NOT NULL THEN
    RAISE EXCEPTION 'VO2 abandoned reservation not recovered: %', v;
  END IF;
  RAISE NOTICE 'VO2_UNCLAIMED_RESERVATION_RECOVERED=PASS';

  -- VO3 + VO4 dies after running, after writing a partial result
  v_token := public.claim_precedence_validation_run(pg_temp.p(), v_run2);
  INSERT INTO public.project_validation_findings (run_id, project_id, rule_id, check_key, category, severity, status,
      subject_type, subject_id)
    VALUES (v_run2, pg_temp.p(), 'R', 'R:partial', 'financial_integrity', 'warning', 'open', 'project', 'partial');
  IF (pg_temp.admit(repeat('c', 40)))->>'status' IS DISTINCT FROM 'in_flight' THEN RAISE EXCEPTION 'VO5 live lease retired'; END IF;
  RAISE NOTICE 'VO5_LIVE_LEASE_NOT_CANCELLED=PASS';
  PERFORM pg_temp.expire(v_run2);
  SELECT count(*) INTO v_events FROM public.activity_events WHERE project_id = pg_temp.p();
  v := pg_temp.admit(repeat('c', 40));
  IF v->>'status' IS DISTINCT FROM 'admitted'
     OR (SELECT status || '/' || terminal_reason FROM public.project_validation_runs WHERE id = v_run2) IS DISTINCT FROM 'failed/lease_expired'
     OR (SELECT count(*) FROM public.activity_events WHERE project_id = pg_temp.p() AND entity_id = v_run2
           AND event_type = 'status_changed' AND new_value->>'terminal_reason' = 'lease_expired') <> 1
     OR (SELECT count(*) FROM public.activity_events WHERE project_id = pg_temp.p() AND event_type = 'validation_run_requested'
           AND new_value->>'run_id' = v_run2::text) <> 1
     OR (SELECT count(*) FROM public.activity_events WHERE project_id = pg_temp.p()) <> v_events + 2 THEN
    RAISE EXCEPTION 'VO3 abandoned run not retired with its history: %', v;
  END IF;
  RAISE NOTICE 'VO3_ABANDONED_RUN_RETIRED_HISTORY_KEPT=PASS';
  IF (SELECT count(*) FROM public.project_validation_findings WHERE run_id = v_run2) <> 1 THEN
    RAISE EXCEPTION 'VO4 the abandoned attempt''s partial result was lost';
  END IF;
  RAISE NOTICE 'VO4_PARTIAL_RESULT_KEPT_ON_ABANDONED_ATTEMPT=PASS';

  -- VO6 the successor owns the project; the old worker is fenced out
  v_run := (v->>'run_id')::uuid;
  v_token2 := public.claim_precedence_validation_run(pg_temp.p(), v_run);
  IF public.renew_precedence_validation_lease(pg_temp.p(), v_run2, v_token)
     OR pg_temp.complete(v_run2, v_token)
     OR public.fail_precedence_validation_run(pg_temp.p(), v_run, v_token)
     OR (SELECT status FROM public.project_validation_runs WHERE id = v_run) IS DISTINCT FROM 'running'
     OR (SELECT validation_summary_json->>'run' FROM public.projects WHERE id = pg_temp.p())
          IS DISTINCT FROM (SELECT id::text FROM public.project_validation_runs WHERE project_id = pg_temp.p()
            AND inputs_snapshot_hash = repeat('a', 40)) THEN
    RAISE EXCEPTION 'VO6 the old worker acted after losing ownership';
  END IF;
  IF NOT pg_temp.complete(v_run, v_token2) THEN RAISE EXCEPTION 'VO6 successor could not complete'; END IF;
  RAISE NOTICE 'VO6_OLD_WORKER_FENCED_AFTER_TRANSFER=PASS';

  -- VO7 exact duplicate and changed inputs
  IF (pg_temp.admit(repeat('c', 40)))->>'status' IS DISTINCT FROM 'unchanged' THEN RAISE EXCEPTION 'VO7 exact duplicate re-ran'; END IF;
  v := pg_temp.admit(repeat('d', 40));
  IF v->>'status' IS DISTINCT FROM 'admitted' OR (pg_temp.admit(repeat('d', 40)))->>'status' IS DISTINCT FROM 'in_flight'
     OR (pg_temp.admit(repeat('e', 40)))->>'status' IS DISTINCT FROM 'in_flight' THEN
    RAISE EXCEPTION 'VO7 duplicate or concurrent changed input admitted a second run';
  END IF;
  RAISE NOTICE 'VO7_DUPLICATES_DEDUPE_CHANGED_INPUTS_ADMITTED_ONCE=PASS';

  -- VO8 atomic completion
  v_run := (v->>'run_id')::uuid; v_token := public.claim_precedence_validation_run(pg_temp.p(), v_run);
  BEGIN
    PERFORM pg_temp.complete(v_run, v_token, 'NOT_A_STATUS');
    RAISE EXCEPTION 'VO8 an invalid summary completed';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF (SELECT status FROM public.project_validation_runs WHERE id = v_run) IS DISTINCT FROM 'running'
     OR (SELECT validation_status FROM public.projects WHERE id = pg_temp.p()) IS DISTINCT FROM 'VALIDATED' THEN
    RAISE EXCEPTION 'VO8 a rejected completion left a partial publication';
  END IF;
  IF NOT public.fail_precedence_validation_run(pg_temp.p(), v_run, v_token) THEN
    RAISE EXCEPTION 'VO8 the owner could not end its failed attempt';
  END IF;
  IF (SELECT terminal_reason FROM public.project_validation_runs WHERE id = v_run) IS DISTINCT FROM 'worker_failed' THEN
    RAISE EXCEPTION 'VO8 the owner could not end its failed attempt';
  END IF;
  RAISE NOTICE 'VO8_COMPLETION_ATOMIC=PASS';

  -- VO9
  v := pg_temp.admit(repeat('f', 40), 'eaf26500-0000-4000-8000-000000000003');
  IF public.claim_precedence_validation_run(pg_temp.p(), (v->>'run_id')::uuid) IS NOT NULL THEN
    RAISE EXCEPTION 'VO9 a run was claimed through another project';
  END IF;
  BEGIN
    PERFORM public.admit_document_precedence_validation('eaf26500-0000-4000-8000-000000000009', pg_temp.p(), NULL,
      repeat('9', 40), 'sync', 'test', NULL, NULL, NULL);
    RAISE EXCEPTION 'VO9 admission crossed organizations';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- V1 R-3 (20261129020000) replaced the 6-argument completion with the revision-bound 7-argument one.
  IF has_function_privilege('authenticated', 'public.complete_precedence_validation_run(uuid,uuid,uuid,text,jsonb,jsonb,bigint)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.claim_precedence_validation_run(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.renew_precedence_validation_lease(uuid,uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fail_precedence_validation_run(uuid,uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'VO9 grants';
  END IF;
  RAISE NOTICE 'VO9_SCOPED_AND_SERVICE_ONLY=PASS';
END $$;
ROLLBACK;
