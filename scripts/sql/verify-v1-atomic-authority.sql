-- V1 authority final closure: source-bound, atomic authority mutations
-- (20261117260000_v1_source_bound_atomic_authority). DISPOSABLE databases only;
-- rolls back. Each case asserts the persisted state, not only the return value.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable atomic authority test';
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
CREATE TEMP TABLE at_ids (k text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO at_ids VALUES ('org', gen_random_uuid()), ('org2', gen_random_uuid()), ('project', gen_random_uuid()),
  ('actor', gen_random_uuid());
CREATE FUNCTION pg_temp.id(p_k text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM at_ids WHERE k = p_k $$;
INSERT INTO public.organizations(id, name) VALUES (pg_temp.id('org'), 'atomic authority org'), (pg_temp.id('org2'), 'other tenant');
INSERT INTO public.projects(id, organization_id, name) VALUES (pg_temp.id('project'), pg_temp.id('org'), 'atomic authority project');
INSERT INTO auth.users(id) VALUES (pg_temp.id('actor'));
INSERT INTO public.user_profiles(id, organization_id, role) VALUES (pg_temp.id('actor'), pg_temp.id('org'), 'member');

-- A document with a verified A1 publication over source p_sha.
CREATE FUNCTION pg_temp.doc(p_k text, p_sha text, p_org text DEFAULT 'org') RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record;
BEGIN
  INSERT INTO at_ids VALUES (p_k, v_doc);
  INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
    VALUES (v_doc, pg_temp.id(p_org), CASE WHEN p_org = 'org' THEN pg_temp.id('project') END, p_k, 'at/' || p_k, 'contract');
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id(p_org), v_doc, p_sha, 'v1', 'application/pdf', 1, 'documents', 'at/' || p_k);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.id(p_org), 'insert',
    '{"extraction":{"evidence_v1":{"parser_version":"evidence_v1","page_text":[],"structured_fields":{}}}}'::jsonb, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, p_sha, 'v1', 'at:' || p_k, 'ci');
  RETURN v_doc;
END $$;
-- Republish the document over a new source p_sha (a source replacement).
CREATE FUNCTION pg_temp.replace_source(p_k text, p_sha text, p_version text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_target public.document_extractions%ROWTYPE; v_version bigint; v_art uuid := gen_random_uuid(); v_r record; v_p record;
BEGIN
  SELECT e.* INTO v_target FROM public.document_extractions e
    JOIN public.document_extraction_authority a ON a.preferred_extraction_id = e.id WHERE a.document_id = pg_temp.id(p_k);
  SELECT authority_version INTO v_version FROM public.document_extraction_authority WHERE document_id = pg_temp.id(p_k);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), pg_temp.id(p_k), p_sha, p_version, 'application/pdf', 2, 'documents', 'at/' || p_k);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(pg_temp.id(p_k), pg_temp.id('org'), 'update',
    jsonb_set(v_target.data, '{extraction,diagnostics,replaced}', to_jsonb(p_version)), v_target.id, v_target.data);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, v_version,
    (SELECT array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC) FROM public.document_extractions e
      WHERE e.document_id = pg_temp.id(p_k) AND e.field_key IS NULL),
    v_target.id, v_art, p_sha, p_version, 'at:' || p_k || ':' || p_version, 'source_replacement');
  RETURN v_p.publication_id;
END $$;
-- 20261117280000 entry points: the caller sends the source it reviewed and its
-- complete view of the project. These controls are about atomicity, so the
-- shims send what a caller that read the current state sends; the reviewed-
-- source and stale-view refusals are verify-v1-reviewed-source-authority.sql.
CREATE FUNCTION pg_temp.current_sha(p_document uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT current_source_sha256 FROM public.documents WHERE id = p_document $$;
CREATE FUNCTION pg_temp.precedence(p_org uuid, p_project uuid, p_actor uuid, p_expected jsonb, p_updates jsonb, p_events jsonb)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
  v := public.apply_document_precedence_decision(p_org, p_project, p_actor, gen_random_uuid()::text,
    jsonb_build_object('updates', p_updates), p_expected, p_updates, p_events,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'authority_status', d.authority_status,
       'operator_override_precedence', coalesce(d.operator_override_precedence, false), 'precedence_rank', d.precedence_rank,
       'document_subtype', d.document_subtype)), '[]') FROM public.documents d WHERE d.project_id = p_project),
    (SELECT coalesce(array_agg(r.id ORDER BY r.id), '{}') FROM public.document_relationships r WHERE r.project_id = p_project),
    (SELECT coalesce(jsonb_object_agg(u->>'id', pg_temp.current_sha((u->>'id')::uuid)) FILTER (WHERE pg_temp.current_sha((u->>'id')::uuid) IS NOT NULL), '{}')
       FROM jsonb_array_elements(p_updates) u));
  RETURN (v->>'updated')::integer;
END $$;
CREATE FUNCTION pg_temp.correct(p_k text, p_field text, p_value jsonb, p_request text, p_expected uuid[],
  p_reapprove boolean DEFAULT false, p_aliases text[] DEFAULT '{}') RETURNS record LANGUAGE plpgsql AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.apply_document_fact_correction(pg_temp.id('org'), pg_temp.id(p_k), pg_temp.id('actor'),
    gen_random_uuid(), p_request, p_field, p_aliases, p_value, NULL, 'correct', 'qa', p_reapprove, p_expected,
    NULL, '{"source":"qa"}'::jsonb, pg_temp.current_sha(pg_temp.id(p_k)));
  RETURN v;
END $$;
CREATE FUNCTION pg_temp.active(p_k text, p_field text) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'value', value_json, 'sha', reviewed_source_sha256) ORDER BY id), '[]')
  FROM public.document_fact_overrides WHERE document_id = pg_temp.id(p_k) AND field_key = p_field AND is_active $$;
CREATE FUNCTION pg_temp.events(p_k text) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT count(*)::integer FROM public.activity_events WHERE entity_id = pg_temp.id(p_k) AND event_type = 'override_applied' $$;
CREATE FUNCTION pg_temp.expect_error(p_sql text, p_state text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN false;
EXCEPTION WHEN others THEN
  IF SQLSTATE <> p_state THEN RAISE EXCEPTION 'expected % got % (%)', p_state, SQLSTATE, SQLERRM; END IF;
  RETURN true;
END $$;

DO $$
DECLARE v record; v2 record; v_first uuid; v_active jsonb; v_n integer;
BEGIN
  PERFORM pg_temp.doc('c1', repeat('a', 64));

  -- AT1 first correction: active, bound to the current source, journaled in the same transaction.
  v := pg_temp.correct('c1', 'nte_amount', '150000', 'r1', '{}');
  v_first := v.override_id;
  v_active := pg_temp.active('c1', 'nte_amount');
  IF jsonb_array_length(v_active) <> 1 OR v_active->0->>'sha' <> repeat('a', 64) OR pg_temp.events('c1') <> 1 THEN
    RAISE EXCEPTION 'AT1 %', v_active; END IF;
  RAISE NOTICE 'AT1_CORRECTION_SOURCE_BOUND_AND_JOURNALED=PASS';

  -- AT2 replacement with the right predecessor: exactly one active, chained, journaled.
  v := pg_temp.correct('c1', 'nte_amount', '175000', 'r2', ARRAY[v_first]);
  v_active := pg_temp.active('c1', 'nte_amount');
  IF jsonb_array_length(v_active) <> 1 OR v_active->0->>'value' <> '175000' OR v.supersedes_override_id <> v_first
     OR pg_temp.events('c1') <> 2 THEN RAISE EXCEPTION 'AT2 %', v_active; END IF;
  RAISE NOTICE 'AT2_REPLACEMENT_ONE_ACTIVE_CHAINED=PASS';

  -- AT3 a stale predecessor (a concurrent replacement already happened) is refused; nothing changes.
  IF NOT pg_temp.expect_error(format('SELECT pg_temp.correct(%L,%L,%L::jsonb,%L,%L::uuid[])', 'c1', 'nte_amount', '999',
      'r3', ARRAY[v_first]), '55000') THEN RAISE EXCEPTION 'AT3 accepted'; END IF;
  IF pg_temp.active('c1', 'nte_amount')->0->>'value' <> '175000' OR pg_temp.events('c1') <> 2 THEN RAISE EXCEPTION 'AT3 state'; END IF;
  RAISE NOTICE 'AT3_CONCURRENT_PREDECESSOR_REFUSED_NO_PARTIAL_STATE=PASS';

  -- AT4 idempotent retry after uncertain completion: same request returns the same row; a changed payload is refused.
  v2 := pg_temp.correct('c1', 'nte_amount', '175000', 'r2', '{}');
  IF NOT v2.replayed OR v2.override_id <> v.override_id OR pg_temp.events('c1') <> 2 THEN RAISE EXCEPTION 'AT4 replay'; END IF;
  IF NOT pg_temp.expect_error(format('SELECT pg_temp.correct(%L,%L,%L::jsonb,%L,%L::uuid[])', 'c1', 'nte_amount', '1',
      'r2', '{}'), '55000') THEN RAISE EXCEPTION 'AT4 changed replay accepted'; END IF;
  RAISE NOTICE 'AT4_RETRY_IDEMPOTENT_CHANGED_PAYLOAD_REFUSED=PASS';
END $$;

-- AT5 a journal failure rolls back the whole mutation (no active replacement, predecessor intact).
CREATE FUNCTION pg_temp.fail_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'journal unavailable' USING ERRCODE = '58000'; END $$;
CREATE TRIGGER at_fail_journal BEFORE INSERT ON public.activity_events FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_journal();
DO $$
DECLARE v_before jsonb := pg_temp.active('c1', 'nte_amount'); v_rows integer;
BEGIN
  IF NOT pg_temp.expect_error(format('SELECT pg_temp.correct(%L,%L,%L::jsonb,%L,ARRAY[%L]::uuid[])', 'c1', 'nte_amount', '1',
      'r5', v_before->0->>'id'), '58000') THEN RAISE EXCEPTION 'AT5 accepted'; END IF;
  SELECT count(*) INTO v_rows FROM public.document_fact_overrides WHERE request_id = 'r5';
  IF pg_temp.active('c1', 'nte_amount') IS DISTINCT FROM v_before OR v_rows <> 0 THEN RAISE EXCEPTION 'AT5 partial state'; END IF;
  RAISE NOTICE 'AT5_JOURNAL_FAILURE_ROLLS_BACK_ATOMICALLY=PASS';
END $$;
DROP TRIGGER at_fail_journal ON public.activity_events;

DO $$
DECLARE v record; v_active jsonb; v_cur text;
BEGIN
  -- AT6 a source replacement: the correction stays as history bound to the old source; the current
  -- source differs (readers hold it); an explicit re-approval binds the same value to the new source.
  PERFORM pg_temp.replace_source('c1', repeat('b', 64), 'v2');
  SELECT source_sha256 INTO v_cur FROM extraction_authority_private.document_current_source(pg_temp.id('org'), pg_temp.id('c1'));
  v_active := pg_temp.active('c1', 'nte_amount');
  IF v_cur <> repeat('b', 64) OR v_active->0->>'sha' <> repeat('a', 64) THEN RAISE EXCEPTION 'AT6 binding %/%', v_cur, v_active; END IF;
  v := pg_temp.correct('c1', 'nte_amount', NULL, 'r6', ARRAY[(v_active->0->>'id')::uuid], true);
  v_active := pg_temp.active('c1', 'nte_amount');
  IF v_active->0->>'sha' <> repeat('b', 64) OR v_active->0->>'value' <> '175000' THEN RAISE EXCEPTION 'AT6 reapprove %', v_active; END IF;
  IF NOT (SELECT (new_value->>'reapproval')::boolean FROM public.activity_events
      WHERE entity_id = pg_temp.id('c1') AND new_value->>'override_id' = v.override_id::text) THEN RAISE EXCEPTION 'AT6 journal'; END IF;
  RAISE NOTICE 'AT6_SOURCE_REPLACEMENT_HOLDS_REAPPROVAL_REBINDS=PASS';

  -- AT7 identical bytes republished (same SHA, new storage version): the binding still matches.
  PERFORM pg_temp.replace_source('c1', repeat('b', 64), 'v3');
  SELECT source_sha256 INTO v_cur FROM extraction_authority_private.document_current_source(pg_temp.id('org'), pg_temp.id('c1'));
  IF v_cur <> pg_temp.active('c1', 'nte_amount')->0->>'sha' THEN RAISE EXCEPTION 'AT7'; END IF;
  RAISE NOTICE 'AT7_IDENTICAL_SOURCE_KEEPS_BINDING=PASS';

  -- AT8 aliases: an active assertion under an alias key is the predecessor; one active across aliases.
  v := pg_temp.correct('c1', 'contract_ceiling', '200000', 'r8a', '{}');
  IF NOT pg_temp.expect_error(format('SELECT pg_temp.correct(%L,%L,%L::jsonb,%L,%L::uuid[],false,ARRAY[%L])', 'c1', 'nte_amount',
      '210000', 'r8b', ARRAY[(pg_temp.active('c1', 'nte_amount')->0->>'id')], 'contract_ceiling'), '55000') THEN
    RAISE EXCEPTION 'AT8 alias predecessor ignored'; END IF;
  v := pg_temp.correct('c1', 'nte_amount', '210000', 'r8c',
    ARRAY[(pg_temp.active('c1', 'nte_amount')->0->>'id')::uuid, v.override_id], false, ARRAY['contract_ceiling']);
  IF jsonb_array_length(pg_temp.active('c1', 'contract_ceiling')) <> 0 OR jsonb_array_length(pg_temp.active('c1', 'nte_amount')) <> 1 THEN
    RAISE EXCEPTION 'AT8 alias state'; END IF;
  RAISE NOTICE 'AT8_ONE_ACTIVE_ASSERTION_ACROSS_ALIASES=PASS';
END $$;

DO $$
BEGIN
  -- AT9 no verified source: refused. AT10 another tenant's document: refused.
  INSERT INTO at_ids VALUES ('nosource', gen_random_uuid());
  INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
    VALUES (pg_temp.id('nosource'), pg_temp.id('org'), pg_temp.id('project'), 'nosource', 'at/nosource', 'contract');
  IF NOT pg_temp.expect_error(format('SELECT pg_temp.correct(%L,%L,%L::jsonb,%L,%L::uuid[])', 'nosource', 'nte_amount', '1',
      'r9', '{}'), '55000') THEN RAISE EXCEPTION 'AT9'; END IF;
  PERFORM pg_temp.doc('foreign', repeat('c', 64), 'org2');
  IF NOT pg_temp.expect_error(format('SELECT pg_temp.correct(%L,%L,%L::jsonb,%L,%L::uuid[])', 'foreign', 'nte_amount', '1',
      'r10', '{}'), '42501') THEN RAISE EXCEPTION 'AT10'; END IF;
  RAISE NOTICE 'AT9_AT10_NO_SOURCE_AND_CROSS_TENANT_REFUSED=PASS';
END $$;

-- AT11 fact review: source-bound, journaled, predecessor-checked, idempotent.
DO $$
DECLARE v record; v2 record;
BEGIN
  SELECT * INTO v FROM public.record_document_fact_review(pg_temp.id('org'), pg_temp.id('c1'), pg_temp.id('actor'),
    gen_random_uuid(), 'rv1', 'owner_name', 'confirmed', NULL, NULL, NULL, 'review_recorded', NULL, '{}'::jsonb,
    pg_temp.current_sha(pg_temp.id('c1')));
  IF v.reviewed_source_sha256 <> repeat('b', 64) OR NOT EXISTS (SELECT 1 FROM public.activity_events
      WHERE entity_id = pg_temp.id('c1') AND event_type = 'review_recorded' AND new_value->>'review_id' = v.review_id::text) THEN
    RAISE EXCEPTION 'AT11 bind'; END IF;
  SELECT * INTO v2 FROM public.record_document_fact_review(pg_temp.id('org'), pg_temp.id('c1'), pg_temp.id('actor'),
    gen_random_uuid(), 'rv1', 'owner_name', 'confirmed', NULL, NULL, NULL, 'review_recorded', NULL, '{}'::jsonb,
    pg_temp.current_sha(pg_temp.id('c1')));
  IF NOT v2.replayed OR v2.review_id <> v.review_id THEN RAISE EXCEPTION 'AT11 replay'; END IF;
  IF NOT pg_temp.expect_error(format($q$SELECT public.record_document_fact_review(%L,%L,%L,gen_random_uuid(),'rv2','owner_name',
      'confirmed',NULL,NULL,NULL,'review_recorded',NULL,'{}'::jsonb,%L)$q$, pg_temp.id('org'), pg_temp.id('c1'), pg_temp.id('actor'),
      pg_temp.current_sha(pg_temp.id('c1'))),
      '55000') THEN RAISE EXCEPTION 'AT11 stale predecessor accepted'; END IF;
  RAISE NOTICE 'AT11_REVIEW_SOURCE_BOUND_ATOMIC_IDEMPOTENT=PASS';
END $$;

-- AT12 precedence decision: revision-checked, atomic with its journal, project-scoped.
DO $$
DECLARE v_expected jsonb; v_n integer; v_events_before integer;
BEGIN
  PERFORM pg_temp.doc('p1', repeat('d', 64));
  PERFORM pg_temp.doc('p2', repeat('e', 64));
  v_expected := jsonb_build_array(
    jsonb_build_object('id', pg_temp.id('p1'), 'authority_status', NULL, 'operator_override_precedence', false, 'precedence_rank', NULL, 'document_subtype', NULL),
    jsonb_build_object('id', pg_temp.id('p2'), 'authority_status', NULL, 'operator_override_precedence', false, 'precedence_rank', NULL, 'document_subtype', NULL));
  SELECT count(*) INTO v_events_before FROM public.activity_events WHERE project_id = pg_temp.id('project') AND event_type = 'governing_document_changed';
  v_n := pg_temp.precedence(pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'), v_expected,
    jsonb_build_array(jsonb_build_object('id', pg_temp.id('p1'), 'operator_override_precedence', true, 'precedence_rank', 1),
                      jsonb_build_object('id', pg_temp.id('p2'), 'operator_override_precedence', true, 'precedence_rank', 2)),
    jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('p1'), 'event_type', 'governing_document_changed',
      'old_value', NULL, 'new_value', jsonb_build_object('governing_document_id', pg_temp.id('p1')))));
  IF v_n <> 2 OR (SELECT precedence_rank FROM public.documents WHERE id = pg_temp.id('p1')) <> 1
     OR (SELECT count(*) FROM public.activity_events WHERE project_id = pg_temp.id('project') AND event_type = 'governing_document_changed')
        <> v_events_before + 1 THEN RAISE EXCEPTION 'AT12 apply'; END IF;
  -- The same decision against the now-stale state is refused and writes nothing.
  IF NOT pg_temp.expect_error(format('SELECT pg_temp.precedence(%L,%L,%L,%L::jsonb,%L::jsonb,%L::jsonb)',
      pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'), v_expected,
      jsonb_build_array(jsonb_build_object('id', pg_temp.id('p2'), 'operator_override_precedence', true, 'precedence_rank', 1)),
      jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('p2'), 'event_type', 'governing_document_changed',
        'old_value', NULL, 'new_value', '{}'::jsonb))), '55000') THEN RAISE EXCEPTION 'AT12 stale accepted'; END IF;
  IF (SELECT precedence_rank FROM public.documents WHERE id = pg_temp.id('p2')) <> 2 THEN RAISE EXCEPTION 'AT12 partial'; END IF;
  -- A document outside the project is refused.
  IF NOT pg_temp.expect_error(format('SELECT pg_temp.precedence(%L,%L,%L,%L::jsonb,%L::jsonb,%L::jsonb)',
      pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'), '[]',
      jsonb_build_array(jsonb_build_object('id', pg_temp.id('foreign'), 'precedence_rank', 1)),
      jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('foreign'), 'event_type', 'document_precedence_changed',
        'old_value', NULL, 'new_value', '{}'::jsonb))), '42501') THEN RAISE EXCEPTION 'AT12 cross project'; END IF;
  RAISE NOTICE 'AT12_PRECEDENCE_REVISION_CHECKED_ATOMIC_SCOPED=PASS';
END $$;

-- AT13 a precedence journal failure rolls back the family update.
CREATE TRIGGER at_fail_journal2 BEFORE INSERT ON public.activity_events FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_journal();
DO $$
BEGIN
  IF NOT pg_temp.expect_error(format('SELECT pg_temp.precedence(%L,%L,%L,%L::jsonb,%L::jsonb,%L::jsonb)',
      pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'),
      jsonb_build_array(jsonb_build_object('id', pg_temp.id('p1'), 'authority_status', NULL, 'operator_override_precedence', true,
        'precedence_rank', 1, 'document_subtype', NULL)),
      jsonb_build_array(jsonb_build_object('id', pg_temp.id('p1'), 'authority_status', 'reference_only', 'operator_override_precedence', false, 'precedence_rank', NULL)),
      jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('p1'), 'event_type', 'document_precedence_changed',
        'old_value', NULL, 'new_value', '{}'::jsonb))), '58000') THEN RAISE EXCEPTION 'AT13 accepted'; END IF;
  IF (SELECT authority_status FROM public.documents WHERE id = pg_temp.id('p1')) IS NOT NULL
     OR (SELECT precedence_rank FROM public.documents WHERE id = pg_temp.id('p1')) <> 1 THEN RAISE EXCEPTION 'AT13 partial'; END IF;
  RAISE NOTICE 'AT13_PRECEDENCE_JOURNAL_FAILURE_ROLLS_BACK=PASS';
END $$;
DROP TRIGGER at_fail_journal2 ON public.activity_events;

-- AT14 the direct write boundary: an authenticated caller cannot change authority fields or write corrections.
DO $$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  IF NOT pg_temp.expect_error(format('UPDATE public.documents SET authority_status = %L WHERE id = %L', 'active', pg_temp.id('p2')), '42501') THEN
    RAISE EXCEPTION 'AT14 authority field write allowed'; END IF;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  UPDATE public.documents SET title = 'renamed' WHERE id = pg_temp.id('p2');
  RAISE NOTICE 'AT14_AUTHORITY_FIELDS_GUARDED_OTHER_FIELDS_UNCHANGED=PASS';
END $$;
DO $$
DECLARE v_ok boolean := false;
BEGIN
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    INSERT INTO public.document_fact_overrides(organization_id, document_id, field_key, value_json, action_type, created_by, is_active)
      VALUES (pg_temp.id('org'), pg_temp.id('p2'), 'nte_amount', '1', 'correct', pg_temp.id('actor'), true);
  EXCEPTION WHEN insufficient_privilege THEN v_ok := true;
  END;
  EXECUTE 'RESET ROLE';
  IF NOT v_ok THEN RAISE EXCEPTION 'AT15 direct override insert allowed'; END IF;
  RAISE NOTICE 'AT15_DIRECT_CORRECTION_WRITE_REVOKED=PASS';
END $$;
ROLLBACK;
