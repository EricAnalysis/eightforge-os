-- Rollback of 20261211120000_validation_authority_input_fence (S1).
--
-- Run ONLY after the application has been reverted to the 20261210010000-era
-- build (it calls mark_validation_inputs_read(uuid, uuid) and the
-- timestamptz publish_validation_run signature). Run it as one transaction:
--
--   psql --single-transaction -v ON_ERROR_STOP=1 -f scripts/sql/rollback-20261211120000-validation-authority-input-fence.sql
--
-- It contains no BEGIN/COMMIT so a qualification script can run it inside its
-- own transaction (scripts/sql/verify-validation-authority-input-fence-rollback.sql).
--
-- What it removes: the input fence triggers on every inventory table, the
-- project-row bump, the revision owner guard, the run binding/completion and
-- result-lock triggers, and the S1 signatures of mark_validation_inputs_read
-- and publish_validation_run.
-- What it restores: the 20261210010000 mark_validation_inputs_read(uuid, uuid)
-- and publish_validation_run(.., timestamptz, ..) bodies, byte for byte from
-- that migration (generated, not retyped), with their grants.
-- What it keeps, untouched: every column S1 added (projects.authority_input_revision,
-- the run binding, lease and terminal_reason columns, the ledger revision
-- columns), every ledger row (including refused_inputs_changed and
-- refused_lease_expired outcomes, under the widened outcome constraint), every
-- change-history row and every activity event (lease_expired retirements
-- included). No row is deleted or rewritten. Running runs bound under S1 stay
-- 'running'; the restored publisher can still publish them (it reads
-- inputs_read_at from the request, as before).
SET LOCAL lock_timeout = '10s';

DO $$
DECLARE v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['documents', 'document_relationships', 'invoice_line_rate_links',
    'project_validation_rule_state', 'contract_upload_guidance', 'transaction_data_datasets', 'transaction_data_rows',
    'document_extractions', 'document_fact_overrides', 'document_fact_reviews', 'document_fact_anchors',
    'extraction_source_artifacts', 'human_fact_assertions'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS authority_input_fence_ins ON public.%I', v_table);
    EXECUTE format('DROP TRIGGER IF EXISTS authority_input_fence_upd ON public.%I', v_table);
    EXECUTE format('DROP TRIGGER IF EXISTS authority_input_fence_del ON public.%I', v_table);
    EXECUTE format('DROP TRIGGER IF EXISTS authority_input_fence_trunc ON public.%I', v_table);
  END LOOP;
END $$;
DROP TRIGGER IF EXISTS authority_input_fence_project_row ON public.projects;
DROP TRIGGER IF EXISTS authority_input_revision_owner_guard_ins ON public.projects;
DROP TRIGGER IF EXISTS authority_input_revision_owner_guard_upd ON public.projects;
DROP TRIGGER IF EXISTS project_validation_runs_run_fence ON public.project_validation_runs;
DROP TRIGGER IF EXISTS project_validation_runs_result_lock ON public.project_validation_runs;
DROP FUNCTION IF EXISTS public.authority_input_fence_trigger();
DROP FUNCTION IF EXISTS public.authority_input_fence_project_row();
DROP FUNCTION IF EXISTS public.authority_input_revision_owner_guard();
DROP FUNCTION IF EXISTS public.project_validation_run_fence_binding();
DROP FUNCTION IF EXISTS public.project_validation_run_result_lock();
DROP FUNCTION IF EXISTS public.authority_fence_trusted_writer(oid);
DROP FUNCTION IF EXISTS public.bump_authority_input_revision(uuid[]);
DROP FUNCTION IF EXISTS extraction_authority_private.validation_run_lease();
DROP FUNCTION IF EXISTS public.mark_validation_inputs_read(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.publish_validation_run(uuid, uuid, uuid, uuid, uuid, text[], text, jsonb, jsonb, jsonb, uuid[], uuid[], jsonb);

-- ── Restored from 20261210010000_validation_run_atomic_publication.sql (lines 231-555) ──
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
  p_resolve_finding_ids uuid[],
  p_held_finding_ids uuid[],
  p_activity jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_project_org uuid;
  v_run record;
  v_ledger public.project_validation_publications%ROWTYPE;
  v_newer_run uuid;
  v_latest_run uuid;
  v_item jsonb;
  v_event jsonb;
  v_status text;
  v_id uuid;
  v_expected uuid;
  v_current uuid;
  v_previous_run uuid;
  v_replaced jsonb;
  v_evidence_count integer;
  v_carried boolean;
  v_entity uuid;
  v_entity_type text;
  v_event_type text;
  v_run_event boolean := false;
  v_activity_count integer := 0;
  v_out jsonb := '[]'::jsonb;
  v_touched uuid[] := ARRAY[]::uuid[];
  v_resolved uuid[];
  v_resolve uuid[] := coalesce(p_resolve_finding_ids, ARRAY[]::uuid[]);
  v_held uuid[] := coalesce(p_held_finding_ids, ARRAY[]::uuid[]);
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_findings IS NULL OR jsonb_typeof(p_findings) <> 'array'
     OR p_counts IS NULL OR jsonb_typeof(p_counts) <> 'object'
     OR p_activity IS NULL OR jsonb_typeof(p_activity) <> 'array'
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
      run_id, project_id, organization_id, outcome, inputs_read_at, decided_at, decided_by_user_id, superseded_by_run_id)
    VALUES (p_run_id, p_project_id, p_organization_id, 'refused_superseded', p_inputs_read_at, v_now,
      v_run.triggered_by_user_id, v_newer_run);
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

  -- An older publication's unfinished downstream synchronization is
  -- superseded: this publication's synchronization reconciles from scratch.
  -- Its claim, if any, is left to expire or be released, so a newer
  -- synchronization cannot start while the older one is still in a step.
  UPDATE public.project_validation_publications
     SET downstream_status = 'superseded', downstream_updated_at = v_now
   WHERE project_id = p_project_id AND outcome = 'published' AND downstream_status IN ('pending', 'failed');

  -- The ledger row first: the change history below references it.
  INSERT INTO public.project_validation_publications(
    run_id, project_id, organization_id, outcome, inputs_read_at, decided_at, decided_by_user_id,
    downstream_status, downstream_updated_at)
  VALUES (p_run_id, p_project_id, p_organization_id, 'published', p_inputs_read_at, v_now,
    v_run.triggered_by_user_id, 'pending', v_now);

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_findings) LOOP
    v_id := nullif(v_item->>'id', '')::uuid;
    IF v_id IS NULL OR nullif(v_item->>'check_key', '') IS NULL THEN
      RAISE EXCEPTION 'validation_publication_finding_invalid' USING ERRCODE = '22023';
    END IF;
    v_status := coalesce(nullif(v_item->>'status', ''), 'open');
    v_expected := nullif(v_item->>'existing_finding_id', '')::uuid;
    v_carried := false;
    v_previous_run := NULL;

    IF v_status = 'open' THEN
      v_current := NULL;
      SELECT id, run_id INTO v_current, v_previous_run FROM public.project_validation_findings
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
      -- Evidence replacement history: the rows deleted, exactly as they were.
      WITH replaced AS (
        DELETE FROM public.project_validation_evidence WHERE finding_id = v_id RETURNING *)
      SELECT coalesce(jsonb_agg(to_jsonb(replaced) ORDER BY replaced.id), '[]'::jsonb) INTO v_replaced FROM replaced;
    ELSE
      v_replaced := NULL;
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
    GET DIAGNOSTICS v_evidence_count = ROW_COUNT;

    INSERT INTO public.project_validation_publication_changes(
      run_id, finding_id, change_kind, previous_run_id, replaced_evidence, published_evidence_count, recorded_at)
    VALUES (p_run_id, v_id, CASE WHEN v_carried THEN 'carried' ELSE 'created' END,
      CASE WHEN v_carried THEN v_previous_run END, v_replaced, v_evidence_count, v_now);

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
       AND id = ANY (v_resolve)
       AND status = 'open'
       AND NOT (id = ANY (v_touched))
    RETURNING id, run_id),
  history AS (
    INSERT INTO public.project_validation_publication_changes(run_id, finding_id, change_kind, previous_run_id, recorded_at)
    SELECT p_run_id, id, 'resolved', run_id, v_now FROM resolved
    RETURNING finding_id)
  SELECT coalesce(array_agg(finding_id), ARRAY[]::uuid[]) INTO v_resolved FROM history;

  -- Completeness: every open finding this publication leaves untouched must be
  -- one the attempt read and chose to hold. An open finding it never read (a
  -- truncated or partial read, or one that appeared since) makes the read
  -- stale: nothing is applied and the server re-reads.
  IF EXISTS (
    SELECT 1 FROM public.project_validation_findings f
     WHERE f.project_id = p_project_id AND f.status = 'open'
       AND NOT (f.id = ANY (v_touched)) AND NOT (f.id = ANY (v_held))
  ) THEN
    RAISE EXCEPTION 'validation_publication_read_stale' USING ERRCODE = '55000',
      DETAIL = 'an open finding was not part of the publication read';
  END IF;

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

  -- Durable audit: the publication's activity events commit with it. The
  -- organization, project, actor and run come from the locked rows, never from
  -- the request; each event must name what this publication actually did.
  FOR v_event IN SELECT value FROM jsonb_array_elements(p_activity) LOOP
    v_entity_type := v_event->>'entity_type';
    v_event_type := v_event->>'event_type';
    v_entity := nullif(v_event->>'entity_id', '')::uuid;
    IF v_entity_type = 'project_validation_run' THEN
      IF v_event_type IS DISTINCT FROM 'validation_run_completed' OR v_entity IS DISTINCT FROM p_run_id OR v_run_event THEN
        RAISE EXCEPTION 'validation_publication_activity_invalid' USING ERRCODE = '22023';
      END IF;
      v_run_event := true;
    ELSIF v_entity_type = 'project_validation_finding' THEN
      IF v_event_type = 'validation_finding_resolved' THEN
        IF v_entity IS NULL OR NOT (v_entity = ANY (v_resolve)) THEN
          RAISE EXCEPTION 'validation_publication_activity_invalid' USING ERRCODE = '22023';
        END IF;
        -- Listed, but a person resolved it first: this publication did not.
        CONTINUE WHEN NOT (v_entity = ANY (v_resolved));
      ELSIF v_event_type IN ('validation_finding_generated', 'validation_finding_changed') THEN
        IF v_entity IS NULL OR NOT (v_entity = ANY (v_touched)) THEN
          RAISE EXCEPTION 'validation_publication_activity_invalid' USING ERRCODE = '22023';
        END IF;
      ELSE
        RAISE EXCEPTION 'validation_publication_activity_invalid' USING ERRCODE = '22023';
      END IF;
    ELSE
      RAISE EXCEPTION 'validation_publication_activity_invalid' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.activity_events(
      organization_id, project_id, entity_type, entity_id, event_type, changed_by, old_value, new_value, created_at)
    VALUES (
      p_organization_id, p_project_id, v_entity_type, v_entity, v_event_type,
      -- A system resolution (not observed) is never attributed to a person.
      CASE WHEN v_event_type = 'validation_finding_resolved' THEN NULL ELSE v_run.triggered_by_user_id END,
      CASE WHEN jsonb_typeof(v_event->'old_value') = 'object' THEN v_event->'old_value' END,
      coalesce(CASE WHEN jsonb_typeof(v_event->'new_value') = 'object' THEN v_event->'new_value' END, '{}'::jsonb)
        || jsonb_build_object('run_id', p_run_id),
      v_now);
    v_activity_count := v_activity_count + 1;
  END LOOP;
  IF NOT v_run_event THEN
    RAISE EXCEPTION 'validation_publication_activity_missing' USING ERRCODE = '22023';
  END IF;

  UPDATE public.project_validation_publications SET activity_event_count = v_activity_count WHERE run_id = p_run_id;

  RETURN jsonb_build_object('status', 'published', 'findings', v_out, 'resolved', to_jsonb(v_resolved),
    'activity_event_count', v_activity_count, 'decided_at', v_now);
END;
$$;

REVOKE ALL ON FUNCTION public.mark_validation_inputs_read(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.publish_validation_run(uuid, uuid, uuid, timestamptz, uuid, text[], text, jsonb, jsonb, jsonb, uuid[], uuid[], jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_validation_inputs_read(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.publish_validation_run(uuid, uuid, uuid, timestamptz, uuid, text[], text, jsonb, jsonb, jsonb, uuid[], uuid[], jsonb)
  TO service_role;

COMMENT ON COLUMN public.projects.authority_input_revision IS
  'RETAINED AFTER ROLLBACK of 20261211120000: no longer maintained (fence triggers removed).';
