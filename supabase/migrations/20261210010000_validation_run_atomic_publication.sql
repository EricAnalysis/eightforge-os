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
--    validation state, the run completion, the publication ledger row, the
--    per-finding change history and the publication's activity events in one
--    transaction. A refusal or an error anywhere commits nothing.
--
-- 2. Concurrent publication protection (provided). Every publication takes the
--    project row lock (FOR NO KEY UPDATE), then the run row lock, so
--    publications for one project serialize. An attempt publishes only if the
--    project's latest publication is still the one it read
--    (p_read_publication_run_id), each finding it carries is still the open
--    finding for its check key, no other open finding has appeared for a
--    check key it publishes, and every open finding of the project is one the
--    attempt read (carried, listed for resolution or listed as held). Otherwise
--    it is refused as a stale read (55000, validation_publication_read_stale)
--    and the server re-reads and retries. A partial read can therefore never
--    be published as the complete prior finding population. A person who
--    resolves a finding meanwhile is never overridden: a resolved finding is
--    never carried, reopened or re-resolved by publication.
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
--    (a retry after a lost response) applies nothing again, records no
--    activity again, and returns the recorded outcome and the run's findings.
--
-- 7. Durable publication audit (provided). The activity events of a
--    publication (validation_run_completed, and validation_finding_generated /
--    _changed / _resolved for the findings it created, changed or resolved)
--    are inserted by publish_validation_run itself, in the publication
--    transaction: they commit with it or not at all, and a process that dies
--    after the commit loses none. Actor attribution is the run's
--    triggered_by_user_id, taken from the run row, not from the request (a
--    system resolution, closure_kind not_observed, records no person, as
--    before); every event carries the run id. project_validation_publication_changes records,
--    per affected finding, whether the publication created, carried or
--    resolved it, the run it belonged to before, and the exact evidence rows a
--    carried finding's evidence replaced.
--
-- 8. Downstream synchronization (recoverable, post-commit, exclusive).
--    Execution items, validator decisions and suppressed contract decision
--    closure stay outside the transaction (they are existing TypeScript
--    reconciliations). Each publication's ledger row starts downstream_status
--    'pending'. A synchronization runs only under a claim
--    (claim_validation_downstream): one claim per project at a time, with a
--    lease longer than any server function may run, so two synchronizations
--    of one project (a request and a recovery, or two recoveries) never
--    overlap, and an older one that is still finishing a step blocks the newer
--    one from starting until it stops or its lease expires. Before each step
--    the holder confirms its claim (check_validation_downstream_claim); a
--    newer publication marks older unfinished synchronizations 'superseded',
--    so an older one stops at its next step and never runs a step after a
--    newer publication's synchronization has begun. The holder records
--    'complete' or 'failed' (record_validation_downstream_outcome, claim
--    token required). A failed publication never reaches downstream
--    synchronization at all.
--
-- 9. Database authority boundary (provided for browser roles; partial for the
--    server role). Organization members hold RLS INSERT/UPDATE/DELETE policies
--    on project_validation_runs, project_validation_findings,
--    project_validation_evidence and projects (20260811170000,
--    20260622155007). No application path uses them for these tables: every
--    writer is the server (service_role) path. enforce_validation_publication_
--    authority refuses, for any role other than the server roles and the table
--    owner, every write to runs, findings and evidence and every change to
--    projects.validation_status / validation_summary_json (42501,
--    validation_publication_authority_required). Other project columns
--    (name, status, validation_phase, ...) and cascades from a deleted project
--    are unaffected. The server role itself can still write these tables
--    directly (the previous application does, and so do run creation,
--    markRunFailed, human resolution routes and execution-item linking):
--    fencing the server role to the publication function needs the deferred V1
--    run-ownership and completion fences.
--
-- Deployment order: this migration before the application change that calls
-- it. The previous application keeps working against the migrated database
-- (it writes these tables as service_role, which the authority boundary
-- allows, and never reads the new objects). Without the migration the new
-- server path fails closed (the run is marked failed; published results are
-- untouched). No existing row is rewritten; no existing function, policy or
-- column changes. One existing constraint is widened: activity_events_event_type_check
-- gains validation_finding_resolved and validation_finding_changed (see below).
-- Rollback: scripts/sql/rollback-20261210010000-validation-
-- run-atomic-publication.sql drops the functions and the authority triggers
-- and retains the ledger, change history and activity events. Future V1
-- integration: the V1 fence port replaces publish_validation_run (drop this
-- signature) and keeps the ledger.
SET lock_timeout = '10s';

-- The finding lifecycle event types. 20260722000000 added
-- validation_finding_resolved and validation_finding_changed, but
-- 20260811170000 replaced the constraint with production's text, which lacks
-- both (production never ran 20260722000000). Until now the best-effort
-- logger dropped those events whenever the constraint rejected them. Written
-- inside the publication they must be accepted, or every publication that
-- resolves or changes a finding fails. This widens the set by those two
-- values only. Every existing row satisfies it. The rollback keeps it, so
-- events already recorded stay valid.
ALTER TABLE public.activity_events
  DROP CONSTRAINT IF EXISTS activity_events_event_type_check,
  ADD CONSTRAINT activity_events_event_type_check CHECK (event_type = ANY (ARRAY[
    'created'::text, 'updated'::text, 'status_changed'::text, 'assignment_changed'::text,
    'due_date_changed'::text, 'document_removed_from_project'::text, 'document_moved_to_project'::text,
    'project_archived'::text, 'project_deleted'::text, 'validation_run_requested'::text,
    'validation_run_completed'::text, 'validation_finding_generated'::text,
    'validation_finding_resolved'::text, 'validation_finding_changed'::text, 'override_applied'::text,
    'review_recorded'::text, 'review_correction_applied'::text, 'governing_document_changed'::text,
    'document_relationship_created'::text, 'document_relationship_changed'::text,
    'document_precedence_changed'::text, 'document_subtype_updated'::text,
    'project_validation_phase_changed'::text, 'execution_item_created'::text,
    'execution_item_approved'::text, 'execution_item_corrected'::text, 'execution_item_overridden'::text
  ]));

CREATE TABLE public.project_validation_publications (
  run_id uuid PRIMARY KEY REFERENCES public.project_validation_runs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  outcome text NOT NULL
    CONSTRAINT project_validation_publications_outcome_check
    CHECK (outcome IN ('published', 'refused_superseded')),
  inputs_read_at timestamptz NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- The run's triggering user at decision time (attribution survives later edits of the run row).
  decided_by_user_id uuid,
  superseded_by_run_id uuid REFERENCES public.project_validation_runs(id) ON DELETE SET NULL,
  activity_event_count integer NOT NULL DEFAULT 0
    CONSTRAINT project_validation_publications_activity_count_check CHECK (activity_event_count >= 0),
  downstream_status text
    CONSTRAINT project_validation_publications_downstream_status_check
    CHECK (downstream_status IN ('pending', 'complete', 'failed', 'superseded')),
  downstream_attempts integer NOT NULL DEFAULT 0
    CONSTRAINT project_validation_publications_downstream_attempts_check CHECK (downstream_attempts >= 0),
  downstream_error text,
  downstream_updated_at timestamptz,
  downstream_claim_token uuid,
  downstream_claimed_until timestamptz,
  downstream_claimed_by text,
  CONSTRAINT project_validation_publications_downstream_shape CHECK (
    (outcome = 'published' AND downstream_status IS NOT NULL)
    OR (outcome <> 'published' AND downstream_status IS NULL AND downstream_claim_token IS NULL)),
  CONSTRAINT project_validation_publications_claim_shape CHECK (
    (downstream_claim_token IS NULL) = (downstream_claimed_until IS NULL))
);

COMMENT ON TABLE public.project_validation_publications IS
  'One row per decided validation publication attempt: published (with its post-commit downstream synchronization status and claim) or refused as superseded. Written only by publish_validation_run and the downstream claim functions. Retained on rollback.';

CREATE INDEX project_validation_publications_latest_idx
  ON public.project_validation_publications (project_id, decided_at DESC)
  WHERE outcome = 'published';
CREATE INDEX project_validation_publications_inputs_idx
  ON public.project_validation_publications (project_id, inputs_read_at DESC)
  WHERE outcome = 'published';
CREATE INDEX project_validation_publications_downstream_open_idx
  ON public.project_validation_publications (downstream_updated_at)
  WHERE downstream_status IN ('pending', 'failed');
CREATE INDEX project_validation_publications_claim_idx
  ON public.project_validation_publications (project_id)
  WHERE downstream_claim_token IS NOT NULL;

ALTER TABLE public.project_validation_publications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.project_validation_publications FROM PUBLIC, anon, authenticated, service_role;
-- The server reads the ledger; every write goes through the functions below.
GRANT SELECT ON TABLE public.project_validation_publications TO service_role;

-- Per publication, per affected finding: what the publication did to it.
CREATE TABLE public.project_validation_publication_changes (
  run_id uuid NOT NULL REFERENCES public.project_validation_publications(run_id) ON DELETE CASCADE,
  finding_id uuid NOT NULL,
  change_kind text NOT NULL
    CONSTRAINT project_validation_publication_changes_kind_check
    CHECK (change_kind IN ('created', 'carried', 'resolved')),
  -- The run the finding belonged to before this publication (carried, resolved).
  previous_run_id uuid,
  -- Carried only: the evidence rows this publication deleted, exactly as they were.
  replaced_evidence jsonb,
  published_evidence_count integer NOT NULL DEFAULT 0,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (run_id, finding_id),
  CONSTRAINT project_validation_publication_changes_evidence_shape CHECK (
    (change_kind = 'carried') = (replaced_evidence IS NOT NULL)
    AND (replaced_evidence IS NULL OR jsonb_typeof(replaced_evidence) = 'array'))
);

COMMENT ON TABLE public.project_validation_publication_changes IS
  'Append-only change history of validation publications: created, carried (with the evidence rows it replaced) and resolved findings. Written only by publish_validation_run. Retained on rollback.';

CREATE INDEX project_validation_publication_changes_finding_idx
  ON public.project_validation_publication_changes (finding_id, recorded_at DESC);

ALTER TABLE public.project_validation_publication_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.project_validation_publication_changes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.project_validation_publication_changes TO service_role;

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

-- Claims the downstream synchronization of a publication. One claim per
-- project at a time: a request's synchronization, a recovery, and an older
-- synchronization still finishing a step never overlap. The lease must exceed
-- the longest a server function can run, so an expired claim means its holder
-- is gone.
CREATE FUNCTION public.claim_validation_downstream(
  p_run_id uuid,
  p_claimant text,
  p_lease_seconds integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_project uuid;
  v_row public.project_validation_publications%ROWTYPE;
  v_holder record;
  v_now timestamptz;
  v_token uuid;
BEGIN
  IF p_lease_seconds IS NULL OR p_lease_seconds < 60 OR p_lease_seconds > 3600
     OR nullif(p_claimant, '') IS NULL THEN
    RAISE EXCEPTION 'validation_downstream_claim_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT project_id INTO v_project FROM public.project_validation_publications
   WHERE run_id = p_run_id AND outcome = 'published';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_published');
  END IF;
  -- Claims of one project serialize here (publications use the project row lock).
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('validation_downstream:' || v_project::text, 0));
  v_now := clock_timestamp();
  SELECT * INTO v_row FROM public.project_validation_publications WHERE run_id = p_run_id FOR UPDATE;
  IF v_row.downstream_status NOT IN ('pending', 'failed') THEN
    RETURN jsonb_build_object('status', v_row.downstream_status);
  END IF;
  SELECT run_id, downstream_claimed_until AS claimed_until INTO v_holder
    FROM public.project_validation_publications
   WHERE project_id = v_project AND downstream_claim_token IS NOT NULL AND downstream_claimed_until > v_now
   ORDER BY downstream_claimed_until DESC LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'busy', 'held_by_run_id', v_holder.run_id, 'claimed_until', v_holder.claimed_until);
  END IF;
  v_token := pg_catalog.gen_random_uuid();
  UPDATE public.project_validation_publications SET
    downstream_claim_token = v_token,
    downstream_claimed_until = v_now + make_interval(secs => p_lease_seconds),
    downstream_claimed_by = left(p_claimant, 200)
   WHERE run_id = p_run_id;
  RETURN jsonb_build_object('status', 'claimed', 'claim_token', v_token,
    'claimed_until', v_now + make_interval(secs => p_lease_seconds));
END;
$$;

-- Whether the holder may run its next step: 'active', or why not.
CREATE FUNCTION public.check_validation_downstream_claim(
  p_run_id uuid,
  p_claim_token uuid
) RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row public.project_validation_publications%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM public.project_validation_publications WHERE run_id = p_run_id AND outcome = 'published';
  IF NOT FOUND THEN
    RETURN 'not_published';
  END IF;
  IF v_row.downstream_claim_token IS DISTINCT FROM p_claim_token THEN
    RETURN 'lost';
  END IF;
  IF v_row.downstream_status NOT IN ('pending', 'failed') THEN
    RETURN v_row.downstream_status;
  END IF;
  IF v_row.downstream_claimed_until <= clock_timestamp() THEN
    RETURN 'expired';
  END IF;
  RETURN 'active';
END;
$$;

-- Records the holder's outcome ('complete' / 'failed') and ends the claim, or
-- only ends it ('released'). Without the current claim token nothing changes
-- ('claim_lost'). A superseded or unknown publication is not changed
-- ('superseded' / 'not_published').
CREATE FUNCTION public.record_validation_downstream_outcome(
  p_run_id uuid,
  p_claim_token uuid,
  p_outcome text,
  p_error text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row public.project_validation_publications%ROWTYPE;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('complete', 'failed', 'released') THEN
    RAISE EXCEPTION 'validation_downstream_outcome_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_row FROM public.project_validation_publications
   WHERE run_id = p_run_id AND outcome = 'published' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_published';
  END IF;
  IF p_claim_token IS NULL OR v_row.downstream_claim_token IS DISTINCT FROM p_claim_token THEN
    RETURN 'claim_lost';
  END IF;
  IF p_outcome = 'released' OR v_row.downstream_status NOT IN ('pending', 'failed') THEN
    UPDATE public.project_validation_publications
       SET downstream_claim_token = NULL, downstream_claimed_until = NULL, downstream_claimed_by = NULL
     WHERE run_id = p_run_id;
    RETURN v_row.downstream_status;
  END IF;
  UPDATE public.project_validation_publications SET
    downstream_status = p_outcome,
    downstream_attempts = downstream_attempts + 1,
    downstream_error = CASE WHEN p_outcome = 'failed' THEN left(coalesce(p_error, 'unspecified'), 2000) END,
    downstream_updated_at = clock_timestamp(),
    downstream_claim_token = NULL,
    downstream_claimed_until = NULL,
    downstream_claimed_by = NULL
   WHERE run_id = p_run_id;
  RETURN p_outcome;
END;
$$;

-- Database authority boundary for the published validation result. Server
-- roles and the table owner (migrations, SECURITY DEFINER functions, foreign
-- key cascades) pass; every other role (anon, authenticated and any role
-- granted to them) is refused.
CREATE FUNCTION public.enforce_validation_publication_authority()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user IN ('postgres', 'service_role', 'supabase_admin')
     OR current_user = (SELECT pg_catalog.pg_get_userbyid(c.relowner) FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID) THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_TABLE_NAME = 'projects' THEN
    IF TG_OP = 'INSERT' AND NEW.validation_status IS NOT DISTINCT FROM 'NOT_READY' AND NEW.validation_summary_json IS NULL THEN
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.validation_status IS NOT DISTINCT FROM OLD.validation_status
       AND NEW.validation_summary_json IS NOT DISTINCT FROM OLD.validation_summary_json THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'validation_publication_authority_required' USING ERRCODE = '42501',
    DETAIL = TG_TABLE_NAME || ' ' || TG_OP || ' by ' || current_user;
END;
$$;

CREATE TRIGGER projects_validation_publication_authority
  BEFORE INSERT OR UPDATE OF validation_status, validation_summary_json ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.enforce_validation_publication_authority();
CREATE TRIGGER project_validation_runs_publication_authority
  BEFORE INSERT OR UPDATE OR DELETE ON public.project_validation_runs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_validation_publication_authority();
CREATE TRIGGER project_validation_findings_publication_authority
  BEFORE INSERT OR UPDATE OR DELETE ON public.project_validation_findings
  FOR EACH ROW EXECUTE FUNCTION public.enforce_validation_publication_authority();
CREATE TRIGGER project_validation_evidence_publication_authority
  BEFORE INSERT OR UPDATE OR DELETE ON public.project_validation_evidence
  FOR EACH ROW EXECUTE FUNCTION public.enforce_validation_publication_authority();

REVOKE ALL ON FUNCTION public.enforce_validation_publication_authority() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_validation_inputs_read(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.publish_validation_run(uuid, uuid, uuid, timestamptz, uuid, text[], text, jsonb, jsonb, jsonb, uuid[], uuid[], jsonb)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_validation_downstream(uuid, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_validation_downstream_claim(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_validation_downstream_outcome(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_validation_inputs_read(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.publish_validation_run(uuid, uuid, uuid, timestamptz, uuid, text[], text, jsonb, jsonb, jsonb, uuid[], uuid[], jsonb)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_validation_downstream(uuid, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.check_validation_downstream_claim(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_validation_downstream_outcome(uuid, uuid, text, text) TO service_role;

RESET lock_timeout;
