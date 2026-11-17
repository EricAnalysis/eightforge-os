-- Gate 3 native-table rate rows, semantic roles (migrations 20261116136000 +
-- 20261117120000, structural_table.semantic_roles@2): structural rows verified
-- against the published pdf.tables row, its column model and the
-- table-observation sidecar geometry, through the real A1 publication and the
-- contract_rate_rows owner. Self-contained; authoritative mode is disposable
-- and rolls back.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable native-table test';
CREATE TEMP TABLE nt (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO nt(k) VALUES ('org');
INSERT INTO public.organizations(id, name) SELECT id, 'native table org' FROM nt WHERE k = 'org';
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM nt WHERE k = p $$;
SELECT set_config('request.jwt.claim.role', 'service_role', false);

-- A sidecar observation from [text, x_min, x_max, y_min, method?], 10pt tall.
CREATE FUNCTION pg_temp.obs(p_id text, p_t jsonb, p_doc uuid, p_art uuid) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', p_id, 'kind', 'pdf_layout_token', 'raw_text', p_t->>0, 'text', p_t->>0,
    'physical_page_number', 2, 'source_document_id', p_doc::text, 'source_artifact_id', p_art::text,
    'source_method', coalesce(p_t->>4, 'pdfjs'),
    'location', jsonb_build_object('page', 2, 'bounding_box', jsonb_build_object('x_min', p_t->1, 'x_max', p_t->2,
      'y_min', p_t->3, 'y_max', to_jsonb((p_t->>3)::numeric + 10))),
    'metadata', jsonb_build_object('bounding_box', jsonb_build_object('x_min', p_t->1, 'x_max', p_t->2,
      'y_min', p_t->3, 'y_max', to_jsonb((p_t->>3)::numeric + 10)))) $$;

-- The genuine aligned rate table (positive control): one header line, two rows.
--   Description | Unit | Destination | Rate
CREATE FUNCTION pg_temp.spec() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$ SELECT jsonb_build_object(
  'columns', jsonb_build_array(
    jsonb_build_object('label', 'Description', 'ids', '["h1"]'::jsonb), jsonb_build_object('label', 'Unit', 'ids', '["h2"]'::jsonb),
    jsonb_build_object('label', 'Destination', 'ids', '["h3"]'::jsonb), jsonb_build_object('label', 'Rate', 'ids', '["h4"]'::jsonb)),
  'tokens', jsonb_build_object(
    'h1', '["Description", 80, 140, 500]'::jsonb, 'h2', '["Unit", 220, 240, 500]'::jsonb,
    'h3', '["Destination", 280, 340, 500]'::jsonb, 'h4', '["Rate", 400, 425, 500]'::jsonb,
    't1', '["Hauling Debris", 80, 160, 480]'::jsonb, 't2', '["CY", 222, 236, 480]'::jsonb,
    't3', '["0-15 Milas", 282, 330, 480]'::jsonb, 't4', '["$12.50", 400, 430, 480]'::jsonb,
    't5', '["Stumps", 80, 120, 460]'::jsonb, 't6', '["EA", 222, 236, 460]'::jsonb,
    't7', '["N/A", 282, 300, 460]'::jsonb, 't8', '["$40.00", 400, 430, 460]'::jsonb,
    't9', '["Hangers $90.00", 80, 150, 440]'::jsonb,
    -- A second table's data cell, for cross-table substitution.
    'x1', '["Rate", 400, 425, 500]'::jsonb),
  'rows', jsonb_build_array(
    jsonb_build_object('anchor', '["t1","t2","t3","t4"]'::jsonb, 'cells', '[["t1"],["t2"],["t3"],["t4"]]'::jsonb),
    jsonb_build_object('anchor', '["t5","t6","t7","t8"]'::jsonb, 'cells', '[["t5"],["t6"],["t7"],["t8"]]'::jsonb)),
  'extra_row', jsonb_build_object('anchor', '["t9"]'::jsonb, 'cells', '[["t9"]]'::jsonb),
  'drop', '[]'::jsonb, 'model', true, 'other_table', false) $$;

CREATE FUNCTION pg_temp.cell_text(p_spec jsonb, p_ids jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT string_agg(p_spec->'tokens'->(i.id)->>0, ' ' ORDER BY i.n) FROM jsonb_array_elements_text(p_ids) WITH ORDINALITY i(id, n) $$;
CREATE FUNCTION pg_temp.table_rows(p_spec jsonb, p_extra_row boolean) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_agg(jsonb_build_object('id', 'pdf:table:p2:t1:r' || x.n, 'page_number', 2, 'row_index', x.n,
      'raw_text', (SELECT string_agg(pg_temp.cell_text(p_spec, c.v), ' ') FROM jsonb_array_elements(x.r->'cells') c(v)),
      'anchor_observation_ids', x.r->'anchor',
      'cells', (SELECT jsonb_agg(jsonb_build_object('column_index', c.n - 1, 'text', pg_temp.cell_text(p_spec, c.v),
        'source', 'pdfjs', 'source_observation_ids', c.v) ORDER BY c.n) FROM jsonb_array_elements(x.r->'cells') WITH ORDINALITY c(v, n)))
    ORDER BY x.n)
  FROM jsonb_array_elements(p_spec->'rows' || CASE WHEN p_extra_row THEN jsonb_build_array(p_spec->'extra_row') ELSE '[]'::jsonb END)
    WITH ORDINALITY x(r, n) $$;
CREATE FUNCTION pg_temp.payload(p_doc uuid, p_art uuid, p_spec jsonb, p_extra_row boolean) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('extraction', jsonb_build_object('content_layers_v1', jsonb_build_object('pdf', jsonb_build_object(
    'tables', jsonb_build_object('tables',
      jsonb_build_array(jsonb_build_object('id', 'pdf:table:p2:t1', 'page_number', 2,
          'headers', '["Description","Unit","Destination","Rate"]'::jsonb, 'header_context', '[]'::jsonb, 'confidence', 0.9,
          'rows', pg_temp.table_rows(p_spec, p_extra_row))
        || CASE WHEN (p_spec->>'model')::boolean THEN jsonb_build_object('column_model', jsonb_build_object(
             'version', 'pdf_table_column_model_v1', 'header_line_count', 1,
             'columns', (SELECT coalesce(jsonb_agg(jsonb_build_object('column_index', c.n - 1, 'label', c.v->>'label',
               'x_min', 0, 'x_max', 0, 'source_observation_ids', c.v->'ids') ORDER BY c.n), '[]'::jsonb)
               FROM jsonb_array_elements(p_spec->'columns') WITH ORDINALITY c(v, n))))
           ELSE '{}'::jsonb END)
      || CASE WHEN (p_spec->>'other_table')::boolean THEN jsonb_build_array(jsonb_build_object('id', 'pdf:table:p2:t2',
           'page_number', 2, 'headers', '[]'::jsonb, 'header_context', '[]'::jsonb, 'confidence', 0.5,
           'rows', jsonb_build_array(jsonb_build_object('id', 'pdf:table:p2:t2:r1', 'page_number', 2, 'row_index', 1,
             'raw_text', 'Rate', 'cells', jsonb_build_array(jsonb_build_object('column_index', 0, 'text', 'Rate',
               'source', 'pdfjs', 'source_observation_ids', '["x1"]'::jsonb))))))
         ELSE '[]'::jsonb END),
    'table_observations_v1', jsonb_build_object('parser_version', 'pdf_table_observations_v1', 'source_document_id', p_doc::text,
      'source_artifact_id', p_art::text, 'observations', (SELECT jsonb_agg(pg_temp.obs(t.key, t.value, p_doc, p_art) ORDER BY t.key)
        FROM jsonb_each(p_spec->'tokens') t WHERE NOT ((p_spec->'drop') ? t.key))))))) $$;

-- Facts exactly as tableFact (contractRateRowPublication.ts) states them.
CREATE FUNCTION pg_temp.fact(p_row int) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_row WHEN 1 THEN jsonb_build_object('status', 'table_priced', 'row_id', 'structural_table:pdf:table:p2:t1:r1',
      'source_kind', 'structural_table', 'page', 2, 'table_id', 'pdf:table:p2:t1', 'table_row_id', 'pdf:table:p2:t1:r1',
      'description', 'Hauling Debris', 'unit', 'CY', 'origin_destination', '0-15 Miles', 'rate', 12.5,
      'rate_status', 'read', 'rate_text', '$12.50', 'description_basis', 'derived',
      'description_rule', 'structural_table.semantic_roles@2/clean_text@1', 'unit_basis', 'unit_column',
      'cells', jsonb_build_array(
        jsonb_build_object('role', 'description', 'column_index', 0, 'raw_text', 'Hauling Debris', 'observation_ids', '["t1"]'::jsonb),
        jsonb_build_object('role', 'rate', 'column_index', 3, 'raw_text', '$12.50', 'observation_ids', '["t4"]'::jsonb),
        jsonb_build_object('role', 'unit', 'column_index', 1, 'raw_text', 'CY', 'observation_ids', '["t2"]'::jsonb),
        jsonb_build_object('role', 'origin_destination', 'column_index', 2, 'raw_text', '0-15 Milas', 'observation_ids', '["t3"]'::jsonb)),
      'diagnostic', jsonb_build_object('canonical_category', 'vegetative'))
    ELSE jsonb_build_object('status', 'table_priced', 'row_id', 'structural_table:pdf:table:p2:t1:r2',
      'source_kind', 'structural_table', 'page', 2, 'table_id', 'pdf:table:p2:t1', 'table_row_id', 'pdf:table:p2:t1:r2',
      'description', 'Stumps', 'unit', 'EA', 'origin_destination', 'N/A', 'rate', 40,
      'rate_status', 'read', 'rate_text', '$40.00', 'description_basis', 'derived',
      'description_rule', 'structural_table.semantic_roles@2/clean_text@1', 'unit_basis', 'unit_column',
      'cells', jsonb_build_array(
        jsonb_build_object('role', 'description', 'column_index', 0, 'raw_text', 'Stumps', 'observation_ids', '["t5"]'::jsonb),
        jsonb_build_object('role', 'rate', 'column_index', 3, 'raw_text', '$40.00', 'observation_ids', '["t8"]'::jsonb),
        jsonb_build_object('role', 'unit', 'column_index', 1, 'raw_text', 'EA', 'observation_ids', '["t6"]'::jsonb),
        jsonb_build_object('role', 'origin_destination', 'column_index', 2, 'raw_text', 'N/A', 'observation_ids', '["t7"]'::jsonb))) END $$;
CREATE FUNCTION pg_temp.tpath(p_row int) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array('extraction','content_layers_v1','pdf','tables','tables','0','rows',(p_row - 1)::text) $$;
CREATE FUNCTION pg_temp.cands(p_f1 jsonb, p_f2 jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array(jsonb_build_object('source_path', pg_temp.tpath(1), 'fact', p_f1),
                           jsonb_build_object('source_path', pg_temp.tpath(2), 'fact', p_f2)) $$;
CREATE FUNCTION pg_temp.record(p_cands jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('version', 2, 'builder', 'buildContractIntelligencePricingSourcePreparation@1',
    'document_type', NULL, 'guidance_page_ranges', NULL, 'source_family', 'structural_table', 'priced_pages', '[]'::jsonb,
    'rows', coalesce(jsonb_agg(jsonb_build_object('row_id', c.value #> '{fact,row_id}', 'source_kind', 'structural_table',
      'page', c.value #> '{fact,page}', 'description', c.value #> '{fact,description}', 'unit', c.value #> '{fact,unit}',
      'rate', c.value #> '{fact,rate}') ORDER BY c.n) FILTER (WHERE c.value #>> '{fact,status}' = 'table_priced'), '[]'::jsonb))
  FROM jsonb_array_elements(p_cands) WITH ORDINALITY c(value, n) $$;
CREATE FUNCTION pg_temp.run(p_key text, p_cands jsonb, p_spec jsonb DEFAULT pg_temp.spec(), p_extra_row boolean DEFAULT false)
RETURNS record LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record; v_payload jsonb;
BEGIN
  INSERT INTO nt(k, id) VALUES (p_key, v_doc);
  INSERT INTO public.documents(id, organization_id, name, storage_path) VALUES (v_doc, pg_temp.id('org'), p_key, 'nt/' || p_key);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), v_doc, repeat('a', 64), 'v1', 'application/pdf', 1, 'documents', 'nt/' || p_key);
  v_payload := jsonb_set(pg_temp.payload(v_doc, v_art, p_spec, p_extra_row), '{extraction,diagnostics}',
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
  v_s jsonb := pg_temp.spec(); v_reordered jsonb; v_staff jsonb; v_sf jsonb; v_sf2 jsonb;
BEGIN
  -- NT1 (positive control): a genuine aligned rate table completes and
  -- serves, with the OCR repair (Milas -> Miles) replayed and no diagnostic.
  v_g := pg_temp.run('good', pg_temp.cands(v_f1, v_f2));
  IF v_g.generation_status IS DISTINCT FROM 'complete' THEN
    RAISE EXCEPTION 'NT1 good table: % %', row_to_json(v_g), pg_temp.reasons(v_g.generation_id);
  END IF;
  SELECT max(publication_status), count(row_fact) INTO v_state, v_n
    FROM public.read_a2_current_contract_rate_rows(pg_temp.id('org'), pg_temp.id('good'))
    WHERE row_fact IS NULL OR (row_fact->>'description_basis' = 'derived' AND NOT (row_fact ? 'diagnostic'));
  IF v_state <> 'complete' OR v_n <> 2 THEN RAISE EXCEPTION 'NT1 reader: % %', v_state, v_n; END IF;
  RAISE NOTICE 'NT1_ALIGNED_SEMANTIC_TABLE_COMPLETES_AND_SERVES=PASS';

  -- NT2 (positive, control 4): reordered columns (Rate | Description | Unit |
  -- Destination) are read by role, not position.
  v_reordered := jsonb_set(jsonb_set(jsonb_set(v_s, '{columns}', jsonb_build_array(
      jsonb_build_object('label', 'Rate', 'ids', '["h4"]'::jsonb), jsonb_build_object('label', 'Description', 'ids', '["h1"]'::jsonb),
      jsonb_build_object('label', 'Unit', 'ids', '["h2"]'::jsonb), jsonb_build_object('label', 'Destination', 'ids', '["h3"]'::jsonb))),
    '{tokens}', (v_s->'tokens') || jsonb_build_object(
      'h4', '["Rate", 20, 45, 500]'::jsonb, 't4', '["$12.50", 20, 50, 480]'::jsonb, 't8', '["$40.00", 20, 50, 460]'::jsonb,
      'h1', '["Description", 100, 160, 500]'::jsonb, 't1', '["Hauling Debris", 100, 180, 480]'::jsonb,
      't5', '["Stumps", 100, 140, 460]'::jsonb)),
    '{rows}', jsonb_build_array(
      jsonb_build_object('anchor', '["t4","t1","t2","t3"]'::jsonb, 'cells', '[["t4"],["t1"],["t2"],["t3"]]'::jsonb),
      jsonb_build_object('anchor', '["t8","t5","t6","t7"]'::jsonb, 'cells', '[["t8"],["t5"],["t6"],["t7"]]'::jsonb)));
  v_g := pg_temp.run('nt-reordered', pg_temp.cands(
    jsonb_set(jsonb_set(jsonb_set(jsonb_set(v_f1, '{cells,0,column_index}', '1'), '{cells,1,column_index}', '0'),
      '{cells,2,column_index}', '2'), '{cells,3,column_index}', '3'),
    jsonb_set(jsonb_set(jsonb_set(jsonb_set(v_f2, '{cells,0,column_index}', '1'), '{cells,1,column_index}', '0'),
      '{cells,2,column_index}', '2'), '{cells,3,column_index}', '3')), v_reordered);
  IF v_g.generation_status IS DISTINCT FROM 'complete' THEN
    RAISE EXCEPTION 'NT2 reordered: % %', row_to_json(v_g), pg_temp.reasons(v_g.generation_id);
  END IF;
  RAISE NOTICE 'NT2_REORDERED_COLUMNS_READ_BY_ROLE=PASS';

  -- NT3 (positive, staffing policy and control 11): a multirow header
  -- "Hourly / Rate ($)" states the hourly basis; the estimated total is never
  -- the rate; a source cell merging the rate and staff count is separated by
  -- its tokens' geometry.
  --   Positions | Hourly Rate ($) | Est. Staff | Est. Total
  v_staff := jsonb_build_object(
    'columns', jsonb_build_array(
      jsonb_build_object('label', 'Positions', 'ids', '["h1"]'::jsonb),
      jsonb_build_object('label', 'Hourly Rate ($)', 'ids', '["h2a","h2b"]'::jsonb),
      jsonb_build_object('label', 'Est. Staff', 'ids', '["h3"]'::jsonb),
      jsonb_build_object('label', 'Est. Total', 'ids', '["h4"]'::jsonb)),
    'tokens', jsonb_build_object(
      'h1', '["Positions", 120, 165, 500]'::jsonb, 'h2a', '["Hourly", 230, 262, 512]'::jsonb, 'h2b', '["Rate ($)", 232, 268, 500]'::jsonb,
      'h3', '["Est. Staff", 300, 340, 500]'::jsonb, 'h4', '["Est. Total", 420, 470, 500]'::jsonb,
      't1', '["Operations Manager", 77, 170, 480]'::jsonb, 't2', '["$125.00", 238, 275, 480]'::jsonb,
      't3', '["1", 314, 320, 480]'::jsonb, 't4', '["$2,000.00", 430, 480, 480]'::jsonb,
      't5', '["Data Manager", 77, 141, 460]'::jsonb, 't6', '["$110.00", 238, 275, 460]'::jsonb,
      't7', '["1", 314, 320, 460]'::jsonb, 't8', '["$11,880.00", 430, 480, 460]'::jsonb,
      't9', '["Hangers $90.00", 80, 150, 440]'::jsonb),
    'rows', jsonb_build_array(
      jsonb_build_object('anchor', '["t1","t2","t3","t4"]'::jsonb, 'cells', '[["t1"],["t2","t3"],["t4"]]'::jsonb),
      jsonb_build_object('anchor', '["t5","t6","t7","t8"]'::jsonb, 'cells', '[["t5"],["t6","t7"],["t8"]]'::jsonb)),
    'extra_row', v_s->'extra_row', 'drop', '[]'::jsonb, 'model', true, 'other_table', false);
  v_sf := jsonb_build_object('status', 'table_priced', 'row_id', 'structural_table:pdf:table:p2:t1:r1',
    'source_kind', 'structural_table', 'page', 2, 'table_id', 'pdf:table:p2:t1', 'table_row_id', 'pdf:table:p2:t1:r1',
    'description', 'Operations Manager', 'unit', 'Hour', 'origin_destination', NULL, 'rate', 125,
    'rate_status', 'read', 'rate_text', '$125.00', 'description_basis', 'derived',
    'description_rule', 'structural_table.semantic_roles@2/clean_text@1', 'unit_basis', 'rate_header',
    'cells', jsonb_build_array(
      jsonb_build_object('role', 'description', 'column_index', 0, 'raw_text', 'Operations Manager', 'observation_ids', '["t1"]'::jsonb),
      jsonb_build_object('role', 'rate', 'column_index', 1, 'raw_text', '$125.00', 'observation_ids', '["t2"]'::jsonb)));
  v_sf2 := v_sf || jsonb_build_object('row_id', 'structural_table:pdf:table:p2:t1:r2', 'table_row_id', 'pdf:table:p2:t1:r2',
    'description', 'Data Manager', 'rate', 110, 'rate_text', '$110.00', 'cells', jsonb_build_array(
      jsonb_build_object('role', 'description', 'column_index', 0, 'raw_text', 'Data Manager', 'observation_ids', '["t5"]'::jsonb),
      jsonb_build_object('role', 'rate', 'column_index', 1, 'raw_text', '$110.00', 'observation_ids', '["t6"]'::jsonb)));
  v_g := pg_temp.run('nt-staffing', pg_temp.cands(v_sf, v_sf2), v_staff);
  IF v_g.generation_status IS DISTINCT FROM 'complete' THEN
    RAISE EXCEPTION 'NT3 staffing: % %', row_to_json(v_g), pg_temp.reasons(v_g.generation_id);
  END IF;
  -- The staffing table's estimated total cited as the rate is refused.
  v_g := pg_temp.run('nt-total-as-rate', pg_temp.cands(jsonb_set(jsonb_set(jsonb_set(v_sf, '{rate}', '2000'),
      '{rate_text}', '"$2,000.00"'), '{cells,1}', jsonb_build_object('role', 'rate', 'column_index', 3,
      'raw_text', '$2,000.00', 'observation_ids', '["t4"]'::jsonb)), v_sf2), v_staff);
  IF v_g.generation_status = 'complete' OR pg_temp.reasons(v_g.generation_id)->>0 IS DISTINCT FROM 'rate_row_cells_invalid' THEN
    RAISE EXCEPTION 'NT3 total-as-rate: % %', v_g.generation_status, pg_temp.reasons(v_g.generation_id);
  END IF;
  RAISE NOTICE 'NT3_MULTIROW_HOURLY_HEADER_STAFFING_RATE_SERVES_TOTAL_NEVER_RATE=PASS';

  -- NT4: each negative control withholds the row with its reason.
  FOR v_case IN SELECT * FROM (VALUES
    -- 1 positional guessing: header strings present, no source-bound column model.
    ('positional', v_f1, jsonb_set(v_s, '{model}', 'false'), 'rate_row_header_missing'),
    -- 2 missing headers.
    ('no-headers', v_f1, jsonb_set(v_s, '{columns}', '[]'), 'rate_row_header_missing'),
    -- 3 ambiguous headers: an unknown label, or two unit-rate columns.
    ('ambiguous-unknown', v_f1, jsonb_set(jsonb_set(v_s, '{columns,3,label}', '"Cost"'), '{tokens,h4,0}', '"Cost"'),
       'rate_row_column_roles_unverified'),
    ('ambiguous-two-rates', v_f1, jsonb_set(jsonb_set(v_s, '{columns,1,label}', '"Unit Price"'), '{tokens,h2,0}', '"Unit Price"'),
       'rate_row_column_roles_unverified'),
    -- 5 a numeric value presented as the unit.
    ('numeric-unit', jsonb_set(jsonb_set(v_f1, '{unit}', '"13"'), '{cells,2,raw_text}', '"13"'),
       jsonb_set(v_s, '{tokens,t2,0}', '"13"'), 'rate_row_text_mismatch'),
    -- 6 an extended total presented as the rate column.
    ('total-amount', v_f1, jsonb_set(jsonb_set(v_s, '{columns,3,label}', '"Total Amount"'), '{tokens,h4,0}', '"Total Amount"'),
       'rate_row_column_roles_unverified'),
    ('extended-cost', v_f1, jsonb_set(jsonb_set(v_s, '{columns,3,label}', '"Extended Cost"'), '{tokens,h4,0}', '"Extended Cost"'),
       'rate_row_column_roles_unverified'),
    -- 7 a shifted header observation: overlapping its neighbour, or moved so
    -- the data no longer fits exactly one column.
    ('shifted-header', v_f1, jsonb_set(v_s, '{tokens,h2}', '["Unit", 290, 310, 500]'), 'rate_row_header_unaligned'),
    ('shifted-header-band', v_f1, jsonb_set(v_s, '{tokens,h2}', '["Unit", 150, 170, 500]'), 'rate_row_cell_unaligned'),
    -- 7c a paragraph line at the page margin, left of the table's data.
    ('header-left-of-data', v_f1, jsonb_set(v_s, '{tokens,h1}', '["Description", 60, 140, 500]'), 'rate_row_header_unaligned'),
    -- 8 cross-table header substitution: another table's data cell as a header.
    ('cross-table', v_f1, jsonb_set(jsonb_set(v_s, '{columns,3,ids}', '["x1"]'), '{other_table}', 'true'),
       'rate_row_header_observation_invalid'),
    -- 9 a missing source-token observation.
    ('missing-obs', v_f1, jsonb_set(v_s, '{drop}', '["t3"]'), 'rate_row_observation_incomplete'),
    -- 10 a merged token holding two semantic values (unit and destination).
    ('merged-cell', v_f1, jsonb_set(jsonb_set(jsonb_set(v_s, '{tokens,t2}', '["CY 0-15 Milas", 222, 330, 480]'),
       '{rows,0}', jsonb_build_object('anchor', '["t1","t2","t4"]'::jsonb, 'cells', '[["t1"],["t2"],["t4"]]'::jsonb)), '{drop}', '["t3"]'),
       'rate_row_cell_unaligned'),
    -- 11 a multirow header whose label is not what its observations say.
    ('multirow-label', v_f1, jsonb_set(jsonb_set(v_s, '{columns,3}', jsonb_build_object('label', 'Rate', 'ids', '["h4","x1"]'::jsonb)),
       '{tokens,x1}', '["Total", 398, 430, 512]'), 'rate_row_header_mismatch'),
    -- 12 a continuation table (no header on its page) is never read by role.
    ('continuation', v_f1, jsonb_set(jsonb_set(v_s, '{model}', 'false'), '{columns}', '[]'), 'rate_row_header_missing'),
    -- 14 a wrong unit/rate association: another row's unit cited.
    ('wrong-unit-row', jsonb_set(jsonb_set(jsonb_set(v_f1, '{unit}', '"EA"'), '{cells,2,raw_text}', '"EA"'),
       '{cells,2,observation_ids}', '["t6"]'), v_s, 'rate_row_cells_invalid'),
    -- 14b a description line equidistant from two rows.
    ('ambiguous-association', v_f1, jsonb_set(jsonb_set(v_s, '{tokens,t9}', '["Parks and Trails", 80, 150, 470]'),
       '{rows,0,cells}', '[["t1","t9"],["t2"],["t3"],["t4"]]'), 'rate_row_association_ambiguous'),
    -- caller-supplied roles, the retired positional rule, and forgeries.
    ('forged-role', jsonb_set(v_f1, '{cells,0,role}', '"rate"'), v_s, 'rate_row_cells_invalid'),
    ('retired-v1-rule', jsonb_set(v_f1, '{description_rule}', '"structural_table.description@1/clean_text@1/column_roles@1"'), v_s,
       'rate_row_unverified_metadata'),
    ('unit-basis-forged', jsonb_set(v_f1, '{unit_basis}', '"rate_header"'), v_s, 'rate_row_unit_basis_unverified'),
    ('forged-rate', jsonb_set(v_f1, '{rate}', '13.5'), v_s, 'rate_row_rate_mismatch'),
    ('scanned-rate', v_f1, jsonb_set(v_s, '{tokens,t4}', '["$12.50", 400, 430, 480, "ocr_fallback"]'), 'rate_row_observation_incomplete'),
    ('unrepaired', jsonb_set(v_f1, '{origin_destination}', '"0-15 Milas"'), v_s, 'rate_row_text_mismatch'),
    ('forged-meta', v_f1 || jsonb_build_object('canonical_category', 'forged'), v_s, 'rate_row_unverified_metadata'),
    ('wrong-row', jsonb_set(v_f1, '{table_row_id}', '"pdf:table:p2:t1:r2"'), v_s, 'rate_row_identity_mismatch')
  ) t(k, f1, spec, reason) LOOP
    v_g := pg_temp.run('nt-' || v_case.k, pg_temp.cands(v_case.f1, v_f2), v_case.spec);
    IF v_g.generation_status = 'complete' OR pg_temp.reasons(v_g.generation_id)->>0 IS DISTINCT FROM v_case.reason THEN
      RAISE EXCEPTION 'NT4 % : % % (expected %)', v_case.k, v_g.generation_status, pg_temp.reasons(v_g.generation_id), v_case.reason;
    END IF;
    RAISE NOTICE 'NT4 % withheld: %', v_case.k, v_case.reason;
  END LOOP;
  RAISE NOTICE 'NT4_SEMANTIC_ROLE_NEGATIVE_CONTROLS_WITHHELD=PASS';

  -- NT5 (control 13): a money row of the bound table that is not represented
  -- fails the inventory; represented by a placeholder it is a partial.
  v_g := pg_temp.run('nt-unrepresented', pg_temp.cands(v_f1, v_f2), p_extra_row => true);
  IF v_g.generation_status IS DISTINCT FROM 'failed'
     OR (SELECT failure_code FROM public.source_output_generations WHERE id = v_g.generation_id) IS DISTINCT FROM 'table_inventory_mismatch' THEN
    RAISE EXCEPTION 'NT5 unrepresented row: %', row_to_json(v_g);
  END IF;
  v_g := pg_temp.run('nt-placeholder', pg_temp.cands(v_f1, v_f2) || jsonb_build_array(jsonb_build_object('source_path', pg_temp.tpath(3),
      'fact', jsonb_build_object('status', 'not_priced', 'row_id', 'structural_table:pdf:table:p2:t1:r3', 'page', 2,
        'withholding_reason', 'rate_row_not_priced_by_extractor'))), p_extra_row => true);
  IF v_g.generation_status IS DISTINCT FROM 'evidence_qualified_partial' THEN RAISE EXCEPTION 'NT5 placeholder: %', row_to_json(v_g); END IF;
  RAISE NOTICE 'NT5_TABLE_MONEY_ROWS_NEVER_ESCAPE_INVENTORY=PASS';

  -- NT6: the SQL transforms mirror clean_text@1 / parse_number@1 and
  -- table_column_roles@1 (vectors shared with TypeScript).
  FOR v_case IN SELECT * FROM (VALUES
    ('  Hauling   Debris ', 'Hauling Debris'), ('0-15 Milas', '0-15 Miles'), ('ROWtoDMS haul', 'ROW to DMS haul'),
    ('BMS site', 'DMS site'), ('DMS - FDS', 'DMS to FDS'), ('Cubio Vard', 'Cubic Yard'), ('Cubic   Vard', 'Cubic Yard'),
    ('from {DMS} <x>', 'from DMS x'), ('Item__name', 'Item name'), (E'Loading – Hauling /', 'Loading - Hauling'),
    ('fromRuralAreas', 'from Rural Areas'), ('   ', NULL), ('Unit', 'Unit')) t(input, expected) LOOP
    IF extraction_authority_private.a2_clean_text_v1(v_case.input) IS DISTINCT FROM v_case.expected THEN
      RAISE EXCEPTION 'NT6 clean_text % -> %', v_case.input, extraction_authority_private.a2_clean_text_v1(v_case.input);
    END IF;
  END LOOP;
  FOR v_case IN SELECT * FROM (VALUES ('$12.50', 12.5), ('$ 1,250.00', 1250), ('12,50', 12.5), ('$40.00 per CY', 40),
    ('N/A', NULL), ('-$5', -5), ('1,234,56', 1.234), ('#7', 7), ('$1,000', 1000), ('12.', 12)) t(input, expected) LOOP
    IF extraction_authority_private.a2_parse_number_v1(v_case.input) IS DISTINCT FROM v_case.expected THEN
      RAISE EXCEPTION 'NT6 parse_number % -> %', v_case.input, extraction_authority_private.a2_parse_number_v1(v_case.input);
    END IF;
  END LOOP;
  FOR v_case IN SELECT * FROM (VALUES
    ('Positions', 'description', NULL), ('Hourly Rate ($)', 'unit_rate', 'Hour'), ('Est. Staff', 'quantity', NULL),
    ('Avg. Hours per Day', 'quantity', 'Day'), ('Est. Days', 'quantity', NULL), ('Est. Total', 'aggregate', NULL),
    ('Total Amount', 'aggregate', NULL), ('Extended Cost', 'aggregate', NULL), ('Unit Price', 'unit_rate', NULL),
    ('Unit', 'unit', NULL), ('U/M', 'unit', NULL), ('Rate per Hour', 'unit_rate', 'Hour'), ('Rate/Day', 'unit_rate', 'Day'),
    ('Item No.', 'code', NULL), ('Cost', 'unknown', NULL), ('Origin / Destination', 'origin_destination', NULL),
    ('Description', 'description', NULL), ('Not to Exceed Rate', 'aggregate', NULL), ('Units', 'quantity', NULL),
    ('Hourly Daily Rate', 'unit_rate', 'ambiguous'), ('Rate', 'unit_rate', NULL)) t(label, role, basis) LOOP
    IF extraction_authority_private.a2_table_column_role_v1(v_case.label) IS DISTINCT FROM v_case.role
       OR extraction_authority_private.a2_table_unit_basis_v1(v_case.label) IS DISTINCT FROM v_case.basis THEN
      RAISE EXCEPTION 'NT6 role % -> % / %', v_case.label, extraction_authority_private.a2_table_column_role_v1(v_case.label),
        extraction_authority_private.a2_table_unit_basis_v1(v_case.label);
    END IF;
  END LOOP;
  RAISE NOTICE 'NT6_SQL_TRANSFORMS_AND_ROLES_MIRROR_EXTRACTOR=PASS';
END $$;

-- NT7: the claim-binding trigger refuses a forged 'verified' table row directly.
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
  IF NOT v_refused THEN RAISE EXCEPTION 'NT7 trigger accepted a forged verified table row'; END IF;
  RAISE NOTICE 'NT7_TRIGGER_REFUSES_FORGED_VERIFIED_TABLE_ROW=PASS';
END $$;
ROLLBACK;
