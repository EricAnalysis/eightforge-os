\set ON_ERROR_STOP on
-- A2 source-bound promotion against the final (verified, evidence-qualified,
-- mode-gated) contract. Disposable; every assertion raises; all data,
-- including the disposable authoritative mode, rolls back.
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode
  SET mode = 'authoritative', reason = 'disposable A2 promotion CI fixture';
INSERT INTO public.organizations(id, name)
VALUES ('a2000000-0000-4000-8000-000000000001', 'A2 normalization fixture');
INSERT INTO public.projects(id, organization_id, name)
VALUES ('a2000000-0000-4000-8000-000000000002',
        'a2000000-0000-4000-8000-000000000001', 'A2 fixture project');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path)
VALUES ('a2000000-0000-4000-8000-000000000003',
        'a2000000-0000-4000-8000-000000000001',
        'a2000000-0000-4000-8000-000000000002', 'A2 fixture.pdf', 'a2/fixture.pdf');
INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
VALUES ('a2000000-0000-4000-8000-000000000004', 'a2000000-0000-4000-8000-000000000001',
        'a2000000-0000-4000-8000-000000000003', repeat('a', 64), 'v1', 'application/pdf', 1,
        'documents', 'a2/fixture.pdf');
SELECT set_config('request.jwt.claim.role', 'service_role', false);

-- A payload whose one claim is a typed field proven by an exact form observation
-- from this document's verified source, and the candidate the normalizer emits.
CREATE FUNCTION pg_temp.payload(p_value text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('fields', jsonb_build_object('typed_fields', jsonb_build_object('contract_number', p_value)),
    'extraction', jsonb_build_object('content_layers_v1', jsonb_build_object('pdf', jsonb_build_object(
      'evidence', jsonb_build_array(jsonb_build_object('id', 'ev-contract', 'kind', 'form_field',
        'source_document_id', 'a2000000-0000-4000-8000-000000000003',
        'source_artifact_id', 'a2000000-0000-4000-8000-000000000004', 'weak', false, 'value', p_value,
        'location', jsonb_build_object('page', 1, 'label', 'Contract Number'))))))) $$;
CREATE FUNCTION pg_temp.cands(p_value text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array(jsonb_build_object(
    'source_path', jsonb_build_array('fields', 'typed_fields', 'contract_number'),
    'evidence_ref', 'ev-contract',
    'fact', jsonb_build_object('field_key', 'contract_number', 'field_type', 'text',
      'field_value_text', p_value, 'field_value_number', NULL, 'field_value_date', NULL,
      'field_value_boolean', NULL, 'source', 'heuristic_extraction', 'confidence', 0.7,
      'data', NULL, 'created_by', NULL))) $$;
CREATE FUNCTION pg_temp.publish(p_data jsonb, p_expected bigint, p_ids uuid[], p_preferred uuid, p_request text)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_r record; v_p record;
BEGIN
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(
    'a2000000-0000-4000-8000-000000000003', 'a2000000-0000-4000-8000-000000000001', 'insert', p_data, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(
    v_r.reservation_id, p_expected, array_prepend(v_r.candidate_id, p_ids),
    coalesce(p_preferred, v_r.candidate_id), 'a2000000-0000-4000-8000-000000000004',
    repeat('a', 64), 'v1', p_request, 'ci');
  RETURN v_p.publication_id;
END $$;

DO $a2$
DECLARE
  v_org uuid := 'a2000000-0000-4000-8000-000000000001';
  v_doc uuid := 'a2000000-0000-4000-8000-000000000003';
  v_a uuid;
  v_b uuid;
  v_pub1 uuid;
  v_pub2 uuid;
  v_pub3 uuid;
  v_r record;
  v_generation uuid;
  v_count bigint;
BEGIN
  -- The pre-evidence six-argument RPC is an explicit refusal.
  BEGIN
    PERFORM public.promote_source_bound_normalized_facts(v_org, v_doc, gen_random_uuid(), 1, 'a2:old', '[]');
    RAISE EXCEPTION 'A2 FAIL: retired promotion RPC accepted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;

  -- A: verified publication, then a complete evidence-qualified generation.
  v_pub1 := pg_temp.publish(pg_temp.payload('C-1'), 0, '{}', NULL, 'a2:pub:A');
  SELECT preferred_extraction_id INTO v_a FROM public.document_extraction_publications WHERE id = v_pub1;
  SELECT * INTO v_r FROM public.promote_evidence_qualified_normalization(v_org, v_doc, v_pub1, 'a2:A:v1', pg_temp.cands('C-1'));
  IF NOT v_r.inserted OR v_r.generation_status <> 'complete' THEN
    RAISE EXCEPTION 'A2 FAIL: A generation did not complete: %', row_to_json(v_r);
  END IF;
  v_generation := v_r.generation_id;
  SELECT count(*) INTO v_count FROM public.document_extractions
    WHERE document_id = v_doc AND field_key = 'contract_number' AND field_value_text = 'C-1'
      AND status = 'active' AND source_generation_id = v_generation;
  IF v_count <> 1 THEN RAISE EXCEPTION 'A2 FAIL: A fact is absent'; END IF;

  BEGIN
    PERFORM public.promote_evidence_qualified_normalization(v_org, v_doc, v_pub1, 'a2:A:v1', pg_temp.cands('C-9'));
    RAISE EXCEPTION 'A2 FAIL: changed replay accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  SELECT * INTO v_r FROM public.promote_evidence_qualified_normalization(v_org, v_doc, v_pub1, 'a2:A:v1', pg_temp.cands('C-1'));
  IF v_r.inserted OR v_r.generation_id IS DISTINCT FROM v_generation THEN
    RAISE EXCEPTION 'A2 FAIL: exact replay changed';
  END IF;
  BEGIN
    INSERT INTO public.document_extractions(document_id, organization_id, field_key, status)
    VALUES (v_doc, v_org, 'direct_bypass', 'active');
    RAISE EXCEPTION 'A2 FAIL: direct fact insert accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- B has no usable source content, so the application keeps A preferred. The
  -- A1 advance invalidates A's facts until A is revalidated at the new version.
  v_pub2 := pg_temp.publish('{"extraction":{"text_preview":""}}', 1, ARRAY[v_a], v_a, 'a2:pub:B');
  SELECT extraction_id INTO v_b FROM public.document_extraction_publications WHERE id = v_pub2;
  IF (SELECT preferred_extraction_id FROM public.document_extraction_publications WHERE id = v_pub2) <> v_a
     OR EXISTS (SELECT 1 FROM public.document_extractions WHERE document_id = v_doc
                AND field_key IS NOT NULL AND status = 'active') THEN
    RAISE EXCEPTION 'A2 FAIL: A1 advance did not invalidate A facts';
  END IF;
  BEGIN
    PERFORM public.promote_evidence_qualified_normalization(v_org, v_doc, v_pub1, 'a2:A:late', pg_temp.cands('C-1'));
    RAISE EXCEPTION 'A2 FAIL: stale publication promoted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  SELECT * INTO v_r FROM public.promote_evidence_qualified_normalization(v_org, v_doc, v_pub2, 'a2:A:v2', pg_temp.cands('C-1'));
  IF NOT v_r.inserted OR v_r.generation_id = v_generation OR v_r.generation_status <> 'complete'
     OR v_r.authority_version <> 2 THEN
    RAISE EXCEPTION 'A2 FAIL: A revalidation did not create a new generation';
  END IF;

  -- C is usable and newer: it becomes preferred; A's revalidated facts are
  -- invalidated and its generations remain as superseded history.
  v_pub3 := pg_temp.publish(pg_temp.payload('C-3'), 2, ARRAY[v_b, v_a], NULL, 'a2:pub:C');
  BEGIN
    PERFORM public.promote_evidence_qualified_normalization(v_org, v_doc, v_pub2, 'a2:A:after-C', pg_temp.cands('C-1'));
    RAISE EXCEPTION 'A2 FAIL: stale A promoted after C';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  SELECT * INTO v_r FROM public.promote_evidence_qualified_normalization(v_org, v_doc, v_pub3, 'a2:C:v3', pg_temp.cands('C-3'));
  IF NOT v_r.inserted OR v_r.generation_status <> 'complete' THEN
    RAISE EXCEPTION 'A2 FAIL: C generation did not complete';
  END IF;
  SELECT count(*) INTO v_count FROM public.document_extractions
    WHERE document_id = v_doc AND field_key IS NOT NULL AND status = 'active';
  IF v_count <> 1 OR NOT EXISTS (SELECT 1 FROM public.document_extractions WHERE document_id = v_doc
       AND field_key = 'contract_number' AND field_value_text = 'C-3' AND status = 'active'
       AND source_generation_id = v_r.generation_id) THEN
    RAISE EXCEPTION 'A2 FAIL: C did not replace stale facts exactly';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.document_extractions
                 WHERE document_id = v_doc AND field_key = 'contract_number'
                   AND status = 'superseded' AND source_generation_id = v_generation) THEN
    RAISE EXCEPTION 'A2 FAIL: historical A fact lost';
  END IF;
END;
$a2$;
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
