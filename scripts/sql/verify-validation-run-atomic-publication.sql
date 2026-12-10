-- Main-adapted atomic Validator publication
-- (20261210010000_validation_run_atomic_publication). DISPOSABLE databases
-- only; rolls back. Each case asserts persisted state, not only return values.
-- Two-session concurrency is qualified separately by
-- scripts/verify-validation-publication-concurrency.ts.
\set ON_ERROR_STOP 1
BEGIN;
CREATE TEMP TABLE pb_ids (k text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO pb_ids VALUES
  ('org', gen_random_uuid()), ('org2', gen_random_uuid()), ('project', gen_random_uuid()),
  ('actor', gen_random_uuid()), ('outsider', gen_random_uuid()), ('person', gen_random_uuid()),
  ('doc', gen_random_uuid()),
  ('run1', gen_random_uuid()), ('run2', gen_random_uuid()), ('run3', gen_random_uuid()),
  ('run4', gen_random_uuid()), ('run5', gen_random_uuid()), ('run6', gen_random_uuid()),
  ('f_carry', gen_random_uuid()), ('f_gone', gen_random_uuid()), ('f_held', gen_random_uuid()),
  ('f_person', gen_random_uuid()), ('f_new', gen_random_uuid()), ('f_new2', gen_random_uuid()),
  ('decision_held', gen_random_uuid()), ('item_held', gen_random_uuid());
CREATE FUNCTION pg_temp.id(p_k text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM pb_ids WHERE k = p_k $$;
CREATE TEMP TABLE pb_times (k text PRIMARY KEY, t timestamptz NOT NULL);
INSERT INTO pb_times VALUES ('t1', clock_timestamp() - interval '50 minutes'), ('t2', clock_timestamp() - interval '40 minutes'),
  ('t_old', clock_timestamp() - interval '45 minutes'), ('t3', clock_timestamp() - interval '30 minutes');
CREATE FUNCTION pg_temp.t(p_k text) RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT t FROM pb_times WHERE k = p_k $$;

INSERT INTO public.organizations(id, name) VALUES (pg_temp.id('org'), 'publication org'), (pg_temp.id('org2'), 'other tenant');
INSERT INTO public.projects(id, organization_id, name) VALUES (pg_temp.id('project'), pg_temp.id('org'), 'publication project');
INSERT INTO auth.users(id) VALUES (pg_temp.id('actor')), (pg_temp.id('outsider')), (pg_temp.id('person'));
INSERT INTO public.user_profiles(id, organization_id, role) VALUES
  (pg_temp.id('actor'), pg_temp.id('org'), 'member'),
  (pg_temp.id('outsider'), pg_temp.id('org2'), 'member'),
  (pg_temp.id('person'), pg_temp.id('org'), 'member');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type) VALUES
  (pg_temp.id('doc'), pg_temp.id('org'), pg_temp.id('project'), 'invoice', 'pb/doc', 'invoice');

-- Prior published state (written the way main wrote it before this migration).
INSERT INTO public.project_validation_runs(id, project_id, triggered_by, rule_version, status, completed_at) VALUES
  (pg_temp.id('run1'), pg_temp.id('project'), 'manual', '1.0.0', 'complete', clock_timestamp() - interval '1 hour');
INSERT INTO public.project_validation_findings(id, run_id, project_id, rule_id, check_key, category, severity, status,
  subject_type, subject_id, actual, linked_decision_id, linked_action_id) VALUES
  (pg_temp.id('f_carry'), pg_temp.id('run1'), pg_temp.id('project'), 'FINANCIAL_NTE_EXCEEDED', 'FINANCIAL_NTE_EXCEEDED:p', 'financial_integrity', 'critical', 'open', 'project', 'p', 'old', NULL, NULL),
  (pg_temp.id('f_gone'), pg_temp.id('run1'), pg_temp.id('project'), 'FINANCIAL_UNIT_TYPE_MISMATCH', 'FINANCIAL_UNIT_TYPE_MISMATCH:l1', 'financial_integrity', 'warning', 'open', 'invoice_line', 'l1', NULL, NULL, NULL),
  (pg_temp.id('f_held'), pg_temp.id('run1'), pg_temp.id('project'), 'TICKET_ORPHANED_LOAD', 'TICKET_ORPHANED_LOAD:t1', 'ticket_integrity', 'warning', 'open', 'ticket', 't1', NULL, NULL, NULL),
  (pg_temp.id('f_person'), pg_temp.id('run1'), pg_temp.id('project'), 'FINANCIAL_RATE_CODE_MISSING', 'FINANCIAL_RATE_CODE_MISSING:l2', 'financial_integrity', 'warning', 'open', 'invoice_line', 'l2', NULL, NULL, NULL);
INSERT INTO public.project_validation_evidence(finding_id, evidence_type, note) VALUES
  (pg_temp.id('f_carry'), 'fact', 'old carry evidence'),
  (pg_temp.id('f_person'), 'fact', 'person-supported evidence');
UPDATE public.projects SET validation_status = 'BLOCKED', validation_summary_json = '{"marker":"prior"}' WHERE id = pg_temp.id('project');
CREATE TEMP TABLE pb_held AS SELECT to_jsonb(f) AS row FROM public.project_validation_findings f WHERE f.id = pg_temp.id('f_held');

CREATE FUNCTION pg_temp.new_run(p_k text, p_actor text DEFAULT 'actor') RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.project_validation_runs(id, project_id, triggered_by, triggered_by_user_id, rule_version, status)
  VALUES (pg_temp.id(p_k), pg_temp.id('project'), 'manual', pg_temp.id(p_actor), '1.0.0', 'running') $$;

CREATE FUNCTION pg_temp.item(p_ordinal integer, p_id uuid, p_rule text, p_subject text, p_existing uuid,
  p_severity text DEFAULT 'critical', p_evidence jsonb DEFAULT '[]'::jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('ordinal', p_ordinal, 'id', p_id, 'existing_finding_id', p_existing,
    'rule_id', p_rule, 'check_key', p_rule || ':' || p_subject, 'category', 'financial_integrity', 'severity', p_severity,
    'status', 'open', 'subject_type', 'invoice_line', 'subject_id', p_subject, 'actual', 'new',
    'decision_eligible', false, 'action_eligible', false, 'evidence', p_evidence) $$;

CREATE FUNCTION pg_temp.publish(p_run text, p_read_at timestamptz, p_read_pub uuid, p_findings jsonb,
  p_resolve uuid[], p_org text DEFAULT 'org', p_status text DEFAULT 'BLOCKED') RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.publish_validation_run(pg_temp.id(p_org), pg_temp.id('project'), pg_temp.id(p_run), p_read_at, p_read_pub,
    ARRAY['financial_integrity','ticket_integrity:failed'], p_status, jsonb_build_object('marker', p_run),
    '{"findings_count":2,"critical_count":1,"warning_count":1,"info_count":0}'::jsonb, p_findings, p_resolve) $$;

CREATE FUNCTION pg_temp.state() RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'findings', (SELECT jsonb_agg(to_jsonb(f) - 'updated_at' ORDER BY f.id) FROM public.project_validation_findings f WHERE f.project_id = pg_temp.id('project')),
    'evidence', (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.project_validation_evidence e
                  JOIN public.project_validation_findings f ON f.id = e.finding_id WHERE f.project_id = pg_temp.id('project')),
    'project', (SELECT jsonb_build_object('s', validation_status, 'j', validation_summary_json) FROM public.projects WHERE id = pg_temp.id('project')),
    'ledger', (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.run_id) FROM public.project_validation_publications l WHERE l.project_id = pg_temp.id('project'))) $$;

CREATE TEMP TABLE pb_snap (k text PRIMARY KEY, snap jsonb);

-- PB1 cross-organization refusal at every boundary; nothing applied.
DO $$
BEGIN
  PERFORM pg_temp.new_run('run2');
  INSERT INTO pb_snap VALUES ('before', pg_temp.state());
  BEGIN
    PERFORM pg_temp.publish('run2', pg_temp.t('t1'), NULL, '[]'::jsonb, ARRAY[]::uuid[], 'org2');
    RAISE EXCEPTION 'PB1 other-organization publish accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.mark_validation_inputs_read(pg_temp.id('org2'), pg_temp.id('project'));
    RAISE EXCEPTION 'PB1 other-organization mark accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- A run triggered by a member of another organization cannot publish here.
  PERFORM pg_temp.new_run('run6', 'outsider');
  BEGIN
    PERFORM pg_temp.publish('run6', pg_temp.t('t1'), NULL, '[]'::jsonb, ARRAY[]::uuid[]);
    RAISE EXCEPTION 'PB1 outsider run accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF pg_temp.state() <> (SELECT snap FROM pb_snap WHERE k = 'before') THEN RAISE EXCEPTION 'PB1 state changed'; END IF;
  IF (SELECT public.mark_validation_inputs_read(pg_temp.id('org'), pg_temp.id('project'))) > clock_timestamp() THEN
    RAISE EXCEPTION 'PB1 clock ahead';
  END IF;
  RAISE NOTICE 'PB1 PASS cross-organization refusal';
END $$;

-- PB2 failure injected part way: carried, new and resolved writes all roll back.
DO $$
BEGIN
  BEGIN
    PERFORM pg_temp.publish('run2', pg_temp.t('t1'), NULL, jsonb_build_array(
      pg_temp.item(0, pg_temp.id('f_carry'), 'FINANCIAL_NTE_EXCEEDED', 'p', pg_temp.id('f_carry'), 'warning',
        '[{"evidence_type":"fact","note":"new carry evidence"}]'::jsonb),
      pg_temp.item(1, pg_temp.id('f_new'), 'FINANCIAL_INVOICE_TOTAL_RECONCILES_TO_LINE_ITEMS', 'i1', NULL),
      -- Last item cites a document that does not exist: FK violation after the other writes.
      pg_temp.item(2, pg_temp.id('f_new2'), 'FINANCIAL_INVOICE_SERVICE_PERIOD_MISSING', 'i2', NULL, 'warning',
        jsonb_build_array(jsonb_build_object('evidence_type', 'document', 'source_document_id', gen_random_uuid())))),
      ARRAY[pg_temp.id('f_gone')]);
    RAISE EXCEPTION 'PB2 expected failure';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  IF pg_temp.state() <> (SELECT snap FROM pb_snap WHERE k = 'before') THEN RAISE EXCEPTION 'PB2 partial publication survived'; END IF;
  IF (SELECT status FROM public.project_validation_runs WHERE id = pg_temp.id('run2')) <> 'running' THEN RAISE EXCEPTION 'PB2 run changed'; END IF;
  RAISE NOTICE 'PB2 PASS failure mid-publication rolls back findings, evidence, resolution, state and run';
END $$;

-- PB3 stale read: a carried finding resolved by a person meanwhile; nothing applied.
DO $$
BEGIN
  UPDATE public.project_validation_findings SET status = 'resolved', resolved_by_user_id = pg_temp.id('person'),
    resolved_at = clock_timestamp() WHERE id = pg_temp.id('f_person');
  INSERT INTO pb_snap VALUES ('person', pg_temp.state());
  BEGIN
    PERFORM pg_temp.publish('run2', pg_temp.t('t1'), NULL, jsonb_build_array(
      pg_temp.item(0, pg_temp.id('f_person'), 'FINANCIAL_RATE_CODE_MISSING', 'l2', pg_temp.id('f_person'))), ARRAY[]::uuid[]);
    RAISE EXCEPTION 'PB3 carried a person-resolved finding';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM <> 'validation_publication_read_stale' THEN RAISE; END IF;
  END;
  -- Another open finding appeared for a check key the attempt thought was new.
  BEGIN
    PERFORM pg_temp.publish('run2', pg_temp.t('t1'), NULL, jsonb_build_array(
      pg_temp.item(0, pg_temp.id('f_new'), 'FINANCIAL_NTE_EXCEEDED', 'p', NULL)), ARRAY[]::uuid[]);
    RAISE EXCEPTION 'PB3 duplicate open finding accepted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  -- A stale publication read (claims a prior publication that is not the latest).
  BEGIN
    PERFORM pg_temp.publish('run2', pg_temp.t('t1'), pg_temp.id('run1'), '[]'::jsonb, ARRAY[]::uuid[]);
    RAISE EXCEPTION 'PB3 wrong read publication accepted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  IF pg_temp.state() <> (SELECT snap FROM pb_snap WHERE k = 'person') THEN RAISE EXCEPTION 'PB3 state changed'; END IF;
  RAISE NOTICE 'PB3 PASS stale reads refused; a person resolution is never carried';
END $$;

-- PB4 successful publication with partial coverage: carried evidence replaced,
-- new finding inserted, only listed ids resolved, held and person-resolved untouched.
DO $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.publish('run2', pg_temp.t('t1'), NULL, jsonb_build_array(
    pg_temp.item(0, pg_temp.id('f_carry'), 'FINANCIAL_NTE_EXCEEDED', 'p', pg_temp.id('f_carry'), 'warning',
      '[{"evidence_type":"fact","note":"new carry evidence"}]'::jsonb),
    pg_temp.item(1, pg_temp.id('f_new'), 'FINANCIAL_INVOICE_TOTAL_RECONCILES_TO_LINE_ITEMS', 'i1', NULL, 'critical',
      jsonb_build_array(jsonb_build_object('evidence_type', 'document', 'source_document_id', pg_temp.id('doc'), 'source_page', '3')))),
    -- The server lists f_gone (its producer ran) and, defensively, the person-resolved one.
    ARRAY[pg_temp.id('f_gone'), pg_temp.id('f_person')]);
  IF v->>'status' <> 'published' THEN RAISE EXCEPTION 'PB4 status %', v; END IF;
  IF (v->'resolved') <> to_jsonb(ARRAY[pg_temp.id('f_gone')]) THEN RAISE EXCEPTION 'PB4 resolved %', v->'resolved'; END IF;
  IF (SELECT severity || run_id::text FROM public.project_validation_findings WHERE id = pg_temp.id('f_carry'))
     <> 'warning' || pg_temp.id('run2')::text THEN RAISE EXCEPTION 'PB4 carry not updated'; END IF;
  IF (SELECT array_agg(note) FROM public.project_validation_evidence WHERE finding_id = pg_temp.id('f_carry'))
     <> ARRAY['new carry evidence'] THEN RAISE EXCEPTION 'PB4 carried evidence not replaced'; END IF;
  IF (SELECT source_page FROM public.project_validation_evidence WHERE finding_id = pg_temp.id('f_new')) <> 3 THEN
    RAISE EXCEPTION 'PB4 new evidence'; END IF;
  IF (SELECT status || coalesce(resolved_by_user_id::text, 'none') FROM public.project_validation_findings WHERE id = pg_temp.id('f_gone'))
     <> 'resolvednone' THEN RAISE EXCEPTION 'PB4 system resolution recorded a person'; END IF;
  -- Held (producer failed: not listed) is untouched, links and all; the
  -- server's downstream sync preserves its decision and execution item.
  IF (SELECT to_jsonb(f) FROM public.project_validation_findings f WHERE f.id = pg_temp.id('f_held'))
     <> (SELECT row FROM pb_held) THEN RAISE EXCEPTION 'PB4 held finding changed'; END IF;
  -- The person's resolution and its evidence are intact.
  IF (SELECT resolved_by_user_id FROM public.project_validation_findings WHERE id = pg_temp.id('f_person')) <> pg_temp.id('person')
     OR NOT EXISTS (SELECT 1 FROM public.project_validation_evidence WHERE finding_id = pg_temp.id('f_person') AND note = 'person-supported evidence') THEN
    RAISE EXCEPTION 'PB4 person resolution or evidence changed';
  END IF;
  IF (SELECT validation_summary_json->>'marker' FROM public.projects WHERE id = pg_temp.id('project')) <> 'run2' THEN
    RAISE EXCEPTION 'PB4 project state not published'; END IF;
  IF (SELECT status || findings_count || array_to_string(rules_applied, ',') FROM public.project_validation_runs WHERE id = pg_temp.id('run2'))
     <> 'complete2financial_integrity,ticket_integrity:failed' THEN RAISE EXCEPTION 'PB4 run not completed'; END IF;
  IF (SELECT outcome || downstream_status FROM public.project_validation_publications WHERE run_id = pg_temp.id('run2')) <> 'publishedpending' THEN
    RAISE EXCEPTION 'PB4 ledger'; END IF;
  INSERT INTO pb_snap VALUES ('published', pg_temp.state());
  RAISE NOTICE 'PB4 PASS atomic publication; partial coverage resolves only listed ids; held and human-resolved preserved';
END $$;

-- PB5 exact replay applies nothing again; a different attempt claiming the run is refused.
DO $$
DECLARE v jsonb;
BEGIN
  v := pg_temp.publish('run2', pg_temp.t('t1'), NULL, jsonb_build_array(
    pg_temp.item(0, pg_temp.id('f_carry'), 'FINANCIAL_NTE_EXCEEDED', 'p', pg_temp.id('f_carry'))), ARRAY[pg_temp.id('f_held')]);
  IF v->>'status' <> 'already_published' OR jsonb_array_length(v->'findings') <> 2 THEN RAISE EXCEPTION 'PB5 replay %', v; END IF;
  IF pg_temp.state() <> (SELECT snap FROM pb_snap WHERE k = 'published') THEN RAISE EXCEPTION 'PB5 replay changed state'; END IF;
  BEGIN
    PERFORM pg_temp.publish('run2', pg_temp.t('t2'), NULL, '[]'::jsonb, ARRAY[]::uuid[]);
    RAISE EXCEPTION 'PB5 conflicting replay accepted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM <> 'validation_run_publication_conflict' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'PB5 PASS exact replay idempotent; conflicting replay refused';
END $$;

-- PB6 a newer attempt publishes; an older one is refused as superseded and changes nothing.
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.new_run('run3');
  PERFORM pg_temp.new_run('run4');
  v := pg_temp.publish('run3', pg_temp.t('t2'), pg_temp.id('run2'), jsonb_build_array(
    pg_temp.item(0, pg_temp.id('f_carry'), 'FINANCIAL_NTE_EXCEEDED', 'p', pg_temp.id('f_carry'))), ARRAY[pg_temp.id('f_new')], 'org', 'VALIDATED');
  IF v->>'status' <> 'published' THEN RAISE EXCEPTION 'PB6 newer %', v; END IF;
  INSERT INTO pb_snap VALUES ('newer', pg_temp.state() - 'ledger');
  v := pg_temp.publish('run4', pg_temp.t('t_old'), pg_temp.id('run3'), jsonb_build_array(
    pg_temp.item(0, pg_temp.id('f_carry'), 'FINANCIAL_NTE_EXCEEDED', 'p', pg_temp.id('f_carry'), 'critical')), ARRAY[]::uuid[]);
  IF v->>'status' <> 'refused_superseded' OR (v->>'superseded_by_run_id')::uuid <> pg_temp.id('run3') THEN RAISE EXCEPTION 'PB6 older %', v; END IF;
  IF (pg_temp.state() - 'ledger') <> (SELECT snap FROM pb_snap WHERE k = 'newer') THEN RAISE EXCEPTION 'PB6 older overwrote newer'; END IF;
  IF (SELECT status FROM public.project_validation_runs WHERE id = pg_temp.id('run4')) <> 'failed' THEN RAISE EXCEPTION 'PB6 run'; END IF;
  IF (SELECT outcome FROM public.project_validation_publications WHERE run_id = pg_temp.id('run4')) <> 'refused_superseded' THEN
    RAISE EXCEPTION 'PB6 ledger'; END IF;
  -- The refusal is itself replayable.
  IF pg_temp.publish('run4', pg_temp.t('t_old'), pg_temp.id('run3'), '[]'::jsonb, ARRAY[]::uuid[])->>'status' <> 'refused_superseded' THEN
    RAISE EXCEPTION 'PB6 refusal replay'; END IF;
  -- A run that is not running (failed) cannot publish under a new attempt.
  UPDATE public.project_validation_runs SET status = 'failed' WHERE id = pg_temp.id('run6');
  RAISE NOTICE 'PB6 PASS older attempt refused as superseded; newer result intact';
END $$;

-- PB7 downstream synchronization ledger: failure recorded, superseded by a newer publication, completion recorded.
DO $$
DECLARE v jsonb;
BEGIN
  IF public.record_validation_downstream_outcome(pg_temp.id('run3'), 'failed', 'decisions unavailable') <> 'failed' THEN
    RAISE EXCEPTION 'PB7 failed not recorded'; END IF;
  IF (SELECT downstream_attempts || downstream_error FROM public.project_validation_publications WHERE run_id = pg_temp.id('run3'))
     <> '1decisions unavailable' THEN RAISE EXCEPTION 'PB7 failure detail'; END IF;
  IF public.record_validation_downstream_outcome(pg_temp.id('run3'), 'complete', NULL) <> 'complete' THEN RAISE EXCEPTION 'PB7 recovery'; END IF;
  -- run2's synchronization never finished: run3's publication superseded it.
  IF (SELECT downstream_status FROM public.project_validation_publications WHERE run_id = pg_temp.id('run2')) <> 'superseded' THEN
    RAISE EXCEPTION 'PB7 older pending not superseded'; END IF;
  IF public.record_validation_downstream_outcome(pg_temp.id('run2'), 'complete', NULL) <> 'superseded' THEN
    RAISE EXCEPTION 'PB7 superseded overwritten'; END IF;
  IF public.record_validation_downstream_outcome(pg_temp.id('run4'), 'complete', NULL) <> 'not_published' THEN
    RAISE EXCEPTION 'PB7 refused run recorded'; END IF;
  RAISE NOTICE 'PB7 PASS downstream outcome recorded, superseded and never misreported';
END $$;

-- PB8 a run that is not running cannot publish.
DO $$
BEGIN
  PERFORM pg_temp.new_run('run5');
  UPDATE public.project_validation_runs SET status = 'failed' WHERE id = pg_temp.id('run5');
  BEGIN
    PERFORM pg_temp.publish('run5', pg_temp.t('t3'), pg_temp.id('run3'), '[]'::jsonb, ARRAY[]::uuid[]);
    RAISE EXCEPTION 'PB8 failed run published';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM <> 'validation_run_not_running' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'PB8 PASS only a running run publishes';
END $$;

-- PB9 only the server path: no execute for anon/authenticated, no direct ledger writes for anyone but the functions.
DO $$
DECLARE v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_role, 'public.publish_validation_run(uuid,uuid,uuid,timestamptz,uuid,text[],text,jsonb,jsonb,jsonb,uuid[])', 'EXECUTE')
       OR has_function_privilege(v_role, 'public.mark_validation_inputs_read(uuid,uuid)', 'EXECUTE')
       OR has_function_privilege(v_role, 'public.record_validation_downstream_outcome(uuid,text,text)', 'EXECUTE')
       OR has_table_privilege(v_role, 'public.project_validation_publications', 'SELECT') THEN
      RAISE EXCEPTION 'PB9 % has access', v_role;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role', 'public.publish_validation_run(uuid,uuid,uuid,timestamptz,uuid,text[],text,jsonb,jsonb,jsonb,uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'PB9 service_role cannot publish'; END IF;
  IF has_table_privilege('service_role', 'public.project_validation_publications', 'INSERT')
     OR has_table_privilege('service_role', 'public.project_validation_publications', 'UPDATE')
     OR has_table_privilege('service_role', 'public.project_validation_publications', 'DELETE') THEN
    RAISE EXCEPTION 'PB9 service_role writes the ledger directly'; END IF;
  RAISE NOTICE 'PB9 PASS execution restricted to the server path';
END $$;

ROLLBACK;
