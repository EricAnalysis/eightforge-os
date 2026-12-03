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
--     ledger, exactly one per logical call, and is bound to that call at
--     commit; a session-settable marker is never trusted on its own).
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
-- The whole file is one statement (one DO block), so it applies atomically
-- whether or not the migration runner wraps it in a transaction: a refusal or
-- any failure leaves no enforcement change behind. Its lock wait is bounded
-- (lock_timeout, local to this transaction); on timeout it refuses with 55P03
-- and changes nothing, and it can simply be re-run.
--
-- The check and the guarantee are in that one statement. A legacy claim still
-- inside its transaction is invisible to a plain check and would commit after
-- it, and dropping its entry point does not stop a call already executing it. So:
--   * the lock waits for every in-flight claim or attempt change to commit, then
--     holds off new ones, so the check sees every committed claim;
--   * the constraint, effective when this statement commits, refuses any legacy
--     claim that entered the old entry point and waited on the lock.

DO $enforcement$
BEGIN
  PERFORM pg_catalog.set_config('lock_timeout', '10s', true);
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
AS $fn$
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
$fn$;
ALTER FUNCTION public.require_workflow_assessment_attempt_succeeded() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.require_workflow_assessment_attempt_succeeded() FROM PUBLIC, anon, authenticated, service_role;

CREATE CONSTRAINT TRIGGER workflow_assessments_attempt_succeeded
  AFTER INSERT ON public.workflow_assessments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.require_workflow_assessment_attempt_succeeded();

-- 3. Workflow Assessment telemetry rows come only from the fenced call ledger.
--    Other workflows unchanged (their direct service_role INSERT stays).
--
--    The ledger's transaction-local marker (eightforge.workflow_assessment_call_ledger)
--    is a custom setting any session can set, so it is never proof. Provenance
--    rests on the call ledger itself, which only owner-context RPCs can write
--    (service_role holds SELECT only):
--      a. at insert, the marker must name an open call (intent, unlinked) of a
--         live claimed fenced attempt, and the row must carry that call's
--         identity: organization, budget reservation, request digest, model;
--      b. at commit, the row must be the one observation a resolved call links,
--         with the call's outcome, and that call must still be bound to its
--         attempt's organization, submission, reservation and claim identity.
--    Only the ledger RPCs perform the link (b), and they link the row they
--    inserted themselves, so a forged row naming a real call fails at commit.
CREATE FUNCTION public.guard_workflow_assessment_call_observation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_marker text := COALESCE(pg_catalog.current_setting('eightforge.workflow_assessment_call_ledger', true), '');
  v_open boolean := false;
BEGIN
  IF v_marker ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT true INTO v_open
    FROM public.workflow_assessment_provider_calls AS call
    JOIN public.workflow_assessment_attempts AS attempt ON attempt.id = call.attempt_id
    WHERE call.id = v_marker::uuid
      AND call.status = 'intent' AND call.observation_id IS NULL
      AND attempt.status = 'claimed' AND attempt.claim_protocol = 'fenced'
      AND NEW.organization_id IS NOT DISTINCT FROM call.organization_id
      AND NEW.reservation_id IS NOT DISTINCT FROM call.reservation_id
      AND NEW.request_digest_sha256 IS NOT DISTINCT FROM call.request_digest_sha256
      AND NEW.model IS NOT DISTINCT FROM call.model;
  END IF;
  IF NOT COALESCE(v_open, false) THEN
    RAISE EXCEPTION 'workflow assessment provider calls are recorded only through the claim-fenced call ledger'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$fn$;
ALTER FUNCTION public.guard_workflow_assessment_call_observation() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.guard_workflow_assessment_call_observation() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER forgewing_provider_call_observations_workflow_assessment_ledger
  BEFORE INSERT ON public.forgewing_provider_call_observations
  FOR EACH ROW WHEN (NEW.workflow = 'workflow_assessment')
  EXECUTE FUNCTION public.guard_workflow_assessment_call_observation();

CREATE FUNCTION public.require_workflow_assessment_observation_bound()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.workflow_assessment_provider_calls AS call
    JOIN public.workflow_assessment_attempts AS attempt ON attempt.id = call.attempt_id
    WHERE call.observation_id = NEW.id
      AND call.status <> 'intent' AND call.status = NEW.outcome
      AND call.organization_id = NEW.organization_id
      AND call.reservation_id = NEW.reservation_id
      AND call.request_digest_sha256 = NEW.request_digest_sha256
      AND call.model = NEW.model
      AND attempt.claim_protocol = 'fenced'
      AND attempt.organization_id = call.organization_id
      AND attempt.source_submission_id = call.source_submission_id
      AND attempt.reservation_id = call.reservation_id
      AND attempt.claim_token_sha256 = call.claim_token_sha256) THEN
    RAISE EXCEPTION 'workflow assessment observation % is not bound to a resolved claim-fenced provider call', NEW.id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NULL;
END;
$fn$;
ALTER FUNCTION public.require_workflow_assessment_observation_bound() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.require_workflow_assessment_observation_bound() FROM PUBLIC, anon, authenticated, service_role;

CREATE CONSTRAINT TRIGGER forgewing_provider_call_observations_workflow_assessment_bound
  AFTER INSERT ON public.forgewing_provider_call_observations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.workflow = 'workflow_assessment')
  EXECUTE FUNCTION public.require_workflow_assessment_observation_bound();
END
$enforcement$;
