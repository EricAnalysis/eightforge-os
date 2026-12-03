-- Gate 3 completion: evidence-qualified canonical contract rate rows
-- (docs/audits/gate3-completion-2026-11-16/ADR-RATE-ROWS.md, slices 1-3).
--
-- Rate rows are a second A2 owner ('contract_rate_rows') of the same A1
-- publication, with their own completeness: the same publications, mode gate,
-- Processing Hold fences, claim-binding trigger and reader pattern as facts,
-- not a separate serving system. A row is verified only when every served
-- value closes over the publication's own content-hashed layout observations.
-- Row selection stays the extractor's rule; nothing here re-derives it beyond
-- the inventory (rows with description and rate cells on resolved pages).
SET lock_timeout = '10s';

-- SQL mirror of readAuthoredAmount (lib/contracts/rateAuthority.ts). Compared
-- only with the extractor's value: a divergence withholds, never verifies.
CREATE FUNCTION extraction_authority_private.a2_read_authored_amount(p text) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE v_tokens text[];
BEGIN
  IF p IS NULL THEN RETURN NULL; END IF;
  SELECT array_agg(t) INTO v_tokens FROM regexp_split_to_table(p, '[[:space:]]+') AS t WHERE t ~ '[0-9]';
  IF coalesce(array_length(v_tokens, 1), 0) <> 1
     OR v_tokens[1] !~ '^-?[$£€¥]?(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]{2,4})?$' THEN
    RETURN NULL;
  END IF;
  RETURN regexp_replace(v_tokens[1], '[^0-9.-]', '', 'g')::numeric;
END;
$$;

-- The reconstruction's own cell text rule: each observation's trimmed text,
-- empty ones dropped, joined with single spaces, in reference order. Null
-- unless every id names exactly one observation of this page in a layer bound
-- to this document and artifact (and, when p_native, captured natively).
CREATE FUNCTION extraction_authority_private.a2_observation_text(
  p_snapshot jsonb, p_ids jsonb, p_page integer, p_artifact uuid, p_document uuid, p_native boolean
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_layer jsonb := p_snapshot #> '{extraction,content_layers_v1,pdf,layout_observations_v1}';
  v_id text;
  v_obs jsonb;
  v_count integer;
  v_parts text[] := '{}';
BEGIN
  IF jsonb_typeof(p_ids) IS DISTINCT FROM 'array' OR jsonb_array_length(p_ids) = 0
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

-- Observation ids referenced by a reconstruction cell (or structured amount).
CREATE FUNCTION extraction_authority_private.a2_ref_ids(p_refs jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(array_agg(r.value->>'observation_id') FILTER (WHERE r.value ? 'observation_id'), '{}')
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_refs) = 'array' THEN p_refs ELSE '[]'::jsonb END) r(value)
$$;

-- Rate-row inventory: every reconstruction row on a resolved page that has an
-- authored description cell and an authored rate cell.
CREATE FUNCTION extraction_authority_private.a2_rate_row_expected_paths(p_snapshot jsonb)
RETURNS TABLE(path jsonb) LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_build_array('extraction','content_layers_v1','pdf','priced_schedule_reconstruction_v1',
           'pages', (pg.n - 1)::text, 'rows', (rw.n - 1)::text)
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_snapshot #> '{extraction,content_layers_v1,pdf,priced_schedule_reconstruction_v1,pages}') = 'array'
         THEN p_snapshot #> '{extraction,content_layers_v1,pdf,priced_schedule_reconstruction_v1,pages}' ELSE '[]'::jsonb END)
       WITH ORDINALITY pg(value, n)
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(pg.value->'rows') = 'array'
         THEN pg.value->'rows' ELSE '[]'::jsonb END) WITH ORDINALITY rw(value, n)
  WHERE pg.value->>'semantic_status' IS DISTINCT FROM 'unresolved'
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(rw.value->'cells') c(value) WHERE c.value->>'role' = 'description')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(rw.value->'cells') c(value) WHERE c.value->>'role' = 'rate')
$$;

-- Null when the candidate row closes over the publication's observations;
-- otherwise the withholding reason.
CREATE FUNCTION extraction_authority_private.a2_rate_row_reason(
  p_snapshot jsonb, p_path jsonb, p_fact jsonb, p_artifact uuid, p_document uuid
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_path text[];
  v_row jsonb;
  v_page_obj jsonb;
  v_page integer;
  v_cell jsonb;
  v_src jsonb;
  v_text text;
  v_role text;
  v_rate_ids jsonb;
  v_allowed text[];
BEGIN
  IF p_fact->>'status' IS DISTINCT FROM 'priced' THEN
    RETURN coalesce(nullif(p_fact->>'withholding_reason', ''), 'rate_row_not_priced');
  END IF;
  IF jsonb_typeof(p_path) IS DISTINCT FROM 'array' OR jsonb_array_length(p_path) <> 8 THEN RETURN 'rate_row_path_invalid'; END IF;
  SELECT array_agg(x.value ORDER BY x.n) INTO v_path FROM jsonb_array_elements_text(p_path) WITH ORDINALITY x(value, n);
  IF v_path[1:5] IS DISTINCT FROM ARRAY['extraction','content_layers_v1','pdf','priced_schedule_reconstruction_v1','pages']
     OR v_path[7] IS DISTINCT FROM 'rows' THEN
    RETURN 'rate_row_path_invalid';
  END IF;
  v_row := p_snapshot #> v_path;
  v_page_obj := p_snapshot #> v_path[1:6];
  IF jsonb_typeof(v_row) IS DISTINCT FROM 'object' OR v_page_obj->>'semantic_status' = 'unresolved'
     OR (v_page_obj->>'physical_page_number') !~ '^[1-9][0-9]*$' THEN
    RETURN 'rate_row_structure_missing';
  END IF;
  v_page := (v_page_obj->>'physical_page_number')::integer;
  IF (p_fact->>'page') IS DISTINCT FROM v_page::text
     OR p_fact->>'row_id' IS DISTINCT FROM 'page_priced_schedule:p' || v_page || ':r' || (v_row->>'row_index') THEN
    RETURN 'rate_row_identity_mismatch';
  END IF;
  -- Every served cell: text rebuilt from its observations, observations a
  -- subset of the reconstruction cell of the same role.
  IF jsonb_typeof(p_fact->'cells') IS DISTINCT FROM 'array'
     OR (SELECT count(*) FROM jsonb_array_elements(p_fact->'cells') c(value))
        <> (SELECT count(DISTINCT c.value->>'role') FROM jsonb_array_elements(p_fact->'cells') c(value)) THEN
    RETURN 'rate_row_cells_invalid';
  END IF;
  FOR v_cell IN SELECT value FROM jsonb_array_elements(p_fact->'cells') LOOP
    v_role := v_cell->>'role';
    SELECT c.value INTO v_src FROM jsonb_array_elements(v_row->'cells') c(value) WHERE c.value->>'role' = v_role LIMIT 1;
    v_allowed := extraction_authority_private.a2_ref_ids(v_src->'source_refs');
    v_text := extraction_authority_private.a2_observation_text(p_snapshot, v_cell->'observation_ids', v_page, p_artifact, p_document, false);
    IF v_src IS NULL OR v_text IS NULL OR v_text IS DISTINCT FROM v_cell->>'raw_text'
       OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_cell->'observation_ids') x(value) WHERE NOT (x.value = ANY (v_allowed))) THEN
      RETURN 'rate_row_observation_mismatch';
    END IF;
  END LOOP;
  -- Served text fields are exactly their cells' text.
  IF p_fact->>'description' IS DISTINCT FROM (SELECT c.value->>'raw_text' FROM jsonb_array_elements(p_fact->'cells') c(value) WHERE c.value->>'role' = 'description')
     OR p_fact->>'description' IS NULL
     OR p_fact->>'unit' IS DISTINCT FROM (SELECT c.value->>'raw_text' FROM jsonb_array_elements(p_fact->'cells') c(value) WHERE c.value->>'role' = 'unit')
     OR p_fact->>'origin_destination' IS DISTINCT FROM (SELECT c.value->>'raw_text' FROM jsonb_array_elements(p_fact->'cells') c(value) WHERE c.value->>'role' = 'origin_destination') THEN
    RETURN 'rate_row_text_mismatch';
  END IF;
  -- Category: the row's own category column cell, located on the same page.
  IF p_fact->'category_cell' IS NOT NULL AND p_fact->'category_cell' <> 'null'::jsonb THEN
    v_allowed := (SELECT coalesce(array_agg(i), '{}') FROM jsonb_array_elements(coalesce(v_row->'unresolved_role_cells', '[]'::jsonb)) u(value),
      LATERAL unnest(extraction_authority_private.a2_ref_ids(u.value->'source_refs')) i);
    v_text := extraction_authority_private.a2_observation_text(p_snapshot, p_fact #> '{category_cell,observation_ids}', v_page, p_artifact, p_document, false);
    IF v_text IS NULL OR v_text IS DISTINCT FROM p_fact #>> '{category_cell,raw_text}'
       OR p_fact->>'category' IS DISTINCT FROM v_text
       OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_fact #> '{category_cell,observation_ids}') x(value) WHERE NOT (x.value = ANY (v_allowed))) THEN
      RETURN 'rate_row_category_mismatch';
    END IF;
  ELSIF p_fact->>'category' IS NOT NULL THEN
    RETURN 'rate_row_category_mismatch';
  END IF;
  -- Rate: read natively (never a scan) from the rate cell's own observations.
  IF p_fact->>'rate_status' IS DISTINCT FROM 'read' THEN RETURN 'rate_review_required'; END IF;
  SELECT c.value INTO v_src FROM jsonb_array_elements(v_row->'cells') c(value) WHERE c.value->>'role' = 'rate' LIMIT 1;
  v_allowed := extraction_authority_private.a2_ref_ids(v_src->'source_refs')
    || coalesce(ARRAY[v_src #>> '{structured_rate,amount_source_ref,observation_id}'], '{}');
  v_rate_ids := p_fact->'rate_observation_ids';
  v_text := extraction_authority_private.a2_observation_text(p_snapshot, v_rate_ids, v_page, p_artifact, p_document, true);
  IF v_text IS NULL OR v_text IS DISTINCT FROM p_fact->>'rate_text'
     OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_rate_ids) x(value) WHERE NOT (x.value = ANY (v_allowed)))
     OR extraction_authority_private.a2_read_authored_amount(v_text) IS NULL
     OR jsonb_typeof(p_fact->'rate') IS DISTINCT FROM 'number'
     OR extraction_authority_private.a2_read_authored_amount(v_text) <> (p_fact->>'rate')::numeric THEN
    RETURN 'rate_row_rate_mismatch';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_read_authored_amount(text),
  extraction_authority_private.a2_observation_text(jsonb,jsonb,integer,uuid,uuid,boolean),
  extraction_authority_private.a2_ref_ids(jsonb),
  extraction_authority_private.a2_rate_row_expected_paths(jsonb),
  extraction_authority_private.a2_rate_row_reason(jsonb,jsonb,jsonb,uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- The authoritative-mode requirement covers the new owner too.
DROP TRIGGER a2_generation_requires_authoritative_mode ON public.source_output_generations;
CREATE TRIGGER a2_generation_requires_authoritative_mode
  BEFORE INSERT ON public.source_output_generations
  FOR EACH ROW WHEN (NEW.owner IN ('normalization', 'contract_rate_rows'))
  EXECUTE FUNCTION extraction_authority_private.require_authoritative_write();

-- Claim-binding trigger (20261116130000) with the rate-row owner branch.
CREATE OR REPLACE FUNCTION extraction_authority_private.validate_a2_claim_candidate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_publication public.document_extraction_publications%ROWTYPE;
  v_path text[];
  v_key text;
  v_source text;
  v_confidence numeric;
  v_type text;
  v_value_key text;
  v_value jsonb;
  v_source_json jsonb;
  v_source_text text;
  v_evidence jsonb;
  v_evidence_count integer;
  v_evidence_rows jsonb;
  v_owner text;
  v_snapshot jsonb;
  v_doc uuid;
  v_artifact uuid;
BEGIN
  SELECT g.owner INTO v_owner FROM public.source_output_generations g
    WHERE g.id = NEW.generation_id;
  IF v_owner = 'contract_rate_rows' THEN
    -- Contract rate rows (ADR-RATE-ROWS): bound to the current A1 publication
    -- exactly like normalization; a verified row must close over the
    -- publication's own content-hashed layout observations.
    SELECT p.* INTO v_publication
    FROM public.source_output_generations g
    JOIN public.document_extraction_publications p ON p.id = g.publication_id
    JOIN public.document_extraction_authority a ON a.current_publication_id = p.id
    WHERE g.id = NEW.generation_id AND g.owner = 'contract_rate_rows'
      AND g.organization_id = p.organization_id AND g.document_id = p.document_id
      AND a.document_id = p.document_id AND a.organization_id = p.organization_id
      AND a.authority_version = p.authority_version
      AND a.preferred_extraction_id = p.preferred_extraction_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A2 rate-row candidate has no current source-bound publication' USING ERRCODE = '55000';
    END IF;
    IF NEW.evidence_verdict = 'verified' AND extraction_authority_private.a2_rate_row_reason(
         v_publication.preferred_payload_snapshot, NEW.source_path, NEW.fact,
         v_publication.source_artifact_id, v_publication.document_id) IS NOT NULL THEN
      RAISE EXCEPTION 'A2 verified rate row does not close over its observations' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;
  IF v_owner = 'normalization_shadow' THEN
    -- Shadow diagnostics bind to the exact payload the shadow writer stored,
    -- never to an A1 publication (none exists while shadow-only).
    SELECT s.data, s.document_id, s.source_artifact_id INTO v_snapshot, v_doc, v_artifact
    FROM public.document_extraction_shadow_writes s
    JOIN public.source_output_generations g ON g.id = s.generation_id
      AND g.organization_id = s.organization_id AND g.document_id = s.document_id
      AND g.source_extraction_id = s.extraction_id
    WHERE s.generation_id = NEW.generation_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A2 shadow candidate has no shadow source' USING ERRCODE = '55000';
    END IF;
  ELSE
    SELECT p.* INTO v_publication
    FROM public.source_output_generations g
    JOIN public.document_extraction_publications p ON p.id = g.publication_id
    JOIN public.document_extraction_authority a ON a.current_publication_id = p.id
    WHERE g.id = NEW.generation_id AND g.owner = 'normalization'
      AND g.organization_id = p.organization_id AND g.document_id = p.document_id
      AND a.document_id = p.document_id AND a.organization_id = p.organization_id
      AND a.authority_version = p.authority_version
      AND a.preferred_extraction_id = p.preferred_extraction_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A2 candidate has no current source-bound publication' USING ERRCODE = '55000';
    END IF;
    v_snapshot := v_publication.preferred_payload_snapshot;
    v_doc := v_publication.document_id;
    v_artifact := v_publication.source_artifact_id;
  END IF;
  IF jsonb_typeof(NEW.source_path) IS DISTINCT FROM 'array'
     OR jsonb_array_length(NEW.source_path) NOT IN (2, 3, 4)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.source_path) x
       WHERE jsonb_typeof(x.value) IS DISTINCT FROM 'string') THEN
    RAISE EXCEPTION 'invalid A2 source path' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(x.value ORDER BY x.ordinality) INTO v_path
  FROM jsonb_array_elements_text(NEW.source_path) WITH ORDINALITY x(value, ordinality);

  IF v_path[1:2] = ARRAY['fields','typed_fields'] AND array_length(v_path, 1) = 3 THEN
    v_key := v_path[3]; v_source := 'heuristic_extraction'; v_confidence := 0.7;
  ELSIF v_path[1:2] = ARRAY['extraction','evidence_v1']
    AND v_path[3] IN ('structured_fields','section_signals') AND array_length(v_path, 1) = 4 THEN
    v_key := v_path[4]; v_source := 'evidence_v1'; v_confidence := 0.85;
  ELSIF NEW.source_path IN ('["fields","detected_document_type"]'::jsonb,
                           '["extraction","detected_document_type"]'::jsonb) THEN
    v_key := 'document_type'; v_source := 'heuristic_extraction'; v_confidence := 0.8;
  ELSIF NEW.source_path = '["fields","rate_mentions"]'::jsonb THEN
    v_key := 'has_rate_mentions'; v_source := 'heuristic_extraction'; v_confidence := NULL;
  ELSIF NEW.source_path = '["fields","compliance_mentions"]'::jsonb THEN
    v_key := 'has_compliance_mentions'; v_source := 'heuristic_extraction'; v_confidence := NULL;
  ELSE
    RAISE EXCEPTION 'unsupported A2 source path' USING ERRCODE = '55000';
  END IF;

  IF nullif(NEW.fact->'confidence', 'null'::jsonb) IS NOT NULL
     AND jsonb_typeof(NEW.fact->'confidence') IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'invalid A2 confidence shape' USING ERRCODE = '22023';
  END IF;
  IF NEW.fact->'confidence' IS NOT NULL
     AND jsonb_typeof(NEW.fact->'confidence') NOT IN ('number', 'null') THEN
    RAISE EXCEPTION 'invalid A2 confidence shape' USING ERRCODE = '22023';
  END IF;
  IF nullif(v_key, '') IS NULL OR NEW.fact->>'field_key' IS DISTINCT FROM v_key
     OR NEW.fact->>'source' IS DISTINCT FROM v_source
     OR (NEW.fact->>'confidence')::numeric IS DISTINCT FROM v_confidence
     OR nullif(NEW.fact->'data', 'null'::jsonb) IS NOT NULL
     OR nullif(NEW.fact->'created_by', 'null'::jsonb) IS NOT NULL
     OR NEW.fact ?| ARRAY['status','document_id','organization_id','source_generation_id'] THEN
    RAISE EXCEPTION 'A2 fact identity or metadata differs from source path' USING ERRCODE = '55000';
  END IF;
  v_type := NEW.fact->>'field_type';
  v_value_key := CASE v_type
    WHEN 'text' THEN 'field_value_text'
    WHEN 'number' THEN 'field_value_number'
    WHEN 'date' THEN 'field_value_date'
    WHEN 'boolean' THEN 'field_value_boolean'
    ELSE NULL END;
  IF v_value_key IS NULL THEN
    RAISE EXCEPTION 'invalid A2 typed value' USING ERRCODE = '22023';
  END IF;
  v_value := nullif(NEW.fact->v_value_key, 'null'::jsonb);
  IF v_value IS NULL OR jsonb_typeof(v_value) IS DISTINCT FROM (CASE v_type
      WHEN 'number' THEN 'number' WHEN 'boolean' THEN 'boolean' ELSE 'string' END)
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['field_value_text','field_value_number',
                    'field_value_date','field_value_boolean']) k
       WHERE k <> v_value_key AND nullif(NEW.fact->k, 'null'::jsonb) IS NOT NULL) THEN
    RAISE EXCEPTION 'A2 fact has conflicting typed value columns' USING ERRCODE = '55000';
  END IF;

  -- Unsupported candidates remain diagnostic. Only verified candidates can
  -- become active facts; verify their source value and observation again here.
  IF NEW.evidence_verdict = 'verified' AND (v_path[1:2] = ARRAY['extraction','evidence_v1']
      OR (v_path[1:2] = ARRAY['fields','typed_fields'] AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(CASE
          WHEN jsonb_typeof(v_snapshot #> '{extraction,evidence_v1,claim_spans}') = 'array'
          THEN v_snapshot #> '{extraction,evidence_v1,claim_spans}' ELSE '[]'::jsonb END) AS s(value)
        WHERE s.value->>'id' = NEW.evidence_ref))) THEN
    -- Located-span claim proof, replayed against the bound snapshot.
    IF NOT extraction_authority_private.a2_claim_span_proves(v_snapshot, NEW.source_path, NEW.evidence_ref, NEW.fact) THEN
      RAISE EXCEPTION 'A2 verified claim span does not prove the candidate' USING ERRCODE = '55000';
    END IF;
  ELSIF NEW.evidence_verdict = 'verified' THEN
    IF v_path[1:2] IS DISTINCT FROM ARRAY['fields','typed_fields'] THEN
      RAISE EXCEPTION 'A2 verified observation is not bound to a typed field' USING ERRCODE = '55000';
    END IF;
    v_source_json := v_snapshot #> v_path;
    v_source_text := v_snapshot #>> v_path;
    IF v_source_json IS NULL OR v_source_json = 'null'::jsonb
       OR v_source_text IS DISTINCT FROM NEW.fact->>v_value_key THEN
      RAISE EXCEPTION 'A2 typed value differs from published source' USING ERRCODE = '55000';
    END IF;
    -- The existing normalizer treats JSON numbers and booleans as their own
    -- types. For strings, only unambiguous text, decimal, and exact ISO
    -- calendar-date forms are admitted; other coercions stay outside the
    -- qualified evidence family (P-3, P-4).
    IF (v_type = 'boolean' AND jsonb_typeof(v_source_json) <> 'boolean')
       OR (v_type = 'number' AND jsonb_typeof(v_source_json) NOT IN ('number','string'))
       OR (v_type = 'text' AND jsonb_typeof(v_source_json) <> 'string')
       OR (v_type = 'date' AND (jsonb_typeof(v_source_json) <> 'string'
         OR NOT extraction_authority_private.a2_is_iso_calendar_date(v_source_text))) THEN
      RAISE EXCEPTION 'A2 typed value is not supported by source shape' USING ERRCODE = '55000';
    END IF;
    IF (v_type = 'number' AND jsonb_typeof(v_source_json) = 'string'
          AND v_source_text !~ '^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?$')
       OR (v_type = 'text' AND (v_source_text ~ '^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?$'
          OR extraction_authority_private.a2_is_iso_calendar_date(v_source_text))) THEN
      RAISE EXCEPTION 'A2 field type differs from source normalization' USING ERRCODE = '55000';
    END IF;
    v_evidence_rows := v_snapshot #> '{extraction,content_layers_v1,pdf,evidence}';
    IF jsonb_typeof(v_evidence_rows) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'A2 form observation missing' USING ERRCODE = '55000';
    END IF;
    SELECT count(*), (jsonb_agg(e.value)->0) INTO v_evidence_count, v_evidence
      FROM jsonb_array_elements(v_evidence_rows) e(value)
      WHERE e.value->>'id' = NEW.evidence_ref;
    IF v_evidence_count <> 1 OR v_evidence->>'kind' IS DISTINCT FROM 'form_field'
       OR v_evidence->>'source_document_id' IS DISTINCT FROM v_doc::text
       OR v_evidence->>'source_artifact_id' IS DISTINCT FROM v_artifact::text
       OR v_evidence->>'weak' IS DISTINCT FROM 'false'
       OR (v_evidence #>> '{location,page}') !~ '^[1-9][0-9]*$'
       OR lower(regexp_replace(v_evidence #>> '{location,label}', '[^a-zA-Z0-9]+', '_', 'g'))
          IS DISTINCT FROM lower(v_key)
       OR v_evidence->>'value' IS DISTINCT FROM NEW.fact->>v_value_key THEN
      RAISE EXCEPTION 'A2 verified observation does not match source claim' USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.validate_a2_claim_candidate()
  FROM PUBLIC, anon, authenticated, service_role;

-- Promotion. Evidence problems never raise: an inventory mismatch is a
-- 'failed' generation; unproven rows are 'unsupported' with their reason.
CREATE FUNCTION public.promote_contract_rate_rows(
  p_organization_id uuid, p_document_id uuid, p_publication_id uuid,
  p_request_key text, p_candidates jsonb
) RETURNS TABLE(generation_id uuid, inserted boolean, authority_version bigint, generation_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_publication public.document_extraction_publications%ROWTYPE;
  v_replay public.source_output_generations%ROWTYPE;
  v_digest text;
  v_generation uuid;
  v_expected integer;
  v_eligible integer := 0;
  v_item jsonb;
  v_reason text;
  v_ordinal integer := 0;
  v_status text;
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
  -- Inventory: the candidate paths must be exactly the expected rows.
  SELECT count(*) INTO v_expected FROM extraction_authority_private.a2_rate_row_expected_paths(v_publication.preferred_payload_snapshot);
  IF v_expected <> jsonb_array_length(p_candidates)
     OR EXISTS (SELECT 1 FROM extraction_authority_private.a2_rate_row_expected_paths(v_publication.preferred_payload_snapshot) e
       WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value) WHERE c.value->'source_path' = e.path))
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value)
       WHERE jsonb_typeof(c.value->'fact') IS DISTINCT FROM 'object' GROUP BY c.value->'source_path' HAVING count(*) > 1) THEN
    INSERT INTO public.source_output_generations(organization_id, document_id, source_family, source_identity,
      source_extraction_id, authority_version, owner, status, output_digest_sha256, request_key, request_payload,
      publication_id, candidate_count, eligible_count, candidate_digest_sha256, failure_code, failure_reason)
    VALUES (p_organization_id, p_document_id, 'blob_extraction', v_publication.preferred_extraction_id::text,
      v_publication.preferred_extraction_id, v_publication.authority_version, 'contract_rate_rows', 'failed',
      v_digest, p_request_key, p_candidates, p_publication_id, jsonb_array_length(p_candidates), 0, v_digest,
      'inventory', 'rate-row candidates differ from the reconstruction inventory')
    RETURNING id INTO v_generation;
    RETURN QUERY SELECT v_generation, true, v_publication.authority_version, 'failed'::text;
    RETURN;
  END IF;
  INSERT INTO public.source_output_generations(organization_id, document_id, source_family, source_identity,
    source_extraction_id, authority_version, owner, status, output_digest_sha256, request_key, request_payload,
    publication_id, candidate_count, eligible_count, candidate_digest_sha256)
  VALUES (p_organization_id, p_document_id, 'blob_extraction', v_publication.preferred_extraction_id::text,
    v_publication.preferred_extraction_id, v_publication.authority_version, 'contract_rate_rows',
    'pending_evidence_review', v_digest, p_request_key, p_candidates, p_publication_id, v_expected, 0, v_digest)
  RETURNING id INTO v_generation;
  FOR v_item IN SELECT c.value FROM jsonb_array_elements(p_candidates) WITH ORDINALITY c(value, n) ORDER BY c.n LOOP
    v_reason := extraction_authority_private.a2_rate_row_reason(v_publication.preferred_payload_snapshot,
      v_item->'source_path', v_item->'fact', v_publication.source_artifact_id, p_document_id);
    INSERT INTO public.source_output_generation_candidates(generation_id, candidate_ordinal, candidate_id,
      source_path, fact, evidence_ref, evidence_verdict, withholding_reason)
    VALUES (v_generation, v_ordinal,
      encode(sha256(convert_to(v_ordinal::text || ':' || (v_item->'source_path')::text || ':' || (v_item->'fact')::text, 'UTF8')), 'hex'),
      v_item->'source_path', v_item->'fact', NULL,
      CASE WHEN v_reason IS NULL THEN 'verified' ELSE 'unsupported' END, v_reason);
    IF v_reason IS NULL THEN v_eligible := v_eligible + 1; END IF;
    v_ordinal := v_ordinal + 1;
  END LOOP;
  -- Zero rows is not proof that a contract has no rates (P-A): never complete.
  v_status := CASE WHEN v_expected > 0 AND v_eligible = v_expected THEN 'complete'
    WHEN v_eligible > 0 THEN 'evidence_qualified_partial' ELSE 'pending_evidence_review' END;
  UPDATE public.source_output_generations g SET status = v_status, eligible_count = v_eligible WHERE g.id = v_generation;
  RETURN QUERY SELECT v_generation, true, v_publication.authority_version, v_status;
END;
$$;
REVOKE ALL ON FUNCTION public.promote_contract_rate_rows(uuid,uuid,uuid,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.promote_contract_rate_rows(uuid,uuid,uuid,text,jsonb) TO service_role;

-- Guarded reader, same state model as read_a2_current_document_facts: rows
-- are returned only for a complete generation of the current publication in
-- authoritative mode. Scoped (partial) rows are returned with their status
-- and per-row verdicts so a consumer can never mistake them for complete.
CREATE FUNCTION public.read_a2_current_contract_rate_rows(p_organization_id uuid, p_document_id uuid)
RETURNS TABLE(publication_status text, publication_id uuid, generation_id uuid,
  candidate_ordinal integer, evidence_verdict text, withholding_reason text, row_fact jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH owned AS (
    SELECT d.id FROM public.documents d WHERE d.id = p_document_id
      AND d.organization_id = p_organization_id AND auth.role() = 'service_role'
  ), current_a1 AS (
    SELECT a.current_publication_id AS id,
      (p.id IS NOT NULL AND a.authority_version = p.authority_version
       AND a.preferred_extraction_id = p.preferred_extraction_id) AS consistent
    FROM public.document_extraction_authority a JOIN owned d ON d.id = a.document_id
    LEFT JOIN public.document_extraction_publications p
      ON p.id = a.current_publication_id AND p.document_id = a.document_id AND p.organization_id = a.organization_id
    WHERE a.organization_id = p_organization_id
  ), current_gen AS (
    SELECT g.id, g.status FROM public.source_output_generations g
      JOIN current_a1 a ON a.id = g.publication_id AND a.consistent
      WHERE g.organization_id = p_organization_id AND g.document_id = p_document_id AND g.owner = 'contract_rate_rows'
      ORDER BY (g.status = 'complete') DESC, g.attempt_ordinal DESC LIMIT 1
  ), state AS (
    SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM owned) THEN 'not_found'
      WHEN extraction_authority_private.current_authority_mode() IS DISTINCT FROM 'authoritative' THEN 'shadow'
      WHEN NOT EXISTS (SELECT 1 FROM current_a1) THEN 'uninitialized'
      WHEN NOT coalesce((SELECT consistent FROM current_a1), false) THEN 'stale'
      WHEN EXISTS (SELECT 1 FROM current_gen) THEN (SELECT status FROM current_gen)
      ELSE 'pending' END AS status
  )
  SELECT s.status, (SELECT id FROM current_a1), (SELECT id FROM current_gen),
    c.candidate_ordinal, c.evidence_verdict, c.withholding_reason,
    CASE WHEN c.evidence_verdict = 'verified' THEN c.fact ELSE NULL END
  FROM state s
  LEFT JOIN public.source_output_generation_candidates c
    ON s.status IN ('complete', 'evidence_qualified_partial') AND c.generation_id = (SELECT id FROM current_gen);
$$;
REVOKE ALL ON FUNCTION public.read_a2_current_contract_rate_rows(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_a2_current_contract_rate_rows(uuid,uuid) TO service_role;

RESET lock_timeout;
