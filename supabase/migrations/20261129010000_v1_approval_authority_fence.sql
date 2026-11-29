-- V1 R-3: atomic approval execution fence.
--
-- Invariant: an approval-authorized task write cannot commit against approval
-- evidence that a concurrent change to the project's validation inputs has
-- invalidated.
--
-- Mechanism (both sides of the race take the same row lock):
--  * public.projects.authority_input_revision is bumped, in the writer's own
--    transaction, by a statement-level trigger on every table the strict
--    validation inputs are read from (the inventory in
--    docs/audits/v1-a-d-2026-11-28/V1-R3-R10-AUTHORITY-CLOSURE.md). The bump
--    takes the project row lock until that transaction ends.
--  * A validation run records the revision it read before loading inputs
--    (project_validation_runs.inputs_authority_revision).
--  * public.write_approval_task_fenced locks the project row (FOR NO KEY UPDATE),
--    refuses with 55000 unless the current revision equals the run's, and only
--    then inserts or updates the approval task, in one transaction.
-- An input change that commits first is seen by the fence; one in flight
-- blocks the fence until it ends; one that starts after the fence waits for the
-- task write to commit and then bumps the revision for every later write.
--
-- Historical compatibility: existing complete runs are backfilled to revision
-- 0, the starting revision of every project. Changes made before this
-- migration are still caught by the inputs-hash check (S4).
SET lock_timeout = '10s';

ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS authority_input_revision bigint NOT NULL DEFAULT 0;

ALTER TABLE public.project_validation_runs
  ADD COLUMN IF NOT EXISTS inputs_authority_revision bigint;

UPDATE public.project_validation_runs
   SET inputs_authority_revision = 0
 WHERE status = 'complete' AND inputs_authority_revision IS NULL;

-- The fence revision a run's inputs were read at is written once.
CREATE OR REPLACE FUNCTION public.project_validation_run_revision_write_once()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.inputs_authority_revision IS NOT NULL
     AND NEW.inputs_authority_revision IS DISTINCT FROM OLD.inputs_authority_revision THEN
    RAISE EXCEPTION 'validation run inputs authority revision is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS project_validation_runs_revision_write_once ON public.project_validation_runs;
CREATE TRIGGER project_validation_runs_revision_write_once BEFORE UPDATE OF inputs_authority_revision
  ON public.project_validation_runs FOR EACH ROW EXECUTE FUNCTION public.project_validation_run_revision_write_once();

-- Bump the given projects (locks taken in id order to avoid deadlocks).
CREATE OR REPLACE FUNCTION public.bump_authority_input_revision(p_project_ids uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  FOR v_id IN SELECT DISTINCT x FROM unnest(p_project_ids) AS x WHERE x IS NOT NULL ORDER BY x LOOP
    UPDATE public.projects SET authority_input_revision = authority_input_revision + 1 WHERE id = v_id;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.bump_authority_input_revision(uuid[]) FROM PUBLIC, anon, authenticated;

-- Statement-level fence trigger. TG_ARGV[0] says how a row maps to a project:
--   project          the row's project_id
--   documents        documents.project_id (old and new, so a move bumps both)
--   document         documents.project_id via the row's document_id
--   source_document  documents.project_id via the row's source_document_id
--   generation       documents.project_id via source_output_generations(generation_id)
--   global           every project (instance-wide authority configuration)
CREATE OR REPLACE FUNCTION public.authority_input_fence_trigger()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_kind text := TG_ARGV[0];
  v_sources text[] := '{}';
  v_source text;
  v_sql text;
  v_ids uuid[] := '{}';
  v_part uuid[];
BEGIN
  IF TG_OP = 'TRUNCATE' OR v_kind = 'global' THEN
    PERFORM public.bump_authority_input_revision(ARRAY(SELECT id FROM public.projects));
    RETURN NULL;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN v_sources := array_append(v_sources, 'new_rows'); END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN v_sources := array_append(v_sources, 'old_rows'); END IF;
  FOREACH v_source IN ARRAY v_sources LOOP
    v_sql := CASE v_kind
      WHEN 'project' THEN format('SELECT array_agg(DISTINCT t.project_id) FROM %I t', v_source)
      WHEN 'documents' THEN format('SELECT array_agg(DISTINCT t.project_id) FROM %I t', v_source)
      WHEN 'document' THEN format('SELECT array_agg(DISTINCT d.project_id) FROM %I t JOIN public.documents d ON d.id = t.document_id', v_source)
      WHEN 'source_document' THEN format('SELECT array_agg(DISTINCT d.project_id) FROM %I t JOIN public.documents d ON d.id = t.source_document_id', v_source)
      WHEN 'generation' THEN format('SELECT array_agg(DISTINCT d.project_id) FROM %I t JOIN public.source_output_generations g ON g.id = t.generation_id JOIN public.documents d ON d.id = g.document_id', v_source)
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
REVOKE ALL ON FUNCTION public.authority_input_fence_trigger() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_table record;
BEGIN
  FOR v_table IN
    SELECT * FROM (VALUES
      ('public', 'documents', 'documents'),
      ('public', 'document_relationships', 'project'),
      ('public', 'contract_upload_guidance', 'project'),
      ('public', 'invoice_line_rate_links', 'project'),
      ('public', 'project_validation_rule_state', 'project'),
      ('public', 'spreadsheet_project_contributions', 'project'),
      ('public', 'spreadsheet_transaction_generations', 'project'),
      ('public', 'transaction_data_datasets', 'project'),
      ('public', 'transaction_data_rows', 'project'),
      ('public', 'document_extractions', 'document'),
      ('public', 'document_extraction_authority', 'document'),
      ('public', 'document_extraction_publications', 'document'),
      ('public', 'source_output_generations', 'document'),
      ('public', 'document_fact_overrides', 'document'),
      ('public', 'document_fact_reviews', 'document'),
      ('public', 'spreadsheet_source_authority', 'document'),
      ('public', 'extraction_source_artifacts', 'source_document'),
      ('public', 'human_fact_assertions', 'source_document'),
      ('public', 'source_output_generation_candidates', 'generation'),
      ('extraction_authority_private', 'a2_d1_revoked_generations', 'generation'),
      ('extraction_authority_private', 'canonical_authority_mode', 'global')
    ) AS t(schema_name, table_name, kind)
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS authority_input_fence_ins ON %I.%I', v_table.schema_name, v_table.table_name);
    EXECUTE format('DROP TRIGGER IF EXISTS authority_input_fence_upd ON %I.%I', v_table.schema_name, v_table.table_name);
    EXECUTE format('DROP TRIGGER IF EXISTS authority_input_fence_del ON %I.%I', v_table.schema_name, v_table.table_name);
    EXECUTE format('DROP TRIGGER IF EXISTS authority_input_fence_trunc ON %I.%I', v_table.schema_name, v_table.table_name);
    EXECUTE format('CREATE TRIGGER authority_input_fence_ins AFTER INSERT ON %I.%I REFERENCING NEW TABLE AS new_rows '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION public.authority_input_fence_trigger(%L)', v_table.schema_name, v_table.table_name, v_table.kind);
    EXECUTE format('CREATE TRIGGER authority_input_fence_upd AFTER UPDATE ON %I.%I REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION public.authority_input_fence_trigger(%L)', v_table.schema_name, v_table.table_name, v_table.kind);
    EXECUTE format('CREATE TRIGGER authority_input_fence_del AFTER DELETE ON %I.%I REFERENCING OLD TABLE AS old_rows '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION public.authority_input_fence_trigger(%L)', v_table.schema_name, v_table.table_name, v_table.kind);
    EXECUTE format('CREATE TRIGGER authority_input_fence_trunc AFTER TRUNCATE ON %I.%I '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION public.authority_input_fence_trigger(%L)', v_table.schema_name, v_table.table_name, v_table.kind);
  END LOOP;
END $$;

-- The validation phase is a validation input (the inputs hash includes it).
CREATE OR REPLACE FUNCTION public.authority_input_fence_project_phase()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.authority_input_revision := OLD.authority_input_revision + 1;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS authority_input_fence_phase ON public.projects;
CREATE TRIGGER authority_input_fence_phase BEFORE UPDATE OF validation_phase ON public.projects
  FOR EACH ROW WHEN (OLD.validation_phase IS DISTINCT FROM NEW.validation_phase)
  EXECUTE FUNCTION public.authority_input_fence_project_phase();

-- The one approval-authorized task writer. Service role only.
CREATE OR REPLACE FUNCTION public.write_approval_task_fenced(
  p_organization_id uuid,
  p_project_id uuid,
  p_expected_authority_revision bigint,
  p_task_type text,
  p_title text,
  p_description text,
  p_priority text,
  p_source_metadata jsonb
) RETURNS TABLE (task_id uuid, task_action text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_revision bigint;
  v_task uuid;
  v_now timestamptz := now();
BEGIN
  IF p_expected_authority_revision IS NULL THEN
    RAISE EXCEPTION 'approval_inputs_unfenced' USING ERRCODE = '55000';
  END IF;
  SELECT p.authority_input_revision INTO v_revision
    FROM public.projects p
   WHERE p.id = p_project_id AND p.organization_id = p_organization_id
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'approval_project_not_found' USING ERRCODE = '55000';
  END IF;
  IF v_revision <> p_expected_authority_revision THEN
    RAISE EXCEPTION 'approval_inputs_changed' USING ERRCODE = '55000',
      DETAIL = format('expected revision %s, current %s', p_expected_authority_revision, v_revision);
  END IF;

  SELECT t.id INTO v_task
    FROM public.workflow_tasks t
   WHERE t.organization_id = p_organization_id AND t.project_id = p_project_id
     AND t.task_type = p_task_type AND t.status IN ('open', 'in_progress', 'blocked')
   ORDER BY t.created_at, t.id
   LIMIT 1
   FOR UPDATE;

  IF v_task IS NOT NULL THEN
    UPDATE public.workflow_tasks
       SET title = p_title, description = p_description, priority = p_priority,
           source_metadata = p_source_metadata, updated_at = v_now
     WHERE id = v_task;
    RETURN QUERY SELECT v_task, 'updated'::text;
    RETURN;
  END IF;

  INSERT INTO public.workflow_tasks(organization_id, project_id, decision_id, document_id, task_type, title, description,
                                    status, priority, source, source_metadata, details, created_at, updated_at)
  VALUES (p_organization_id, p_project_id, NULL, NULL, p_task_type, p_title, p_description,
          'open', p_priority, 'approval_engine', p_source_metadata, '{}'::jsonb, v_now, v_now)
  RETURNING id INTO v_task;
  RETURN QUERY SELECT v_task, 'created'::text;
END $$;
REVOKE ALL ON FUNCTION public.write_approval_task_fenced(uuid, uuid, bigint, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.write_approval_task_fenced(uuid, uuid, bigint, text, text, text, text, jsonb) TO service_role;
