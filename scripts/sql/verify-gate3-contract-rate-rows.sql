-- Gate 3 contract rate rows (ADR-RATE-ROWS): observation-closure proofs through
-- the real A1 publication and the contract_rate_rows A2 owner. Self-contained;
-- authoritative mode is disposable and rolls back with everything else.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable rate-row test';
CREATE TEMP TABLE rr (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO rr(k) VALUES ('org');
INSERT INTO public.organizations(id, name) SELECT id, 'rate row org' FROM rr WHERE k = 'org';
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM rr WHERE k = p $$;
SELECT set_config('request.jwt.claim.role', 'service_role', false);

CREATE FUNCTION pg_temp.obs(p_id text, p_page int, p_text text, p_doc uuid, p_art uuid, p_method text) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', p_id, 'kind', 'pdf_layout_token', 'raw_text', p_text, 'text', p_text,
    'physical_page_number', p_page, 'source_document_id', p_doc::text, 'source_artifact_id', p_art::text,
    'source_method', p_method) $$;
CREATE FUNCTION pg_temp.ref(p_id text, p_text text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('observation_id', p_id, 'text', p_text, 'x_min', 0, 'x_max', 1, 'y_min', 0, 'y_max', 1) $$;
-- Page 3: one priced row "Vegetative debris | CY | $12.50", category "Collection".
-- Page 4 is semantically unresolved (structure only): no inventory row.
CREATE FUNCTION pg_temp.payload(p_doc uuid, p_art uuid, p_rate_method text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('extraction', jsonb_build_object('content_layers_v1', jsonb_build_object('pdf', jsonb_build_object(
    'layout_observations_v1', jsonb_build_object('source_document_id', p_doc::text, 'source_artifact_id', p_art::text,
      'observations', jsonb_build_array(
        pg_temp.obs('o1', 3, 'Vegetative', p_doc, p_art, 'pdfjs'), pg_temp.obs('o2', 3, 'debris', p_doc, p_art, 'pdfjs'),
        pg_temp.obs('o3', 3, 'CY', p_doc, p_art, 'pdfjs'), pg_temp.obs('o4', 3, '$12.50', p_doc, p_art, p_rate_method),
        pg_temp.obs('o5', 3, 'Collection', p_doc, p_art, 'pdfjs'), pg_temp.obs('o9', 2, '$99.00', p_doc, p_art, 'pdfjs'))),
    'priced_schedule_reconstruction_v1', jsonb_build_object('parser_version', 'v4', 'pages', jsonb_build_array(
      jsonb_build_object('physical_page_number', 3, 'semantic_status', 'resolved', 'rows', jsonb_build_array(
        jsonb_build_object('row_index', 0, 'cells', jsonb_build_array(
          jsonb_build_object('role', 'description', 'raw_text', 'Vegetative debris',
            'source_refs', jsonb_build_array(pg_temp.ref('o1', 'Vegetative'), pg_temp.ref('o2', 'debris'))),
          jsonb_build_object('role', 'unit', 'raw_text', 'CY', 'source_refs', jsonb_build_array(pg_temp.ref('o3', 'CY'))),
          jsonb_build_object('role', 'rate', 'raw_text', '$12.50', 'source_refs', jsonb_build_array(pg_temp.ref('o4', '$12.50')),
            'structured_rate', jsonb_build_object('amount_text', '$12.50', 'amount_source_ref', pg_temp.ref('o4', '$12.50')))),
          'unresolved_role_cells', jsonb_build_array(jsonb_build_object('column_index', 0, 'header_text', 'Category',
            'raw_text', 'Collection', 'source_refs', jsonb_build_array(pg_temp.ref('o5', 'Collection'))))))),
      jsonb_build_object('physical_page_number', 4, 'semantic_status', 'unresolved', 'rows', jsonb_build_array(
        jsonb_build_object('row_index', 0, 'cells', jsonb_build_array(
          jsonb_build_object('role', 'description', 'raw_text', 'x', 'source_refs', '[]'::jsonb),
          jsonb_build_object('role', 'rate', 'raw_text', '$1.00', 'source_refs', '[]'::jsonb))))))))))) $$;
CREATE FUNCTION pg_temp.fact() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('status', 'priced', 'row_id', 'page_priced_schedule:p3:r0', 'page', 3,
    'description', 'Vegetative debris', 'unit', 'CY', 'origin_destination', NULL, 'category', 'Collection',
    'rate', 12.50, 'rate_status', 'read', 'rate_text', '$12.50', 'rate_observation_ids', jsonb_build_array('o4'),
    'canonical_category', 'vegetative_collection', 'category_resolution_status', 'resolved',
    'category_cell', jsonb_build_object('raw_text', 'Collection', 'observation_ids', jsonb_build_array('o5')),
    'cells', jsonb_build_array(
      jsonb_build_object('role', 'description', 'raw_text', 'Vegetative debris', 'observation_ids', jsonb_build_array('o1', 'o2')),
      jsonb_build_object('role', 'unit', 'raw_text', 'CY', 'observation_ids', jsonb_build_array('o3')),
      jsonb_build_object('role', 'rate', 'raw_text', '$12.50', 'observation_ids', jsonb_build_array('o4')))) $$;
CREATE FUNCTION pg_temp.path() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT '["extraction","content_layers_v1","pdf","priced_schedule_reconstruction_v1","pages","0","rows","0"]'::jsonb $$;
-- Publish a document with this payload through verified A1 and promote rate rows.
CREATE FUNCTION pg_temp.run(p_key text, p_rate_method text, p_cands jsonb) RETURNS record LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record;
BEGIN
  INSERT INTO rr(k, id) VALUES (p_key, v_doc);
  INSERT INTO public.documents(id, organization_id, name, storage_path) VALUES (v_doc, pg_temp.id('org'), p_key, 'rr/' || p_key);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), v_doc, repeat('a', 64), 'v1', 'application/pdf', 1, 'documents', 'rr/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.id('org'), 'insert',
    pg_temp.payload(v_doc, v_art, p_rate_method), NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('a', 64), 'v1', 'rr:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_contract_rate_rows(pg_temp.id('org'), v_doc, v_p.publication_id,
    'rr:promote:' || p_key, p_cands);
  RETURN v_g;
END $$;
CREATE FUNCTION pg_temp.one(p_fact jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array(jsonb_build_object('source_path', pg_temp.path(), 'fact', p_fact)) $$;

DO $$
DECLARE v_g record; v_case record; v_reason text; v_n integer; v_state text;
BEGIN
  IF (SELECT count(*) FROM extraction_authority_private.a2_rate_row_expected_paths(pg_temp.payload(gen_random_uuid(), gen_random_uuid(), 'pdfjs'))) <> 1 THEN
    RAISE EXCEPTION 'RR4 unresolved page entered the inventory';
  END IF;
  RAISE NOTICE 'RR4_UNRESOLVED_PAGE_NOT_IN_INVENTORY=PASS';

  v_g := pg_temp.run('good', 'pdfjs', pg_temp.one(pg_temp.fact()));
  IF v_g.generation_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'RR1 valid row: %', row_to_json(v_g); END IF;
  SELECT max(publication_status), count(row_fact) INTO v_state, v_n
    FROM public.read_a2_current_contract_rate_rows(pg_temp.id('org'), pg_temp.id('good'));
  IF v_state <> 'complete' OR v_n <> 1 THEN RAISE EXCEPTION 'RR1 reader: % %', v_state, v_n; END IF;
  RAISE NOTICE 'RR1_ROW_CLOSES_OVER_OBSERVATIONS_COMPLETES_AND_SERVES=PASS';

  FOR v_case IN SELECT * FROM (VALUES
    ('rate', 'pdfjs', jsonb_set(pg_temp.fact(), '{rate}', '12.51'), 'rate_row_rate_mismatch'),
    ('ratepage', 'pdfjs', jsonb_set(jsonb_set(pg_temp.fact(), '{rate_observation_ids}', '["o9"]'), '{rate_text}', '"$99.00"'), 'rate_row_rate_mismatch'),
    ('scanned', 'ocr_fallback', pg_temp.fact(), 'rate_row_rate_mismatch'),
    ('celltext', 'pdfjs', jsonb_set(pg_temp.fact(), '{cells,0,raw_text}', '"Vegetative  debris"'), 'rate_row_observation_mismatch'),
    ('descr', 'pdfjs', jsonb_set(pg_temp.fact(), '{description}', '"Woody debris"'), 'rate_row_text_mismatch'),
    ('review', 'pdfjs', jsonb_set(pg_temp.fact(), '{rate_status}', '"review_required"'), 'rate_review_required'),
    ('identity', 'pdfjs', jsonb_set(pg_temp.fact(), '{row_id}', '"page_priced_schedule:p3:r9"'), 'rate_row_identity_mismatch'),
    ('category', 'pdfjs', jsonb_set(pg_temp.fact(), '{category}', '"Disposal"'), 'rate_row_category_mismatch'),
    ('foreignobs', 'pdfjs', jsonb_set(pg_temp.fact(), '{cells,1,observation_ids}', '["o5"]'), 'rate_row_observation_mismatch'),
    ('notpriced', 'pdfjs', jsonb_build_object('status', 'not_priced', 'row_id', 'page_priced_schedule:p3:r0',
       'withholding_reason', 'rate_row_not_priced_by_extractor'), 'rate_row_not_priced_by_extractor')
  ) AS t(k, method, fact, reason) LOOP
    v_g := pg_temp.run('bad-' || v_case.k, v_case.method, pg_temp.one(v_case.fact));
    SELECT c.withholding_reason INTO v_reason FROM public.source_output_generation_candidates c WHERE c.generation_id = v_g.generation_id;
    IF v_g.generation_status = 'complete' OR v_reason IS DISTINCT FROM v_case.reason THEN
      RAISE EXCEPTION 'RR2 % : % % (expected %)', v_case.k, v_g.generation_status, v_reason, v_case.reason;
    END IF;
  END LOOP;
  RAISE NOTICE 'RR2_FORGED_OR_UNPROVEN_ROWS_WITHHELD_WITH_REASON=PASS';

  v_g := pg_temp.run('extra', 'pdfjs', pg_temp.one(pg_temp.fact()) || jsonb_build_array(jsonb_build_object(
    'source_path', '["extraction","content_layers_v1","pdf","priced_schedule_reconstruction_v1","pages","1","rows","0"]'::jsonb,
    'fact', pg_temp.fact())));
  IF v_g.generation_status IS DISTINCT FROM 'failed' THEN RAISE EXCEPTION 'RR3 inventory: %', row_to_json(v_g); END IF;
  RAISE NOTICE 'RR3_INVENTORY_MISMATCH_FAILS_GENERATION=PASS';
END $$;

-- The claim-binding trigger refuses a forged 'verified' rate row directly.
RESET ROLE;
DO $$
DECLARE v_gen uuid; v_refused boolean := false;
BEGIN
  SELECT g.id INTO v_gen FROM public.source_output_generations g JOIN rr ON rr.id = g.document_id
    WHERE rr.k = 'bad-rate' AND g.owner = 'contract_rate_rows';
  BEGIN
    INSERT INTO public.source_output_generation_candidates(generation_id, candidate_ordinal, candidate_id,
      source_path, fact, evidence_ref, evidence_verdict, withholding_reason)
    SELECT v_gen, 99, repeat('e', 64), '["extraction","content_layers_v1","pdf","priced_schedule_reconstruction_v1","pages","0","rows","9"]'::jsonb,
      c.fact, NULL, 'verified', NULL FROM public.source_output_generation_candidates c WHERE c.generation_id = v_gen;
  EXCEPTION WHEN others THEN
    v_refused := SQLSTATE = '55000' AND SQLERRM = 'A2 verified rate row does not close over its observations';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'RR6 trigger accepted a forged verified rate row'; END IF;
  RAISE NOTICE 'RR6_TRIGGER_REFUSES_FORGED_VERIFIED_ROW=PASS';
END $$;

-- Shadow mode: rate-row promotion is refused; the reader reports shadow.
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'shadow', reason = 'disposable';
DO $$
DECLARE v_refused boolean := false; v_state text;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  BEGIN
    PERFORM public.promote_contract_rate_rows(pg_temp.id('org'), pg_temp.id('good'), gen_random_uuid(), 'rr:shadow', '[]');
  EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000';
  END;
  SELECT max(publication_status) INTO v_state FROM public.read_a2_current_contract_rate_rows(pg_temp.id('org'), pg_temp.id('good'));
  IF NOT v_refused OR v_state <> 'shadow' THEN RAISE EXCEPTION 'RR5 shadow: % %', v_refused, v_state; END IF;
  RAISE NOTICE 'RR5_SHADOW_REFUSES_PROMOTION_READER_NONSERVING=PASS';
END $$;
ROLLBACK;
