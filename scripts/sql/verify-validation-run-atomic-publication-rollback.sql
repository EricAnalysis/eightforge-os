-- Rollback and compatibility qualification for
-- 20261210010000_validation_run_atomic_publication. DISPOSABLE databases
-- only; runs the real rollback script inside one transaction and rolls back.
--
-- PR1 the previous application's write sequence works on the migrated database.
-- PR2 the rollback keeps every recorded outcome, history row and activity event.
-- PR3 the rollback removes the functions and authority triggers, clears
--     outstanding claims and keeps the widened event-type constraint.
-- PR4 member permissions return to exactly what the RLS policies define.
-- PR5 the previous application's write sequence works after rollback.
--
-- Since 20261211120000 (S1) the database is one migration ahead: rollbacks run
-- newest first, so S1's rollback runs first and these cases qualify the
-- 20261210010000 rollback from exactly the state it leaves. S1's own rollback
-- is qualified by verify-validation-authority-input-fence-rollback.sql.
\set ON_ERROR_STOP 1
BEGIN;
\ir rollback-20261211120000-validation-authority-input-fence.sql
CREATE TEMP TABLE pr_ids (k text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO pr_ids VALUES
  ('org', gen_random_uuid()), ('actor', gen_random_uuid()),
  ('project', gen_random_uuid()), ('legacy_before', gen_random_uuid()), ('legacy_after', gen_random_uuid()),
  ('run0', gen_random_uuid()), ('run1', gen_random_uuid()),
  ('f_old', gen_random_uuid()), ('f_gone', gen_random_uuid()), ('f_new', gen_random_uuid());
CREATE FUNCTION pg_temp.id(p_k text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM pr_ids WHERE k = p_k $$;

-- Hosted Supabase's default privileges grant every public table to anon,
-- authenticated and service_role at creation; this migration then revokes its
-- ledger tables. Model exactly that (the fresh replay creates no such grants).
DO $$
DECLARE v_table text;
BEGIN
  FOR v_table IN SELECT tablename FROM pg_tables WHERE schemaname = 'public'
      AND tablename NOT IN ('project_validation_publications', 'project_validation_publication_changes') LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO anon, authenticated, service_role', v_table);
  END LOOP;
END $$;

INSERT INTO public.organizations(id, name) VALUES (pg_temp.id('org'), 'rollback org');
INSERT INTO public.projects(id, organization_id, name) VALUES
  (pg_temp.id('project'), pg_temp.id('org'), 'published project'),
  (pg_temp.id('legacy_before'), pg_temp.id('org'), 'legacy project before rollback'),
  (pg_temp.id('legacy_after'), pg_temp.id('org'), 'legacy project after rollback');
INSERT INTO auth.users(id) VALUES (pg_temp.id('actor'));
INSERT INTO public.user_profiles(id, organization_id, role) VALUES (pg_temp.id('actor'), pg_temp.id('org'), 'member');

INSERT INTO public.project_validation_runs(id, project_id, triggered_by, rule_version, status, completed_at) VALUES
  (pg_temp.id('run0'), pg_temp.id('project'), 'manual', '1.0.0', 'complete', clock_timestamp() - interval '1 hour');
INSERT INTO public.project_validation_findings(id, run_id, project_id, rule_id, check_key, category, severity, status, subject_type, subject_id) VALUES
  (pg_temp.id('f_old'), pg_temp.id('run0'), pg_temp.id('project'), 'FINANCIAL_NTE_EXCEEDED', 'FINANCIAL_NTE_EXCEEDED:p', 'financial_integrity', 'critical', 'open', 'project', 'p'),
  (pg_temp.id('f_gone'), pg_temp.id('run0'), pg_temp.id('project'), 'FINANCIAL_UNIT_TYPE_MISMATCH', 'FINANCIAL_UNIT_TYPE_MISMATCH:l1', 'financial_integrity', 'warning', 'open', 'invoice_line', 'l1');
INSERT INTO public.project_validation_evidence(finding_id, evidence_type, note) VALUES (pg_temp.id('f_old'), 'fact', 'replaced evidence');
INSERT INTO public.project_validation_runs(id, project_id, triggered_by, triggered_by_user_id, rule_version, status) VALUES
  (pg_temp.id('run1'), pg_temp.id('project'), 'manual', pg_temp.id('actor'), '1.0.0', 'running');

-- A publication through the function: carries f_old (evidence replaced),
-- creates f_new, resolves f_gone, with its activity.
CREATE FUNCTION pg_temp.item(p_ordinal integer, p_id uuid, p_rule text, p_subject text, p_existing uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('ordinal', p_ordinal, 'id', p_id, 'existing_finding_id', p_existing,
    'rule_id', p_rule, 'check_key', p_rule || ':' || p_subject, 'category', 'financial_integrity', 'severity', 'critical',
    'status', 'open', 'subject_type', 'project', 'subject_id', p_subject, 'actual', 'new',
    'decision_eligible', false, 'action_eligible', false,
    'evidence', '[{"evidence_type":"fact","note":"published evidence"}]'::jsonb) $$;
CREATE FUNCTION pg_temp.event(p_type text, p_entity_type text, p_entity uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('entity_type', p_entity_type, 'entity_id', p_entity, 'event_type', p_type,
    'old_value', NULL, 'new_value', jsonb_build_object('status', 'x')) $$;

DO $$
DECLARE v jsonb;
BEGIN
  v := public.publish_validation_run(pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('run1'),
    clock_timestamp() - interval '1 minute', NULL, ARRAY['financial_integrity'], 'BLOCKED', '{"marker":"run1"}'::jsonb,
    '{"findings_count":2,"critical_count":2,"warning_count":0,"info_count":0}'::jsonb,
    jsonb_build_array(
      pg_temp.item(0, pg_temp.id('f_old'), 'FINANCIAL_NTE_EXCEEDED', 'p', pg_temp.id('f_old')),
      pg_temp.item(1, pg_temp.id('f_new'), 'FINANCIAL_INVOICE_TOTAL_RECONCILES_TO_LINE_ITEMS', 'i1', NULL)),
    ARRAY[pg_temp.id('f_gone')], ARRAY[]::uuid[],
    jsonb_build_array(
      pg_temp.event('validation_run_completed', 'project_validation_run', pg_temp.id('run1')),
      pg_temp.event('validation_finding_changed', 'project_validation_finding', pg_temp.id('f_old')),
      pg_temp.event('validation_finding_generated', 'project_validation_finding', pg_temp.id('f_new')),
      pg_temp.event('validation_finding_resolved', 'project_validation_finding', pg_temp.id('f_gone'))));
  IF v->>'status' <> 'published' OR (v->>'activity_event_count')::int <> 4 THEN RAISE EXCEPTION 'setup publication %', v; END IF;
  -- A synchronization still holds its claim when the application is reverted.
  IF (public.claim_validation_downstream(pg_temp.id('run1'), 'request', 900))->>'status' <> 'claimed' THEN
    RAISE EXCEPTION 'setup claim'; END IF;
END $$;

-- The previous application's persist sequence (main's persistValidationRun):
-- every write is a direct service_role table write.
CREATE FUNCTION pg_temp.legacy_sequence(p_project uuid) RETURNS text[] LANGUAGE sql AS $$
  WITH v AS (SELECT gen_random_uuid() AS run, gen_random_uuid() AS finding)
  SELECT ARRAY[
    format('INSERT INTO public.project_validation_runs(id, project_id, triggered_by, triggered_by_user_id, rule_version, status) VALUES (%L, %L, %L, %L, %L, %L)',
      v.run, p_project, 'manual', pg_temp.id('actor'), '1.0.0', 'running'),
    format('INSERT INTO public.project_validation_findings(id, run_id, project_id, rule_id, check_key, category, severity, status, subject_type, subject_id) VALUES (%L, %L, %L, %L, %L, %L, %L, %L, %L, %L)',
      v.finding, v.run, p_project, 'FINANCIAL_NTE_EXCEEDED', 'FINANCIAL_NTE_EXCEEDED:legacy', 'financial_integrity', 'critical', 'open', 'project', 'legacy'),
    format('INSERT INTO public.project_validation_evidence(finding_id, evidence_type, note) VALUES (%L, %L, %L)', v.finding, 'fact', 'legacy evidence'),
    format('DELETE FROM public.project_validation_evidence WHERE finding_id = %L', v.finding),
    format('INSERT INTO public.project_validation_evidence(finding_id, evidence_type, note) VALUES (%L, %L, %L)', v.finding, 'fact', 'legacy evidence 2'),
    format('UPDATE public.project_validation_findings SET status = %L, resolved_at = clock_timestamp() WHERE id = %L', 'resolved', v.finding),
    format('UPDATE public.projects SET validation_status = %L, validation_summary_json = %L WHERE id = %L', 'VALIDATED', '{"legacy":true}', p_project),
    format('UPDATE public.project_validation_runs SET status = %L, completed_at = clock_timestamp() WHERE id = %L', 'complete', v.run),
    format('INSERT INTO public.activity_events(organization_id, project_id, entity_type, entity_id, event_type, changed_by, new_value) VALUES (%L, %L, %L, %L, %L, NULL, %L)',
      pg_temp.id('org'), p_project, 'project_validation_finding', v.finding, 'validation_finding_resolved', '{"status":"resolved"}')]
  FROM v $$;

CREATE FUNCTION pg_temp.legacy_check(p_project uuid, p_case text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT validation_summary_json->>'legacy' FROM public.projects WHERE id = p_project) IS DISTINCT FROM 'true'
     OR (SELECT count(*) FROM public.project_validation_runs WHERE project_id = p_project AND status = 'complete') <> 1
     OR (SELECT count(*) FROM public.project_validation_findings WHERE project_id = p_project AND status = 'resolved') <> 1
     OR (SELECT count(*) FROM public.activity_events WHERE project_id = p_project AND event_type = 'validation_finding_resolved') <> 1 THEN
    RAISE EXCEPTION '% legacy sequence did not apply', p_case;
  END IF;
END $$;

-- PR1 old application on the migrated database.
DO $$
DECLARE v_sql text; v_sequence text[] := pg_temp.legacy_sequence(pg_temp.id('legacy_before'));
BEGIN
  SET LOCAL ROLE service_role;
  FOREACH v_sql IN ARRAY v_sequence LOOP EXECUTE v_sql; END LOOP;
  RESET ROLE;
  PERFORM pg_temp.legacy_check(pg_temp.id('legacy_before'), 'PR1');
  RAISE NOTICE 'PR1 PASS previous application writes work on the migrated database';
END $$;

CREATE TEMP TABLE pr_snap AS SELECT
  (SELECT jsonb_agg(to_jsonb(l) - 'downstream_claim_token' - 'downstream_claimed_until' - 'downstream_claimed_by' ORDER BY l.run_id)
     FROM public.project_validation_publications l) AS ledger,
  (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.run_id, c.finding_id) FROM public.project_validation_publication_changes c) AS changes,
  (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM public.activity_events a WHERE a.organization_id = pg_temp.id('org')) AS activity;
DO $$
BEGIN
  IF (SELECT jsonb_array_length(ledger) FROM pr_snap) < 1 OR (SELECT jsonb_array_length(changes) FROM pr_snap) <> 3
     OR (SELECT jsonb_array_length(activity) FROM pr_snap) <> 5 THEN
    RAISE EXCEPTION 'snapshot shape %', (SELECT to_jsonb(s) FROM pr_snap s); END IF;
END $$;

\ir rollback-20261210010000-validation-run-atomic-publication.sql

-- PR2 recorded publication history retained, unchanged.
DO $$
BEGIN
  IF (SELECT jsonb_agg(to_jsonb(l) - 'downstream_claim_token' - 'downstream_claimed_until' - 'downstream_claimed_by' ORDER BY l.run_id)
        FROM public.project_validation_publications l) IS DISTINCT FROM (SELECT ledger FROM pr_snap) THEN
    RAISE EXCEPTION 'PR2 publication outcomes changed'; END IF;
  IF (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.run_id, c.finding_id) FROM public.project_validation_publication_changes c)
       IS DISTINCT FROM (SELECT changes FROM pr_snap) THEN
    RAISE EXCEPTION 'PR2 change history changed'; END IF;
  IF (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM public.activity_events a WHERE a.organization_id = pg_temp.id('org'))
       IS DISTINCT FROM (SELECT activity FROM pr_snap) THEN
    RAISE EXCEPTION 'PR2 activity changed'; END IF;
  IF (SELECT replaced_evidence->0->>'note' FROM public.project_validation_publication_changes
       WHERE run_id = pg_temp.id('run1') AND finding_id = pg_temp.id('f_old')) <> 'replaced evidence' THEN
    RAISE EXCEPTION 'PR2 evidence replacement history lost'; END IF;
  RAISE NOTICE 'PR2 PASS rollback retains publication outcomes, change and evidence history, and activity';
END $$;

-- PR3 what the rollback removes.
DO $$
BEGIN
  IF to_regprocedure('public.publish_validation_run(uuid,uuid,uuid,timestamptz,uuid,text[],text,jsonb,jsonb,jsonb,uuid[],uuid[],jsonb)') IS NOT NULL
     OR to_regprocedure('public.claim_validation_downstream(uuid,text,integer)') IS NOT NULL
     OR to_regprocedure('public.check_validation_downstream_claim(uuid,uuid)') IS NOT NULL
     OR to_regprocedure('public.record_validation_downstream_outcome(uuid,uuid,text,text)') IS NOT NULL
     OR to_regprocedure('public.mark_validation_inputs_read(uuid,uuid)') IS NOT NULL
     OR to_regprocedure('public.enforce_validation_publication_authority()') IS NOT NULL THEN
    RAISE EXCEPTION 'PR3 a function survived'; END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname LIKE '%validation_publication_authority' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'PR3 an authority trigger survived'; END IF;
  IF EXISTS (SELECT 1 FROM public.project_validation_publications WHERE downstream_claim_token IS NOT NULL) THEN
    RAISE EXCEPTION 'PR3 outstanding claim survived'; END IF;
  IF (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'activity_events_event_type_check') NOT LIKE '%validation_finding_changed%' THEN
    RAISE EXCEPTION 'PR3 event-type constraint narrowed'; END IF;
  RAISE NOTICE 'PR3 PASS functions and authority triggers removed; claims cleared; event types kept';
END $$;

-- PR4 member writes are governed by the RLS policies alone again.
DO $$
DECLARE v_project uuid := pg_temp.id('project'); v_run uuid := pg_temp.id('run0'); v_actor uuid := pg_temp.id('actor');
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v_actor::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_actor, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  UPDATE public.project_validation_runs SET rule_version = rule_version WHERE id = v_run;
  IF NOT FOUND THEN RAISE EXCEPTION 'PR4 member run update not restored'; END IF;
  UPDATE public.projects SET validation_status = validation_status WHERE id = v_project;
  IF NOT FOUND THEN RAISE EXCEPTION 'PR4 member project update not restored'; END IF;
  RESET ROLE;
  RAISE NOTICE 'PR4 PASS member permissions restored to the RLS policies';
END $$;

-- PR5 old application after rollback.
DO $$
DECLARE v_sql text; v_sequence text[] := pg_temp.legacy_sequence(pg_temp.id('legacy_after'));
BEGIN
  SET LOCAL ROLE service_role;
  FOREACH v_sql IN ARRAY v_sequence LOOP EXECUTE v_sql; END LOOP;
  RESET ROLE;
  PERFORM pg_temp.legacy_check(pg_temp.id('legacy_after'), 'PR5');
  RAISE NOTICE 'PR5 PASS previous application writes work after rollback';
END $$;

ROLLBACK;
