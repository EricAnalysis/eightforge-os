-- V1 operational blocker closure (V1-R1): fenced ownership for admitted
-- precedence validation runs, so an abandoned worker cannot block new work
-- and cannot publish after it loses ownership.
--
-- * A worker claims its pending reservation with claim_precedence_validation_run:
--   the run moves to running with a fresh lease token and a bounded lease.
--   The lease (15 minutes) is longer than any function the application can
--   run in (the longest declared maxDuration is 660 s), so an expired lease
--   means the worker is gone or has stalled past its platform limit.
-- * The worker renews the lease before each write phase. A renewal succeeds
--   only for the current token of a running run whose lease has not expired.
-- * The project summary and the run's completion are one transaction
--   (complete_precedence_validation_run): it requires the current token and
--   an unexpired lease, so a worker that lost ownership publishes nothing.
--   Completing twice with the same token is a no-op that reports success.
-- * Admission (admit_document_precedence_validation) retires an admitted run
--   whose lease has expired: status failed, terminal_reason lease_expired, a
--   status_changed activity event on the run naming its request. The original run row and
--   its validation_run_requested event are kept. A run inside its lease is
--   never retired (a slow worker is not cancelled). Admission still holds the
--   project row lock, so concurrent recoveries serialize: one admits, the
--   rest see the new reservation in flight.
-- Ordinary (non-admitted) runs are unchanged.
SET lock_timeout = '10s';

ALTER TABLE public.project_validation_runs
  ADD COLUMN lease_token uuid,
  ADD COLUMN lease_expires_at timestamptz,
  ADD COLUMN terminal_reason text
    CONSTRAINT project_validation_runs_terminal_reason_check
    CHECK (terminal_reason IS NULL OR terminal_reason IN ('reservation_expired', 'lease_expired', 'worker_failed'));
COMMENT ON COLUMN public.project_validation_runs.lease_token IS
  'Admitted precedence runs: the ownership token of the worker that claimed the run (claim_precedence_validation_run).';
COMMENT ON COLUMN public.project_validation_runs.lease_expires_at IS
  'Admitted precedence runs: when the current owner''s lease ends unless renewed. An expired running run may be retired by admission.';
COMMENT ON COLUMN public.project_validation_runs.terminal_reason IS
  'Why an admitted run ended without completing: reservation_expired (never claimed), lease_expired (abandoned), worker_failed.';

-- The lease length, in one place.
CREATE FUNCTION extraction_authority_private.validation_run_lease() RETURNS interval
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT interval '15 minutes' $$;
REVOKE ALL ON FUNCTION extraction_authority_private.validation_run_lease() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.claim_precedence_validation_run(p_project_id uuid, p_run_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_token uuid;
BEGIN
  UPDATE public.project_validation_runs
     SET status = 'running', lease_token = gen_random_uuid(),
         lease_expires_at = clock_timestamp() + extraction_authority_private.validation_run_lease()
   WHERE id = p_run_id AND project_id = p_project_id AND precedence_admitted AND status = 'pending'
  RETURNING lease_token INTO v_token;
  RETURN v_token;
END;
$$;

CREATE FUNCTION public.renew_precedence_validation_lease(p_project_id uuid, p_run_id uuid, p_lease_token uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.project_validation_runs
     SET lease_expires_at = clock_timestamp() + extraction_authority_private.validation_run_lease()
   WHERE id = p_run_id AND project_id = p_project_id AND precedence_admitted AND status = 'running'
     AND lease_token = p_lease_token AND lease_expires_at > clock_timestamp();
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.complete_precedence_validation_run(
  p_project_id uuid, p_run_id uuid, p_lease_token uuid,
  p_validation_status text, p_validation_summary jsonb, p_counts jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_run record;
BEGIN
  -- The project row first (the order admission uses), then the run.
  PERFORM 1 FROM public.projects WHERE id = p_project_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT status, lease_token, lease_expires_at INTO v_run FROM public.project_validation_runs
   WHERE id = p_run_id AND project_id = p_project_id AND precedence_admitted FOR UPDATE;
  IF NOT FOUND OR v_run.lease_token IS DISTINCT FROM p_lease_token THEN RETURN false; END IF;
  -- An exact repeat of a completed publication.
  IF v_run.status = 'complete' THEN RETURN true; END IF;
  IF v_run.status <> 'running' OR v_run.lease_expires_at <= clock_timestamp() THEN RETURN false; END IF;

  UPDATE public.projects
     SET validation_status = p_validation_status, validation_summary_json = p_validation_summary
   WHERE id = p_project_id;
  UPDATE public.project_validation_runs
     SET status = 'complete',
         findings_count = (p_counts->>'findings_count')::integer,
         critical_count = (p_counts->>'critical_count')::integer,
         warning_count = (p_counts->>'warning_count')::integer,
         info_count = (p_counts->>'info_count')::integer,
         completed_at = clock_timestamp(), lease_expires_at = NULL
   WHERE id = p_run_id;
  RETURN true;
END;
$$;

CREATE FUNCTION public.fail_precedence_validation_run(p_project_id uuid, p_run_id uuid, p_lease_token uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- Only the owner (or, before any claim, the dispatcher of the pending
  -- reservation) ends its own attempt; a retired attempt stays as recorded.
  UPDATE public.project_validation_runs
     SET status = 'failed', completed_at = clock_timestamp(), terminal_reason = 'worker_failed', lease_expires_at = NULL
   WHERE id = p_run_id AND project_id = p_project_id AND precedence_admitted
     AND ((status = 'running' AND lease_token = p_lease_token) OR (status = 'pending' AND p_lease_token IS NULL));
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.admit_document_precedence_validation(
  p_organization_id uuid,
  p_project_id uuid,
  p_actor_id uuid,
  p_inputs_snapshot_hash text,
  p_request_mode text,
  p_rule_version text,
  p_deployment_revision text,
  p_deployment_environment text,
  p_rule_catalogue_fingerprint text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_completed_hash text;
  v_run_id uuid;
  v_retired record;
BEGIN
  IF p_inputs_snapshot_hash IS NULL OR p_inputs_snapshot_hash !~ '^[a-f0-9]{40}$'
    OR p_request_mode IS NULL OR p_request_mode NOT IN ('sync', 'background') THEN
    RAISE EXCEPTION 'invalid validation admission inputs' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.projects
    WHERE id = p_project_id AND organization_id = p_organization_id
    FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'validation project outside organization' USING ERRCODE = '42501';
  END IF;

  -- Reclaim a reservation that never moved to running. A late dispatcher
  -- must claim its own pending row before doing any work.
  UPDATE public.project_validation_runs
    SET status = 'failed', completed_at = clock_timestamp(), terminal_reason = 'reservation_expired'
    WHERE project_id = p_project_id AND precedence_admitted AND status = 'pending'
      AND run_at < clock_timestamp() - interval '30 seconds';

  -- V1-R1: retire an admitted run whose owner's lease has expired (a run
  -- claimed before leases existed counts from its start). Its history stays.
  FOR v_retired IN
    UPDATE public.project_validation_runs
       SET status = 'failed', completed_at = clock_timestamp(), terminal_reason = 'lease_expired'
     WHERE project_id = p_project_id AND precedence_admitted AND status = 'running'
       AND coalesce(lease_expires_at, run_at + extraction_authority_private.validation_run_lease()) <= clock_timestamp()
    RETURNING id, inputs_snapshot_hash, lease_token, run_at
  LOOP
    INSERT INTO public.activity_events (
      organization_id, project_id, entity_type, entity_id, event_type, changed_by, old_value, new_value
    ) VALUES (
      p_organization_id, p_project_id, 'project_validation_run', v_retired.id, 'status_changed', p_actor_id,
      jsonb_build_object('status', 'running', 'lease_token', v_retired.lease_token, 'run_at', v_retired.run_at),
      jsonb_build_object('status', 'failed', 'terminal_reason', 'lease_expired', 'run_id', v_retired.id,
        'inputs_snapshot_hash', v_retired.inputs_snapshot_hash,
        'retired_by_request_hash', p_inputs_snapshot_hash)
    );
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM public.project_validation_runs
     WHERE project_id = p_project_id AND status IN ('pending', 'running')
       AND (precedence_admitted OR run_at >= clock_timestamp() - interval '30 seconds')
  ) THEN
    RETURN jsonb_build_object('status', 'in_flight');
  END IF;

  SELECT inputs_snapshot_hash INTO v_completed_hash
    FROM public.project_validation_runs
    WHERE project_id = p_project_id AND status = 'complete'
    ORDER BY run_at DESC, id DESC LIMIT 1;
  IF v_completed_hash = p_inputs_snapshot_hash THEN
    RETURN jsonb_build_object('status', 'unchanged');
  END IF;

  INSERT INTO public.project_validation_runs (
    project_id, triggered_by, triggered_by_user_id, inputs_snapshot_hash, rule_version,
    deployment_revision, deployment_environment, rule_catalogue_fingerprint, status,
    precedence_admitted, run_at
  ) VALUES (
    p_project_id, 'relationship_change', p_actor_id, p_inputs_snapshot_hash, p_rule_version,
    p_deployment_revision, p_deployment_environment, p_rule_catalogue_fingerprint, 'pending',
    true, clock_timestamp()
  )
  RETURNING id INTO v_run_id;

  INSERT INTO public.activity_events (
    organization_id, project_id, entity_type, entity_id, event_type, changed_by, new_value
  ) VALUES (
    p_organization_id, p_project_id, 'project', p_project_id, 'validation_run_requested', p_actor_id,
    jsonb_build_object(
      'trigger_source', 'relationship_change', 'request_mode', p_request_mode,
      'inputs_snapshot_hash', p_inputs_snapshot_hash, 'run_id', v_run_id,
      'trigger_entity_type', NULL, 'trigger_entity_id', NULL
    )
  );

  RETURN jsonb_build_object('status', 'admitted', 'run_id', v_run_id);
END;
$$;

REVOKE ALL ON FUNCTION public.claim_precedence_validation_run(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.renew_precedence_validation_lease(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.complete_precedence_validation_run(uuid, uuid, uuid, text, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fail_precedence_validation_run(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admit_document_precedence_validation(uuid, uuid, uuid, text, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_precedence_validation_run(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.renew_precedence_validation_lease(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_precedence_validation_run(uuid, uuid, uuid, text, jsonb, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_precedence_validation_run(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.admit_document_precedence_validation(uuid, uuid, uuid, text, text, text, text, text, text)
  TO service_role;

RESET lock_timeout;
