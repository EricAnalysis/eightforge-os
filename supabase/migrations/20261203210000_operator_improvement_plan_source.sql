-- G-6: operator-reported improvements enter the existing triaged-signal planning
-- chain (B8.3d) without a parallel pipeline.
--
-- 1. The worker's source read returns two more triage columns: the platform
--    reviewer's summary (D-1) and the approved-proposal digest (G-5). Friction
--    triage rows carry NULL in both. The original statement table and the
--    approved proposal text are never read.
-- 2. Provider disclosure (B4): approval for EightForge platform staff is not
--    approval for an AI provider. An operator-reported job is created, and its
--    source is released to the worker, only while the organization's latest
--    ForgeWing data-policy event approves 'text_excerpts' for 'anthropic', and
--    only while the triage's proposal digest names the request's approved
--    proposal. Nothing is inferred from the G-5 approval and nothing is backfilled.
-- Friction signals are unchanged.

-- ----------------------------------------------------------------------------
-- 1. Internal predicate (not granted to any API role).
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.operator_improvement_plan_source_authorized(p_triage_review_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.improvement_signal_triage_reviews AS triage
    JOIN public.improvement_signal_submissions AS submission
      ON submission.id = triage.submission_id
      AND submission.organization_id = triage.organization_id
    JOIN public.improvement_request_disclosures AS disclosure
      ON disclosure.request_id = submission.operator_request_id
      AND disclosure.organization_id = submission.organization_id
      AND disclosure.approved_text_digest_sha256 = triage.reviewed_disclosure_digest_sha256
    WHERE triage.id = p_triage_review_id
      AND triage.signal_kind = 'operator_reported_improvement'
      AND triage.reviewed_summary IS NOT NULL
      AND coalesce((
        SELECT policy.approved
        FROM public.organization_forgewing_data_policy_events AS policy
        WHERE policy.organization_id = triage.organization_id
          AND policy.provider = 'anthropic'
          AND policy.content_class = 'text_excerpts'
        ORDER BY policy.recorded_at DESC, policy.id DESC
        LIMIT 1), false)
  );
$$;

ALTER FUNCTION public.operator_improvement_plan_source_authorized(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.operator_improvement_plan_source_authorized(uuid)
  FROM PUBLIC, anon, authenticated, service_role, forgewing_engineering_worker;

-- ----------------------------------------------------------------------------
-- 2. Job creation from one exact, current triage review (B8.3d), plus the
--    operator-kind provider disclosure check.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_workflow_repository_plan_generation_job_from_triage(
  p_triage_review_id uuid, p_triage_version integer,
  p_classification text, p_requested_by_actor_id uuid,
  p_implementation_plan_v1_digest_sha256 text
)
RETURNS TABLE(job_id uuid, job_status text, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_triage public.improvement_signal_triage_reviews%ROWTYPE;
  v_row public.workflow_repository_plan_generation_jobs%ROWTYPE;
BEGIN
  IF p_triage_review_id IS NULL OR p_triage_version IS NULL OR p_triage_version <= 0
    OR p_classification IS NULL OR p_classification NOT IN ('RULE','VERIFY','EXTRACT','RECOVER','HUMAN','ADVISORY')
    OR p_implementation_plan_v1_digest_sha256 IS NULL
    OR p_implementation_plan_v1_digest_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid repository plan generation job identity'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE id = p_requested_by_actor_id) THEN
    RAISE EXCEPTION 'repository plan generation actor not found' USING ERRCODE = 'foreign_key_violation';
  END IF;
  SELECT * INTO v_triage FROM public.improvement_signal_triage_reviews AS triage
  WHERE triage.id = p_triage_review_id AND triage.triage_version = p_triage_version;
  IF v_triage.id IS NULL THEN
    RAISE EXCEPTION 'exact triage review not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.improvement_signal_triage_reviews AS later
    WHERE later.submission_id = v_triage.submission_id
      AND later.triage_version > v_triage.triage_version
  ) THEN
    RAISE EXCEPTION 'triage review superseded' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_triage.disposition IS DISTINCT FROM 'route_to_engineering'
    OR v_triage.plan_classification IS DISTINCT FROM p_classification THEN
    RAISE EXCEPTION 'triage review does not route this classification to engineering'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_triage.signal_kind = 'operator_reported_improvement'
    AND NOT public.operator_improvement_plan_source_authorized(v_triage.id) THEN
    RAISE EXCEPTION 'operator improvement provider disclosure not authorized'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.workflow_repository_plan_generation_jobs (
    triage_review_id, triage_version, classification,
    requested_by_actor_id, implementation_plan_v1_digest_sha256
  ) VALUES (
    v_triage.id, v_triage.triage_version, p_classification,
    p_requested_by_actor_id, p_implementation_plan_v1_digest_sha256
  ) RETURNING * INTO v_row;
  RETURN QUERY SELECT v_row.id, v_row.status, v_row.created_at;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Worker read of a triaged-signal job's source (as redefined by
--    20261109120000, claim loss stays 55000). Adds the reviewer summary and the
--    proposal digest; releases an operator-kind source only while authorized.
--    Still no rationale, no reviewer, no organization, no statement.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.read_workflow_repository_plan_generation_signal_source(p_job_id uuid, p_claim_token uuid)
 RETURNS TABLE(submission_row jsonb, triage_row jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_job public.workflow_repository_plan_generation_jobs%ROWTYPE;
BEGIN
  SELECT * INTO v_job
  FROM public.workflow_repository_plan_generation_jobs AS job
  WHERE job.id = p_job_id AND job.status = 'claimed' AND job.claim_token = p_claim_token;
  IF v_job.id IS NULL THEN
    RAISE EXCEPTION 'repository plan generation claim lost' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_job.triage_review_id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT
    pg_catalog.jsonb_build_object(
      'id', submission.id, 'signal_kind', submission.signal_kind,
      'signal_code', submission.signal_code, 'payload', submission.payload),
    pg_catalog.jsonb_build_object(
      'id', triage.id, 'submission_id', triage.submission_id,
      'signal_kind', triage.signal_kind, 'triage_version', triage.triage_version,
      'disposition', triage.disposition, 'capability_scope', triage.capability_scope,
      'semantics_defect_class', triage.semantics_defect_class,
      'plan_classification', triage.plan_classification,
      'reviewed_summary', triage.reviewed_summary,
      'reviewed_disclosure_digest_sha256', triage.reviewed_disclosure_digest_sha256)
  FROM public.improvement_signal_triage_reviews AS triage
  JOIN public.improvement_signal_submissions AS submission
    ON submission.id = triage.submission_id
    AND submission.organization_id = triage.organization_id
    AND submission.signal_kind = triage.signal_kind
  WHERE triage.id = v_job.triage_review_id
    AND triage.triage_version = v_job.triage_version
    AND NOT EXISTS (
      SELECT 1 FROM public.improvement_signal_triage_reviews AS later
      WHERE later.submission_id = triage.submission_id
        AND later.triage_version > triage.triage_version)
    AND (triage.signal_kind <> 'operator_reported_improvement'
      OR public.operator_improvement_plan_source_authorized(triage.id));
END;
$function$
;
