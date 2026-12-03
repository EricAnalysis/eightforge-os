-- Admit document-precedence follow-ups atomically with their request journal.
-- The existing run row is the durable admission. Its failed state permits a retry.
SET lock_timeout = '10s';

ALTER TABLE public.project_validation_runs
  ADD COLUMN precedence_admitted boolean NOT NULL DEFAULT false;

CREATE FUNCTION public.admit_document_precedence_validation(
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

  -- Reclaim only a reservation that never moved to running. A late
  -- dispatcher must transition its own pending row before doing any work.
  UPDATE public.project_validation_runs
    SET status = 'failed', completed_at = clock_timestamp()
    WHERE project_id = p_project_id AND precedence_admitted AND status = 'pending'
      AND run_at < clock_timestamp() - interval '30 seconds';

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
REVOKE ALL ON FUNCTION public.admit_document_precedence_validation(uuid, uuid, uuid, text, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admit_document_precedence_validation(uuid, uuid, uuid, text, text, text, text, text, text)
  TO service_role;
