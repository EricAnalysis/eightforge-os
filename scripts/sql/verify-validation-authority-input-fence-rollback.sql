-- Rollback qualification for 20261211120000_validation_authority_input_fence
-- (S1). DISPOSABLE databases only; runs the real rollback script, then the
-- real migration again, inside one transaction, and rolls back.
--
-- RB1 the rollback keeps every run, ledger row (refusals included), change
--     history row and activity event (lease retirements included), unchanged.
-- RB2 the rollback removes the fence triggers and functions and restores the
--     20261210010000 signatures (the chained #334 rollback proof exercises
--     the restored publisher end to end).
-- RB3 the previous application works after rollback: its mark and
--     timestamptz publish, including a run that bound under S1 and was in
--     flight at the rollback; inputs no longer bump.
-- RB4 the migration re-applies after rollback (retained columns, rows and
--     revisions) and the fence works again.
\set ON_ERROR_STOP 1
BEGIN;
-- Hosted Supabase's default privileges (see PB13).
DO $$
DECLARE v_table text;
BEGIN
  FOR v_table IN SELECT tablename FROM pg_tables WHERE schemaname = 'public'
      AND tablename NOT IN ('project_validation_publications', 'project_validation_publication_changes') LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO anon, authenticated, service_role', v_table);
  END LOOP;
END $$;
CREATE TEMP TABLE rb_ids (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO rb_ids(k) SELECT unnest(ARRAY['org', 'project', 'actor', 'doc', 'published', 'changed', 'expired', 'retired',
  'retirer', 'inflight', 'legacy_run', 'reapplied', 'f1']);
CREATE FUNCTION pg_temp.id(p_k text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM rb_ids WHERE k = p_k $$;
CREATE FUNCTION pg_temp.rev() RETURNS bigint LANGUAGE sql AS $$
  SELECT authority_input_revision FROM public.projects WHERE id = pg_temp.id('project') $$;
CREATE FUNCTION pg_temp.new_run(p_k text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.project_validation_runs(id, project_id, triggered_by, triggered_by_user_id, rule_version, status)
  VALUES (pg_temp.id(p_k), pg_temp.id('project'), 'manual', pg_temp.id('actor'), '1.0.0', 'running') $$;
CREATE FUNCTION pg_temp.latest() RETURNS uuid LANGUAGE sql AS $$
  SELECT run_id FROM public.project_validation_publications WHERE project_id = pg_temp.id('project') AND outcome = 'published'
   ORDER BY decided_at DESC, run_id DESC LIMIT 1 $$;
CREATE FUNCTION pg_temp.open_ids() RETURNS uuid[] LANGUAGE sql AS $$
  SELECT ARRAY(SELECT id FROM public.project_validation_findings WHERE project_id = pg_temp.id('project') AND status = 'open') $$;
CREATE FUNCTION pg_temp.event(p_k text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(jsonb_build_object('entity_type', 'project_validation_run', 'entity_id', pg_temp.id(p_k),
    'event_type', 'validation_run_completed', 'new_value', '{"status":"VALIDATED"}'::jsonb)) $$;
CREATE FUNCTION pg_temp.override(p_key text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.document_fact_overrides(organization_id, document_id, field_key, value_json, action_type, created_by)
  VALUES (pg_temp.id('org'), pg_temp.id('doc'), p_key, '1', 'add', pg_temp.id('actor')) $$;
CREATE FUNCTION pg_temp.snapshot() RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'runs', (SELECT jsonb_agg(to_jsonb(r) - 'updated_at' ORDER BY r.id) FROM public.project_validation_runs r WHERE r.project_id = pg_temp.id('project')),
    'ledger', (SELECT jsonb_agg(to_jsonb(l) - 'downstream_claim_token' - 'downstream_claimed_until' - 'downstream_claimed_by' ORDER BY l.run_id)
                 FROM public.project_validation_publications l WHERE l.project_id = pg_temp.id('project')),
    'changes', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.run_id, c.finding_id) FROM public.project_validation_publication_changes c
                  JOIN public.project_validation_publications l ON l.run_id = c.run_id WHERE l.project_id = pg_temp.id('project')),
    'findings', (SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id) FROM public.project_validation_findings f WHERE f.project_id = pg_temp.id('project')),
    'activity', (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM public.activity_events a WHERE a.project_id = pg_temp.id('project'))) $$;
-- Publish under the S1 signature (the run's lease token).
CREATE FUNCTION pg_temp.publish_s1(p_k text, p_findings jsonb DEFAULT '[]'::jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  EXECUTE 'SELECT public.publish_validation_run($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)' INTO v
    USING pg_temp.id('org'), pg_temp.id('project'), pg_temp.id(p_k),
      (SELECT lease_token FROM public.project_validation_runs WHERE id = pg_temp.id(p_k)), pg_temp.latest(),
      ARRAY['financial_integrity'], 'VALIDATED', jsonb_build_object('marker', p_k),
      '{"findings_count":0,"critical_count":0,"warning_count":0,"info_count":0}'::jsonb, p_findings,
      ARRAY[]::uuid[], pg_temp.open_ids(), pg_temp.event(p_k);
  RETURN v;
END $$;
CREATE FUNCTION pg_temp.mark_s1(p_k text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  EXECUTE 'SELECT public.mark_validation_inputs_read($1, $2, $3)' INTO v USING pg_temp.id('org'), pg_temp.id('project'), pg_temp.id(p_k);
  RETURN v;
END $$;

INSERT INTO public.organizations(id, name) VALUES (pg_temp.id('org'), 'rollback org');
INSERT INTO public.projects(id, organization_id, name) VALUES (pg_temp.id('project'), pg_temp.id('org'), 'fenced project');
INSERT INTO auth.users(id) VALUES (pg_temp.id('actor'));
INSERT INTO public.user_profiles(id, organization_id, role) VALUES (pg_temp.id('actor'), pg_temp.id('org'), 'member');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path) VALUES
  (pg_temp.id('doc'), pg_temp.id('org'), pg_temp.id('project'), 'invoice', 'rb/doc');

-- S1 history: a publication, an inputs-changed refusal, a lease-expired
-- refusal, a lease retirement, and a bound run still in flight.
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.new_run('published'); PERFORM pg_temp.mark_s1('published');
  v := pg_temp.publish_s1('published', jsonb_build_array(jsonb_build_object('ordinal', 0, 'id', pg_temp.id('f1'),
    'rule_id', 'FINANCIAL_NTE_EXCEEDED', 'check_key', 'FINANCIAL_NTE_EXCEEDED:p', 'category', 'financial_integrity',
    'severity', 'critical', 'status', 'open', 'subject_type', 'project', 'subject_id', 'p',
    'evidence', '[{"evidence_type":"fact","note":"s1 evidence"}]'::jsonb)));
  IF v->>'status' <> 'published' THEN RAISE EXCEPTION 'setup published %', v; END IF;
  PERFORM pg_temp.new_run('changed'); PERFORM pg_temp.mark_s1('changed');
  PERFORM pg_temp.override('k1');
  IF pg_temp.publish_s1('changed')->>'status' <> 'refused_inputs_changed' THEN RAISE EXCEPTION 'setup changed'; END IF;
  PERFORM pg_temp.new_run('expired'); PERFORM pg_temp.mark_s1('expired');
  UPDATE public.project_validation_runs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = pg_temp.id('expired');
  IF pg_temp.publish_s1('expired')->>'status' <> 'refused_lease_expired' THEN RAISE EXCEPTION 'setup expired'; END IF;
  PERFORM pg_temp.new_run('retired'); PERFORM pg_temp.mark_s1('retired');
  UPDATE public.project_validation_runs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = pg_temp.id('retired');
  PERFORM pg_temp.new_run('retirer'); PERFORM pg_temp.mark_s1('retirer');
  IF (SELECT terminal_reason FROM public.project_validation_runs WHERE id = pg_temp.id('retired')) <> 'lease_expired' THEN RAISE EXCEPTION 'setup retired'; END IF;
  UPDATE public.project_validation_runs SET status = 'failed', terminal_reason = 'worker_failed' WHERE id = pg_temp.id('retirer');
  PERFORM pg_temp.new_run('inflight'); PERFORM pg_temp.mark_s1('inflight');
END $$;
CREATE TEMP TABLE rb_before AS SELECT pg_temp.snapshot() AS snap, pg_temp.rev() AS rev;
DO $$
BEGIN
  IF (SELECT jsonb_array_length(snap->'ledger') FROM rb_before) <> 3
     OR NOT EXISTS (SELECT 1 FROM rb_before, jsonb_array_elements(snap->'activity') a
                     WHERE a->>'event_type' = 'status_changed' AND a->'new_value'->>'terminal_reason' = 'lease_expired') THEN
    RAISE EXCEPTION 'snapshot shape %', (SELECT snap FROM rb_before); END IF;
END $$;

\ir rollback-20261211120000-validation-authority-input-fence.sql

-- RB1
DO $$
BEGIN
  IF pg_temp.snapshot() <> (SELECT snap FROM rb_before) OR pg_temp.rev() <> (SELECT rev FROM rb_before) THEN
    RAISE EXCEPTION 'RB1 rollback changed recorded history'; END IF;
  RAISE NOTICE 'RB1 PASS rollback keeps runs, ledger refusals, change history, activity and revisions unchanged';
END $$;

-- RB2
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('authority_input_fence_ins', 'authority_input_fence_upd',
       'authority_input_fence_del', 'authority_input_fence_trunc', 'authority_input_fence_project_row', 'authority_input_revision_owner_guard_ins',
       'authority_input_revision_owner_guard_upd', 'project_validation_runs_run_fence', 'project_validation_runs_result_lock'))
     OR to_regprocedure('public.bump_authority_input_revision(uuid[])') IS NOT NULL
     OR to_regprocedure('public.authority_input_fence_trigger()') IS NOT NULL
     OR to_regprocedure('public.authority_fence_trusted_writer(oid)') IS NOT NULL
     OR to_regprocedure('public.mark_validation_inputs_read(uuid,uuid,uuid)') IS NOT NULL
     OR to_regprocedure('public.publish_validation_run(uuid,uuid,uuid,uuid,uuid,text[],text,jsonb,jsonb,jsonb,uuid[],uuid[],jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'RB2 S1 objects remain'; END IF;
  IF NOT has_function_privilege('service_role', 'public.mark_validation_inputs_read(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.publish_validation_run(uuid,uuid,uuid,timestamptz,uuid,text[],text,jsonb,jsonb,jsonb,uuid[],uuid[],jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.publish_validation_run(uuid,uuid,uuid,timestamptz,uuid,text[],text,jsonb,jsonb,jsonb,uuid[],uuid[],jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'RB2 restored grants'; END IF;
  RAISE NOTICE 'RB2 PASS fence removed; 20261210010000 signatures and grants restored';
END $$;

-- RB3 the previous application after rollback.
DO $$
DECLARE v jsonb; v_read timestamptz; v_rev bigint := pg_temp.rev(); v_legacy uuid := pg_temp.id('legacy_run');
BEGIN
  PERFORM pg_temp.override('k2');
  IF pg_temp.rev() <> v_rev THEN RAISE EXCEPTION 'RB3 inputs still bump'; END IF;
  -- The in-flight run bound under S1 publishes through the restored publisher.
  EXECUTE 'SELECT public.mark_validation_inputs_read($1, $2)' INTO v_read USING pg_temp.id('org'), pg_temp.id('project');
  EXECUTE 'SELECT public.publish_validation_run($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)' INTO v
    USING pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('inflight'), v_read, pg_temp.latest(),
      ARRAY['financial_integrity'], 'VALIDATED', '{"marker":"inflight"}'::jsonb,
      '{"findings_count":0,"critical_count":0,"warning_count":0,"info_count":0}'::jsonb, '[]'::jsonb,
      ARRAY[]::uuid[], pg_temp.open_ids(), pg_temp.event('inflight');
  IF v->>'status' <> 'published' THEN RAISE EXCEPTION 'RB3 in-flight run %', v; END IF;
  -- The 20261210010000-era server path also completes runs directly (as in PB13).
  PERFORM pg_temp.new_run('legacy_run');
  SET LOCAL ROLE service_role;
  UPDATE public.project_validation_runs SET status = 'complete', completed_at = clock_timestamp() WHERE id = v_legacy;
  RESET ROLE;
  RAISE NOTICE 'RB3 PASS previous application works after rollback, including a run in flight at the rollback';
END $$;

-- RB4 re-apply.
\ir ../../supabase/migrations/20261211120000_validation_authority_input_fence.sql
DO $$
DECLARE v jsonb; v_rev bigint := pg_temp.rev();
BEGIN
  PERFORM pg_temp.override('k3');
  IF pg_temp.rev() <> v_rev + 1 THEN RAISE EXCEPTION 'RB4 fence not restored'; END IF;
  PERFORM pg_temp.new_run('reapplied');
  v := pg_temp.mark_s1('reapplied');
  IF (v->>'inputs_authority_revision')::bigint <> v_rev + 1 OR (v->>'inputs_publication_run_id')::uuid <> pg_temp.id('inflight') THEN
    RAISE EXCEPTION 'RB4 binding %', v; END IF;
  v := pg_temp.publish_s1('reapplied');
  IF v->>'status' <> 'published' THEN RAISE EXCEPTION 'RB4 publish %', v; END IF;
  IF (SELECT count(*) FROM public.project_validation_runs WHERE project_id = pg_temp.id('project') AND status = 'complete' AND inputs_authority_revision IS NULL) <> 1 THEN
    RAISE EXCEPTION 'RB4 rollback-era completions'; END IF;
  RAISE NOTICE 'RB4 PASS migration re-applies after rollback; rollback-era completions stay as recorded';
END $$;

ROLLBACK;
