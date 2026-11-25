-- V1 final closure, reviewed-source race, part 1 of 2 (FAILING-BEFORE evidence).
-- DISPOSABLE databases only. Run on a database migrated through
-- 20261117270000 (before 20261117280000). Reproduces Codex final re-audit
-- B-01, B-02 and B-03 on the pre-fix functions, then commits the fixture for
-- verify-v1-reviewed-source-race-post.sql, which re-runs the same intents on
-- the corrected entry points.
\set ON_ERROR_STOP 1
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'documents' AND column_name = 'current_source_sha256') THEN
    RAISE EXCEPTION 'pre-state must be built before 20261117280000';
  END IF;
END $$;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable reviewed-source race';
SELECT set_config('request.jwt.claim.role', 'service_role', false);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);
CREATE TABLE public.rsr_fixture (k text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO public.rsr_fixture VALUES ('org', gen_random_uuid()), ('project', gen_random_uuid()), ('actor', gen_random_uuid());
CREATE FUNCTION pg_temp.id(p_k text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.rsr_fixture WHERE k = p_k $$;
INSERT INTO public.organizations(id, name) VALUES (pg_temp.id('org'), 'reviewed source race org');
INSERT INTO public.projects(id, organization_id, name) VALUES (pg_temp.id('project'), pg_temp.id('org'), 'reviewed source race');
INSERT INTO auth.users(id) VALUES (pg_temp.id('actor'));
INSERT INTO public.user_profiles(id, organization_id, role) VALUES (pg_temp.id('actor'), pg_temp.id('org'), 'member');
CREATE FUNCTION pg_temp.doc(p_k text, p_sha text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record;
BEGIN
  INSERT INTO public.rsr_fixture VALUES (p_k, v_doc);
  INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
    VALUES (v_doc, pg_temp.id('org'), pg_temp.id('project'), p_k, 'rsr/' || p_k, 'contract');
  IF p_sha IS NULL THEN RETURN; END IF;
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), v_doc, p_sha, 'v1', 'application/pdf', 1, 'documents', 'rsr/' || p_k);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.id('org'), 'insert',
    '{"extraction":{"evidence_v1":{"parser_version":"evidence_v1","page_text":[],"structured_fields":{}}}}'::jsonb, NULL, NULL);
  PERFORM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, p_sha, 'v1', 'rsr:' || p_k, 'ci');
END $$;
CREATE FUNCTION pg_temp.republish(p_k text, p_sha text, p_version text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_target public.document_extractions%ROWTYPE; v_art uuid := gen_random_uuid(); v_r record;
BEGIN
  SELECT e.* INTO v_target FROM public.document_extractions e
    JOIN public.document_extraction_authority a ON a.preferred_extraction_id = e.id WHERE a.document_id = pg_temp.id(p_k);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path, created_at)
    VALUES (v_art, pg_temp.id('org'), pg_temp.id(p_k), p_sha, p_version, 'application/pdf', 2, 'documents', 'rsr/' || p_k, clock_timestamp());
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(pg_temp.id(p_k), pg_temp.id('org'), 'update',
    jsonb_set(v_target.data, '{extraction,diagnostics,republished}', to_jsonb(p_version)), v_target.id, v_target.data);
  PERFORM public.publish_verified_blob_extraction_reservation(v_r.reservation_id,
    (SELECT authority_version FROM public.document_extraction_authority WHERE document_id = pg_temp.id(p_k)),
    (SELECT array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC) FROM public.document_extractions e
      WHERE e.document_id = pg_temp.id(p_k) AND e.field_key IS NULL),
    v_target.id, v_art, p_sha, p_version, 'rsr:' || p_k || ':' || p_version, 'republication');
END $$;

-- B-01: the operator reviewed source A; the document is republished on B
-- before the approval commits; the pre-fix correction binds to B.
SELECT pg_temp.doc('race', repeat('a', 64));
SELECT pg_temp.republish('race', repeat('b', 64), 'v2');
DO $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.apply_document_fact_correction(pg_temp.id('org'), pg_temp.id('race'), pg_temp.id('actor'),
    gen_random_uuid(), 'rsr-b01', 'nte_amount', ARRAY['nte_amount'], '150000'::jsonb, NULL, 'correct',
    'reviewed on source A', false, '{}'::uuid[], NULL, '{}'::jsonb);
  IF v.reviewed_source_sha256 IS DISTINCT FROM repeat('b', 64) THEN RAISE EXCEPTION 'B01 not reproduced %', row_to_json(v); END IF;
  RAISE NOTICE 'B01_PRE_FIX_STALE_APPROVAL_BOUND_TO_REPLACEMENT=REPRODUCED (reviewed aaaaaaaa..., bound %...)', left(v.reviewed_source_sha256, 8);
END $$;
-- B-02: a fresh manual rank on a document with no source commits unbound.
SELECT pg_temp.doc('sourceless', NULL);
DO $$
BEGIN
  PERFORM public.apply_document_precedence_decision(pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'),
    jsonb_build_array(jsonb_build_object('id', pg_temp.id('sourceless'), 'authority_status', NULL, 'operator_override_precedence', false,
      'precedence_rank', NULL, 'document_subtype', NULL)),
    jsonb_build_array(jsonb_build_object('id', pg_temp.id('sourceless'), 'operator_override_precedence', true, 'precedence_rank', 1)),
    jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('sourceless'),
      'event_type', 'governing_document_changed', 'old_value', NULL, 'new_value', '{}'::jsonb)));
  IF (SELECT precedence_rank FROM public.documents WHERE id = pg_temp.id('sourceless')) IS DISTINCT FROM 1
     OR (SELECT precedence_source_sha256 FROM public.documents WHERE id = pg_temp.id('sourceless')) IS NOT NULL THEN
    RAISE EXCEPTION 'B02 not reproduced'; END IF;
  RAISE NOTICE 'B02_PRE_FIX_SOURCELESS_FRESH_RANK_COMMITTED_UNBOUND=REPRODUCED';
  -- Reset for the post-fix intent (the fixture's own writer, outside the API).
  UPDATE public.documents SET operator_override_precedence = false, precedence_rank = NULL WHERE id = pg_temp.id('sourceless');
END $$;
-- B-03: a member INSERT initializes protected authority fields.
DO $$
DECLARE v_id uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type,
      operator_override_precedence, precedence_rank)
    VALUES (v_id, pg_temp.id('org'), pg_temp.id('project'), 'member insert', 'rsr/member', 'contract', true, 1);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  IF (SELECT precedence_rank FROM public.documents WHERE id = v_id) IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'B03 not reproduced'; END IF;
  RAISE NOTICE 'B03_PRE_FIX_MEMBER_INSERT_SETS_AUTHORITY_FIELDS=REPRODUCED';
  DELETE FROM public.documents WHERE id = v_id;
END $$;
-- The post-fix intent: a document reviewed on A, then republished on B.
SELECT pg_temp.doc('race2', repeat('c', 64));
SELECT pg_temp.republish('race2', repeat('d', 64), 'v2');
DO $$ BEGIN RAISE NOTICE 'RSR0_PRE_STATE=PASS'; END $$;
