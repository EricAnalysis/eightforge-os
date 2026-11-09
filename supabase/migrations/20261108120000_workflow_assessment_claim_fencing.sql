-- Workflow Assessment claim lifecycle integrity, phase 1 of 2 (expand).
--
-- Establishes one database authority across claim -> provider call ->
-- accounting -> assessment -> finalization -> recovery:
--
-- 1. Claim ownership. The claim issues a random token; only its SHA-256 is
--    stored. A claim carries an immutable lease. Every claim-dependent write
--    re-validates attempt state, token and lease under the attempt row lock,
--    so an expired or terminal claim can never write again.
-- 2. Provider-call accounting. One row per logical provider call in
--    workflow_assessment_provider_calls, written as an intent BEFORE dispatch
--    and resolved exactly once afterwards. The existing telemetry ledger gets
--    exactly one observation per logical call, written in the same transaction
--    as the resolution, so neither table inflates call counts. Unknown outcomes
--    are recorded explicitly, never as zero cost.
-- 3. Atomic success. One transaction inserts the assessment and marks the
--    attempt succeeded; a deferred constraint makes `succeeded` without
--    exactly one linked assessment impossible to commit.
-- 4. Terminal failure (idempotent, claim-aware) and privileged recovery of
--    abandoned claims after the lease plus a grace period. Recovered attempts
--    are structurally distinct (recovered_at) and are never claimed again
--    automatically, so recovery cannot spend attempt two.
--
-- Rollout compatibility: the legacy claim and finalize RPCs keep their exact
-- signatures and return shapes so the previous application revision keeps
-- working, but they are now lease-fenced and link legacy assessments to their
-- attempt. The enforcement migration (phase 2) removes them and is applied
-- only after the fenced application is live everywhere.
--
-- Unchanged: entitlement and data-policy ledgers, the reservation function
-- and daily cap, the two-attempt lifetime cap, intake rows, reviews.

-- ---------------------------------------------------------------------------
-- Constants
-- ---------------------------------------------------------------------------

-- The lease equals the routes' maxDuration (660 s). The function starts before
-- it claims, so a Vercel invocation is always terminated before its lease ends.
CREATE FUNCTION public.workflow_assessment_claim_lease()
RETURNS interval LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT interval '660 seconds' $$;

-- Recovery waits this long after the lease. Correctness rests on the lease
-- fence, not on this delay; the grace only lets a live holder's last
-- pre-expiry writes land before unknown outcomes are declared.
CREATE FUNCTION public.workflow_assessment_recovery_grace()
RETURNS interval LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT interval '240 seconds' $$;

-- Margin a provider call must leave inside the lease for result recording and
-- the atomic success transaction.
CREATE FUNCTION public.workflow_assessment_dispatch_margin()
RETURNS interval LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT interval '30 seconds' $$;

ALTER FUNCTION public.workflow_assessment_claim_lease() OWNER TO postgres;
ALTER FUNCTION public.workflow_assessment_recovery_grace() OWNER TO postgres;
ALTER FUNCTION public.workflow_assessment_dispatch_margin() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.workflow_assessment_claim_lease() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.workflow_assessment_recovery_grace() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.workflow_assessment_dispatch_margin() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.workflow_assessment_claim_lease() TO service_role;
GRANT EXECUTE ON FUNCTION public.workflow_assessment_recovery_grace() TO service_role;
GRANT EXECUTE ON FUNCTION public.workflow_assessment_dispatch_margin() TO service_role;

CREATE FUNCTION public.workflow_assessment_token_digest(p_token uuid)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT encode(pg_catalog.sha256(convert_to(p_token::text, 'UTF8')), 'hex') $$;
ALTER FUNCTION public.workflow_assessment_token_digest(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.workflow_assessment_token_digest(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Attempts: claim identity, lease, binding, recovery marker
-- ---------------------------------------------------------------------------

ALTER TABLE public.workflow_assessment_attempts
  ADD COLUMN claim_protocol text,
  ADD COLUMN claim_token_sha256 text,
  ADD COLUMN lease_expires_at timestamptz,
  ADD COLUMN organization_id uuid REFERENCES public.organizations(id) ON DELETE RESTRICT,
  ADD COLUMN reservation_id uuid REFERENCES public.forgewing_provider_call_reservations(id) ON DELETE RESTRICT,
  ADD COLUMN recovered_at timestamptz,
  ADD COLUMN recovered_by text;

ALTER TABLE public.workflow_assessment_attempts
  ADD CONSTRAINT workflow_assessment_attempts_claim_protocol_check
    CHECK (claim_protocol IS NULL OR claim_protocol IN ('legacy', 'fenced')),
  ADD CONSTRAINT workflow_assessment_attempts_claim_token_check
    CHECK (claim_token_sha256 IS NULL OR claim_token_sha256 ~ '^[0-9a-f]{64}$'),
  -- A fenced claim is fully bound at birth.
  ADD CONSTRAINT workflow_assessment_attempts_fenced_binding_check
    CHECK (claim_protocol IS DISTINCT FROM 'fenced' OR (
      claim_token_sha256 IS NOT NULL AND lease_expires_at IS NOT NULL
      AND organization_id IS NOT NULL AND reservation_id IS NOT NULL)),
  ADD CONSTRAINT workflow_assessment_attempts_recovered_by_check
    CHECK (recovered_by IS NULL OR length(btrim(recovered_by)) BETWEEN 1 AND 200),
  -- Recovered failures are structurally distinct from ordinary failures: only
  -- recovery sets recovered_at, and only with a claim_abandoned_* class.
  ADD CONSTRAINT workflow_assessment_attempts_recovery_check CHECK (
    ((recovered_at IS NULL) = (recovered_by IS NULL))
    AND (recovered_at IS NULL OR (status = 'failed' AND failure_class LIKE 'claim\_abandoned\_%'))
    AND (failure_class IS NULL OR failure_class NOT LIKE 'claim\_abandoned\_%' OR recovered_at IS NOT NULL)
  );

CREATE INDEX workflow_assessment_attempts_recovered_idx
  ON public.workflow_assessment_attempts (source_submission_id)
  WHERE recovered_at IS NOT NULL;

CREATE INDEX workflow_assessment_attempts_claimed_lease_idx
  ON public.workflow_assessment_attempts (claimed_at, id)
  WHERE status = 'claimed';

-- The lifecycle trigger keeps its rules (no delete, terminal is final,
-- identity pinned) and additionally pins the claim identity, lease and
-- binding, and allows the recovery marker only on the claimed -> failed edge.
CREATE OR REPLACE FUNCTION public.reject_workflow_attempt_terminal_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'workflow assessment attempts are not deletable';
  END IF;
  IF OLD.status <> 'claimed' THEN
    RAISE EXCEPTION 'attempt % is already %, and terminal states are final',
      OLD.id, OLD.status;
  END IF;
  -- Identity is pinned: a transition may not repoint an attempt.
  IF NEW.source_submission_id <> OLD.source_submission_id
     OR NEW.attempt_number <> OLD.attempt_number
     OR NEW.id <> OLD.id THEN
    RAISE EXCEPTION 'attempt identity is immutable';
  END IF;
  -- Claim identity, lease and binding never change after the claim.
  IF NEW.claimed_at IS DISTINCT FROM OLD.claimed_at
     OR NEW.claim_protocol IS DISTINCT FROM OLD.claim_protocol
     OR NEW.claim_token_sha256 IS DISTINCT FROM OLD.claim_token_sha256
     OR NEW.lease_expires_at IS DISTINCT FROM OLD.lease_expires_at
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.reservation_id IS DISTINCT FROM OLD.reservation_id THEN
    RAISE EXCEPTION 'attempt claim identity and lease are immutable';
  END IF;
  IF NEW.recovered_at IS NOT NULL AND NEW.status <> 'failed' THEN
    RAISE EXCEPTION 'only a failed attempt can be recovered';
  END IF;
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- Provider calls: one row per logical call, intent before dispatch
-- ---------------------------------------------------------------------------

CREATE TABLE public.workflow_assessment_provider_calls (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES public.workflow_assessment_attempts(id) ON DELETE RESTRICT,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  source_submission_id uuid NOT NULL REFERENCES public.workflow_intake_submissions(id) ON DELETE RESTRICT,
  reservation_id uuid NOT NULL REFERENCES public.forgewing_provider_call_reservations(id) ON DELETE RESTRICT,
  -- The claim identity that authorized the dispatch (hash of the claim token).
  claim_token_sha256 text NOT NULL CHECK (claim_token_sha256 ~ '^[0-9a-f]{64}$'),
  stage text NOT NULL,
  stage_batch integer NOT NULL,
  provider text NOT NULL CHECK (provider = 'anthropic'),
  model text NOT NULL CHECK (length(btrim(model)) BETWEEN 1 AND 200),
  request_digest_sha256 text NOT NULL CHECK (request_digest_sha256 ~ '^[0-9a-f]{64}$'),
  timeout_ms integer NOT NULL CHECK (timeout_ms BETWEEN 1000 AND 600000),
  intent_recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  dispatch_deadline_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'intent',
  resolved_at timestamptz,
  resolved_by text,
  observation_id uuid UNIQUE REFERENCES public.forgewing_provider_call_observations(id) ON DELETE RESTRICT,
  CONSTRAINT workflow_assessment_provider_calls_pkey PRIMARY KEY (id),
  -- Stage A once, then at most two stage B batches: three calls per attempt.
  CONSTRAINT workflow_assessment_provider_calls_slot_check CHECK (
    (stage = 'A' AND stage_batch = 0) OR (stage = 'B' AND stage_batch BETWEEN 0 AND 1)),
  CONSTRAINT workflow_assessment_provider_calls_status_check CHECK (status IN (
    'intent', 'succeeded', 'provider_failed', 'provider_timeout', 'output_truncated', 'output_invalid',
    'outcome_unknown')),
  CONSTRAINT workflow_assessment_provider_calls_resolution_check CHECK (
    (status = 'intent' AND resolved_at IS NULL AND resolved_by IS NULL AND observation_id IS NULL)
    OR (status <> 'intent' AND resolved_at IS NOT NULL AND resolved_by IN ('claim_owner', 'recovery')
        AND observation_id IS NOT NULL)),
  -- Unknown is only ever declared by recovery; the owner reports what happened.
  CONSTRAINT workflow_assessment_provider_calls_unknown_check CHECK (
    (status = 'outcome_unknown') = (resolved_by IS NOT DISTINCT FROM 'recovery'))
);

CREATE UNIQUE INDEX workflow_assessment_provider_calls_slot_idx
  ON public.workflow_assessment_provider_calls (attempt_id, stage, stage_batch);
CREATE INDEX workflow_assessment_provider_calls_open_idx
  ON public.workflow_assessment_provider_calls (attempt_id) WHERE status = 'intent';

CREATE FUNCTION public.guard_workflow_assessment_provider_call()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'workflow assessment provider calls are append-only';
  END IF;
  IF OLD.status <> 'intent' THEN
    RAISE EXCEPTION 'provider call % is already resolved', OLD.id;
  END IF;
  IF NEW.status = 'intent'
     OR (to_jsonb(NEW) - 'status' - 'resolved_at' - 'resolved_by' - 'observation_id')
        IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'resolved_at' - 'resolved_by' - 'observation_id') THEN
    RAISE EXCEPTION 'a provider call resolves once and its identity is immutable';
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.guard_workflow_assessment_provider_call() OWNER TO postgres;

CREATE TRIGGER workflow_assessment_provider_calls_guard
  BEFORE UPDATE OR DELETE ON public.workflow_assessment_provider_calls
  FOR EACH ROW EXECUTE FUNCTION public.guard_workflow_assessment_provider_call();

ALTER TABLE public.workflow_assessment_provider_calls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.workflow_assessment_provider_calls FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.workflow_assessment_provider_calls TO service_role;

-- The telemetry ledger admits an explicitly unknown outcome (recovery only).
ALTER TABLE public.forgewing_provider_call_observations
  DROP CONSTRAINT forgewing_provider_call_observations_outcome_check;
ALTER TABLE public.forgewing_provider_call_observations
  ADD CONSTRAINT forgewing_provider_call_observations_outcome_check
  CHECK (outcome IN ('succeeded', 'provider_failed', 'provider_timeout', 'output_truncated', 'output_invalid',
    'outcome_unknown'));

-- ---------------------------------------------------------------------------
-- Assessments: link to the authoritative attempt
-- ---------------------------------------------------------------------------

ALTER TABLE public.workflow_assessments
  ADD COLUMN source_attempt_id uuid UNIQUE
    REFERENCES public.workflow_assessment_attempts(id) ON DELETE RESTRICT;

-- Assessment inserts by the application role are claim-fenced. The fenced
-- success RPC (owner context) links its own attempt. A direct service-role
-- insert (the previous application revision) is linked to the submission's
-- one live legacy claim, and refused without a live, unexpired legacy claim.
-- Owner-context inserts with no live claim (historical rows, fixtures) are
-- left as they were.
-- Resolves (and locks) the live legacy claim a direct insert belongs to.
-- Owner context, so it can take the attempt row lock the application role
-- cannot. Internal.
CREATE FUNCTION public.workflow_assessment_legacy_insert_attempt(p_submission_id uuid, p_application boolean)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_attempt public.workflow_assessment_attempts;
BEGIN
  SELECT * INTO v_attempt
  FROM public.workflow_assessment_attempts AS attempt
  WHERE attempt.source_submission_id = p_submission_id
    AND attempt.status = 'claimed'
  FOR UPDATE;
  IF NOT FOUND THEN
    IF p_application THEN
      RAISE EXCEPTION 'workflow assessment insert requires a live claim'
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    RETURN NULL;
  END IF;
  IF v_attempt.claim_protocol = 'fenced' THEN
    RAISE EXCEPTION 'workflow_assessment_fenced_attempt_requires_token'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_attempt.lease_expires_at IS NOT NULL AND clock_timestamp() >= v_attempt.lease_expires_at THEN
    RAISE EXCEPTION 'workflow_assessment_claim_expired'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN v_attempt.id;
END;
$$;
ALTER FUNCTION public.workflow_assessment_legacy_insert_attempt(uuid, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.workflow_assessment_legacy_insert_attempt(uuid, boolean)
  FROM PUBLIC, anon, authenticated;
-- Executed by the invoker trigger below for a direct application insert. On
-- its own it only reads (and briefly locks) what service_role can already read.
GRANT EXECUTE ON FUNCTION public.workflow_assessment_legacy_insert_attempt(uuid, boolean) TO service_role;

-- Security invoker on purpose: current_user is the inserting role. Inside the
-- fenced success RPC that is the function owner; for a direct application
-- insert it is service_role.
CREATE FUNCTION public.fence_workflow_assessment_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_application boolean := current_user = 'service_role';
BEGIN
  IF NEW.source_attempt_id IS NOT NULL THEN
    IF v_application THEN
      RAISE EXCEPTION 'an assessment is linked to its attempt only by the atomic success transaction'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  NEW.source_attempt_id := public.workflow_assessment_legacy_insert_attempt(NEW.source_submission_id, v_application);
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.fence_workflow_assessment_insert() OWNER TO postgres;

CREATE TRIGGER workflow_assessment_claim_fence
  BEFORE INSERT ON public.workflow_assessments
  FOR EACH ROW EXECUTE FUNCTION public.fence_workflow_assessment_insert();

-- A succeeded attempt commits with exactly one assessment linked to it.
CREATE FUNCTION public.require_workflow_attempt_success_assessment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status = 'succeeded' AND (
    SELECT count(*) FROM public.workflow_assessments AS assessment
    WHERE assessment.source_attempt_id = NEW.id) <> 1 THEN
    RAISE EXCEPTION 'workflow assessment attempt % cannot succeed without exactly one linked assessment', NEW.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION public.require_workflow_attempt_success_assessment() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.require_workflow_attempt_success_assessment() FROM PUBLIC, anon, authenticated, service_role;

CREATE CONSTRAINT TRIGGER workflow_assessment_attempts_success_requires_assessment
  AFTER INSERT OR UPDATE ON public.workflow_assessment_attempts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.require_workflow_attempt_success_assessment();

-- ---------------------------------------------------------------------------
-- Claim
-- ---------------------------------------------------------------------------

-- The one claim implementation, shared by the legacy and fenced entry points
-- so eligibility cannot drift between them. Internal: never granted.
CREATE FUNCTION public.workflow_assessment_claim_core(
  p_max_attempts integer,
  p_submission_id uuid,
  p_exclude_submission_ids uuid[],
  p_eligible_organization_ids uuid[],
  p_daily_cap integer,
  p_protocol text
)
RETURNS TABLE (
  attempt_id uuid,
  source_submission_id uuid,
  attempt_number integer,
  organization_id uuid,
  reservation_id uuid,
  claim_token uuid,
  lease_expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_submission uuid;
  v_organization uuid;
  v_attempts integer;
  v_excluded uuid[] := COALESCE(p_exclude_submission_ids, ARRAY[]::uuid[]);
  v_excluded_organizations uuid[] := ARRAY[]::uuid[];
  v_reserved boolean;
  v_reservation uuid;
  v_attempt uuid;
  v_token uuid;
  v_now timestamptz;
  v_lease timestamptz;
BEGIN
  -- The database-owned lifetime cap stays non-negotiable.
  IF p_max_attempts IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'workflow assessment lifetime attempt cap is 2'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_protocol IS NULL OR p_protocol NOT IN ('legacy', 'fenced') THEN
    RAISE EXCEPTION 'unknown claim protocol' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- No eligible organization means nothing may be claimed. Fail closed.
  IF p_eligible_organization_ids IS NULL OR cardinality(p_eligible_organization_ids) = 0 THEN
    RETURN;
  END IF;

  LOOP
    SELECT intake.id, intake.organization_id INTO v_submission, v_organization
    FROM public.workflow_intake_submissions AS intake
    WHERE (p_submission_id IS NULL OR intake.id = p_submission_id)
      AND intake.organization_id = ANY (p_eligible_organization_ids)
      AND NOT (intake.organization_id = ANY (v_excluded_organizations))
      AND NOT (intake.id = ANY (v_excluded))
      AND NOT EXISTS (
        SELECT 1 FROM public.workflow_assessments AS assessment
        WHERE assessment.source_submission_id = intake.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.workflow_assessment_attempts AS active_attempt
        WHERE active_attempt.source_submission_id = intake.id
          AND active_attempt.status = 'claimed'
      )
      -- A recovered attempt is never followed by an automatic attempt.
      AND NOT EXISTS (
        SELECT 1 FROM public.workflow_assessment_attempts AS recovered_attempt
        WHERE recovered_attempt.source_submission_id = intake.id
          AND recovered_attempt.recovered_at IS NOT NULL
      )
      AND (
        SELECT count(*) FROM public.workflow_assessment_attempts AS lifetime_attempt
        WHERE lifetime_attempt.source_submission_id = intake.id
      ) < 2
    ORDER BY intake.submitted_at ASC, intake.id ASC
    FOR UPDATE OF intake SKIP LOCKED
    LIMIT 1;

    IF v_submission IS NULL THEN RETURN; END IF;

    SELECT count(*) INTO v_attempts
    FROM public.workflow_assessment_attempts AS lifetime_attempt
    WHERE lifetime_attempt.source_submission_id = v_submission;

    -- Recheck under the serialization boundary before inserting.
    IF v_attempts >= 2
      OR EXISTS (SELECT 1 FROM public.workflow_assessments AS assessment
        WHERE assessment.source_submission_id = v_submission)
      OR EXISTS (SELECT 1 FROM public.workflow_assessment_attempts AS other_attempt
        WHERE other_attempt.source_submission_id = v_submission
          AND (other_attempt.status = 'claimed' OR other_attempt.recovered_at IS NOT NULL)) THEN
      IF p_submission_id IS NOT NULL THEN RETURN; END IF;
      v_excluded := array_append(v_excluded, v_submission);
      CONTINUE;
    END IF;

    -- Reservation and attempt commit together or not at all.
    BEGIN
      SELECT budget.reserved, budget.reservation_id INTO v_reserved, v_reservation
      FROM public.reserve_forgewing_provider_call(
        v_organization,
        'workflow_assessment',
        encode(sha256(convert_to(
          'workflow_assessment:' || v_submission::text || ':' || (v_attempts + 1)::text, 'UTF8')), 'hex'),
        NULL,
        p_daily_cap
      ) AS budget;

      IF v_reserved IS DISTINCT FROM true THEN
        IF p_submission_id IS NOT NULL THEN RETURN; END IF;
        v_excluded_organizations := array_append(v_excluded_organizations, v_organization);
        CONTINUE;
      END IF;

      v_token := gen_random_uuid();
      v_now := clock_timestamp();
      v_lease := v_now + public.workflow_assessment_claim_lease();
      INSERT INTO public.workflow_assessment_attempts AS inserted (
        source_submission_id, attempt_number, status, claimed_at, claim_protocol,
        claim_token_sha256, lease_expires_at, organization_id, reservation_id
      )
      VALUES (v_submission, v_attempts + 1, 'claimed', v_now, p_protocol,
        public.workflow_assessment_token_digest(v_token), v_lease, v_organization, v_reservation)
      RETURNING inserted.id INTO v_attempt;
    EXCEPTION WHEN unique_violation THEN
      IF p_submission_id IS NOT NULL THEN RETURN; END IF;
      v_excluded := array_append(v_excluded, v_submission);
      CONTINUE;
    END;

    RETURN QUERY SELECT v_attempt, v_submission, v_attempts + 1, v_organization, v_reservation, v_token, v_lease;
    RETURN;
  END LOOP;
END;
$$;
ALTER FUNCTION public.workflow_assessment_claim_core(integer, uuid, uuid[], uuid[], integer, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.workflow_assessment_claim_core(integer, uuid, uuid[], uuid[], integer, text)
  FROM PUBLIC, anon, authenticated, service_role;

-- Legacy entry point: identical signature and result for the previous
-- application revision. Its claims are lease-bound and recoverable. Removed by
-- the enforcement migration.
CREATE OR REPLACE FUNCTION public.claim_workflow_assessment_attempt(
  p_max_attempts integer,
  p_submission_id uuid,
  p_exclude_submission_ids uuid[],
  p_eligible_organization_ids uuid[],
  p_daily_cap integer
)
RETURNS TABLE (
  attempt_id uuid,
  source_submission_id uuid,
  attempt_number integer,
  organization_id uuid,
  reservation_id uuid
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT claimed.attempt_id, claimed.source_submission_id, claimed.attempt_number,
    claimed.organization_id, claimed.reservation_id
  FROM public.workflow_assessment_claim_core(p_max_attempts, p_submission_id,
    p_exclude_submission_ids, p_eligible_organization_ids, p_daily_cap, 'legacy') AS claimed;
$$;

-- The fenced entry point: same eligibility, plus the one-time claim token.
CREATE FUNCTION public.claim_fenced_workflow_assessment_attempt(
  p_max_attempts integer,
  p_submission_id uuid,
  p_exclude_submission_ids uuid[],
  p_eligible_organization_ids uuid[],
  p_daily_cap integer
)
RETURNS TABLE (
  attempt_id uuid,
  source_submission_id uuid,
  attempt_number integer,
  organization_id uuid,
  reservation_id uuid,
  claim_token uuid,
  lease_expires_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT * FROM public.workflow_assessment_claim_core(p_max_attempts, p_submission_id,
    p_exclude_submission_ids, p_eligible_organization_ids, p_daily_cap, 'fenced');
$$;
ALTER FUNCTION public.claim_fenced_workflow_assessment_attempt(integer, uuid, uuid[], uuid[], integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_fenced_workflow_assessment_attempt(integer, uuid, uuid[], uuid[], integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_fenced_workflow_assessment_attempt(integer, uuid, uuid[], uuid[], integer)
  TO service_role;

CREATE OR REPLACE FUNCTION public.list_workflow_assessment_candidate_organizations()
RETURNS TABLE (organization_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT intake.organization_id
  FROM public.workflow_intake_submissions AS intake
  WHERE intake.organization_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.workflow_assessments AS assessment
      WHERE assessment.source_submission_id = intake.id
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.workflow_assessment_attempts AS other_attempt
      WHERE other_attempt.source_submission_id = intake.id
        AND (other_attempt.status = 'claimed' OR other_attempt.recovered_at IS NOT NULL)
    )
    AND (
      SELECT count(*) FROM public.workflow_assessment_attempts AS lifetime_attempt
      WHERE lifetime_attempt.source_submission_id = intake.id
    ) < 2
  ORDER BY intake.organization_id;
$$;

-- ---------------------------------------------------------------------------
-- Claim validation (internal)
-- ---------------------------------------------------------------------------

-- Locks the attempt row and returns it only for a live fenced claim whose
-- token matches. Every claim-dependent write calls this first, in its own
-- transaction, so terminal and expired claims can never write.
CREATE FUNCTION public.assert_workflow_assessment_claim(p_attempt_id uuid, p_claim_token uuid)
RETURNS public.workflow_assessment_attempts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_attempt public.workflow_assessment_attempts;
BEGIN
  SELECT * INTO v_attempt FROM public.workflow_assessment_attempts AS attempt
  WHERE attempt.id = p_attempt_id FOR UPDATE;
  IF NOT FOUND OR v_attempt.claim_protocol IS DISTINCT FROM 'fenced' THEN
    RAISE EXCEPTION 'workflow_assessment_claim_not_found' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF p_claim_token IS NULL
     OR public.workflow_assessment_token_digest(p_claim_token) IS DISTINCT FROM v_attempt.claim_token_sha256 THEN
    RAISE EXCEPTION 'workflow_assessment_claim_token_mismatch' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_attempt.status <> 'claimed' THEN
    RAISE EXCEPTION 'workflow_assessment_claim_terminal' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF clock_timestamp() >= v_attempt.lease_expires_at THEN
    RAISE EXCEPTION 'workflow_assessment_claim_expired' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN v_attempt;
END;
$$;
ALTER FUNCTION public.assert_workflow_assessment_claim(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.assert_workflow_assessment_claim(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Inserts the one telemetry observation for a resolving call. Internal.
CREATE FUNCTION public.record_workflow_assessment_call_observation(
  p_call public.workflow_assessment_provider_calls,
  p_outcome text,
  p_returned_model text,
  p_provider_request_id text,
  p_stop_reason text,
  p_input_tokens integer,
  p_output_tokens integer,
  p_latency_ms integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM pg_catalog.set_config('eightforge.workflow_assessment_call_ledger', p_call.id::text, true);
  INSERT INTO public.forgewing_provider_call_observations (
    workflow, organization_id, reservation_id, request_digest_sha256, model, returned_model,
    provider_request_id, outcome, stop_reason, input_tokens, output_tokens, latency_ms
  ) VALUES (
    'workflow_assessment', p_call.organization_id, p_call.reservation_id, p_call.request_digest_sha256,
    p_call.model, NULLIF(left(btrim(p_returned_model), 200), ''), NULLIF(left(btrim(p_provider_request_id), 200), ''),
    p_outcome, NULLIF(left(btrim(p_stop_reason), 64), ''),
    CASE WHEN p_input_tokens >= 0 THEN p_input_tokens END,
    CASE WHEN p_output_tokens >= 0 THEN p_output_tokens END,
    GREATEST(COALESCE(p_latency_ms, 0), 0)
  ) RETURNING id INTO v_id;
  PERFORM pg_catalog.set_config('eightforge.workflow_assessment_call_ledger', '', true);
  RETURN v_id;
END;
$$;
ALTER FUNCTION public.record_workflow_assessment_call_observation(
  public.workflow_assessment_provider_calls, text, text, text, text, integer, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_workflow_assessment_call_observation(
  public.workflow_assessment_provider_calls, text, text, text, text, integer, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Provider-call accounting (token-fenced)
-- ---------------------------------------------------------------------------

-- Durable intent. The application dispatches only after this commits, and
-- aborts the call at dispatch_deadline_at, which always leaves the dispatch
-- margin inside the lease. No intent row therefore proves no dispatch.
CREATE FUNCTION public.begin_workflow_assessment_provider_call(
  p_attempt_id uuid,
  p_claim_token uuid,
  p_stage text,
  p_stage_batch integer,
  p_model text,
  p_request_digest_sha256 text,
  p_timeout_ms integer
)
RETURNS TABLE (call_id uuid, dispatch_deadline_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_attempt public.workflow_assessment_attempts;
  v_deadline timestamptz;
  v_call uuid;
BEGIN
  v_attempt := public.assert_workflow_assessment_claim(p_attempt_id, p_claim_token);

  IF p_stage IS NULL OR p_stage_batch IS NULL
     OR NOT ((p_stage = 'A' AND p_stage_batch = 0) OR (p_stage = 'B' AND p_stage_batch BETWEEN 0 AND 1)) THEN
    RAISE EXCEPTION 'workflow_assessment_call_slot_invalid' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_timeout_ms IS NULL OR p_timeout_ms NOT BETWEEN 1000 AND 600000 THEN
    RAISE EXCEPTION 'workflow_assessment_call_timeout_invalid' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_request_digest_sha256 IS NULL OR p_request_digest_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'workflow_assessment_call_digest_invalid' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_model IS NULL OR length(btrim(p_model)) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'workflow_assessment_call_model_invalid' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_deadline := clock_timestamp() + make_interval(secs => p_timeout_ms / 1000.0);
  IF v_deadline + public.workflow_assessment_dispatch_margin() > v_attempt.lease_expires_at THEN
    RAISE EXCEPTION 'workflow_assessment_insufficient_lease' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- Stage A first; stage B only after a stage A that succeeded; no slot twice.
  IF p_stage = 'A' AND EXISTS (
    SELECT 1 FROM public.workflow_assessment_provider_calls AS existing WHERE existing.attempt_id = p_attempt_id) THEN
    RAISE EXCEPTION 'workflow_assessment_call_sequence_invalid' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF p_stage = 'B' AND NOT EXISTS (
    SELECT 1 FROM public.workflow_assessment_provider_calls AS stage_a
    WHERE stage_a.attempt_id = p_attempt_id AND stage_a.stage = 'A' AND stage_a.status = 'succeeded') THEN
    RAISE EXCEPTION 'workflow_assessment_call_sequence_invalid' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.workflow_assessment_provider_calls AS existing
    WHERE existing.attempt_id = p_attempt_id AND existing.stage = p_stage AND existing.stage_batch = p_stage_batch) THEN
    RAISE EXCEPTION 'workflow_assessment_call_already_begun' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  INSERT INTO public.workflow_assessment_provider_calls AS inserted (
    attempt_id, organization_id, source_submission_id, reservation_id, claim_token_sha256,
    stage, stage_batch, provider, model, request_digest_sha256, timeout_ms, dispatch_deadline_at
  ) VALUES (
    v_attempt.id, v_attempt.organization_id, v_attempt.source_submission_id, v_attempt.reservation_id,
    v_attempt.claim_token_sha256, p_stage, p_stage_batch, 'anthropic', btrim(p_model),
    p_request_digest_sha256, p_timeout_ms, v_deadline
  ) RETURNING inserted.id INTO v_call;

  RETURN QUERY SELECT v_call, v_deadline;
END;
$$;
ALTER FUNCTION public.begin_workflow_assessment_provider_call(uuid, uuid, text, integer, text, text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.begin_workflow_assessment_provider_call(uuid, uuid, text, integer, text, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_workflow_assessment_provider_call(uuid, uuid, text, integer, text, text, integer)
  TO service_role;

-- Resolves one call exactly once, with its one telemetry observation.
-- Idempotent for an identical report; a conflicting report raises.
CREATE FUNCTION public.record_workflow_assessment_provider_call_result(
  p_attempt_id uuid,
  p_claim_token uuid,
  p_call_id uuid,
  p_outcome text,
  p_returned_model text,
  p_provider_request_id text,
  p_stop_reason text,
  p_input_tokens integer,
  p_output_tokens integer,
  p_latency_ms integer
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_attempt public.workflow_assessment_attempts;
  v_call public.workflow_assessment_provider_calls;
  v_observation public.forgewing_provider_call_observations;
  v_observation_id uuid;
BEGIN
  v_attempt := public.assert_workflow_assessment_claim(p_attempt_id, p_claim_token);
  IF p_outcome IS NULL OR p_outcome NOT IN (
    'succeeded', 'provider_failed', 'provider_timeout', 'output_truncated', 'output_invalid') THEN
    RAISE EXCEPTION 'workflow_assessment_call_outcome_invalid' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_call FROM public.workflow_assessment_provider_calls AS call
  WHERE call.id = p_call_id AND call.attempt_id = v_attempt.id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'workflow_assessment_call_not_found' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  IF v_call.status <> 'intent' THEN
    SELECT * INTO v_observation FROM public.forgewing_provider_call_observations AS observation
    WHERE observation.id = v_call.observation_id;
    IF v_call.status = p_outcome
       AND v_observation.provider_request_id IS NOT DISTINCT FROM NULLIF(left(btrim(p_provider_request_id), 200), '') THEN
      RETURN 'already_recorded';
    END IF;
    RAISE EXCEPTION 'workflow_assessment_call_result_conflict' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  v_observation_id := public.record_workflow_assessment_call_observation(v_call, p_outcome, p_returned_model,
    p_provider_request_id, p_stop_reason, p_input_tokens, p_output_tokens, p_latency_ms);
  UPDATE public.workflow_assessment_provider_calls AS call
  SET status = p_outcome, resolved_at = clock_timestamp(), resolved_by = 'claim_owner',
      observation_id = v_observation_id
  WHERE call.id = v_call.id;
  RETURN 'recorded';
END;
$$;
ALTER FUNCTION public.record_workflow_assessment_provider_call_result(
  uuid, uuid, uuid, text, text, text, text, integer, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_workflow_assessment_provider_call_result(
  uuid, uuid, uuid, text, text, text, text, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_workflow_assessment_provider_call_result(
  uuid, uuid, uuid, text, text, text, text, integer, integer, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- Atomic success
-- ---------------------------------------------------------------------------

-- Database-checkable structure of a persisted assessment. Strict content
-- validation remains the application's finalizeWorkflowAssessmentOutput.
-- Returns NULL when valid, else a reason code. Internal.
CREATE FUNCTION public.workflow_assessment_payload_problem(p_assessment jsonb, p_submission_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_assessment IS NULL OR jsonb_typeof(p_assessment) <> 'object' THEN RETURN 'assessment_not_object'; END IF;
  IF p_assessment ->> 'sourceSubmissionId' IS DISTINCT FROM p_submission_id::text THEN RETURN 'submission_mismatch'; END IF;
  IF p_assessment ->> 'authority' IS DISTINCT FROM 'non_authoritative' THEN RETURN 'authority_invalid'; END IF;
  IF (p_assessment -> 'requiresHumanReview') IS DISTINCT FROM 'true'::jsonb THEN RETURN 'human_review_required'; END IF;
  IF p_assessment ->> 'schemaVersion' IS NULL
     OR p_assessment ->> 'schemaVersion' NOT IN ('workflow_assessment_v1', 'workflow_assessment_v2') THEN
    RETURN 'schema_version_invalid';
  END IF;
  IF jsonb_typeof(p_assessment -> 'workflowSteps') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_assessment -> 'workflowSteps') = 0 THEN
    RETURN 'workflow_steps_missing';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_assessment -> 'workflowSteps') AS step
    WHERE jsonb_typeof(step) <> 'object'
      OR NOT public.workflow_json_identifier_is_valid(step -> 'stepId')
      OR jsonb_typeof(step -> 'classification') IS DISTINCT FROM 'string'
      OR step ->> 'classification' NOT IN ('RULE', 'VERIFY', 'EXTRACT', 'RECOVER', 'HUMAN', 'ADVISORY')) THEN
    RETURN 'workflow_step_invalid';
  END IF;
  IF (SELECT count(DISTINCT step ->> 'stepId') FROM jsonb_array_elements(p_assessment -> 'workflowSteps') AS step)
     <> jsonb_array_length(p_assessment -> 'workflowSteps') THEN
    RETURN 'workflow_step_duplicate';
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION public.workflow_assessment_payload_problem(jsonb, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.workflow_assessment_payload_problem(jsonb, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.succeed_workflow_assessment_attempt(
  p_attempt_id uuid,
  p_claim_token uuid,
  p_assessment jsonb,
  p_assessment_digest_sha256 text,
  p_model text,
  p_prompt_template_id text,
  p_prompt_template_version text
)
RETURNS TABLE (assessment_row_id uuid, assessment_version integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_attempt public.workflow_assessment_attempts;
  v_problem text;
  v_row uuid := gen_random_uuid();
BEGIN
  v_attempt := public.assert_workflow_assessment_claim(p_attempt_id, p_claim_token);

  -- Accounting closure: every logical call is resolved and succeeded, stage A
  -- and at least one stage B batch included. A single-call or partially
  -- accounted attempt cannot succeed.
  IF EXISTS (SELECT 1 FROM public.workflow_assessment_provider_calls AS call
             WHERE call.attempt_id = v_attempt.id AND call.status <> 'succeeded')
     OR NOT EXISTS (SELECT 1 FROM public.workflow_assessment_provider_calls AS call
             WHERE call.attempt_id = v_attempt.id AND call.stage = 'A' AND call.status = 'succeeded')
     OR NOT EXISTS (SELECT 1 FROM public.workflow_assessment_provider_calls AS call
             WHERE call.attempt_id = v_attempt.id AND call.stage = 'B' AND call.status = 'succeeded') THEN
    RAISE EXCEPTION 'workflow_assessment_calls_not_settled' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  v_problem := public.workflow_assessment_payload_problem(p_assessment, v_attempt.source_submission_id);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'workflow_assessment_payload_invalid: %', v_problem USING ERRCODE = 'check_violation';
  END IF;
  IF p_assessment_digest_sha256 IS NULL OR p_assessment_digest_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'workflow_assessment_payload_invalid: digest' USING ERRCODE = 'check_violation';
  END IF;
  -- Only the qualified decomposed generation may persist through this path.
  IF p_prompt_template_id IS DISTINCT FROM 'forgewing-workflow-assessment-decomposed'
     OR p_prompt_template_version IS NULL OR length(btrim(p_prompt_template_version)) NOT BETWEEN 1 AND 40
     OR p_model IS NULL OR length(btrim(p_model)) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'workflow_assessment_generation_unqualified' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.workflow_assessments AS existing
             WHERE existing.source_submission_id = v_attempt.source_submission_id) THEN
    RAISE EXCEPTION 'workflow_assessment_already_exists' USING ERRCODE = 'unique_violation';
  END IF;

  INSERT INTO public.workflow_assessments (
    id, source_submission_id, assessment_version, schema_version, authority, requires_human_review,
    review_status, assessment, assessment_digest_sha256, model, prompt_template_id, prompt_template_version,
    source_attempt_id
  ) VALUES (
    v_row, v_attempt.source_submission_id, 1, p_assessment ->> 'schemaVersion', 'non_authoritative', true,
    'pending_human_review', p_assessment, p_assessment_digest_sha256, btrim(p_model), p_prompt_template_id,
    btrim(p_prompt_template_version), v_attempt.id
  );

  UPDATE public.workflow_assessment_attempts AS attempt
  SET status = 'succeeded', completed_at = clock_timestamp()
  WHERE attempt.id = v_attempt.id;

  RETURN QUERY SELECT v_row, 1;
END;
$$;
ALTER FUNCTION public.succeed_workflow_assessment_attempt(uuid, uuid, jsonb, text, text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.succeed_workflow_assessment_attempt(uuid, uuid, jsonb, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.succeed_workflow_assessment_attempt(uuid, uuid, jsonb, text, text, text, text)
  TO service_role;

-- ---------------------------------------------------------------------------
-- Terminal failure (token-fenced, idempotent)
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.fail_workflow_assessment_attempt(
  p_attempt_id uuid,
  p_claim_token uuid,
  p_failure_class text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_attempt public.workflow_assessment_attempts;
BEGIN
  IF p_failure_class IS NULL OR p_failure_class !~ '^[a-z0-9_]{1,120}$'
     OR p_failure_class LIKE 'claim\_abandoned\_%' THEN
    RAISE EXCEPTION 'workflow_assessment_failure_class_invalid' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO v_attempt FROM public.workflow_assessment_attempts AS attempt
  WHERE attempt.id = p_attempt_id FOR UPDATE;
  IF NOT FOUND OR v_attempt.claim_protocol IS DISTINCT FROM 'fenced' THEN
    RAISE EXCEPTION 'workflow_assessment_claim_not_found' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF p_claim_token IS NULL
     OR public.workflow_assessment_token_digest(p_claim_token) IS DISTINCT FROM v_attempt.claim_token_sha256 THEN
    RAISE EXCEPTION 'workflow_assessment_claim_token_mismatch' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- Idempotent: an already failed attempt (ordinary or recovered) is reported, not rewritten.
  IF v_attempt.status = 'failed' THEN RETURN 'already_failed'; END IF;
  IF v_attempt.status = 'succeeded' THEN
    RAISE EXCEPTION 'workflow_assessment_claim_terminal' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF clock_timestamp() >= v_attempt.lease_expires_at THEN
    RAISE EXCEPTION 'workflow_assessment_claim_expired' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- Every dispatched call must be accounted for first; otherwise recovery
  -- declares it unknown after the lease.
  IF EXISTS (SELECT 1 FROM public.workflow_assessment_provider_calls AS call
             WHERE call.attempt_id = v_attempt.id AND call.status = 'intent') THEN
    RAISE EXCEPTION 'workflow_assessment_call_unresolved' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  UPDATE public.workflow_assessment_attempts AS attempt
  SET status = 'failed', completed_at = clock_timestamp(), failure_class = p_failure_class
  WHERE attempt.id = v_attempt.id;
  RETURN 'failed';
END;
$$;
ALTER FUNCTION public.fail_workflow_assessment_attempt(uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fail_workflow_assessment_attempt(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_workflow_assessment_attempt(uuid, uuid, text) TO service_role;

-- ---------------------------------------------------------------------------
-- Privileged recovery (no claim token)
-- ---------------------------------------------------------------------------

-- Terminalizes claims whose lease ended at least the recovery grace ago. The
-- lease fence already denies their owners every write; recovery records what
-- is unknown and makes the attempt terminal. It never inserts an attempt,
-- never touches a reservation, never removes evidence, and never modifies an
-- assessment: an attempt that somehow has a linked assessment is reported and
-- left for an operator.
CREATE FUNCTION public.recover_abandoned_workflow_assessment_attempts(
  p_limit integer DEFAULT 10,
  p_recovered_by text DEFAULT 'sweep'
)
RETURNS TABLE (
  attempt_id uuid,
  source_submission_id uuid,
  organization_id uuid,
  outcome text,
  failure_class text,
  unknown_calls integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_attempt public.workflow_assessment_attempts;
  v_call public.workflow_assessment_provider_calls;
  v_unknown integer;
  v_calls integer;
  v_class text;
  v_observation uuid;
BEGIN
  IF p_recovered_by IS NULL OR length(btrim(p_recovered_by)) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'recovered_by is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  FOR v_attempt IN
    SELECT * FROM public.workflow_assessment_attempts AS attempt
    WHERE attempt.status = 'claimed'
      AND clock_timestamp() >= COALESCE(attempt.lease_expires_at,
        attempt.claimed_at + public.workflow_assessment_claim_lease()) + public.workflow_assessment_recovery_grace()
    ORDER BY attempt.claimed_at, attempt.id
    FOR UPDATE SKIP LOCKED
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 10), 100))
  LOOP
    IF EXISTS (SELECT 1 FROM public.workflow_assessments AS assessment
               WHERE assessment.source_submission_id = v_attempt.source_submission_id) THEN
      RETURN QUERY SELECT v_attempt.id, v_attempt.source_submission_id, v_attempt.organization_id,
        'skipped_assessment_present'::text, NULL::text, 0;
      CONTINUE;
    END IF;

    v_unknown := 0;
    FOR v_call IN
      SELECT * FROM public.workflow_assessment_provider_calls AS call
      WHERE call.attempt_id = v_attempt.id AND call.status = 'intent'
      ORDER BY call.stage, call.stage_batch
      FOR UPDATE
    LOOP
      v_observation := public.record_workflow_assessment_call_observation(
        v_call, 'outcome_unknown', NULL, NULL, NULL, NULL, NULL, 0);
      UPDATE public.workflow_assessment_provider_calls AS call
      SET status = 'outcome_unknown', resolved_at = clock_timestamp(), resolved_by = 'recovery',
          observation_id = v_observation
      WHERE call.id = v_call.id;
      v_unknown := v_unknown + 1;
    END LOOP;

    SELECT count(*) INTO v_calls FROM public.workflow_assessment_provider_calls AS call
    WHERE call.attempt_id = v_attempt.id;
    v_class := CASE
      WHEN v_attempt.claim_protocol IS DISTINCT FROM 'fenced' THEN 'claim_abandoned_legacy_unaccounted'
      WHEN v_unknown > 0 THEN 'claim_abandoned_dispatch_unknown'
      WHEN v_calls = 0 THEN 'claim_abandoned_pre_dispatch'
      ELSE 'claim_abandoned_after_calls'
    END;

    UPDATE public.workflow_assessment_attempts AS attempt
    SET status = 'failed', completed_at = clock_timestamp(), failure_class = v_class,
        recovered_at = clock_timestamp(), recovered_by = btrim(p_recovered_by)
    WHERE attempt.id = v_attempt.id;

    RETURN QUERY SELECT v_attempt.id, v_attempt.source_submission_id, v_attempt.organization_id,
      'recovered'::text, v_class, v_unknown;
  END LOOP;
END;
$$;
ALTER FUNCTION public.recover_abandoned_workflow_assessment_attempts(integer, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.recover_abandoned_workflow_assessment_attempts(integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recover_abandoned_workflow_assessment_attempts(integer, text) TO service_role;

-- ---------------------------------------------------------------------------
-- Operator visibility (metadata only)
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.read_workflow_assessment_attempt_health(p_limit integer DEFAULT 50)
RETURNS TABLE (
  attempt_id uuid,
  source_submission_id uuid,
  organization_id uuid,
  attempt_number integer,
  status text,
  claim_protocol text,
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  lease_state text,
  completed_at timestamptz,
  failure_class text,
  recovered_at timestamptz,
  recovered_by text,
  calls_total integer,
  calls_unresolved integer,
  calls_unknown integer,
  assessment_present boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT attempt.id, attempt.source_submission_id, COALESCE(attempt.organization_id, intake.organization_id),
    attempt.attempt_number, attempt.status, attempt.claim_protocol, attempt.claimed_at, attempt.lease_expires_at,
    CASE
      WHEN attempt.status <> 'claimed' THEN 'terminal'
      WHEN clock_timestamp() < COALESCE(attempt.lease_expires_at, attempt.claimed_at + public.workflow_assessment_claim_lease())
        THEN 'live'
      WHEN clock_timestamp() < COALESCE(attempt.lease_expires_at, attempt.claimed_at + public.workflow_assessment_claim_lease())
        + public.workflow_assessment_recovery_grace() THEN 'expired_awaiting_recovery'
      ELSE 'recoverable'
    END,
    attempt.completed_at, attempt.failure_class, attempt.recovered_at, attempt.recovered_by,
    (SELECT count(*)::integer FROM public.workflow_assessment_provider_calls AS call WHERE call.attempt_id = attempt.id),
    (SELECT count(*)::integer FROM public.workflow_assessment_provider_calls AS call
      WHERE call.attempt_id = attempt.id AND call.status = 'intent'),
    (SELECT count(*)::integer FROM public.workflow_assessment_provider_calls AS call
      WHERE call.attempt_id = attempt.id AND call.status = 'outcome_unknown'),
    EXISTS (SELECT 1 FROM public.workflow_assessments AS assessment
      WHERE assessment.source_submission_id = attempt.source_submission_id)
  FROM public.workflow_assessment_attempts AS attempt
  JOIN public.workflow_intake_submissions AS intake ON intake.id = attempt.source_submission_id
  ORDER BY (attempt.status = 'claimed') DESC, attempt.claimed_at DESC, attempt.id
  LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 50), 200));
$$;
ALTER FUNCTION public.read_workflow_assessment_attempt_health(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_workflow_assessment_attempt_health(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_workflow_assessment_attempt_health(integer) TO service_role;

-- The pending list keeps its rows and order and gains the claim state, so a
-- recovered or exhausted submission is never presented as plain pending work.
DROP FUNCTION public.read_pending_workflow_assessments(integer);
CREATE FUNCTION public.read_pending_workflow_assessments(p_limit integer DEFAULT 25)
RETURNS TABLE (submission_id uuid, schema_version text, submitted_at timestamptz, claim_state text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT s.id, s.schema_version, s.submitted_at,
    CASE
      WHEN EXISTS (SELECT 1 FROM public.workflow_assessment_attempts AS a
                   WHERE a.source_submission_id = s.id AND a.recovered_at IS NOT NULL) THEN 'recovered'
      WHEN EXISTS (SELECT 1 FROM public.workflow_assessment_attempts AS a
                   WHERE a.source_submission_id = s.id AND a.status = 'claimed') THEN 'claimed'
      WHEN (SELECT count(*) FROM public.workflow_assessment_attempts AS a
            WHERE a.source_submission_id = s.id) >= 2 THEN 'exhausted'
      WHEN EXISTS (SELECT 1 FROM public.workflow_assessment_attempts AS a
                   WHERE a.source_submission_id = s.id) THEN 'retry_eligible'
      ELSE 'unattempted'
    END
  FROM public.workflow_intake_submissions AS s
  WHERE NOT EXISTS (
    SELECT 1 FROM public.workflow_assessments AS a WHERE a.source_submission_id = s.id
  )
  -- Oldest first: the visitor who waited longest is assessed first.
  ORDER BY s.submitted_at ASC
  LIMIT GREATEST(1, LEAST(COALESCE("p_limit", 25), 100));
$$;
ALTER FUNCTION public.read_pending_workflow_assessments(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_pending_workflow_assessments(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_pending_workflow_assessments(integer) TO service_role;

-- ---------------------------------------------------------------------------
-- Legacy finalize: same signature, now lease-fenced and linkage-checked
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.finalize_workflow_assessment_attempt(
  p_attempt_id uuid,
  p_status text,
  p_failure_class text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_attempt public.workflow_assessment_attempts;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('succeeded', 'failed') THEN
    RAISE EXCEPTION 'attempt may only be finalized as succeeded or failed'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_failure_class LIKE 'claim\_abandoned\_%' THEN
    RAISE EXCEPTION 'workflow_assessment_failure_class_invalid' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO v_attempt FROM public.workflow_assessment_attempts AS attempt
  WHERE attempt.id = p_attempt_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no workflow assessment attempt %', p_attempt_id
      USING ERRCODE = 'no_data_found';
  END IF;
  IF v_attempt.claim_protocol = 'fenced' THEN
    RAISE EXCEPTION 'workflow_assessment_fenced_attempt_requires_token' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_attempt.status = 'claimed' AND v_attempt.lease_expires_at IS NOT NULL
     AND clock_timestamp() >= v_attempt.lease_expires_at THEN
    RAISE EXCEPTION 'workflow_assessment_claim_expired' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_attempt.status = 'claimed' AND p_status = 'succeeded' AND NOT EXISTS (
    SELECT 1 FROM public.workflow_assessments AS assessment WHERE assessment.source_attempt_id = v_attempt.id) THEN
    RAISE EXCEPTION 'workflow assessment attempt % cannot succeed without exactly one linked assessment', v_attempt.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF v_attempt.status = 'claimed' AND p_status = 'failed' AND EXISTS (
    SELECT 1 FROM public.workflow_assessments AS assessment WHERE assessment.source_attempt_id = v_attempt.id) THEN
    RAISE EXCEPTION 'an attempt that produced an assessment cannot fail' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- The lifecycle trigger rejects any update of an already terminal attempt,
  -- including concurrent finalizers that arrive after the winner; the deferred
  -- success constraint rejects `succeeded` without its linked assessment.
  UPDATE public.workflow_assessment_attempts AS attempt
  SET status = p_status, completed_at = clock_timestamp(),
      failure_class = CASE WHEN p_status = 'failed'
        THEN COALESCE(p_failure_class, 'unspecified') ELSE NULL END
  WHERE attempt.id = p_attempt_id;
END;
$$;
