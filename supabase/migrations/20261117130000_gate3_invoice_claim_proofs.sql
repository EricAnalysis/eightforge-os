-- Gate 3: invoice typed-field claim proofs.
--
-- Invoice typed fields (lib/invoices/invoiceParser.ts, unchanged) become
-- verifiable through the existing located-span claim proof
-- (ADR-CLAIM-PROOF; a2_claim_span_proves, a2_record_candidates and the claim
-- binding trigger). Each invoice proof (lib/extraction/claimEvidence/
-- invoiceClaimSpans.ts) is a span of evidence_v1.page_text that contains the
-- field's LABEL and value; the database replays, never trusting the producer:
--   * labeled_amount (subtotal_amount, total_amount, current_amount_due): the
--     quote is a family label + amount; the word before it is not another
--     quantity (tax, retainage, adjustment, credit, discount, payment(s),
--     paid, prior/previous/past, line/page/unit/qty, ...); the amount is
--     whole; and EVERY counted family match on EVERY page states the same
--     amount. current_amount_due additionally requires
--     raw_sections.current_amount_due_basis = 'explicit_due' (founder decision
--     2026-11-17): a total copied into it is withheld as amount_due_not_explicit;
--   * identifier / invoice_number (invoice_number_raw / invoice_number,
--     invoice_number_normalized): "Invoice #/No./Number" label, an identifier
--     with a digit, the whole token, every page's labelled number normalizing
--     identically (normalizeCanonicalInvoiceNumber mirrored); a number fact
--     only when the coercion is lossless;
--   * invoice_party_name (vendor_name, client_name): the role label (vendor,
--     contractor, seller, payee, "make all checks payable to" / bill to,
--     client, customer, owner, invoice to), the name running to the end of
--     its line, and cleanPartyName mirrored;
--   * invoice_status: "(Invoice) Status" label and a whole status word;
--   * labeled_date: "Invoice Date"; a service period range (start = its first
--     date, end = its last); or "Through"/"Period Ending" (end, through).
-- Every invoice field without a proof is individually visible: the
-- producer's evidence_v1.claim_withholdings reason (closed set; it can only
-- explain a withholding, never verify) replaces claim_evidence_missing.
-- No table, constraint or reader change.
SET lock_timeout = '10s';

-- restoreOcrWordSpacing (lib/extraction/claimEvidence/invoiceNames.ts).
CREATE FUNCTION extraction_authority_private.a2_restore_ocr_spacing(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT btrim(regexp_replace(regexp_replace(regexp_replace(coalesce(p, ''),
    '([a-z])([A-Z])', '\1 \2', 'g'), '([A-Z])([A-Z][a-z])', '\1 \2', 'g'), '[[:space:]]+', ' ', 'g'), ' ')
$$;

-- normalizeCanonicalInvoiceNumber, step for step.
CREATE FUNCTION extraction_authority_private.a2_invoice_number_v1(p text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v text;
  m text[];
  d text;
BEGIN
  IF p IS NULL OR p = '' THEN RETURN NULL; END IF;
  v := upper(extraction_authority_private.a2_restore_ocr_spacing(p));
  v := translate(v, E'–—', '--');
  v := regexp_replace(v, '[_/\\]+', '-', 'g');
  v := regexp_replace(v, '[[:space:]]*-[[:space:]]*', '-', 'g');
  v := regexp_replace(v, '[[:space:]]+', '-', 'g');
  v := regexp_replace(v, '[^A-Z0-9-]+', '', 'g');
  v := regexp_replace(v, '-+', '-', 'g');
  v := regexp_replace(v, '^-|-$', '', 'g');
  IF v = '' THEN RETURN NULL; END IF;
  m := regexp_match(v, '^([0-9]{4})-([0-9]+)$');
  IF m IS NOT NULL THEN
    d := ltrim(m[2], '0'); IF d = '' THEN d := '0'; END IF;
    IF length(d) <= 3 THEN RETURN m[1] || '-' || lpad(d, 3, '0'); END IF;
  END IF;
  IF v ~ '^[0-9]{5,}$' THEN
    d := ltrim(substr(v, 5), '0'); IF d = '' THEN d := '0'; END IF;
    IF length(d) <= 3 THEN RETURN left(v, 4) || '-' || lpad(d, 3, '0'); END IF;
  END IF;
  m := regexp_match(v, '^([A-Z]+)-?([0-9]+)$');
  IF m IS NOT NULL THEN
    d := ltrim(m[2], '0'); IF d = '' THEN d := '0'; END IF;
    RETURN m[1] || '-' || d;
  END IF;
  RETURN v;
END;
$$;

-- cleanPartyName (cleanInvoicePartyName), step for step.
CREATE FUNCTION extraction_authority_private.a2_invoice_party_name_v1(p text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v text;
  t text;
  bare text;
  out text[] := '{}';
BEGIN
  IF p IS NULL OR p = '' THEN RETURN NULL; END IF;
  v := extraction_authority_private.a2_restore_ocr_spacing(p);
  v := regexp_replace(v, '^(vendor|contractor|from|bill to|client|customer|owner)[[:space:]]*[:-][[:space:]]*', '', 'i');
  v := regexp_replace(v, '^(make all checks payable to)[[:space:]]*', '', 'i');
  v := regexp_replace(v, '\y(thank you for your business|invoice no|fein|job due date)\y.*$', '', 'i');
  v := regexp_replace(v, '\y[0-9]{3}[- ][0-9]{3}[- ][0-9]{4}\y', ' ', 'g');
  v := regexp_replace(v, '\y[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\y', ' ', 'gi');
  v := regexp_replace(v, '\y[0-9]{4}-[0-9]{3,4}\y', ' ', 'g');
  v := btrim(regexp_replace(v, '[[:space:]]{2,}', ' ', 'g'), E' \t\n\r\f\v');
  IF length(v) < 3 OR v ~ '^\$?[0-9,]+(\.[0-9]+)?$' THEN RETURN NULL; END IF;
  IF v = upper(v) THEN
    FOREACH t IN ARRAY string_to_array(v, ' ') LOOP
      CONTINUE WHEN t = '';
      bare := regexp_replace(t, '[^A-Z]', '', 'g');
      IF bare IN ('LLC', 'LP', 'LLP', 'PLC', 'PC') THEN out := out || upper(t);
      ELSIF bare = 'INC' THEN out := out || 'Inc.'::text;
      ELSE out := out || (upper(left(t, 1)) || lower(substr(t, 2)));
      END IF;
    END LOOP;
    v := array_to_string(out, ' ');
  END IF;
  RETURN CASE WHEN length(v) > 180 THEN btrim(left(v, 180), E' \t\n\r\f\v') ELSE v END;
END;
$$;

-- The amount label families (INVOICE_AMOUNT_LABELS).
CREATE FUNCTION extraction_authority_private.a2_invoice_amount_labels(p_key text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_key
    WHEN 'subtotal_amount' THEN 'sub[[:blank:]]*total'
    WHEN 'total_amount' THEN 'invoice[[:blank:]]*total|total[[:blank:]]*this[[:blank:]]*invoice|grand[[:blank:]]*total|'
      || 'total[[:blank:]]*amount|billed[[:blank:]]*total|total[[:blank:]]*billed|total'
    WHEN 'current_amount_due' THEN 'current[[:blank:]]*amount[[:blank:]]*due|current[[:blank:]]*payment[[:blank:]]*due|'
      || 'total[[:blank:]]*amount[[:blank:]]*due|amount[[:blank:]]*due|total[[:blank:]]*due|balance[[:blank:]]*due'
  END
$$;

-- Words that make a family label a different quantity (INVOICE_AMOUNT_EXCLUDED_PREFIXES).
CREATE FUNCTION extraction_authority_private.a2_invoice_amount_excluded(p_word text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT lower(coalesce(p_word, '')) = ANY (ARRAY['line','page','extended','unit','qty','quantity','sub','previous',
    'prior','past','cumulative','contract','original','tax','taxes','retainage','retention','adjustment',
    'adjustments','credit','credits','discount','payment','payments','paid'])
$$;

CREATE FUNCTION extraction_authority_private.a2_invoice_claim_proves(
  p_snapshot jsonb, p_path jsonb, p_claim jsonb, p_fact jsonb
) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_key text;
  v_transform text := p_claim->>'transform';
  v_capture text;
  v_quote text;
  v_prefix text;
  v_page text;
  v_before text;
  v_after text;
  v_stored jsonb;
  v_labels text;
  v_m text[];
  v_amount numeric;
  v_result text;
  v_count integer;
  v_agree boolean;
  v_pages jsonb := p_snapshot #> '{extraction,evidence_v1,page_text}';
BEGIN
  IF jsonb_typeof(p_path) IS DISTINCT FROM 'array' OR jsonb_array_length(p_path) <> 3
     OR p_path->>0 IS DISTINCT FROM 'fields' OR p_path->>1 IS DISTINCT FROM 'typed_fields'
     OR p_snapshot #>> '{fields,typed_fields,schema_type}' IS DISTINCT FROM 'invoice' THEN
    RETURN false;
  END IF;
  v_key := p_path->>2;
  v_capture := extraction_authority_private.a2_span_capture(p_snapshot, p_claim);
  IF v_capture IS NULL OR (p_claim->>'capture_end')::integer <> length(p_claim->>'quote') THEN RETURN false; END IF;
  v_quote := p_claim->>'quote';
  v_prefix := left(v_quote, (p_claim->>'capture_start')::integer);
  SELECT p.value->>'text' INTO v_page FROM jsonb_array_elements(v_pages) p(value)
    WHERE p.value->'page_number' = p_claim->'page';
  v_before := left(v_page, (p_claim->>'start')::integer);
  v_after := substr(v_page, (p_claim->>'end')::integer + 1);
  v_stored := p_snapshot #> ARRAY['fields','typed_fields',v_key];

  IF v_transform = 'labeled_amount' THEN
    IF v_key NOT IN ('subtotal_amount', 'total_amount', 'current_amount_due')
       OR (v_key = 'current_amount_due' AND p_snapshot #>> '{fields,typed_fields,raw_sections,current_amount_due_basis}'
             IS DISTINCT FROM 'explicit_due') THEN
      RETURN false;
    END IF;
    v_labels := extraction_authority_private.a2_invoice_amount_labels(v_key);
    v_m := regexp_match(v_quote, '^(' || v_labels || ')[[:blank:]]*[:=-]?[[:blank:]]*\$?[[:blank:]]*'
      || '([0-9]+(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)$', 'i');
    IF v_m IS NULL OR v_m[2] IS DISTINCT FROM v_capture
       OR v_before ~ '[[:alnum:]]$'
       OR extraction_authority_private.a2_invoice_amount_excluded(substring(v_before from '([A-Za-z]+)[[:blank:]]+$'))
       OR v_after ~ '^([0-9]|[.,][0-9])' THEN
      RETURN false;
    END IF;
    v_amount := replace(v_capture, ',', '')::numeric;
    IF p_fact->>'field_type' IS DISTINCT FROM 'number' OR (p_fact->>'field_value_number')::numeric IS DISTINCT FROM v_amount
       OR jsonb_typeof(v_stored) IS DISTINCT FROM 'number' OR (v_stored #>> '{}')::numeric IS DISTINCT FROM v_amount THEN
      RETURN false;
    END IF;
    -- Every counted family match on every page states the same amount.
    SELECT count(*), coalesce(bool_and(replace(m[3], ',', '')::numeric = v_amount), false) INTO v_count, v_agree
      FROM jsonb_array_elements(v_pages) p(value)
      CROSS JOIN LATERAL regexp_matches(coalesce(p.value->>'text', ''),
        '(?<![[:alnum:]])(?:([A-Za-z]+)[[:blank:]]+)?(' || v_labels || ')[[:blank:]]*[:=-]?[[:blank:]]*\$?[[:blank:]]*'
        || '([0-9]+(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)(?![0-9]|[.,][0-9])', 'gi') m
      WHERE NOT extraction_authority_private.a2_invoice_amount_excluded(m[1]);
    RETURN v_count >= 1 AND v_agree;

  ELSIF v_transform IN ('identifier', 'invoice_number') THEN
    IF (v_transform = 'identifier') IS DISTINCT FROM (v_key = 'invoice_number_raw')
       OR v_key NOT IN ('invoice_number_raw', 'invoice_number', 'invoice_number_normalized')
       OR v_prefix !~* '^invoice[[:space:]]*(#|no\.?|number)[[:space:]]*[:=]?[[:space:]]*$'
       OR v_capture !~ '^[A-Za-z0-9][A-Za-z0-9/-]+$' OR v_capture !~ '[0-9]'
       OR v_after ~ '^[A-Za-z0-9/-]' THEN
      RETURN false;
    END IF;
    v_result := CASE v_transform WHEN 'identifier' THEN v_capture
      ELSE extraction_authority_private.a2_invoice_number_v1(v_capture) END;
    IF v_result IS NULL OR jsonb_typeof(v_stored) IS DISTINCT FROM 'string' OR v_stored #>> '{}' IS DISTINCT FROM v_result
       OR NOT ((p_fact->>'field_type' = 'text' AND p_fact->>'field_value_text' = v_result)
         OR (p_fact->>'field_type' = 'number' AND v_result ~ '^[1-9][0-9]{0,14}$'
             AND (p_fact->>'field_value_number')::numeric = v_result::numeric)) THEN
      RETURN false;
    END IF;
    -- Every labelled invoice number on every page is the same number.
    SELECT count(DISTINCT extraction_authority_private.a2_invoice_number_v1(m[1])) INTO v_count
      FROM jsonb_array_elements(v_pages) p(value)
      CROSS JOIN LATERAL regexp_matches(coalesce(p.value->>'text', ''),
        'invoice[[:space:]]*(?:#|no\.?|number)[[:space:]]*[:=]?[[:space:]]*([A-Za-z0-9][A-Za-z0-9/-]+)', 'gi') m
      WHERE m[1] ~ '[0-9]';
    RETURN v_count = 1;

  ELSIF v_transform = 'invoice_party_name' THEN
    IF v_before ~ '[A-Za-z]$' OR v_after !~ '^[[:blank:]]*(\r?\n|$)'
       OR NOT ((v_key = 'vendor_name' AND (v_prefix ~* '^(vendor|contractor|seller|payee)[[:space:]]*[:-]?[[:space:]]*$'
                  OR v_prefix ~* '^make all checks payable to[[:space:]]+$'))
            OR (v_key = 'client_name'
                  AND v_prefix ~* '^(bill[[:space:]]+to|client|customer|owner|invoice[[:space:]]+to)[[:space:]]*[:-]?[[:space:]]*$')) THEN
      RETURN false;
    END IF;
    v_result := extraction_authority_private.a2_invoice_party_name_v1(v_capture);
    RETURN v_result IS NOT NULL AND p_fact->>'field_type' = 'text' AND p_fact->>'field_value_text' = v_result
      AND jsonb_typeof(v_stored) = 'string' AND v_stored #>> '{}' = v_result;

  ELSIF v_transform = 'invoice_status' THEN
    IF v_key <> 'invoice_status' OR v_before ~ '[A-Za-z]$' OR v_after ~ '^[A-Za-z]'
       OR v_prefix !~* '^(invoice[[:blank:]]+)?status[[:blank:]]*[:-]?[[:blank:]]*$'
       OR lower(v_capture) <> ALL (ARRAY['paid','open','pending','draft','void','unpaid','final']) THEN
      RETURN false;
    END IF;
    v_result := upper(v_capture);
    RETURN p_fact->>'field_type' = 'text' AND p_fact->>'field_value_text' = v_result
      AND jsonb_typeof(v_stored) = 'string' AND v_stored #>> '{}' = v_result;

  ELSIF v_transform = 'labeled_date' THEN
    v_result := extraction_authority_private.a2_any_date_iso(v_capture);
    IF v_result IS NULL OR NOT extraction_authority_private.a2_is_iso_calendar_date(v_result)
       OR p_fact->>'field_type' IS DISTINCT FROM 'date' OR p_fact->>'field_value_date' IS DISTINCT FROM v_result
       OR jsonb_typeof(v_stored) IS DISTINCT FROM 'string' OR v_stored #>> '{}' IS DISTINCT FROM v_result THEN
      RETURN false;
    END IF;
    IF v_key = 'invoice_date' THEN
      RETURN v_before !~ '[A-Za-z]$' AND v_prefix ~* '^invoice[[:blank:]]+date[^0-9A-Za-z\n]{0,16}$';
    ELSIF v_key IN ('period_start', 'service_period_start') THEN
      -- The range's first date: a period label, no date before it, a range after.
      RETURN v_prefix ~* '^[[:space:]]*((service|billing|invoice)[[:space:]]*)?period' AND v_prefix !~ '[0-9]'
        AND v_after ~* '^[[:space:]]*(through|to|-|–|—)[[:space:]]*[0-9A-Za-z]';
    ELSIF v_key IN ('period_end', 'service_period_end', 'period_through') THEN
      -- The range's last date, or a "Through" / "Period Ending" date.
      RETURN (v_prefix ~* '^[[:space:]]*((service|billing|invoice)[[:space:]]*)?period' AND v_prefix ~ '[0-9]'
               AND v_prefix ~* '(through|to|-|–|—)[[:space:]]*$')
          OR (v_before !~ '[A-Za-z0-9_]$'
               AND v_prefix ~* '^(period[[:space:]]+through|period[[:space:]]+ending|through)[^0-9A-Za-z]{0,12}$');
    END IF;
    RETURN false;
  END IF;
  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION extraction_authority_private.a2_restore_ocr_spacing(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_invoice_number_v1(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_invoice_party_name_v1(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_invoice_amount_labels(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_invoice_amount_excluded(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_invoice_claim_proves(jsonb, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- The located-span dispatcher (20261116134000) with the invoice transforms.
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_claim_span_proves(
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
    WHEN 'labeled_amount', 'identifier', 'invoice_number', 'invoice_party_name', 'invoice_status', 'labeled_date' THEN
      RETURN extraction_authority_private.a2_invoice_claim_proves(p_snapshot, p_path, v_claim, p_fact);
    ELSE
      RETURN extraction_authority_private.a2_claim_span_proves_scalar(p_snapshot, p_path, p_ref, p_fact);
  END CASE;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_claim_span_proves(jsonb, jsonb, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- Candidate classification (20261116130000) with the amount-due rule and the
-- producer's withholding reasons; every other branch unchanged.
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
        v_verdict := 'unsupported'; v_reason := 'claim_span_invalid';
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
          AND w.value->>'reason' IN ('claim_label_not_found', 'claim_label_conflict', 'claim_value_differs_from_label',
            'claim_page_unlocated', 'claim_value_incomplete', 'claim_derived_value_unsupported')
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
