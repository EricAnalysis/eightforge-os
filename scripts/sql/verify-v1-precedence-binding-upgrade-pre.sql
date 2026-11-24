-- V1 authority closure, precedence source-binding upgrade control, part 1 of 2.
-- DISPOSABLE databases only. Run on a database migrated up to (not including)
-- 20261117270000_v1_precedence_source_binding. Commits pre-existing manual
-- ranks for verify-v1-precedence-binding-upgrade-post.sql.
\set ON_ERROR_STOP 1
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'documents' AND column_name = 'precedence_source_sha256') THEN
    RAISE EXCEPTION 'upgrade pre-state must be built before 20261117270000';
  END IF;
END $$;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable precedence binding upgrade test';
SELECT set_config('request.jwt.claim.role', 'service_role', false);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);
CREATE TABLE public.pbu_fixture (k text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO public.pbu_fixture VALUES ('org', gen_random_uuid()), ('project', gen_random_uuid());
INSERT INTO public.organizations(id, name) SELECT id, 'precedence binding upgrade org' FROM public.pbu_fixture WHERE k = 'org';
INSERT INTO public.projects(id, organization_id, name)
  SELECT (SELECT id FROM public.pbu_fixture WHERE k = 'project'), (SELECT id FROM public.pbu_fixture WHERE k = 'org'), 'pbu project';
CREATE FUNCTION pg_temp.id(p_k text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.pbu_fixture WHERE k = p_k $$;
CREATE FUNCTION pg_temp.doc(p_k text, p_sha text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record;
BEGIN
  INSERT INTO public.pbu_fixture VALUES (p_k, v_doc);
  INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
    VALUES (v_doc, pg_temp.id('org'), pg_temp.id('project'), p_k, 'pbu/' || p_k, 'contract');
  IF p_sha IS NULL THEN RETURN; END IF;
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), v_doc, p_sha, 'v1', 'application/pdf', 1, 'documents', 'pbu/' || p_k);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.id('org'), 'insert',
    '{"extraction":{"evidence_v1":{"parser_version":"evidence_v1","page_text":[],"structured_fields":{}}}}'::jsonb, NULL, NULL);
  PERFORM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, p_sha, 'v1', 'pbu:' || p_k, 'ci');
END $$;
-- Pre-binding ranks were plain column values (written here as the pre-fix decision path left them).
CREATE FUNCTION pg_temp.rank(p_k text, p_rank integer) RETURNS void LANGUAGE sql AS $$
  UPDATE public.documents SET operator_override_precedence = true, precedence_rank = p_rank WHERE id = pg_temp.id(p_k) $$;

-- single: one source identity in its whole history.
SELECT pg_temp.doc('single', repeat('a', 64));
SELECT pg_temp.rank('single', 1);
-- reuploaded: a second artifact with identical bytes (same identity).
SELECT pg_temp.doc('reuploaded', repeat('b', 64));
INSERT INTO public.extraction_source_artifacts(organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
  VALUES (pg_temp.id('org'), pg_temp.id('reuploaded'), repeat('b', 64), 'v2', 'application/pdf', 1, 'documents', 'pbu/reuploaded');
SELECT pg_temp.rank('reuploaded', 2);
-- replaced: ranked, then the source was replaced with different bytes and republished.
SELECT pg_temp.doc('replaced', repeat('c', 64));
SELECT pg_temp.rank('replaced', 1);
DO $$
DECLARE v_target public.document_extractions%ROWTYPE; v_art uuid := gen_random_uuid(); v_r record;
BEGIN
  SELECT e.* INTO v_target FROM public.document_extractions e
    JOIN public.document_extraction_authority a ON a.preferred_extraction_id = e.id WHERE a.document_id = pg_temp.id('replaced');
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), pg_temp.id('replaced'), repeat('d', 64), 'v2', 'application/pdf', 2, 'documents', 'pbu/replaced');
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(pg_temp.id('replaced'), pg_temp.id('org'), 'update',
    jsonb_set(v_target.data, '{extraction,diagnostics,replaced}', '"v2"'), v_target.id, v_target.data);
  PERFORM public.publish_verified_blob_extraction_reservation(v_r.reservation_id,
    (SELECT authority_version FROM public.document_extraction_authority WHERE document_id = pg_temp.id('replaced')),
    (SELECT array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC) FROM public.document_extractions e
      WHERE e.document_id = pg_temp.id('replaced') AND e.field_key IS NULL),
    v_target.id, v_art, repeat('d', 64), 'v2', 'pbu:replaced:v2', 'source_replacement');
END $$;
-- unsourced: ranked with no source at all.
SELECT pg_temp.doc('unsourced', NULL);
SELECT pg_temp.rank('unsourced', 2);
-- unranked: changed history, no rank (must be untouched).
SELECT pg_temp.doc('unranked', repeat('e', 64));
INSERT INTO public.extraction_source_artifacts(organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
  VALUES (pg_temp.id('org'), pg_temp.id('unranked'), repeat('f', 64), 'v2', 'application/pdf', 1, 'documents', 'pbu/unranked');
DO $$ BEGIN RAISE NOTICE 'PBU0_PRE_STATE=PASS (4 ranked documents, 1 unranked)'; END $$;
