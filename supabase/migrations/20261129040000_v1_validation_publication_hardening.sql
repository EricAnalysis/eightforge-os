-- V1 validation publication hardening (2026-11-30).
--
-- Two member-writable column sets survived R-3 (20261129010000..030000):
--   1. a validation run's identity (project_id, inputs_snapshot_hash), which the
--      approval eligibility read relies on, and
--   2. the project's published validation state (validation_status,
--      validation_summary_json), which only the completion functions
--      (complete_validation_run_bound, complete_precedence_validation_run) write.
-- Both become database-owned with the ownership rule 20261129030000 already
-- applies to the authority revisions: only a trusted writer
-- (public.authority_fence_trusted_writer: the table owner, which is who the
-- SECURITY DEFINER completion functions run as) may change them. No role,
-- policy, grant or function signature changes; no existing row is rewritten.

-- 1. Validation run identity. Set once at insert by the server or the admission
--    function; nothing legitimate changes it afterwards. Non-trusted writers
--    (authenticated, anon, service_role) may never change it; once the run is
--    complete it is immutable for every writer, as its bound revision is.
CREATE OR REPLACE FUNCTION public.project_validation_run_identity_binding()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  -- SECURITY INVOKER on purpose: current_user is the caller, or the owner inside
  -- a SECURITY DEFINER function.
  IF OLD.status = 'complete' THEN
    RAISE EXCEPTION 'completed validation run identity is immutable' USING ERRCODE = 'restrict_violation',
      DETAIL = 'a completed run keeps the project and inputs hash it was validated for';
  END IF;
  IF NOT public.authority_fence_trusted_writer(TG_RELID) THEN
    RAISE EXCEPTION 'validation run identity is database-owned' USING ERRCODE = 'insufficient_privilege',
      DETAIL = 'project_id and inputs_snapshot_hash are fixed when the run is created';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS project_validation_runs_identity_binding ON public.project_validation_runs;
CREATE TRIGGER project_validation_runs_identity_binding BEFORE UPDATE ON public.project_validation_runs
  FOR EACH ROW WHEN (NEW.project_id IS DISTINCT FROM OLD.project_id
                     OR NEW.inputs_snapshot_hash IS DISTINCT FROM OLD.inputs_snapshot_hash)
  EXECUTE FUNCTION public.project_validation_run_identity_binding();

-- 2. Published project validation state. A new project starts unpublished
--    (the column defaults); only a completion function publishes.
CREATE OR REPLACE FUNCTION public.project_validation_publication_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NOT public.authority_fence_trusted_writer(TG_RELID) THEN
    RAISE EXCEPTION 'project validation publication is database-owned' USING ERRCODE = 'insufficient_privilege',
      DETAIL = 'validation_status and validation_summary_json are published only by a validation run completion';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS project_validation_publication_guard_ins ON public.projects;
CREATE TRIGGER project_validation_publication_guard_ins BEFORE INSERT ON public.projects
  FOR EACH ROW WHEN (NEW.validation_status IS DISTINCT FROM 'NOT_READY' OR NEW.validation_summary_json IS NOT NULL)
  EXECUTE FUNCTION public.project_validation_publication_guard();
DROP TRIGGER IF EXISTS project_validation_publication_guard_upd ON public.projects;
CREATE TRIGGER project_validation_publication_guard_upd BEFORE UPDATE ON public.projects
  FOR EACH ROW WHEN (NEW.validation_status IS DISTINCT FROM OLD.validation_status
                     OR NEW.validation_summary_json IS DISTINCT FROM OLD.validation_summary_json)
  EXECUTE FUNCTION public.project_validation_publication_guard();

-- Trigger functions are not callable directly; keep them off the API surface.
REVOKE ALL ON FUNCTION public.project_validation_run_identity_binding() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.project_validation_publication_guard() FROM PUBLIC, anon, authenticated;
