-- S1 qualification: authority-input revision and completion fence
-- (20261211120000_validation_authority_input_fence). DISPOSABLE databases
-- only; rolls back. Every write that models the application runs as
-- service_role (the server's role); only fixtures and clock manipulation run
-- as the table owner. Each case asserts persisted state.
--
-- IF1  every inventory table bumps exactly the projects it maps to (insert,
--      update, delete, document move across projects, phase and organization
--      reassignment); labels and publication outputs do not bump.
-- IF2  a rolled-back input write leaves the revision unchanged.
-- IF3  binding: once, database clock, current revision, latest publication,
--      lease; cross-project and cross-organization refusal; binding, lease,
--      identity, revision and completion are database-owned.
-- IF4  publication does not bump (no self-invalidation); a legacy finding is
--      carried; the legacy run is untouched; the next run binds the publication.
-- IF5  an input written during execution: refused_inputs_changed; findings,
--      evidence, resolutions, project state and activity preserved; the
--      refusal replays; a fresh attempt publishes.
-- IF6  an anchor recorded during execution (#332 record_document_fact_anchor).
-- IF7  other projects' and other organizations' inputs do not fence this one.
-- IF8  a publication committed after binding refuses the run
--      (validation_summary_json is read back as an input); #334 superseded
--      ordering kept.
-- IF9  stale worker: lease lost (wrong or no token) records nothing; lease
--      expired records refused_lease_expired.
-- IF10 expired leases are retired at the next binding, with an activity event;
--      the retired worker cannot publish.
-- IF11 a running run from before the fence (unbound) cannot publish.
-- IF12 completed runs are final for the server role.
-- IF13 execution grants.
-- IF14 TRUNCATE of an inventory table bumps every project.
-- IF15 terminal outcome: the server records only worker_failed on its own
--      running run; database-decided reasons cannot be written, and a run with
--      a recorded terminal reason cannot be reopened or relabelled. A run
--      from before the fence fails as the previous application fails it.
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

CREATE TEMP TABLE if_ids (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO if_ids(k) SELECT unnest(ARRAY['org', 'org2', 'project', 'project_q', 'project_r', 'project_m', 'actor', 'actor2',
  'doc_p', 'doc_p2', 'doc_q', 'doc_r', 'doc_move', 'doc_new', 'run_legacy', 'run_unbound', 'f_legacy', 'f_new',
  'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o']);
CREATE FUNCTION pg_temp.id(p_k text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM if_ids WHERE k = p_k $$;
CREATE FUNCTION pg_temp.rev(p_k text) RETURNS bigint LANGUAGE sql AS $$
  SELECT authority_input_revision FROM public.projects WHERE id = pg_temp.id(p_k) $$;
CREATE FUNCTION pg_temp.tok(p_k text) RETURNS uuid LANGUAGE sql AS $$
  SELECT lease_token FROM public.project_validation_runs WHERE id = pg_temp.id(p_k) $$;
-- Execute as the server role.
CREATE FUNCTION pg_temp.svc(p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  SET LOCAL ROLE service_role;
  IF p_sql ILIKE 'SELECT%' THEN EXECUTE p_sql INTO v; ELSE EXECUTE p_sql; END IF;
  RESET ROLE;
  RETURN v;
END $$;
-- The refusal a statement raises (SQLSTATE: message), or 'ok'.
CREATE FUNCTION pg_temp.refusal(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.svc(p_sql);
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ': ' || SQLERRM;
END $$;
CREATE FUNCTION pg_temp.owner_refusal(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || ': ' || SQLERRM;
END $$;

-- The application's run creation and binding (service_role).
CREATE FUNCTION pg_temp.new_run(p_k text, p_project text DEFAULT 'project') RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.svc(format(
    'INSERT INTO public.project_validation_runs(id, project_id, triggered_by, triggered_by_user_id, rule_version, status) VALUES (%L, %L, %L, %L, %L, %L)',
    pg_temp.id(p_k), pg_temp.id(p_project), 'manual', pg_temp.id('actor'), '1.0.0', 'running')) $$;
CREATE FUNCTION pg_temp.mark(p_k text, p_project text DEFAULT 'project', p_org text DEFAULT 'org') RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.svc(format('SELECT public.mark_validation_inputs_read(%L::uuid, %L::uuid, %L::uuid)',
    pg_temp.id(p_org), pg_temp.id(p_project), pg_temp.id(p_k))) $$;
-- The application's publication of project P (service_role). It reads the
-- latest publication and holds every open finding it does not republish.
CREATE FUNCTION pg_temp.publish_sql(p_k text, p_token uuid, p_findings jsonb DEFAULT '[]'::jsonb, p_org text DEFAULT 'org')
RETURNS text LANGUAGE sql AS $$
  SELECT format('SELECT public.publish_validation_run(%L::uuid, %L::uuid, %L::uuid, %L::uuid, %L::uuid, %L::text[], %L, %L::jsonb, %L::jsonb, %L::jsonb, %L::uuid[], %L::uuid[], %L::jsonb)',
    pg_temp.id(p_org), pg_temp.id('project'), pg_temp.id(p_k), p_token,
    (SELECT run_id FROM public.project_validation_publications WHERE project_id = pg_temp.id('project') AND outcome = 'published'
      ORDER BY decided_at DESC, run_id DESC LIMIT 1),
    ARRAY['financial_integrity'], 'BLOCKED', jsonb_build_object('marker', p_k),
    '{"findings_count":1,"critical_count":1,"warning_count":0,"info_count":0}', p_findings::text, ARRAY[]::uuid[],
    ARRAY(SELECT id FROM public.project_validation_findings WHERE project_id = pg_temp.id('project') AND status = 'open'),
    jsonb_build_array(jsonb_build_object('entity_type', 'project_validation_run', 'entity_id', pg_temp.id(p_k),
      'event_type', 'validation_run_completed', 'new_value', jsonb_build_object('status', 'BLOCKED')))::text) $$;
CREATE FUNCTION pg_temp.publish(p_k text, p_token uuid, p_findings jsonb DEFAULT '[]'::jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.svc(pg_temp.publish_sql(p_k, p_token, p_findings)) $$;
-- Project P's published state and history, without the ledger and runs.
CREATE FUNCTION pg_temp.state() RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'findings', (SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id) FROM public.project_validation_findings f WHERE f.project_id = pg_temp.id('project')),
    'evidence', (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.project_validation_evidence e
                  JOIN public.project_validation_findings f ON f.id = e.finding_id WHERE f.project_id = pg_temp.id('project')),
    'project', (SELECT to_jsonb(p) - 'updated_at' FROM public.projects p WHERE p.id = pg_temp.id('project')),
    'changes', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.run_id, c.finding_id) FROM public.project_validation_publication_changes c
                 JOIN public.project_validation_runs r ON r.id = c.run_id WHERE r.project_id = pg_temp.id('project')),
    'activity', (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM public.activity_events a WHERE a.project_id = pg_temp.id('project'))) $$;
CREATE FUNCTION pg_temp.ledger_count() RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM public.project_validation_publications WHERE project_id = pg_temp.id('project') $$;

-- Fixtures (table owner).
INSERT INTO public.organizations(id, name) VALUES (pg_temp.id('org'), 'fence org'), (pg_temp.id('org2'), 'other tenant');
INSERT INTO public.projects(id, organization_id, name) VALUES
  (pg_temp.id('project'), pg_temp.id('org'), 'fenced project'),
  (pg_temp.id('project_q'), pg_temp.id('org'), 'sibling project'),
  (pg_temp.id('project_r'), pg_temp.id('org2'), 'other tenant project'),
  (pg_temp.id('project_m'), pg_temp.id('org'), 'reassigned project');
INSERT INTO auth.users(id) VALUES (pg_temp.id('actor')), (pg_temp.id('actor2'));
INSERT INTO public.user_profiles(id, organization_id, role) VALUES
  (pg_temp.id('actor'), pg_temp.id('org'), 'member'), (pg_temp.id('actor2'), pg_temp.id('org2'), 'member');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type) VALUES
  (pg_temp.id('doc_p'), pg_temp.id('org'), pg_temp.id('project'), 'invoice', 'if/doc_p', 'invoice'),
  (pg_temp.id('doc_p2'), pg_temp.id('org'), pg_temp.id('project'), 'contract', 'if/doc_p2', 'contract'),
  (pg_temp.id('doc_move'), pg_temp.id('org'), pg_temp.id('project'), 'misfiled', 'if/doc_move', 'invoice'),
  (pg_temp.id('doc_q'), pg_temp.id('org'), pg_temp.id('project_q'), 'sibling invoice', 'if/doc_q', 'invoice'),
  (pg_temp.id('doc_r'), pg_temp.id('org2'), pg_temp.id('project_r'), 'tenant invoice', 'if/doc_r', 'invoice');
-- A run completed before the fence, with an open finding and its evidence.
INSERT INTO public.project_validation_runs(id, project_id, triggered_by, rule_version, status, completed_at) VALUES
  (pg_temp.id('run_legacy'), pg_temp.id('project'), 'manual', '1.0.0', 'complete', clock_timestamp() - interval '1 hour');
INSERT INTO public.project_validation_findings(id, run_id, project_id, rule_id, check_key, category, severity, status, subject_type, subject_id) VALUES
  (pg_temp.id('f_legacy'), pg_temp.id('run_legacy'), pg_temp.id('project'), 'FINANCIAL_NTE_EXCEEDED', 'FINANCIAL_NTE_EXCEEDED:p',
   'financial_integrity', 'critical', 'open', 'project', 'p');
INSERT INTO public.project_validation_evidence(finding_id, evidence_type, note) VALUES (pg_temp.id('f_legacy'), 'fact', 'legacy evidence');
-- A run started before the fence and still running (unbound, unleased).
INSERT INTO public.project_validation_runs(id, project_id, triggered_by, triggered_by_user_id, rule_version, status) VALUES
  (pg_temp.id('run_unbound'), pg_temp.id('project'), 'manual', pg_temp.id('actor'), '1.0.0', 'running');
CREATE TEMP TABLE if_legacy AS SELECT to_jsonb(r) AS row FROM public.project_validation_runs r WHERE r.id = pg_temp.id('run_legacy');

-- IF1 inventory.
DO $$
DECLARE
  v_case record;
  v_before jsonb;
  v_after jsonb;
  v_expected jsonb;
  v_keys text[] := ARRAY['project', 'project_q', 'project_r', 'project_m'];
  v_k text;
  v_sha text := repeat('ab', 32);
BEGIN
  FOR v_case IN SELECT * FROM (VALUES
    (1, format('INSERT INTO public.documents(id, organization_id, project_id, name, storage_path) VALUES (%L, %L, %L, %L, %L)',
       pg_temp.id('doc_new'), pg_temp.id('org'), pg_temp.id('project'), 'new', 'if/new'), ARRAY['project']),
    (2, format('UPDATE public.documents SET name = %L WHERE id = %L', 'renamed', pg_temp.id('doc_new')), ARRAY['project']),
    (3, format('UPDATE public.documents SET project_id = %L WHERE id = %L', pg_temp.id('project_q'), pg_temp.id('doc_move')), ARRAY['project', 'project_q']),
    (4, format('INSERT INTO public.document_relationships(project_id, source_document_id, target_document_id, relationship_type) VALUES (%L, %L, %L, %L)',
       pg_temp.id('project'), pg_temp.id('doc_p'), pg_temp.id('doc_p2'), 'supports'), ARRAY['project']),
    (5, format('DELETE FROM public.document_relationships WHERE project_id = %L', pg_temp.id('project')), ARRAY['project']),
    (6, format('INSERT INTO public.invoice_line_rate_links(organization_id, project_id, invoice_document_id, invoice_line_subject_id, contract_document_id, contract_rate_row_id, actor_id) VALUES (%L, %L, %L, %L, %L, %L, %L)',
       pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('doc_p'), 'line-1', pg_temp.id('doc_p2'), 'rate-1', pg_temp.id('actor')), ARRAY['project']),
    (7, format('INSERT INTO public.project_validation_rule_state(project_id, rule_id) VALUES (%L, %L)', pg_temp.id('project'), 'FINANCIAL_NTE_EXCEEDED'), ARRAY['project']),
    (8, format('INSERT INTO public.contract_upload_guidance(organization_id, project_id, document_id, rate_schedule_included) VALUES (%L, %L, %L, %L)',
       pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('doc_p2'), 'yes'), ARRAY['project']),
    (9, format('INSERT INTO public.transaction_data_datasets(document_id, project_id) VALUES (%L, %L)', pg_temp.id('doc_p'), pg_temp.id('project')), ARRAY['project']),
    (10, format('UPDATE public.transaction_data_datasets SET project_id = %L WHERE document_id = %L', pg_temp.id('project_q'), pg_temp.id('doc_p')), ARRAY['project', 'project_q']),
    (11, format('INSERT INTO public.transaction_data_rows(organization_id, project_id, document_id) VALUES (%L, %L, %L)',
       pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('doc_p')), ARRAY['project']),
    (12, format('INSERT INTO public.document_extractions(organization_id, document_id, data) VALUES (%L, %L, %L)',
       pg_temp.id('org'), pg_temp.id('doc_p'), '{"fields":{}}'), ARRAY['project']),
    (13, format('INSERT INTO public.document_fact_overrides(organization_id, document_id, field_key, value_json, action_type, created_by) VALUES (%L, %L, %L, %L, %L, %L)',
       pg_temp.id('org'), pg_temp.id('doc_p'), 'billed_amount', '100', 'add', pg_temp.id('actor')), ARRAY['project']),
    (14, format('UPDATE public.document_fact_overrides SET value_json = %L WHERE document_id = %L', '101', pg_temp.id('doc_p')), ARRAY['project']),
    (15, format('INSERT INTO public.document_fact_reviews(organization_id, document_id, field_key, review_status, reviewed_by) VALUES (%L, %L, %L, %L, %L)',
       pg_temp.id('org'), pg_temp.id('doc_p'), 'billed_amount', 'confirmed', pg_temp.id('actor')), ARRAY['project']),
    (16, format('SELECT to_jsonb(a) FROM public.record_document_fact_anchor(%L, %L, %L, %L, NULL, %L, 1, 1, %L, %L, NULL, NULL, NULL) a',
       pg_temp.id('org'), pg_temp.id('doc_p'), pg_temp.id('actor'), 'billed_amount', 'text', 'snippet', 'quote'), ARRAY['project']),
    (17, format('INSERT INTO public.extraction_source_artifacts(organization_id, source_document_id, source_sha256, storage_object_version, media_type_sniffed, byte_length) VALUES (%L, %L, %L, %L, %L, %L)',
       pg_temp.id('org'), pg_temp.id('doc_p'), v_sha, 'v1', 'application/pdf', 10), ARRAY['project']),
    (18, format('INSERT INTO public.human_fact_assertions(organization_id, fact_key, source_binding, actor_id, reason, status, source_document_id) VALUES (%L, %L, %L, %L, %L, %L, %L)',
       pg_temp.id('org'), 'invoice.total', 'domain_assertion', pg_temp.id('actor'), 'operator statement', 'active', pg_temp.id('doc_p')), ARRAY['project']),
    (19, format('UPDATE public.projects SET validation_phase = %L WHERE id = %L', 'execution', pg_temp.id('project')), ARRAY['project']),
    (20, format('UPDATE public.projects SET organization_id = %L WHERE id = %L', pg_temp.id('org2'), pg_temp.id('project_m')), ARRAY['project_m']),
    (21, format('UPDATE public.projects SET name = %L WHERE id = %L', 'label only', pg_temp.id('project')), ARRAY[]::text[]),
    (22, format('UPDATE public.projects SET validation_status = %L, validation_summary_json = %L WHERE id = %L', 'BLOCKED', '{"output":true}', pg_temp.id('project_q')), ARRAY[]::text[]),
    (23, format('INSERT INTO public.activity_events(organization_id, project_id, entity_type, entity_id, event_type, new_value) VALUES (%L, %L, %L, %L, %L, %L)',
       pg_temp.id('org'), pg_temp.id('project_q'), 'project', pg_temp.id('project_q'), 'status_changed', '{}'), ARRAY[]::text[]),
    (24, format('UPDATE public.project_validation_findings SET actual = %L WHERE id = %L', 'output', pg_temp.id('f_legacy')), ARRAY[]::text[])
  ) AS t(n, sql, bumped) ORDER BY n LOOP
    SELECT jsonb_object_agg(k, pg_temp.rev(k)) INTO v_before FROM unnest(v_keys) k;
    PERFORM pg_temp.svc(v_case.sql);
    SELECT jsonb_object_agg(k, pg_temp.rev(k)) INTO v_after FROM unnest(v_keys) k;
    SELECT jsonb_object_agg(k, (v_before->>k)::bigint + CASE WHEN k = ANY (v_case.bumped) THEN 1 ELSE 0 END) INTO v_expected FROM unnest(v_keys) k;
    IF v_after <> v_expected THEN
      RAISE EXCEPTION 'IF1 case %: revisions % expected % (%)', v_case.n, v_after, v_expected, v_case.sql;
    END IF;
  END LOOP;
  -- The fence covers exactly the derived inventory (pinned in TypeScript by
  -- lib/validator/validationAuthorityInputInventory.test.ts).
  IF (SELECT array_agg(DISTINCT c.relname::text ORDER BY c.relname::text) FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
       WHERE tg.tgname = 'authority_input_fence_ins') <> ARRAY['contract_upload_guidance', 'document_extractions', 'document_fact_anchors',
         'document_fact_overrides', 'document_fact_reviews', 'document_relationships', 'documents', 'extraction_source_artifacts',
         'human_fact_assertions', 'invoice_line_rate_links', 'project_validation_rule_state', 'transaction_data_datasets', 'transaction_data_rows'] THEN
    RAISE EXCEPTION 'IF1 fenced tables drifted';
  END IF;
  RAISE NOTICE 'IF1 PASS every inventory write bumps exactly its projects; labels and outputs do not';
END $$;

-- IF2 a rolled-back input write changes nothing.
DO $$
DECLARE v_before bigint := pg_temp.rev('project');
BEGIN
  BEGIN
    PERFORM pg_temp.svc(format('INSERT INTO public.document_fact_overrides(organization_id, document_id, field_key, value_json, action_type, created_by) VALUES (%L, %L, %L, %L, %L, %L)',
      pg_temp.id('org'), pg_temp.id('doc_p'), 'rolled_back', '1', 'add', pg_temp.id('actor')));
    IF pg_temp.rev('project') <> v_before + 1 THEN RAISE EXCEPTION 'IF2 no bump in the writer transaction'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'if2_abort';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'if2_abort' THEN RAISE; END IF;
  END;
  IF pg_temp.rev('project') <> v_before THEN RAISE EXCEPTION 'IF2 rolled-back write bumped'; END IF;
  RAISE NOTICE 'IF2 PASS the bump commits or rolls back with its input write';
END $$;

-- IF3 binding.
DO $$
DECLARE v jsonb; v_r text;
BEGIN
  PERFORM pg_temp.new_run('a');
  v := pg_temp.mark('a');
  IF (v->>'inputs_authority_revision')::bigint <> pg_temp.rev('project') OR v->>'lease_token' IS NULL
     OR v ? 'inputs_publication_run_id' AND v->>'inputs_publication_run_id' IS NOT NULL
     OR (v->>'inputs_read_at')::timestamptz > clock_timestamp()
     OR (v->>'lease_expires_at')::timestamptz <> (v->>'inputs_read_at')::timestamptz + interval '15 minutes' THEN
    RAISE EXCEPTION 'IF3 binding %', v; END IF;
  IF (SELECT lease_token FROM public.project_validation_runs WHERE id = pg_temp.id('a')) <> (v->>'lease_token')::uuid THEN
    RAISE EXCEPTION 'IF3 binding not persisted'; END IF;
  v_r := pg_temp.refusal(format('SELECT public.mark_validation_inputs_read(%L::uuid, %L::uuid, %L::uuid)', pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('a')));
  IF v_r <> '55000: validation_run_not_bindable' THEN RAISE EXCEPTION 'IF3 rebind %', v_r; END IF;
  PERFORM pg_temp.new_run('b');
  v_r := pg_temp.refusal(format('SELECT public.mark_validation_inputs_read(%L::uuid, %L::uuid, %L::uuid)', pg_temp.id('org'), pg_temp.id('project_q'), pg_temp.id('b')));
  IF v_r <> '55000: validation_run_not_bindable' THEN RAISE EXCEPTION 'IF3 cross-project bind %', v_r; END IF;
  v_r := pg_temp.refusal(format('SELECT public.mark_validation_inputs_read(%L::uuid, %L::uuid, %L::uuid)', pg_temp.id('org2'), pg_temp.id('project'), pg_temp.id('b')));
  IF v_r <> '42501: validation_project_organization_mismatch' THEN RAISE EXCEPTION 'IF3 cross-organization bind %', v_r; END IF;
  IF (SELECT inputs_read_at FROM public.project_validation_runs WHERE id = pg_temp.id('b')) IS NOT NULL THEN
    RAISE EXCEPTION 'IF3 refused bind wrote'; END IF;
  -- Database-owned: binding, lease, identity, revision and completion.
  FOREACH v_r IN ARRAY ARRAY[
    pg_temp.refusal(format('INSERT INTO public.project_validation_runs(project_id, triggered_by, rule_version, status, lease_token) VALUES (%L, %L, %L, %L, %L)',
      pg_temp.id('project'), 'manual', '1.0.0', 'running', gen_random_uuid())),
    pg_temp.refusal(format('UPDATE public.project_validation_runs SET lease_expires_at = clock_timestamp() + interval %L WHERE id = %L', '1 day', pg_temp.id('a'))),
    pg_temp.refusal(format('UPDATE public.project_validation_runs SET inputs_read_at = clock_timestamp() WHERE id = %L', pg_temp.id('b'))),
    pg_temp.refusal(format('UPDATE public.project_validation_runs SET project_id = %L WHERE id = %L', pg_temp.id('project_q'), pg_temp.id('b'))),
    pg_temp.refusal(format('UPDATE public.project_validation_runs SET inputs_snapshot_hash = %L WHERE id = %L', 'forged', pg_temp.id('b'))),
    pg_temp.refusal(format('UPDATE public.project_validation_runs SET status = %L WHERE id = %L', 'complete', pg_temp.id('b'))),
    pg_temp.refusal(format('INSERT INTO public.project_validation_runs(project_id, triggered_by, rule_version, status) VALUES (%L, %L, %L, %L)',
      pg_temp.id('project'), 'manual', '1.0.0', 'complete')),
    pg_temp.refusal(format('UPDATE public.projects SET authority_input_revision = authority_input_revision + 100 WHERE id = %L', pg_temp.id('project'))),
    pg_temp.refusal(format('INSERT INTO public.projects(organization_id, name, authority_input_revision) VALUES (%L, %L, 7)', pg_temp.id('org'), 'forged'))] LOOP
    IF v_r NOT LIKE '42501: %' THEN RAISE EXCEPTION 'IF3 server-role write not refused as database-owned: %', v_r; END IF;
  END LOOP;
  v_r := pg_temp.refusal(format('UPDATE public.project_validation_runs SET inputs_authority_revision = 0 WHERE id = %L', pg_temp.id('a')));
  IF v_r <> '23001: validation run input binding is immutable' THEN RAISE EXCEPTION 'IF3 rebinding revision %', v_r; END IF;
  v_r := pg_temp.owner_refusal(format('UPDATE public.projects SET authority_input_revision = 0 WHERE id = %L', pg_temp.id('project')));
  IF v_r <> '23001: project authority input revision only increases' THEN RAISE EXCEPTION 'IF3 revision decrease %', v_r; END IF;
  v_r := pg_temp.owner_refusal(format('UPDATE public.project_validation_runs SET status = %L WHERE id = %L', 'complete', pg_temp.id('b')));
  IF v_r <> '23001: validation run cannot complete without a bound inputs authority revision' THEN RAISE EXCEPTION 'IF3 unbound completion %', v_r; END IF;
  -- The server may still create, fail and stamp its own running runs.
  IF pg_temp.refusal(format('UPDATE public.project_validation_runs SET status = %L, completed_at = clock_timestamp(), terminal_reason = %L WHERE id = %L',
       'failed', 'worker_failed', pg_temp.id('b'))) <> 'ok' THEN RAISE EXCEPTION 'IF3 server cannot fail its run'; END IF;
  RAISE NOTICE 'IF3 PASS run binds once under the database clock and current revision; binding, lease, identity, revision and completion are database-owned';
END $$;

-- IF4 publication does not bump; a legacy finding is carried; the legacy run is untouched.
DO $$
DECLARE v jsonb; v_rev bigint := pg_temp.rev('project');
BEGIN
  v := pg_temp.publish('a', pg_temp.tok('a'), jsonb_build_array(jsonb_build_object('ordinal', 0, 'id', pg_temp.id('f_legacy'),
    'existing_finding_id', pg_temp.id('f_legacy'), 'rule_id', 'FINANCIAL_NTE_EXCEEDED', 'check_key', 'FINANCIAL_NTE_EXCEEDED:p',
    'category', 'financial_integrity', 'severity', 'critical', 'status', 'open', 'subject_type', 'project', 'subject_id', 'p',
    'evidence', '[{"evidence_type":"fact","note":"fenced evidence"}]'::jsonb)));
  IF v->>'status' <> 'published' OR (v->>'inputs_authority_revision')::bigint <> v_rev THEN RAISE EXCEPTION 'IF4 publish %', v; END IF;
  IF pg_temp.rev('project') <> v_rev THEN RAISE EXCEPTION 'IF4 publication bumped the revision'; END IF;
  IF (SELECT inputs_authority_revision || '/' || decided_authority_revision FROM public.project_validation_publications WHERE run_id = pg_temp.id('a'))
     <> v_rev || '/' || v_rev THEN RAISE EXCEPTION 'IF4 ledger revisions'; END IF;
  IF (SELECT status || coalesce(lease_expires_at::text, 'released') FROM public.project_validation_runs WHERE id = pg_temp.id('a')) <> 'completereleased' THEN
    RAISE EXCEPTION 'IF4 run'; END IF;
  IF (SELECT change_kind || previous_run_id::text FROM public.project_validation_publication_changes WHERE run_id = pg_temp.id('a') AND finding_id = pg_temp.id('f_legacy'))
     <> 'carried' || pg_temp.id('run_legacy')::text THEN RAISE EXCEPTION 'IF4 legacy finding not carried'; END IF;
  IF (SELECT to_jsonb(r) FROM public.project_validation_runs r WHERE r.id = pg_temp.id('run_legacy')) <> (SELECT row FROM if_legacy) THEN
    RAISE EXCEPTION 'IF4 legacy run rewritten'; END IF;
  -- Downstream synchronization writes outputs only.
  v := public.claim_validation_downstream(pg_temp.id('a'), 'request', 900);
  PERFORM public.record_validation_downstream_outcome(pg_temp.id('a'), (v->>'claim_token')::uuid, 'complete', NULL);
  IF pg_temp.rev('project') <> v_rev THEN RAISE EXCEPTION 'IF4 downstream bumped the revision'; END IF;
  -- The next run binds this publication as the summary it reads.
  PERFORM pg_temp.new_run('c');
  IF (pg_temp.mark('c')->>'inputs_publication_run_id')::uuid <> pg_temp.id('a') THEN RAISE EXCEPTION 'IF4 publication not bound'; END IF;
  RAISE NOTICE 'IF4 PASS publication and synchronization never bump; legacy findings carry; legacy runs untouched';
END $$;

-- IF5 an input written during execution refuses the publication; nothing published changes.
DO $$
DECLARE v jsonb; v_before jsonb; v_rev bigint; v_ledger bigint;
BEGIN
  v_rev := pg_temp.rev('project');
  PERFORM pg_temp.svc(format('INSERT INTO public.document_fact_overrides(organization_id, document_id, field_key, value_json, action_type, created_by) VALUES (%L, %L, %L, %L, %L, %L)',
    pg_temp.id('org'), pg_temp.id('doc_p'), 'contract_ceiling', '5000', 'correct', pg_temp.id('actor')));
  v_before := pg_temp.state();
  v_ledger := pg_temp.ledger_count();
  v := pg_temp.publish('c', pg_temp.tok('c'));
  IF v->>'status' <> 'refused_inputs_changed' OR (v->>'inputs_authority_revision')::bigint <> v_rev
     OR (v->>'current_authority_revision')::bigint <> v_rev + 1 OR v->>'superseded_by_run_id' IS NOT NULL THEN
    RAISE EXCEPTION 'IF5 %', v; END IF;
  IF pg_temp.state() <> v_before THEN RAISE EXCEPTION 'IF5 refusal changed published state'; END IF;
  IF pg_temp.ledger_count() <> v_ledger + 1
     OR (SELECT outcome || inputs_authority_revision || '/' || decided_authority_revision || coalesce(downstream_status, 'none')
           FROM public.project_validation_publications WHERE run_id = pg_temp.id('c'))
        <> 'refused_inputs_changed' || v_rev || '/' || (v_rev + 1) || 'none' THEN
    RAISE EXCEPTION 'IF5 ledger %', (SELECT to_jsonb(l) FROM public.project_validation_publications l WHERE run_id = pg_temp.id('c')); END IF;
  IF (SELECT status || terminal_reason FROM public.project_validation_runs WHERE id = pg_temp.id('c')) <> 'failedinputs_changed' THEN
    RAISE EXCEPTION 'IF5 run'; END IF;
  -- Exact replay of the refusal.
  v := pg_temp.publish('c', pg_temp.tok('c'));
  IF v->>'status' <> 'refused_inputs_changed' OR pg_temp.ledger_count() <> v_ledger + 1 OR pg_temp.state() <> v_before THEN
    RAISE EXCEPTION 'IF5 replay %', v; END IF;
  -- The re-execution binds the new revision and publishes.
  PERFORM pg_temp.new_run('d');
  PERFORM pg_temp.mark('d');
  v := pg_temp.publish('d', pg_temp.tok('d'));
  IF v->>'status' <> 'published' OR (v->>'inputs_authority_revision')::bigint <> v_rev + 1 THEN RAISE EXCEPTION 'IF5 re-execution %', v; END IF;
  RAISE NOTICE 'IF5 PASS an input change during execution is refused and preserves published state; the refusal replays; re-execution publishes';
END $$;

-- IF6 an anchor recorded during execution (the #332 boundary bumps through the fence).
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.new_run('e');
  PERFORM pg_temp.mark('e');
  PERFORM pg_temp.svc(format('SELECT to_jsonb(a) FROM public.record_document_fact_anchor(%L, %L, %L, %L, NULL, %L, 2, 2, %L, %L, NULL, NULL, NULL) a',
    pg_temp.id('org'), pg_temp.id('doc_p'), pg_temp.id('actor'), 'contract_ceiling', 'text', 'ceiling', 'Not to exceed $5,000'));
  v := pg_temp.publish('e', pg_temp.tok('e'));
  IF v->>'status' <> 'refused_inputs_changed' THEN RAISE EXCEPTION 'IF6 %', v; END IF;
  RAISE NOTICE 'IF6 PASS an anchor recorded during execution refuses the publication';
END $$;

-- IF7 isolation: other projects' and other organizations' inputs do not fence this project.
DO $$
DECLARE v jsonb; v_rev bigint;
BEGIN
  PERFORM pg_temp.new_run('f');
  PERFORM pg_temp.mark('f');
  v_rev := pg_temp.rev('project');
  PERFORM pg_temp.svc(format('INSERT INTO public.document_fact_overrides(organization_id, document_id, field_key, value_json, action_type, created_by) VALUES (%L, %L, %L, %L, %L, %L)',
    pg_temp.id('org'), pg_temp.id('doc_q'), 'billed_amount', '1', 'add', pg_temp.id('actor')));
  PERFORM pg_temp.svc(format('INSERT INTO public.document_fact_overrides(organization_id, document_id, field_key, value_json, action_type, created_by) VALUES (%L, %L, %L, %L, %L, %L)',
    pg_temp.id('org2'), pg_temp.id('doc_r'), 'billed_amount', '1', 'add', pg_temp.id('actor2')));
  IF pg_temp.rev('project') <> v_rev THEN RAISE EXCEPTION 'IF7 foreign input bumped this project'; END IF;
  -- A publication naming another organization is refused before anything is recorded.
  IF pg_temp.refusal(pg_temp.publish_sql('f', pg_temp.tok('f'), '[]'::jsonb, 'org2')) <> '42501: validation_project_organization_mismatch' THEN
    RAISE EXCEPTION 'IF7 cross-organization publish'; END IF;
  v := pg_temp.publish('f', pg_temp.tok('f'));
  IF v->>'status' <> 'published' THEN RAISE EXCEPTION 'IF7 %', v; END IF;
  RAISE NOTICE 'IF7 PASS cross-project and cross-organization isolation';
END $$;

-- IF8 a publication committed after binding refuses the run; #334 superseded ordering kept.
DO $$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.new_run('g'); PERFORM pg_temp.mark('g');
  PERFORM pg_temp.new_run('h'); PERFORM pg_temp.mark('h');
  -- g read first and publishes first; h read the summary g replaced.
  IF pg_temp.publish('g', pg_temp.tok('g'))->>'status' <> 'published' THEN RAISE EXCEPTION 'IF8 g'; END IF;
  v := pg_temp.publish('h', pg_temp.tok('h'));
  IF v->>'status' <> 'refused_inputs_changed' OR (v->>'superseded_by_run_id')::uuid <> pg_temp.id('g') THEN RAISE EXCEPTION 'IF8 h %', v; END IF;
  -- i reads before j; j publishes first; i is superseded (#334 ordering).
  PERFORM pg_temp.new_run('i'); PERFORM pg_temp.mark('i');
  PERFORM pg_temp.new_run('j'); PERFORM pg_temp.mark('j');
  IF pg_temp.publish('j', pg_temp.tok('j'))->>'status' <> 'published' THEN RAISE EXCEPTION 'IF8 j'; END IF;
  v := pg_temp.publish('i', pg_temp.tok('i'));
  IF v->>'status' <> 'refused_superseded' OR (v->>'superseded_by_run_id')::uuid <> pg_temp.id('j') THEN RAISE EXCEPTION 'IF8 i %', v; END IF;
  IF (SELECT terminal_reason FROM public.project_validation_runs WHERE id = pg_temp.id('i')) <> 'superseded' THEN RAISE EXCEPTION 'IF8 i reason'; END IF;
  RAISE NOTICE 'IF8 PASS publication identity fences the read-back summary; superseded ordering unchanged';
END $$;

-- IF9 stale worker.
DO $$
DECLARE v jsonb; v_before jsonb; v_ledger bigint; v_r text;
BEGIN
  DELETE FROM if_ids WHERE k IN ('a2', 'b2');
  INSERT INTO if_ids(k) VALUES ('a2'), ('b2');
  PERFORM pg_temp.new_run('a2'); PERFORM pg_temp.mark('a2');
  v_before := pg_temp.state(); v_ledger := pg_temp.ledger_count();
  FOREACH v_r IN ARRAY ARRAY[pg_temp.refusal(pg_temp.publish_sql('a2', gen_random_uuid())), pg_temp.refusal(pg_temp.publish_sql('a2', NULL))] LOOP
    IF v_r <> '55000: validation_run_lease_lost' THEN RAISE EXCEPTION 'IF9 lease lost %', v_r; END IF;
  END LOOP;
  IF pg_temp.ledger_count() <> v_ledger OR pg_temp.state() <> v_before
     OR (SELECT status FROM public.project_validation_runs WHERE id = pg_temp.id('a2')) <> 'running' THEN
    RAISE EXCEPTION 'IF9 a worker without the lease recorded something'; END IF;
  -- The owner's lease ends (owner fixture: move the clock).
  UPDATE public.project_validation_runs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = pg_temp.id('a2');
  v := pg_temp.publish('a2', pg_temp.tok('a2'));
  IF v->>'status' <> 'refused_lease_expired' THEN RAISE EXCEPTION 'IF9 expired %', v; END IF;
  IF pg_temp.state() <> v_before OR pg_temp.ledger_count() <> v_ledger + 1
     OR (SELECT status || terminal_reason FROM public.project_validation_runs WHERE id = pg_temp.id('a2')) <> 'failedlease_expired' THEN
    RAISE EXCEPTION 'IF9 expired state'; END IF;
  IF pg_temp.publish('a2', pg_temp.tok('a2'))->>'status' <> 'refused_lease_expired' THEN RAISE EXCEPTION 'IF9 replay'; END IF;
  RAISE NOTICE 'IF9 PASS a stale worker publishes nothing: lease lost records nothing, lease expired is recorded';
END $$;

-- IF10 expired leases are retired at the next binding; the retired worker cannot publish.
DO $$
DECLARE v jsonb; v_event record;
BEGIN
  PERFORM pg_temp.new_run('k'); PERFORM pg_temp.mark('k');
  UPDATE public.project_validation_runs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = pg_temp.id('k');
  PERFORM pg_temp.new_run('l'); PERFORM pg_temp.mark('l');
  IF (SELECT status || terminal_reason FROM public.project_validation_runs WHERE id = pg_temp.id('k')) <> 'failedlease_expired' THEN
    RAISE EXCEPTION 'IF10 not retired'; END IF;
  SELECT * INTO v_event FROM public.activity_events WHERE entity_id = pg_temp.id('k') AND event_type = 'status_changed';
  IF NOT FOUND OR v_event.changed_by IS NOT NULL OR v_event.new_value->>'terminal_reason' <> 'lease_expired'
     OR (v_event.new_value->>'retired_by_run_id')::uuid <> pg_temp.id('l') OR v_event.organization_id <> pg_temp.id('org') THEN
    RAISE EXCEPTION 'IF10 retirement event %', to_jsonb(v_event); END IF;
  IF pg_temp.refusal(pg_temp.publish_sql('k', pg_temp.tok('k'))) <> '55000: validation_run_not_running' THEN RAISE EXCEPTION 'IF10 retired worker'; END IF;
  IF EXISTS (SELECT 1 FROM public.project_validation_publications WHERE run_id = pg_temp.id('k')) THEN RAISE EXCEPTION 'IF10 retired run recorded'; END IF;
  -- Unexpired runs are never retired.
  IF (SELECT status FROM public.project_validation_runs WHERE id = pg_temp.id('l')) <> 'running' THEN RAISE EXCEPTION 'IF10 live run retired'; END IF;
  v := pg_temp.publish('l', pg_temp.tok('l'));
  IF v->>'status' <> 'published' THEN RAISE EXCEPTION 'IF10 l %', v; END IF;
  RAISE NOTICE 'IF10 PASS expired leases retired with an audit event; the retired worker cannot publish';
END $$;

-- IF11 a running run from before the fence cannot publish; it is not retired.
DO $$
DECLARE v_r text;
BEGIN
  v_r := pg_temp.refusal(pg_temp.publish_sql('run_unbound', gen_random_uuid()));
  IF v_r <> '55000: validation_inputs_unfenced' THEN RAISE EXCEPTION 'IF11 %', v_r; END IF;
  IF EXISTS (SELECT 1 FROM public.project_validation_publications WHERE run_id = pg_temp.id('run_unbound'))
     OR (SELECT status FROM public.project_validation_runs WHERE id = pg_temp.id('run_unbound')) <> 'running' THEN
    RAISE EXCEPTION 'IF11 unbound run changed'; END IF;
  RAISE NOTICE 'IF11 PASS a run that never bound its inputs cannot publish';
END $$;

-- IF12 completed runs are final for the server role (legacy and fenced alike).
DO $$
DECLARE v_r text;
BEGIN
  FOREACH v_r IN ARRAY ARRAY[
    pg_temp.refusal(format('UPDATE public.project_validation_runs SET findings_count = 99 WHERE id = %L', pg_temp.id('a'))),
    pg_temp.refusal(format('UPDATE public.project_validation_runs SET status = %L WHERE id = %L', 'failed', pg_temp.id('run_legacy'))),
    pg_temp.refusal(format('UPDATE public.project_validation_runs SET completed_at = clock_timestamp() WHERE id = %L', pg_temp.id('d')))] LOOP
    IF v_r <> '23001: completed validation run is final' THEN RAISE EXCEPTION 'IF12 %', v_r; END IF;
  END LOOP;
  IF pg_temp.refusal(format('UPDATE public.project_validation_runs SET updated_at = clock_timestamp() WHERE id = %L', pg_temp.id('a'))) <> 'ok' THEN
    RAISE EXCEPTION 'IF12 updated_at touch refused'; END IF;
  -- The application's markRunFailed filter (status = running) leaves it alone.
  IF pg_temp.refusal(format('UPDATE public.project_validation_runs SET status = %L WHERE id = %L AND status = %L', 'failed', pg_temp.id('a'), 'running')) <> 'ok' THEN
    RAISE EXCEPTION 'IF12 filtered fail refused'; END IF;
  RAISE NOTICE 'IF12 PASS completed runs are final for the server role';
END $$;

-- IF13 execution grants.
DO $$
DECLARE v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_function_privilege(v_role, 'public.bump_authority_input_revision(uuid[])', 'EXECUTE')
       OR has_function_privilege(v_role, 'public.authority_input_fence_trigger()', 'EXECUTE')
       OR has_function_privilege(v_role, 'extraction_authority_private.validation_run_lease()', 'EXECUTE') THEN
      RAISE EXCEPTION 'IF13 % executes fence internals', v_role; END IF;
  END LOOP;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_role, 'public.mark_validation_inputs_read(uuid,uuid,uuid)', 'EXECUTE')
       OR has_function_privilege(v_role, 'public.publish_validation_run(uuid,uuid,uuid,uuid,uuid,text[],text,jsonb,jsonb,jsonb,uuid[],uuid[],jsonb)', 'EXECUTE') THEN
      RAISE EXCEPTION 'IF13 % binds or publishes', v_role; END IF;
  END LOOP;
  IF to_regprocedure('public.mark_validation_inputs_read(uuid,uuid)') IS NOT NULL
     OR to_regprocedure('public.publish_validation_run(uuid,uuid,uuid,timestamptz,uuid,text[],text,jsonb,jsonb,jsonb,uuid[],uuid[],jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'IF13 unfenced signatures remain'; END IF;
  RAISE NOTICE 'IF13 PASS only the server binds and publishes; fence internals are not callable';
END $$;

-- IF14 TRUNCATE of an inventory table bumps every project.
DO $$
DECLARE v_before jsonb;
BEGIN
  SELECT jsonb_object_agg(id, authority_input_revision) INTO v_before FROM public.projects;
  TRUNCATE public.project_validation_rule_state;
  IF EXISTS (SELECT 1 FROM public.projects p WHERE p.authority_input_revision <> (v_before->>p.id::text)::bigint + 1) THEN
    RAISE EXCEPTION 'IF14 truncate'; END IF;
  RAISE NOTICE 'IF14 PASS TRUNCATE bumps every project';
END $$;

-- IF15 terminal outcome ownership.
DO $$
DECLARE v_r text; v_refused uuid; v_before jsonb;
BEGIN
  -- Database-decided reasons cannot be written by the server, on insert or update.
  v_r := pg_temp.refusal(format(
    'INSERT INTO public.project_validation_runs(id, project_id, triggered_by, rule_version, status, terminal_reason) VALUES (%L, %L, %L, %L, %L, %L)',
    pg_temp.id('m'), pg_temp.id('project'), 'manual', '1.0.0', 'failed', 'superseded'));
  IF v_r <> '42501: validation run terminal reason is database-owned' THEN RAISE EXCEPTION 'IF15 insert %', v_r; END IF;
  PERFORM pg_temp.new_run('m'); PERFORM pg_temp.mark('m');
  FOREACH v_r IN ARRAY ARRAY[
    pg_temp.refusal(format('UPDATE public.project_validation_runs SET status = %L, terminal_reason = %L WHERE id = %L', 'failed', 'lease_expired', pg_temp.id('m'))),
    pg_temp.refusal(format('UPDATE public.project_validation_runs SET status = %L, terminal_reason = %L WHERE id = %L', 'failed', 'inputs_changed', pg_temp.id('m'))),
    pg_temp.refusal(format('UPDATE public.project_validation_runs SET terminal_reason = %L WHERE id = %L', 'worker_failed', pg_temp.id('m')))] LOOP
    IF v_r <> '42501: validation run terminal reason is database-owned' THEN RAISE EXCEPTION 'IF15 server-written reason %', v_r; END IF;
  END LOOP;
  -- The application's markRunFailed: its own running run, worker_failed.
  IF pg_temp.refusal(format('UPDATE public.project_validation_runs SET status = %L, completed_at = clock_timestamp(), terminal_reason = %L WHERE id = %L AND status = %L',
       'failed', 'worker_failed', pg_temp.id('m'), 'running')) <> 'ok' THEN RAISE EXCEPTION 'IF15 markRunFailed refused'; END IF;
  -- A recorded terminal outcome is final: worker_failed and database-decided alike.
  SELECT id INTO v_refused FROM public.project_validation_runs
   WHERE project_id = pg_temp.id('project') AND terminal_reason = 'inputs_changed' LIMIT 1;
  IF v_refused IS NULL THEN RAISE EXCEPTION 'IF15 setup: no refused run'; END IF;
  SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) INTO v_before FROM public.project_validation_runs r WHERE r.id IN (v_refused, pg_temp.id('m'));
  FOREACH v_r IN ARRAY ARRAY[
    pg_temp.refusal(format('UPDATE public.project_validation_runs SET status = %L WHERE id = %L', 'running', v_refused)),
    pg_temp.refusal(format('UPDATE public.project_validation_runs SET terminal_reason = %L WHERE id = %L', 'worker_failed', v_refused)),
    pg_temp.refusal(format('UPDATE public.project_validation_runs SET status = %L WHERE id = %L', 'running', pg_temp.id('m'))),
    pg_temp.refusal(format('UPDATE public.project_validation_runs SET terminal_reason = %L WHERE id = %L', 'lease_expired', pg_temp.id('m')))] LOOP
    IF v_r <> '23001: validation run terminal outcome is final' THEN RAISE EXCEPTION 'IF15 reopen or relabel %', v_r; END IF;
  END LOOP;
  -- The stale worker's reopened run could not have published anyway; the rows are unchanged.
  IF (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.project_validation_runs r WHERE r.id IN (v_refused, pg_temp.id('m'))) IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'IF15 terminal rows changed'; END IF;
  -- A run from before the fence (no terminal reason) fails as before, with or without a reason.
  INSERT INTO public.project_validation_runs(id, project_id, triggered_by, rule_version, status) VALUES
    (pg_temp.id('n'), pg_temp.id('project'), 'manual', '1.0.0', 'running'),
    (pg_temp.id('o'), pg_temp.id('project'), 'manual', '1.0.0', 'running');
  IF pg_temp.refusal(format('UPDATE public.project_validation_runs SET status = %L, completed_at = clock_timestamp() WHERE id = %L AND status = %L',
       'failed', pg_temp.id('n'), 'running')) <> 'ok'
     OR pg_temp.refusal(format('UPDATE public.project_validation_runs SET status = %L, completed_at = clock_timestamp(), terminal_reason = %L WHERE id = %L AND status = %L',
       'failed', 'worker_failed', pg_temp.id('o'), 'running')) <> 'ok' THEN
    RAISE EXCEPTION 'IF15 legacy run failure refused'; END IF;
  RAISE NOTICE 'IF15 PASS the server records only worker_failed; database-decided terminal outcomes cannot be written, reopened or relabelled';
END $$;

ROLLBACK;
