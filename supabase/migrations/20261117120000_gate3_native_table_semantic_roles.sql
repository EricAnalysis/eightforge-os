-- Gate 3: native PDF table semantic roles (structural_table.semantic_roles@2).
-- Corrects BLOCKED_ON_TABLE_EVIDENCE (Codex audit of 12af992): the v1 proof
-- read a row's sorted cells 0..3 as description/unit/origin/rate and trusted
-- header STRINGS by positional regex; merged source columns and a "Total
-- Amount" fourth column could verify a total as a unit rate.
--
-- The v2 proof never trusts a stored role, label, cell or alignment. From the
-- published pdf.tables row and the table-observation sidecar it recomputes:
--   * the header columns: each column's header observations (native, on the
--     table's page, never a data cell of any table, above the first row and
--     within 72pt of it, never left of the table's data) form one horizontal
--     overlap chain; columns do not
--     overlap; the label is the observations read top-down, left-right;
--   * the roles: table_column_roles@1 (a2_table_column_role_v1) over those
--     labels: exactly one description and one unit-rate column, no unknown
--     label, at most one unit and one origin/destination column, and exactly
--     one unit basis (a unit column, or the rate header's own basis such as
--     "Hourly"). Aggregate columns (total, extended, amount, ...) are never a
--     unit rate;
--   * the row association: every observation of the table's rows goes to the
--     row whose anchor line is nearest vertically by a 1.5x margin (beyond
--     the outermost anchors, to that row); observations between two anchors
--     must all go to one of them;
--   * the alignment: each of the row's observations lies strictly between
--     the neighbouring header spans of exactly one column;
-- then requires the fact's cells, description, unit, origin/destination and
-- rate to equal the recomputed values (clean_text@1, parse_number@1; one
-- native amount token in the unit-rate column). Mirrors
-- lib/extraction/pdf/tableColumnModel.ts, tableColumnRoles.ts and
-- semanticStructuralRows (lib/contracts/exhibitARateTableRows.ts); a
-- divergence can only withhold. The v1 rule is retired (its facts are
-- refused as unverified metadata). No table or constraint changes.
SET lock_timeout = '10s';

CREATE FUNCTION extraction_authority_private.a2_table_header_norm_v1(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT btrim(regexp_replace(regexp_replace(replace(lower(coalesce(p, '')), '/', ' / '),
    '[^a-z0-9$#/]+', ' ', 'g'), ' +', ' ', 'g'), ' ')
$$;

-- table_column_roles@1 (classifyTableColumnRole), step for step.
CREATE FUNCTION extraction_authority_private.a2_table_column_role_v1(p text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_norm text := extraction_authority_private.a2_table_header_norm_v1(p);
  v_words text[];
  v_phrase text;
BEGIN
  IF v_norm = '' THEN RETURN 'unknown'; END IF;
  v_words := string_to_array(v_norm, ' ');
  v_phrase := ' ' || v_norm || ' ';
  IF v_words && ARRAY['total','totals','subtotal','extended','extension','ext','amount','sum','budget','nte']
     OR position(' not to exceed ' in v_phrase) > 0 THEN RETURN 'aggregate'; END IF;
  IF v_words && ARRAY['rate','rates','price','pricing'] OR position(' unit cost ' in v_phrase) > 0
     OR position(' cost per ' in v_phrase) > 0 OR position(' fee per ' in v_phrase) > 0 THEN RETURN 'unit_rate'; END IF;
  IF v_norm = ANY (ARRAY['no','#','item','item no','item #','item number','code','clin','line','line no',
       'line item','ref','pay item','bid item']) THEN RETURN 'code'; END IF;
  IF v_words && ARRAY['qty','quantity','quantities','staff','hours','hrs','days','count','units','number','no','#',
       'weeks','months','crew','crews','trucks','loads'] THEN RETURN 'quantity'; END IF;
  IF v_norm = ANY (ARRAY['unit','uom','u / m','unit of measure','unit of measurement','units of measure','measure',
       'unit type']) THEN RETURN 'unit'; END IF;
  IF v_norm = ANY (ARRAY['origin','destination','origin / destination','origin destination']) THEN
    RETURN 'origin_destination';
  END IF;
  IF v_norm = ANY (ARRAY['description','item description','service description','description of service',
       'description of services','service','services','position','positions','position title',
       'labor classification','labor category','classification','job title','title','equipment',
       'equipment description','equipment type','work activity','activity','material','material description',
       'debris type','task','task description','personnel']) THEN RETURN 'description'; END IF;
  RETURN 'unknown';
END;
$$;

-- The unit basis a unit-rate header states itself (tableHeaderUnitBasis):
-- the basis, NULL, or 'ambiguous'.
CREATE FUNCTION extraction_authority_private.a2_table_unit_basis_v1(p text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_phrase text := ' ' || extraction_authority_private.a2_table_header_norm_v1(p) || ' ';
  v_found text[] := '{}';
BEGIN
  IF v_phrase ~ ' (hourly|per hour|per hr|/ hour|/ hr) ' THEN v_found := array_append(v_found, 'Hour'); END IF;
  IF v_phrase ~ ' (daily|per day|/ day) ' THEN v_found := array_append(v_found, 'Day'); END IF;
  IF v_phrase ~ ' (weekly|per week|/ week) ' THEN v_found := array_append(v_found, 'Week'); END IF;
  IF v_phrase ~ ' (monthly|per month|/ month) ' THEN v_found := array_append(v_found, 'Month'); END IF;
  IF v_phrase ~ ' (per ton|/ ton) ' THEN v_found := array_append(v_found, 'Ton'); END IF;
  IF v_phrase ~ ' (per cubic yard|per cy|/ cy) ' THEN v_found := array_append(v_found, 'Cubic Yard'); END IF;
  IF v_phrase ~ ' (per mile|/ mile) ' THEN v_found := array_append(v_found, 'Mile'); END IF;
  RETURN CASE cardinality(v_found) WHEN 0 THEN NULL WHEN 1 THEN v_found[1] ELSE 'ambiguous' END;
END;
$$;

-- One native sidecar observation by id, as {id,text,x_min,x_max,yc}: exactly
-- one definition, on this page, this artifact and document, pdfjs, non-empty,
-- with numeric geometry; consistent with the layout layer when it is there.
CREATE FUNCTION extraction_authority_private.a2_table_obs(
  p_snapshot jsonb, p_id text, p_page integer, p_artifact uuid, p_document uuid
) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_layer jsonb := p_snapshot #> '{extraction,content_layers_v1,pdf,table_observations_v1}';
  v_obs jsonb;
  v_count integer;
  v_box jsonb;
  v_text text;
  v_other jsonb;
BEGIN
  IF p_id IS NULL OR v_layer->>'parser_version' IS DISTINCT FROM 'pdf_table_observations_v1'
     OR jsonb_typeof(v_layer->'observations') IS DISTINCT FROM 'array'
     OR v_layer->>'source_artifact_id' IS DISTINCT FROM p_artifact::text
     OR v_layer->>'source_document_id' IS DISTINCT FROM p_document::text THEN
    RETURN NULL;
  END IF;
  SELECT count(*), (jsonb_agg(o.value)->0) INTO v_count, v_obs
    FROM jsonb_array_elements(v_layer->'observations') o(value) WHERE o.value->>'id' = p_id;
  v_box := v_obs #> '{location,bounding_box}';
  IF v_count <> 1 OR v_obs->>'kind' IS DISTINCT FROM 'pdf_layout_token'
     OR (v_obs->>'physical_page_number') IS DISTINCT FROM p_page::text
     OR v_obs->>'source_artifact_id' IS DISTINCT FROM p_artifact::text
     OR v_obs->>'source_document_id' IS DISTINCT FROM p_document::text
     OR v_obs->>'source_method' IS DISTINCT FROM 'pdfjs'
     OR jsonb_typeof(v_obs->'raw_text') IS DISTINCT FROM 'string'
     OR v_box IS DISTINCT FROM v_obs #> '{metadata,bounding_box}'
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['x_min','x_max','y_min','y_max']) k
       WHERE jsonb_typeof(v_box->k) IS DISTINCT FROM 'number') THEN
    RETURN NULL;
  END IF;
  v_text := btrim(v_obs->>'raw_text', E' \t\n\r\f\v ');
  IF v_text = '' THEN RETURN NULL; END IF;
  -- The same token in the layout layer must say the same thing.
  SELECT o.value INTO v_other
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_snapshot #> '{extraction,content_layers_v1,pdf,layout_observations_v1,observations}') = 'array'
      THEN p_snapshot #> '{extraction,content_layers_v1,pdf,layout_observations_v1,observations}' ELSE '[]'::jsonb END) o(value)
    WHERE o.value->>'id' = p_id LIMIT 1;
  IF v_other IS NOT NULL AND (v_other #> '{location,bounding_box}' IS DISTINCT FROM v_box
       OR v_other->>'raw_text' IS DISTINCT FROM v_obs->>'raw_text') THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('id', p_id, 'text', v_text,
    'x_min', v_box->'x_min', 'x_max', v_box->'x_max',
    'yc', ((v_box->>'y_min')::numeric + (v_box->>'y_max')::numeric) / 2);
END;
$$;

CREATE OR REPLACE FUNCTION extraction_authority_private.a2_table_rate_row_reason(
  p_snapshot jsonb, p_path jsonb, p_fact jsonb, p_artifact uuid, p_document uuid
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_path text[];
  v_table jsonb;
  v_row jsonb;
  v_page integer;
  v_ri integer;
  v_model jsonb;
  v_ncol integer;
  v_header jsonb;      -- [{k,id,text,x_min,x_max,yc}]
  v_cols jsonb;        -- [{k,label,x_min,x_max,role}]
  v_bad integer;
  v_desc integer; v_rate integer; v_unit integer; v_od integer;
  v_basis text;
  v_basis_kind text;
  v_body jsonb;        -- [{r,id,text,x_min,x_max,yc,anchor}]
  v_anchors jsonb;     -- [{r,y}]
  v_top numeric; v_bottom numeric;
  v_assign jsonb;      -- [{id,r}] r = -1 when ambiguous
  v_ambiguous integer[];
  v_mine jsonb;        -- [{id,text,x_min,x_max,yc,k}]
  v_cells jsonb;       -- {k: {text, ids}}
  v_expected jsonb;
  v_description text; v_unit_text text; v_od_text text; v_rate_text text;
  v_k integer;
BEGIN
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_fact) k WHERE k NOT IN ('status','row_id','source_kind','page','table_id',
       'table_row_id','description','unit','origin_destination','rate','rate_status','rate_text','description_basis',
       'description_rule','unit_basis','cells','diagnostic'))
     OR p_fact->>'source_kind' IS DISTINCT FROM 'structural_table'
     OR p_fact->>'description_basis' IS DISTINCT FROM 'derived'
     OR p_fact->>'description_rule' IS DISTINCT FROM 'structural_table.semantic_roles@2/clean_text@1'
     OR coalesce(p_fact->>'unit_basis', '') NOT IN ('unit_column', 'rate_header')
     OR (p_fact ? 'diagnostic' AND jsonb_typeof(p_fact->'diagnostic') IS DISTINCT FROM 'object') THEN
    RETURN 'rate_row_unverified_metadata';
  END IF;
  IF jsonb_typeof(p_path) IS DISTINCT FROM 'array' OR jsonb_array_length(p_path) <> 8 THEN RETURN 'rate_row_path_invalid'; END IF;
  SELECT array_agg(x.value ORDER BY x.n) INTO v_path FROM jsonb_array_elements_text(p_path) WITH ORDINALITY x(value, n);
  IF v_path[1:5] IS DISTINCT FROM ARRAY['extraction','content_layers_v1','pdf','tables','tables'] OR v_path[7] IS DISTINCT FROM 'rows'
     OR v_path[8] !~ '^[0-9]+$' THEN
    RETURN 'rate_row_path_invalid';
  END IF;
  v_ri := v_path[8]::integer;
  v_table := p_snapshot #> v_path[1:6];
  v_row := p_snapshot #> v_path;
  IF jsonb_typeof(v_row) IS DISTINCT FROM 'object' OR jsonb_typeof(v_table->'rows') IS DISTINCT FROM 'array' THEN
    RETURN 'rate_row_structure_missing';
  END IF;
  v_page := coalesce(nullif(v_row->>'page_number', ''), v_table->>'page_number')::integer;
  IF v_table->>'id' IS DISTINCT FROM p_fact->>'table_id' OR v_row->>'id' IS DISTINCT FROM p_fact->>'table_row_id'
     OR p_fact->>'row_id' IS DISTINCT FROM 'structural_table:' || (v_row->>'id')
     OR (p_fact->>'page') IS DISTINCT FROM v_page::text THEN
    RETURN 'rate_row_identity_mismatch';
  END IF;

  -- Header columns, bound to their source observations.
  v_model := v_table->'column_model';
  IF v_model->>'version' IS DISTINCT FROM 'pdf_table_column_model_v1'
     OR jsonb_typeof(v_model->'columns') IS DISTINCT FROM 'array' OR jsonb_array_length(v_model->'columns') < 2 THEN
    RETURN 'rate_row_header_missing';
  END IF;
  v_ncol := jsonb_array_length(v_model->'columns');
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_model->'columns') WITH ORDINALITY c(value, n)
       WHERE (c.value->>'column_index') IS DISTINCT FROM (c.n - 1)::text
          OR jsonb_typeof(c.value->'source_observation_ids') IS DISTINCT FROM 'array'
          OR jsonb_array_length(c.value->'source_observation_ids') = 0) THEN
    RETURN 'rate_row_header_observation_invalid';
  END IF;
  SELECT jsonb_agg(o.obs || jsonb_build_object('k', o.k)), count(*) FILTER (WHERE o.obs IS NULL)
    INTO v_header, v_bad
    FROM (SELECT (c.n - 1)::integer AS k,
            extraction_authority_private.a2_table_obs(p_snapshot, h.value, v_page, p_artifact, p_document) AS obs
          FROM jsonb_array_elements(v_model->'columns') WITH ORDINALITY c(value, n)
          CROSS JOIN LATERAL jsonb_array_elements_text(c.value->'source_observation_ids') h(value)) o;
  IF v_bad > 0
     OR (SELECT count(DISTINCT e->>'id') <> count(*) FROM jsonb_array_elements(v_header) e)
     -- A header observation is never a data cell of any table.
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_header) e
       WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_snapshot #> '{extraction,content_layers_v1,pdf,tables,tables}') = 'array'
                     THEN p_snapshot #> '{extraction,content_layers_v1,pdf,tables,tables}' ELSE '[]'::jsonb END) t(value)
                   CROSS JOIN LATERAL jsonb_array_elements(coalesce(t.value->'rows', '[]'::jsonb)) r(value)
                   CROSS JOIN LATERAL jsonb_array_elements(coalesce(r.value->'cells', '[]'::jsonb)) cl(value)
                   WHERE coalesce(cl.value->'source_observation_ids', '[]'::jsonb) ? (e->>'id'))) THEN
    RETURN 'rate_row_header_observation_invalid';
  END IF;
  -- One overlap chain per column (sorted by x_min, each starts left of the
  -- reach so far), and columns that do not overlap.
  IF EXISTS (SELECT 1 FROM (
       SELECT (e->>'x_min')::numeric AS x_min,
              max((e->>'x_max')::numeric) OVER (PARTITION BY (e->>'k')::integer
                ORDER BY (e->>'x_min')::numeric, (e->>'yc')::numeric DESC
                ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS reach
       FROM jsonb_array_elements(v_header) e) q WHERE q.reach IS NOT NULL AND q.x_min >= q.reach) THEN
    RETURN 'rate_row_header_unaligned';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('k', g.k, 'label', g.label, 'x_min', g.x_min, 'x_max', g.x_max,
           'role', extraction_authority_private.a2_table_column_role_v1(g.label)) ORDER BY g.k)
    INTO v_cols
    FROM (SELECT (e->>'k')::integer AS k,
            string_agg(e->>'text', ' ' ORDER BY (e->>'yc')::numeric DESC, (e->>'x_min')::numeric) AS label,
            min((e->>'x_min')::numeric) AS x_min, max((e->>'x_max')::numeric) AS x_max
          FROM jsonb_array_elements(v_header) e GROUP BY 1) g;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_cols) WITH ORDINALITY c(value, n)
       WHERE c.value->>'label' IS DISTINCT FROM v_model->'columns'->(c.n - 1)::integer->>'label') THEN
    RETURN 'rate_row_header_mismatch';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_cols) a JOIN jsonb_array_elements(v_cols) b
       ON (b->>'k')::integer = (a->>'k')::integer + 1 WHERE (a->>'x_max')::numeric > (b->>'x_min')::numeric) THEN
    RETURN 'rate_row_header_unaligned';
  END IF;

  -- Roles (table_column_roles@1): never the caller's.
  SELECT count(*) FILTER (WHERE c->>'role' = 'unknown') INTO v_bad FROM jsonb_array_elements(v_cols) c;
  IF v_bad > 0
     OR (SELECT count(*) FROM jsonb_array_elements(v_cols) c WHERE c->>'role' = 'description') <> 1
     OR (SELECT count(*) FROM jsonb_array_elements(v_cols) c WHERE c->>'role' = 'unit_rate') <> 1
     OR (SELECT count(*) FROM jsonb_array_elements(v_cols) c WHERE c->>'role' = 'unit') > 1
     OR (SELECT count(*) FROM jsonb_array_elements(v_cols) c WHERE c->>'role' = 'origin_destination') > 1 THEN
    RETURN 'rate_row_column_roles_unverified';
  END IF;
  SELECT (c->>'k')::integer INTO v_desc FROM jsonb_array_elements(v_cols) c WHERE c->>'role' = 'description';
  SELECT (c->>'k')::integer INTO v_rate FROM jsonb_array_elements(v_cols) c WHERE c->>'role' = 'unit_rate';
  SELECT (c->>'k')::integer INTO v_unit FROM jsonb_array_elements(v_cols) c WHERE c->>'role' = 'unit';
  SELECT (c->>'k')::integer INTO v_od FROM jsonb_array_elements(v_cols) c WHERE c->>'role' = 'origin_destination';
  v_basis := extraction_authority_private.a2_table_unit_basis_v1(v_cols->v_rate->>'label');
  v_basis_kind := CASE WHEN v_unit IS NOT NULL THEN 'unit_column' ELSE 'rate_header' END;
  IF v_basis = 'ambiguous' OR (v_unit IS NOT NULL) = (v_basis IS NOT NULL)
     OR p_fact->>'unit_basis' IS DISTINCT FROM v_basis_kind THEN
    RETURN 'rate_row_unit_basis_unverified';
  END IF;

  -- The table's row inventory: every cell cites its observations; each row
  -- names its anchor (first-line) observations among its own.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_table->'rows') r(value)
       WHERE jsonb_typeof(r.value->'cells') IS DISTINCT FROM 'array' OR jsonb_array_length(r.value->'cells') = 0
          OR jsonb_typeof(r.value->'anchor_observation_ids') IS DISTINCT FROM 'array'
          OR jsonb_array_length(r.value->'anchor_observation_ids') = 0
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(r.value->'cells') cl(value)
               WHERE jsonb_typeof(cl.value->'source_observation_ids') IS DISTINCT FROM 'array'
                  OR jsonb_array_length(cl.value->'source_observation_ids') = 0)
          OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(r.value->'anchor_observation_ids') a(id)
               WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r.value->'cells') cl(value)
                 WHERE cl.value->'source_observation_ids' ? a.id))) THEN
    RETURN 'rate_row_observation_incomplete';
  END IF;
  SELECT jsonb_agg(o.obs || jsonb_build_object('r', o.r, 'anchor', o.anchor)), count(*) FILTER (WHERE o.obs IS NULL)
    INTO v_body, v_bad
    FROM (SELECT (r.n - 1)::integer AS r, (r.value->'anchor_observation_ids') ? i.id AS anchor,
            extraction_authority_private.a2_table_obs(p_snapshot, i.id, v_page, p_artifact, p_document) AS obs
          FROM jsonb_array_elements(v_table->'rows') WITH ORDINALITY r(value, n)
          CROSS JOIN LATERAL jsonb_array_elements(r.value->'cells') cl(value)
          CROSS JOIN LATERAL jsonb_array_elements_text(cl.value->'source_observation_ids') i(id)) o;
  IF v_bad > 0 OR (SELECT count(DISTINCT e->>'id') <> count(*) FROM jsonb_array_elements(v_body) e) THEN
    RETURN 'rate_row_observation_incomplete';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('r', a.r, 'y', a.y) ORDER BY a.r) INTO v_anchors
    FROM (SELECT (e->>'r')::integer AS r, avg((e->>'yc')::numeric) AS y
          FROM jsonb_array_elements(v_body) e WHERE (e->>'anchor')::boolean GROUP BY 1) a;
  IF v_anchors IS NULL OR jsonb_array_length(v_anchors) <> jsonb_array_length(v_table->'rows') THEN
    RETURN 'rate_row_observation_incomplete';
  END IF;
  SELECT max((a->>'y')::numeric), min((a->>'y')::numeric) INTO v_top, v_bottom FROM jsonb_array_elements(v_anchors) a;
  -- The header sits directly above the first row, never left of the data.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_header) e
       WHERE (e->>'yc')::numeric <= v_top OR (e->>'yc')::numeric - v_top > 72
          OR (e->>'x_min')::numeric < (SELECT min((b->>'x_min')::numeric) FROM jsonb_array_elements(v_body) b)) THEN
    RETURN 'rate_row_header_unaligned';
  END IF;

  -- Association: nearest anchor by a 1.5x margin; beyond the outermost
  -- anchors, that row.
  SELECT jsonb_agg(jsonb_build_object('id', q.id, 'r', CASE
           WHEN q.n_rows = 1 OR q.yc >= v_top OR q.yc <= v_bottom
             OR (q.d2 > 0 AND q.d1 * 1.5 <= q.d2) THEN q.r1 ELSE -1 END,
           'r1', q.r1, 'r2', q.r2, 'yc', q.yc, 'anchor', q.anchor))
    INTO v_assign
    FROM (SELECT e->>'id' AS id, (e->>'yc')::numeric AS yc, (e->>'anchor')::boolean AS anchor,
            jsonb_array_length(v_anchors) AS n_rows,
            (SELECT (a->>'r')::integer FROM jsonb_array_elements(v_anchors) a
              ORDER BY abs((e->>'yc')::numeric - (a->>'y')::numeric), (a->>'r')::integer LIMIT 1) AS r1,
            (SELECT abs((e->>'yc')::numeric - (a->>'y')::numeric) FROM jsonb_array_elements(v_anchors) a
              ORDER BY abs((e->>'yc')::numeric - (a->>'y')::numeric), (a->>'r')::integer LIMIT 1) AS d1,
            (SELECT (a->>'r')::integer FROM jsonb_array_elements(v_anchors) a
              ORDER BY abs((e->>'yc')::numeric - (a->>'y')::numeric), (a->>'r')::integer OFFSET 1 LIMIT 1) AS r2,
            (SELECT abs((e->>'yc')::numeric - (a->>'y')::numeric) FROM jsonb_array_elements(v_anchors) a
              ORDER BY abs((e->>'yc')::numeric - (a->>'y')::numeric), (a->>'r')::integer OFFSET 1 LIMIT 1) AS d2
          FROM jsonb_array_elements(v_body) e) q;
  SELECT coalesce(array_agg(DISTINCT x), '{}') INTO v_ambiguous FROM (
    SELECT (s->>'r1')::integer AS x FROM jsonb_array_elements(v_assign) s WHERE (s->>'r')::integer = -1
    UNION ALL
    SELECT (s->>'r2')::integer FROM jsonb_array_elements(v_assign) s WHERE (s->>'r')::integer = -1
    UNION ALL
    -- Observations between two consecutive anchors go to one of them.
    SELECT unnest(ARRAY[p.upper_r, p.lower_r]) FROM (
      SELECT o.r AS upper_r, o.y AS upper_y,
             lead(o.r) OVER (ORDER BY o.y DESC, o.r) AS lower_r,
             lead(o.y) OVER (ORDER BY o.y DESC, o.r) AS lower_y
      FROM (SELECT (a->>'r')::integer AS r, (a->>'y')::numeric AS y FROM jsonb_array_elements(v_anchors) a) o) p
    WHERE p.lower_r IS NOT NULL AND (SELECT count(DISTINCT (s->>'r')::integer) > 1 OR bool_or((s->>'r')::integer = -1)
      FROM jsonb_array_elements(v_assign) s
      WHERE NOT (s->>'anchor')::boolean AND (s->>'yc')::numeric < p.upper_y AND (s->>'yc')::numeric > p.lower_y)
  ) z;
  IF v_ri = ANY (v_ambiguous) THEN RETURN 'rate_row_association_ambiguous'; END IF;

  -- Alignment: each of this row's observations fits exactly one column band.
  SELECT jsonb_agg(m.e || jsonb_build_object('k', m.k, 'fits', m.fits)) INTO v_mine
    FROM (SELECT b.e,
            (SELECT min((c->>'k')::integer) FROM jsonb_array_elements(v_cols) c
              WHERE ((c->>'k')::integer = 0 OR (b.e->>'x_min')::numeric > (v_cols->((c->>'k')::integer - 1)->>'x_max')::numeric)
                AND ((c->>'k')::integer = v_ncol - 1 OR (b.e->>'x_max')::numeric < (v_cols->((c->>'k')::integer + 1)->>'x_min')::numeric)) AS k,
            (SELECT count(*) FROM jsonb_array_elements(v_cols) c
              WHERE ((c->>'k')::integer = 0 OR (b.e->>'x_min')::numeric > (v_cols->((c->>'k')::integer - 1)->>'x_max')::numeric)
                AND ((c->>'k')::integer = v_ncol - 1 OR (b.e->>'x_max')::numeric < (v_cols->((c->>'k')::integer + 1)->>'x_min')::numeric)) AS fits
          FROM jsonb_array_elements(v_body) b(e)
          WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(v_assign) s
            WHERE s->>'id' = b.e->>'id' AND (s->>'r')::integer = v_ri)) m;
  IF v_mine IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_mine) m WHERE (m->>'fits')::integer <> 1) THEN
    RETURN 'rate_row_cell_unaligned';
  END IF;
  SELECT jsonb_object_agg(g.k::text, jsonb_build_object('text', g.text, 'ids', g.ids)) INTO v_cells
    FROM (SELECT (m->>'k')::integer AS k,
            string_agg(m->>'text', ' ' ORDER BY (m->>'yc')::numeric DESC, (m->>'x_min')::numeric) AS text,
            jsonb_agg(m->'id' ORDER BY (m->>'yc')::numeric DESC, (m->>'x_min')::numeric) AS ids
          FROM jsonb_array_elements(v_mine) m GROUP BY 1) g;

  -- The fact's cells are exactly the recomputed role cells.
  SELECT coalesce(jsonb_agg(jsonb_build_object('role', x.role, 'column_index', x.k,
           'raw_text', v_cells->(x.k::text)->'text', 'observation_ids', v_cells->(x.k::text)->'ids') ORDER BY x.ord), '[]'::jsonb)
    INTO v_expected
    FROM (VALUES (1, 'description', v_desc), (2, 'rate', v_rate), (3, 'unit', v_unit), (4, 'origin_destination', v_od)) x(ord, role, k)
    WHERE x.k IS NOT NULL AND v_cells ? x.k::text;
  IF NOT (v_cells ? v_desc::text) OR NOT (v_cells ? v_rate::text) OR (v_unit IS NOT NULL AND NOT (v_cells ? v_unit::text))
     OR p_fact->'cells' IS DISTINCT FROM v_expected THEN
    RETURN 'rate_row_cells_invalid';
  END IF;

  -- Derived values (clean_text@1).
  v_description := extraction_authority_private.a2_clean_text_v1(v_cells->(v_desc::text)->>'text');
  v_unit_text := CASE WHEN v_unit IS NOT NULL
    THEN extraction_authority_private.a2_clean_text_v1(v_cells->(v_unit::text)->>'text') ELSE v_basis END;
  v_od_text := CASE WHEN v_od IS NOT NULL
    THEN extraction_authority_private.a2_clean_text_v1(v_cells->(v_od::text)->>'text') END;
  IF v_description IS NULL OR v_unit_text IS NULL OR v_unit_text !~ '[A-Za-z]'
     OR p_fact->>'description' IS DISTINCT FROM v_description
     OR p_fact->>'unit' IS DISTINCT FROM v_unit_text
     OR p_fact->>'origin_destination' IS DISTINCT FROM v_od_text THEN
    RETURN 'rate_row_text_mismatch';
  END IF;
  -- Rate: one native amount token in the unit-rate column.
  IF p_fact->>'rate_status' IS DISTINCT FROM 'read' THEN RETURN 'rate_review_required'; END IF;
  v_rate_text := v_cells->(v_rate::text)->>'text';
  IF jsonb_array_length(v_cells->(v_rate::text)->'ids') <> 1
     OR v_rate_text !~ '^\$?[[:space:]]*[0-9,]+(\.[0-9]{1,2})?$'
     OR (position('$' in v_rate_text) = 0 AND position('$' in v_cols->v_rate->>'label') = 0)
     OR p_fact->>'rate_text' IS DISTINCT FROM v_rate_text
     OR jsonb_typeof(p_fact->'rate') IS DISTINCT FROM 'number'
     OR extraction_authority_private.a2_parse_number_v1(extraction_authority_private.a2_clean_text_v1(v_rate_text))
          IS DISTINCT FROM (p_fact->>'rate')::numeric THEN
    RETURN 'rate_row_rate_mismatch';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION extraction_authority_private.a2_table_header_norm_v1(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_table_column_role_v1(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_table_unit_basis_v1(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_table_obs(jsonb, text, integer, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_table_rate_row_reason(jsonb, jsonb, jsonb, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

RESET lock_timeout;
