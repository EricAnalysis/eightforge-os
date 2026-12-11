-- S1: authority-input revision and completion fence for Validator publication (2026-12-11).
--
-- Extends the single publication boundary of 20261210010000
-- (publish_validation_run). It adds no second publisher and no second
-- completion path; it replaces that function's signature and keeps its
-- ledger, change history, activity events and downstream claims unchanged.
--
-- Provenance (recovered, not rebuilt; ported by intent onto main, nothing
-- cherry-picked). Sources are local-only refs preserved as
-- preserve/2026-12-11/<branch> (D1):
--   20261129010000_v1_approval_authority_fence (b2cf66d, 3d45a5a)
--       projects.authority_input_revision, bump_authority_input_revision,
--       authority_input_fence_trigger and its statement-level triggers, the
--       validation-phase bump. Deltas: inventory derived from main's Validator
--       loader (below), not V1's 21 tables; 'project_document' mapping added;
--       'generation' and 'global' mappings omitted (A1/A2 only, S4 adds them);
--       organization reassignment of a project also bumps; the V1 backfill of
--       complete runs to revision 0 is NOT ported (see "Historical rows");
--       write_approval_task_fenced is NOT ported (S2).
--   20261129020000_v1_validation_completion_binding (89dbaf4)
--       the binding rule only: no run enters 'complete' without a bound
--       revision. complete_validation_run_bound and
--       complete_precedence_validation_run are NOT installed: their checks are
--       folded into publish_validation_run.
--   20261129030000_v1_approval_fence_ownership (5d1130f)
--       authority_fence_trusted_writer, the revision owner guard, the
--       owner-run phase bump.
--   20261129040000_v1_validation_publication_hardening (f5d1b9c)
--       run identity binding only. Its project_validation_publication_guard is
--       NOT installed: enforce_validation_publication_authority
--       (20261210010000) stays the one browser-role guard.
--   20261129050000_v1_validation_run_result_lock (c30cf32)
--       a completed run is final. Delta: the table owner (migrations, the
--       SECURITY DEFINER publisher) is a trusted writer, as in 030000;
--       service_role, authenticated and anon are fenced.
--   20261117320500_v1_validation_run_ownership (51a9a1f)
--       lease token, bounded lease (15 minutes, in
--       extraction_authority_private), lease_expired retirement with an
--       activity event, terminal reasons. Delta (D4): applied to every
--       publication-capable run (main has one run path, runValidationFlow),
--       not only admitted precedence runs; the lease is issued when the run
--       binds its inputs, and checked by publish_validation_run instead of a
--       separate completion function. No renewal: the lease exceeds the
--       longest server function (Vercel caps functions at 800 s).
--   20261129060000_v1_validation_run_member_delete_removed (6ab16dd)
--       NOT ported: enforce_validation_publication_authority already refuses
--       a member DELETE of a run (42501).
--
-- Authority input inventory (derived from main's execution path:
-- lib/validator/projectValidator.ts loadValidatorSourceReads and the readers
-- it calls; pinned by lib/validator/validationAuthorityInputInventory.test.ts):
--   documents                      'documents'        (old and new project: a move bumps both)
--   document_relationships         'project'
--   invoice_line_rate_links        'project'
--   project_validation_rule_state  'project'
--   contract_upload_guidance       'project_document' (row project, and the project of its document)
--   transaction_data_datasets      'project_document'
--   transaction_data_rows          'project_document'
--   document_extractions           'document'
--   document_fact_overrides        'document'
--   document_fact_reviews          'document'
--   document_fact_anchors          'document'         (#332 record_document_fact_anchor bumps through it)
--   extraction_source_artifacts    'source_document'
--   human_fact_assertions          'source_document'
--   projects.validation_phase, projects.organization_id  (row trigger)
-- Read but absent on main (the loader tolerates the missing table):
-- mobile_tickets, load_tickets. Not inputs: projects.name and code (labels).
--
-- Publication outputs are never authority inputs, so a publication never
-- bumps the revision (no self-invalidation): projects.validation_status and
-- validation_summary_json, project_validation_runs, _findings, _evidence,
-- the ledger, activity_events, and everything downstream synchronization
-- writes (decisions, execution_items, workflow_tasks).
-- One output is read back as an input: the Validator reads the project's
-- published validation_summary_json (fallback billed total, persisted
-- contract pricing context). It is fenced by publication identity instead of
-- the revision: the run records the latest publication when it binds its
-- inputs, and publication is refused if another publication has committed
-- since.
--
-- Mechanism:
--   * Every write to an inventory table bumps the affected projects'
--     authority_input_revision in the writer's own transaction (statement
--     trigger; project row locks taken in id order).
--   * The server creates the run, then mark_validation_inputs_read binds it,
--     before any input is read, under the project row lock: database clock,
--     current revision, latest publication, a lease token and a bounded
--     lease. The binding is write-once and database-owned.
--   * publish_validation_run takes the project row lock (the lock every bump
--     takes), then the run, and refuses unless the caller holds the run's
--     lease token and the lease is unexpired, the revision is still the bound
--     one and no other publication committed since the binding. A refusal
--     records its outcome on the ledger, fails only the run, and changes no
--     finding, evidence, resolution, project state or activity.
--   * Terminal outcomes are database-owned: lease_expired, inputs_changed and
--     superseded are written only by the fence functions; the server records
--     only worker_failed on its own running run; a run with a recorded
--     terminal reason is final (a stale worker cannot reopen or relabel it).
--   * An input writer that commits first is seen; one in flight holds the
--     project row lock, so the publisher waits and then sees its bump; one
--     that starts after the publisher locked the row waits for it, and its
--     bump orders it after the publication.
--
-- Historical rows: none is rewritten. Complete runs from before this
-- migration keep a NULL bound revision ("completed before the fence"); they
-- stay as recorded. Running runs from before it have no lease and can no
-- longer publish (validation_inputs_unfenced); they are not retired.
--
-- Deployment order: this migration before the application that calls the new
-- signatures. The previous application (20261210010000 era) on the migrated
-- database fails closed: its mark_validation_inputs_read(uuid, uuid) and
-- publish_validation_run(.., timestamptz, ..) calls fail, its run is marked
-- failed, and nothing is published. Rollback:
-- scripts/sql/rollback-20261211120000-validation-authority-input-fence.sql
-- restores the 20261210010000 functions and drops the fence triggers and
-- functions; it keeps every column, ledger row, history row and activity
-- event.
SET lock_timeout = '10s';

CREATE SCHEMA IF NOT EXISTS extraction_authority_private;
REVOKE ALL ON SCHEMA extraction_authority_private FROM PUBLIC, anon, authenticated;

-- ── Columns ────────────────────────────────────────────────────────────────
-- IF NOT EXISTS: the rollback keeps these columns (and their rows), so the
-- migration re-applies cleanly after a rollback.
ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS authority_input_revision bigint NOT NULL DEFAULT 0;
COMMENT ON COLUMN public.projects.authority_input_revision IS
  'Validator authority-input revision. Bumped in the writer''s transaction by every write to a validation input (authority_input_fence_trigger). Database-owned; only increases.';

ALTER TABLE public.project_validation_runs
  ADD COLUMN IF NOT EXISTS inputs_read_at timestamptz,
  ADD COLUMN IF NOT EXISTS inputs_authority_revision bigint,
  ADD COLUMN IF NOT EXISTS inputs_publication_run_id uuid,
  ADD COLUMN IF NOT EXISTS lease_token uuid,
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS terminal_reason text
    CONSTRAINT project_validation_runs_terminal_reason_check
    CHECK (terminal_reason IS NULL OR terminal_reason IN ('lease_expired', 'worker_failed', 'inputs_changed', 'superseded'));
COMMENT ON COLUMN public.project_validation_runs.inputs_read_at IS
  'Database clock when the run bound its inputs (mark_validation_inputs_read), before any input was read. Write-once, database-owned.';
COMMENT ON COLUMN public.project_validation_runs.inputs_authority_revision IS
  'projects.authority_input_revision the run''s inputs were read at. Write-once, database-owned. NULL on runs completed before 20261211120000.';
COMMENT ON COLUMN public.project_validation_runs.inputs_publication_run_id IS
  'The latest published run when the run bound its inputs (its validation_summary_json is read back as an input). NULL: none existed.';
COMMENT ON COLUMN public.project_validation_runs.lease_token IS
  'Ownership token of the worker that bound the run. Only its holder can publish the run.';
COMMENT ON COLUMN public.project_validation_runs.lease_expires_at IS
  'When the worker''s ownership ends. An expired running run publishes nothing and is retired as lease_expired.';
COMMENT ON COLUMN public.project_validation_runs.terminal_reason IS
  'Why a run ended without publishing: lease_expired, worker_failed, inputs_changed, superseded.';

ALTER TABLE public.project_validation_publications
  ADD COLUMN IF NOT EXISTS inputs_authority_revision bigint,
  ADD COLUMN IF NOT EXISTS decided_authority_revision bigint,
  ADD COLUMN IF NOT EXISTS inputs_publication_run_id uuid,
  DROP CONSTRAINT project_validation_publications_outcome_check,
  ADD CONSTRAINT project_validation_publications_outcome_check
    CHECK (outcome IN ('published', 'refused_superseded', 'refused_inputs_changed', 'refused_lease_expired'));
COMMENT ON COLUMN public.project_validation_publications.inputs_authority_revision IS
  'The revision the attempt''s inputs were read at. NULL on rows decided before 20261211120000.';
COMMENT ON COLUMN public.project_validation_publications.decided_authority_revision IS
  'The project''s revision when the attempt was decided, under the project row lock.';

-- ── Lease length, in one place ─────────────────────────────────────────────
CREATE FUNCTION extraction_authority_private.validation_run_lease() RETURNS interval
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT interval '15 minutes' $$;
REVOKE ALL ON FUNCTION extraction_authority_private.validation_run_lease() FROM PUBLIC, anon, authenticated, service_role;

-- ── Revision bump and input fence ──────────────────────────────────────────
-- Bump the given projects (locks taken in id order to avoid deadlocks).
CREATE FUNCTION public.bump_authority_input_revision(p_project_ids uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  FOR v_id IN SELECT DISTINCT x FROM unnest(p_project_ids) AS x WHERE x IS NOT NULL ORDER BY x LOOP
    UPDATE public.projects SET authority_input_revision = authority_input_revision + 1 WHERE id = v_id;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.bump_authority_input_revision(uuid[]) FROM PUBLIC, anon, authenticated, service_role;

-- Statement-level fence trigger. TG_ARGV[0] maps a row to its projects:
--   project           the row's project_id
--   documents         documents.project_id (old and new rows, so a move bumps both)
--   document          documents.project_id via the row's document_id
--   source_document   documents.project_id via the row's source_document_id
--   project_document  the row's project_id and documents.project_id via its document_id
CREATE FUNCTION public.authority_input_fence_trigger()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_kind text := TG_ARGV[0];
  v_sources text[] := '{}';
  v_source text;
  v_sql text;
  v_ids uuid[] := '{}';
  v_part uuid[];
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    PERFORM public.bump_authority_input_revision(ARRAY(SELECT id FROM public.projects));
    RETURN NULL;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN v_sources := array_append(v_sources, 'new_rows'); END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN v_sources := array_append(v_sources, 'old_rows'); END IF;
  FOREACH v_source IN ARRAY v_sources LOOP
    v_sql := CASE v_kind
      WHEN 'project' THEN format('SELECT array_agg(DISTINCT t.project_id) FROM %I t', v_source)
      WHEN 'documents' THEN format('SELECT array_agg(DISTINCT t.project_id) FROM %I t', v_source)
      WHEN 'document' THEN format(
        'SELECT array_agg(DISTINCT d.project_id) FROM %I t JOIN public.documents d ON d.id = t.document_id', v_source)
      WHEN 'source_document' THEN format(
        'SELECT array_agg(DISTINCT d.project_id) FROM %I t JOIN public.documents d ON d.id = t.source_document_id', v_source)
      WHEN 'project_document' THEN format(
        'SELECT array_agg(DISTINCT p) FROM (SELECT t.project_id AS p FROM %1$I t UNION ALL '
        || 'SELECT d.project_id FROM %1$I t JOIN public.documents d ON d.id = t.document_id) x', v_source)
      ELSE NULL END;
    IF v_sql IS NULL THEN
      RAISE EXCEPTION 'authority_input_fence_trigger: unknown mapping %', v_kind USING ERRCODE = '22023';
    END IF;
    EXECUTE v_sql INTO v_part;
    v_ids := v_ids || coalesce(v_part, '{}');
  END LOOP;
  PERFORM public.bump_authority_input_revision(v_ids);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.authority_input_fence_trigger() FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE
  v_table record;
BEGIN
  FOR v_table IN
    SELECT * FROM (VALUES
      ('documents', 'documents'),
      ('document_relationships', 'project'),
      ('invoice_line_rate_links', 'project'),
      ('project_validation_rule_state', 'project'),
      ('contract_upload_guidance', 'project_document'),
      ('transaction_data_datasets', 'project_document'),
      ('transaction_data_rows', 'project_document'),
      ('document_extractions', 'document'),
      ('document_fact_overrides', 'document'),
      ('document_fact_reviews', 'document'),
      ('document_fact_anchors', 'document'),
      ('extraction_source_artifacts', 'source_document'),
      ('human_fact_assertions', 'source_document')
    ) AS t(table_name, kind)
  LOOP
    EXECUTE format('CREATE TRIGGER authority_input_fence_ins AFTER INSERT ON public.%I REFERENCING NEW TABLE AS new_rows '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION public.authority_input_fence_trigger(%L)', v_table.table_name, v_table.kind);
    EXECUTE format('CREATE TRIGGER authority_input_fence_upd AFTER UPDATE ON public.%I REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION public.authority_input_fence_trigger(%L)', v_table.table_name, v_table.kind);
    EXECUTE format('CREATE TRIGGER authority_input_fence_del AFTER DELETE ON public.%I REFERENCING OLD TABLE AS old_rows '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION public.authority_input_fence_trigger(%L)', v_table.table_name, v_table.kind);
    EXECUTE format('CREATE TRIGGER authority_input_fence_trunc AFTER TRUNCATE ON public.%I '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION public.authority_input_fence_trigger(%L)', v_table.table_name, v_table.kind);
  END LOOP;
END $$;

-- The validation phase is a validation input; moving a project to another
-- organization changes which documents it reads. Bumped by the owner-run
-- function after the row is written, in the same transaction.
CREATE FUNCTION public.authority_input_fence_project_row()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.bump_authority_input_revision(ARRAY[NEW.id]);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.authority_input_fence_project_row() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER authority_input_fence_project_row AFTER UPDATE OF validation_phase, organization_id ON public.projects
  FOR EACH ROW WHEN (OLD.validation_phase IS DISTINCT FROM NEW.validation_phase
                     OR OLD.organization_id IS DISTINCT FROM NEW.organization_id)
  EXECUTE FUNCTION public.authority_input_fence_project_row();

-- ── Ownership ──────────────────────────────────────────────────────────────
-- A trusted writer is the table owner, or the owner of the fence functions
-- (current_user inside their SECURITY DEFINER bodies). anon, authenticated and
-- service_role are not.
CREATE FUNCTION public.authority_fence_trusted_writer(p_relid oid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT current_user = pg_catalog.pg_get_userbyid(c.relowner)
      OR current_user = (SELECT pg_catalog.pg_get_userbyid(f.proowner) FROM pg_catalog.pg_proc f
                          WHERE f.oid = 'public.bump_authority_input_revision(uuid[])'::pg_catalog.regprocedure)
    FROM pg_catalog.pg_class c WHERE c.oid = p_relid
$$;
-- The guards run as the caller and call this for every role. It only reports
-- whether the caller is a trusted writer.
GRANT EXECUTE ON FUNCTION public.authority_fence_trusted_writer(oid) TO PUBLIC;

CREATE FUNCTION public.authority_input_revision_owner_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  -- SECURITY INVOKER on purpose: current_user is the caller, or the owner
  -- inside a SECURITY DEFINER fence function.
  IF NOT public.authority_fence_trusted_writer(TG_RELID) THEN
    RAISE EXCEPTION 'project authority input revision is database-owned'
      USING ERRCODE = 'insufficient_privilege', DETAIL = 'only the input fence may change it';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.authority_input_revision < OLD.authority_input_revision THEN
    RAISE EXCEPTION 'project authority input revision only increases' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.authority_input_revision_owner_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER authority_input_revision_owner_guard_ins BEFORE INSERT ON public.projects
  FOR EACH ROW WHEN (NEW.authority_input_revision IS DISTINCT FROM 0)
  EXECUTE FUNCTION public.authority_input_revision_owner_guard();
CREATE TRIGGER authority_input_revision_owner_guard_upd BEFORE UPDATE ON public.projects
  FOR EACH ROW WHEN (NEW.authority_input_revision IS DISTINCT FROM OLD.authority_input_revision)
  EXECUTE FUNCTION public.authority_input_revision_owner_guard();

-- Run binding, identity, terminal outcome and completion. Fence columns are
-- written once, by a trusted writer. Only a trusted writer (the publisher)
-- moves a run into 'complete', and never without a bound revision.
CREATE FUNCTION public.project_validation_run_fence_binding()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_trusted boolean := public.authority_fence_trusted_writer(TG_RELID);
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT v_trusted AND (NEW.inputs_read_at IS NOT NULL OR NEW.inputs_authority_revision IS NOT NULL
        OR NEW.inputs_publication_run_id IS NOT NULL OR NEW.lease_token IS NOT NULL OR NEW.lease_expires_at IS NOT NULL) THEN
      RAISE EXCEPTION 'validation run input binding is database-owned' USING ERRCODE = 'insufficient_privilege',
        DETAIL = 'bind it with public.mark_validation_inputs_read';
    END IF;
    IF NOT v_trusted AND NEW.terminal_reason IS NOT NULL THEN
      RAISE EXCEPTION 'validation run terminal reason is database-owned' USING ERRCODE = 'insufficient_privilege',
        DETAIL = 'a run is created without one';
    END IF;
  ELSE
    IF (OLD.inputs_read_at IS NOT NULL AND NEW.inputs_read_at IS DISTINCT FROM OLD.inputs_read_at)
       OR (OLD.inputs_authority_revision IS NOT NULL AND NEW.inputs_authority_revision IS DISTINCT FROM OLD.inputs_authority_revision)
       OR (OLD.inputs_read_at IS NOT NULL AND NEW.inputs_publication_run_id IS DISTINCT FROM OLD.inputs_publication_run_id)
       OR (OLD.lease_token IS NOT NULL AND NEW.lease_token IS DISTINCT FROM OLD.lease_token) THEN
      RAISE EXCEPTION 'validation run input binding is immutable' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT v_trusted AND (NEW.inputs_read_at IS DISTINCT FROM OLD.inputs_read_at
        OR NEW.inputs_authority_revision IS DISTINCT FROM OLD.inputs_authority_revision
        OR NEW.inputs_publication_run_id IS DISTINCT FROM OLD.inputs_publication_run_id
        OR NEW.lease_token IS DISTINCT FROM OLD.lease_token
        OR NEW.lease_expires_at IS DISTINCT FROM OLD.lease_expires_at) THEN
      RAISE EXCEPTION 'validation run input binding is database-owned' USING ERRCODE = 'insufficient_privilege',
        DETAIL = 'bind it with public.mark_validation_inputs_read';
    END IF;
    IF NOT v_trusted AND (NEW.project_id IS DISTINCT FROM OLD.project_id
        OR NEW.inputs_snapshot_hash IS DISTINCT FROM OLD.inputs_snapshot_hash) THEN
      RAISE EXCEPTION 'validation run identity is database-owned' USING ERRCODE = 'insufficient_privilege',
        DETAIL = 'project_id and inputs_snapshot_hash are fixed when the run is created';
    END IF;
    -- Terminal outcome. lease_expired, inputs_changed and superseded are
    -- decided by the database (mark_validation_inputs_read,
    -- publish_validation_run); the server records only its own failure of a
    -- running run (worker_failed). A run with a recorded terminal reason is
    -- final: a stale worker cannot reopen or relabel a refused or retired run.
    -- Runs without a terminal reason (every run from before this migration)
    -- keep their previous behaviour.
    IF NOT v_trusted AND OLD.terminal_reason IS NOT NULL
       AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.terminal_reason IS DISTINCT FROM OLD.terminal_reason) THEN
      RAISE EXCEPTION 'validation run terminal outcome is final' USING ERRCODE = 'restrict_violation',
        DETAIL = 'its status and terminal reason were recorded when it ended';
    END IF;
    IF NOT v_trusted AND OLD.terminal_reason IS NULL AND NEW.terminal_reason IS NOT NULL
       AND (NEW.terminal_reason <> 'worker_failed' OR OLD.status <> 'running' OR NEW.status <> 'failed') THEN
      RAISE EXCEPTION 'validation run terminal reason is database-owned' USING ERRCODE = 'insufficient_privilege',
        DETAIL = 'the server records only worker_failed, when it fails its own running run';
    END IF;
  END IF;
  IF NEW.status = 'complete' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'complete') THEN
    IF NOT v_trusted THEN
      RAISE EXCEPTION 'validation run completion is database-owned' USING ERRCODE = 'insufficient_privilege',
        DETAIL = 'a run completes only through public.publish_validation_run';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.inputs_authority_revision IS NULL THEN
      RAISE EXCEPTION 'validation run cannot complete without a bound inputs authority revision'
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.project_validation_run_fence_binding() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER project_validation_runs_run_fence BEFORE INSERT OR UPDATE ON public.project_validation_runs
  FOR EACH ROW EXECUTE FUNCTION public.project_validation_run_fence_binding();

-- A completed run is final for every untrusted writer: no column but
-- updated_at changes.
CREATE FUNCTION public.project_validation_run_result_lock()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NOT public.authority_fence_trusted_writer(TG_RELID)
     AND (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
    RAISE EXCEPTION 'completed validation run is final' USING ERRCODE = 'restrict_violation',
      DETAIL = 'a completed run''s status, counts, rules, binding and timestamps are written once by its publication';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.project_validation_run_result_lock() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER project_validation_runs_result_lock BEFORE UPDATE ON public.project_validation_runs
  FOR EACH ROW WHEN (OLD.status = 'complete')
  EXECUTE FUNCTION public.project_validation_run_result_lock();

-- ── Binding a run's inputs ─────────────────────────────────────────────────
-- Called after the server creates the run and before it reads any input.
-- Under the project row lock (an input change in flight is waited for), it
-- retires the project's runs whose lease expired, then binds the run once:
-- database clock, current revision, latest publication, lease.
DROP FUNCTION public.mark_validation_inputs_read(uuid, uuid);
CREATE FUNCTION public.mark_validation_inputs_read(
  p_organization_id uuid,
  p_project_id uuid,
  p_run_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_project_org uuid;
  v_revision bigint;
  v_publication uuid;
  v_retired record;
  v_bound record;
  v_now timestamptz;
BEGIN
  SELECT organization_id, authority_input_revision INTO v_project_org, v_revision
    FROM public.projects WHERE id = p_project_id FOR NO KEY UPDATE;
  IF NOT FOUND OR v_project_org IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'validation_project_organization_mismatch' USING ERRCODE = '42501';
  END IF;
  v_now := clock_timestamp();

  -- Expiration handling: a running run whose owner's lease ended is retired.
  -- Its row, its request event and any refusal stay as recorded.
  FOR v_retired IN
    UPDATE public.project_validation_runs
       SET status = 'failed', completed_at = v_now, terminal_reason = 'lease_expired'
     WHERE project_id = p_project_id AND status = 'running'
       AND lease_expires_at IS NOT NULL AND lease_expires_at <= v_now
    RETURNING id, inputs_authority_revision, lease_expires_at, run_at
  LOOP
    INSERT INTO public.activity_events(
      organization_id, project_id, entity_type, entity_id, event_type, changed_by, old_value, new_value, created_at)
    VALUES (p_organization_id, p_project_id, 'project_validation_run', v_retired.id, 'status_changed', NULL,
      jsonb_build_object('status', 'running', 'lease_expires_at', v_retired.lease_expires_at, 'run_at', v_retired.run_at),
      jsonb_build_object('status', 'failed', 'terminal_reason', 'lease_expired', 'run_id', v_retired.id,
        'inputs_authority_revision', v_retired.inputs_authority_revision, 'retired_by_run_id', p_run_id),
      v_now);
  END LOOP;

  SELECT run_id INTO v_publication FROM public.project_validation_publications
   WHERE project_id = p_project_id AND outcome = 'published'
   ORDER BY decided_at DESC, run_id DESC LIMIT 1;

  UPDATE public.project_validation_runs SET
    inputs_read_at = v_now,
    inputs_authority_revision = v_revision,
    inputs_publication_run_id = v_publication,
    lease_token = pg_catalog.gen_random_uuid(),
    lease_expires_at = v_now + extraction_authority_private.validation_run_lease()
   WHERE id = p_run_id AND project_id = p_project_id AND status = 'running' AND inputs_read_at IS NULL
  RETURNING inputs_read_at, inputs_authority_revision, inputs_publication_run_id, lease_token, lease_expires_at
    INTO v_bound;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'validation_run_not_bindable' USING ERRCODE = '55000',
      DETAIL = 'only a running run of this project that has not bound its inputs';
  END IF;
  RETURN jsonb_build_object(
    'inputs_read_at', v_bound.inputs_read_at,
    'inputs_authority_revision', v_bound.inputs_authority_revision,
    'inputs_publication_run_id', v_bound.inputs_publication_run_id,
    'lease_token', v_bound.lease_token,
    'lease_expires_at', v_bound.lease_expires_at);
END;
$$;

-- ── The single publication boundary, extended ──────────────────────────────
-- Same contract as 20261210010000, with p_inputs_read_at replaced by the
-- run's lease token: the read mark, bound revision and read publication come
-- from the run row, never from the request.
DROP FUNCTION public.publish_validation_run(uuid, uuid, uuid, timestamptz, uuid, text[], text, jsonb, jsonb, jsonb, uuid[], uuid[], jsonb);
CREATE FUNCTION public.publish_validation_run(
  p_organization_id uuid,
  p_project_id uuid,
  p_run_id uuid,
  p_lease_token uuid,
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
  v_current_revision bigint;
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
     OR p_validation_status IS NULL OR p_rules_applied IS NULL THEN
    RAISE EXCEPTION 'validation_publication_input_invalid' USING ERRCODE = '22023';
  END IF;

  -- Lock order: project row (the lock every input revision bump takes), then
  -- run row. Publications and input changes for a project serialize here.
  SELECT organization_id, authority_input_revision INTO v_project_org, v_current_revision
    FROM public.projects WHERE id = p_project_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'validation_project_not_found' USING ERRCODE = '55000';
  END IF;
  IF v_project_org IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'validation_project_organization_mismatch' USING ERRCODE = '42501';
  END IF;
  SELECT id, status, triggered_by_user_id, inputs_read_at, inputs_authority_revision, inputs_publication_run_id,
         lease_token, lease_expires_at
    INTO v_run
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
    IF p_lease_token IS NULL OR v_run.lease_token IS DISTINCT FROM p_lease_token THEN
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
      'inputs_authority_revision', v_ledger.inputs_authority_revision,
      'current_authority_revision', v_ledger.decided_authority_revision,
      'findings', '[]'::jsonb, 'resolved', '[]'::jsonb, 'decided_at', v_ledger.decided_at);
  END IF;

  -- Ownership: only a run bound through mark_validation_inputs_read, only by
  -- the holder of its lease token. A caller without it records nothing.
  IF v_run.inputs_read_at IS NULL OR v_run.inputs_authority_revision IS NULL OR v_run.lease_token IS NULL THEN
    RAISE EXCEPTION 'validation_inputs_unfenced' USING ERRCODE = '55000',
      DETAIL = 'the run did not bind its inputs before reading them';
  END IF;
  IF p_lease_token IS NULL OR v_run.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'validation_run_lease_lost' USING ERRCODE = '55000';
  END IF;
  IF v_run.status <> 'running' THEN
    RAISE EXCEPTION 'validation_run_not_running' USING ERRCODE = '55000';
  END IF;

  -- Stale worker: the owner's lease ended. Nothing is published.
  IF v_run.lease_expires_at <= v_now THEN
    UPDATE public.project_validation_runs
       SET status = 'failed', completed_at = v_now, terminal_reason = 'lease_expired'
     WHERE id = p_run_id;
    INSERT INTO public.project_validation_publications(
      run_id, project_id, organization_id, outcome, inputs_read_at, decided_at, decided_by_user_id,
      inputs_authority_revision, decided_authority_revision, inputs_publication_run_id)
    VALUES (p_run_id, p_project_id, p_organization_id, 'refused_lease_expired', v_run.inputs_read_at, v_now,
      v_run.triggered_by_user_id, v_run.inputs_authority_revision, v_current_revision, v_run.inputs_publication_run_id);
    RETURN jsonb_build_object('status', 'refused_lease_expired', 'superseded_by_run_id', NULL,
      'inputs_authority_revision', v_run.inputs_authority_revision, 'current_authority_revision', v_current_revision,
      'findings', '[]'::jsonb, 'resolved', '[]'::jsonb, 'decided_at', v_now);
  END IF;

  -- Superseded: a published attempt read its inputs after this one did.
  SELECT run_id INTO v_newer_run FROM public.project_validation_publications
   WHERE project_id = p_project_id AND outcome = 'published' AND inputs_read_at > v_run.inputs_read_at
   ORDER BY inputs_read_at DESC LIMIT 1;
  IF v_newer_run IS NOT NULL THEN
    UPDATE public.project_validation_runs
       SET status = 'failed', completed_at = v_now, terminal_reason = 'superseded'
     WHERE id = p_run_id;
    INSERT INTO public.project_validation_publications(
      run_id, project_id, organization_id, outcome, inputs_read_at, decided_at, decided_by_user_id, superseded_by_run_id,
      inputs_authority_revision, decided_authority_revision, inputs_publication_run_id)
    VALUES (p_run_id, p_project_id, p_organization_id, 'refused_superseded', v_run.inputs_read_at, v_now,
      v_run.triggered_by_user_id, v_newer_run,
      v_run.inputs_authority_revision, v_current_revision, v_run.inputs_publication_run_id);
    RETURN jsonb_build_object('status', 'refused_superseded', 'superseded_by_run_id', v_newer_run,
      'findings', '[]'::jsonb, 'resolved', '[]'::jsonb, 'decided_at', v_now);
  END IF;

  SELECT run_id INTO v_latest_run FROM public.project_validation_publications
   WHERE project_id = p_project_id AND outcome = 'published'
   ORDER BY decided_at DESC, run_id DESC LIMIT 1;

  -- Input freshness: an input changed after the run bound its inputs (the
  -- revision moved), or another publication committed since (its summary is
  -- read back as an input). Nothing is published; the server re-executes.
  IF v_current_revision <> v_run.inputs_authority_revision
     OR v_latest_run IS DISTINCT FROM v_run.inputs_publication_run_id THEN
    UPDATE public.project_validation_runs
       SET status = 'failed', completed_at = v_now, terminal_reason = 'inputs_changed'
     WHERE id = p_run_id;
    INSERT INTO public.project_validation_publications(
      run_id, project_id, organization_id, outcome, inputs_read_at, decided_at, decided_by_user_id, superseded_by_run_id,
      inputs_authority_revision, decided_authority_revision, inputs_publication_run_id)
    VALUES (p_run_id, p_project_id, p_organization_id, 'refused_inputs_changed', v_run.inputs_read_at, v_now,
      v_run.triggered_by_user_id,
      CASE WHEN v_latest_run IS DISTINCT FROM v_run.inputs_publication_run_id THEN v_latest_run END,
      v_run.inputs_authority_revision, v_current_revision, v_run.inputs_publication_run_id);
    RETURN jsonb_build_object('status', 'refused_inputs_changed',
      'superseded_by_run_id', CASE WHEN v_latest_run IS DISTINCT FROM v_run.inputs_publication_run_id THEN v_latest_run END,
      'inputs_authority_revision', v_run.inputs_authority_revision, 'current_authority_revision', v_current_revision,
      'findings', '[]'::jsonb, 'resolved', '[]'::jsonb, 'decided_at', v_now);
  END IF;

  -- Stale read: another attempt published after this one read the findings.
  IF v_latest_run IS DISTINCT FROM p_read_publication_run_id THEN
    RAISE EXCEPTION 'validation_publication_read_stale' USING ERRCODE = '55000';
  END IF;

  -- An older publication's unfinished downstream synchronization is
  -- superseded: this publication's synchronization reconciles from scratch.
  UPDATE public.project_validation_publications
     SET downstream_status = 'superseded', downstream_updated_at = v_now
   WHERE project_id = p_project_id AND outcome = 'published' AND downstream_status IN ('pending', 'failed');

  -- The ledger row first: the change history below references it.
  INSERT INTO public.project_validation_publications(
    run_id, project_id, organization_id, outcome, inputs_read_at, decided_at, decided_by_user_id,
    downstream_status, downstream_updated_at,
    inputs_authority_revision, decided_authority_revision, inputs_publication_run_id)
  VALUES (p_run_id, p_project_id, p_organization_id, 'published', v_run.inputs_read_at, v_now,
    v_run.triggered_by_user_id, 'pending', v_now,
    v_run.inputs_authority_revision, v_current_revision, v_run.inputs_publication_run_id);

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
    completed_at = v_now,
    lease_expires_at = NULL
   WHERE id = p_run_id;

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
    'activity_event_count', v_activity_count, 'decided_at', v_now,
    'inputs_authority_revision', v_run.inputs_authority_revision);
END;
$$;

REVOKE ALL ON FUNCTION public.mark_validation_inputs_read(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.publish_validation_run(uuid, uuid, uuid, uuid, uuid, text[], text, jsonb, jsonb, jsonb, uuid[], uuid[], jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_validation_inputs_read(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.publish_validation_run(uuid, uuid, uuid, uuid, uuid, text[], text, jsonb, jsonb, jsonb, uuid[], uuid[], jsonb)
  TO service_role;

-- Report the rows this migration does not rewrite (see "Historical rows").
DO $$
DECLARE v_complete bigint; v_running bigint;
BEGIN
  SELECT count(*) FILTER (WHERE status = 'complete' AND inputs_authority_revision IS NULL),
         count(*) FILTER (WHERE status = 'running' AND lease_token IS NULL)
    INTO v_complete, v_running FROM public.project_validation_runs;
  RAISE NOTICE 'S1 fence: % complete run(s) left unbound as recorded; % running run(s) left unleased (cannot publish)',
    v_complete, v_running;
END $$;

RESET lock_timeout;
