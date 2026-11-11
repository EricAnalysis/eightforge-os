\set ON_ERROR_STOP on
-- Disposable PostgreSQL/PostgREST fixture. Every assertion raises; all data rolls back.
BEGIN;
INSERT INTO public.organizations(id, name)
VALUES ('a2000000-0000-4000-8000-000000000001', 'A2 normalization fixture');
INSERT INTO public.projects(id, organization_id, name)
VALUES ('a2000000-0000-4000-8000-000000000002',
        'a2000000-0000-4000-8000-000000000001', 'A2 fixture project');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path)
VALUES ('a2000000-0000-4000-8000-000000000003',
        'a2000000-0000-4000-8000-000000000001',
        'a2000000-0000-4000-8000-000000000002', 'A2 fixture.pdf', 'a2/fixture.pdf');
SELECT set_config('request.jwt.claim.role', 'service_role', false);

DO $a2$
DECLARE
  v_org uuid := 'a2000000-0000-4000-8000-000000000001';
  v_doc uuid := 'a2000000-0000-4000-8000-000000000003';
  v_a uuid;
  v_b uuid;
  v_c uuid;
  v_reservation uuid;
  v_generation uuid;
  v_returned uuid;
  v_inserted boolean;
  v_count bigint;
  v_facts jsonb := '[{"field_key":"contract_ceiling","field_type":"number",'
                 || '"field_value_number":100,"source":"heuristic_extraction"}]';
BEGIN
  SELECT reservation_id, candidate_id INTO v_reservation, v_a
  FROM public.reserve_blob_extraction_publication(
    v_doc, v_org, 'insert', '{"extraction":{"text_preview":"Usable A"}}', NULL, NULL);
  PERFORM 1 FROM public.publish_blob_extraction_reservation(
    v_reservation, 0, ARRAY[v_a], v_a);

  SELECT generation_id, inserted INTO v_generation, v_inserted
  FROM public.promote_source_bound_normalized_facts(v_org, v_doc, v_a, 1, 'a2:A:v1', v_facts);
  IF NOT v_inserted OR v_generation IS NULL THEN
    RAISE EXCEPTION 'A2 FAIL: A generation did not complete';
  END IF;
  SELECT count(*) INTO v_count FROM public.document_extractions
    WHERE document_id = v_doc AND field_key = 'contract_ceiling'
      AND status = 'active' AND source_generation_id = v_generation;
  IF v_count <> 1 THEN RAISE EXCEPTION 'A2 FAIL: A fact is absent'; END IF;

  BEGIN
    PERFORM public.promote_source_bound_normalized_facts(
      v_org, v_doc, v_a, 1, 'a2:A:v1', '[{"field_key":"other","field_type":"text"}]');
    RAISE EXCEPTION 'A2 FAIL: changed replay accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.document_extractions(document_id, organization_id, field_key, status)
    VALUES (v_doc, v_org, 'direct_bypass', 'active');
    RAISE EXCEPTION 'A2 FAIL: direct fact insert accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- B has no usable source content. The application therefore keeps A preferred.
  SELECT reservation_id, candidate_id INTO v_reservation, v_b
  FROM public.reserve_blob_extraction_publication(
    v_doc, v_org, 'insert', '{"extraction":{"text_preview":""}}', NULL, NULL);
  PERFORM 1 FROM public.publish_blob_extraction_reservation(
    v_reservation, 1, ARRAY[v_b, v_a], v_a);
  BEGIN
    PERFORM public.promote_source_bound_normalized_facts(
      v_org, v_doc, v_b, 2, 'a2:B:v2', v_facts);
    RAISE EXCEPTION 'A2 FAIL: nonpreferred B promoted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  SELECT generation_id, inserted INTO v_returned, v_inserted
  FROM public.promote_source_bound_normalized_facts(v_org, v_doc, v_a, 1, 'a2:A:v1', v_facts);
  IF v_inserted OR v_returned IS DISTINCT FROM v_generation THEN
    RAISE EXCEPTION 'A2 FAIL: exact historical replay changed';
  END IF;
  SELECT generation_id, inserted INTO v_returned, v_inserted
  FROM public.promote_source_bound_normalized_facts(v_org, v_doc, v_a, 2, 'a2:A:v2', v_facts);
  IF NOT v_inserted OR v_returned = v_generation THEN
    RAISE EXCEPTION 'A2 FAIL: A revalidation did not create a new generation';
  END IF;

  SELECT reservation_id, candidate_id INTO v_reservation, v_c
  FROM public.reserve_blob_extraction_publication(
    v_doc, v_org, 'insert', '{"extraction":{"text_preview":"Usable C"}}', NULL, NULL);
  PERFORM 1 FROM public.publish_blob_extraction_reservation(
    v_reservation, 2, ARRAY[v_c, v_b, v_a], v_c);
  BEGIN
    PERFORM public.promote_source_bound_normalized_facts(
      v_org, v_doc, v_a, 2, 'a2:A:late', v_facts);
    RAISE EXCEPTION 'A2 FAIL: stale A promoted after C';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  SELECT generation_id, inserted INTO v_returned, v_inserted
  FROM public.promote_source_bound_normalized_facts(v_org, v_doc, v_c, 3, 'a2:C:v3', '[]');
  IF NOT v_inserted THEN RAISE EXCEPTION 'A2 FAIL: empty C set did not complete'; END IF;
  SELECT count(*) INTO v_count FROM public.document_extractions
    WHERE document_id = v_doc AND field_key IS NOT NULL AND status = 'active';
  IF v_count <> 0 THEN RAISE EXCEPTION 'A2 FAIL: empty C set retained stale facts'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.document_extractions
                 WHERE document_id = v_doc AND field_key = 'contract_ceiling'
                   AND status = 'superseded' AND source_generation_id = v_generation) THEN
    RAISE EXCEPTION 'A2 FAIL: historical A fact lost';
  END IF;
END;
$a2$;
ROLLBACK;
