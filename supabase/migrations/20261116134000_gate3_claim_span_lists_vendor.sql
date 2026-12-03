-- Gate 3 typed-field claim proofs: vendor_name and joined lists.
--
-- Two additions to the located-span claim proof (ADR-CLAIM-PROOF), replayed by
-- the same a2_claim_span_proves that a2_record_candidates and the claim
-- binding trigger already call:
--   * contract_party_name: the typed contract extractor's vendor_name cleaning
--     (cleanContractPartyName, lib/extraction/claimEvidence/partyNames.ts);
--   * verbatim_list: a typed string list (hauling_rates, tipping_fees) whose
--     every element is located in order; the value is the whitespace-collapsed
--     captures joined with ', ', exactly as the normalizer joins the stored list.
-- The existing scalar replay is kept byte-for-byte by renaming it; the new
-- a2_claim_span_proves dispatches the two new transforms and delegates every
-- other transform to it. No table or constraint changes. A divergence between
-- the SQL mirror and the TypeScript extractor can only withhold a proof.
SET lock_timeout = '10s';

ALTER FUNCTION extraction_authority_private.a2_claim_span_proves(jsonb, jsonb, text, jsonb)
  RENAME TO a2_claim_span_proves_scalar;

-- The located capture of one span or list element: integer offsets, the quote
-- exactly the stored text of exactly one located evidence_v1 page.
CREATE FUNCTION extraction_authority_private.a2_span_capture(p_snapshot jsonb, p_span jsonb)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_count integer;
  v_page jsonb;
  v_text text;
  v_start integer;
  v_end integer;
  v_cs integer;
  v_ce integer;
BEGIN
  IF jsonb_typeof(p_span) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,page_text}') IS DISTINCT FROM 'array'
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['page','start','end','capture_start','capture_end']) k
       WHERE jsonb_typeof(p_span->k) IS DISTINCT FROM 'number' OR (p_span->>k) !~ '^[0-9]+$')
     OR jsonb_typeof(p_span->'quote') IS DISTINCT FROM 'string' THEN
    RETURN NULL;
  END IF;
  v_start := (p_span->>'start')::integer;
  v_end := (p_span->>'end')::integer;
  v_cs := (p_span->>'capture_start')::integer;
  v_ce := (p_span->>'capture_end')::integer;
  IF v_start >= v_end OR v_cs >= v_ce OR v_ce > v_end - v_start THEN RETURN NULL; END IF;
  SELECT count(*), (jsonb_agg(p.value)->0) INTO v_count, v_page
    FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,page_text}') p(value)
    WHERE p.value->'page_number' = p_span->'page';
  IF v_count <> 1 OR jsonb_typeof(v_page->'text') IS DISTINCT FROM 'string'
     OR v_page->>'physical_page_mapping_origin' IS NOT DISTINCT FROM 'synthetic_unlocated' THEN
    RETURN NULL;
  END IF;
  v_text := v_page->>'text';
  IF v_end > length(v_text) OR substr(v_text, v_start + 1, v_end - v_start) IS DISTINCT FROM p_span->>'quote' THEN
    RETURN NULL;
  END IF;
  RETURN substr(p_span->>'quote', v_cs + 1, v_ce - v_cs);
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_span_capture(jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- cleanContractPartyName, step for step.
CREATE FUNCTION extraction_authority_private.a2_contract_party_name(p text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v text;
BEGIN
  IF p IS NULL OR p = '' THEN RETURN NULL; END IF;
  v := btrim(regexp_replace(btrim(p, E' \t\n\r\f\v'), '[[:space:]]+', ' ', 'g'), ' ');
  v := btrim(regexp_replace(replace(v, '|', ' '), '[[:space:]]+', ' ', 'g'), ' ');
  v := btrim(regexp_replace(v, '^[,;:()"''`-]+', ''), ' ');
  v := regexp_replace(v, '[[:space:]]*\(?hereinafter\y.*$', '', 'i');
  v := regexp_replace(v, '[[:space:]]+THIS[[:space:]]+CONTRACT\y.*$', '', 'i');
  v := regexp_replace(v, '[[:space:]]+on[[:space:]]+this\y.*$', '', 'i');
  v := btrim(v, ' ');
  v := btrim(regexp_replace(v, '[|,;:()"''[:space:]-]+$', ''), ' ');
  RETURN CASE WHEN length(v) >= 3 THEN v END;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_contract_party_name(text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION extraction_authority_private.a2_claim_span_proves(
  p_snapshot jsonb, p_path jsonb, p_ref text, p_fact jsonb
) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_claim jsonb;
  v_count integer;
  v_path text[];
  v_values text[];
  v_stored jsonb;
  v_result text;
BEGIN
  IF p_ref IS NULL OR jsonb_typeof(p_path) IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,claim_spans}') IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  SELECT count(*), (jsonb_agg(c.value)->0) INTO v_count, v_claim
    FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,claim_spans}') c(value)
    WHERE c.value->>'id' = p_ref;
  IF v_count <> 1 OR v_claim->'source_path' IS DISTINCT FROM p_path
     OR v_claim->>'layer' IS DISTINCT FROM 'evidence_v1.page_text' THEN
    RETURN false;
  END IF;
  SELECT array_agg(x.value ORDER BY x.ordinality) INTO v_path
    FROM jsonb_array_elements_text(p_path) WITH ORDINALITY x(value, ordinality);
  v_stored := p_snapshot #> v_path;
  CASE v_claim->>'transform'
    WHEN 'verbatim_list' THEN
      IF jsonb_typeof(v_claim->'elements') IS DISTINCT FROM 'array'
         OR jsonb_array_length(v_claim->'elements') NOT BETWEEN 1 AND 10
         OR jsonb_typeof(v_stored) IS DISTINCT FROM 'array'
         OR jsonb_array_length(v_stored) <> jsonb_array_length(v_claim->'elements') THEN
        RETURN false;
      END IF;
      SELECT array_agg(extraction_authority_private.a2_collapse_ws(
               extraction_authority_private.a2_span_capture(p_snapshot, e.value)) ORDER BY e.ordinality)
        INTO v_values FROM jsonb_array_elements(v_claim->'elements') WITH ORDINALITY e(value, ordinality);
      IF array_position(v_values, NULL) IS NOT NULL OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(v_stored) WITH ORDINALITY s(value, ordinality)
          WHERE jsonb_typeof(s.value) IS DISTINCT FROM 'string'
             OR s.value #>> '{}' IS DISTINCT FROM v_values[s.ordinality]) THEN
        RETURN false;
      END IF;
      RETURN p_fact->>'field_type' = 'text'
        AND p_fact->>'field_value_text' = array_to_string(v_values, ', ');
    WHEN 'contract_party_name' THEN
      v_result := extraction_authority_private.a2_contract_party_name(
        extraction_authority_private.a2_span_capture(p_snapshot, v_claim));
      RETURN v_result IS NOT NULL AND p_fact->>'field_type' = 'text'
        AND p_fact->>'field_value_text' = v_result
        AND jsonb_typeof(v_stored) = 'string' AND v_stored #>> '{}' = v_result;
    ELSE
      RETURN extraction_authority_private.a2_claim_span_proves_scalar(p_snapshot, p_path, p_ref, p_fact);
  END CASE;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_claim_span_proves(jsonb, jsonb, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

RESET lock_timeout;
