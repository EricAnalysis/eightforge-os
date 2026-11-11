\set ON_ERROR_STOP on
-- Disposable, rollback-only proof of the observational A2 read RPC.
BEGIN;
INSERT INTO public.organizations(id, name)
VALUES ('a2300000-0000-4000-8000-000000000001', 'A2 current read fixture');
INSERT INTO public.projects(id, organization_id, name)
VALUES ('a2300000-0000-4000-8000-000000000002',
        'a2300000-0000-4000-8000-000000000001', 'A2 read project');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path)
VALUES ('a2300000-0000-4000-8000-000000000003',
        'a2300000-0000-4000-8000-000000000001',
        'a2300000-0000-4000-8000-000000000002', 'Read fixture.pdf', 'a2/read.pdf');
SELECT set_config('request.jwt.claim.role', 'service_role', false);

DO $a2_read$
DECLARE
  v_org uuid := 'a2300000-0000-4000-8000-000000000001';
  v_doc uuid := 'a2300000-0000-4000-8000-000000000003';
  v_a uuid;
  v_b uuid;
  v_reservation uuid;
  v_status text;
  v_source uuid;
  v_version bigint;
  v_generation uuid;
BEGIN
  SELECT publication_status INTO v_status
    FROM public.read_blob_source_output_generation(v_org, v_doc, 'normalization');
  IF v_status <> 'uninitialized' THEN RAISE EXCEPTION 'A2 READ: expected uninitialized'; END IF;

  SELECT reservation_id, candidate_id INTO v_reservation, v_a
    FROM public.reserve_blob_extraction_publication(
      v_doc, v_org, 'insert', '{"extraction":{"text_preview":"A"}}', NULL, NULL);
  PERFORM public.publish_blob_extraction_reservation(v_reservation, 0, ARRAY[v_a], v_a);
  SELECT publication_status, preferred_extraction_id, authority_version
    INTO v_status, v_source, v_version
    FROM public.read_blob_source_output_generation(v_org, v_doc, 'normalization');
  IF v_status <> 'pending' OR v_source <> v_a OR v_version <> 1 THEN
    RAISE EXCEPTION 'A2 READ: A pending identity mismatch';
  END IF;

  SELECT generation_id INTO v_generation
    FROM public.promote_source_bound_normalized_facts(
      v_org, v_doc, v_a, 1, 'a2:read:A', '[]'::jsonb);
  SELECT publication_status, generation_id INTO v_status, v_generation
    FROM public.read_blob_source_output_generation(v_org, v_doc, 'normalization');
  IF v_status <> 'complete' OR v_generation IS NULL THEN
    RAISE EXCEPTION 'A2 READ: A complete generation absent';
  END IF;
  SELECT publication_status INTO v_status
    FROM public.read_blob_source_output_generation(v_org, v_doc, 'canonical_intelligence');
  IF v_status <> 'legacy_unverified' THEN
    RAISE EXCEPTION 'A2 READ: normalization falsely acknowledged canonical owner';
  END IF;

  SELECT reservation_id, candidate_id INTO v_reservation, v_b
    FROM public.reserve_blob_extraction_publication(
      v_doc, v_org, 'insert', '{"extraction":{"text_preview":""}}', NULL, NULL);
  PERFORM public.publish_blob_extraction_reservation(v_reservation, 1, ARRAY[v_b, v_a], v_a);
  SELECT publication_status, preferred_extraction_id, authority_version
    INTO v_status, v_source, v_version
    FROM public.read_blob_source_output_generation(v_org, v_doc, 'normalization');
  IF v_status <> 'stale' OR v_source <> v_a OR v_version <> 2 THEN
    RAISE EXCEPTION 'A2 READ: B did not stale A completion';
  END IF;
  INSERT INTO public.source_output_generations(
    organization_id, document_id, source_family, source_identity,
    source_extraction_id, authority_version, owner, status,
    output_digest_sha256, request_key, request_payload)
  VALUES (v_org, v_doc, 'blob_extraction', v_a::text, v_a, 2,
          'normalization', 'failed', repeat('0', 64), 'a2:read:failed', '{}'::jsonb);
  SELECT publication_status, preferred_extraction_id, authority_version
    INTO v_status, v_source, v_version
    FROM public.read_blob_source_output_generation(v_org, v_doc, 'normalization');
  IF v_status <> 'failed' OR v_source <> v_a OR v_version <> 2 THEN
    RAISE EXCEPTION 'A2 READ: failed owner outcome not represented';
  END IF;
  SELECT publication_status INTO v_status
    FROM public.read_blob_source_output_generation(
      'a2300000-0000-4000-8000-000000000099', v_doc, 'normalization');
  IF v_status <> 'not_found' THEN RAISE EXCEPTION 'A2 READ: cross-org read accepted'; END IF;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  BEGIN
    PERFORM public.read_blob_source_output_generation(v_org, v_doc, 'normalization');
    RAISE EXCEPTION 'A2 READ: non-service role accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$a2_read$;
ROLLBACK;
