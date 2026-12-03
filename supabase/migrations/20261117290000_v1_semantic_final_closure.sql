-- V1 final authority closure (Codex final re-audit: M-01, D-01, M-02, M-03).
-- Withhold-only. Three guards join a2_contract_claim_withholding (the entry
-- point a2_claim_span_proves, the binding trigger, the classifier and the D1
-- guard reach by name) after the existing predicates, which are unchanged:
--
-- M-02 complete monetary token (a2_final_monetary_token_withholding), for the
--   NTE ceiling: an upper-case ISO 4217 code before or after the amount (the
--   same curated list as lib/extraction/money/monetaryExpression.ts; codes that
--   are common English words in capitals are left out), a sign separated from
--   the marker or trailing the amount, and a digit continuing the token after a
--   space ("$50 0000", "$500,000 00") withhold (claim_value_incomplete).
--
-- M-01 / D-01 operative context (a2_final_operative_context_withholding), for
--   the NTE ceiling and the contract dates and parties: the claim is withheld
--   (claim_role_unproven) when
--     - the lead-in of its own sentence or line (up to the claim) is
--       nonbinding, or makes it depend on an approval, execution or condition
--       ("Subject to Board approval:", "When the Board has approved this
--       agreement,", "For discussion purposes only:");
--     - the rest of its own sentence or line is nonbinding or approval-
--       dependent ("(working assumption)", "unless the Board requires
--       approval", ", pending Council approval");
--     - a short heading above it is nonbinding ("DISCUSSION ONLY", "LIST OF
--       POSSIBLE PARTIES", "DRAFT SCHEDULE");
--     - the previous sentence or either of the next two (across a heading line
--       or the page break) refers to the claim and makes it nonbinding or
--       dependent on an approval, execution or condition ("Board approval is
--       required before the cap becomes effective.", "Effect of the date
--       requires Council approval.", "Timing shown is approximate."). A
--       sentence about changing the value ("Any increase of this ceiling
--       requires Council approval.") is a modification mechanism, not a
--       condition of the value, and does not withhold.
--   Approval is never inferred, and no approval record is read or invented.
--
-- M-03 unresolved or competing ceiling (a2_final_competing_ceiling_withholding):
--   another amount offered as an alternative in the claim's own sentence ("…
--   in year 1, or $750,000 in year 2") and a different "maximum (amount)
--   payable" anywhere in the document withhold (claim_value_incomplete).
--
-- Historical generations: verified claim-span candidates the corrected
-- predicate refuses are revoked through the existing ledger (history and
-- evidence kept; nothing re-promoted; regeneration restores service).
SET lock_timeout = '10s';

-- The span a claim reference names, and its page: page text, keyword offset,
-- capture start and end (0-based), page number. NULL when not a page span.
CREATE FUNCTION extraction_authority_private.a2_final_claim_span(p_snapshot jsonb, p_ref text)
RETURNS TABLE (page_text text, kw integer, cs integer, ce integer, page_number integer, source_key text)
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE v_span jsonb;
BEGIN
  IF p_ref IS NULL OR jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,claim_spans}') IS DISTINCT FROM 'array' THEN
    RETURN;
  END IF;
  SELECT c.value INTO v_span FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,claim_spans}') c(value)
   WHERE c.value->>'id' = p_ref LIMIT 1;
  IF v_span IS NULL OR EXISTS (SELECT 1 FROM unnest(ARRAY['page','start','capture_start','capture_end']) k
       WHERE (v_span->>k) IS NULL OR (v_span->>k) !~ '^[0-9]+$') THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT p.value->>'text', (v_span->>'start')::integer,
         (v_span->>'start')::integer + (v_span->>'capture_start')::integer,
         (v_span->>'start')::integer + (v_span->>'capture_end')::integer,
         (v_span->>'page')::integer,
         CASE WHEN jsonb_typeof(v_span->'source_path') = 'array' THEN v_span->'source_path'->>(jsonb_array_length(v_span->'source_path') - 1) END
    FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,page_text}') p(value)
   WHERE p.value->'page_number' = v_span->'page' AND p.value->>'text' IS NOT NULL
   LIMIT 1;
END;
$$;

-- ── M-02 ───────────────────────────────────────────────────────────────────
CREATE FUNCTION extraction_authority_private.a2_final_monetary_token_withholding(p_snapshot jsonb, p_ref text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v record;
  v_before text;
  v_after text;
  v_capture text;
  c_codes constant text := 'AED|AFN|AMD|ANG|AOA|AWG|AZN|BAM|BDT|BGN|BHD|BIF|BWP|BYN|CDF|CLF|CRC|CVE|CZK|DJF|DZD'
    || '|EGP|ERN|ETB|GHS|GIP|GMD|GNF|GTQ|HNL|HRK|HTG|HUF|IDR|ILS|IQD|IRR|ISK|JOD|KES|KGS|KHR|KMF|KPW|KWD|KZT|LBP|LKR'
    || '|LSL|LYD|MDL|MGA|MKD|MMK|MNT|MRU|MUR|MVR|MWK|MYR|MZN|NGN|NIO|NPR|OMR|PAB|PGK|PHP|PKR|PLN|PYG|QAR|RON|RSD|RUB'
    || '|RWF|SAR|SCR|SDG|SHP|SLE|SLL|SSP|STN|SYP|SZL|THB|TJS|TMT|TND|TZS|UAH|UGX|UYU|UZS|VES|VND|VUV|WST|XAF|XOF|XPF'
    || '|YER|ZMW|ZWL';
BEGIN
  SELECT * INTO v FROM extraction_authority_private.a2_final_claim_span(p_snapshot, p_ref);
  IF v.page_text IS NULL OR v.source_key IS DISTINCT FROM 'nte_amount' OR v.ce > length(v.page_text) OR v.cs >= v.ce THEN
    RETURN NULL;
  END IF;
  v_capture := substr(v.page_text, v.cs + 1, v.ce - v.cs);
  -- The text up to the marker ("$" and any attached prefix) and after the capture.
  v_before := regexp_replace(left(v.page_text, v.cs), '[A-Za-z]{0,3}\$[[:space:]]*$', '');
  v_after := substr(v.page_text, v.ce + 1, 32);
  -- A digit continuing the token after a space (integer tokens).
  IF v_capture !~ '\.' AND v_after ~ '^[[:space:] ]+[0-9]' THEN RETURN 'claim_value_incomplete'; END IF;
  -- A sign separated from the marker, or trailing the amount.
  IF v_before ~ '(^|[^0-9A-Za-z])[-−–—][[:space:]]+$' OR v_after ~ '^[-−–—]([^0-9]|$)' THEN
    RETURN 'claim_value_incomplete';
  END IF;
  -- An ISO 4217 code before the marker or after the amount (upper case only).
  IF v_before ~ ('(^|[^A-Za-z])(' || c_codes || ')[[:space:]]*$')
     OR v_after ~ ('^[[:space:]]*\(?(' || c_codes || ')([^A-Za-z]|$)') THEN
    RETURN 'claim_value_incomplete';
  END IF;
  RETURN NULL;
END;
$$;

-- ── M-01 / D-01 ────────────────────────────────────────────────────────────
CREATE FUNCTION extraction_authority_private.a2_final_qualifies(p_sentence text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  -- Nonbinding, or dependent on an approval / execution / condition.
  SELECT coalesce(
    p_sentence ~* ('\y(discussion|working[[:space:]]+assumptions?|assum(ed|ption|ptions)|approximate(ly)?|approx|estimates?'
      || '|estimated|tentative|tbd|to[[:space:]]+be[[:space:]]+(determined|confirmed|agreed)|possible|potential|proposed'
      || '|illustrat[a-z]*|hypothetical|placeholder|indicative|non-?binding|not[[:space:]]+binding|preliminary|draft'
      || '|sample|example)\y')
    OR (p_sentence ~* ('\y(approv(al|als|e|es|ed|ing)|ratif(y|ies|ied|ication)|consent|authori[sz](ation|e|ed)'
          || '|sign[[:space:]-]?off|countersign[a-z]*|execution|executed|adopt(ion|ed))\y')
        AND p_sentence ~* ('\y(required|requires|require|subject[[:space:]]+to|pending|contingent|conditional|conditioned'
          || '|until|before|upon|after|following|once|when|if|unless|only|effective|effect)\y'))
    OR p_sentence ~* ('\y(subject[[:space:]]+to|contingent[[:space:]]+(up)?on|conditional[[:space:]]+(up)?on)\y'
      || '|\y(take|takes|taking)[[:space:]]+effect\y|\y(becomes?|become|only)[[:space:]]+effective\y'), false)
$$;

CREATE FUNCTION extraction_authority_private.a2_final_modification(p_sentence text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  -- A sentence about changing the value (a modification mechanism).
  SELECT coalesce(p_sentence ~* ('\y(increases?|changes?|modifications?|amendments?|adjustments?|extensions?|renewals?'
      || '|reductions?)[[:space:]]+(of|to|in)[[:space:]]+(this|that|the|such|said|its)\y'
      || '|\yto[[:space:]]+(increase|exceed|change|modify|amend|adjust|extend|renew|reduce)\y'
      || '|\yexceed(ing)?[[:space:]]+(this|that|the|such|said)\y'), false)
$$;

CREATE FUNCTION extraction_authority_private.a2_final_refers(p_sentence text, p_class text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(CASE p_class
    WHEN 'ceiling' THEN p_sentence ~* ('\y(this|that|the|such|said|above|foregoing|stated|its)[[:space:]]+([[:alpha:]-]+[[:space:]]+){0,2}'
        || '(ceiling|cap|limit|limitation|amount|sum|maximum|figure|compensation|price|nte|terms)\y'
        || '|\y(terms|amount|figure|ceiling)[[:space:]]+(above|stated|shown)\y')
    WHEN 'date' THEN p_sentence ~* ('\y(this|that|the|such|said|above|stated|these|those)[[:space:]]+([[:alpha:]-]+[[:space:]]+){0,2}'
        || '(dates?|term|period|timing|schedule|deadline)\y|^[^[:alnum:]]*(timing|dates?|schedule)\y'
        || '|\y(timing|dates?|schedule)[[:space:]]+(shown|above|stated|listed)\y')
    WHEN 'party' THEN p_sentence ~* ('\y(this|that|the|such|said|above|listed|named|these|those)[[:space:]]+([[:alpha:]-]+[[:space:]]+){0,2}'
        || '(owner|contractor|party|parties|vendor|entity|entities|names?)\y')
  END, false)
$$;

CREATE FUNCTION extraction_authority_private.a2_final_operative_context_withholding(
  p_snapshot jsonb, p_path jsonb, p_ref text
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v record;
  v_class text;
  v_pre text;
  v_lead text;
  v_tail text;
  v_before text;
  v_prev text;
  v_rest text;
  v_next text;
  v_above text;
  v_line text;
  v_count integer;
BEGIN
  SELECT * INTO v FROM extraction_authority_private.a2_final_claim_span(p_snapshot, p_ref);
  IF v.page_text IS NULL OR v.ce > length(v.page_text) OR v.kw > v.cs THEN RETURN NULL; END IF;
  v_class := CASE
    WHEN v.source_key = 'nte_amount' THEN 'ceiling'
    WHEN v.source_key IN ('contract_date', 'executed_date', 'effective_date', 'expiration_date', 'term_start_date',
      'term_end_date') THEN 'date'
    WHEN v.source_key IN ('owner_name', 'contractor_name', 'vendor_name') THEN 'party'
  END;
  IF v_class IS NULL THEN RETURN NULL; END IF;

  -- Lead-in: the claim's own sentence or line, up to the claim.
  v_pre := left(v.page_text, v.kw);
  v_lead := coalesce(substring(v_pre FROM '([^.;!?\n]*)$'), '');
  IF extraction_authority_private.a2_final_qualifies(v_lead) THEN RETURN 'claim_role_unproven'; END IF;
  -- The rest of the claim's own sentence or line.
  v_tail := coalesce(substring(substr(v.page_text, v.ce + 1) FROM '^([^.;!?\n]*)'), '');
  IF extraction_authority_private.a2_final_qualifies(v_tail)
     AND NOT extraction_authority_private.a2_final_modification(v_tail) THEN
    RETURN 'claim_role_unproven';
  END IF;
  -- Short headings above the claim's line (up to five lines without end punctuation).
  v_above := regexp_replace(left(v_pre, length(v_pre) - length(v_lead)), '[[:space:]]+$', '');
  FOR i IN 1..5 LOOP
    EXIT WHEN v_above = '';
    v_line := coalesce(substring(v_above FROM '[^\n]*$'), '');
    EXIT WHEN length(v_line) > 80 OR v_line ~ '[.;!?]["''”’)]*[[:space:]]*$';
    IF extraction_authority_private.a2_final_qualifies(v_line) THEN RETURN 'claim_role_unproven'; END IF;
    v_above := regexp_replace(left(v_above, length(v_above) - length(v_line)), '[[:space:]]+$', '');
  END LOOP;
  -- The previous sentence.
  v_before := regexp_replace(left(v_pre, length(v_pre) - length(v_lead)), '[[:space:]]+$', '');
  v_prev := coalesce(substring(v_before FROM '([^.;!?\n]*[.;!?]?)$'), '');
  IF extraction_authority_private.a2_final_refers(v_prev, v_class)
     AND extraction_authority_private.a2_final_qualifies(v_prev)
     AND NOT extraction_authority_private.a2_final_modification(v_prev) THEN
    RETURN 'claim_role_unproven';
  END IF;
  -- The next two sentences, across heading lines and the page break.
  v_rest := substr(v.page_text, v.ce + length(v_tail) + 1);
  IF v_rest ~ '^[^[:alnum:]]*$' THEN
    SELECT p.value->>'text' INTO v_rest
      FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,page_text}') p(value)
     WHERE (p.value->>'page_number') ~ '^[0-9]+$' AND (p.value->>'page_number')::integer = v.page_number + 1 LIMIT 1;
  END IF;
  v_rest := coalesce(v_rest, '');
  v_count := 0;
  WHILE v_count < 2 LOOP
    v_rest := regexp_replace(v_rest, '^[].!?;"''”’)[:space:]]+', '');
    -- Skip heading lines (short, no end punctuation).
    WHILE v_rest ~ '^[^\n.;!?]{1,60}\n' LOOP
      v_rest := regexp_replace(v_rest, '^[^\n.;!?]{1,60}\n[[:space:]]*', '');
    END LOOP;
    EXIT WHEN v_rest = '';
    v_next := coalesce(substring(v_rest FROM '^([^.;!?\n]*[.;!?]?)'), '');
    EXIT WHEN v_next = '';
    IF extraction_authority_private.a2_final_refers(v_next, v_class)
       AND extraction_authority_private.a2_final_qualifies(v_next)
       AND NOT extraction_authority_private.a2_final_modification(v_next) THEN
      RETURN 'claim_role_unproven';
    END IF;
    v_rest := substr(v_rest, length(v_next) + 1);
    v_count := v_count + 1;
  END LOOP;
  RETURN NULL;
END;
$$;

-- ── M-03 ───────────────────────────────────────────────────────────────────
CREATE FUNCTION extraction_authority_private.a2_final_competing_ceiling_withholding(
  p_snapshot jsonb, p_ref text, p_fact jsonb
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v record;
  v_tail text;
  v_claim numeric;
  v_text text;
  v_m text[];
  v_digits text;
BEGIN
  SELECT * INTO v FROM extraction_authority_private.a2_final_claim_span(p_snapshot, p_ref);
  IF v.page_text IS NULL OR v.source_key IS DISTINCT FROM 'nte_amount' OR v.ce > length(v.page_text) THEN RETURN NULL; END IF;
  -- Another amount offered as an alternative in the claim's own sentence.
  v_tail := coalesce(substring(substr(v.page_text, v.ce + 1) FROM '^([^.;!?\n]*)'), '');
  IF v_tail ~ '\$[[:space:]]*[0-9]'
     AND (v_tail ~* '\y(or|and|then|thereafter|respectively|alternatively)\y'
       OR v_tail ~* '\y(in|for|during)[[:space:]]+(the[[:space:]]+)?(year|phase|period|term|fiscal|extended|renewal)\y') THEN
    RETURN 'claim_value_incomplete';
  END IF;
  -- A different "maximum (amount) payable" anywhere in the document.
  IF p_fact->>'field_value_number' IS NULL OR (p_fact->>'field_value_number') !~ '^-?[0-9]+(\.[0-9]+)?$' THEN RETURN NULL; END IF;
  v_claim := (p_fact->>'field_value_number')::numeric;
  FOR v_text IN SELECT coalesce(p.value->>'text', '')
      FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,page_text}') p(value) LOOP
    FOR v_m IN SELECT m FROM regexp_matches(v_text,
        '\ymaximum[[:space:]]+(?:total[[:space:]]+)?(?:amount[[:space:]]+)?payable\y[^$]{0,120}\$[[:space:]]*([0-9,]+(?:\.[0-9]{1,2})?)', 'gi') m LOOP
      v_digits := replace(regexp_replace(v_m[1], ',+$', ''), ',', '');
      IF v_digits !~ '^[0-9]+(\.[0-9]+)?$' OR v_digits::numeric IS DISTINCT FROM v_claim THEN
        RETURN 'claim_value_incomplete';
      END IF;
    END LOOP;
  END LOOP;
  RETURN NULL;
END;
$$;

-- ── The entry point: the existing predicates, then the final guards ────────
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_contract_claim_withholding(
  p_snapshot jsonb, p_path jsonb, p_ref text, p_fact jsonb
) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(
    extraction_authority_private.a2_monetary_claim_withholding(p_snapshot, p_ref, p_fact),
    extraction_authority_private.a2_nte_role_withholding(p_snapshot, p_ref),
    extraction_authority_private.a2_contract_claim_withholding_d1(p_snapshot, p_path, p_ref, p_fact),
    extraction_authority_private.a2_claim_applicability_withholding(p_snapshot, p_path, p_ref),
    extraction_authority_private.a2_final_monetary_token_withholding(p_snapshot, p_ref),
    extraction_authority_private.a2_final_competing_ceiling_withholding(p_snapshot, p_ref, p_fact),
    extraction_authority_private.a2_final_operative_context_withholding(p_snapshot, p_path, p_ref))
$$;

REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_claim_span(jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_monetary_token_withholding(jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_qualifies(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_modification(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_refers(text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_operative_context_withholding(jsonb, jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_competing_ceiling_withholding(jsonb, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- Generations that verified a claim-span candidate the current rules refuse
-- (upgrade scan; rows and evidence kept; a ledgered generation stays as recorded).
INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
SELECT g.id, array_agg(DISTINCT c.fact->>'field_key' ORDER BY c.fact->>'field_key'),
       '20261117290000_v1_semantic_final_closure'
  FROM public.source_output_generations g
  JOIN public.document_extraction_publications p ON p.id = g.publication_id
  JOIN public.source_output_generation_candidates c ON c.generation_id = g.id
 WHERE g.owner = 'normalization' AND g.status IN ('complete', 'evidence_qualified_partial')
   AND c.evidence_verdict = 'verified' AND c.evidence_ref IS NOT NULL
   AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE
         WHEN jsonb_typeof(p.preferred_payload_snapshot #> '{extraction,evidence_v1,claim_spans}') = 'array'
         THEN p.preferred_payload_snapshot #> '{extraction,evidence_v1,claim_spans}' ELSE '[]'::jsonb END) s(value)
         WHERE s.value->>'id' = c.evidence_ref)
   AND NOT coalesce(extraction_authority_private.a2_claim_span_proves(
         p.preferred_payload_snapshot, c.source_path, c.evidence_ref, c.fact), false)
 GROUP BY g.id
ON CONFLICT (generation_id) DO NOTHING;

RESET lock_timeout;
