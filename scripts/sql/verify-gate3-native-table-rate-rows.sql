-- Gate 3 native-table rate rows (migration 20261116136000): structural rows
-- verified against the published pdf.tables row and the table-observation
-- sidecar, through the real A1 publication and the contract_rate_rows owner.
-- Self-contained; authoritative mode is disposable and rolls back.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable native-table test';
CREATE TEMP TABLE nt (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO nt(k) VALUES ('org');
INSERT INTO public.organizations(id, name) SELECT id, 'native table org' FROM nt WHERE k = 'org';
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM nt WHERE k = p $$;
SELECT set_config('request.jwt.claim.role', 'service_role', false);

CREATE FUNCTION pg_temp.obs(p_id text, p_text text, p_doc uuid, p_art uuid, p_method text DEFAULT 'pdfjs') RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', p_id, 'kind', 'pdf_layout_token', 'raw_text', p_text, 'text', p_text,
    'physical_page_number', 2, 'source_document_id', p_doc::text, 'source_artifact_id', p_art::text, 'source_method', p_method) $$;
CREATE FUNCTION pg_temp.cell(p_col int, p_text text, p_ids jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('column_index', p_col, 'text', p_text, 'source', 'pdfjs', 'source_observation_ids', p_ids) $$;
-- Page 2 table: an aligned header row and two priced rows (+ optional third money row).
CREATE FUNCTION pg_temp.payload(p_doc uuid, p_art uuid, p_headers jsonb, p_rate_method text, p_extra_row boolean) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('extraction', jsonb_build_object('content_layers_v1', jsonb_build_object('pdf', jsonb_build_object(
    'tables', jsonb_build_object('tables', jsonb_build_array(jsonb_build_object(
      'id', 'pdf:table:p2:t1', 'page_number', 2, 'headers', p_headers, 'header_context', '[]'::jsonb, 'confidence', 0.9,
      'rows', jsonb_build_array(
        jsonb_build_object('id', 'pdf:table:p2:t1:r1', 'page_number', 2, 'row_index', 1, 'raw_text', 'Hauling Debris CY 0-15 Milas $12.50',
          'cells', jsonb_build_array(pg_temp.cell(0, 'Hauling Debris', '["t1","t2"]'), pg_temp.cell(1, 'CY', '["t3"]'),
            pg_temp.cell(2, '0-15 Milas', '["t4","t5"]'), pg_temp.cell(3, '$12.50', '["t6"]'))),
        jsonb_build_object('id', 'pdf:table:p2:t1:r2', 'page_number', 2, 'row_index', 2, 'raw_text', 'Stumps EA N/A $40.00',
          'cells', jsonb_build_array(pg_temp.cell(0, 'Stumps', '["t7"]'), pg_temp.cell(1, 'EA', '["t8"]'),
            pg_temp.cell(2, 'N/A', '["t9"]'), pg_temp.cell(3, '$40.00', '["t10"]')))
      ) || CASE WHEN p_extra_row THEN jsonb_build_array(jsonb_build_object('id', 'pdf:table:p2:t1:r3', 'page_number', 2,
          'row_index', 3, 'raw_text', 'Hangers $90.00', 'cells', jsonb_build_array(pg_temp.cell(0, 'Hangers $90.00', '["t11"]'))))
        ELSE '[]'::jsonb END))),
    'table_observations_v1', jsonb_build_object('parser_version', 'pdf_table_observations_v1', 'source_document_id', p_doc::text,
      'source_artifact_id', p_art::text, 'observations', jsonb_build_array(
        pg_temp.obs('t1', 'Hauling', p_doc, p_art), pg_temp.obs('t2', 'Debris', p_doc, p_art), pg_temp.obs('t3', 'CY', p_doc, p_art),
        pg_temp.obs('t4', '0-15', p_doc, p_art), pg_temp.obs('t5', 'Milas', p_doc, p_art),
        pg_temp.obs('t6', '$12.50', p_doc, p_art, p_rate_method),
        pg_temp.obs('t7', 'Stumps', p_doc, p_art), pg_temp.obs('t8', 'EA', p_doc, p_art), pg_temp.obs('t9', 'N/A', p_doc, p_art),
        pg_temp.obs('t10', '$40.00', p_doc, p_art), pg_temp.obs('t11', 'Hangers $90.00', p_doc, p_art))))))) $$;
-- Facts exactly as tableFact (contractRateRowPublication.ts) states them.
CREATE FUNCTION pg_temp.fact(p_row int) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_row WHEN 1 THEN jsonb_build_object('status', 'table_priced', 'row_id', 'structural_table:pdf:table:p2:t1:r1',
      'source_kind', 'structural_table', 'page', 2, 'table_id', 'pdf:table:p2:t1', 'table_row_id', 'pdf:table:p2:t1:r1',
      'description', 'Hauling Debris 0-15 Miles', 'unit', 'CY', 'origin_destination', '0-15 Miles', 'rate', 12.5,
      'rate_status', 'read', 'rate_text', '$12.50', 'description_basis', 'derived',
      'description_rule', 'structural_table.description@1/clean_text@1/column_roles@1',
      'cells', jsonb_build_array(
        jsonb_build_object('role', 'description', 'column_index', 0, 'raw_text', 'Hauling Debris', 'observation_ids', '["t1","t2"]'::jsonb),
        jsonb_build_object('role', 'unit', 'column_index', 1, 'raw_text', 'CY', 'observation_ids', '["t3"]'::jsonb),
        jsonb_build_object('role', 'origin_destination', 'column_index', 2, 'raw_text', '0-15 Milas', 'observation_ids', '["t4","t5"]'::jsonb),
        jsonb_build_object('role', 'rate', 'column_index', 3, 'raw_text', '$12.50', 'observation_ids', '["t6"]'::jsonb)),
      'diagnostic', jsonb_build_object('canonical_category', 'vegetative'))
    ELSE jsonb_build_object('status', 'table_priced', 'row_id', 'structural_table:pdf:table:p2:t1:r2',
      'source_kind', 'structural_table', 'page', 2, 'table_id', 'pdf:table:p2:t1', 'table_row_id', 'pdf:table:p2:t1:r2',
      'description', 'Stumps N/A', 'unit', 'EA', 'origin_destination', 'N/A', 'rate', 40,
      'rate_status', 'read', 'rate_text', '$40.00', 'description_basis', 'derived',
      'description_rule', 'structural_table.description@1/clean_text@1/column_roles@1',
      'cells', jsonb_build_array(
        jsonb_build_object('role', 'description', 'column_index', 0, 'raw_text', 'Stumps', 'observation_ids', '["t7"]'::jsonb),
        jsonb_build_object('role', 'unit', 'column_index', 1, 'raw_text', 'EA', 'observation_ids', '["t8"]'::jsonb),
        jsonb_build_object('role', 'origin_destination', 'column_index', 2, 'raw_text', 'N/A', 'observation_ids', '["t9"]'::jsonb),
        jsonb_build_object('role', 'rate', 'column_index', 3, 'raw_text', '$40.00', 'observation_ids', '["t10"]'::jsonb))) END $$;
CREATE FUNCTION pg_temp.tpath(p_row int) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array('extraction','content_layers_v1','pdf','tables','tables','0','rows',(p_row - 1)::text) $$;
CREATE FUNCTION pg_temp.cands(p_f1 jsonb, p_f2 jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array(jsonb_build_object('source_path', pg_temp.tpath(1), 'fact', p_f1),
                           jsonb_build_object('source_path', pg_temp.tpath(2), 'fact', p_f2)) $$;
-- The consistent consumer's version-2 record for the structural candidates.
CREATE FUNCTION pg_temp.record(p_cands jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('version', 2, 'builder', 'buildContractIntelligencePricingSourcePreparation@1',
    'document_type', NULL, 'guidance_page_ranges', NULL, 'source_family', 'structural_table', 'priced_pages', '[]'::jsonb,
    'rows', coalesce(jsonb_agg(jsonb_build_object('row_id', c.value #> '{fact,row_id}', 'source_kind', 'structural_table',
      'page', c.value #> '{fact,page}', 'description', c.value #> '{fact,description}', 'unit', c.value #> '{fact,unit}',
      'rate', c.value #> '{fact,rate}') ORDER BY c.n) FILTER (WHERE c.value #>> '{fact,status}' = 'table_priced'), '[]'::jsonb))
  FROM jsonb_array_elements(p_cands) WITH ORDINALITY c(value, n) $$;
CREATE FUNCTION pg_temp.run(p_key text, p_cands jsonb, p_headers jsonb DEFAULT '["Description","Unit","Destination","Rate"]',
  p_rate_method text DEFAULT 'pdfjs', p_extra_row boolean DEFAULT false) RETURNS record LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record; v_payload jsonb;
BEGIN
  INSERT INTO nt(k, id) VALUES (p_key, v_doc);
  INSERT INTO public.documents(id, organization_id, name, storage_path) VALUES (v_doc, pg_temp.id('org'), p_key, 'nt/' || p_key);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), v_doc, repeat('a', 64), 'v1', 'application/pdf', 1, 'documents', 'nt/' || p_key);
  -- Observation ids are document-scoped by the content hash in production; here the
  -- fixture rewrites the candidate facts' cited ids unchanged and binds the layer to this document.
  v_payload := jsonb_set(pg_temp.payload(v_doc, v_art, p_headers, p_rate_method, p_extra_row), '{extraction,diagnostics}',
    jsonb_build_object('contract_pricing_scope_v1', pg_temp.record(p_cands)));
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.id('org'), 'insert', v_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('a', 64), 'v1', 'nt:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_contract_rate_rows(pg_temp.id('org'), v_doc, v_p.publication_id, 'nt:promote:' || p_key, p_cands);
  RETURN v_g;
END $$;
CREATE FUNCTION pg_temp.reasons(p_generation uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_agg(c.withholding_reason ORDER BY c.candidate_ordinal), '[]'::jsonb)
  FROM public.source_output_generation_candidates c WHERE c.generation_id = p_generation $$;

DO $$
DECLARE v_g record; v_n integer; v_state text; v_case record; v_f1 jsonb := pg_temp.fact(1); v_f2 jsonb := pg_temp.fact(2);
BEGIN
  -- NT1: an aligned, fully source-bound structural table completes and serves,
  -- with the OCR repair (Milas -> Miles) replayed and no diagnostic metadata.
  v_g := pg_temp.run('good', pg_temp.cands(v_f1, v_f2));
  IF v_g.generation_status IS DISTINCT FROM 'complete' THEN
    RAISE EXCEPTION 'NT1 good table: % %', row_to_json(v_g), pg_temp.reasons(v_g.generation_id);
  END IF;
  SELECT max(publication_status), count(row_fact) INTO v_state, v_n
    FROM public.read_a2_current_contract_rate_rows(pg_temp.id('org'), pg_temp.id('good'))
    WHERE row_fact IS NULL OR (row_fact->>'description_basis' = 'derived' AND NOT (row_fact ? 'diagnostic'));
  IF v_state <> 'complete' OR v_n <> 2 THEN RAISE EXCEPTION 'NT1 reader: % %', v_state, v_n; END IF;
  RAISE NOTICE 'NT1_ALIGNED_SOURCE_BOUND_TABLE_COMPLETES_AND_SERVES=PASS';

  -- NT2..NT7: each defect withholds the affected row with its reason.
  FOR v_case IN SELECT * FROM (VALUES
    ('roles-order', v_f1, '["Rate","Unit","Destination","Description"]'::jsonb, 'pdfjs', 'rate_row_column_roles_unverified'),
    ('roles-none', v_f1, '[]'::jsonb, 'pdfjs', 'rate_row_column_roles_unverified'),
    ('roles-ambiguous', v_f1, '["Description","Unit Price","Destination","Rate"]'::jsonb, 'pdfjs', 'rate_row_column_roles_unverified'),
    ('truncated', jsonb_set(v_f1, '{cells,0,observation_ids}', '["t1"]'), '["Description","Unit","Destination","Rate"]'::jsonb, 'pdfjs', 'rate_row_observation_incomplete'),
    ('unrepaired', jsonb_set(jsonb_set(v_f1, '{description}', '"Hauling Debris 0-15 Milas"'), '{origin_destination}', '"0-15 Milas"'),
       '["Description","Unit","Destination","Rate"]'::jsonb, 'pdfjs', 'rate_row_text_mismatch'),
    ('forged-unit', jsonb_set(v_f1, '{unit}', '"TON"'), '["Description","Unit","Destination","Rate"]'::jsonb, 'pdfjs', 'rate_row_text_mismatch'),
    ('forged-rate', jsonb_set(v_f1, '{rate}', '13.5'), '["Description","Unit","Destination","Rate"]'::jsonb, 'pdfjs', 'rate_row_rate_mismatch'),
    ('scanned-read', v_f1, '["Description","Unit","Destination","Rate"]'::jsonb, 'ocr_fallback', 'rate_row_rate_mismatch'),
    ('scanned-review', jsonb_set(jsonb_set(v_f1, '{rate_status}', '"review_required"'), '{rate}', 'null'),
       '["Description","Unit","Destination","Rate"]'::jsonb, 'ocr_fallback', 'rate_review_required'),
    ('forged-meta', v_f1 || jsonb_build_object('canonical_category', 'forged'), '["Description","Unit","Destination","Rate"]'::jsonb, 'pdfjs', 'rate_row_unverified_metadata'),
    ('wrong-row', jsonb_set(v_f1, '{table_row_id}', '"pdf:table:p2:t1:r2"'), '["Description","Unit","Destination","Rate"]'::jsonb, 'pdfjs', 'rate_row_identity_mismatch')
  ) t(k, f1, headers, method, reason) LOOP
    v_g := pg_temp.run('nt-' || v_case.k, pg_temp.cands(v_case.f1, v_f2), v_case.headers, v_case.method);
    IF v_g.generation_status = 'complete' OR pg_temp.reasons(v_g.generation_id)->>0 IS DISTINCT FROM v_case.reason THEN
      RAISE EXCEPTION 'NT % : % % (expected %)', v_case.k, v_g.generation_status, pg_temp.reasons(v_g.generation_id), v_case.reason;
    END IF;
  END LOOP;
  RAISE NOTICE 'NT2_ROLES_COVERAGE_DERIVATION_RATE_METADATA_WITHHELD=PASS';

  -- NT8: a money row of the bound table that is not represented fails the
  -- inventory; represented by a placeholder it is a partial, never complete.
  v_g := pg_temp.run('nt-unrepresented', pg_temp.cands(v_f1, v_f2), p_extra_row => true);
  IF v_g.generation_status IS DISTINCT FROM 'failed'
     OR (SELECT failure_code FROM public.source_output_generations WHERE id = v_g.generation_id) IS DISTINCT FROM 'table_inventory_mismatch' THEN
    RAISE EXCEPTION 'NT8 unrepresented row: %', row_to_json(v_g);
  END IF;
  v_g := pg_temp.run('nt-placeholder', pg_temp.cands(v_f1, v_f2) || jsonb_build_array(jsonb_build_object('source_path', pg_temp.tpath(3),
      'fact', jsonb_build_object('status', 'not_priced', 'row_id', 'structural_table:pdf:table:p2:t1:r3', 'page', 2,
        'withholding_reason', 'rate_row_not_priced_by_extractor'))), p_extra_row => true);
  IF v_g.generation_status IS DISTINCT FROM 'evidence_qualified_partial' THEN RAISE EXCEPTION 'NT8 placeholder: %', row_to_json(v_g); END IF;
  RAISE NOTICE 'NT8_TABLE_MONEY_ROWS_NEVER_ESCAPE_INVENTORY=PASS';

  -- NT9: the SQL transforms mirror clean_text@1 / parse_number@1 (vectors from TypeScript).
  FOR v_case IN SELECT * FROM (VALUES
    ('  Hauling   Debris ', 'Hauling Debris'), ('0-15 Milas', '0-15 Miles'), ('ROWtoDMS haul', 'ROW to DMS haul'),
    ('BMS site', 'DMS site'), ('DMS - FDS', 'DMS to FDS'), ('Cubio Vard', 'Cubic Yard'), ('Cubic   Vard', 'Cubic Yard'),
    ('from {DMS} <x>', 'from DMS x'), ('Item__name', 'Item name'), (E'Loading – Hauling /', 'Loading - Hauling'),
    ('fromRuralAreas', 'from Rural Areas'), ('   ', NULL), ('Unit', 'Unit')) t(input, expected) LOOP
    IF extraction_authority_private.a2_clean_text_v1(v_case.input) IS DISTINCT FROM v_case.expected THEN
      RAISE EXCEPTION 'NT9 clean_text % -> %', v_case.input, extraction_authority_private.a2_clean_text_v1(v_case.input);
    END IF;
  END LOOP;
  FOR v_case IN SELECT * FROM (VALUES ('$12.50', 12.5), ('$ 1,250.00', 1250), ('12,50', 12.5), ('$40.00 per CY', 40),
    ('N/A', NULL), ('-$5', -5), ('1,234,56', 1.234), ('#7', 7), ('$1,000', 1000), ('12.', 12)) t(input, expected) LOOP
    IF extraction_authority_private.a2_parse_number_v1(v_case.input) IS DISTINCT FROM v_case.expected THEN
      RAISE EXCEPTION 'NT9 parse_number % -> %', v_case.input, extraction_authority_private.a2_parse_number_v1(v_case.input);
    END IF;
  END LOOP;
  RAISE NOTICE 'NT9_SQL_TRANSFORMS_MIRROR_EXTRACTOR=PASS';
END $$;

-- NT10: the claim-binding trigger refuses a forged 'verified' table row directly.
RESET ROLE;
DO $$
DECLARE v_gen uuid; v_refused boolean := false;
BEGIN
  SELECT g.id INTO v_gen FROM public.source_output_generations g JOIN nt ON nt.id = g.document_id
    WHERE nt.k = 'nt-forged-rate' AND g.owner = 'contract_rate_rows';
  BEGIN
    INSERT INTO public.source_output_generation_candidates(generation_id, candidate_ordinal, candidate_id,
      source_path, fact, evidence_ref, evidence_verdict, withholding_reason)
    SELECT v_gen, 99, repeat('e', 64), pg_temp.tpath(1), c.fact, NULL, 'verified', NULL
      FROM public.source_output_generation_candidates c WHERE c.generation_id = v_gen AND c.candidate_ordinal = 0;
  EXCEPTION WHEN others THEN
    v_refused := SQLSTATE = '55000' AND SQLERRM = 'A2 verified rate row does not close over its observations';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'NT10 trigger accepted a forged verified table row'; END IF;
  RAISE NOTICE 'NT10_TRIGGER_REFUSES_FORGED_VERIFIED_TABLE_ROW=PASS';
END $$;
ROLLBACK;
