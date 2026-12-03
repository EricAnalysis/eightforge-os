-- V1 R-3 independent audit remediation, defect 3: a validation run completes
-- only atomically bound to the revision of the inputs it evaluated.
--
-- Codex's audit of 20261129010000 observed that a run became complete (and
-- project validation state was published) before its inputs revision was
-- written in a separate statement: status=complete, revision=NULL, then
-- status=complete, revision=8.
--
-- Completion rule: no role, the table owner included, can make a run
-- 'complete' without a bound inputs revision. The service-role completion
-- functions below do three things in one transaction, under the project row
-- lock that the input writers bump through: bind the revision, publish the
-- project validation state, and complete the run. They refuse (55000, so
-- PostgREST does not retry) unless the run's inputs revision is still the
-- project's current one. A refusal therefore publishes nothing and leaves the
-- run unfinished.
--
-- Additive on purpose: 20261129010000 is unchanged (its audited bytes stand)
-- and a database at 209 upgrades in place. Existing rows are not rewritten.
-- 209 backfilled every complete run to revision 0. A complete run with a NULL
-- revision is possible only where 209 ran without this migration; it stays as
-- recorded and unfenced, so approval eligibility refuses it (inputs_unfenced).
-- Its count is reported below.
SET lock_timeout = '10s';

-- The run revision is written once, and a run never completes without it.
-- (Replaces 209's write-once trigger, which fired only on revision updates.)
DROP TRIGGER IF EXISTS project_validation_runs_revision_write_once ON public.project_validation_runs;
DROP FUNCTION IF EXISTS public.project_validation_run_revision_write_once();
CREATE OR REPLACE FUNCTION public.project_validation_run_revision_binding()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.inputs_authority_revision IS NOT NULL
     AND NEW.inputs_authority_revision IS DISTINCT FROM OLD.inputs_authority_revision THEN
    RAISE EXCEPTION 'validation run inputs authority revision is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'complete' AND NEW.inputs_authority_revision IS NULL
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'complete') THEN
    RAISE EXCEPTION 'validation run cannot complete without a bound inputs authority revision'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS project_validation_runs_revision_binding ON public.project_validation_runs;
CREATE TRIGGER project_validation_runs_revision_binding BEFORE INSERT OR UPDATE ON public.project_validation_runs
  FOR EACH ROW EXECUTE FUNCTION public.project_validation_run_revision_binding();

-- Atomic completion of an ordinary run.
CREATE OR REPLACE FUNCTION public.complete_validation_run_bound(
  p_project_id uuid,
  p_run_id uuid,
  p_inputs_authority_revision bigint,
  p_validation_status text,
  p_validation_summary jsonb,
  p_counts jsonb
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_current bigint; v_run record;
BEGIN
  IF p_inputs_authority_revision IS NULL THEN
    RAISE EXCEPTION 'validation_inputs_unfenced' USING ERRCODE = '55000';
  END IF;
  -- The project row first: the lock every input writer's bump takes.
  SELECT authority_input_revision INTO v_current FROM public.projects WHERE id = p_project_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'validation_project_not_found' USING ERRCODE = '55000'; END IF;
  SELECT status, inputs_authority_revision, precedence_admitted INTO v_run FROM public.project_validation_runs
   WHERE id = p_run_id AND project_id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'validation_run_not_found' USING ERRCODE = '55000'; END IF;
  IF v_run.precedence_admitted THEN
    RAISE EXCEPTION 'validation_run_admitted' USING ERRCODE = '55000',
      DETAIL = 'admitted runs complete through public.complete_precedence_validation_run';
  END IF;
  -- An exact repeat (e.g. a retry after a lost response) is idempotent.
  IF v_run.status = 'complete' THEN
    IF v_run.inputs_authority_revision = p_inputs_authority_revision THEN RETURN 'already_complete'; END IF;
    RAISE EXCEPTION 'validation_run_completed_at_other_revision' USING ERRCODE = '55000';
  END IF;
  IF v_run.status <> 'running' THEN
    RAISE EXCEPTION 'validation_run_not_running' USING ERRCODE = '55000', DETAIL = format('status %s', v_run.status);
  END IF;
  IF v_current <> p_inputs_authority_revision THEN
    RAISE EXCEPTION 'validation_inputs_changed' USING ERRCODE = '55000',
      DETAIL = format('inputs read at revision %s, current %s', p_inputs_authority_revision, v_current);
  END IF;

  UPDATE public.projects
     SET validation_status = p_validation_status, validation_summary_json = p_validation_summary
   WHERE id = p_project_id;
  UPDATE public.project_validation_runs
     SET status = 'complete',
         findings_count = (p_counts->>'findings_count')::integer,
         critical_count = (p_counts->>'critical_count')::integer,
         warning_count = (p_counts->>'warning_count')::integer,
         info_count = (p_counts->>'info_count')::integer,
         completed_at = clock_timestamp(),
         inputs_authority_revision = p_inputs_authority_revision
   WHERE id = p_run_id;
  RETURN 'completed';
END $$;
REVOKE ALL ON FUNCTION public.complete_validation_run_bound(uuid, uuid, bigint, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_validation_run_bound(uuid, uuid, bigint, text, jsonb, jsonb) TO service_role;

-- Atomic completion of an admitted precedence run. Same contract as
-- 20261117320500 (lease ownership; an exact repeat returns true; false means
-- ownership lost), plus the bound inputs revision.
DROP FUNCTION IF EXISTS public.complete_precedence_validation_run(uuid, uuid, uuid, text, jsonb, jsonb);
CREATE FUNCTION public.complete_precedence_validation_run(
  p_project_id uuid, p_run_id uuid, p_lease_token uuid,
  p_validation_status text, p_validation_summary jsonb, p_counts jsonb,
  p_inputs_authority_revision bigint
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run record; v_current bigint;
BEGIN
  IF p_inputs_authority_revision IS NULL THEN
    RAISE EXCEPTION 'validation_inputs_unfenced' USING ERRCODE = '55000';
  END IF;
  -- The project row first (the order admission uses), then the run.
  SELECT authority_input_revision INTO v_current FROM public.projects WHERE id = p_project_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT status, lease_token, lease_expires_at, inputs_authority_revision INTO v_run FROM public.project_validation_runs
   WHERE id = p_run_id AND project_id = p_project_id AND precedence_admitted FOR UPDATE;
  IF NOT FOUND OR v_run.lease_token IS DISTINCT FROM p_lease_token THEN RETURN false; END IF;
  -- An exact repeat of a completed publication.
  IF v_run.status = 'complete' THEN
    IF v_run.inputs_authority_revision = p_inputs_authority_revision THEN RETURN true; END IF;
    RAISE EXCEPTION 'validation_run_completed_at_other_revision' USING ERRCODE = '55000';
  END IF;
  IF v_run.status <> 'running' OR v_run.lease_expires_at <= clock_timestamp() THEN RETURN false; END IF;
  IF v_current <> p_inputs_authority_revision THEN
    RAISE EXCEPTION 'validation_inputs_changed' USING ERRCODE = '55000',
      DETAIL = format('inputs read at revision %s, current %s', p_inputs_authority_revision, v_current);
  END IF;

  UPDATE public.projects
     SET validation_status = p_validation_status, validation_summary_json = p_validation_summary
   WHERE id = p_project_id;
  UPDATE public.project_validation_runs
     SET status = 'complete',
         findings_count = (p_counts->>'findings_count')::integer,
         critical_count = (p_counts->>'critical_count')::integer,
         warning_count = (p_counts->>'warning_count')::integer,
         info_count = (p_counts->>'info_count')::integer,
         completed_at = clock_timestamp(), lease_expires_at = NULL,
         inputs_authority_revision = p_inputs_authority_revision
   WHERE id = p_run_id;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.complete_precedence_validation_run(uuid, uuid, uuid, text, jsonb, jsonb, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_precedence_validation_run(uuid, uuid, uuid, text, jsonb, jsonb, bigint) TO service_role;

-- Report the rows this migration does not rewrite (see the header).
DO $$
DECLARE v_unbound bigint;
BEGIN
  SELECT count(*) INTO v_unbound FROM public.project_validation_runs
   WHERE status = 'complete' AND inputs_authority_revision IS NULL;
  RAISE NOTICE 'R-3 remediation: % complete run(s) without a bound revision (left as recorded; unfenced)', v_unbound;
END $$;
