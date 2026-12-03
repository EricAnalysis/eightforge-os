-- Gate 3: native-table rate rows (structural_table), founder decision
-- 2026-11-17 (evidence-bound interpreted descriptions).
--
-- A structural consumer row is verified against the published pdf.tables row
-- it was read from and the table-observation sidecar (pdf.table_observations_v1):
--   * the four value-bearing cells are the row's sorted positions 0..3
--     (description, unit, origin/destination, rate): a verified adjacent-cell
--     relationship, by column index;
--   * each cell cites exactly the observation ids the extractor recorded for
--     it, and its text is both the observations' join and the table cell text;
--   * the served description, unit and origin/destination are replays of the
--     named, versioned rule structural_table.description@1/clean_text@1 (the
--     extractor's cleanText, including its fixed OCR repairs); the fact marks
--     the description as derived;
--   * the rate is parse_number@1 of the cleaned rate cell, read from native
--     text only; a scanned rate is review-required, never a rate;
--   * every money-bearing row of a bound table is represented (its own
--     candidate or a placeholder), so no table rate escapes the inventory.
-- Rows without complete cell provenance stay unbound and withheld. The
-- existing contract_rate_rows owner, inventory, reader and fences apply; no
-- table or constraint changes.
SET lock_timeout = '10s';

-- clean_text@1: cleanText (lib/contracts/exhibitARateTableRows.ts), step for step.
CREATE FUNCTION extraction_authority_private.a2_clean_text_v1(p text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE v text;
BEGIN
  IF p IS NULL OR p = '' THEN RETURN NULL; END IF;
  v := translate(p, E'–—', '--');
  v := regexp_replace(v, '_{2,}', ' ', 'g');
  v := regexp_replace(v, '[{}<>]+', ' ', 'g');
  v := regexp_replace(v, '\yROWtoDMS\y', 'ROW to DMS', 'gi');
  v := regexp_replace(v, '\yROW[[:space:]]*t6[[:space:]]*DMS\y', 'ROW to DMS', 'gi');
  v := regexp_replace(v, '\yROW[[:space:]]*10[[:space:]]*DMS\y', 'ROW to DMS', 'gi');
  v := regexp_replace(v, '\yMilas\y', 'Miles', 'gi');
  v := regexp_replace(v, '\yBMS\y', 'DMS', 'gi');
  v := regexp_replace(v, '\yDMS[[:space:]]*-[[:space:]]*FDS\y', 'DMS to FDS', 'gi');
  v := regexp_replace(v, '\yDMS-to-FDS\y', 'DMS to FDS', 'gi');
  v := regexp_replace(v, '\yCyblc\y', 'Cubic', 'gi');
  v := regexp_replace(v, '\yCublc\y', 'Cubic', 'gi');
  v := regexp_replace(v, '\yCubio\y', 'Cubic', 'gi');
  v := regexp_replace(v, '\yCubic[[:space:]]+Vard\y', 'Cubic Yard', 'gi');
  v := regexp_replace(v, '\yfromRuralAreas\y', 'from Rural Areas', 'gi');
  v := regexp_replace(v, '[[:space:]]+/[[:space:]]*$', '', 'g');
  v := btrim(regexp_replace(v, '[[:space:]]+', ' ', 'g'), ' ');
  RETURN nullif(v, '');
END;
$$;

-- parse_number@1: parseNumber (same file): the first amount, comma-decimal
-- heuristic, parseFloat prefix semantics.
CREATE FUNCTION extraction_authority_private.a2_parse_number_v1(p text) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE v_tok text;
BEGIN
  IF p IS NULL THEN RETURN NULL; END IF;
  v_tok := (regexp_match(p, '-?\$?[[:space:]]*[0-9,]+(?:\.[0-9]{1,2})?'))[1];
  IF v_tok IS NULL THEN RETURN NULL; END IF;
  v_tok := regexp_replace(v_tok, E'[$#Â§[:space:]]', '', 'g');
  IF position('.' in v_tok) = 0 AND v_tok ~ ',[0-9]{2}$' THEN
    v_tok := regexp_replace(v_tok, ',', '.');
  ELSE
    v_tok := replace(v_tok, ',', '');
  END IF;
  v_tok := substring(v_tok from '^-?[0-9]*(?:\.[0-9]*)?');
  IF v_tok IS NULL OR v_tok !~ '[0-9]' THEN RETURN NULL; END IF;
  RETURN v_tok::numeric;
END;
$$;

-- The sidecar's join of exactly these observations (a2_observation_text over
-- pdf.table_observations_v1).
CREATE FUNCTION extraction_authority_private.a2_table_observation_text(
  p_snapshot jsonb, p_ids jsonb, p_page integer, p_artifact uuid, p_document uuid, p_native boolean
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_layer jsonb := p_snapshot #> '{extraction,content_layers_v1,pdf,table_observations_v1}';
  v_id text;
  v_obs jsonb;
  v_count integer;
  v_parts text[] := '{}';
BEGIN
  IF jsonb_typeof(p_ids) IS DISTINCT FROM 'array' OR jsonb_array_length(p_ids) = 0
     OR v_layer->>'parser_version' IS DISTINCT FROM 'pdf_table_observations_v1'
     OR jsonb_typeof(v_layer->'observations') IS DISTINCT FROM 'array'
     OR v_layer->>'source_artifact_id' IS DISTINCT FROM p_artifact::text
     OR v_layer->>'source_document_id' IS DISTINCT FROM p_document::text THEN
    RETURN NULL;
  END IF;
  FOR v_id IN SELECT x.value FROM jsonb_array_elements_text(p_ids) WITH ORDINALITY x(value, n) ORDER BY x.n LOOP
    SELECT count(*), (jsonb_agg(o.value)->0) INTO v_count, v_obs
      FROM jsonb_array_elements(v_layer->'observations') o(value) WHERE o.value->>'id' = v_id;
    IF v_count <> 1 OR v_obs->>'kind' IS DISTINCT FROM 'pdf_layout_token'
       OR (v_obs->>'physical_page_number') IS DISTINCT FROM p_page::text
       OR v_obs->>'source_artifact_id' IS DISTINCT FROM p_artifact::text
       OR v_obs->>'source_document_id' IS DISTINCT FROM p_document::text
       OR jsonb_typeof(v_obs->'raw_text') IS DISTINCT FROM 'string'
       OR (p_native AND v_obs->>'source_method' IS DISTINCT FROM 'pdfjs') THEN
      RETURN NULL;
    END IF;
    IF btrim(v_obs->>'raw_text') <> '' THEN v_parts := v_parts || btrim(v_obs->>'raw_text'); END IF;
  END LOOP;
  RETURN array_to_string(v_parts, ' ');
END;
$$;

-- Money-bearing rows of the tables that table-bound candidates name.
CREATE FUNCTION extraction_authority_private.a2_table_required_rows(p_snapshot jsonb, p_candidates jsonb)
RETURNS TABLE(path jsonb, row_id text) LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_build_array('extraction','content_layers_v1','pdf','tables','tables', t.idx, 'rows', (rw.n - 1)::text),
         'structural_table:' || (rw.value->>'id')
  FROM (SELECT DISTINCT c.value->'source_path'->>5 AS idx FROM jsonb_array_elements(p_candidates) c(value)
        WHERE c.value #>> '{fact,status}' = 'table_priced' AND c.value->'source_path'->>3 = 'tables'
          AND (c.value->'source_path'->>5) ~ '^[0-9]+$') t
  CROSS JOIN LATERAL jsonb_array_elements(CASE
      WHEN jsonb_typeof(p_snapshot #> ARRAY['extraction','content_layers_v1','pdf','tables','tables', t.idx, 'rows']) = 'array'
      THEN p_snapshot #> ARRAY['extraction','content_layers_v1','pdf','tables','tables', t.idx, 'rows'] ELSE '[]'::jsonb END)
    WITH ORDINALITY rw(value, n)
  WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(rw.value->'cells', '[]'::jsonb)) cl(value)
                WHERE cl.value->>'text' ~ '[$#§][[:space:]]*[0-9,]+')
$$;

CREATE FUNCTION extraction_authority_private.a2_table_rate_row_reason(
  p_snapshot jsonb, p_path jsonb, p_fact jsonb, p_artifact uuid, p_document uuid
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_path text[];
  v_table jsonb;
  v_row jsonb;
  v_cells jsonb;
  v_page integer;
  v_roles text[] := ARRAY['description','unit','origin_destination','rate'];
  v_fc jsonb;
  v_tc jsonb;
  v_text text;
  v_clean text[] := ARRAY[NULL, NULL, NULL, NULL]::text[];
  v_k integer;
  v_description text;
BEGIN
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_fact) k WHERE k NOT IN ('status','row_id','source_kind','page','table_id',
       'table_row_id','description','unit','origin_destination','rate','rate_status','rate_text','description_basis',
       'description_rule','cells','diagnostic'))
     OR p_fact->>'source_kind' IS DISTINCT FROM 'structural_table'
     OR p_fact->>'description_basis' IS DISTINCT FROM 'derived'
     OR p_fact->>'description_rule' IS DISTINCT FROM 'structural_table.description@1/clean_text@1/column_roles@1'
     OR (p_fact ? 'diagnostic' AND jsonb_typeof(p_fact->'diagnostic') IS DISTINCT FROM 'object') THEN
    RETURN 'rate_row_unverified_metadata';
  END IF;
  IF jsonb_typeof(p_path) IS DISTINCT FROM 'array' OR jsonb_array_length(p_path) <> 8 THEN RETURN 'rate_row_path_invalid'; END IF;
  SELECT array_agg(x.value ORDER BY x.n) INTO v_path FROM jsonb_array_elements_text(p_path) WITH ORDINALITY x(value, n);
  IF v_path[1:5] IS DISTINCT FROM ARRAY['extraction','content_layers_v1','pdf','tables','tables'] OR v_path[7] IS DISTINCT FROM 'rows' THEN
    RETURN 'rate_row_path_invalid';
  END IF;
  v_table := p_snapshot #> v_path[1:6];
  v_row := p_snapshot #> v_path;
  IF jsonb_typeof(v_row) IS DISTINCT FROM 'object' OR jsonb_typeof(v_row->'cells') IS DISTINCT FROM 'array' THEN
    RETURN 'rate_row_structure_missing';
  END IF;
  v_page := coalesce(nullif(v_row->>'page_number', ''), v_table->>'page_number')::integer;
  IF v_table->>'id' IS DISTINCT FROM p_fact->>'table_id' OR v_row->>'id' IS DISTINCT FROM p_fact->>'table_row_id'
     OR p_fact->>'row_id' IS DISTINCT FROM 'structural_table:' || (v_row->>'id')
     OR (p_fact->>'page') IS DISTINCT FROM v_page::text THEN
    RETURN 'rate_row_identity_mismatch';
  END IF;
  -- Positions 0..3 of the row's cells, by column index.
  SELECT jsonb_agg(c.value ORDER BY (c.value->>'column_index')::integer) INTO v_cells
    FROM jsonb_array_elements(v_row->'cells') c(value);
  IF jsonb_array_length(v_cells) < 4 OR jsonb_typeof(p_fact->'cells') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_fact->'cells') <> 4 THEN
    RETURN 'rate_row_cells_invalid';
  END IF;
  -- column_roles@1: a position's role is verified only by an aligned header
  -- row (one header per cell) whose header at that position names exactly
  -- that role. Position alone is an assumption, never a verified
  -- relationship; an ambiguous header is refused.
  IF jsonb_typeof(v_table->'headers') IS DISTINCT FROM 'array'
     OR jsonb_array_length(v_table->'headers') <> jsonb_array_length(v_cells)
     OR NOT coalesce(v_table->'headers'->>0 ~* '(description|item|service|category|task|scope|work)', false)
     OR coalesce(v_table->'headers'->>0 ~* '(rate|price|cost|amount|\$)', true)
     OR NOT coalesce(v_table->'headers'->>1 ~* '^[[:space:]]*(unit|units|uom|u/m|unit of measure|unit of measurement|measure)[[:space:]]*$', false)
     OR NOT coalesce(v_table->'headers'->>2 ~* '(origin|destination|location|zone|distance|haul|mileage|from)', false)
     OR coalesce(v_table->'headers'->>2 ~* '(rate|price|cost|amount|\$)', true)
     OR NOT coalesce(v_table->'headers'->>3 ~* '(rate|price|cost|amount)', false) THEN
    RETURN 'rate_row_column_roles_unverified';
  END IF;
  FOR v_k IN 1..4 LOOP
    v_fc := p_fact->'cells'->(v_k - 1);
    v_tc := v_cells->(v_k - 1);
    IF v_fc->>'role' IS DISTINCT FROM v_roles[v_k] OR v_fc->'column_index' IS DISTINCT FROM v_tc->'column_index' THEN
      RETURN 'rate_row_cells_invalid';
    END IF;
    IF jsonb_typeof(v_tc->'source_observation_ids') IS DISTINCT FROM 'array'
       OR jsonb_array_length(v_tc->'source_observation_ids') = 0
       OR v_fc->'observation_ids' IS DISTINCT FROM v_tc->'source_observation_ids' THEN
      RETURN 'rate_row_observation_incomplete';
    END IF;
    v_text := extraction_authority_private.a2_table_observation_text(p_snapshot, v_fc->'observation_ids', v_page, p_artifact, p_document, false);
    IF v_text IS NULL OR v_text IS DISTINCT FROM v_tc->>'text' OR v_fc->>'raw_text' IS DISTINCT FROM v_tc->>'text' THEN
      RETURN 'rate_row_observation_mismatch';
    END IF;
    v_clean[v_k] := extraction_authority_private.a2_clean_text_v1(v_tc->>'text');
  END LOOP;
  -- Derived values: structural_table.description@1/clean_text@1.
  v_description := extraction_authority_private.a2_clean_text_v1(array_to_string(ARRAY[v_clean[1], v_clean[3]], ' '));
  IF v_clean[1] IS NULL OR v_clean[2] IS NULL OR v_description IS NULL
     OR p_fact->>'description' IS DISTINCT FROM v_description
     OR p_fact->>'unit' IS DISTINCT FROM v_clean[2]
     OR p_fact->>'origin_destination' IS DISTINCT FROM v_clean[3] THEN
    RETURN 'rate_row_text_mismatch';
  END IF;
  -- Rate: native text only, the extractor's own parse of the cleaned cell.
  IF p_fact->>'rate_status' IS DISTINCT FROM 'read' THEN RETURN 'rate_review_required'; END IF;
  IF v_clean[4] IS NULL OR v_clean[4] !~ '[$#§][[:space:]]*[0-9,]+'
     OR p_fact->>'rate_text' IS DISTINCT FROM v_cells->3->>'text'
     OR extraction_authority_private.a2_table_observation_text(p_snapshot, p_fact->'cells'->3->'observation_ids',
          v_page, p_artifact, p_document, true) IS NULL
     OR jsonb_typeof(p_fact->'rate') IS DISTINCT FROM 'number'
     OR extraction_authority_private.a2_parse_number_v1(v_clean[4]) IS DISTINCT FROM (p_fact->>'rate')::numeric THEN
    RETURN 'rate_row_rate_mismatch';
  END IF;
  RETURN NULL;
END;
$$;

-- One rate-row check: table-bound facts go to the table check, all else to
-- the existing priced-schedule check (20261116135000), unchanged.
ALTER FUNCTION extraction_authority_private.a2_rate_row_reason(jsonb, jsonb, jsonb, uuid, uuid)
  RENAME TO a2_rate_row_reason_priced;
CREATE FUNCTION extraction_authority_private.a2_rate_row_reason(
  p_snapshot jsonb, p_path jsonb, p_fact jsonb, p_artifact uuid, p_document uuid
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
BEGIN
  IF p_fact->>'status' = 'table_priced' THEN
    RETURN extraction_authority_private.a2_table_rate_row_reason(p_snapshot, p_path, p_fact, p_artifact, p_document);
  END IF;
  RETURN extraction_authority_private.a2_rate_row_reason_priced(p_snapshot, p_path, p_fact, p_artifact, p_document);
END;
$$;

CREATE OR REPLACE FUNCTION extraction_authority_private.a2_rate_inventory_failure(
  p_snapshot jsonb, p_record jsonb, p_candidates jsonb
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_rows jsonb;
  v_kinds integer;
  v_expected_family text;
BEGIN
  IF jsonb_typeof(p_record) IS DISTINCT FROM 'object' OR (p_record->>'version') IS DISTINCT FROM '2'
     OR jsonb_typeof(p_record->'rows') IS DISTINCT FROM 'array' OR jsonb_typeof(p_record->'priced_pages') IS DISTINCT FROM 'array' THEN
    RETURN 'scope_record_missing';
  END IF;
  v_rows := p_record->'rows';
  -- Record rows: identified, unique, family consistent with the rows.
  SELECT count(DISTINCT r.value->>'source_kind') INTO v_kinds FROM jsonb_array_elements(v_rows) r(value);
  v_expected_family := CASE WHEN v_kinds = 0 THEN 'none' WHEN v_kinds = 1 THEN (v_rows->0->>'source_kind') ELSE 'mixed' END;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) r(value)
             WHERE jsonb_typeof(r.value) IS DISTINCT FROM 'object'
                OR nullif(r.value->>'row_id', '') IS NULL OR nullif(r.value->>'source_kind', '') IS NULL)
     OR (SELECT count(DISTINCT r.value->>'row_id') FROM jsonb_array_elements(v_rows) r(value)) <> jsonb_array_length(v_rows)
     OR p_record->>'source_family' IS DISTINCT FROM v_expected_family THEN
    RETURN 'scope_record_invalid';
  END IF;
  -- Candidate shape: object facts with a known status, unique paths, unique row ids.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value)
             WHERE jsonb_typeof(c.value->'fact') IS DISTINCT FROM 'object'
                OR jsonb_typeof(c.value->'source_path') IS DISTINCT FROM 'array'
                OR coalesce(c.value #>> '{fact,status}', '') NOT IN ('priced','not_priced','unbound','table_priced')
                OR nullif(c.value #>> '{fact,row_id}', '') IS NULL)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value) GROUP BY c.value->'source_path' HAVING count(*) > 1)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value) GROUP BY c.value #>> '{fact,row_id}' HAVING count(*) > 1) THEN
    RETURN 'candidate_shape';
  END IF;
  -- Exactly the recorded rows plus placeholders: nothing extra escapes.
  IF jsonb_array_length(p_candidates) <> jsonb_array_length(v_rows)
       + (SELECT count(*) FROM jsonb_array_elements(p_candidates) c(value) WHERE c.value #>> '{fact,status}' = 'not_priced') THEN
    RETURN 'inventory_count_mismatch';
  END IF;
  -- Each recorded row: one candidate of the matching kind at the matching path.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) WITH ORDINALITY r(value, n)
             WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value)
               WHERE c.value #>> '{fact,row_id}' = r.value->>'row_id'
                 AND CASE WHEN r.value->>'source_kind' = 'page_priced_schedule'
                       THEN c.value #>> '{fact,status}' = 'priced'
                            AND c.value->'source_path'->>3 = 'priced_schedule_reconstruction_v1'
                       ELSE (c.value #>> '{fact,status}' = 'unbound'
                              AND c.value->'source_path' = jsonb_build_array('extraction','diagnostics',
                                'contract_pricing_scope_v1','rows',(r.n - 1)::text))
                         -- A native structural row bound to its published table row.
                         OR (r.value->>'source_kind' = 'structural_table'
                              AND c.value #>> '{fact,status}' = 'table_priced'
                              AND c.value->'source_path'->>3 = 'tables') END)) THEN
    RETURN 'consumer_row_missing';
  END IF;
  -- Placeholders stand only for unrecorded required rows, named by their path:
  -- a required reconstruction row, or a money row of a bound native table.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value)
             WHERE c.value #>> '{fact,status}' = 'not_priced'
               AND NOT (c.value->'source_path'->>3 = 'tables' AND EXISTS (
                 SELECT 1 FROM extraction_authority_private.a2_table_required_rows(p_snapshot, p_candidates) t
                 WHERE t.path = c.value->'source_path' AND c.value #>> '{fact,row_id}' = t.row_id))
               AND NOT EXISTS (SELECT 1 FROM extraction_authority_private.a2_rate_row_scoped_paths(p_snapshot, p_record->'priced_pages') e
                 WHERE e.path = c.value->'source_path'
                   AND c.value #>> '{fact,row_id}' = 'page_priced_schedule:p' || e.page || ':r' || e.row_index)) THEN
    RETURN 'placeholder_invalid';
  END IF;
  -- Priced reconstruction paths are exactly the required rows in scope.
  IF (SELECT count(*) FROM jsonb_array_elements(p_candidates) c(value) WHERE c.value->'source_path'->>3 = 'priced_schedule_reconstruction_v1')
       <> (SELECT count(*) FROM extraction_authority_private.a2_rate_row_scoped_paths(p_snapshot, p_record->'priced_pages'))
     OR EXISTS (SELECT 1 FROM extraction_authority_private.a2_rate_row_scoped_paths(p_snapshot, p_record->'priced_pages') e
       WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value) WHERE c.value->'source_path' = e.path)) THEN
    RETURN 'priced_inventory_mismatch';
  END IF;
  -- Every money row of a bound native table is represented: by a candidate at
  -- its path, or by its own recorded consumer row.
  IF EXISTS (SELECT 1 FROM extraction_authority_private.a2_table_required_rows(p_snapshot, p_candidates) t
             WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value) WHERE c.value->'source_path' = t.path)
               AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) r(value) WHERE r.value->>'row_id' = t.row_id)) THEN
    RETURN 'table_inventory_mismatch';
  END IF;
  -- Consumer order of non-priced-schedule rows is preserved.
  IF (SELECT coalesce(jsonb_agg(c.value #> '{fact,row_id}' ORDER BY c.n), '[]'::jsonb)
        FROM jsonb_array_elements(p_candidates) WITH ORDINALITY c(value, n)
        WHERE c.value #>> '{fact,status}' IN ('unbound', 'table_priced'))
     IS DISTINCT FROM
     (SELECT coalesce(jsonb_agg(r.value->'row_id' ORDER BY r.n), '[]'::jsonb)
        FROM jsonb_array_elements(v_rows) WITH ORDINALITY r(value, n) WHERE r.value->>'source_kind' <> 'page_priced_schedule') THEN
    RETURN 'inventory_order_mismatch';
  END IF;
  -- Consumer order of priced-schedule rows is preserved.
  IF (SELECT coalesce(jsonb_agg(c.value #> '{fact,row_id}' ORDER BY c.n), '[]'::jsonb)
        FROM jsonb_array_elements(p_candidates) WITH ORDINALITY c(value, n) WHERE c.value #>> '{fact,status}' = 'priced')
     IS DISTINCT FROM
     (SELECT coalesce(jsonb_agg(r.value->'row_id' ORDER BY r.n), '[]'::jsonb)
        FROM jsonb_array_elements(v_rows) WITH ORDINALITY r(value, n) WHERE r.value->>'source_kind' = 'page_priced_schedule') THEN
    RETURN 'inventory_order_mismatch';
  END IF;
  -- Candidate values are the recorded consumer values.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value)
             JOIN jsonb_array_elements(v_rows) r(value) ON r.value->>'row_id' = c.value #>> '{fact,row_id}'
             WHERE coalesce(c.value #> '{fact,description}', 'null') IS DISTINCT FROM coalesce(r.value->'description', 'null')
                OR coalesce(c.value #> '{fact,unit}', 'null') IS DISTINCT FROM coalesce(r.value->'unit', 'null')
                OR coalesce(c.value #> '{fact,page}', 'null') IS DISTINCT FROM coalesce(r.value->'page', 'null')
                OR (c.value #>> '{fact,status}' IN ('priced', 'table_priced')
                    AND coalesce(c.value #> '{fact,rate}', 'null') IS DISTINCT FROM coalesce(r.value->'rate', 'null'))) THEN
    RETURN 'consumer_row_value_mismatch';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.promote_contract_rate_rows(
  p_organization_id uuid, p_document_id uuid, p_publication_id uuid,
  p_request_key text, p_candidates jsonb
) RETURNS TABLE(generation_id uuid, inserted boolean, authority_version bigint, generation_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_publication public.document_extraction_publications%ROWTYPE;
  v_replay public.source_output_generations%ROWTYPE;
  v_snapshot jsonb;
  v_record jsonb;
  v_family text;
  v_digest text;
  v_generation uuid;
  v_failure text;
  v_item jsonb;
  v_path jsonb;
  v_reason text;
  v_ordinal integer := 0;
  v_eligible integer := 0;
  v_total integer;
  v_status text;
  v_record_row jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL OR p_document_id IS NULL OR p_publication_id IS NULL
     OR length(coalesce(p_request_key, '')) NOT BETWEEN 1 AND 128
     OR jsonb_typeof(p_candidates) IS DISTINCT FROM 'array' OR jsonb_array_length(p_candidates) > 2000 THEN
    RAISE EXCEPTION 'invalid rate-row request' USING ERRCODE = '22023';
  END IF;
  v_digest := encode(sha256(convert_to(p_candidates::text, 'UTF8')), 'hex');
  PERFORM 1 FROM public.documents d WHERE d.id = p_document_id AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_replay FROM public.source_output_generations g
    WHERE g.organization_id = p_organization_id AND g.request_key = p_request_key FOR UPDATE;
  IF FOUND THEN
    IF v_replay.document_id IS DISTINCT FROM p_document_id OR v_replay.publication_id IS DISTINCT FROM p_publication_id
       OR v_replay.owner IS DISTINCT FROM 'contract_rate_rows' OR v_replay.request_payload IS DISTINCT FROM p_candidates THEN
      RAISE EXCEPTION 'changed rate-row replay' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_replay.id, false, v_replay.authority_version, v_replay.status;
    RETURN;
  END IF;
  SELECT p.* INTO v_publication FROM public.document_extraction_publications p
    JOIN public.document_extraction_authority a ON a.current_publication_id = p.id
    WHERE p.id = p_publication_id AND p.document_id = p_document_id AND p.organization_id = p_organization_id
      AND a.document_id = p_document_id AND a.organization_id = p_organization_id
      AND a.authority_version = p.authority_version AND a.preferred_extraction_id = p.preferred_extraction_id;
  IF NOT FOUND OR v_publication.source_artifact_id IS NULL THEN
    RAISE EXCEPTION 'stale or unbound A1 publication' USING ERRCODE = '55000';
  END IF;
  PERFORM extraction_authority_private.require_authoritative_mode();
  v_snapshot := v_publication.preferred_payload_snapshot;
  v_record := v_snapshot #> '{extraction,diagnostics,contract_pricing_scope_v1}';
  v_family := v_record->>'source_family';

  -- Evidence problems become a recorded failed generation, never an exception.
  -- A scope the operator has since changed is reported as such first; only a
  -- current scope is reconciled row by row.
  IF jsonb_typeof(v_record) = 'object'
     AND NOT extraction_authority_private.a2_rate_scope_current(v_record, p_organization_id, p_document_id) THEN
    v_failure := 'scope_record_stale';
  ELSE
    v_failure := extraction_authority_private.a2_rate_inventory_failure(v_snapshot, v_record, p_candidates);
  END IF;
  IF v_failure IS NOT NULL THEN
    INSERT INTO public.source_output_generations(organization_id, document_id, source_family, source_identity,
      source_extraction_id, authority_version, owner, status, output_digest_sha256, request_key, request_payload,
      publication_id, candidate_count, eligible_count, candidate_digest_sha256, failure_code, failure_reason)
    VALUES (p_organization_id, p_document_id, 'blob_extraction', v_publication.preferred_extraction_id::text,
      v_publication.preferred_extraction_id, v_publication.authority_version, 'contract_rate_rows', 'failed',
      v_digest, p_request_key, p_candidates, p_publication_id, jsonb_array_length(p_candidates), 0, v_digest,
      v_failure, 'rate-row candidates do not reconcile with the bound pricing scope record')
    RETURNING id INTO v_generation;
    RETURN QUERY SELECT v_generation, true, v_publication.authority_version, 'failed'::text;
    RETURN;
  END IF;

  v_total := jsonb_array_length(p_candidates);
  INSERT INTO public.source_output_generations(organization_id, document_id, source_family, source_identity,
    source_extraction_id, authority_version, owner, status, output_digest_sha256, request_key, request_payload,
    publication_id, candidate_count, eligible_count, candidate_digest_sha256)
  VALUES (p_organization_id, p_document_id, 'blob_extraction', v_publication.preferred_extraction_id::text,
    v_publication.preferred_extraction_id, v_publication.authority_version, 'contract_rate_rows',
    'pending_evidence_review', v_digest, p_request_key, p_candidates, p_publication_id, v_total, 0, v_digest)
  RETURNING id INTO v_generation;
  FOR v_item IN SELECT c.value FROM jsonb_array_elements(p_candidates) WITH ORDINALITY c(value, n) ORDER BY c.n LOOP
    v_path := v_item->'source_path';
    IF v_path->>3 IN ('priced_schedule_reconstruction_v1', 'tables') THEN
      v_reason := extraction_authority_private.a2_rate_row_reason(v_snapshot, v_path, v_item->'fact',
        v_publication.source_artifact_id, p_document_id);
    ELSE
      v_record_row := v_record->'rows'->((v_path->>4)::integer);
      v_reason := extraction_authority_private.a2_unbound_rate_row_reason(v_record_row->>'source_kind', v_item->'fact');
    END IF;
    INSERT INTO public.source_output_generation_candidates(generation_id, candidate_ordinal, candidate_id,
      source_path, fact, evidence_ref, evidence_verdict, withholding_reason)
    VALUES (v_generation, v_ordinal,
      encode(sha256(convert_to(v_ordinal::text || ':' || v_path::text || ':' || (v_item->'fact')::text, 'UTF8')), 'hex'),
      v_path, v_item->'fact', NULL, CASE WHEN v_reason IS NULL THEN 'verified' ELSE 'unsupported' END, v_reason);
    IF v_reason IS NULL THEN v_eligible := v_eligible + 1; END IF;
    v_ordinal := v_ordinal + 1;
  END LOOP;
  -- Complete only for a single verifiable family (page_priced_schedule or
  -- native structural_table) whose every
  -- candidate verified (placeholders never verify); zero rows is never proof
  -- of no rates (P-A).
  v_status := CASE
    WHEN v_family IN ('page_priced_schedule', 'structural_table') AND v_total > 0 AND v_eligible = v_total THEN 'complete'
    WHEN v_eligible > 0 THEN 'evidence_qualified_partial'
    ELSE 'pending_evidence_review' END;
  UPDATE public.source_output_generations g SET status = v_status, eligible_count = v_eligible WHERE g.id = v_generation;
  RETURN QUERY SELECT v_generation, true, v_publication.authority_version, v_status;
END;
$$;
REVOKE ALL ON FUNCTION public.promote_contract_rate_rows(uuid,uuid,uuid,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.promote_contract_rate_rows(uuid,uuid,uuid,text,jsonb) TO service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_clean_text_v1(text),
  extraction_authority_private.a2_parse_number_v1(text),
  extraction_authority_private.a2_table_observation_text(jsonb,jsonb,integer,uuid,uuid,boolean),
  extraction_authority_private.a2_table_required_rows(jsonb,jsonb),
  extraction_authority_private.a2_table_rate_row_reason(jsonb,jsonb,jsonb,uuid,uuid),
  extraction_authority_private.a2_rate_row_reason(jsonb,jsonb,jsonb,uuid,uuid),
  extraction_authority_private.a2_rate_row_reason_priced(jsonb,jsonb,jsonb,uuid,uuid),
  extraction_authority_private.a2_rate_inventory_failure(jsonb,jsonb,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

RESET lock_timeout;
