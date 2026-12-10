-- Main-adapted atomic Validator publication (2026-12-10).
--
-- Provenance: the projection rules of claude/project-truth-corrective
-- 20261205040000_validation_run_atomic_publication (76ae6ce audit DL-1/DL-2),
-- adapted to main. That migration wraps the V1 completion fence
-- (complete_validation_run_bound / complete_precedence_validation_run, run
-- leases, inputs_authority_revision), which main does not have; this one keeps
-- main's run lifecycle and adds only the guards publication itself needs.
--
-- Defect on main: persistValidationRun wrote each finding, its evidence, every
-- stale-finding resolution, the run completion and the project's validation
-- state as separate PostgREST commits. A failure or a refusal part way left a
-- partially replaced published result, and an older attempt that finished
-- last overwrote a newer one.
--
-- What this migration provides, and what it does not:
--
-- 1. Atomic transaction protection (provided). publish_validation_run writes
--    the findings projection (carried and new findings, their evidence, and
--    the stale findings whose producer positively ran), the project's
--    validation state, the run completion and the publication ledger row in
--    one transaction. A refusal or an error anywhere commits nothing.
--
-- 2. Concurrent publication protection (provided). Every publication takes the
--    project row lock (FOR NO KEY UPDATE), then the run row lock, so
--    publications for one project serialize. An attempt publishes only if the
--    project's latest publication is still the one it read
--    (p_read_publication_run_id), each finding it carries is still the open
--    finding for its check key, and no other open finding has appeared for a
--    check key it publishes. Otherwise it is refused as a stale read (55000,
--    validation_publication_read_stale) and the server re-reads and retries.
--    A person who resolves a finding meanwhile is never overridden: a resolved
--    finding is never carried, reopened or re-resolved by publication.
--
-- 3. Superseded-run protection (provided). An attempt records when it began
--    reading inputs, from the database clock (mark_validation_inputs_read).
--    An attempt whose inputs were read before those of an already published
--    attempt is refused (refused_superseded): its run is marked failed and the
--    ledger names the newer run. An older result never replaces a newer one.
--
-- 4. Run ownership protection (partial). Only a run that is still 'running'
--    publishes, exactly once; the run must belong to the project, the project
--    to the stated organization, and the run's triggering user (if any) to that
--    organization. Main has no run lease: an abandoned worker that resumes can
--    still publish unless a newer attempt has published. Leases are part of the
--    deferred V1 fence (20261117320500).
--
-- 5. Input-revision freshness (NOT provided). Nothing here proves the inputs
--    an attempt read are still current when it publishes; a document changed
--    during the attempt is caught only by the next run. Full freshness needs
--    the deferred V1 authority-input revision fence (20261129010000 onward,
--    which depends on the A1/A2 source-promotion tables main does not have).
--    No authority-revision column or counter is introduced here.
--
-- 6. Exact replay (provided). Repeating the call for a run already decided
--    (a retry after a lost response) applies nothing again and returns the
--    recorded outcome and the run's findings.
--
-- 7. Downstream synchronization (recoverable, post-commit). Execution items,
--    validator decisions and suppressed contract decision closure stay outside
--    the transaction (they are existing TypeScript reconciliations). Each
--    publication's ledger row starts downstream_status 'pending'; the server
--    records 'complete' or 'failed' (record_validation_downstream_outcome), a
--    newer publication marks older unfinished ones 'superseded', and a failed
--    or stalled one is retried idempotently by the recovery path. A failed
--    publication never reaches downstream synchronization at all.
--
-- Deployment order: this migration before the application change that calls
-- it. Without it the new server path fails closed (the run is marked failed;
-- published results are untouched). No existing row is rewritten; no existing
-- function, policy or column changes. Future V1 integration: the V1 fence port
-- replaces publish_validation_run (drop this signature) and keeps the ledger.
SET lock_timeout = '10s';

CREATE TABLE public.project_validation_publications (
  run_id uuid PRIMARY KEY REFERENCES public.project_validation_runs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  outcome text NOT NULL
    CONSTRAINT project_validation_publications_outcome_check
    CHECK (outcome IN ('published', 'refused_superseded')),
  inputs_read_at timestamptz NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  superseded_by_run_id uuid REFERENCES public.project_validation_runs(id) ON DELETE SET NULL,
  downstream_status text
    CONSTRAINT project_validation_publications_downstream_status_check
    CHECK (downstream_status IN ('pending', 'complete', 'failed', 'superseded')),
  downstream_attempts integer NOT NULL DEFAULT 0
    CONSTRAINT project_validation_publications_downstream_attempts_check CHECK (downstream_attempts >= 0),
  downstream_error text,
  downstream_updated_at timestamptz,
  CONSTRAINT project_validation_publications_downstream_shape CHECK (
    (outcome = 'published' AND downstream_status IS NOT NULL)
    OR (outcome <> 'published' AND downstream_status IS NULL))
);

COMMENT ON TABLE public.project_validation_publications IS
  'One row per decided validation publication attempt: published (with its post-commit downstream synchronization status) or refused as superseded. Written only by publish_validation_run and record_validation_downstream_outcome.';

CREATE INDEX project_validation_publications_latest_idx
  ON public.project_validation_publications (project_id, decided_at DESC)
  WHERE outcome = 'published';
CREATE INDEX project_validation_publications_inputs_idx
  ON public.project_validation_publications (project_id, inputs_read_at DESC)
  WHERE outcome = 'published';
CREATE INDEX project_validation_publications_downstream_open_idx
  ON public.project_validation_publications (downstream_updated_at)
  WHERE downstream_status IN ('pending', 'failed');

ALTER TABLE public.project_validation_publications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.project_validation_publications FROM PUBLIC, anon, authenticated, service_role;
-- The server reads the ledger; every write goes through the functions below.
GRANT SELECT ON TABLE public.project_validation_publications TO service_role;

-- The database clock at the moment an attempt begins reading its inputs.
CREATE FUNCTION public.mark_validation_inputs_read(
  p_organization_id uuid,
  p_project_id uuid
) RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.projects WHERE id = p_project_id AND organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'validation_project_organization_mismatch' USING ERRCODE = '42501';
  END IF;
  RETURN clock_timestamp();
END;
$$;

CREATE FUNCTION public.publish_validation_run(
  p_organization_id uuid,
  p_project_id uuid,
  p_run_id uuid,
  p_inputs_read_at timestamptz,
  p_read_publication_run_id uuid,
  p_rules_applied text[],
  p_validation_status text,
  p_validation_summary jsonb,
  p_counts jsonb,
  p_findings jsonb,
  p_resolve_finding_ids uuid[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_project_org uuid;
  v_run record;
  v_ledger public.project_validation_publications%ROWTYPE;
  v_newer_run uuid;
  v_latest_run uuid;
  v_item jsonb;
  v_status text;
  v_id uuid;
  v_expected uuid;
  v_current uuid;
  v_carried boolean;
  v_out jsonb := '[]'::jsonb;
  v_touched uuid[] := ARRAY[]::uuid[];
  v_resolved uuid[];
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_findings IS NULL OR jsonb_typeof(p_findings) <> 'array'
     OR p_counts IS NULL OR jsonb_typeof(p_counts) <> 'object'
     OR p_inputs_read_at IS NULL OR p_validation_status IS NULL OR p_rules_applied IS NULL THEN
    RAISE EXCEPTION 'validation_publication_input_invalid' USING ERRCODE = '22023';
  END IF;

  -- Lock order: project row, then run row. Publications for a project serialize here.
  SELECT organization_id INTO v_project_org FROM public.projects WHERE id = p_project_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'validation_project_not_found' USING ERRCODE = '55000';
  END IF;
  IF v_project_org IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'validation_project_organization_mismatch' USING ERRCODE = '42501';
  END IF;
  SELECT id, status, triggered_by_user_id INTO v_run
    FROM public.project_validation_runs WHERE id = p_run_id AND project_id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'validation_run_not_found' USING ERRCODE = '55000';
  END IF;
  IF v_run.triggered_by_user_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.user_profiles up
     WHERE up.id = v_run.triggered_by_user_id AND up.organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'validation_run_actor_not_in_organization' USING ERRCODE = '42501';
  END IF;

  -- Exact replay: the attempt was already decided; apply nothing again.
  SELECT * INTO v_ledger FROM public.project_validation_publications WHERE run_id = p_run_id;
  IF FOUND THEN
    IF v_ledger.inputs_read_at IS DISTINCT FROM p_inputs_read_at THEN
      RAISE EXCEPTION 'validation_run_publication_conflict' USING ERRCODE = '55000';
    END IF;
    IF v_ledger.outcome = 'published' THEN
      RETURN jsonb_build_object(
        'status', 'already_published',
        'findings', coalesce((SELECT jsonb_agg(jsonb_build_object('check_key', f.check_key, 'id', f.id))
                                FROM public.project_validation_findings f WHERE f.run_id = p_run_id), '[]'::jsonb),
        'resolved', '[]'::jsonb,
        'decided_at', v_ledger.decided_at);
    END IF;
    RETURN jsonb_build_object('status', v_ledger.outcome, 'superseded_by_run_id', v_ledger.superseded_by_run_id,
      'findings', '[]'::jsonb, 'resolved', '[]'::jsonb, 'decided_at', v_ledger.decided_at);
  END IF;

  IF v_run.status <> 'running' THEN
    RAISE EXCEPTION 'validation_run_not_running' USING ERRCODE = '55000';
  END IF;
  IF p_inputs_read_at > v_now THEN
    RAISE EXCEPTION 'validation_inputs_read_at_in_future' USING ERRCODE = '22023';
  END IF;

  -- Superseded: a published attempt read its inputs after this one did.
  SELECT run_id INTO v_newer_run FROM public.project_validation_publications
   WHERE project_id = p_project_id AND outcome = 'published' AND inputs_read_at > p_inputs_read_at
   ORDER BY inputs_read_at DESC LIMIT 1;
  IF v_newer_run IS NOT NULL THEN
    UPDATE public.project_validation_runs SET status = 'failed', completed_at = v_now WHERE id = p_run_id;
    INSERT INTO public.project_validation_publications(
      run_id, project_id, organization_id, outcome, inputs_read_at, decided_at, superseded_by_run_id)
    VALUES (p_run_id, p_project_id, p_organization_id, 'refused_superseded', p_inputs_read_at, v_now, v_newer_run);
    RETURN jsonb_build_object('status', 'refused_superseded', 'superseded_by_run_id', v_newer_run,
      'findings', '[]'::jsonb, 'resolved', '[]'::jsonb, 'decided_at', v_now);
  END IF;

  -- Stale read: another attempt published after this one read the findings.
  SELECT run_id INTO v_latest_run FROM public.project_validation_publications
   WHERE project_id = p_project_id AND outcome = 'published'
   ORDER BY decided_at DESC, run_id DESC LIMIT 1;
  IF v_latest_run IS DISTINCT FROM p_read_publication_run_id THEN
    RAISE EXCEPTION 'validation_publication_read_stale' USING ERRCODE = '55000';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_findings) LOOP
    v_id := nullif(v_item->>'id', '')::uuid;
    IF v_id IS NULL OR nullif(v_item->>'check_key', '') IS NULL THEN
      RAISE EXCEPTION 'validation_publication_finding_invalid' USING ERRCODE = '22023';
    END IF;
    v_status := coalesce(nullif(v_item->>'status', ''), 'open');
    v_expected := nullif(v_item->>'existing_finding_id', '')::uuid;
    v_carried := false;

    IF v_status = 'open' THEN
      v_current := NULL;
      SELECT id INTO v_current FROM public.project_validation_findings
       WHERE project_id = p_project_id AND check_key = v_item->>'check_key' AND status = 'open'
       FOR UPDATE;
      -- The open finding for this check key is not the one the attempt read:
      -- a person resolved it, or another open finding appeared. Re-read.
      IF v_current IS DISTINCT FROM v_expected THEN
        RAISE EXCEPTION 'validation_publication_read_stale' USING ERRCODE = '55000';
      END IF;
      IF v_expected IS NOT NULL AND v_id <> v_expected THEN
        RAISE EXCEPTION 'validation_publication_carried_id_mismatch' USING ERRCODE = '22023';
      END IF;
      v_carried := v_expected IS NOT NULL;
    ELSIF v_expected IS NOT NULL THEN
      RAISE EXCEPTION 'validation_publication_finding_invalid' USING ERRCODE = '22023';
    END IF;

    IF v_carried THEN
      UPDATE public.project_validation_findings SET
        run_id = p_run_id,
        category = v_item->>'category',
        severity = v_item->>'severity',
        field = v_item->>'field',
        expected = v_item->>'expected',
        actual = v_item->>'actual',
        variance = nullif(v_item->>'variance', '')::numeric,
        variance_unit = v_item->>'variance_unit',
        blocked_reason = v_item->>'blocked_reason',
        decision_eligible = coalesce((v_item->>'decision_eligible')::boolean, false),
        action_eligible = coalesce((v_item->>'action_eligible')::boolean, false),
        updated_at = v_now
       WHERE id = v_id;
      DELETE FROM public.project_validation_evidence WHERE finding_id = v_id;
    ELSE
      INSERT INTO public.project_validation_findings(
        id, run_id, project_id, rule_id, check_key, category, severity, status, subject_type, subject_id,
        field, expected, actual, variance, variance_unit, blocked_reason, decision_eligible, action_eligible,
        linked_decision_id, linked_action_id, resolved_by_user_id, resolved_at)
      VALUES (
        v_id, p_run_id, p_project_id, v_item->>'rule_id', v_item->>'check_key', v_item->>'category',
        v_item->>'severity', v_status, v_item->>'subject_type', v_item->>'subject_id',
        v_item->>'field', v_item->>'expected', v_item->>'actual', nullif(v_item->>'variance', '')::numeric,
        v_item->>'variance_unit', v_item->>'blocked_reason',
        coalesce((v_item->>'decision_eligible')::boolean, false),
        coalesce((v_item->>'action_eligible')::boolean, false),
        nullif(v_item->>'linked_decision_id', '')::uuid, nullif(v_item->>'linked_action_id', '')::uuid,
        nullif(v_item->>'resolved_by_user_id', '')::uuid, nullif(v_item->>'resolved_at', '')::timestamptz);
    END IF;

    INSERT INTO public.project_validation_evidence(
      finding_id, evidence_type, source_document_id, source_page, fact_id, record_id, field_name, field_value, note)
    SELECT v_id, e->>'evidence_type', nullif(e->>'source_document_id', '')::uuid,
           nullif(e->>'source_page', '')::numeric::integer, nullif(e->>'fact_id', '')::uuid,
           e->>'record_id', e->>'field_name', e->>'field_value', e->>'note'
      FROM jsonb_array_elements(coalesce(v_item->'evidence', '[]'::jsonb)) e;

    v_touched := v_touched || v_id;
    v_out := v_out || jsonb_build_object('ordinal', v_item->'ordinal', 'check_key', v_item->>'check_key',
      'id', v_id, 'carried', v_carried);
  END LOOP;

  -- Positively evaluated and no longer observed: system resolution, no person
  -- recorded. Only ids the server lists (producer completed in this attempt),
  -- only while still open, never one this publication carries.
  WITH resolved AS (
    UPDATE public.project_validation_findings
       SET status = 'resolved', resolved_by_user_id = NULL, resolved_at = v_now, updated_at = v_now
     WHERE project_id = p_project_id
       AND id = ANY (coalesce(p_resolve_finding_ids, ARRAY[]::uuid[]))
       AND status = 'open'
       AND NOT (id = ANY (v_touched))
    RETURNING id)
  SELECT coalesce(array_agg(id), ARRAY[]::uuid[]) INTO v_resolved FROM resolved;

  UPDATE public.projects
     SET validation_status = p_validation_status, validation_summary_json = p_validation_summary
   WHERE id = p_project_id;

  UPDATE public.project_validation_runs SET
    status = 'complete',
    rules_applied = p_rules_applied,
    findings_count = coalesce((p_counts->>'findings_count')::integer, 0),
    critical_count = coalesce((p_counts->>'critical_count')::integer, 0),
    warning_count = coalesce((p_counts->>'warning_count')::integer, 0),
    info_count = coalesce((p_counts->>'info_count')::integer, 0),
    completed_at = v_now
   WHERE id = p_run_id;

  -- An older publication's unfinished downstream synchronization is
  -- superseded: this publication's synchronization reconciles from scratch.
  UPDATE public.project_validation_publications
     SET downstream_status = 'superseded', downstream_updated_at = v_now
   WHERE project_id = p_project_id AND outcome = 'published' AND downstream_status IN ('pending', 'failed');

  INSERT INTO public.project_validation_publications(
    run_id, project_id, organization_id, outcome, inputs_read_at, decided_at, downstream_status, downstream_updated_at)
  VALUES (p_run_id, p_project_id, p_organization_id, 'published', p_inputs_read_at, v_now, 'pending', v_now);

  RETURN jsonb_build_object('status', 'published', 'findings', v_out, 'resolved', to_jsonb(v_resolved),
    'decided_at', v_now);
END;
$$;

-- Records the post-commit downstream synchronization outcome of a publication.
-- Returns the resulting status; a superseded or unknown publication is not
-- changed ('superseded' / 'not_published').
CREATE FUNCTION public.record_validation_downstream_outcome(
  p_run_id uuid,
  p_outcome text,
  p_error text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_status text;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('complete', 'failed') THEN
    RAISE EXCEPTION 'validation_downstream_outcome_invalid' USING ERRCODE = '22023';
  END IF;
  UPDATE public.project_validation_publications SET
    downstream_status = p_outcome,
    downstream_attempts = downstream_attempts + 1,
    downstream_error = CASE WHEN p_outcome = 'failed' THEN left(coalesce(p_error, 'unspecified'), 2000) END,
    downstream_updated_at = clock_timestamp()
   WHERE run_id = p_run_id AND outcome = 'published' AND downstream_status IN ('pending', 'failed')
  RETURNING downstream_status INTO v_status;
  IF FOUND THEN
    RETURN v_status;
  END IF;
  RETURN coalesce(
    (SELECT downstream_status FROM public.project_validation_publications WHERE run_id = p_run_id AND outcome = 'published'),
    'not_published');
END;
$$;

REVOKE ALL ON FUNCTION public.mark_validation_inputs_read(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.publish_validation_run(uuid, uuid, uuid, timestamptz, uuid, text[], text, jsonb, jsonb, jsonb, uuid[])
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_validation_downstream_outcome(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_validation_inputs_read(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.publish_validation_run(uuid, uuid, uuid, timestamptz, uuid, text[], text, jsonb, jsonb, jsonb, uuid[])
  TO service_role;
GRANT EXECUTE ON FUNCTION public.record_validation_downstream_outcome(uuid, text, text) TO service_role;

RESET lock_timeout;
