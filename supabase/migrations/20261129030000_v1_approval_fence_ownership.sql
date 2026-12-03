-- V1 R-3 independent audit remediation, defect 1: both fence revisions are
-- database-owned.
--
-- Codex's audit of 20261129010000 showed that an ordinary same-organization
-- member could set both revision columns, through the existing RLS UPDATE
-- policies on projects and project_validation_runs. Setting both to 50 let
-- write_approval_task_fenced create a task.
--
-- Ownership rule: only a trusted writer may write either revision column. A
-- trusted writer is the table owner, or the owner of the fence functions
-- (current_user inside their SECURITY DEFINER bodies, e.g.
-- public.bump_authority_input_revision and the completion functions of
-- 20261129020000). A direct statement by anon, authenticated or service_role
-- is refused, whether it is an INSERT, a first NULL-to-value assignment or a
-- later change. The project revision only ever increases.
--
-- Additive on purpose: 20261129010000 and 20261129020000 are unchanged and a
-- database at either upgrades in place. No row is rewritten.
SET lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.authority_fence_trusted_writer(p_relid oid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT current_user = pg_catalog.pg_get_userbyid(c.relowner)
      OR current_user = (SELECT pg_catalog.pg_get_userbyid(f.proowner) FROM pg_catalog.pg_proc f
                          WHERE f.oid = 'public.bump_authority_input_revision(uuid[])'::pg_catalog.regprocedure)
    FROM pg_catalog.pg_class c WHERE c.oid = p_relid
$$;
-- The guards below run as the caller and call this for every role, so it stays
-- executable by all. It only reports whether the caller is a trusted writer.
GRANT EXECUTE ON FUNCTION public.authority_fence_trusted_writer(oid) TO PUBLIC;

-- The project revision.
CREATE OR REPLACE FUNCTION public.authority_input_revision_owner_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  -- SECURITY INVOKER on purpose: current_user is the caller, or the owner inside
  -- a SECURITY DEFINER fence function.
  IF NOT public.authority_fence_trusted_writer(TG_RELID) THEN
    RAISE EXCEPTION 'project authority input revision is database-owned'
      USING ERRCODE = 'insufficient_privilege', DETAIL = 'only the input fence may change it';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.authority_input_revision IS NULL
      OR NEW.authority_input_revision < OLD.authority_input_revision) THEN
    RAISE EXCEPTION 'project authority input revision only increases' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS authority_input_revision_owner_guard_ins ON public.projects;
CREATE TRIGGER authority_input_revision_owner_guard_ins BEFORE INSERT ON public.projects
  FOR EACH ROW WHEN (NEW.authority_input_revision IS DISTINCT FROM 0)
  EXECUTE FUNCTION public.authority_input_revision_owner_guard();
DROP TRIGGER IF EXISTS authority_input_revision_owner_guard_upd ON public.projects;
CREATE TRIGGER authority_input_revision_owner_guard_upd BEFORE UPDATE ON public.projects
  FOR EACH ROW WHEN (NEW.authority_input_revision IS DISTINCT FROM OLD.authority_input_revision)
  EXECUTE FUNCTION public.authority_input_revision_owner_guard();

-- 209's validation-phase bump rewrote NEW as the caller, which the guard would
-- refuse for a legitimate phase change. The bump now goes through the owner-run
-- fence function, after the row is written, in the same transaction.
DROP TRIGGER IF EXISTS authority_input_fence_phase ON public.projects;
DROP FUNCTION IF EXISTS public.authority_input_fence_project_phase();
CREATE OR REPLACE FUNCTION public.authority_input_fence_project_phase()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.bump_authority_input_revision(ARRAY[NEW.id]);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.authority_input_fence_project_phase() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER authority_input_fence_phase AFTER UPDATE OF validation_phase ON public.projects
  FOR EACH ROW WHEN (OLD.validation_phase IS DISTINCT FROM NEW.validation_phase)
  EXECUTE FUNCTION public.authority_input_fence_project_phase();

-- The run revision: 20261129020000's binding rules, plus ownership.
CREATE OR REPLACE FUNCTION public.project_validation_run_revision_binding()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_trusted boolean := public.authority_fence_trusted_writer(TG_RELID);
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.inputs_authority_revision IS NOT NULL AND NOT v_trusted THEN
      RAISE EXCEPTION 'validation run inputs authority revision is database-owned'
        USING ERRCODE = 'insufficient_privilege', DETAIL = 'bind it with public.complete_validation_run_bound';
    END IF;
  ELSIF NEW.inputs_authority_revision IS DISTINCT FROM OLD.inputs_authority_revision THEN
    IF OLD.inputs_authority_revision IS NOT NULL THEN
      RAISE EXCEPTION 'validation run inputs authority revision is immutable' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT v_trusted THEN
      RAISE EXCEPTION 'validation run inputs authority revision is database-owned'
        USING ERRCODE = 'insufficient_privilege', DETAIL = 'bind it with public.complete_validation_run_bound';
    END IF;
  END IF;
  IF NEW.status = 'complete' AND NEW.inputs_authority_revision IS NULL
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'complete') THEN
    RAISE EXCEPTION 'validation run cannot complete without a bound inputs authority revision'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
