-- Publish the independent semantic counterexamples before migration 320000.
-- This fixture runs from 300000 or 310000. At 310000 the valid aggregate
-- fixture is already refused, while the two invalid ceilings still serve.
\set ON_ERROR_STOP 1
DO $$ BEGIN
  IF to_regprocedure('extraction_authority_private.a2_final_named_claim(text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'scope upgrade pre-state must be built before 20261117320000';
  END IF;
END $$;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable V1 acceptance semantic upgrade test';
CREATE TABLE public.sa_upgrade_fixture (k text PRIMARY KEY, id uuid NOT NULL, publication uuid, generation uuid,
  candidates jsonb, field text, revoked boolean);
INSERT INTO public.sa_upgrade_fixture(k, id) VALUES ('org', gen_random_uuid());
INSERT INTO public.organizations(id, name) SELECT id, 'V1 acceptance semantic upgrade org' FROM public.sa_upgrade_fixture WHERE k = 'org';
SELECT set_config('request.jwt.claim.role', 'service_role', false);
CREATE FUNCTION pg_temp.org() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.sa_upgrade_fixture WHERE k = 'org' $$;
CREATE FUNCTION pg_temp.publish(p_key text, p_payload jsonb, p_cands jsonb, p_field text, p_revoked boolean) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record;
BEGIN
  INSERT INTO public.documents(id, organization_id, name, storage_path, document_type)
    VALUES (v_doc, pg_temp.org(), p_key, 'sau/' || p_key, 'contract');
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.org(), v_doc, repeat('e', 64), 'v1', 'application/pdf', 1, 'documents', 'sau/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.org(), 'insert', p_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('e', 64), 'v1', 'sau:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.org(), v_doc, v_p.publication_id,
    'sau:promote:' || p_key, p_cands);
  INSERT INTO public.sa_upgrade_fixture(k, id, publication, generation, candidates, field, revoked)
    VALUES (p_key, v_doc, v_p.publication_id, v_g.generation_id, p_cands, p_field, p_revoked);
  RETURN v_g.generation_status;
END $$;
DO $$
DECLARE v_status text; v_served integer; v_n integer := 0;
  v_warranty_held boolean := to_regprocedure('extraction_authority_private.a2_final_document_sentences(jsonb)') IS NOT NULL;
BEGIN
  v_status := pg_temp.publish('ef_uppercase_board_vote', '{"extraction":{"evidence_v1":{"parser_version":"evidence_v1","page_text":[{"page_number":1,"text":"Contractor compensation under this agreement shall not exceed $410,000.","source_method":"pdf_text","physical_page_mapping_origin":"extractor_page"},{"page_number":2,"text":"THIS CAP REQUIRES A FAVORABLE\nVOTE OF THE BOARD.","source_method":"pdf_text","physical_page_mapping_origin":"extractor_page"}],"structured_fields":{"nte_amount":410000},"section_signals":{},"claim_spans":[{"id":"504198278ee33573aec6bf871c19f508","source_path":["extraction","evidence_v1","structured_fields","nte_amount"],"rule":"evidence_v1.nte_amount@1","transform":"decimal","layer":"evidence_v1.page_text","page":1,"start":51,"end":70,"quote":"not exceed $410,000","capture_start":12,"capture_end":19}]}}}'::jsonb, '[{"source_path":["extraction","evidence_v1","structured_fields","nte_amount"],"evidence_ref":"504198278ee33573aec6bf871c19f508","fact":{"field_key":"nte_amount","field_type":"number","field_value_text":null,"field_value_number":410000,"field_value_date":null,"field_value_boolean":null,"source":"evidence_v1","confidence":0.85,"data":null,"created_by":null}}]'::jsonb, 'nte_amount', true);
  IF v_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'pre: % did not verify under the pre-closure rules: %', 'ef_uppercase_board_vote', v_status; END IF;
  SELECT count(*) INTO v_served FROM public.read_a2_current_document_facts(pg_temp.org(),
    (SELECT id FROM public.sa_upgrade_fixture WHERE k = 'ef_uppercase_board_vote')) WHERE field_key = 'nte_amount';
  IF v_served <> 1 THEN RAISE EXCEPTION 'pre: % not served (the control would pass for the wrong reason)', 'ef_uppercase_board_vote'; END IF;
  v_n := v_n + 1;
  v_status := pg_temp.publish('ef_distant_funding_condition', '{"extraction":{"evidence_v1":{"parser_version":"evidence_v1","page_text":[{"page_number":1,"text":"Contractor compensation under this agreement shall not exceed $410,000.","source_method":"pdf_text","physical_page_mapping_origin":"extractor_page"},{"page_number":2,"text":"Invoicing and reporting instructions appear in Appendix B.","source_method":"pdf_text","physical_page_mapping_origin":"extractor_page"},{"page_number":3,"text":"This cap applies only if the Comptroller certifies availability of funds.","source_method":"pdf_text","physical_page_mapping_origin":"extractor_page"}],"structured_fields":{"nte_amount":410000},"section_signals":{},"claim_spans":[{"id":"504198278ee33573aec6bf871c19f508","source_path":["extraction","evidence_v1","structured_fields","nte_amount"],"rule":"evidence_v1.nte_amount@1","transform":"decimal","layer":"evidence_v1.page_text","page":1,"start":51,"end":70,"quote":"not exceed $410,000","capture_start":12,"capture_end":19}]}}}'::jsonb, '[{"source_path":["extraction","evidence_v1","structured_fields","nte_amount"],"evidence_ref":"504198278ee33573aec6bf871c19f508","fact":{"field_key":"nte_amount","field_type":"number","field_value_text":null,"field_value_number":410000,"field_value_date":null,"field_value_boolean":null,"source":"evidence_v1","confidence":0.85,"data":null,"created_by":null}}]'::jsonb, 'nte_amount', true);
  IF v_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'pre: % did not verify under the pre-closure rules: %', 'ef_distant_funding_condition', v_status; END IF;
  SELECT count(*) INTO v_served FROM public.read_a2_current_document_facts(pg_temp.org(),
    (SELECT id FROM public.sa_upgrade_fixture WHERE k = 'ef_distant_funding_condition')) WHERE field_key = 'nte_amount';
  IF v_served <> 1 THEN RAISE EXCEPTION 'pre: % not served (the control would pass for the wrong reason)', 'ef_distant_funding_condition'; END IF;
  v_n := v_n + 1;
  v_status := pg_temp.publish('ef_warranty_sublimit_distinct_from_aggregate', '{"extraction":{"evidence_v1":{"parser_version":"evidence_v1","page_text":[{"page_number":1,"text":"Contractor compensation under this agreement shall not exceed $410,000. Invoices are due monthly. Payment instructions are in Appendix B.","source_method":"pdf_text","physical_page_mapping_origin":"extractor_page"},{"page_number":2,"text":"The extended warranty liability limit is $45,000 for equipment repairs.","source_method":"pdf_text","physical_page_mapping_origin":"extractor_page"}],"structured_fields":{"nte_amount":410000},"section_signals":{},"claim_spans":[{"id":"504198278ee33573aec6bf871c19f508","source_path":["extraction","evidence_v1","structured_fields","nte_amount"],"rule":"evidence_v1.nte_amount@1","transform":"decimal","layer":"evidence_v1.page_text","page":1,"start":51,"end":70,"quote":"not exceed $410,000","capture_start":12,"capture_end":19}]}}}'::jsonb, '[{"source_path":["extraction","evidence_v1","structured_fields","nte_amount"],"evidence_ref":"504198278ee33573aec6bf871c19f508","fact":{"field_key":"nte_amount","field_type":"number","field_value_text":null,"field_value_number":410000,"field_value_date":null,"field_value_boolean":null,"source":"evidence_v1","confidence":0.85,"data":null,"created_by":null}}]'::jsonb, 'nte_amount', false);
  IF v_status IS DISTINCT FROM (CASE WHEN v_warranty_held THEN 'pending_evidence_review' ELSE 'complete' END) THEN
    RAISE EXCEPTION 'pre: wrong aggregate status %, already on 310000=%', v_status, v_warranty_held;
  END IF;
  SELECT count(*) INTO v_served FROM public.read_a2_current_document_facts(pg_temp.org(),
    (SELECT id FROM public.sa_upgrade_fixture WHERE k = 'ef_warranty_sublimit_distinct_from_aggregate')) WHERE field_key = 'nte_amount';
  IF v_served <> (CASE WHEN v_warranty_held THEN 0 ELSE 1 END) THEN
    RAISE EXCEPTION 'pre: wrong aggregate serving result %, already on 310000=%', v_served, v_warranty_held;
  END IF;
  v_n := v_n + 1;
  RAISE NOTICE 'SCOPE_PRE_PUBLICATION_EXPECTATIONS=PASS (% generations, already on 310000=%)', v_n, v_warranty_held;
END $$;
