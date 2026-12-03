-- Gate 3: section signal authority (evidence_v1.section_signals).
--
-- Founder policies P-A (verified negatives only, with complete coverage) and
-- P-D (diagnostic unless decision-driving). Each section signal is now one of:
--
--   * DIAGNOSTIC (never an A2 candidate, stays in the blob and legacy rows):
--     - rate-structure heuristics rate_section_present, rate_section_label,
--       rate_section_pages, rate_items_detected, rate_units_detected,
--       unit_price_structure_present. These are page-scoring guesses, not
--       located claims. Rate-schedule presence is governed by the
--       contract_rate_rows authority (and served by the P-C rate reader).
--     - insurance_requirements_present, federal_clause_signals: no consumer,
--       and the rules are keyword guesses ("liability" counts as insurance).
--   * PROVEN (decision-driving keyword signals: time_and_materials_present,
--     fema_reference_present, permit_or_tdec_reference_present):
--     - true by a located span (transform 'section_signal') whose quote is one
--       of the signal's closed keywords, whole word in the page text;
--     - false by a verified negative (transform 'section_signal_absent'), only
--       with complete coverage: every physical page native_complete in
--       page_extraction_coverage_v1, its native page text present and located,
--       and no occurrence of any keyword anywhere, even inside a longer word.
--       Incomplete coverage withholds the field as
--       claim_negative_coverage_incomplete, a keyword occurrence as
--       claim_negative_contradicted; neither ever proves a negative. A true
--       signal with no single-page whole-word span is withheld by the
--       producer as claim_signal_span_unlocated.
--
-- The existing dispatcher is kept by renaming it (as 20261116134000 and
-- 20261117150000 did). a2_record_candidates is 20261117130000's definition
-- with two changes, marked below. No table, constraint or reader change.
SET lock_timeout = '10s';

CREATE OR REPLACE FUNCTION extraction_authority_private.a2_is_diagnostic_path(p_path jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p_path IN (
    '["fields","detected_document_type"]'::jsonb,
    '["extraction","detected_document_type"]'::jsonb,
    '["fields","rate_mentions"]'::jsonb,
    '["fields","compliance_mentions"]'::jsonb,
    '["fields","typed_fields","material_types"]'::jsonb,
    '["fields","typed_fields","fema_reference"]'::jsonb,
    '["fields","typed_fields","report_type"]'::jsonb,
    '["fields","typed_fields","compliance_status"]'::jsonb,
    '["extraction","evidence_v1","section_signals","rate_section_present"]'::jsonb,
    '["extraction","evidence_v1","section_signals","rate_section_label"]'::jsonb,
    '["extraction","evidence_v1","section_signals","rate_section_pages"]'::jsonb,
    '["extraction","evidence_v1","section_signals","rate_items_detected"]'::jsonb,
    '["extraction","evidence_v1","section_signals","rate_units_detected"]'::jsonb,
    '["extraction","evidence_v1","section_signals","unit_price_structure_present"]'::jsonb,
    '["extraction","evidence_v1","section_signals","insurance_requirements_present"]'::jsonb,
    '["extraction","evidence_v1","section_signals","federal_clause_signals"]'::jsonb)
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_is_diagnostic_path(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- The closed keyword alternatives of each proven signal, mirroring the
-- evidence_v1 parser (documentEvidencePipelineV1.ts) and
-- lib/extraction/claimEvidence/sectionSignalClaims.ts. NULL for any other key.
CREATE FUNCTION extraction_authority_private.a2_section_signal_keywords(p_signal text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_signal
    WHEN 'time_and_materials_present'
      THEN 'time([[:space:]]+|-)?(and|&)([[:space:]]+|-)?materials|t[[:space:]]*&[[:space:]]*m'
    WHEN 'fema_reference_present' THEN 'fema|dr-[0-9]{4}|federal emergency management'
    WHEN 'permit_or_tdec_reference_present' THEN 'tdec|permit'
  END
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_section_signal_keywords(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- P-A complete coverage for a verified negative: the PDF text layer's page
-- count N; page_extraction_coverage_v1 lists pages 1..N, each native_complete
-- and without large image coverage; evidence_v1.page_text holds pages 1..N
-- exactly once each, natively extracted ('pdf_text'), located, non-blank.
CREATE FUNCTION extraction_authority_private.a2_signal_coverage_complete(p_snapshot jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_count text := p_snapshot #>> '{extraction,content_layers_v1,pdf,text,page_count}';
  v_n integer;
  v_cov jsonb := p_snapshot #> '{extraction,content_layers_v1,pdf,page_extraction_coverage_v1,pages}';
  v_pages jsonb := p_snapshot #> '{extraction,evidence_v1,page_text}';
BEGIN
  IF v_count IS NULL OR v_count !~ '^[1-9][0-9]{0,4}$'
     OR jsonb_typeof(v_cov) IS DISTINCT FROM 'array' OR jsonb_typeof(v_pages) IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  v_n := v_count::integer;
  IF jsonb_array_length(v_cov) <> v_n OR jsonb_array_length(v_pages) <> v_n THEN RETURN false; END IF;
  IF (SELECT count(DISTINCT c.value->>'page_number') FROM jsonb_array_elements(v_cov) c(value)
       WHERE (c.value->>'page_number') ~ '^[1-9][0-9]*$' AND (c.value->>'page_number')::integer <= v_n
         AND c.value->>'final_state' = 'native_complete'
         AND NOT coalesce(c.value->'reasons' ? 'large_image_coverage', false)) <> v_n THEN
    RETURN false;
  END IF;
  RETURN (SELECT count(DISTINCT p.value->>'page_number') FROM jsonb_array_elements(v_pages) p(value)
       WHERE (p.value->>'page_number') ~ '^[1-9][0-9]*$' AND (p.value->>'page_number')::integer <= v_n
         AND p.value->>'source_method' = 'pdf_text'
         AND p.value->>'physical_page_mapping_origin' IS DISTINCT FROM 'synthetic_unlocated'
         AND jsonb_typeof(p.value->'text') = 'string' AND p.value->>'text' ~ '[[:alpha:]]{2}') = v_n;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_signal_coverage_complete(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- The one claim with this id, when it is a well-formed section-signal claim
-- for this path; NULL otherwise.
CREATE FUNCTION extraction_authority_private.a2_section_signal_claim(p_snapshot jsonb, p_path jsonb, p_ref text)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN count(*) = 1 THEN (jsonb_agg(c.value))->0 END
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,claim_spans}') = 'array'
      THEN p_snapshot #> '{extraction,evidence_v1,claim_spans}' ELSE '[]'::jsonb END) c(value)
  WHERE c.value->>'id' = p_ref AND c.value->'source_path' = p_path
    AND c.value->>'layer' = 'evidence_v1.page_text'
    AND c.value->>'transform' IN ('section_signal', 'section_signal_absent')
    AND jsonb_array_length(p_path) = 4
    AND p_path->>0 = 'extraction' AND p_path->>1 = 'evidence_v1' AND p_path->>2 = 'section_signals'
    AND extraction_authority_private.a2_section_signal_keywords(p_path->>3) IS NOT NULL
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_section_signal_claim(jsonb,jsonb,text)
  FROM PUBLIC, anon, authenticated, service_role;

-- The page text a whole joined document is read from: pages in order, joined
-- by a blank line, exactly as the parser joins them before it tests a signal.
CREATE FUNCTION extraction_authority_private.a2_joined_page_text(p_snapshot jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT string_agg(p.value->>'text', E'\n\n' ORDER BY (p.value->>'page_number')::integer)
  FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,page_text}') p(value)
  WHERE (p.value->>'page_number') ~ '^[1-9][0-9]*$'
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_joined_page_text(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION extraction_authority_private.a2_section_signal_proves(
  p_snapshot jsonb, p_path jsonb, p_ref text, p_fact jsonb
) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_claim jsonb := extraction_authority_private.a2_section_signal_claim(p_snapshot, p_path, p_ref);
  v_keywords text;
  v_stored jsonb;
  v_page text;
  v_capture text;
  v_start integer;
  v_end integer;
BEGIN
  IF v_claim IS NULL OR p_fact->>'field_type' IS DISTINCT FROM 'boolean' THEN RETURN false; END IF;
  v_keywords := extraction_authority_private.a2_section_signal_keywords(p_path->>3);
  v_stored := p_snapshot #> ARRAY['extraction', 'evidence_v1', 'section_signals', p_path->>3];
  IF v_claim->>'transform' = 'section_signal' THEN
    IF v_stored IS DISTINCT FROM 'true'::jsonb OR p_fact->>'field_value_boolean' IS DISTINCT FROM 'true' THEN
      RETURN false;
    END IF;
    v_capture := extraction_authority_private.a2_span_capture(p_snapshot, v_claim);
    IF v_capture IS NULL OR v_capture IS DISTINCT FROM v_claim->>'quote'
       OR v_capture !~* ('^(' || v_keywords || ')$') THEN
      RETURN false;
    END IF;
    -- Whole word in the located page: no ASCII word character either side.
    SELECT p.value->>'text' INTO v_page
      FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,page_text}') p(value)
      WHERE p.value->>'page_number' = v_claim->>'page'
        AND p.value->>'physical_page_mapping_origin' IS DISTINCT FROM 'synthetic_unlocated';
    v_start := (v_claim->>'start')::integer;
    v_end := (v_claim->>'end')::integer;
    RETURN v_page IS NOT NULL
      AND (v_start = 0 OR substr(v_page, v_start, 1) !~ '[A-Za-z0-9_]')
      AND (v_end >= length(v_page) OR substr(v_page, v_end + 1, 1) !~ '[A-Za-z0-9_]');
  END IF;
  -- section_signal_absent: a verified negative needs complete coverage and no
  -- occurrence anywhere, not even inside a longer word.
  RETURN v_stored = 'false'::jsonb AND p_fact->>'field_value_boolean' = 'false'
    AND extraction_authority_private.a2_signal_coverage_complete(p_snapshot)
    AND coalesce(extraction_authority_private.a2_joined_page_text(p_snapshot), '') !~* ('(' || v_keywords || ')');
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_section_signal_proves(jsonb,jsonb,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

ALTER FUNCTION extraction_authority_private.a2_claim_span_proves(jsonb, jsonb, text, jsonb)
  RENAME TO a2_claim_span_proves_named;

CREATE FUNCTION extraction_authority_private.a2_claim_span_proves(
  p_snapshot jsonb, p_path jsonb, p_ref text, p_fact jsonb
) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(CASE
        WHEN jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,claim_spans}') = 'array'
        THEN p_snapshot #> '{extraction,evidence_v1,claim_spans}' ELSE '[]'::jsonb END) c(value)
      WHERE c.value->>'id' = p_ref AND c.value->>'transform' IN ('section_signal', 'section_signal_absent')) THEN
    RETURN coalesce(extraction_authority_private.a2_section_signal_proves(p_snapshot, p_path, p_ref, p_fact), false);
  END IF;
  RETURN extraction_authority_private.a2_claim_span_proves_named(p_snapshot, p_path, p_ref, p_fact);
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_claim_span_proves(jsonb,jsonb,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- Why a well-formed, consistent absence claim (stored and fact both false)
-- was not proven: claim_negative_coverage_incomplete when coverage is not
-- complete, claim_negative_contradicted when a keyword occurs (e.g. inside a
-- longer word the parser's whole-word rule ignored). NULL otherwise, which
-- leaves the candidate claim_span_invalid. Pending, never proven.
CREATE FUNCTION extraction_authority_private.a2_signal_absence_withholding(
  p_snapshot jsonb, p_path jsonb, p_ref text, p_fact jsonb
) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN NOT extraction_authority_private.a2_signal_coverage_complete(p_snapshot)
      THEN 'claim_negative_coverage_incomplete'
    ELSE 'claim_negative_contradicted' END
  FROM (SELECT extraction_authority_private.a2_section_signal_claim(p_snapshot, p_path, p_ref) AS claim) c
  WHERE c.claim->>'transform' = 'section_signal_absent'
    AND p_snapshot #> ARRAY['extraction', 'evidence_v1', 'section_signals', p_path->>3] = 'false'::jsonb
    AND p_fact->>'field_type' = 'boolean' AND p_fact->>'field_value_boolean' = 'false'
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_signal_absence_withholding(jsonb,jsonb,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- 20261117130000's a2_record_candidates with the two marked changes.
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_record_candidates(
  p_generation uuid, p_snapshot jsonb, p_document_id uuid,
  p_source_artifact_id uuid, p_candidates jsonb
) RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_item jsonb;
  v_fact jsonb;
  v_path jsonb;
  v_source_path text[];
  v_evidence jsonb;
  v_source_value text;
  v_ref text;
  v_verdict text;
  v_reason text;
  v_ordinal integer := 0;
  v_eligible integer := 0;
  v_duplicates jsonb;
  v_withheld text;
BEGIN
  -- P-1: a field_key claimed by more than one source path. The values are
  -- compared exactly as the candidate typed them (type plus the four value
  -- columns); no family outranks another.
  SELECT coalesce(jsonb_object_agg(d.field_key, CASE WHEN d.shapes = 1
      THEN 'duplicate_field_key_unresolved' ELSE 'duplicate_field_key_conflict' END), '{}'::jsonb)
    INTO v_duplicates
    FROM (SELECT c.value #>> '{fact,field_key}' AS field_key,
            count(DISTINCT jsonb_build_array(c.value #> '{fact,field_type}',
              c.value #> '{fact,field_value_text}', c.value #> '{fact,field_value_number}',
              c.value #> '{fact,field_value_date}', c.value #> '{fact,field_value_boolean}')) AS shapes
          FROM jsonb_array_elements(p_candidates) AS c(value)
          WHERE nullif(c.value #>> '{fact,field_key}', '') IS NOT NULL
          GROUP BY 1 HAVING count(*) > 1) d;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_candidates) LOOP
    v_fact := v_item->'fact'; v_path := v_item->'source_path';
    IF jsonb_typeof(v_fact) IS DISTINCT FROM 'object'
       OR jsonb_typeof(v_path) IS DISTINCT FROM 'array'
       OR nullif(v_fact->>'field_key','') IS NULL
       OR (v_fact->>'field_type') NOT IN ('text','number','date','boolean')
       OR v_fact ?| ARRAY['status','document_id','organization_id','source_generation_id'] THEN
      RAISE EXCEPTION 'invalid A2 candidate fact' USING ERRCODE = '22023';
    END IF;
    SELECT array_agg(value ORDER BY ordinality) INTO STRICT v_source_path
      FROM jsonb_array_elements_text(v_path) WITH ORDINALITY AS p(value, ordinality);
    v_source_value := p_snapshot #>> v_source_path;
    v_ref := nullif(v_item->>'evidence_ref','');
    v_verdict := 'pending'; v_reason := 'claim_evidence_missing';
    IF v_duplicates ? (v_fact->>'field_key') THEN
      -- P-1: retained with its own path and reference; never authoritative.
      v_verdict := 'unsupported'; v_reason := v_duplicates->>(v_fact->>'field_key');
    ELSIF v_path = '["fields","typed_fields","current_amount_due"]'::jsonb
        AND p_snapshot #>> '{fields,typed_fields,schema_type}' = 'invoice'
        AND p_snapshot #>> '{fields,typed_fields,raw_sections,current_amount_due_basis}' IS DISTINCT FROM 'explicit_due' THEN
      -- Founder decision 2026-11-17: a total copied into the amount due is
      -- never an amount due; only an explicit amount-due line can prove one.
      v_verdict := 'unsupported'; v_reason := 'amount_due_not_explicit';
    ELSIF v_ref IS NOT NULL
        AND ((jsonb_array_length(v_path) = 4 AND v_source_path[1:2] = ARRAY['extraction','evidence_v1'])
          OR (jsonb_array_length(v_path) = 3 AND v_source_path[1:2] = ARRAY['fields','typed_fields']))
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE
          WHEN jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,claim_spans}') = 'array'
          THEN p_snapshot #> '{extraction,evidence_v1,claim_spans}' ELSE '[]'::jsonb END) AS s(value)
          WHERE s.value->>'id' = v_ref) THEN
      -- Located-span claim proof (ADR-CLAIM-PROOF): the database replays it.
      -- A reference that is not a claim span keeps the P-2 withholding below.
      IF extraction_authority_private.a2_claim_span_proves(p_snapshot, v_path, v_ref, v_fact) THEN
        v_verdict := 'verified'; v_reason := NULL; v_eligible := v_eligible + 1;
      ELSE
        -- [20261117160000 change 1] A consistent section-signal negative that
        -- is not proven is withheld precisely (coverage or contradiction),
        -- pending; anything else stays claim_span_invalid.
        v_reason := extraction_authority_private.a2_signal_absence_withholding(p_snapshot, v_path, v_ref, v_fact);
        v_verdict := CASE WHEN v_reason IS NULL THEN 'unsupported' ELSE 'pending' END;
        v_reason := coalesce(v_reason, 'claim_span_invalid');
      END IF;
    ELSIF v_ref IS NOT NULL AND NOT (jsonb_array_length(v_path) = 3
        AND v_source_path[1:2] = ARRAY['fields','typed_fields']) THEN
      -- P-2: a form observation proves only a typed-field claim.
      v_verdict := 'unsupported'; v_reason := 'evidence_family_unsupported';
    ELSIF v_ref IS NOT NULL THEN
      -- Exact PDF form observation is the narrow initially supported proof.
      -- It must be from this source artifact, on a located page, with a matching
      -- field label and exact value. Other claim types remain retained/withheld.
      SELECT e.value INTO v_evidence FROM jsonb_array_elements(CASE
        WHEN jsonb_typeof(p_snapshot #> '{extraction,content_layers_v1,pdf,evidence}') = 'array'
        THEN p_snapshot #> '{extraction,content_layers_v1,pdf,evidence}'
        ELSE '[]'::jsonb END) AS e(value) WHERE e.value->>'id' = v_ref LIMIT 1;
      IF v_evidence IS NOT NULL AND v_evidence->>'kind' = 'form_field'
         AND v_evidence->>'source_document_id' = p_document_id::text
         AND v_evidence->>'source_artifact_id' = p_source_artifact_id::text
         AND (v_evidence #>> '{location,page}') ~ '^[1-9][0-9]*$'
         AND v_evidence->>'weak' = 'false'
         AND lower(regexp_replace(v_evidence #>> '{location,label}', '[^a-zA-Z0-9]+', '_', 'g')) = lower(v_fact->>'field_key')
         AND v_source_value = coalesce(v_fact->>'field_value_text',
             v_fact->>'field_value_number',v_fact->>'field_value_date',
             v_fact->>'field_value_boolean')
         AND v_evidence->>'value' = coalesce(v_fact->>'field_value_text',
             v_fact->>'field_value_number',v_fact->>'field_value_date',
             v_fact->>'field_value_boolean') THEN
        v_verdict := 'verified'; v_reason := NULL; v_eligible := v_eligible + 1;
      ELSE
        v_verdict := 'unsupported'; v_reason := 'evidence_reference_invalid';
      END IF;
    END IF;
    IF v_verdict = 'pending' THEN
      -- The producer's precise reason for a field it could not prove (closed
      -- set); it explains a withholding and can never verify anything.
      SELECT w.value->>'reason' INTO v_withheld
        FROM jsonb_array_elements(CASE
          WHEN jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,claim_withholdings}') = 'array'
          THEN p_snapshot #> '{extraction,evidence_v1,claim_withholdings}' ELSE '[]'::jsonb END) w(value)
        WHERE w.value->'source_path' = v_path
          -- [20261117160000 change 2] claim_signal_span_unlocated added.
          AND w.value->>'reason' IN ('claim_label_not_found', 'claim_label_conflict', 'claim_value_differs_from_label',
            'claim_page_unlocated', 'claim_value_incomplete', 'claim_derived_value_unsupported',
            'claim_signal_span_unlocated')
        ORDER BY w.value->>'reason' LIMIT 1;
      v_reason := coalesce(v_withheld, v_reason);
    END IF;
    INSERT INTO public.source_output_generation_candidates(
      generation_id,candidate_ordinal,candidate_id,source_path,fact,evidence_ref,
      evidence_verdict,withholding_reason)
    VALUES (p_generation,v_ordinal,
      encode(sha256(convert_to(v_ordinal::text || ':' || v_path::text || ':' || v_fact::text,'UTF8')),'hex'),
      v_path,v_fact,v_ref,v_verdict,v_reason);
    v_ordinal := v_ordinal + 1;
  END LOOP;
  RETURN v_eligible;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_record_candidates(uuid,jsonb,uuid,uuid,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

RESET lock_timeout;
