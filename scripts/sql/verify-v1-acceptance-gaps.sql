-- V1 remaining acceptance gaps: the effective authority revision
-- (public.authority_revision) and the trace stamp. DISPOSABLE databases only; rolls back.
-- AR1 the revision changes with each authority change that keeps the bytes:
--     a correction, its deactivation, a review, an A1 publication and A2
--     generation, a revocation-ledger entry; it is stable otherwise and per document;
-- AR2 members read their own organization's revisions only; the service role reads all;
-- AR3 PostgREST computed-field shape: callable with the documents row type only.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable revision test';
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
CREATE TEMP TABLE ar_ids (k text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO ar_ids VALUES ('org', gen_random_uuid()), ('org2', gen_random_uuid()), ('project', gen_random_uuid()),
  ('actor', gen_random_uuid()), ('stranger', gen_random_uuid()), ('doc', gen_random_uuid()), ('other', gen_random_uuid());
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM ar_ids WHERE k = p $$;
INSERT INTO public.organizations(id, name) VALUES (pg_temp.id('org'), 'revision org'), (pg_temp.id('org2'), 'other org');
INSERT INTO public.projects(id, organization_id, name) VALUES (pg_temp.id('project'), pg_temp.id('org'), 'revision project');
INSERT INTO auth.users(id) VALUES (pg_temp.id('actor')), (pg_temp.id('stranger'));
INSERT INTO public.user_profiles(id, organization_id, role) VALUES (pg_temp.id('actor'), pg_temp.id('org'), 'member'),
  (pg_temp.id('stranger'), pg_temp.id('org2'), 'member');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
  VALUES (pg_temp.id('doc'), pg_temp.id('org'), pg_temp.id('project'), 'doc', 'ar/doc', 'contract'),
         (pg_temp.id('other'), pg_temp.id('org'), pg_temp.id('project'), 'other', 'ar/other', 'contract');
CREATE FUNCTION pg_temp.rev(p text) RETURNS text LANGUAGE sql AS $$
  SELECT public.authority_revision(d) FROM public.documents d WHERE d.id = pg_temp.id(p) $$;
CREATE TEMP TABLE ar_seen (step text PRIMARY KEY, revision text NOT NULL);
CREATE FUNCTION pg_temp.step(p_step text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v text := pg_temp.rev('doc');
BEGIN
  IF v IS NULL THEN RAISE EXCEPTION 'AR1 % revision is null', p_step; END IF;
  IF EXISTS (SELECT 1 FROM ar_seen WHERE revision = v) THEN
    RAISE EXCEPTION 'AR1 % did not change the revision', p_step;
  END IF;
  INSERT INTO ar_seen VALUES (p_step, v);
END $$;

DO $$
DECLARE v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record; v_override uuid := gen_random_uuid(); v_other text;
BEGIN
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256, storage_object_version,
      media_type_sniffed, byte_length, storage_bucket, storage_path, created_at)
    VALUES (v_art, pg_temp.id('org'), pg_temp.id('doc'), repeat('e', 64), 'v1', 'application/pdf', 1, 'documents', 'ar/doc',
      clock_timestamp());
  PERFORM pg_temp.step('source');
  IF pg_temp.rev('doc') IS DISTINCT FROM pg_temp.rev('doc') THEN RAISE EXCEPTION 'AR1 not deterministic'; END IF;
  v_other := pg_temp.rev('other');
  INSERT INTO public.document_fact_overrides(id, organization_id, document_id, field_key, value_json, raw_value, action_type,
      reason, created_by, is_active, reviewed_source_sha256)
    VALUES (v_override, pg_temp.id('org'), pg_temp.id('doc'), 'nte_amount', '61700', '61700', 'correct', 'same-byte correction',
      pg_temp.id('actor'), true, repeat('e', 64));
  PERFORM pg_temp.step('correction');
  UPDATE public.document_fact_overrides SET is_active = false WHERE id = v_override;
  PERFORM pg_temp.step('correction_deactivated');
  INSERT INTO public.document_fact_reviews(organization_id, document_id, field_key, review_status, reviewed_value_json,
      reviewed_by, reviewed_source_sha256)
    VALUES (pg_temp.id('org'), pg_temp.id('doc'), 'expiration_date', 'confirmed', '"2030-09-09"', pg_temp.id('actor'), repeat('e', 64));
  PERFORM pg_temp.step('review');
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(pg_temp.id('doc'), pg_temp.id('org'), 'insert', '{"extraction":{"evidence_v1":{"parser_version":"evidence_v1","page_text":[{"page_number":1,"text":"Expiration date: September 9, 2030. The parties approved the Agreement as written.","source_method":"pdf_text","physical_page_mapping_origin":"extractor_page"}],"structured_fields":{"expiration_date":"2030-09-09"},"section_signals":{},"claim_spans":[{"id":"c921a598b354d28d241fe99c10554df9","source_path":["extraction","evidence_v1","structured_fields","expiration_date"],"rule":"evidence_v1.expiration_date@1","transform":"any_date","layer":"evidence_v1.page_text","page":1,"start":0,"end":34,"quote":"Expiration date: September 9, 2030","capture_start":17,"capture_end":34}]}}}'::jsonb, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('e', 64), 'v1', 'ar:doc', 'ci');
  PERFORM pg_temp.step('publication');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.id('org'), pg_temp.id('doc'), v_p.publication_id,
    'ar:promote', '[{"source_path":["extraction","evidence_v1","structured_fields","expiration_date"],"evidence_ref":"c921a598b354d28d241fe99c10554df9","fact":{"field_key":"expiration_date","field_type":"date","field_value_text":null,"field_value_number":null,"field_value_date":"2030-09-09","field_value_boolean":null,"source":"evidence_v1","confidence":0.85,"data":null,"created_by":null}}]'::jsonb);
  IF v_g.generation_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'AR1 fixture generation %', v_g.generation_status; END IF;
  PERFORM pg_temp.step('generation');
  INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
    VALUES (v_g.generation_id, ARRAY['expiration_date'], 'disposable_revision_test');
  PERFORM pg_temp.step('revocation');
  IF pg_temp.rev('other') IS DISTINCT FROM v_other THEN RAISE EXCEPTION 'AR1 another document''s revision moved'; END IF;
  RAISE NOTICE 'AR1_REVISION_TRACKS_SAME_BYTE_AUTHORITY_CHANGES=PASS (% steps)', (SELECT count(*) FROM ar_seen);
END $$;

DO $$
DECLARE v_service text := pg_temp.rev('doc');
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id('actor'))::text, true);
  PERFORM set_config('request.jwt.claim.sub', pg_temp.id('actor')::text, true);
  IF pg_temp.rev('doc') IS DISTINCT FROM v_service THEN RAISE EXCEPTION 'AR2 member of the organization: %', pg_temp.rev('doc'); END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id('stranger'))::text, true);
  PERFORM set_config('request.jwt.claim.sub', pg_temp.id('stranger')::text, true);
  IF pg_temp.rev('doc') IS NOT NULL THEN RAISE EXCEPTION 'AR2 another organization read a revision'; END IF;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RAISE NOTICE 'AR2_REVISION_SCOPED_TO_THE_MEMBER_ORGANIZATION=PASS';
END $$;

DO $$ BEGIN
  IF has_function_privilege('anon', 'public.authority_revision(public.documents)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.authority_revision(public.documents)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.authority_revision(public.documents)', 'EXECUTE')
     OR (SELECT pronargs FROM pg_proc WHERE oid = 'public.authority_revision(public.documents)'::regprocedure) <> 1 THEN
    RAISE EXCEPTION 'AR3 computed-field shape or grants';
  END IF;
  RAISE NOTICE 'AR3_COMPUTED_FIELD_SHAPE_AND_GRANTS=PASS';
END $$;
ROLLBACK;
