\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable F-3 control';
CREATE TEMP TABLE org AS SELECT gen_random_uuid() AS id;
INSERT INTO public.organizations(id, name) SELECT id, 'f3 org' FROM org;
CREATE FUNCTION pg_temp.run(p_key text, p_payload jsonb, p_cands jsonb) RETURNS record LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_org uuid := (SELECT id FROM org); v_r record; v_p record; v_g record;
BEGIN
  INSERT INTO public.documents(id, organization_id, name, storage_path) VALUES (v_doc, v_org, p_key, 'f3/' || p_key);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, v_org, v_doc, repeat('a', 64), 'v1', 'application/pdf', 1, 'documents', 'f3/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, v_org, 'insert', p_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('a', 64), 'v1', 'f3:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(v_org, v_doc, v_p.publication_id,
    'f3:promote:' || p_key, p_cands);
  RETURN v_g;
END $$;
SELECT set_config('request.jwt.claim.role', 'service_role', false);
DO $$
DECLARE v_g record; v_verdict text; v_reason text;
BEGIN
  v_g := pg_temp.run('exact', '{"extraction":{"evidence_v1":{"parser_version":"evidence_v1","page_text":[{"page_number":1,"text":"The total contract amount shall not exceed $1,500,000 for all work.","source_method":"pdf_text","physical_page_mapping_origin":"extractor_page"}],"structured_fields":{"nte_amount":1500000},"section_signals":{},"claim_spans":[{"id":"8c9307e109d7e910d2ea6a60f1215b30","source_path":["extraction","evidence_v1","structured_fields","nte_amount"],"rule":"evidence_v1.nte_amount@1","transform":"decimal","layer":"evidence_v1.page_text","page":1,"start":32,"end":53,"quote":"not exceed $1,500,000","capture_start":12,"capture_end":21}]}}}'::jsonb, '[{"source_path":["extraction","evidence_v1","structured_fields","nte_amount"],"evidence_ref":"8c9307e109d7e910d2ea6a60f1215b30","fact":{"field_key":"nte_amount","field_type":"number","field_value_text":null,"field_value_number":1500000,"field_value_date":null,"field_value_boolean":null,"source":"evidence_v1","confidence":0.85,"data":null,"created_by":null}}]'::jsonb);
  SELECT evidence_verdict, withholding_reason INTO v_verdict, v_reason FROM public.source_output_generation_candidates WHERE generation_id = v_g.generation_id;
  RAISE NOTICE 'F3_EXACT value=1500000 ref=8c9307e109d7e910d2ea6a60f1215b30 verdict=% reason=% status=%', v_verdict, v_reason, v_g.generation_status;
  IF v_verdict IS DISTINCT FROM 'verified' THEN RAISE EXCEPTION 'F3_exact expected verified'; END IF;
  v_g := pg_temp.run('scaled', '{"extraction":{"evidence_v1":{"parser_version":"evidence_v1","page_text":[{"page_number":1,"text":"The not-to-exceed amount of this Agreement is $1.5 million.","source_method":"pdf_text","physical_page_mapping_origin":"extractor_page"}],"structured_fields":{"nte_amount":1500000},"section_signals":{},"claim_withholdings":[{"source_path":["extraction","evidence_v1","structured_fields","nte_amount"],"reason":"claim_derived_value_unsupported"}]}}}'::jsonb, '[{"source_path":["extraction","evidence_v1","structured_fields","nte_amount"],"evidence_ref":null,"fact":{"field_key":"nte_amount","field_type":"number","field_value_text":null,"field_value_number":1500000,"field_value_date":null,"field_value_boolean":null,"source":"evidence_v1","confidence":0.85,"data":null,"created_by":null}}]'::jsonb);
  SELECT evidence_verdict, withholding_reason INTO v_verdict, v_reason FROM public.source_output_generation_candidates WHERE generation_id = v_g.generation_id;
  RAISE NOTICE 'F3_SCALED value=1500000 ref=null verdict=% reason=% status=%', v_verdict, v_reason, v_g.generation_status;
  IF v_verdict = 'verified' OR v_reason IS DISTINCT FROM 'claim_derived_value_unsupported' THEN RAISE EXCEPTION 'F3_scaled expected withheld claim_derived_value_unsupported'; END IF;
  v_g := pg_temp.run('legacy_prefix', '{"extraction":{"evidence_v1":{"parser_version":"evidence_v1","page_text":[{"page_number":1,"text":"The not-to-exceed amount of this Agreement is $1.5 million.","source_method":"pdf_text","physical_page_mapping_origin":"extractor_page"}],"structured_fields":{"nte_amount":1.5},"section_signals":{},"claim_spans":[{"id":"legacy-span","source_path":["extraction","evidence_v1","structured_fields","nte_amount"],"rule":"evidence_v1.nte_amount@1","transform":"decimal","layer":"evidence_v1.page_text","page":1,"start":4,"end":50,"quote":"not-to-exceed amount of this Agreement is $1.5","capture_start":43,"capture_end":46}]}}}'::jsonb, '[{"source_path":["extraction","evidence_v1","structured_fields","nte_amount"],"evidence_ref":"legacy-span","fact":{"field_key":"nte_amount","field_type":"number","field_value_text":null,"field_value_number":1.5,"field_value_date":null,"field_value_boolean":null,"source":"evidence_v1","confidence":0.85,"data":null,"created_by":null}}]'::jsonb);
  SELECT evidence_verdict, withholding_reason INTO v_verdict, v_reason FROM public.source_output_generation_candidates WHERE generation_id = v_g.generation_id;
  RAISE NOTICE 'F3_LEGACY_PREFIX value=1.5 ref=legacy-span verdict=% reason=% status=%', v_verdict, v_reason, v_g.generation_status;
  IF v_verdict IS DISTINCT FROM 'verified' THEN RAISE EXCEPTION 'F3_legacy_prefix expected verified'; END IF;
END $$;
ROLLBACK;
