-- V1 authority final closure, historical binding upgrade control, part 1 of 2.
-- DISPOSABLE databases only. Run on a database migrated up to (not including)
-- 20261117260000_v1_source_bound_atomic_authority. Commits pre-existing
-- corrections and reviews for verify-v1-atomic-authority-upgrade-post.sql.
\set ON_ERROR_STOP 1
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'document_fact_overrides' AND column_name = 'reviewed_source_sha256') THEN
    RAISE EXCEPTION 'upgrade pre-state must be built before 20261117260000';
  END IF;
END $$;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable atomic authority upgrade test';
SELECT set_config('request.jwt.claim.role', 'service_role', false);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);
CREATE TABLE public.atu_fixture (k text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO public.atu_fixture VALUES ('org', gen_random_uuid()), ('actor', gen_random_uuid());
INSERT INTO public.organizations(id, name) SELECT id, 'atomic authority upgrade org' FROM public.atu_fixture WHERE k = 'org';
INSERT INTO auth.users(id) SELECT id FROM public.atu_fixture WHERE k = 'actor';
INSERT INTO public.user_profiles(id, organization_id, role)
  SELECT (SELECT id FROM public.atu_fixture WHERE k = 'actor'), (SELECT id FROM public.atu_fixture WHERE k = 'org'), 'member';
CREATE FUNCTION pg_temp.id(p_k text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.atu_fixture WHERE k = p_k $$;
CREATE FUNCTION pg_temp.doc(p_k text, p_sha text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record;
BEGIN
  INSERT INTO public.atu_fixture VALUES (p_k, v_doc);
  INSERT INTO public.documents(id, organization_id, name, storage_path, document_type)
    VALUES (v_doc, pg_temp.id('org'), p_k, 'atu/' || p_k, 'contract');
  IF p_sha IS NULL THEN RETURN; END IF;
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), v_doc, p_sha, 'v1', 'application/pdf', 1, 'documents', 'atu/' || p_k);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.id('org'), 'insert',
    '{"extraction":{"evidence_v1":{"parser_version":"evidence_v1","page_text":[],"structured_fields":{}}}}'::jsonb, NULL, NULL);
  PERFORM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, p_sha, 'v1', 'atu:' || p_k, 'ci');
END $$;
CREATE FUNCTION pg_temp.correction(p_k text, p_value jsonb) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.document_fact_overrides(organization_id, document_id, field_key, value_json, action_type,
    created_by, is_active, created_at)
  VALUES (pg_temp.id('org'), pg_temp.id(p_k), 'nte_amount', p_value, 'correct', pg_temp.id('actor'), true, clock_timestamp()) $$;

-- in_force: corrected while its current source was in force.
SELECT pg_temp.doc('in_force', repeat('a', 64));
SELECT pg_temp.correction('in_force', '150000');
INSERT INTO public.document_fact_reviews(organization_id, document_id, field_key, review_status, reviewed_by, reviewed_at)
  VALUES (pg_temp.id('org'), pg_temp.id('in_force'), 'owner_name', 'confirmed', pg_temp.id('actor'), clock_timestamp());
-- replaced: corrected, then the source was replaced with different bytes.
SELECT pg_temp.doc('replaced', repeat('b', 64));
SELECT pg_temp.correction('replaced', '200000');
DO $$
DECLARE v_target public.document_extractions%ROWTYPE; v_art uuid := gen_random_uuid(); v_r record;
BEGIN
  SELECT e.* INTO v_target FROM public.document_extractions e
    JOIN public.document_extraction_authority a ON a.preferred_extraction_id = e.id WHERE a.document_id = pg_temp.id('replaced');
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), pg_temp.id('replaced'), repeat('c', 64), 'v2', 'application/pdf', 2, 'documents', 'atu/replaced');
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(pg_temp.id('replaced'), pg_temp.id('org'), 'update',
    jsonb_set(v_target.data, '{extraction,diagnostics,replaced}', '"v2"'), v_target.id, v_target.data);
  PERFORM public.publish_verified_blob_extraction_reservation(v_r.reservation_id,
    (SELECT authority_version FROM public.document_extraction_authority WHERE document_id = pg_temp.id('replaced')),
    (SELECT array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC) FROM public.document_extractions e
      WHERE e.document_id = pg_temp.id('replaced') AND e.field_key IS NULL),
    v_target.id, v_art, repeat('c', 64), 'v2', 'atu:replaced:v2', 'source_replacement');
END $$;
-- unsourced: no verified source at all.
SELECT pg_temp.doc('unsourced', NULL);
SELECT pg_temp.correction('unsourced', '300000');
DO $$ BEGIN RAISE NOTICE 'ATU0_PRE_STATE=PASS (3 corrections, 1 review)'; END $$;
