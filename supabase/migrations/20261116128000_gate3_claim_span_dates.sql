-- Gate 3 completion, checkpoint 1: contract-date claim proofs.
-- Adds the evidence_v1 parser's date conversions (executed_date, any_date) to
-- the located-span proof check. Classifier and trigger already call it.
SET lock_timeout = '10s';

-- SQL mirrors of the evidence_v1 date conversions (lib/extraction/claimEvidence/
-- dateTransforms.ts). They are only ever compared against the value the
-- TypeScript extractor produced, so a divergence can withhold a proof, never
-- create one.
CREATE FUNCTION extraction_authority_private.a2_collapse_ws(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT btrim(regexp_replace(p, '[[:space:]]+', ' ', 'g'), ' ')
$$;
CREATE FUNCTION extraction_authority_private.a2_ordinal_date_iso(p text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE m text[]; v_month integer; v_day integer; v_year integer;
BEGIN
  m := regexp_match(extraction_authority_private.a2_collapse_ws(p),
    '^([0-9]{1,2})(?:st|nd|rd|th)[[:space:]]+day[[:space:]]+of[[:space:]]+(january|february|march|april|may|june|july|august|september|october|november|december),?[[:space:]]+([0-9]{4})$', 'i');
  IF m IS NULL THEN RETURN NULL; END IF;
  v_day := m[1]::integer; v_year := m[3]::integer;
  v_month := array_position(ARRAY['january','february','march','april','may','june','july','august','september','october','november','december'], lower(m[2]));
  IF v_month IS NULL OR v_day < 1 OR v_day > 31 OR v_year < 1900 OR v_year > 2100 THEN RETURN NULL; END IF;
  RETURN v_year::text || '-' || lpad(v_month::text, 2, '0') || '-' || lpad(v_day::text, 2, '0');
END;
$$;
CREATE FUNCTION extraction_authority_private.a2_month_day_year_iso(p text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE m text[]; v_month integer; v_day integer; v_year integer;
BEGIN
  m := regexp_match(extraction_authority_private.a2_collapse_ws(p),
    '^(january|february|march|april|may|june|july|august|september|october|november|december)[[:space:]]+([0-9]{1,2}),?[[:space:]]+([0-9]{4})$', 'i');
  IF m IS NULL THEN RETURN NULL; END IF;
  v_month := array_position(ARRAY['january','february','march','april','may','june','july','august','september','october','november','december'], lower(m[1]));
  v_day := m[2]::integer; v_year := m[3]::integer;
  IF v_month IS NULL OR v_day < 1 OR v_day > 31 OR v_year < 1900 OR v_year > 2100 THEN RETURN NULL; END IF;
  RETURN v_year::text || '-' || lpad(v_month::text, 2, '0') || '-' || lpad(v_day::text, 2, '0');
END;
$$;
CREATE FUNCTION extraction_authority_private.a2_numeric_date_iso(p text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE m text[]; v_month integer; v_day integer; v_year integer;
BEGIN
  m := regexp_match(btrim(p, ' '), '^([0-9]{1,2})[/-]([0-9]{1,2})[/-]([0-9]{2,4})$');
  IF m IS NULL THEN RETURN NULL; END IF;
  v_month := m[1]::integer; v_day := m[2]::integer; v_year := m[3]::integer;
  IF v_year < 100 THEN v_year := 2000 + v_year; END IF;
  IF v_month < 1 OR v_month > 12 OR v_day < 1 OR v_day > 31 OR v_year < 1900 OR v_year > 2100 THEN RETURN NULL; END IF;
  RETURN v_year::text || '-' || lpad(v_month::text, 2, '0') || '-' || lpad(v_day::text, 2, '0');
END;
$$;
CREATE FUNCTION extraction_authority_private.a2_any_date_iso(p text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE v_clean text;
BEGIN
  v_clean := extraction_authority_private.a2_collapse_ws(
    regexp_replace(p, '\y(?:the[[:space:]]+date[[:space:]]+of|date[[:space:]]+of)\y', '', 'gi'));
  RETURN coalesce(extraction_authority_private.a2_ordinal_date_iso(v_clean),
    extraction_authority_private.a2_month_day_year_iso(v_clean),
    extraction_authority_private.a2_numeric_date_iso(v_clean));
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_collapse_ws(text),
  extraction_authority_private.a2_ordinal_date_iso(text),
  extraction_authority_private.a2_month_day_year_iso(text),
  extraction_authority_private.a2_numeric_date_iso(text),
  extraction_authority_private.a2_any_date_iso(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- One located-span claim proof check shared by the candidate classifier and
-- the claim-binding trigger. A proof is the single `evidence_v1.claim_spans`
-- entry with this id whose path is the candidate's, whose quote is exactly the
-- stored page text at its offsets on one located (not synthetic_unlocated)
-- page, and whose closed transform reproduces both the candidate's typed value
-- and the value stored at the candidate's path. Mirrors claimSpanEvidenceRef
-- (lib/extraction/claimEvidence/claimSpans.ts).
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_claim_span_proves(
  p_snapshot jsonb, p_path jsonb, p_ref text, p_fact jsonb
) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_claim jsonb;
  v_count integer;
  v_page jsonb;
  v_text text;
  v_quote text;
  v_capture text;
  v_start integer;
  v_end integer;
  v_cs integer;
  v_ce integer;
  v_path text[];
  v_result text;
BEGIN
  IF p_ref IS NULL OR jsonb_typeof(p_path) IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,claim_spans}') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,page_text}') IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  SELECT count(*), (jsonb_agg(c.value)->0) INTO v_count, v_claim
    FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,claim_spans}') c(value)
    WHERE c.value->>'id' = p_ref;
  IF v_count <> 1 OR v_claim->'source_path' IS DISTINCT FROM p_path
     OR v_claim->>'layer' IS DISTINCT FROM 'evidence_v1.page_text'
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['page','start','end','capture_start','capture_end']) k
       WHERE jsonb_typeof(v_claim->k) IS DISTINCT FROM 'number' OR (v_claim->>k) !~ '^[0-9]+$')
     OR jsonb_typeof(v_claim->'quote') IS DISTINCT FROM 'string' THEN
    RETURN false;
  END IF;
  v_start := (v_claim->>'start')::integer;
  v_end := (v_claim->>'end')::integer;
  v_cs := (v_claim->>'capture_start')::integer;
  v_ce := (v_claim->>'capture_end')::integer;
  IF v_start >= v_end OR v_cs >= v_ce OR v_ce > v_end - v_start THEN RETURN false; END IF;
  SELECT count(*), (jsonb_agg(p.value)->0) INTO v_count, v_page
    FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,page_text}') p(value)
    WHERE p.value->'page_number' = v_claim->'page';
  IF v_count <> 1 OR jsonb_typeof(v_page->'text') IS DISTINCT FROM 'string'
     OR v_page->>'physical_page_mapping_origin' IS NOT DISTINCT FROM 'synthetic_unlocated' THEN
    RETURN false;
  END IF;
  v_text := v_page->>'text';
  IF v_end > length(v_text) THEN RETURN false; END IF;
  v_quote := substr(v_text, v_start + 1, v_end - v_start);
  IF v_quote IS DISTINCT FROM v_claim->>'quote' THEN RETURN false; END IF;
  v_capture := substr(v_quote, v_cs + 1, v_ce - v_cs);
  SELECT array_agg(x.value ORDER BY x.ordinality) INTO v_path
    FROM jsonb_array_elements_text(p_path) WITH ORDINALITY x(value, ordinality);
  CASE v_claim->>'transform'
    WHEN 'decimal' THEN
      IF p_fact->>'field_type' IS DISTINCT FROM 'number'
         OR v_capture !~ '^\$?[[:space:]]*[0-9][0-9,]*(\.[0-9]{1,2})?$'
         OR jsonb_typeof(p_snapshot #> v_path) IS DISTINCT FROM 'number' THEN
        RETURN false;
      END IF;
      RETURN regexp_replace(v_capture, '[$,[:space:]]', '', 'g')::numeric = (p_fact->>'field_value_number')::numeric
        AND (p_snapshot #>> v_path)::numeric = (p_fact->>'field_value_number')::numeric;
    WHEN 'verbatim' THEN
      RETURN p_fact->>'field_type' = 'text'
        AND jsonb_typeof(p_snapshot #> v_path) = 'string'
        AND btrim(regexp_replace(v_capture, '[[:space:]]+', ' ', 'g')) = p_fact->>'field_value_text'
        AND p_snapshot #>> v_path = p_fact->>'field_value_text';
    WHEN 'executed_date', 'any_date' THEN
      -- The evidence_v1 parser's own conversion (dateTransforms.ts): the ISO
      -- date when it applies, otherwise the whitespace-collapsed text.
      v_result := coalesce(CASE v_claim->>'transform'
          WHEN 'executed_date' THEN extraction_authority_private.a2_ordinal_date_iso(v_capture)
          ELSE extraction_authority_private.a2_any_date_iso(v_capture) END,
        extraction_authority_private.a2_collapse_ws(v_capture));
      IF jsonb_typeof(p_snapshot #> v_path) IS DISTINCT FROM 'string'
         OR p_snapshot #>> v_path IS DISTINCT FROM v_result THEN
        RETURN false;
      END IF;
      IF v_result ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
        RETURN p_fact->>'field_type' = 'date' AND p_fact->>'field_value_date' = v_result
          AND extraction_authority_private.a2_is_iso_calendar_date(v_result);
      END IF;
      RETURN p_fact->>'field_type' = 'text' AND p_fact->>'field_value_text' = v_result;
    ELSE
      RETURN false;
  END CASE;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_claim_span_proves(jsonb,jsonb,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

RESET lock_timeout;
