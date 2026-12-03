-- V1 governing source availability (20261128030000): availability rows of the
-- qualification read over actual A1/A2 lifecycle. Generated; see
-- docs/audits/v1-governing-source-availability-2026-11-28.
-- V1 cross-document ceiling qualification (20261128010000): the qualification
-- read over actual A1 publication and A2 promotion. Generated; see
-- docs/audits/v1-cross-document-authority-2026-11-28.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode SET mode='authoritative',reason='independent crossdoc';
SELECT set_config('request.jwt.claim.role','service_role',true);
CREATE FUNCTION pg_temp.publish_ceiling(
  org uuid, doc uuid, previous_version integer, amount numeric, pages text[], revision text, evidence jsonb, candidate_rows jsonb
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  path text := 'ceiling/' || doc;
  source_sha text := encode(sha256(convert_to(array_to_string(pages, E'\n') || revision, 'UTF8')), 'hex');
  source_art uuid := gen_random_uuid();
  source_path jsonb := '["extraction","evidence_v1","structured_fields","nte_amount"]';
  physical_pages jsonb;
  quote text := substring(pages[1] FROM 'not exceed \$[0-9,]+(?:\.[0-9]{2})?');
  snapshot jsonb;
  candidate jsonb;
  reserved record;
  candidate_ids uuid[];
  published record;
  promoted record;
BEGIN
  snapshot := jsonb_build_object('extraction', jsonb_build_object('evidence_v1', evidence));
  candidate := candidate_rows;
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
  VALUES (source_art, org, doc, source_sha, revision, 'application/pdf', 100, 'documents', path);
  SELECT * INTO reserved FROM public.reserve_blob_extraction_publication(doc, org, 'insert', snapshot, NULL, NULL);
  SELECT array_agg(id ORDER BY created_at DESC NULLS FIRST, id DESC) INTO candidate_ids
  FROM (
    SELECT id, created_at FROM public.document_extractions WHERE document_id = doc AND field_key IS NULL
    UNION ALL SELECT reserved.candidate_id, reserved.candidate_created_at
  ) AS inventory;
  SELECT * INTO published FROM public.publish_verified_blob_extraction_reservation(reserved.reservation_id,
    previous_version, candidate_ids, reserved.candidate_id, source_art, source_sha, revision, revision, 'regression');
  SELECT * INTO promoted FROM public.promote_evidence_qualified_normalization(
    org, doc, published.publication_id, 'ceiling:' || doc || ':' || revision, candidate);
  RETURN promoted.generation_id;
END $$;
CREATE FUNCTION pg_temp.publish_ceiling(
  org uuid, doc uuid, previous_version integer, amount numeric, pages text[], revision text
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  path text := 'ceiling/' || doc;
  source_sha text := encode(sha256(convert_to(array_to_string(pages, E'\n') || revision, 'UTF8')), 'hex');
  source_art uuid := gen_random_uuid();
  source_path jsonb := '["extraction","evidence_v1","structured_fields","nte_amount"]';
  physical_pages jsonb;
  quote text := substring(pages[1] FROM 'not exceed \$[0-9,]+(?:\.[0-9]{2})?');
  snapshot jsonb;
  candidate jsonb;
  reserved record;
  candidate_ids uuid[];
  published record;
  promoted record;
BEGIN
  SELECT jsonb_agg(jsonb_build_object('page_number', ord, 'text', page, 'source_method', 'pdf_text',
      'physical_page_mapping_origin', 'extractor_page') ORDER BY ord) INTO physical_pages
  FROM unnest(pages) WITH ORDINALITY AS p(page, ord);
  snapshot := jsonb_build_object('extraction', jsonb_build_object('evidence_v1', jsonb_build_object(
    'parser_version', 'evidence_v1', 'page_text', physical_pages, 'section_signals', '{}'::jsonb,
    'structured_fields', jsonb_build_object('nte_amount', amount),
    'claim_spans', jsonb_build_array(jsonb_build_object(
      'id', 'nte-span', 'source_path', source_path, 'rule', 'evidence_v1.nte_amount@1',
      'transform', 'decimal', 'layer', 'evidence_v1.page_text', 'page', 1,
      'start', strpos(pages[1], quote) - 1, 'end', strpos(pages[1], quote) - 1 + length(quote),
      'quote', quote, 'capture_start', strpos(quote, '$'), 'capture_end', length(quote))))));
  candidate := jsonb_build_array(jsonb_build_object('source_path', source_path, 'evidence_ref', 'nte-span',
    'fact', jsonb_build_object('field_key', 'nte_amount', 'field_type', 'number', 'field_value_number', amount,
      'source', 'evidence_v1', 'confidence', 0.85)));
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
  VALUES (source_art, org, doc, source_sha, revision, 'application/pdf', 100, 'documents', path);
  SELECT * INTO reserved FROM public.reserve_blob_extraction_publication(doc, org, 'insert', snapshot, NULL, NULL);
  SELECT array_agg(id ORDER BY created_at DESC NULLS FIRST, id DESC) INTO candidate_ids
  FROM (
    SELECT id, created_at FROM public.document_extractions WHERE document_id = doc AND field_key IS NULL
    UNION ALL SELECT reserved.candidate_id, reserved.candidate_created_at
  ) AS inventory;
  SELECT * INTO published FROM public.publish_verified_blob_extraction_reservation(reserved.reservation_id,
    previous_version, candidate_ids, reserved.candidate_id, source_art, source_sha, revision, revision, 'regression');
  SELECT * INTO promoted FROM public.promote_evidence_qualified_normalization(
    org, doc, published.publication_id, 'ceiling:' || doc || ':' || revision, candidate);
  RETURN promoted.generation_id;
END $$;

CREATE TEMP TABLE producer_inventory (name text, evidence jsonb, candidates jsonb);
INSERT INTO producer_inventory VALUES
('base','{"parser_version": "evidence_v1", "page_text": [{"page_number": 1, "text": "Contractor compensation under this agreement shall not exceed $833,640.", "source_method": "pdf_text", "physical_page_mapping_origin": "extractor_page"}], "structured_fields": {"contractor_name": "compensation under this agreement shall not exceed", "owner_name": null, "executed_date": null, "expiration_date": null, "term_start_date": null, "term_end_date": null, "nte_amount": 833640, "contractor_name_source": "heuristic"}, "section_signals": {"rate_section_present": false, "rate_section_label": null, "rate_section_pages": [], "rate_items_detected": 0, "rate_units_detected": [], "time_and_materials_present": false, "unit_price_structure_present": false, "fema_reference_present": false, "federal_clause_signals": [], "insurance_requirements_present": false, "permit_or_tdec_reference_present": false}, "claim_spans": [{"id": "29aa4a8d48cb96d934ff92e7a847580f", "source_path": ["extraction", "evidence_v1", "structured_fields", "nte_amount"], "rule": "evidence_v1.nte_amount@1", "transform": "decimal", "layer": "evidence_v1.page_text", "page": 1, "start": 51, "end": 70, "quote": "not exceed $833,640", "capture_start": 12, "capture_end": 19}, {"id": "3de6a4ac5e22d2de8ac3dabf0f7709da", "source_path": ["extraction", "evidence_v1", "structured_fields", "contractor_name"], "rule": "evidence_v1.contractor_name@1", "transform": "party_name", "layer": "evidence_v1.page_text", "page": 1, "start": 0, "end": 62, "quote": "Contractor compensation under this agreement shall not exceed ", "capture_start": 11, "capture_end": 61}, {"id": "e754cefca9ccca3e9480cafbf51a2618", "source_path": ["extraction", "evidence_v1", "section_signals", "time_and_materials_present"], "rule": "evidence_v1.section_signal.time_and_materials_present.absent@1", "transform": "section_signal_absent", "layer": "evidence_v1.page_text"}, {"id": "72bf9e2f566dc6476d70e0f164b9c917", "source_path": ["extraction", "evidence_v1", "section_signals", "fema_reference_present"], "rule": "evidence_v1.section_signal.fema_reference_present.absent@1", "transform": "section_signal_absent", "layer": "evidence_v1.page_text"}, {"id": "ff56290b6578551ed933e4dc80c58b38", "source_path": ["extraction", "evidence_v1", "section_signals", "permit_or_tdec_reference_present"], "rule": "evidence_v1.section_signal.permit_or_tdec_reference_present.absent@1", "transform": "section_signal_absent", "layer": "evidence_v1.page_text"}]}'::jsonb,'[{"fact": {"field_key": "contractor_name", "field_type": "text", "field_value_text": "compensation under this agreement shall not exceed", "field_value_number": null, "field_value_date": null, "field_value_boolean": null, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "structured_fields", "contractor_name"], "evidence_ref": "3de6a4ac5e22d2de8ac3dabf0f7709da"}, {"fact": {"field_key": "nte_amount", "field_type": "number", "field_value_text": null, "field_value_number": 833640, "field_value_date": null, "field_value_boolean": null, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "structured_fields", "nte_amount"], "evidence_ref": "29aa4a8d48cb96d934ff92e7a847580f"}, {"fact": {"field_key": "contractor_name_source", "field_type": "text", "field_value_text": "heuristic", "field_value_number": null, "field_value_date": null, "field_value_boolean": null, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "structured_fields", "contractor_name_source"], "evidence_ref": null}, {"fact": {"field_key": "time_and_materials_present", "field_type": "boolean", "field_value_text": null, "field_value_number": null, "field_value_date": null, "field_value_boolean": false, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "section_signals", "time_and_materials_present"], "evidence_ref": "e754cefca9ccca3e9480cafbf51a2618"}, {"fact": {"field_key": "fema_reference_present", "field_type": "boolean", "field_value_text": null, "field_value_number": null, "field_value_date": null, "field_value_boolean": false, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "section_signals", "fema_reference_present"], "evidence_ref": "72bf9e2f566dc6476d70e0f164b9c917"}, {"fact": {"field_key": "permit_or_tdec_reference_present", "field_type": "boolean", "field_value_text": null, "field_value_number": null, "field_value_date": null, "field_value_boolean": false, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "section_signals", "permit_or_tdec_reference_present"], "evidence_ref": "ff56290b6578551ed933e4dc80c58b38"}]'::jsonb),
('executed_amendment_nonnumeric','{"parser_version": "evidence_v1", "page_text": [{"page_number": 1, "text": "Executed Amendment 2 to the base agreement. The base agreement ceiling of $833,640 is provisional; final compensation will be set in a later signed schedule.", "source_method": "pdf_text", "physical_page_mapping_origin": "extractor_page"}], "structured_fields": {"contractor_name": null, "owner_name": null, "executed_date": null, "expiration_date": null, "term_start_date": null, "term_end_date": null, "nte_amount": null, "contractor_name_source": null}, "section_signals": {"rate_section_present": false, "rate_section_label": null, "rate_section_pages": [], "rate_items_detected": 0, "rate_units_detected": [], "time_and_materials_present": false, "unit_price_structure_present": false, "fema_reference_present": false, "federal_clause_signals": [], "insurance_requirements_present": false, "permit_or_tdec_reference_present": false}, "claim_spans": [{"id": "e754cefca9ccca3e9480cafbf51a2618", "source_path": ["extraction", "evidence_v1", "section_signals", "time_and_materials_present"], "rule": "evidence_v1.section_signal.time_and_materials_present.absent@1", "transform": "section_signal_absent", "layer": "evidence_v1.page_text"}, {"id": "72bf9e2f566dc6476d70e0f164b9c917", "source_path": ["extraction", "evidence_v1", "section_signals", "fema_reference_present"], "rule": "evidence_v1.section_signal.fema_reference_present.absent@1", "transform": "section_signal_absent", "layer": "evidence_v1.page_text"}, {"id": "ff56290b6578551ed933e4dc80c58b38", "source_path": ["extraction", "evidence_v1", "section_signals", "permit_or_tdec_reference_present"], "rule": "evidence_v1.section_signal.permit_or_tdec_reference_present.absent@1", "transform": "section_signal_absent", "layer": "evidence_v1.page_text"}]}'::jsonb,'[{"fact": {"field_key": "time_and_materials_present", "field_type": "boolean", "field_value_text": null, "field_value_number": null, "field_value_date": null, "field_value_boolean": false, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "section_signals", "time_and_materials_present"], "evidence_ref": "e754cefca9ccca3e9480cafbf51a2618"}, {"fact": {"field_key": "fema_reference_present", "field_type": "boolean", "field_value_text": null, "field_value_number": null, "field_value_date": null, "field_value_boolean": false, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "section_signals", "fema_reference_present"], "evidence_ref": "72bf9e2f566dc6476d70e0f164b9c917"}, {"fact": {"field_key": "permit_or_tdec_reference_present", "field_type": "boolean", "field_value_text": null, "field_value_number": null, "field_value_date": null, "field_value_boolean": false, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "section_signals", "permit_or_tdec_reference_present"], "evidence_ref": "ff56290b6578551ed933e4dc80c58b38"}]'::jsonb),
('supporting_letter','{"parser_version": "evidence_v1", "page_text": [{"page_number": 1, "text": "For reference only: the base agreement ceiling of $833,640 is provisional.", "source_method": "pdf_text", "physical_page_mapping_origin": "extractor_page"}], "structured_fields": {"contractor_name": null, "owner_name": null, "executed_date": null, "expiration_date": null, "term_start_date": null, "term_end_date": null, "nte_amount": null, "contractor_name_source": null}, "section_signals": {"rate_section_present": false, "rate_section_label": null, "rate_section_pages": [], "rate_items_detected": 0, "rate_units_detected": [], "time_and_materials_present": false, "unit_price_structure_present": false, "fema_reference_present": false, "federal_clause_signals": [], "insurance_requirements_present": false, "permit_or_tdec_reference_present": false}, "claim_spans": [{"id": "e754cefca9ccca3e9480cafbf51a2618", "source_path": ["extraction", "evidence_v1", "section_signals", "time_and_materials_present"], "rule": "evidence_v1.section_signal.time_and_materials_present.absent@1", "transform": "section_signal_absent", "layer": "evidence_v1.page_text"}, {"id": "72bf9e2f566dc6476d70e0f164b9c917", "source_path": ["extraction", "evidence_v1", "section_signals", "fema_reference_present"], "rule": "evidence_v1.section_signal.fema_reference_present.absent@1", "transform": "section_signal_absent", "layer": "evidence_v1.page_text"}, {"id": "ff56290b6578551ed933e4dc80c58b38", "source_path": ["extraction", "evidence_v1", "section_signals", "permit_or_tdec_reference_present"], "rule": "evidence_v1.section_signal.permit_or_tdec_reference_present.absent@1", "transform": "section_signal_absent", "layer": "evidence_v1.page_text"}]}'::jsonb,'[{"fact": {"field_key": "time_and_materials_present", "field_type": "boolean", "field_value_text": null, "field_value_number": null, "field_value_date": null, "field_value_boolean": false, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "section_signals", "time_and_materials_present"], "evidence_ref": "e754cefca9ccca3e9480cafbf51a2618"}, {"fact": {"field_key": "fema_reference_present", "field_type": "boolean", "field_value_text": null, "field_value_number": null, "field_value_date": null, "field_value_boolean": false, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "section_signals", "fema_reference_present"], "evidence_ref": "72bf9e2f566dc6476d70e0f164b9c917"}, {"fact": {"field_key": "permit_or_tdec_reference_present", "field_type": "boolean", "field_value_text": null, "field_value_number": null, "field_value_date": null, "field_value_boolean": false, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "section_signals", "permit_or_tdec_reference_present"], "evidence_ref": "ff56290b6578551ed933e4dc80c58b38"}]'::jsonb),
('unsigned_proposal','{"parser_version": "evidence_v1", "page_text": [{"page_number": 1, "text": "Proposed unsigned Amendment 2: the base agreement ceiling of $833,640 is provisional.", "source_method": "pdf_text", "physical_page_mapping_origin": "extractor_page"}], "structured_fields": {"contractor_name": null, "owner_name": null, "executed_date": null, "expiration_date": null, "term_start_date": null, "term_end_date": null, "nte_amount": null, "contractor_name_source": null}, "section_signals": {"rate_section_present": false, "rate_section_label": null, "rate_section_pages": [], "rate_items_detected": 0, "rate_units_detected": [], "time_and_materials_present": false, "unit_price_structure_present": false, "fema_reference_present": false, "federal_clause_signals": [], "insurance_requirements_present": false, "permit_or_tdec_reference_present": false}, "claim_spans": [{"id": "e754cefca9ccca3e9480cafbf51a2618", "source_path": ["extraction", "evidence_v1", "section_signals", "time_and_materials_present"], "rule": "evidence_v1.section_signal.time_and_materials_present.absent@1", "transform": "section_signal_absent", "layer": "evidence_v1.page_text"}, {"id": "72bf9e2f566dc6476d70e0f164b9c917", "source_path": ["extraction", "evidence_v1", "section_signals", "fema_reference_present"], "rule": "evidence_v1.section_signal.fema_reference_present.absent@1", "transform": "section_signal_absent", "layer": "evidence_v1.page_text"}, {"id": "ff56290b6578551ed933e4dc80c58b38", "source_path": ["extraction", "evidence_v1", "section_signals", "permit_or_tdec_reference_present"], "rule": "evidence_v1.section_signal.permit_or_tdec_reference_present.absent@1", "transform": "section_signal_absent", "layer": "evidence_v1.page_text"}]}'::jsonb,'[{"fact": {"field_key": "time_and_materials_present", "field_type": "boolean", "field_value_text": null, "field_value_number": null, "field_value_date": null, "field_value_boolean": false, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "section_signals", "time_and_materials_present"], "evidence_ref": "e754cefca9ccca3e9480cafbf51a2618"}, {"fact": {"field_key": "fema_reference_present", "field_type": "boolean", "field_value_text": null, "field_value_number": null, "field_value_date": null, "field_value_boolean": false, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "section_signals", "fema_reference_present"], "evidence_ref": "72bf9e2f566dc6476d70e0f164b9c917"}, {"fact": {"field_key": "permit_or_tdec_reference_present", "field_type": "boolean", "field_value_text": null, "field_value_number": null, "field_value_date": null, "field_value_boolean": false, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "section_signals", "permit_or_tdec_reference_present"], "evidence_ref": "ff56290b6578551ed933e4dc80c58b38"}]'::jsonb),
('executed_amendment_numeric','{"parser_version": "evidence_v1", "page_text": [{"page_number": 1, "text": "Executed Amendment 2 to the base agreement. The parties amend the compensation ceiling, and contractor compensation shall not exceed $918,200.", "source_method": "pdf_text", "physical_page_mapping_origin": "extractor_page"}], "structured_fields": {"contractor_name": "compensation shall not exceed", "owner_name": null, "executed_date": null, "expiration_date": null, "term_start_date": null, "term_end_date": null, "nte_amount": 918200, "contractor_name_source": "heuristic"}, "section_signals": {"rate_section_present": false, "rate_section_label": null, "rate_section_pages": [], "rate_items_detected": 0, "rate_units_detected": [], "time_and_materials_present": false, "unit_price_structure_present": false, "fema_reference_present": false, "federal_clause_signals": [], "insurance_requirements_present": false, "permit_or_tdec_reference_present": false}, "claim_spans": [{"id": "612f20ba4b21a87ea15741799aa9238f", "source_path": ["extraction", "evidence_v1", "structured_fields", "nte_amount"], "rule": "evidence_v1.nte_amount@1", "transform": "decimal", "layer": "evidence_v1.page_text", "page": 1, "start": 122, "end": 141, "quote": "not exceed $918,200", "capture_start": 12, "capture_end": 19}, {"id": "2d609cf23afbde2968eff66e8640cc2f", "source_path": ["extraction", "evidence_v1", "structured_fields", "contractor_name"], "rule": "evidence_v1.contractor_name@1", "transform": "party_name", "layer": "evidence_v1.page_text", "page": 1, "start": 92, "end": 133, "quote": "contractor compensation shall not exceed ", "capture_start": 11, "capture_end": 40}, {"id": "e754cefca9ccca3e9480cafbf51a2618", "source_path": ["extraction", "evidence_v1", "section_signals", "time_and_materials_present"], "rule": "evidence_v1.section_signal.time_and_materials_present.absent@1", "transform": "section_signal_absent", "layer": "evidence_v1.page_text"}, {"id": "72bf9e2f566dc6476d70e0f164b9c917", "source_path": ["extraction", "evidence_v1", "section_signals", "fema_reference_present"], "rule": "evidence_v1.section_signal.fema_reference_present.absent@1", "transform": "section_signal_absent", "layer": "evidence_v1.page_text"}, {"id": "ff56290b6578551ed933e4dc80c58b38", "source_path": ["extraction", "evidence_v1", "section_signals", "permit_or_tdec_reference_present"], "rule": "evidence_v1.section_signal.permit_or_tdec_reference_present.absent@1", "transform": "section_signal_absent", "layer": "evidence_v1.page_text"}], "monetary_expressions_v1": [{"source_path": ["extraction", "evidence_v1", "structured_fields", "nte_amount"], "rule": "monetary_expression@1", "status": "exact", "reason": null, "expression": "$918,200", "value": 918200, "magnitude": null, "qualifiers": ["change_statement"]}]}'::jsonb,'[{"fact": {"field_key": "contractor_name", "field_type": "text", "field_value_text": "compensation shall not exceed", "field_value_number": null, "field_value_date": null, "field_value_boolean": null, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "structured_fields", "contractor_name"], "evidence_ref": "2d609cf23afbde2968eff66e8640cc2f"}, {"fact": {"field_key": "nte_amount", "field_type": "number", "field_value_text": null, "field_value_number": 918200, "field_value_date": null, "field_value_boolean": null, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "structured_fields", "nte_amount"], "evidence_ref": "612f20ba4b21a87ea15741799aa9238f"}, {"fact": {"field_key": "contractor_name_source", "field_type": "text", "field_value_text": "heuristic", "field_value_number": null, "field_value_date": null, "field_value_boolean": null, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "structured_fields", "contractor_name_source"], "evidence_ref": null}, {"fact": {"field_key": "time_and_materials_present", "field_type": "boolean", "field_value_text": null, "field_value_number": null, "field_value_date": null, "field_value_boolean": false, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "section_signals", "time_and_materials_present"], "evidence_ref": "e754cefca9ccca3e9480cafbf51a2618"}, {"fact": {"field_key": "fema_reference_present", "field_type": "boolean", "field_value_text": null, "field_value_number": null, "field_value_date": null, "field_value_boolean": false, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "section_signals", "fema_reference_present"], "evidence_ref": "72bf9e2f566dc6476d70e0f164b9c917"}, {"fact": {"field_key": "permit_or_tdec_reference_present", "field_type": "boolean", "field_value_text": null, "field_value_number": null, "field_value_date": null, "field_value_boolean": false, "source": "evidence_v1", "confidence": 0.85, "data": null, "created_by": null}, "source_path": ["extraction", "evidence_v1", "section_signals", "permit_or_tdec_reference_present"], "evidence_ref": "ff56290b6578551ed933e4dc80c58b38"}]'::jsonb);
CREATE FUNCTION pg_temp.publish_named(doc uuid, prev integer, name text, revision text) RETURNS uuid LANGUAGE sql AS $$
  SELECT pg_temp.publish_ceiling('c7056000-0000-4000-8000-000000000001', doc, prev, 0,
    ARRAY(SELECT p->>'text' FROM producer_inventory i, jsonb_array_elements(i.evidence->'page_text') p WHERE i.name = publish_named.name),
    revision, (SELECT evidence FROM producer_inventory WHERE producer_inventory.name = publish_named.name),
    (SELECT candidates FROM producer_inventory WHERE producer_inventory.name = publish_named.name))
$$;
INSERT INTO public.organizations(id,name) VALUES ('c7056000-0000-4000-8000-000000000001','Governing source availability'), ('c7056000-0000-4000-8000-000000000009','Other organization');
INSERT INTO public.projects(id,organization_id,name) VALUES ('c7056000-0000-4000-8000-000000000002','c7056000-0000-4000-8000-000000000001','Governing source availability');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type,document_subtype,title,authority_status) VALUES
 ('c7056000-0000-4000-8000-000000000003','c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002','base.pdf','ceiling/c7056000-0000-4000-8000-000000000003','contract','base_contract','Executed base','active'),
 ('c7056000-0000-4000-8000-000000000004','c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002','amend.pdf','ceiling/c7056000-0000-4000-8000-000000000004','contract','amendment','Executed Amendment 2','active'),
 ('c7056000-0000-4000-8000-000000000005','c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002','letter.pdf','ceiling/c7056000-0000-4000-8000-000000000005','contract','amendment','Control amendment','active');
INSERT INTO public.document_relationships(organization_id,project_id,source_document_id,target_document_id,relationship_type) VALUES
 ('c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002','c7056000-0000-4000-8000-000000000004','c7056000-0000-4000-8000-000000000003','amends'), ('c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002','c7056000-0000-4000-8000-000000000005','c7056000-0000-4000-8000-000000000003','amends');


DO $$
DECLARE gen_amend uuid; q record; checks integer := 0;
BEGIN
  PERFORM pg_temp.publish_ceiling('c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000003',0,833640,ARRAY['Contractor compensation under this agreement shall not exceed $833,640.'],'av-base-1');
  gen_amend := pg_temp.publish_named('c7056000-0000-4000-8000-000000000004', 0, 'executed_amendment_nonnumeric', 'av-amend-1');
  -- The control document is uploaded and never published.
  -- Current qualifier: one current row, no unavailable row.
  IF (SELECT count(*) FROM public.read_contract_ceiling_qualifications('c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002') r
       WHERE r.document_id = 'c7056000-0000-4000-8000-000000000004' AND r.availability = 'current' AND r.generation_id = gen_amend AND r.sentence IS NOT NULL) <> 1
     OR EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002') r
       WHERE r.document_id = 'c7056000-0000-4000-8000-000000000004' AND r.availability = 'unavailable') THEN
    RAISE EXCEPTION 'current qualifier not read as current';
  END IF;
  checks := checks + 1;
  -- The base (complete) is not unavailable; the never-published document is.
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002') r WHERE r.document_id = 'c7056000-0000-4000-8000-000000000003')
     OR NOT EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002') r
       WHERE r.document_id = 'c7056000-0000-4000-8000-000000000005' AND r.availability = 'unavailable' AND r.sentence IS NULL AND r.generation_status = 'uninitialized') THEN
    RAISE EXCEPTION 'base or unpublished document availability wrong';
  END IF;
  checks := checks + 1;
  -- Revoked generation: unavailable with status, and its text is not offered.
  INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
    VALUES (gen_amend, ARRAY['nte_amount'], 'availability-suite-revocation');
  SELECT * INTO q FROM public.read_contract_ceiling_qualifications('c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002') r WHERE r.document_id = 'c7056000-0000-4000-8000-000000000004';
  IF q.availability IS DISTINCT FROM 'unavailable' OR q.sentence IS NOT NULL OR q.generation_status IS DISTINCT FROM 'stale'
     OR (SELECT count(*) FROM public.read_contract_ceiling_qualifications('c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002') r WHERE r.document_id = 'c7056000-0000-4000-8000-000000000004') <> 1 THEN
    RAISE EXCEPTION 'revoked amendment not unavailable: %', to_jsonb(q);
  END IF;
  checks := checks + 1;
  -- Recovery: a fresh publication and promotion makes it current again.
  gen_amend := pg_temp.publish_named('c7056000-0000-4000-8000-000000000004', 1, 'executed_amendment_nonnumeric', 'av-amend-2');
  IF NOT EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002') r
       WHERE r.document_id = 'c7056000-0000-4000-8000-000000000004' AND r.availability = 'current' AND r.generation_id = gen_amend)
     OR EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002') r
       WHERE r.document_id = 'c7056000-0000-4000-8000-000000000004' AND r.availability = 'unavailable') THEN
    RAISE EXCEPTION 'fresh publication did not restore a current read';
  END IF;
  checks := checks + 1;
  -- Failed generation: unavailable with status.
  UPDATE public.source_output_generations SET status = 'failed' WHERE id = gen_amend;
  SELECT * INTO q FROM public.read_contract_ceiling_qualifications('c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002') r WHERE r.document_id = 'c7056000-0000-4000-8000-000000000004';
  IF q.availability IS DISTINCT FROM 'unavailable' OR q.generation_status IS DISTINCT FROM 'failed' OR q.sentence IS NOT NULL THEN
    RAISE EXCEPTION 'failed amendment not unavailable: %', to_jsonb(q);
  END IF;
  checks := checks + 1;
  -- Source replacement after failure: the new text alone decides; nothing stale is imported.
  gen_amend := pg_temp.publish_named('c7056000-0000-4000-8000-000000000004', 2, 'executed_amendment_numeric', 'av-amend-3');
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002') r
       WHERE r.document_id = 'c7056000-0000-4000-8000-000000000004' AND (r.availability = 'unavailable' OR r.sentence IS NOT NULL)) THEN
    RAISE EXCEPTION 'replacement source imported stale availability or text';
  END IF;
  checks := checks + 1;
  -- Scope: another organization reads nothing; only service_role reads at all.
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('c7056000-0000-4000-8000-000000000009','c7056000-0000-4000-8000-000000000002')) THEN
    RAISE EXCEPTION 'cross-organization read returned rows';
  END IF;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('c7056000-0000-4000-8000-000000000001','c7056000-0000-4000-8000-000000000002')) THEN
    RAISE EXCEPTION 'non-service role read returned rows';
  END IF;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  checks := checks + 1;
  RAISE NOTICE 'GOVERNING_SOURCE_AVAILABILITY_SQL checks=% pass=%', checks, checks;
END $$;
ROLLBACK;
