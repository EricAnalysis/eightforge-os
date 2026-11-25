-- V1 authority closure: manual precedence rank is source-bound
-- (20261117270000_v1_precedence_source_binding). DISPOSABLE databases only;
-- rolls back. Each case asserts persisted document state and the journal.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable precedence binding test';
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
CREATE TEMP TABLE pb_ids (k text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO pb_ids VALUES ('org', gen_random_uuid()), ('project', gen_random_uuid()), ('actor', gen_random_uuid());
CREATE FUNCTION pg_temp.id(p_k text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM pb_ids WHERE k = p_k $$;
INSERT INTO public.organizations(id, name) VALUES (pg_temp.id('org'), 'precedence binding org');
INSERT INTO public.projects(id, organization_id, name) VALUES (pg_temp.id('project'), pg_temp.id('org'), 'precedence binding project');
INSERT INTO auth.users(id) VALUES (pg_temp.id('actor'));
INSERT INTO public.user_profiles(id, organization_id, role) VALUES (pg_temp.id('actor'), pg_temp.id('org'), 'member');

-- A contract with a verified A1 publication over source p_sha.
CREATE FUNCTION pg_temp.doc(p_k text, p_sha text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record;
BEGIN
  INSERT INTO pb_ids VALUES (p_k, v_doc);
  INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
    VALUES (v_doc, pg_temp.id('org'), pg_temp.id('project'), p_k, 'pb/' || p_k, 'contract');
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), v_doc, p_sha, 'v1', 'application/pdf', 1, 'documents', 'pb/' || p_k);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.id('org'), 'insert',
    '{"extraction":{"evidence_v1":{"parser_version":"evidence_v1","page_text":[],"structured_fields":{}}}}'::jsonb, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, p_sha, 'v1', 'pb:' || p_k, 'ci');
  RETURN v_doc;
END $$;
-- A contract with a source artifact and no A1 publication.
CREATE FUNCTION pg_temp.doc_unpublished(p_k text, p_sha text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid();
BEGIN
  INSERT INTO pb_ids VALUES (p_k, v_doc);
  INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
    VALUES (v_doc, pg_temp.id('org'), pg_temp.id('project'), p_k, 'pb/' || p_k, 'contract');
  INSERT INTO public.extraction_source_artifacts(organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path, created_at)
    VALUES (pg_temp.id('org'), v_doc, p_sha, 'v1', 'application/pdf', 1, 'documents', 'pb/' || p_k, clock_timestamp());
  RETURN v_doc;
END $$;
CREATE FUNCTION pg_temp.add_artifact(p_k text, p_sha text, p_version text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_art uuid := gen_random_uuid();
BEGIN
  -- Separate uploads are separate transactions in production; clock_timestamp()
  -- gives the fixture the same ordering inside this one test transaction.
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path, created_at)
    VALUES (v_art, pg_temp.id('org'), pg_temp.id(p_k), p_sha, p_version, 'application/pdf', 2, 'documents', 'pb/' || p_k, clock_timestamp());
  RETURN v_art;
END $$;
-- Republish the document over source p_sha (a new artifact; same or changed bytes).
CREATE FUNCTION pg_temp.republish(p_k text, p_sha text, p_version text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_target public.document_extractions%ROWTYPE; v_version bigint; v_art uuid; v_r record; v_p record;
BEGIN
  SELECT e.* INTO v_target FROM public.document_extractions e
    JOIN public.document_extraction_authority a ON a.preferred_extraction_id = e.id WHERE a.document_id = pg_temp.id(p_k);
  SELECT authority_version INTO v_version FROM public.document_extraction_authority WHERE document_id = pg_temp.id(p_k);
  -- Reprocessing reuses the existing artifact for that object version; a new version is a new upload.
  SELECT sa.id INTO v_art FROM public.extraction_source_artifacts sa
   WHERE sa.source_document_id = pg_temp.id(p_k) AND sa.storage_object_version = p_version;
  IF v_art IS NULL THEN v_art := pg_temp.add_artifact(p_k, p_sha, p_version); END IF;
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(pg_temp.id(p_k), pg_temp.id('org'), 'update',
    jsonb_set(v_target.data, '{extraction,diagnostics,republished}', to_jsonb(p_version)), v_target.id, v_target.data);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, v_version,
    (SELECT array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC) FROM public.document_extractions e
      WHERE e.document_id = pg_temp.id(p_k) AND e.field_key IS NULL),
    v_target.id, v_art, p_sha, p_version, 'pb:' || p_k || ':' || p_version, 'republication');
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
-- Rank documents through the audited decision RPC (the only binding writer).
CREATE FUNCTION pg_temp.rank(p_keys text[]) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE v_expected jsonb := '[]'; v_updates jsonb := '[]'; v_k text; v_i integer := 0; v_d record;
BEGIN
  FOREACH v_k IN ARRAY p_keys LOOP
    v_i := v_i + 1;
    SELECT authority_status, operator_override_precedence, precedence_rank, document_subtype INTO v_d
      FROM public.documents WHERE id = pg_temp.id(v_k);
    v_expected := v_expected || jsonb_build_array(jsonb_build_object('id', pg_temp.id(v_k),
      'authority_status', v_d.authority_status, 'operator_override_precedence', coalesce(v_d.operator_override_precedence, false),
      'precedence_rank', v_d.precedence_rank, 'document_subtype', v_d.document_subtype));
    v_updates := v_updates || jsonb_build_array(jsonb_build_object('id', pg_temp.id(v_k),
      'operator_override_precedence', true, 'precedence_rank', CASE WHEN v_i = 1 THEN 1 ELSE 2 END));
  END LOOP;
  RETURN pg_temp.precedence(pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'),
    v_expected, v_updates, jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id(p_keys[1]),
      'event_type', 'governing_document_changed', 'old_value', NULL,
      'new_value', jsonb_build_object('governing_document_id', pg_temp.id(p_keys[1])))));
END $$;
CREATE FUNCTION pg_temp.state(p_k text) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('override', coalesce(operator_override_precedence, false), 'rank', precedence_rank,
    'sha', precedence_source_sha256) FROM public.documents WHERE id = pg_temp.id(p_k) $$;
CREATE FUNCTION pg_temp.retirements(p_k text) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('old', old_value, 'new', new_value, 'by', changed_by) ORDER BY created_at, id), '[]')
    FROM public.activity_events WHERE entity_id = pg_temp.id(p_k) AND event_type = 'document_precedence_changed'
     AND new_value ? 'reason' $$;
CREATE FUNCTION pg_temp.expect_error(p_sql text, p_state text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN false;
EXCEPTION WHEN others THEN
  IF SQLSTATE <> p_state THEN RAISE EXCEPTION 'expected % got % (%)', p_state, SQLSTATE, SQLERRM; END IF;
  RETURN true;
END $$;

DO $$
DECLARE v jsonb; r jsonb;
BEGIN
  PERFORM pg_temp.doc('base', repeat('a', 64));
  PERFORM pg_temp.doc('peer', repeat('b', 64));

  -- PB1 a manual rank is bound to each document's current source by the decision.
  PERFORM pg_temp.rank(ARRAY['base', 'peer']);
  IF pg_temp.state('base') <> jsonb_build_object('override', true, 'rank', 1, 'sha', repeat('a', 64))
     OR pg_temp.state('peer') <> jsonb_build_object('override', true, 'rank', 2, 'sha', repeat('b', 64)) THEN
    RAISE EXCEPTION 'PB1 %/%', pg_temp.state('base'), pg_temp.state('peer'); END IF;
  RAISE NOTICE 'PB1_RANK_BOUND_TO_CURRENT_SOURCE=PASS';

  -- PB2 unchanged source: reprocessing republishes the same source identity; the rank stays.
  PERFORM pg_temp.republish('base', repeat('a', 64), 'v1');
  IF pg_temp.state('base') <> jsonb_build_object('override', true, 'rank', 1, 'sha', repeat('a', 64))
     OR pg_temp.retirements('base') <> '[]' THEN RAISE EXCEPTION 'PB2 %', pg_temp.state('base'); END IF;
  RAISE NOTICE 'PB2_UNCHANGED_SOURCE_KEEPS_RANK=PASS';

  -- PB3 identical re-upload: a new object version with the same bytes keeps the rank.
  PERFORM pg_temp.republish('base', repeat('a', 64), 'v2-identical-bytes');
  IF pg_temp.state('base') <> jsonb_build_object('override', true, 'rank', 1, 'sha', repeat('a', 64))
     OR pg_temp.retirements('base') <> '[]' THEN RAISE EXCEPTION 'PB3 %', pg_temp.state('base'); END IF;
  RAISE NOTICE 'PB3_IDENTICAL_REUPLOAD_KEEPS_RANK=PASS';

  -- PB4 changed source: republication over different bytes retires the rank in
  -- the same transaction; the previous rank, override and bound source are
  -- journaled; the unchanged peer keeps its rank.
  PERFORM pg_temp.republish('base', repeat('c', 64), 'v3-changed');
  r := pg_temp.retirements('base');
  IF pg_temp.state('base') <> jsonb_build_object('override', false, 'rank', NULL, 'sha', NULL)
     OR jsonb_array_length(r) <> 1
     OR r->0->'old' <> jsonb_build_object('operator_override_precedence', true, 'precedence_rank', 1, 'precedence_source_sha256', repeat('a', 64))
     OR r->0->'new'->>'reason' <> 'source_replaced' OR r->0->'new'->>'origin' <> 'publication'
     OR r->0->'new'->>'current_source_sha256' <> repeat('c', 64)
     OR pg_temp.state('peer') <> jsonb_build_object('override', true, 'rank', 2, 'sha', repeat('b', 64)) THEN
    RAISE EXCEPTION 'PB4 % %', pg_temp.state('base'), r; END IF;
  RAISE NOTICE 'PB4_CHANGED_SOURCE_RETIRES_RANK_HISTORY_KEPT=PASS';

  -- PB5 re-ranking after replacement needs a new decision, which binds to the replacement source.
  PERFORM pg_temp.rank(ARRAY['base', 'peer']);
  IF pg_temp.state('base') <> jsonb_build_object('override', true, 'rank', 1, 'sha', repeat('c', 64)) THEN
    RAISE EXCEPTION 'PB5 %', pg_temp.state('base'); END IF;
  RAISE NOTICE 'PB5_RERANK_AFTER_REPLACEMENT_BINDS_NEW_SOURCE=PASS';
END $$;

-- PB6 stale rank on a document without a publication: a new artifact with
-- different bytes is the source change; a published document's rank follows
-- its publication (publication-first, as for corrections).
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM pg_temp.doc_unpublished('draft', repeat('d', 64));
  PERFORM pg_temp.rank(ARRAY['draft']);
  IF pg_temp.state('draft') <> jsonb_build_object('override', true, 'rank', 1, 'sha', repeat('d', 64)) THEN
    RAISE EXCEPTION 'PB6 bind %', pg_temp.state('draft'); END IF;
  PERFORM pg_temp.add_artifact('draft', repeat('d', 64), 'v2-same');
  IF pg_temp.state('draft')->>'rank' <> '1' THEN RAISE EXCEPTION 'PB6 identical artifact retired'; END IF;
  PERFORM pg_temp.add_artifact('draft', repeat('e', 64), 'v3-changed');
  r := pg_temp.retirements('draft');
  IF pg_temp.state('draft') <> jsonb_build_object('override', false, 'rank', NULL, 'sha', NULL)
     OR r->0->'new'->>'origin' <> 'source_artifact' OR r->0->'old'->>'precedence_rank' <> '1' THEN
    RAISE EXCEPTION 'PB6 artifact path % %', pg_temp.state('draft'), r; END IF;
  -- Published document: a newer, unpublished artifact does not change the current source yet.
  PERFORM pg_temp.add_artifact('peer', repeat('f', 64), 'v2-pending');
  IF pg_temp.state('peer')->>'rank' IS NULL THEN RAISE EXCEPTION 'PB6 publication-first violated'; END IF;
  RAISE NOTICE 'PB6_STALE_RANK_RETIRED_ON_SOURCE_CHANGE_PUBLICATION_FIRST=PASS';
END $$;

-- PB7 the binding is an authority field: an authenticated caller cannot forge it.
DO $$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  IF NOT pg_temp.expect_error(format('UPDATE public.documents SET precedence_source_sha256 = %L WHERE id = %L',
      repeat('a', 64), pg_temp.id('base')), '42501') THEN RAISE EXCEPTION 'PB7 binding forged'; END IF;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RAISE NOTICE 'PB7_BINDING_GUARDED=PASS';
END $$;

-- PB8 a retirement whose journal entry fails rolls the source change back (fail closed).
CREATE FUNCTION pg_temp.fail_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'injected journal failure' USING ERRCODE = '58000'; END $$;
CREATE TRIGGER pb_fail_journal BEFORE INSERT ON public.activity_events FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_journal();
DO $$
DECLARE v_artifacts integer; v_artifacts_after integer;
BEGIN
  PERFORM pg_temp.doc_unpublished('atomic', repeat('1', 64));
  DROP TRIGGER pb_fail_journal ON public.activity_events;
  PERFORM pg_temp.rank(ARRAY['atomic']);
  CREATE TRIGGER pb_fail_journal BEFORE INSERT ON public.activity_events FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_journal();
  SELECT count(*) INTO v_artifacts FROM public.extraction_source_artifacts WHERE source_document_id = pg_temp.id('atomic');
  IF NOT pg_temp.expect_error(format('SELECT pg_temp.add_artifact(%L, %L, %L)', 'atomic', repeat('2', 64), 'v2'), '58000') THEN
    RAISE EXCEPTION 'PB8 accepted'; END IF;
  SELECT count(*) INTO v_artifacts_after FROM public.extraction_source_artifacts WHERE source_document_id = pg_temp.id('atomic');
  IF v_artifacts_after <> v_artifacts OR pg_temp.state('atomic')->>'rank' <> '1' THEN
    RAISE EXCEPTION 'PB8 partial state %', pg_temp.state('atomic'); END IF;
  RAISE NOTICE 'PB8_RETIREMENT_ATOMIC_WITH_SOURCE_CHANGE=PASS';
END $$;
DROP TRIGGER pb_fail_journal ON public.activity_events;

-- PB9 clearing a rank through the decision clears its binding; unranked documents carry none.
DO $$
BEGIN
  PERFORM pg_temp.precedence(pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'),
    jsonb_build_array(jsonb_build_object('id', pg_temp.id('peer'), 'authority_status', NULL, 'operator_override_precedence', true,
      'precedence_rank', 2, 'document_subtype', NULL)),
    jsonb_build_array(jsonb_build_object('id', pg_temp.id('peer'), 'operator_override_precedence', false, 'precedence_rank', NULL)),
    jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('peer'), 'event_type', 'document_precedence_changed',
      'old_value', NULL, 'new_value', '{}'::jsonb)));
  IF pg_temp.state('peer') <> jsonb_build_object('override', false, 'rank', NULL, 'sha', NULL) THEN
    RAISE EXCEPTION 'PB9 %', pg_temp.state('peer'); END IF;
  RAISE NOTICE 'PB9_CLEARED_RANK_CARRIES_NO_BINDING=PASS';
END $$;
ROLLBACK;
