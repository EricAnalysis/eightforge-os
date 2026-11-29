-- Run only on a disposable migrated database.
BEGIN;
INSERT INTO public.organizations (id, name)
VALUES ('eaf26000-0000-4000-8000-000000000001', 'Precedence admission fixture');
INSERT INTO public.projects (id, organization_id, name)
VALUES ('eaf26000-0000-4000-8000-000000000002', 'eaf26000-0000-4000-8000-000000000001', 'Precedence admission fixture');

CREATE FUNCTION pg_temp.admit(p_hash text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.admit_document_precedence_validation(
    'eaf26000-0000-4000-8000-000000000001', 'eaf26000-0000-4000-8000-000000000002', NULL,
    p_hash, 'sync', 'test', NULL, NULL, NULL)
$$;
DO $$
DECLARE
  v_first jsonb;
  v_second jsonb;
  v_project uuid := 'eaf26000-0000-4000-8000-000000000002';
BEGIN
  v_first := pg_temp.admit(repeat('a', 40));
  IF v_first->>'status' IS DISTINCT FROM 'admitted' THEN
    RAISE EXCEPTION 'first admission failed: %', v_first;
  END IF;
  IF (pg_temp.admit(repeat('a', 40)))->>'status' IS DISTINCT FROM 'in_flight'
     OR (pg_temp.admit(repeat('b', 40)))->>'status' IS DISTINCT FROM 'in_flight' THEN
    RAISE EXCEPTION 'overlap admitted an additional validation';
  END IF;
  IF (SELECT count(*) FROM public.project_validation_runs WHERE project_id = v_project) <> 1
    OR (SELECT count(*) FROM public.activity_events WHERE project_id = v_project
        AND event_type = 'validation_run_requested' AND new_value->>'run_id' = v_first->>'run_id') <> 1 THEN
    RAISE EXCEPTION 'admitted run and its journal did not agree';
  END IF;
  RAISE NOTICE 'PVA1_ACTIVE_ADMISSION_HAS_ONE_REQUEST_AND_RUN=PASS';

  UPDATE public.project_validation_runs SET status = 'failed' WHERE id = (v_first->>'run_id')::uuid;
  v_second := pg_temp.admit(repeat('a', 40));
  IF v_second->>'status' IS DISTINCT FROM 'admitted' OR v_second->>'run_id' = v_first->>'run_id' THEN
    RAISE EXCEPTION 'failed attempt was not recoverable';
  END IF;
  UPDATE public.project_validation_runs SET status = 'complete', inputs_authority_revision = 0 WHERE id = (v_second->>'run_id')::uuid; -- V1 R-3: bound revision
  IF (pg_temp.admit(repeat('a', 40)))->>'status' IS DISTINCT FROM 'unchanged'
     OR (pg_temp.admit(repeat('b', 40)))->>'status' IS DISTINCT FROM 'admitted' THEN
    RAISE EXCEPTION 'completed hash replay or changed hash admission is wrong';
  END IF;
  RAISE NOTICE 'PVA2_FAILED_RETRIES_COMPLETED_DEDUPES_AND_CHANGED_RUNS=PASS';
END;
$$;

ALTER TABLE public.activity_events ADD CONSTRAINT fixture_validation_journal_unavailable
  CHECK (NOT (project_id = 'eaf26000-0000-4000-8000-000000000002'
    AND event_type = 'validation_run_requested' AND new_value->>'inputs_snapshot_hash' = repeat('c', 40))) NOT VALID;

DO $$
BEGIN
  UPDATE public.project_validation_runs SET status = 'complete', inputs_authority_revision = 0 WHERE project_id = 'eaf26000-0000-4000-8000-000000000002'; -- V1 R-3: bound revision
  BEGIN
    PERFORM pg_temp.admit(repeat('c', 40));
    RAISE EXCEPTION 'admission survived rejected journal';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.project_validation_runs WHERE project_id = 'eaf26000-0000-4000-8000-000000000002'
      AND inputs_snapshot_hash = repeat('c', 40)) THEN
    RAISE EXCEPTION 'run row survived rejected journal';
  END IF;
  RAISE NOTICE 'PVA3_REJECTED_JOURNAL_ROLLS_BACK_ADMISSION=PASS';
END;
$$;
DO $$
DECLARE
  v_project uuid := 'eaf26000-0000-4000-8000-000000000002';
  v_pending jsonb := pg_temp.admit(repeat('d',40));
  v_recovered jsonb;
BEGIN
  IF v_pending->>'status' IS DISTINCT FROM 'admitted' THEN RAISE EXCEPTION 'pending setup'; END IF;
  UPDATE public.project_validation_runs SET run_at = clock_timestamp() - interval '1 minute'
    WHERE id = (v_pending->>'run_id')::uuid AND status = 'pending';
  v_recovered := pg_temp.admit(repeat('d',40));
  IF v_recovered->>'status' IS DISTINCT FROM 'admitted'
    OR v_recovered->>'run_id' = v_pending->>'run_id'
    OR NOT EXISTS (SELECT 1 FROM public.project_validation_runs
      WHERE project_id = v_project AND id = (v_pending->>'run_id')::uuid AND status = 'failed') THEN
    RAISE EXCEPTION 'abandoned reservation not retired';
  END IF;
  -- 20261117320500: a running run is owned through its lease. A worker that
  -- claimed its run and keeps renewing is not reclaimed however long it runs
  -- (an expired lease is retired: verify-v1-validation-run-ownership.sql).
  IF public.claim_precedence_validation_run(v_project, (v_recovered->>'run_id')::uuid) IS NULL THEN
    RAISE EXCEPTION 'the recovered reservation could not be claimed';
  END IF;
  UPDATE public.project_validation_runs
    SET run_at = clock_timestamp() - interval '1 hour'
    WHERE id = (v_recovered->>'run_id')::uuid;
  IF (pg_temp.admit(repeat('d',40)))->>'status' IS DISTINCT FROM 'in_flight' THEN
    RAISE EXCEPTION 'a long-running arrived run was reclaimed';
  END IF;
  RAISE NOTICE 'PVA4_UNSTARTED_RESERVATION_RECOVERS_ACTIVE_RUN_DOES_NOT_EXPIRE=PASS';
END;
$$;
ROLLBACK;
