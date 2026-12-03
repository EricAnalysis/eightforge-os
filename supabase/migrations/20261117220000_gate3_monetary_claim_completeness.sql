-- Gate 3 F-3 database hardening: a monetary claim proof verifies only the
-- complete source monetary expression (V1 integration, 2026-11-20).
--
-- Defect (docs/audits/authority-integrity-b1b2-2026-11-18, residual risk 1).
-- The `decimal` transform (evidence_v1 nte_amount) and the invoice
-- `labeled_amount` transform replay only the captured digits. A span over
-- "1.5" in "$1.5 million" therefore VERIFIED nte_amount = 1.5: the producer
-- fix (monetary_expression@1, lib/extraction/money/monetaryExpression.ts) was
-- the only guard, and any payload published by pre-fix code stayed
-- verifiable.
--
-- Rule. A located `decimal` or `labeled_amount` proof that already replays
-- (a2_claim_span_proves_formal) is additionally withheld when the source text
-- around the capture shows the capture is not the whole amount, mirroring the
-- closed sets of monetary_expression@1:
--   - grouping: the digits are plain ("1500000.00") or correctly grouped
--     ("1,500,000"); otherwise claim_value_incomplete;
--   - truncation: a digit (or "digit." / "digit,") right before, or a digit
--     (or ".digit" / ",digit") right after the capture: claim_value_incomplete;
--   - magnitude: a following thousand / million / billion, or an attached
--     upper-case K / M (the supported magnitudes) is a scaled amount that no
--     transform replays: claim_derived_value_unsupported (the producer's own
--     reason for a scaled value). Any other magnitude marker (trillion, mm,
--     MM, mil, mln, mn, bn, B, attached m / k): claim_value_incomplete;
--   - currency: a letter prefix other than "US" on the "$" ("CA$"), or a
--     following foreign currency code: claim_value_incomplete;
-- and, for the NTE ceiling (`decimal` on evidence_v1 nte_amount) only:
--   - non-amounts: a following duration, percentage or quantity unit:
--     claim_value_incomplete (invoice labels are bound by 20261117130000; a
--     following column header there is not evidence of a non-amount);
--   - per-unit rates ("per hour", "/ton", "each"): claim_value_incomplete;
--   - qualifiers (proposed, estimated, approximate(ly), approx, anticipated,
--     projected, requested, tentative right before the keyword, or those words
--     and about / around between the keyword and the amount):
--     claim_value_incomplete;
--   - conflicts: every not-to-exceed / NTE / maximum amount|contract|price
--     amount on every page that is not a unit rate or a non-amount must state
--     the claimed value (after a supported magnitude); a different or
--     unreadable one withholds (claim_value_incomplete). This is stricter than
--     the producer, which ignores qualified amounts: a qualified competing
--     ceiling also withholds here. There is no precedence between ceilings.
-- When the capture ends its page, the next page's text is read as what
-- follows (the producer joins pages).
--
-- Like 20261117190000..20261117210000 it can only withhold. The D1 function is
-- kept byte-for-byte by renaming it; the new a2_contract_claim_withholding
-- returns the monetary reason first, then the D1 reason. The wrapper
-- (a2_claim_span_proves), the classifier (a2_record_candidates), the binding
-- trigger (validate_a2_claim_candidate) and the D1 guard already call these
-- functions by name, so every write path is covered without re-creating them.
-- A later re-creation of a2_contract_claim_withholding must keep the monetary
-- call: verify-gate3-monetary-claim-completeness.sql fails without it.
--
-- Scaled verification ("$1.5 million" -> 1500000) stays unsupported in V1: it
-- needs a scaled transform mirrored in TS and SQL under its own decision.
--
-- Generations verified under the pre-fix rule are revoked through the
-- existing D1 ledger (extraction_authority_private.a2_d1_revoked_generations):
-- the guarded readers already treat a ledgered generation as stale. Rows and
-- evidence are kept (history); regeneration restores service under the
-- current rules. A generation already in the ledger stays as recorded.
-- No table or constraint change.
SET lock_timeout = '10s';

-- Why a located monetary capture is not the complete amount it claims, or
-- NULL when it is (or the reference is not a monetary claim span).
CREATE FUNCTION extraction_authority_private.a2_monetary_claim_withholding(
  p_snapshot jsonb, p_ref text, p_fact jsonb
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_pages jsonb := p_snapshot #> '{extraction,evidence_v1,page_text}';
  v_span jsonb;
  v_transform text;
  v_page text;
  v_next text;
  v_cs integer;
  v_ce integer;
  v_capture text;
  v_digits text;
  v_before text;
  v_after text;
  v_marker_before text;
  v_quote_pre text;
  v_prefix text;
  v_is_nte boolean;
  v_claim numeric;
  v_m text[];
  v_amount numeric;
  v_tail text;
  v_text text;
  v_cursor integer;
  v_pos integer;
  -- monetary_expression@1 closed sets (ARE syntax).
  c_qualifier constant text :=
    'proposed|estimated|approximately|approximate|approx|anticipated|projected|requested|tentative';
  c_non_amount constant text :=
    '^[[:space:]]*(%|((calendar|working|business)[[:space:]]+)?(days?|weeks?|months?|years?|hours?|percent|tons?|cubic|cy|miles?|loads?)\y)';
  c_unit_rate constant text :=
    '^[[:space:]]*(per\y|/[[:space:]]*[A-Za-z]|each\y|hourly\y|an?[[:space:]]+(hour|ton|load|mile|yard|day|week|month|unit)\y)';
  c_unsupported_magnitude constant text :=
    '^([[:space:]]*(trillion|mil|mill|mln|mn|bn|mm)\.?(?![A-Za-z])|(MM|BN|B|m|k)(?![A-Za-z0-9]))';
BEGIN
  IF p_ref IS NULL
     OR jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,claim_spans}') IS DISTINCT FROM 'array' THEN
    RETURN NULL;
  END IF;
  SELECT c.value INTO v_span
    FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,claim_spans}') c(value)
    WHERE c.value->>'id' = p_ref LIMIT 1;
  v_transform := v_span->>'transform';
  IF v_transform IS NULL OR v_transform NOT IN ('decimal', 'labeled_amount') THEN
    RETURN NULL;
  END IF;
  -- From here the reference is a monetary claim: fail closed when unreadable.
  IF jsonb_typeof(v_pages) IS DISTINCT FROM 'array'
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['page','start','capture_start','capture_end']) k
       WHERE (v_span->>k) IS NULL OR (v_span->>k) !~ '^[0-9]+$') THEN
    RETURN 'claim_value_incomplete';
  END IF;
  SELECT p.value->>'text' INTO v_page FROM jsonb_array_elements(v_pages) p(value)
    WHERE p.value->'page_number' = v_span->'page' LIMIT 1;
  IF v_page IS NULL THEN RETURN 'claim_value_incomplete'; END IF;
  v_cs := (v_span->>'start')::integer + (v_span->>'capture_start')::integer;
  v_ce := (v_span->>'start')::integer + (v_span->>'capture_end')::integer;
  IF v_ce > length(v_page) OR v_cs >= v_ce THEN RETURN 'claim_value_incomplete'; END IF;
  v_capture := substr(v_page, v_cs + 1, v_ce - v_cs);
  v_before := left(v_page, v_cs);
  v_after := substr(v_page, v_ce + 1);
  IF v_after ~ '^[[:space:]]*$' THEN
    SELECT p.value->>'text' INTO v_next FROM jsonb_array_elements(v_pages) p(value)
      WHERE (p.value->>'page_number') ~ '^[0-9]+$'
        AND (p.value->>'page_number')::integer = (v_span->>'page')::integer + 1 LIMIT 1;
    v_after := v_after || E'\n\n' || coalesce(v_next, '');
  END IF;
  v_is_nte := v_transform = 'decimal'
    AND v_span->'source_path' = '["extraction","evidence_v1","structured_fields","nte_amount"]'::jsonb;

  -- Grouping (a "$" and blanks may lead a decimal capture; trailing commas are
  -- not part of the amount).
  v_digits := regexp_replace(regexp_replace(v_capture, '^\$?[[:space:]]*', ''), ',+$', '');
  IF v_digits !~ '^[0-9]{1,3}(,[0-9]{3})+(\.[0-9]+)?$' AND v_digits !~ '^[0-9]+(\.[0-9]+)?$' THEN
    RETURN 'claim_value_incomplete';
  END IF;
  -- Truncation.
  IF v_before ~ '[0-9][.,]?$' OR v_after ~ '^([0-9]|[.,][0-9])' THEN
    RETURN 'claim_value_incomplete';
  END IF;
  -- Magnitude: supported (scaled, unreplayable) before unsupported.
  IF v_after ~* '^[[:space:]]*(thousand|million|billion)(?![A-Za-z])' OR v_after ~ '^(K|M)(?![A-Za-z0-9/&-])' THEN
    RETURN 'claim_derived_value_unsupported';
  END IF;
  IF v_after ~* c_unsupported_magnitude THEN
    RETURN 'claim_value_incomplete';
  END IF;
  -- Currency.
  v_marker_before := CASE WHEN v_capture ~ '^\$' THEN v_before || '$' ELSE v_before END;
  v_prefix := substring(v_marker_before FROM '(?:^|[^A-Za-z])([A-Z]{1,3})\$[[:space:]]*$');
  IF (v_prefix IS NOT NULL AND v_prefix <> 'US')
     OR v_after ~ '^[[:space:]]*(CAD|AUD|NZD|MXN|EUR|GBP|CDN|HKD|SGD|JPY|CHF)\y' THEN
    RETURN 'claim_value_incomplete';
  END IF;
  IF NOT v_is_nte THEN RETURN NULL; END IF;

  -- NTE ceiling only: non-amounts, unit rates, qualifiers, conflicting ceilings.
  IF v_after ~* c_non_amount OR v_after ~* c_unit_rate THEN RETURN 'claim_value_incomplete'; END IF;
  v_quote_pre := left(coalesce(v_span->>'quote', ''), (v_span->>'capture_start')::integer);
  IF v_quote_pre ~* ('\y(' || c_qualifier || '|about|around)\y')
     OR right(left(v_page, (v_span->>'start')::integer), 160) ~* ('\y(' || c_qualifier
        || ')[[:space:]]+((the|an?|total|overall|contract|maximum|revised|new)[[:space:]]+){0,3}$') THEN
    RETURN 'claim_value_incomplete';
  END IF;
  IF p_fact->>'field_value_number' IS NULL OR (p_fact->>'field_value_number') !~ '^-?[0-9]+(\.[0-9]+)?$' THEN
    RETURN 'claim_value_incomplete';
  END IF;
  v_claim := (p_fact->>'field_value_number')::numeric;
  -- Each ceiling match in page order; the text after it is read from the page
  -- (a cursor, so reading it never consumes the next match).
  FOR v_text IN SELECT coalesce(p.value->>'text', '') FROM jsonb_array_elements(v_pages) p(value) LOOP
  v_cursor := 1;
  FOR v_m IN
    SELECT m FROM regexp_matches(v_text,
        '(\y(not[[:space:]-]+(to[[:space:]-]+)?exceed|nte|maximum[[:space:]]+(amount|contract|price))\y'
        || '[^$]{0,120}\$[[:space:]]*([0-9,]+(\.[0-9]{1,2})?))', 'gi') m
  LOOP
    v_pos := strpos(substr(v_text, v_cursor), v_m[1]) + v_cursor - 1;
    v_cursor := v_pos + length(v_m[1]);
    v_tail := substr(v_text, v_cursor, 40);
    CONTINUE WHEN v_tail ~* c_unit_rate OR v_tail ~* c_non_amount;
    v_digits := regexp_replace(v_m[5], ',+$', '');
    IF (v_digits !~ '^[0-9]{1,3}(,[0-9]{3})+(\.[0-9]+)?$' AND v_digits !~ '^[0-9]+(\.[0-9]+)?$')
       OR v_tail ~ '^([0-9]|[.,][0-9])' OR v_tail ~* c_unsupported_magnitude
         AND NOT (v_tail ~ '^(K|M)(?![A-Za-z0-9/&-])') THEN
      RETURN 'claim_value_incomplete';
    END IF;
    v_amount := replace(v_digits, ',', '')::numeric;
    IF v_tail ~* '^[[:space:]]*thousand(?![A-Za-z])' OR v_tail ~ '^K(?![A-Za-z0-9/&-])' THEN
      v_amount := v_amount * 1000;
    ELSIF v_tail ~* '^[[:space:]]*million(?![A-Za-z])' OR v_tail ~ '^M(?![A-Za-z0-9/&-])' THEN
      v_amount := v_amount * 1000000;
    ELSIF v_tail ~* '^[[:space:]]*billion(?![A-Za-z])' THEN
      v_amount := v_amount * 1000000000;
    END IF;
    IF v_amount IS DISTINCT FROM v_claim THEN RETURN 'claim_value_incomplete'; END IF;
  END LOOP;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_monetary_claim_withholding(jsonb, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

ALTER FUNCTION extraction_authority_private.a2_contract_claim_withholding(jsonb, jsonb, text, jsonb)
  RENAME TO a2_contract_claim_withholding_d1;

-- The semantic withholding the wrapper and classifier call by name: the
-- monetary reason first, then the D1 reason (20261117210000, unchanged).
CREATE FUNCTION extraction_authority_private.a2_contract_claim_withholding(
  p_snapshot jsonb, p_path jsonb, p_ref text, p_fact jsonb
) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(
    extraction_authority_private.a2_monetary_claim_withholding(p_snapshot, p_ref, p_fact),
    extraction_authority_private.a2_contract_claim_withholding_d1(p_snapshot, p_path, p_ref, p_fact))
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_contract_claim_withholding(jsonb, jsonb, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- Generations verified under the digits-only rule (upgrade scan; history kept).
INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
SELECT g.id, array_agg(DISTINCT c.fact->>'field_key' ORDER BY c.fact->>'field_key'),
       '20261117220000_gate3_monetary_claim_completeness'
  FROM public.source_output_generations g
  JOIN public.document_extraction_publications p ON p.id = g.publication_id
  JOIN public.source_output_generation_candidates c ON c.generation_id = g.id
 WHERE g.owner = 'normalization' AND g.status IN ('complete', 'evidence_qualified_partial')
   AND c.evidence_verdict = 'verified' AND c.evidence_ref IS NOT NULL
   AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE
         WHEN jsonb_typeof(p.preferred_payload_snapshot #> '{extraction,evidence_v1,claim_spans}') = 'array'
         THEN p.preferred_payload_snapshot #> '{extraction,evidence_v1,claim_spans}' ELSE '[]'::jsonb END) s(value)
         WHERE s.value->>'id' = c.evidence_ref AND s.value->>'transform' IN ('decimal', 'labeled_amount'))
   AND NOT coalesce(extraction_authority_private.a2_claim_span_proves(
         p.preferred_payload_snapshot, c.source_path, c.evidence_ref, c.fact), false)
 GROUP BY g.id
ON CONFLICT (generation_id) DO NOTHING;

RESET lock_timeout;
