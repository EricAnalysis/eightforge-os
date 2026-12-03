\set ON_ERROR_STOP on
-- Disposable, rollback-only proof of the observational A2 read RPC against the
-- final (verified, evidence-qualified, mode-gated) contract. The disposable
-- authoritative mode rolls back too.
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode
  SET mode = 'authoritative', reason = 'disposable A2 read CI fixture';
INSERT INTO public.organizations(id, name)
VALUES ('a2300000-0000-4000-8000-000000000001', 'A2 current read fixture');
INSERT INTO public.projects(id, organization_id, name)
VALUES ('a2300000-0000-4000-8000-000000000002',
        'a2300000-0000-4000-8000-000000000001', 'A2 read project');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path)
VALUES ('a2300000-0000-4000-8000-000000000003',
        'a2300000-0000-4000-8000-000000000001',
        'a2300000-0000-4000-8000-000000000002', 'Read fixture.pdf', 'a2/read.pdf');
INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
VALUES ('a2300000-0000-4000-8000-000000000004', 'a2300000-0000-4000-8000-000000000001',
        'a2300000-0000-4000-8000-000000000003', repeat('b', 64), 'v1', 'application/pdf', 1,
        'documents', 'a2/read.pdf');
SELECT set_config('request.jwt.claim.role', 'service_role', false);

CREATE FUNCTION pg_temp.cands() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array(jsonb_build_object(
    'source_path', jsonb_build_array('fields', 'typed_fields', 'contract_number'),
    'evidence_ref', 'ev-contract',
    'fact', jsonb_build_object('field_key', 'contract_number', 'field_type', 'text',
      'field_value_text', 'R-1', 'field_value_number', NULL, 'field_value_date', NULL,
      'field_value_boolean', NULL, 'source', 'heuristic_extraction', 'confidence', 0.7,
      'data', NULL, 'created_by', NULL))) $$;
CREATE FUNCTION pg_temp.publish(p_data jsonb, p_expected bigint, p_ids uuid[], p_preferred uuid, p_request text)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_r record; v_p record;
BEGIN
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(
    'a2300000-0000-4000-8000-000000000003', 'a2300000-0000-4000-8000-000000000001', 'insert', p_data, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(
    v_r.reservation_id, p_expected, array_prepend(v_r.candidate_id, p_ids),
    coalesce(p_preferred, v_r.candidate_id), 'a2300000-0000-4000-8000-000000000004',
    repeat('b', 64), 'v1', p_request, 'ci');
  RETURN v_p.publication_id;
END $$;

DO $a2_read$
DECLARE
  v_org uuid := 'a2300000-0000-4000-8000-000000000001';
  v_doc uuid := 'a2300000-0000-4000-8000-000000000003';
  v_a uuid;
  v_pub1 uuid;
  v_pub2 uuid;
  v_status text;
  v_source uuid;
  v_version bigint;
  v_generation uuid;
BEGIN
  SELECT publication_status INTO v_status
    FROM public.read_blob_source_output_generation(v_org, v_doc, 'normalization');
  IF v_status <> 'uninitialized' THEN RAISE EXCEPTION 'A2 READ: expected uninitialized'; END IF;

  v_pub1 := pg_temp.publish(jsonb_build_object(
    'fields', jsonb_build_object('typed_fields', jsonb_build_object('contract_number', 'R-1')),
    'extraction', jsonb_build_object('content_layers_v1', jsonb_build_object('pdf', jsonb_build_object(
      'evidence', jsonb_build_array(jsonb_build_object('id', 'ev-contract', 'kind', 'form_field',
        'source_document_id', 'a2300000-0000-4000-8000-000000000003',
        'source_artifact_id', 'a2300000-0000-4000-8000-000000000004', 'weak', false, 'value', 'R-1',
        'location', jsonb_build_object('page', 1, 'label', 'Contract Number'))))))),
    0, '{}', NULL, 'a2:read:pub:A');
  SELECT preferred_extraction_id INTO v_a FROM public.document_extraction_publications WHERE id = v_pub1;
  SELECT publication_status, preferred_extraction_id, authority_version
    INTO v_status, v_source, v_version
    FROM public.read_blob_source_output_generation(v_org, v_doc, 'normalization');
  IF v_status <> 'pending' OR v_source <> v_a OR v_version <> 1 THEN
    RAISE EXCEPTION 'A2 READ: A pending identity mismatch';
  END IF;

  PERFORM public.promote_evidence_qualified_normalization(v_org, v_doc, v_pub1, 'a2:read:A', pg_temp.cands());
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

  v_pub2 := pg_temp.publish('{"extraction":{"text_preview":""}}', 1, ARRAY[v_a], v_a, 'a2:read:pub:B');
  SELECT publication_status, preferred_extraction_id, authority_version
    INTO v_status, v_source, v_version
    FROM public.read_blob_source_output_generation(v_org, v_doc, 'normalization');
  IF v_status <> 'stale' OR v_source <> v_a OR v_version <> 2 THEN
    RAISE EXCEPTION 'A2 READ: B did not stale A completion';
  END IF;
  -- A failed owner outcome at the current version, through the A4 failure RPC.
  PERFORM public.record_failed_evidence_qualified_normalization(
    v_org, v_doc, v_pub2, 'a2:read:failed', pg_temp.cands(), '55000', 'fixture failure');
  SELECT publication_status, preferred_extraction_id, authority_version
    INTO v_status, v_source, v_version
    FROM public.read_blob_source_output_generation(v_org, v_doc, 'normalization');
  IF v_status <> 'failed' OR v_source <> v_a OR v_version <> 2 THEN
    RAISE EXCEPTION 'A2 READ: failed owner outcome not represented (%)', v_status;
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
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
