-- Main-adapted atomic Validator publication
-- (20261210010000_validation_run_atomic_publication). DISPOSABLE databases
-- only; rolls back. Each case asserts persisted state, not only return values.
-- Two-session concurrency is qualified separately by
-- scripts/verify-validation-publication-concurrency.ts, and rollback by
-- scripts/sql/verify-validation-run-atomic-publication-rollback.sql.
\set ON_ERROR_STOP 1
BEGIN;
CREATE TEMP TABLE pb_ids (k text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO pb_ids VALUES
  ('org', gen_random_uuid()), ('org2', gen_random_uuid()), ('project', gen_random_uuid()),
  ('project_b', gen_random_uuid()), ('project_c', gen_random_uuid()),
  ('actor', gen_random_uuid()), ('outsider', gen_random_uuid()), ('person', gen_random_uuid()),
  ('doc', gen_random_uuid()),
  ('run1', gen_random_uuid()), ('run2', gen_random_uuid()), ('run3', gen_random_uuid()),
  ('run4', gen_random_uuid()), ('run5', gen_random_uuid()), ('run6', gen_random_uuid()),
  ('run7', gen_random_uuid()), ('run_mark', gen_random_uuid()), ('run_b', gen_random_uuid()), ('run_c', gen_random_uuid()),
  ('f_carry', gen_random_uuid()), ('f_gone', gen_random_uuid()), ('f_held', gen_random_uuid()),
  ('f_person', gen_random_uuid()), ('f_new', gen_random_uuid()), ('f_new2', gen_random_uuid()),
  ('f_b', gen_random_uuid()), ('f_c', gen_random_uuid()),
  ('decision_held', gen_random_uuid()), ('item_held', gen_random_uuid());
CREATE FUNCTION pg_temp.id(p_k text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM pb_ids WHERE k = p_k $$;
CREATE TEMP TABLE pb_times (k text PRIMARY KEY, t timestamptz NOT NULL);
INSERT INTO pb_times VALUES ('t1', clock_timestamp() - interval '50 minutes'), ('t2', clock_timestamp() - interval '40 minutes'),
  ('t_old', clock_timestamp() - interval '45 minutes'), ('t3', clock_timestamp() - interval '30 minutes'),
  ('t4', clock_timestamp() - interval '20 minutes');
CREATE FUNCTION pg_temp.t(p_k text) RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT t FROM pb_times WHERE k = p_k $$;

INSERT INTO public.organizations(id, name) VALUES (pg_temp.id('org'), 'publication org'), (pg_temp.id('org2'), 'other tenant');
INSERT INTO public.projects(id, organization_id, name) VALUES
  (pg_temp.id('project'), pg_temp.id('org'), 'publication project'),
  (pg_temp.id('project_b'), pg_temp.id('org'), 'authority boundary project'),
  (pg_temp.id('project_c'), pg_temp.id('org'), 'member-deleted project');
INSERT INTO auth.users(id) VALUES (pg_temp.id('actor')), (pg_temp.id('outsider')), (pg_temp.id('person'));
INSERT INTO public.user_profiles(id, organization_id, role) VALUES
  (pg_temp.id('actor'), pg_temp.id('org'), 'member'),
  (pg_temp.id('outsider'), pg_temp.id('org2'), 'member'),
  (pg_temp.id('person'), pg_temp.id('org'), 'member');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type) VALUES
  (pg_temp.id('doc'), pg_temp.id('org'), pg_temp.id('project'), 'invoice', 'pb/doc', 'invoice');

-- Prior published state (written the way main wrote it before this migration).
INSERT INTO public.project_validation_runs(id, project_id, triggered_by, rule_version, status, completed_at) VALUES
  (pg_temp.id('run1'), pg_temp.id('project'), 'manual', '1.0.0', 'complete', clock_timestamp() - interval '1 hour'),
  (pg_temp.id('run_b'), pg_temp.id('project_b'), 'manual', '1.0.0', 'complete', clock_timestamp() - interval '1 hour'),
  (pg_temp.id('run_c'), pg_temp.id('project_c'), 'manual', '1.0.0', 'complete', clock_timestamp() - interval '1 hour');
INSERT INTO public.project_validation_findings(id, run_id, project_id, rule_id, check_key, category, severity, status,
  subject_type, subject_id, actual, linked_decision_id, linked_action_id) VALUES
  (pg_temp.id('f_carry'), pg_temp.id('run1'), pg_temp.id('project'), 'FINANCIAL_NTE_EXCEEDED', 'FINANCIAL_NTE_EXCEEDED:p', 'financial_integrity', 'critical', 'open', 'project', 'p', 'old', NULL, NULL),
  (pg_temp.id('f_gone'), pg_temp.id('run1'), pg_temp.id('project'), 'FINANCIAL_UNIT_TYPE_MISMATCH', 'FINANCIAL_UNIT_TYPE_MISMATCH:l1', 'financial_integrity', 'warning', 'open', 'invoice_line', 'l1', NULL, NULL, NULL),
  (pg_temp.id('f_held'), pg_temp.id('run1'), pg_temp.id('project'), 'TICKET_ORPHANED_LOAD', 'TICKET_ORPHANED_LOAD:t1', 'ticket_integrity', 'warning', 'open', 'ticket', 't1', NULL, NULL, NULL),
  (pg_temp.id('f_person'), pg_temp.id('run1'), pg_temp.id('project'), 'FINANCIAL_RATE_CODE_MISSING', 'FINANCIAL_RATE_CODE_MISSING:l2', 'financial_integrity', 'warning', 'open', 'invoice_line', 'l2', NULL, NULL, NULL),
  (pg_temp.id('f_b'), pg_temp.id('run_b'), pg_temp.id('project_b'), 'FINANCIAL_NTE_EXCEEDED', 'FINANCIAL_NTE_EXCEEDED:b', 'financial_integrity', 'critical', 'open', 'project', 'b', 'b', NULL, NULL),
  (pg_temp.id('f_c'), pg_temp.id('run_c'), pg_temp.id('project_c'), 'FINANCIAL_NTE_EXCEEDED', 'FINANCIAL_NTE_EXCEEDED:c', 'financial_integrity', 'critical', 'open', 'project', 'c', 'c', NULL, NULL);
INSERT INTO public.project_validation_evidence(finding_id, evidence_type, note) VALUES
  (pg_temp.id('f_carry'), 'fact', 'old carry evidence'),
  (pg_temp.id('f_person'), 'fact', 'person-supported evidence'),
  (pg_temp.id('f_b'), 'fact', 'boundary evidence'),
  (pg_temp.id('f_c'), 'fact', 'cascade evidence');
UPDATE public.projects SET validation_status = 'BLOCKED', validation_summary_json = '{"marker":"prior"}' WHERE id = pg_temp.id('project');
CREATE TEMP TABLE pb_held AS SELECT to_jsonb(f) AS row FROM public.project_validation_findings f WHERE f.id = pg_temp.id('f_held');
CREATE TEMP TABLE pb_carry_evidence AS SELECT to_jsonb(e) AS row FROM public.project_validation_evidence e WHERE e.finding_id = pg_temp.id('f_carry');

CREATE FUNCTION pg_temp.new_run(p_k text, p_actor text DEFAULT 'actor') RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.project_validation_runs(id, project_id, triggered_by, triggered_by_user_id, rule_version, status)
  VALUES (pg_temp.id(p_k), pg_temp.id('project'), 'manual', pg_temp.id(p_actor), '1.0.0', 'running') $$;

CREATE FUNCTION pg_temp.item(p_ordinal integer, p_id uuid, p_rule text, p_subject text, p_existing uuid,
  p_severity text DEFAULT 'critical', p_evidence jsonb DEFAULT '[]'::jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('ordinal', p_ordinal, 'id', p_id, 'existing_finding_id', p_existing,
    'rule_id', p_rule, 'check_key', p_rule || ':' || p_subject, 'category', 'financial_integrity', 'severity', p_severity,
    'status', 'open', 'subject_type', 'invoice_line', 'subject_id', p_subject, 'actual', 'new',
    'decision_eligible', false, 'action_eligible', false, 'evidence', p_evidence) $$;

CREATE FUNCTION pg_temp.run_event(p_run text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('entity_type', 'project_validation_run', 'entity_id', pg_temp.id(p_run),
    'event_type', 'validation_run_completed', 'old_value', NULL,
    'new_value', jsonb_build_object('status', 'BLOCKED', 'rule_version', '1.0.0')) $$;
CREATE FUNCTION pg_temp.finding_event(p_finding text, p_event text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('entity_type', 'project_validation_finding', 'entity_id', pg_temp.id(p_finding),
    'event_type', p_event, 'old_value', jsonb_build_object('status', 'open'),
    'new_value', jsonb_build_object('status', CASE WHEN p_event = 'validation_finding_resolved' THEN 'resolved' ELSE 'open' END)) $$;

-- 20261211120000: a run publishes only after binding its inputs, and only by
-- the holder of its lease token. These cases model #334's read-mark ordering,
-- so the proof (the table owner, a trusted writer) binds a run lazily at the
-- given time with the current revision and latest publication. A call naming
-- a different read time models a different attempt: it holds no lease token.
-- The real binding path is qualified by verify-validation-authority-input-fence.sql.
CREATE FUNCTION pg_temp.bind(p_run text, p_read_at timestamptz) RETURNS void LANGUAGE sql AS $$
  UPDATE public.project_validation_runs r SET
    inputs_read_at = p_read_at,
    inputs_authority_revision = (SELECT authority_input_revision FROM public.projects WHERE id = r.project_id),
    inputs_publication_run_id = (SELECT run_id FROM public.project_validation_publications
                                  WHERE project_id = r.project_id AND outcome = 'published'
                                  ORDER BY decided_at DESC, run_id DESC LIMIT 1),
    lease_token = gen_random_uuid(),
    lease_expires_at = clock_timestamp() + interval '15 minutes'
   WHERE r.id = pg_temp.id(p_run) AND r.inputs_read_at IS NULL $$;
CREATE FUNCTION pg_temp.token(p_run text, p_read_at timestamptz) RETURNS uuid LANGUAGE sql AS $$
  SELECT CASE WHEN inputs_read_at = p_read_at THEN lease_token ELSE gen_random_uuid() END
    FROM public.project_validation_runs WHERE id = pg_temp.id(p_run) $$;
CREATE FUNCTION pg_temp.publish(p_run text, p_read_at timestamptz, p_read_pub uuid, p_findings jsonb,
  p_resolve uuid[], p_org text DEFAULT 'org', p_status text DEFAULT 'BLOCKED',
  p_held uuid[] DEFAULT NULL, p_activity jsonb DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.bind(p_run, p_read_at);
  SELECT public.publish_validation_run(pg_temp.id(p_org), pg_temp.id('project'), pg_temp.id(p_run), pg_temp.token(p_run, p_read_at), p_read_pub,
    ARRAY['financial_integrity','ticket_integrity:failed'], p_status, jsonb_build_object('marker', p_run),
    '{"findings_count":2,"critical_count":1,"warning_count":1,"info_count":0}'::jsonb, p_findings, p_resolve,
    coalesce(p_held, ARRAY[pg_temp.id('f_held')]), coalesce(p_activity, jsonb_build_array(pg_temp.run_event(p_run)))) $$;

CREATE FUNCTION pg_temp.state() RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'findings', (SELECT jsonb_agg(to_jsonb(f) - 'updated_at' ORDER BY f.id) FROM public.project_validation_findings f WHERE f.project_id = pg_temp.id('project')),
    'evidence', (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.project_validation_evidence e
                  JOIN public.project_validation_findings f ON f.id = e.finding_id WHERE f.project_id = pg_temp.id('project')),
    'project', (SELECT jsonb_build_object('s', validation_status, 'j', validation_summary_json) FROM public.projects WHERE id = pg_temp.id('project')),
    'ledger', (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.run_id) FROM public.project_validation_publications l WHERE l.project_id = pg_temp.id('project')),
    'changes', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.run_id, c.finding_id) FROM public.project_validation_publication_changes c
                 JOIN public.project_validation_publications l ON l.run_id = c.run_id WHERE l.project_id = pg_temp.id('project')),
    'activity', (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM public.activity_events a WHERE a.project_id = pg_temp.id('project'))) $$;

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
    PERFORM public.mark_validation_inputs_read(pg_temp.id('org2'), pg_temp.id('project'), pg_temp.id('run2'));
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
  PERFORM pg_temp.new_run('run_mark');
  IF (SELECT (public.mark_validation_inputs_read(pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('run_mark'))->>'inputs_read_at')::timestamptz)
      > clock_timestamp() THEN
    RAISE EXCEPTION 'PB1 clock ahead';
  END IF;
  UPDATE public.project_validation_runs SET status = 'failed' WHERE id = pg_temp.id('run_mark');
  RAISE NOTICE 'PB1 PASS cross-organization refusal';
END $$;

-- PB2 failure injected part way: carried, new, resolved, history and activity writes all roll back.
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
  -- A publication whose audit cannot be written is no publication at all.
  BEGIN
    PERFORM pg_temp.publish('run2', pg_temp.t('t1'), NULL, '[]'::jsonb, ARRAY[pg_temp.id('f_gone')], 'org', 'BLOCKED',
      ARRAY[pg_temp.id('f_carry'), pg_temp.id('f_held'), pg_temp.id('f_person')], '[]'::jsonb);
    RAISE EXCEPTION 'PB2 publication without its run activity accepted';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'validation_publication_activity_missing' THEN RAISE; END IF;
  END;
  BEGIN
    -- An event naming a finding the publication did not touch.
    PERFORM pg_temp.publish('run2', pg_temp.t('t1'), NULL, '[]'::jsonb, ARRAY[pg_temp.id('f_gone')], 'org', 'BLOCKED',
      ARRAY[pg_temp.id('f_carry'), pg_temp.id('f_held'), pg_temp.id('f_person')],
      jsonb_build_array(pg_temp.run_event('run2'), pg_temp.finding_event('f_held', 'validation_finding_changed')));
    RAISE EXCEPTION 'PB2 activity for an untouched finding accepted';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'validation_publication_activity_invalid' THEN RAISE; END IF;
  END;
  IF pg_temp.state() <> (SELECT snap FROM pb_snap WHERE k = 'before') THEN RAISE EXCEPTION 'PB2 refused audit applied state'; END IF;
  RAISE NOTICE 'PB2 PASS failure mid-publication rolls back findings, evidence, resolution, history, activity, state and run';
END $$;

-- PB3 stale read: a carried finding resolved by a person meanwhile; an
-- unexpected open finding; a wrong prior publication; an open finding the
-- attempt never read. Nothing applied.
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
  -- A partial read: the attempt never saw f_held (not carried, not listed,
  -- not held). It is not published as the complete prior population.
  BEGIN
    PERFORM pg_temp.publish('run2', pg_temp.t('t1'), NULL, jsonb_build_array(
      pg_temp.item(0, pg_temp.id('f_carry'), 'FINANCIAL_NTE_EXCEEDED', 'p', pg_temp.id('f_carry'))),
      ARRAY[pg_temp.id('f_gone')], 'org', 'BLOCKED', ARRAY[]::uuid[]);
    RAISE EXCEPTION 'PB3 partial read published';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM <> 'validation_publication_read_stale' THEN RAISE; END IF;
  END;
  IF pg_temp.state() <> (SELECT snap FROM pb_snap WHERE k = 'person') THEN RAISE EXCEPTION 'PB3 state changed'; END IF;
  RAISE NOTICE 'PB3 PASS stale and partial reads refused; a person resolution is never carried';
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
    ARRAY[pg_temp.id('f_gone'), pg_temp.id('f_person')], 'org', 'BLOCKED', ARRAY[pg_temp.id('f_held')],
    jsonb_build_array(pg_temp.run_event('run2'),
      pg_temp.finding_event('f_carry', 'validation_finding_changed'),
      pg_temp.finding_event('f_new', 'validation_finding_generated'),
      pg_temp.finding_event('f_gone', 'validation_finding_resolved'),
      pg_temp.finding_event('f_person', 'validation_finding_resolved')));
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
  IF (SELECT outcome || downstream_status || decided_by_user_id::text FROM public.project_validation_publications WHERE run_id = pg_temp.id('run2'))
     <> 'publishedpending' || pg_temp.id('actor')::text THEN
    RAISE EXCEPTION 'PB4 ledger'; END IF;
  INSERT INTO pb_snap VALUES ('published', pg_temp.state());
  RAISE NOTICE 'PB4 PASS atomic publication; partial coverage resolves only listed ids; held and human-resolved preserved';
END $$;

-- PB10 durable audit: the publication's activity committed with it, attributed
-- from the run row, each event naming the run; a listed finding a person
-- resolved first gets no system event.
DO $$
DECLARE v_events jsonb;
BEGIN
  SELECT jsonb_object_agg(a.event_type || ':' || a.entity_id::text,
           jsonb_build_object('by', a.changed_by, 'run', a.new_value->>'run_id', 'org', a.organization_id))
    INTO v_events
    FROM public.activity_events a WHERE a.project_id = pg_temp.id('project') AND a.new_value->>'run_id' = pg_temp.id('run2')::text;
  IF (SELECT count(*) FROM jsonb_object_keys(v_events)) <> 4 THEN RAISE EXCEPTION 'PB10 events %', v_events; END IF;
  IF v_events->('validation_run_completed:' || pg_temp.id('run2')::text)->>'by' <> pg_temp.id('actor')::text
     OR v_events->('validation_finding_generated:' || pg_temp.id('f_new')::text)->>'by' <> pg_temp.id('actor')::text
     OR v_events->('validation_finding_changed:' || pg_temp.id('f_carry')::text)->>'by' <> pg_temp.id('actor')::text THEN
    RAISE EXCEPTION 'PB10 actor attribution %', v_events; END IF;
  -- System resolution: no person, and only the finding the publication resolved.
  IF NOT (v_events->('validation_finding_resolved:' || pg_temp.id('f_gone')::text) ? 'by')
     OR v_events->('validation_finding_resolved:' || pg_temp.id('f_gone')::text)->>'by' IS NOT NULL
     OR v_events ? ('validation_finding_resolved:' || pg_temp.id('f_person')::text) THEN
    RAISE EXCEPTION 'PB10 resolution events %', v_events; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(v_events) e WHERE e.value->>'org' <> pg_temp.id('org')::text) THEN
    RAISE EXCEPTION 'PB10 organization'; END IF;
  IF (SELECT activity_event_count FROM public.project_validation_publications WHERE run_id = pg_temp.id('run2')) <> 4 THEN
    RAISE EXCEPTION 'PB10 ledger count'; END IF;
  RAISE NOTICE 'PB10 PASS publication activity committed in the publication, attributed from the run';
END $$;

-- PB11 change history: created, carried with the exact evidence it replaced, resolved.
DO $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.project_validation_publication_changes WHERE run_id = pg_temp.id('run2') AND finding_id = pg_temp.id('f_carry');
  IF v.change_kind <> 'carried' OR v.previous_run_id <> pg_temp.id('run1') OR v.published_evidence_count <> 1
     OR v.replaced_evidence <> (SELECT jsonb_agg(row) FROM pb_carry_evidence) THEN
    RAISE EXCEPTION 'PB11 carried history %', to_jsonb(v); END IF;
  SELECT * INTO v FROM public.project_validation_publication_changes WHERE run_id = pg_temp.id('run2') AND finding_id = pg_temp.id('f_new');
  IF v.change_kind <> 'created' OR v.previous_run_id IS NOT NULL OR v.replaced_evidence IS NOT NULL OR v.published_evidence_count <> 1 THEN
    RAISE EXCEPTION 'PB11 created history %', to_jsonb(v); END IF;
  SELECT * INTO v FROM public.project_validation_publication_changes WHERE run_id = pg_temp.id('run2') AND finding_id = pg_temp.id('f_gone');
  IF v.change_kind <> 'resolved' OR v.previous_run_id <> pg_temp.id('run1') THEN
    RAISE EXCEPTION 'PB11 resolved history %', to_jsonb(v); END IF;
  IF (SELECT count(*) FROM public.project_validation_publication_changes WHERE run_id = pg_temp.id('run2')) <> 3 THEN
    RAISE EXCEPTION 'PB11 unexpected history rows'; END IF;
  RAISE NOTICE 'PB11 PASS affected findings and evidence replacement history recorded';
END $$;

-- PB5 exact replay applies nothing again (no activity, no history); a different attempt claiming the run is refused.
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
  IF (SELECT outcome || decided_by_user_id::text FROM public.project_validation_publications WHERE run_id = pg_temp.id('run4'))
     <> 'refused_superseded' || pg_temp.id('actor')::text THEN
    RAISE EXCEPTION 'PB6 ledger'; END IF;
  -- The refusal is itself replayable.
  IF pg_temp.publish('run4', pg_temp.t('t_old'), pg_temp.id('run3'), '[]'::jsonb, ARRAY[]::uuid[])->>'status' <> 'refused_superseded' THEN
    RAISE EXCEPTION 'PB6 refusal replay'; END IF;
  -- A run that is not running (failed) cannot publish under a new attempt.
  UPDATE public.project_validation_runs SET status = 'failed' WHERE id = pg_temp.id('run6');
  RAISE NOTICE 'PB6 PASS older attempt refused as superseded; newer result intact';
END $$;

-- PB7 downstream synchronization ledger, under claims: failure recorded,
-- recovery completes it, superseded never overwritten, refused run reports not_published.
DO $$
DECLARE v jsonb; v_token uuid;
BEGIN
  v := public.claim_validation_downstream(pg_temp.id('run3'), 'request', 900);
  IF v->>'status' <> 'claimed' THEN RAISE EXCEPTION 'PB7 claim %', v; END IF;
  v_token := (v->>'claim_token')::uuid;
  IF public.record_validation_downstream_outcome(pg_temp.id('run3'), gen_random_uuid(), 'complete', NULL) <> 'claim_lost' THEN
    RAISE EXCEPTION 'PB7 outcome recorded without the claim'; END IF;
  IF public.record_validation_downstream_outcome(pg_temp.id('run3'), v_token, 'failed', 'decisions unavailable') <> 'failed' THEN
    RAISE EXCEPTION 'PB7 failed not recorded'; END IF;
  IF (SELECT downstream_attempts || downstream_error || coalesce(downstream_claim_token::text, 'released') FROM public.project_validation_publications WHERE run_id = pg_temp.id('run3'))
     <> '1decisions unavailablereleased' THEN RAISE EXCEPTION 'PB7 failure detail'; END IF;
  v := public.claim_validation_downstream(pg_temp.id('run3'), 'recovery', 900);
  IF public.record_validation_downstream_outcome(pg_temp.id('run3'), (v->>'claim_token')::uuid, 'complete', NULL) <> 'complete' THEN
    RAISE EXCEPTION 'PB7 recovery'; END IF;
  IF (public.claim_validation_downstream(pg_temp.id('run3'), 'recovery', 900))->>'status' <> 'complete' THEN
    RAISE EXCEPTION 'PB7 completed synchronization claimable again'; END IF;
  -- run2's synchronization never finished: run3's publication superseded it.
  IF (SELECT downstream_status FROM public.project_validation_publications WHERE run_id = pg_temp.id('run2')) <> 'superseded' THEN
    RAISE EXCEPTION 'PB7 older pending not superseded'; END IF;
  IF (public.claim_validation_downstream(pg_temp.id('run2'), 'recovery', 900))->>'status' <> 'superseded' THEN
    RAISE EXCEPTION 'PB7 superseded synchronization claimable'; END IF;
  IF (public.claim_validation_downstream(pg_temp.id('run4'), 'recovery', 900))->>'status' <> 'not_published'
     OR public.record_validation_downstream_outcome(pg_temp.id('run4'), gen_random_uuid(), 'complete', NULL) <> 'not_published' THEN
    RAISE EXCEPTION 'PB7 refused run recorded'; END IF;
  RAISE NOTICE 'PB7 PASS downstream outcome recorded under a claim, superseded and never misreported';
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

-- PB12 exclusive downstream synchronization: one claim per project; an older
-- holder blocks a newer publication's synchronization until it stops; a newer
-- publication supersedes the older one at its next step; an expired claim is
-- replaced and its token can no longer record.
DO $$
DECLARE v jsonb; v_old uuid; v_new uuid;
BEGIN
  -- run3's synchronization re-opened as failed and claimed by a worker.
  UPDATE public.project_validation_publications SET downstream_status = 'failed' WHERE run_id = pg_temp.id('run3');
  v := public.claim_validation_downstream(pg_temp.id('run3'), 'recovery-a', 900);
  v_old := (v->>'claim_token')::uuid;
  IF (public.claim_validation_downstream(pg_temp.id('run3'), 'recovery-b', 900))->>'status' <> 'busy' THEN
    RAISE EXCEPTION 'PB12 second claim on the same run'; END IF;
  IF public.check_validation_downstream_claim(pg_temp.id('run3'), v_old) <> 'active'
     OR public.check_validation_downstream_claim(pg_temp.id('run3'), gen_random_uuid()) <> 'lost' THEN
    RAISE EXCEPTION 'PB12 claim check'; END IF;
  -- A newer publication (run7) commits while run3's worker is mid-step.
  PERFORM pg_temp.new_run('run7');
  v := pg_temp.publish('run7', pg_temp.t('t3'), pg_temp.id('run3'), jsonb_build_array(
    pg_temp.item(0, pg_temp.id('f_carry'), 'FINANCIAL_NTE_EXCEEDED', 'p', pg_temp.id('f_carry'))), ARRAY[]::uuid[]);
  IF v->>'status' <> 'published' THEN RAISE EXCEPTION 'PB12 newer publication %', v; END IF;
  IF public.check_validation_downstream_claim(pg_temp.id('run3'), v_old) <> 'superseded' THEN
    RAISE EXCEPTION 'PB12 older worker not stopped at its next step'; END IF;
  -- The newer synchronization cannot start while the older worker holds the project.
  v := public.claim_validation_downstream(pg_temp.id('run7'), 'request', 900);
  IF v->>'status' <> 'busy' OR (v->>'held_by_run_id')::uuid <> pg_temp.id('run3') THEN RAISE EXCEPTION 'PB12 newer started early %', v; END IF;
  -- The older worker stops and releases; its status stays superseded.
  IF public.record_validation_downstream_outcome(pg_temp.id('run3'), v_old, 'complete', NULL) <> 'superseded' THEN
    RAISE EXCEPTION 'PB12 superseded overwritten'; END IF;
  v := public.claim_validation_downstream(pg_temp.id('run7'), 'request', 900);
  IF v->>'status' <> 'claimed' THEN RAISE EXCEPTION 'PB12 newer not claimable after release %', v; END IF;
  v_new := (v->>'claim_token')::uuid;
  -- The holder's lease expires (its process is gone); a recovery replaces the claim.
  UPDATE public.project_validation_publications SET downstream_claimed_until = clock_timestamp() - interval '1 second'
   WHERE run_id = pg_temp.id('run7');
  IF public.check_validation_downstream_claim(pg_temp.id('run7'), v_new) <> 'expired' THEN RAISE EXCEPTION 'PB12 expiry'; END IF;
  v := public.claim_validation_downstream(pg_temp.id('run7'), 'recovery', 900);
  IF v->>'status' <> 'claimed' THEN RAISE EXCEPTION 'PB12 expired claim not replaced %', v; END IF;
  IF public.record_validation_downstream_outcome(pg_temp.id('run7'), v_new, 'complete', NULL) <> 'claim_lost'
     OR (SELECT downstream_status FROM public.project_validation_publications WHERE run_id = pg_temp.id('run7')) <> 'pending' THEN
    RAISE EXCEPTION 'PB12 expired holder recorded an outcome'; END IF;
  IF public.record_validation_downstream_outcome(pg_temp.id('run7'), (v->>'claim_token')::uuid, 'complete', NULL) <> 'complete' THEN
    RAISE EXCEPTION 'PB12 recovery completion'; END IF;
  BEGIN
    PERFORM public.claim_validation_downstream(pg_temp.id('run7'), 'recovery', 5);
    RAISE EXCEPTION 'PB12 short lease accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  RAISE NOTICE 'PB12 PASS one synchronization per project; older holder blocks newer until it stops; expiry fenced';
END $$;

-- PB13 database authority boundary: act as an organization member through the
-- existing RLS policies, and as the server role.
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
DO $$
DECLARE
  v_attempt text;
  v_attempts text[] := ARRAY[
    format('UPDATE public.projects SET validation_status = %L WHERE id = %L', 'VALIDATED', pg_temp.id('project_b')),
    format('UPDATE public.projects SET validation_summary_json = %L WHERE id = %L', '{"forged":true}', pg_temp.id('project_b')),
    format('INSERT INTO public.projects(id, organization_id, name, validation_status) VALUES (%L, %L, %L, %L)',
      gen_random_uuid(), pg_temp.id('org'), 'forged', 'VALIDATED'),
    format('INSERT INTO public.project_validation_runs(project_id, triggered_by, rule_version, status) VALUES (%L, %L, %L, %L)',
      pg_temp.id('project_b'), 'manual', '1.0.0', 'complete'),
    format('UPDATE public.project_validation_runs SET status = %L WHERE id = %L', 'failed', pg_temp.id('run_b')),
    format('DELETE FROM public.project_validation_runs WHERE id = %L', pg_temp.id('run_b')),
    format('INSERT INTO public.project_validation_findings(run_id, project_id, rule_id, check_key, category, severity, status, subject_type, subject_id) VALUES (%L, %L, %L, %L, %L, %L, %L, %L, %L)',
      pg_temp.id('run_b'), pg_temp.id('project_b'), 'FINANCIAL_NTE_EXCEEDED', 'FINANCIAL_NTE_EXCEEDED:forged', 'financial_integrity', 'critical', 'open', 'project', 'forged'),
    format('UPDATE public.project_validation_findings SET status = %L WHERE id = %L', 'resolved', pg_temp.id('f_b')),
    format('DELETE FROM public.project_validation_findings WHERE id = %L', pg_temp.id('f_b')),
    format('INSERT INTO public.project_validation_evidence(finding_id, evidence_type, note) VALUES (%L, %L, %L)', pg_temp.id('f_b'), 'fact', 'forged'),
    format('UPDATE public.project_validation_evidence SET note = %L WHERE finding_id = %L', 'forged', pg_temp.id('f_b')),
    format('DELETE FROM public.project_validation_evidence WHERE finding_id = %L', pg_temp.id('f_b'))];
  v_before jsonb;
  v_after jsonb;
  v_org uuid := pg_temp.id('org');
  v_actor uuid := pg_temp.id('actor');
  v_project_b uuid := pg_temp.id('project_b');
  v_project_c uuid := pg_temp.id('project_c');
  v_run_b uuid := pg_temp.id('run_b');
  v_f_b uuid := pg_temp.id('f_b');
  v_f_c uuid := pg_temp.id('f_c');
  v_snapshot text := format($q$SELECT jsonb_build_object(
      'project', (SELECT to_jsonb(p) - 'updated_at' FROM public.projects p WHERE p.id = %1$L),
      'runs', (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.project_validation_runs r WHERE r.project_id = %1$L),
      'findings', (SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id) FROM public.project_validation_findings f WHERE f.project_id = %1$L),
      'evidence', (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.project_validation_evidence e WHERE e.finding_id = %2$L))$q$,
      pg_temp.id('project_b'), pg_temp.id('f_b'));
BEGIN
  EXECUTE v_snapshot INTO v_before;
  PERFORM set_config('request.jwt.claim.sub', v_actor::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  SET LOCAL ROLE authenticated;
  -- The member's RLS write policies do apply (the boundary is not a privilege denial).
  IF NOT EXISTS (SELECT 1 FROM public.project_validation_runs WHERE id = v_run_b) THEN
    RAISE EXCEPTION 'PB13 member cannot see its own project runs'; END IF;
  FOREACH v_attempt IN ARRAY v_attempts LOOP
    BEGIN
      EXECUTE v_attempt;
      RAISE EXCEPTION 'PB13 member write accepted: %', v_attempt;
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM <> 'validation_publication_authority_required' THEN RAISE EXCEPTION 'PB13 unexpected refusal for %: %', v_attempt, SQLERRM; END IF;
    END;
  END LOOP;
  RESET ROLE;
  EXECUTE v_snapshot INTO v_after;
  IF v_after IS DISTINCT FROM v_before THEN RAISE EXCEPTION 'PB13 a refused member write changed state'; END IF;
  SET LOCAL ROLE authenticated;
  -- Unrelated project operations stay available to members.
  UPDATE public.projects SET name = 'renamed by member', validation_phase = validation_phase WHERE id = v_project_b;
  IF NOT FOUND THEN RAISE EXCEPTION 'PB13 member rename refused'; END IF;
  INSERT INTO public.projects(id, organization_id, name) VALUES (gen_random_uuid(), v_org, 'member project');
  -- Deleting a project the member may delete still cascades through runs, findings and evidence.
  DELETE FROM public.projects WHERE id = v_project_c;
  IF NOT FOUND THEN RAISE EXCEPTION 'PB13 member project delete refused'; END IF;
  RESET ROLE;
  IF EXISTS (SELECT 1 FROM public.project_validation_findings WHERE id = v_f_c) THEN RAISE EXCEPTION 'PB13 cascade'; END IF;
  -- The server role keeps the previous application's direct write path (old app on the migrated database).
  SET LOCAL ROLE service_role;
  UPDATE public.projects SET validation_status = 'BLOCKED', validation_summary_json = '{"legacy":true}' WHERE id = v_project_b;
  UPDATE public.project_validation_findings SET actual = 'legacy write' WHERE id = v_f_b;
  DELETE FROM public.project_validation_evidence WHERE finding_id = v_f_b;
  INSERT INTO public.project_validation_evidence(finding_id, evidence_type, note) VALUES (v_f_b, 'fact', 'legacy evidence');
  INSERT INTO public.project_validation_runs(project_id, triggered_by, rule_version, status) VALUES (v_project_b, 'manual', '1.0.0', 'running');
  RESET ROLE;
  IF (SELECT validation_summary_json->>'legacy' FROM public.projects WHERE id = v_project_b) <> 'true' THEN
    RAISE EXCEPTION 'PB13 server-role legacy write refused'; END IF;
  RAISE NOTICE 'PB13 PASS members cannot write runs, findings, evidence or project validation state; other operations and the server path unchanged';
END $$;

-- PB9 only the server path: no execute for anon/authenticated, no direct ledger or history writes for anyone but the functions.
DO $$
DECLARE v_role text; v_fn text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_fn IN ARRAY ARRAY[
      'public.publish_validation_run(uuid,uuid,uuid,uuid,uuid,text[],text,jsonb,jsonb,jsonb,uuid[],uuid[],jsonb)',
      'public.mark_validation_inputs_read(uuid,uuid,uuid)',
      'public.claim_validation_downstream(uuid,text,integer)',
      'public.check_validation_downstream_claim(uuid,uuid)',
      'public.record_validation_downstream_outcome(uuid,uuid,text,text)',
      'public.enforce_validation_publication_authority()'] LOOP
      IF has_function_privilege(v_role, v_fn, 'EXECUTE') THEN RAISE EXCEPTION 'PB9 % executes %', v_role, v_fn; END IF;
    END LOOP;
    IF has_table_privilege(v_role, 'public.project_validation_publications', 'SELECT')
       OR has_table_privilege(v_role, 'public.project_validation_publication_changes', 'SELECT') THEN
      RAISE EXCEPTION 'PB9 % reads the ledger', v_role;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role', 'public.publish_validation_run(uuid,uuid,uuid,uuid,uuid,text[],text,jsonb,jsonb,jsonb,uuid[],uuid[],jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.claim_validation_downstream(uuid,text,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'PB9 service_role cannot publish or claim'; END IF;
  FOREACH v_role IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE'] LOOP
    IF has_table_privilege('service_role', 'public.project_validation_publications', v_role)
       OR has_table_privilege('service_role', 'public.project_validation_publication_changes', v_role) THEN
      RAISE EXCEPTION 'PB9 service_role % on the ledger or history', v_role; END IF;
  END LOOP;
  RAISE NOTICE 'PB9 PASS execution restricted to the server path';
END $$;

ROLLBACK;
