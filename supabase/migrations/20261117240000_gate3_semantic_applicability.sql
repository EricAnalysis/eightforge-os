-- V1 authority remediation (Codex audit 2026-11-23: D-01, M-01, M-02, M-03).
-- Withhold-only: every change can only turn a verified claim into a pending
-- one; none creates a verified fact. No table, constraint or grant change.
--
-- D-01. A located date or party whose label binds (20261117210000) still
-- verified when the text around it says the value is not the contract's:
-- "Expiration date: March 14, 2030 does not apply.", "Proposed expiration
-- date: ...", "Contractor: Blue Example LLC / This is the bidder listed for
-- comparison only.". The effective date (evidence_v1 term_start_date, also
-- term_end_date) was outside D1 entirely. a2_claim_applicability_withholding
-- withholds (claim_role_unproven) a contract date or party when
--   - its label clause (same line, same sentence, before the value) carries a
--     nonbinding qualifier: proposed, tentative, draft, estimated, anticipated,
--     projected, example, sample, former, prior, previous, original,
--     comparison, alternate, alternative, quoted, hypothetical, illustrative,
--     requested, pending, superseded, prospective; or
--   - the rest of its sentence on that line, or the next sentence of the same
--     paragraph when that sentence refers back to it (this / that / such /
--     these / those / it / the above|foregoing|said|listed), states that it is
--     inapplicable or nonbinding: does not apply, not applicable, differs
--     from, for comparison, comparison only, for reference|illustration|
--     information only, subject to ... approval|ratification|adoption|
--     confirmation, if approved, pending ... approval|ratification|adoption|
--     execution, not binding, nonbinding, proposed, tentative, draft,
--     hypothetical, placeholder, superseded, void, no longer, to be
--     determined, TBD.
-- It runs after the D1 reason, so every existing D1 reason is unchanged.
--
-- M-01. The NTE role rule (20261117230000) accepted a compensation subject
-- and an agreement scope anywhere in the sentence, cut sentences at
-- abbreviations ("Sec. 4"), and ignored following conditions. The rule is
-- re-created with three changes; everything else is byte-for-byte:
--   1. the compensation subject must be in the claim's own clause: the text
--      from the last , ; : or and / but / or / whereas / while before the
--      keyword, through the keyword and amount, to the next such boundary;
--   2. disqualifiers and qualifiers are read over a LONGER sentence: periods
--      of abbreviations (Sec., No., Art., Inc., Co., single letters, ...) and
--      boundaries not followed by an upper-case letter or quote are not
--      sentence ends there. The shorter sentence still bounds the scope and
--      subject, so each change can only withhold;
--   3. it withholds a qualified or conditional amount: a forward-looking
--      qualifier before the amount in that sentence (proposed, tentative,
--      estimated, anticipated, projected, quoted, draft, hypothetical,
--      illustrative, approximate(ly), approx, for example, sample), a
--      historical subject (prior / previous / former / original / historical
--      / old ... compensation|payment|fee|amount|price|sum|value|ceiling|NTE),
--      "was" / "were" in the clause, or a following condition (if ...
--      approved|adopted|executed|ratified|awarded|accepted, subject to ...
--      approval|ratification|adoption|acceptance, upon approval|adoption|
--      ratification, proposed, pending, contingent, tentative, estimated,
--      anticipated, projected, draft);
-- and deposits, bonds, bonding and escrow join the disqualifiers.
--
-- M-02. 20261117220000 is re-created with these changes; everything else is
-- byte-for-byte:
--   - a lower-case currency prefix ("cad$") is ambiguous as well: an upper-case
--     prefix other than US, or a known currency prefix in any case
--     (CA, C, A, AU, NZ, HK, S, SG, MX, NT, R, CAD, AUD, NZD, HKD, SGD, MXN,
--     CDN), withholds; a following foreign code is read in any case;
--   - "T" (trillion) and "tn" join the unsupported magnitudes;
--   - for the NTE ceiling only: any other letter attached to the amount
--     ("$1.5T", "$500,000X") except "USD", and a range ("$10,000-$20,000",
--     "$10,000 to $20,000", "between $10,000 and $20,000", from either end),
--     withhold (claim_value_incomplete);
--   - the conflict scan also reads "capped at", "cap of", "maximum of",
--     "not|no more than" and a bare "exceed".
-- M-03. The conflict scan compared every amount. An amount whose own (long)
-- sentence carries an NTE disqualifier (a civil penalty, a deposit, an
-- insurance limit, ...) is not a competing ceiling and is skipped. Any other
-- differing amount (qualified or not, with or without a subject) still
-- withholds, as before.
--
-- Same mechanics as 20261117220000/230000: the semantic withholding wrapper is
-- re-created (monetary reason, NTE role reason, D1 reason, then the
-- applicability reason), so the claim-span wrapper, classifier, binding
-- trigger and D1 guard reach the rules by name. Generations holding a
-- verified claim-span candidate that the current rules refuse are revoked
-- through the existing ledger (history kept; regeneration restores service).
SET lock_timeout = '10s';

-- The long sentence (M-01 change 2): abbreviation periods are masked (same
-- length) and only a boundary followed by an upper-case letter or a quote
-- ends a sentence. a2_nte_long_pre is the text before 0-based offset p_at
-- (at most 600 characters), a2_nte_long_post the text after it (at most 255).
CREATE FUNCTION extraction_authority_private.a2_nte_masked(p_page text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT regexp_replace(p_page,
    '\m(secs?|nos?|arts?|inc|co|corp|ltd|llc|st|mr|mrs|ms|dr|vs|ord|res|paras?|ch|vol|figs?|ex|exh|approx|etc|jr|sr|dept|govt|ave|blvd|rd|[A-Za-z])\.',
    '\1_', 'gi')
$$;
CREATE FUNCTION extraction_authority_private.a2_nte_long_pre(p_page text, p_at integer)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT substr(p_page, p_at - length(m.pre) + 1, length(m.pre))
  FROM (SELECT regexp_replace(right(left(extraction_authority_private.a2_nte_masked(p_page), p_at), 600),
    '^.*([.!?;][[:space:]]+(?=[A-Z"''“‘(\[])|\n[[:space:]]*\n)', '') AS pre) m
$$;
CREATE FUNCTION extraction_authority_private.a2_nte_long_post(p_page text, p_at integer)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT substr(p_page, p_at + 1, length(m.post))
  FROM (SELECT coalesce(substring(substr(extraction_authority_private.a2_nte_masked(p_page), p_at + 1)
    FROM '^(.{0,255}?)(?:[.!?;](?:[[:space:]]+(?=[A-Z"''“‘(\[])|[[:space:]]*$)|\n[[:space:]]*\n|$)'),
    left(substr(p_page, p_at + 1), 255)) AS post) m
$$;

-- M-03 / M-01: the NTE amount at [p_cs, p_ce) of p_page (keyword at p_kw;
-- 0-based offsets) bounds something other than the agreement's compensation,
-- read over the long sentence.
CREATE FUNCTION extraction_authority_private.a2_nte_sentence_disqualified(
  p_page text, p_kw integer, p_cs integer, p_ce integer
) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT s.v ~* ('\y(penalt[a-z]*|fines?|fined|punish[a-z]*|imprison[a-z]*|misdemeanor|felony|damages|liquidated'
        || '|deductibles?|insurance|coverage|liabilit[a-z]*|indemn[a-z]*|retainage|interest|bids?|bidding'
        || '|purchases?|procure[a-z]*|thresholds?|(change|task|work|purchase|delivery)[[:space:]]+orders?'
        || '|travel|expenses?|mobiliz[a-z]*|subcontract[a-z]*|statut[a-z]*|ordinances?'
        || '|deposits?|bonds?|bonding|escrow'
        || '|per[[:space:]]+(day|diem|occurrence|claim|violation|incident|event))\y')
     OR s.v ~ '(§|F\.[[:space:]]?S\.|U\.[[:space:]]?S\.[[:space:]]?C)'
  FROM (SELECT extraction_authority_private.a2_nte_long_pre(p_page, least(p_kw, p_cs))
      || substr(p_page, least(p_kw, p_cs) + 1, p_ce - least(p_kw, p_cs))
      || extraction_authority_private.a2_nte_long_post(p_page, p_ce) AS v) s
$$;

-- 20261117230000's a2_nte_role_withholding with the three marked M-01 changes.
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_nte_role_withholding(p_snapshot jsonb, p_ref text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_span jsonb;
  v_page text;
  v_cs integer;
  v_ce integer;
  v_kw integer;
  v_pre text;
  v_post text;
  v_sentence text;
  v_clause text;
  v_long_pre text;
  v_long_post text;
BEGIN
  IF p_ref IS NULL
     OR jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,claim_spans}') IS DISTINCT FROM 'array' THEN
    RETURN NULL;
  END IF;
  SELECT c.value INTO v_span
    FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,claim_spans}') c(value)
    WHERE c.value->>'id' = p_ref LIMIT 1;
  IF v_span IS NULL OR v_span->>'transform' IS DISTINCT FROM 'decimal'
     OR v_span->'source_path' IS DISTINCT FROM '["extraction","evidence_v1","structured_fields","nte_amount"]'::jsonb THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['page','start','capture_start','capture_end']) k
       WHERE (v_span->>k) IS NULL OR (v_span->>k) !~ '^[0-9]+$') THEN
    RETURN 'claim_role_unproven';
  END IF;
  SELECT p.value->>'text' INTO v_page
    FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,page_text}') p(value)
    WHERE p.value->'page_number' = v_span->'page' LIMIT 1;
  IF v_page IS NULL THEN RETURN 'claim_role_unproven'; END IF;
  v_kw := (v_span->>'start')::integer;
  v_cs := (v_span->>'start')::integer + (v_span->>'capture_start')::integer;
  v_ce := (v_span->>'start')::integer + (v_span->>'capture_end')::integer;
  IF v_ce > length(v_page) OR v_kw > v_cs THEN RETURN 'claim_role_unproven'; END IF;
  -- The sentence: back to the last boundary, forward to the next one.
  v_pre := regexp_replace(right(left(v_page, v_cs), 400), '^.*([.;!?][[:space:]]+|\n[[:space:]]*\n)', '');
  v_post := coalesce(substring(substr(v_page, v_ce + 1)
    FROM '^(.{0,240}?)(?:[.;!?](?:[[:space:]]|$)|\n[[:space:]]*\n|$)'), left(substr(v_page, v_ce + 1), 240));
  v_sentence := v_pre || substr(v_page, v_cs + 1, v_ce - v_cs) || v_post;
  -- [M-01 change 1] The claim's clause: from the last clause boundary before
  -- the keyword (within the sentence), through the keyword and amount, to the
  -- next clause boundary.
  v_clause := regexp_replace(left(v_pre, greatest(length(v_pre) - (v_cs - v_kw), 0)),
      '^.*([,;:]|\y(and|but|or|whereas|while)\y)', '')
    || right(v_pre, least(v_cs - v_kw, length(v_pre)))
    || substr(v_page, v_cs + 1, v_ce - v_cs)
    || substring(v_post FROM '^(.*?)(?:[,;:]|\y(?:and|but|or|whereas|while)\y|$)');
  -- [M-01 change 2] Disqualifiers and qualifiers over the long sentence.
  v_long_pre := extraction_authority_private.a2_nte_long_pre(v_page, v_kw) || substr(v_page, v_kw + 1, v_cs - v_kw);
  v_long_post := extraction_authority_private.a2_nte_long_post(v_page, v_ce);
  IF v_clause ~* ('\y(compensation|payments?|payment[[:space:]]+obligation|amount[[:space:]]+payable|fees?'
        || '|(contract|agreement)[[:space:]]+(amount|price|sum|value|total|ceiling)'
        || '|not[[:space:]-]+to[[:space:]-]+exceed[[:space:]]+(amount|price|sum|value|ceiling)'
        || '|nte[[:space:]]+(amount|price|sum|value|ceiling)'
        || '|total[[:space:]]+(amount|price|cost|value)'
        || '|maximum[[:space:]]+(amount|price|value|compensation)|ceiling)\y')
     AND v_sentence ~* ('\y(this|the|said)[[:space:]]+(agreement|contract)\y'
        || '|\y(contract|agreement)[[:space:]]+(amount|price|sum|value|total|ceiling)\y'
        || '|\ymaximum[[:space:]]+(contract|agreement)\y')
     AND NOT extraction_authority_private.a2_nte_sentence_disqualified(v_page, v_kw, v_cs, v_ce)
     -- [M-01 change 3] Qualified, historical or conditional amounts.
     AND v_long_pre !~* ('\y(proposed|tentative|estimated|anticipated|projected|quoted|draft|hypothetical'
        || '|illustrative|approximately|approximate|approx|sample)\y|\yfor[[:space:]]+(example|illustration)\y')
     AND v_long_pre !~* ('\y(prior|previous|former|original|historical|old)[[:space:]]+'
        || '((the|total|overall|contract|agreement|maximum)[[:space:]]+){0,3}'
        || '(compensation|payments?|fees?|amount|price|sum|value|ceiling|not[[:space:]-]+to[[:space:]-]+exceed|nte)\y')
     AND v_clause !~* '\y(was|were)\y'
     AND v_long_post !~* ('\yif[[:space:]]+[^.;]{0,80}\y(approved|adopted|executed|ratified|awarded|accepted)\y'
        || '|\ysubject[[:space:]]+to[^.;]{0,80}\y(approval|ratification|adoption|acceptance)\y'
        || '|\yupon[[:space:]]+(approval|adoption|ratification)\y'
        || '|\y(proposed|pending|contingent|tentative|estimated|anticipated|projected|draft)\y') THEN
    RETURN NULL;
  END IF;
  RETURN 'claim_role_unproven';
END;
$$;

-- D-01: why a located contract date or party is not the contract's own value.
CREATE FUNCTION extraction_authority_private.a2_claim_applicability_withholding(
  p_snapshot jsonb, p_path jsonb, p_ref text
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_key text;
  v_span jsonb;
  v_page text;
  v_cs integer;
  v_ce integer;
  v_pre text;
  v_rest text;
  v_tail text;
  v_after text;
  v_next text;
  c_marker constant text :=
    '((does|do|shall|will)[[:space:]]+not[[:space:]]+apply|\ynot[[:space:]]+applicable|\yinapplicable'
    || '|\ydiffer(s|ent)?[[:space:]]+from|\yfor[[:space:]]+comparison|\ycomparison[[:space:]]+only'
    || '|\yfor[[:space:]]+(reference|illustration|information|informational)[[:space:]]+(purposes[[:space:]]+)?only'
    || '|\ysubject[[:space:]]+to[^.;\n]{0,60}\y(approval|ratification|adoption|confirmation)'
    || '|\yif[[:space:]]+approved|\ypending[^.;\n]{0,40}\y(approval|ratification|adoption|execution)'
    || '|\ynot[[:space:]]+binding|\ynon-?binding|\y(proposed|tentative|draft|hypothetical|placeholder|superseded|void)\y'
    || '|\yno[[:space:]]+longer|\yto[[:space:]]+be[[:space:]]+determined|\ytbd\y)';
BEGIN
  IF jsonb_typeof(p_path) = 'array' AND jsonb_array_length(p_path) = 4 AND p_path->>0 = 'extraction'
     AND p_path->>1 = 'evidence_v1' AND p_path->>2 = 'structured_fields' THEN
    v_key := p_path->>3;
  ELSE
    v_key := extraction_authority_private.a2_d1_contract_key(p_snapshot, p_path);
  END IF;
  IF v_key IS NULL OR v_key NOT IN ('contract_date', 'executed_date', 'effective_date', 'expiration_date',
      'term_start_date', 'term_end_date', 'owner_name', 'contractor_name', 'vendor_name') THEN
    RETURN NULL;
  END IF;
  SELECT c.value INTO v_span
    FROM jsonb_array_elements(CASE
      WHEN jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,claim_spans}') = 'array'
      THEN p_snapshot #> '{extraction,evidence_v1,claim_spans}' ELSE '[]'::jsonb END) c(value)
    WHERE c.value->>'id' = p_ref LIMIT 1;
  IF v_span IS NULL OR EXISTS (SELECT 1 FROM unnest(ARRAY['page','start','capture_start','capture_end']) k
       WHERE (v_span->>k) IS NULL OR (v_span->>k) !~ '^[0-9]+$') THEN
    RETURN 'claim_role_unproven';
  END IF;
  SELECT p.value->>'text' INTO v_page
    FROM jsonb_array_elements(CASE
      WHEN jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,page_text}') = 'array'
      THEN p_snapshot #> '{extraction,evidence_v1,page_text}' ELSE '[]'::jsonb END) p(value)
    WHERE p.value->'page_number' = v_span->'page' LIMIT 1;
  IF v_page IS NULL THEN RETURN 'claim_role_unproven'; END IF;
  v_cs := (v_span->>'start')::integer + (v_span->>'capture_start')::integer;
  v_ce := (v_span->>'start')::integer + (v_span->>'capture_end')::integer;
  IF v_ce > length(v_page) OR v_cs > v_ce THEN RETURN 'claim_role_unproven'; END IF;
  -- The label clause: this line, this sentence, before the value.
  v_pre := regexp_replace(coalesce(substring(left(v_page, v_cs) FROM '[^\n]*$'), ''), '^.*[.;!?][[:space:]]+', '');
  IF v_pre ~* ('\y(proposed|tentative|draft|estimated|anticipated|projected|example|sample|former'
       || '|prior(?![[:space:]]+to\y)|previous|original|comparison|alternate|alternative|quoted|hypothetical'
       || '|illustrative|requested|pending|superseded|prospective)\y') THEN
    RETURN 'claim_role_unproven';
  END IF;
  -- The rest of the value's sentence on its line.
  v_rest := substr(v_page, v_ce + 1);
  v_tail := coalesce(substring(v_rest FROM '^([^\n]*?)(?:[.;!?](?:[[:space:]]|$)|\n|$)'), '');
  IF v_tail ~* c_marker THEN RETURN 'claim_role_unproven'; END IF;
  -- The next sentence of the paragraph, when it refers back to the value.
  v_after := substr(v_rest, length(coalesce(substring(v_rest
    FROM '^([^\n]*?(?:[.;!?](?:[[:space:]]|$)|\n|$))'), '')) + 1);
  IF v_after !~ '^[ \t]*\n' THEN
    v_next := coalesce(substring(v_after FROM '^[ \t]*([^\n]{0,200}?)(?:[.;!?](?:[[:space:]]|$)|\n|$)'), '');
    IF v_next ~* '^(this|that|such|these|those|it|the[[:space:]]+(above|foregoing|said|listed))\y'
       AND v_next ~* c_marker THEN
      RETURN 'claim_role_unproven';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

-- 20261117220000's a2_monetary_claim_withholding with the marked M-02 / M-03 changes.
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_monetary_claim_withholding(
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
  -- [M-02 change] T (trillion) and tn added.
  c_unsupported_magnitude constant text :=
    '^([[:space:]]*(trillion|mil|mill|mln|mn|bn|mm|tn)\.?(?![A-Za-z])|(MM|BN|B|T|m|k)(?![A-Za-z0-9]))';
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
  -- Currency. [M-02 change] a known currency prefix in any case ("cad$").
  v_marker_before := CASE WHEN v_capture ~ '^\$' THEN v_before || '$' ELSE v_before END;
  v_prefix := substring(v_marker_before FROM '(?:^|[^A-Za-z])([A-Za-z]{1,3})\$[[:space:]]*$');
  IF (v_prefix ~ '^[A-Z]+$' AND v_prefix <> 'US')
     OR upper(v_prefix) IN ('CA', 'C', 'A', 'AU', 'NZ', 'HK', 'S', 'SG', 'MX', 'NT', 'R',
                            'CAD', 'AUD', 'NZD', 'HKD', 'SGD', 'MXN', 'CDN')
     OR v_after ~* '^[[:space:]]*(CAD|AUD|NZD|MXN|EUR|GBP|CDN|HKD|SGD|JPY|CHF)\y' THEN
    RETURN 'claim_value_incomplete';
  END IF;
  IF NOT v_is_nte THEN RETURN NULL; END IF;

  -- NTE ceiling only: non-amounts, unit rates, qualifiers, conflicting ceilings.
  IF v_after ~* c_non_amount OR v_after ~* c_unit_rate THEN RETURN 'claim_value_incomplete'; END IF;
  -- [M-02 change] any other attached letter, and ranges, from either end.
  IF (v_after ~ '^[A-Za-z]' AND v_after !~* '^usd(?![A-Za-z])')
     OR v_after ~* '^[[:space:]]*([-–—]|to\y|through\y|thru\y)[[:space:]]*(us)?\$?[[:space:]]*[0-9]'
     OR v_marker_before ~* '\y(between|from)[[:space:]]+((us)?\$)?[[:space:]]*$'
     OR v_marker_before ~* '[0-9][[:space:]]*([-–—]|\yto|\ythrough|\ythru)[[:space:]]*((us)?\$)?[[:space:]]*$'
     OR v_marker_before ~* '\ybetween[[:space:]]+((us)?\$)?[[:space:]]*[0-9][0-9,.]*[[:space:]]+and[[:space:]]+((us)?\$)?[[:space:]]*$' THEN
    RETURN 'claim_value_incomplete';
  END IF;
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
    -- [M-02 change] the other ceiling grammars.
    SELECT m FROM regexp_matches(v_text,
        '(\y(?:not[[:space:]-]+(?:to[[:space:]-]+)?exceed|nte|maximum[[:space:]]+(?:amount|contract|price|of)'
        || '|capped[[:space:]]+at|cap[[:space:]]+of|(?:not|no)[[:space:]]+more[[:space:]]+than|exceed)\y'
        || '[^$]{0,120}\$[[:space:]]*([0-9,]+(?:\.[0-9]{1,2})?))', 'gi') m
  LOOP
    v_pos := strpos(substr(v_text, v_cursor), v_m[1]) + v_cursor - 1;
    v_cursor := v_pos + length(v_m[1]);
    v_tail := substr(v_text, v_cursor, 40);
    CONTINUE WHEN v_tail ~* c_unit_rate OR v_tail ~* c_non_amount;
    -- [M-03 change] an amount that bounds something else is not a competing ceiling.
    CONTINUE WHEN extraction_authority_private.a2_nte_sentence_disqualified(
      v_text, v_pos - 1, v_cursor - 1 - length(v_m[2]), v_cursor - 1);
    v_digits := regexp_replace(v_m[2], ',+$', '');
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

REVOKE ALL ON FUNCTION extraction_authority_private.a2_nte_masked(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_nte_long_pre(text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_nte_long_post(text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_nte_sentence_disqualified(text, integer, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_nte_role_withholding(jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_claim_applicability_withholding(jsonb, jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_monetary_claim_withholding(jsonb, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- 20261117230000's wrapper with the applicability reason last.
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_contract_claim_withholding(
  p_snapshot jsonb, p_path jsonb, p_ref text, p_fact jsonb
) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(
    extraction_authority_private.a2_monetary_claim_withholding(p_snapshot, p_ref, p_fact),
    extraction_authority_private.a2_nte_role_withholding(p_snapshot, p_ref),
    extraction_authority_private.a2_contract_claim_withholding_d1(p_snapshot, p_path, p_ref, p_fact),
    extraction_authority_private.a2_claim_applicability_withholding(p_snapshot, p_path, p_ref))
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_contract_claim_withholding(jsonb, jsonb, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- Generations that verified a claim-span candidate the current rules refuse
-- (upgrade scan; rows and evidence kept; a ledgered generation stays as recorded).
INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
SELECT g.id, array_agg(DISTINCT c.fact->>'field_key' ORDER BY c.fact->>'field_key'),
       '20261117240000_gate3_semantic_applicability'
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
