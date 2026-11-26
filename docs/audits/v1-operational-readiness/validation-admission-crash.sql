\set ON_ERROR_STOP 1
-- Disposable only. Model a worker that exits after the application claims its
-- pending run. An old run_at avoids wall-clock waits and exercises the real RPC.
BEGIN;
INSERT INTO public.organizations (id, name)
VALUES ('ef260001-0000-4000-8000-000000000001', 'Validation crash control');
INSERT INTO public.projects (id, organization_id, name)
VALUES ('ef260001-0000-4000-8000-000000000002', 'ef260001-0000-4000-8000-000000000001', 'Validation crash control');

CREATE FUNCTION pg_temp.request_validation(text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.admit_document_precedence_validation(
    'ef260001-0000-4000-8000-000000000001', 'ef260001-0000-4000-8000-000000000002',
    NULL, $1, 'sync', 'test', NULL, NULL, NULL)
$$;

DO $$
DECLARE
  project constant uuid := 'ef260001-0000-4000-8000-000000000002';
  first_request jsonb := pg_temp.request_validation(repeat('a', 40));
  crashed_run uuid := (first_request->>'run_id')::uuid;
  newer_run uuid;
  same_retry jsonb;
  changed_retry jsonb;
BEGIN
  IF first_request->>'status' IS DISTINCT FROM 'admitted' THEN
    RAISE EXCEPTION 'Fixture did not admit the original run';
  END IF;
  UPDATE public.project_validation_runs SET status = 'running', run_at = clock_timestamp() - interval '1 day'
    WHERE id = crashed_run AND project_id = project AND precedence_admitted AND status = 'pending';
  IF NOT FOUND THEN RAISE EXCEPTION 'Fixture did not claim the original run'; END IF;

  IF EXISTS (SELECT 1 FROM public.project_validation_runs WHERE project_id = project
      AND status IN ('pending', 'running') AND run_at >= clock_timestamp() - interval '30 seconds') THEN
    RAISE EXCEPTION 'Aged running row should be outside the ordinary trigger debounce';
  END IF;
  -- Ordinary validation writes a different, non-admitted row. Simulate only its
  -- durable completion, then test the admission boundary for subsequent inputs.
  INSERT INTO public.project_validation_runs (project_id, status, triggered_by, inputs_snapshot_hash, rule_version)
    VALUES (project, 'complete', 'manual', repeat('b', 40), 'test') RETURNING id INTO newer_run;
  IF NOT EXISTS (SELECT 1 FROM public.project_validation_runs
      WHERE id = newer_run AND status = 'complete' AND NOT precedence_admitted)
    OR NOT EXISTS (SELECT 1 FROM public.project_validation_runs
      WHERE id = crashed_run AND status = 'running' AND completed_at IS NULL)
    OR (SELECT count(*) FROM public.activity_events WHERE project_id = project
        AND event_type = 'validation_run_requested' AND new_value->>'run_id' = crashed_run::text) <> 1 THEN
    RAISE EXCEPTION 'Expected ordinary completion and original crash audit trail to coexist';
  END IF;
  RAISE NOTICE 'CRASH_AUDIT_AND_ORDINARY_COMPLETION_COEXIST=PASS';

  same_retry := pg_temp.request_validation(repeat('a', 40));
  changed_retry := pg_temp.request_validation(repeat('c', 40));
  IF same_retry->>'status' IS DISTINCT FROM 'admitted'
    OR same_retry->>'run_id' IS NULL OR same_retry->>'run_id' = crashed_run::text
    OR changed_retry->>'status' IS DISTINCT FROM 'in_flight'
    OR NOT EXISTS (SELECT 1 FROM public.project_validation_runs
        WHERE id = crashed_run AND status = 'failed' AND completed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'ABANDONED_RUN_RECOVERY=FAIL: expected one new reservation and a retained failed original % after newer manual completion (%, %)',
      crashed_run, same_retry, changed_retry;
  END IF;
  RAISE NOTICE 'ABANDONED_RUN_RECOVERY=PASS';
END;
$$;
ROLLBACK;
