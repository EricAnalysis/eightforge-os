-- V1 validation run result lock (2026-12-01).
--
-- After 20261129040000 a completed run's identity is immutable, but its
-- recorded result was still member-writable through pvr_runs_update_org:
-- status (including moving it away from 'complete'), findings/critical/
-- warning/info counts, rules_applied, completed_at and terminal_reason.
-- Because a bound revision survives a status change, a member could also move
-- a completed run out of 'complete', edit its counts, and move it back
-- (20261129030000 only requires a bound revision to enter 'complete').
--
-- Rule: a completed validation run is final. Once OLD.status = 'complete',
-- no column except updated_at may change, for every writer (authenticated,
-- anon, service_role and the table owner alike), with 23001, the same code the
-- completed-run identity and revision rules already use.
--
-- No legitimate writer is affected: every trusted path (admission, claim,
-- renew, fail, complete_validation_run_bound, complete_precedence_validation_run,
-- the server's markValidationRunFailed and rules_applied attach) only updates
-- pending or running runs, and both completion functions return early, without
-- writing, on a run that is already complete.
--
-- No role, policy, grant, column, constraint or function signature changes;
-- no existing row is rewritten. A future maintenance migration that must
-- rewrite completed runs has to disable this trigger explicitly.

CREATE OR REPLACE FUNCTION public.project_validation_run_result_lock()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  -- updated_at is maintained by tr_project_validation_runs_updated_at and is
  -- the only column a no-op update of a completed run may move.
  IF (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
    RAISE EXCEPTION 'completed validation run is final' USING ERRCODE = 'restrict_violation',
      DETAIL = 'a completed run''s status, counts, rules and timestamps are written once by its completion';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.project_validation_run_result_lock() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS project_validation_runs_result_lock ON public.project_validation_runs;
CREATE TRIGGER project_validation_runs_result_lock BEFORE UPDATE ON public.project_validation_runs
  FOR EACH ROW WHEN (OLD.status = 'complete')
  EXECUTE FUNCTION public.project_validation_run_result_lock();
