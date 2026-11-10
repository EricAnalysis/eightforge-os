-- Workflow Assessment claim lifecycle integrity, phase 2 of 2 (enforcement).
--
-- APPLY ONLY AFTER every production instance runs the fenced application
-- (claim_fenced_workflow_assessment_attempt). Merging to main applies this
-- migration to production, so it ships in its own pull request, merged only
-- after the application from phase 1 is verified live everywhere.
--
-- Removes every unfenced write path the previous application revision used:
--   * the legacy claim (no token) and the legacy finalize (no token);
--   * direct application inserts into workflow_assessments;
--   * direct workflow_assessment rows in the provider-call telemetry ledger
--     (every Workflow Assessment observation is written by the fenced call
--     ledger, exactly one per logical call).
-- And adds the reverse half of the success invariant: an assessment linked to
-- an attempt commits only with that attempt succeeded.
--
-- An older application revision that is still serving fails closed: its claim
-- RPC no longer exists, so it claims nothing and calls no provider.
--
-- Precondition: no live legacy claim. One left by the previous revision is
-- terminalized by recover_abandoned_workflow_assessment_attempts once its
-- lease plus grace has passed; re-run this migration afterwards.
--
-- The check and the guarantee are one statement. A legacy claim still inside
-- its transaction is invisible to a plain check and would commit after it, and
-- dropping its entry point does not stop a call already executing it. So:
--   * the lock waits for every in-flight claim or attempt change to commit, then
--     holds off new ones, so the check sees every committed claim;
--   * the constraint, effective when this statement commits, refuses any legacy
--     claim that entered the old entry point and waited on the lock.

DO $precondition$
BEGIN
  LOCK TABLE public.workflow_assessment_attempts IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (
    SELECT 1 FROM public.workflow_assessment_attempts AS attempt
    WHERE attempt.status = 'claimed' AND attempt.claim_protocol IS DISTINCT FROM 'fenced'
  ) THEN
    RAISE EXCEPTION 'a live legacy workflow assessment claim exists; wait for recovery to terminalize it, then apply this migration'
      USING ERRCODE = 'object_in_use';
  END IF;
  ALTER TABLE public.workflow_assessment_attempts
    ADD CONSTRAINT workflow_assessment_attempts_claimed_is_fenced
    CHECK (status <> 'claimed' OR claim_protocol IS NOT DISTINCT FROM 'fenced');
END
$precondition$;

-- 1. Legacy entry points are removed (not left beside the fenced ones).
DROP FUNCTION public.claim_workflow_assessment_attempt(integer, uuid, uuid[], uuid[], integer);
DROP FUNCTION public.finalize_workflow_assessment_attempt(uuid, text, text);

-- 2. Assessments are written only by the atomic success transaction (owner
--    context). The application role keeps SELECT.
REVOKE INSERT ON TABLE public.workflow_assessments FROM service_role;
REVOKE EXECUTE ON FUNCTION public.workflow_assessment_legacy_insert_attempt(uuid, boolean) FROM service_role;

-- A linked assessment commits only with its attempt succeeded (the attempt
-- side, succeeded => exactly one linked assessment, is phase 1's constraint).
CREATE FUNCTION public.require_workflow_assessment_attempt_succeeded()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.source_attempt_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.workflow_assessment_attempts AS attempt
    WHERE attempt.id = NEW.source_attempt_id AND attempt.status = 'succeeded'
      AND attempt.source_submission_id = NEW.source_submission_id) THEN
    RAISE EXCEPTION 'workflow assessment % is linked to attempt % that did not succeed', NEW.id, NEW.source_attempt_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION public.require_workflow_assessment_attempt_succeeded() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.require_workflow_assessment_attempt_succeeded() FROM PUBLIC, anon, authenticated, service_role;

CREATE CONSTRAINT TRIGGER workflow_assessments_attempt_succeeded
  AFTER INSERT ON public.workflow_assessments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.require_workflow_assessment_attempt_succeeded();

-- 3. Workflow Assessment telemetry rows come only from the fenced call ledger,
--    which marks its own transaction-local write. Other workflows unchanged.
CREATE FUNCTION public.guard_workflow_assessment_call_observation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.workflow = 'workflow_assessment'
     AND COALESCE(pg_catalog.current_setting('eightforge.workflow_assessment_call_ledger', true), '') = '' THEN
    RAISE EXCEPTION 'workflow assessment provider calls are recorded only through the claim-fenced call ledger'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.guard_workflow_assessment_call_observation() OWNER TO postgres;

CREATE TRIGGER forgewing_provider_call_observations_workflow_assessment_ledger
  BEFORE INSERT ON public.forgewing_provider_call_observations
  FOR EACH ROW EXECUTE FUNCTION public.guard_workflow_assessment_call_observation();
