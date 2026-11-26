-- V1 operational blocker closure (V1-S1, V1-S2, V1-S3): bind contractual
-- conditions and competing amounts to the obligation they govern.
--
-- S1/S2  A later clause that names the ceiling ("the stated ceiling", "this
--        cap") and makes payment, billing or the obligation under it depend on
--        a future act withholds it (claim_role_unproven). The condition is read
--        structurally -- a condition-precedent connector in the same clause as
--        the reference -- not from a list of approving bodies, so funding,
--        certification, Board, Council and amendment conditions are one rule.
--        A soft-wrapped long line joins its continuation (a scan wraps an
--        uppercase provision mid-sentence); short heading lines and paragraph
--        breaks stay boundaries. Offsets are preserved (one character for one).
-- S3     A renewal-phase sentence is compared clause by clause. An amount whose
--        own clause names another subject (warranty, liability, insurance,
--        deductible, damages, retainage, repairs, bonds) is not a competing
--        compensation ceiling, even when another clause of the sentence
--        restates the aggregate compensation ceiling.
-- History: verified generations the corrected predicate refuses are revoked
-- in the existing ledger (rows, evidence and earlier ledger entries kept). A
-- generation an earlier rule refused stays as recorded; the valid ceiling
-- becomes current again only through a fresh publication and promotion.
SET lock_timeout = '10s';

-- ── 1. Sentence segmentation: soft line wraps ──────────────────────────────
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_unwrap(p_text text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT regexp_replace(
    regexp_replace(
      regexp_replace(coalesce(p_text, ''), '\n(?=[[:blank:]]*[a-z])', ' ', 'g'),
      '(\y(A|AN|THE|OF|TO|FOR|AND|OR|IF|ONLY|UNDER|FAVORABLE|WORKING|SUBJECT)\y[[:blank:]]*\r?)\n(?=[[:blank:]]*[A-Z])',
      '\1 ', 'g'),
    -- A line of 40 or more characters with no sentence or clause terminator
    -- wrapped mid-sentence; a heading is shorter, a paragraph break is blank.
    '([^\n.;:!?]{40,})\n(?=[[:blank:]]*[[:alpha:]])', '\1 ', 'g')
$$;

-- A sentence that runs past the end of a page continues on the next one: a
-- page ending without a sentence terminator joins the next page with a space;
-- otherwise the page break is a paragraph boundary.
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_document_sentences(p_snapshot jsonb)
RETURNS SETOF text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH pages AS (
    SELECT p.ord, extraction_authority_private.a2_final_unwrap(p.value->>'text') AS txt
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,page_text}') = 'array'
             THEN p_snapshot #> '{extraction,evidence_v1,page_text}' ELSE '[]'::jsonb END) WITH ORDINALITY p(value, ord)
  ), joined AS (
    SELECT string_agg(CASE WHEN q.prev IS NULL THEN ''
                           WHEN q.prev ~ '[.;:!?]["''”’)]*[[:space:]]*$' OR q.prev !~ '[[:alnum:]]' THEN E'\n\n'
                           ELSE ' ' END || coalesce(q.txt, ''), '' ORDER BY q.ord) AS txt
      FROM (SELECT ord, txt, lag(txt) OVER (ORDER BY ord) AS prev FROM pages) q
  )
  SELECT btrim(m[1])
    FROM joined CROSS JOIN LATERAL regexp_matches(coalesce(joined.txt, ''),
      '((?:[^.;!?\n]|(?<=[0-9])\.(?=[0-9]))+[.;!?]?)', 'g') m
   WHERE btrim(m[1]) ~ '[[:alnum:]]'
$$;

-- ── 2. A clause that names the ceiling and conditions it ───────────────────
-- The reference names the aggregate ceiling itself; a cap or limit on another
-- subject ("the cap on repair liability") is not a reference to it.
CREATE FUNCTION extraction_authority_private.a2_final_ceiling_reference(p_clause text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(
    p_clause ~* ('\y(this|that|the|such|said|above|foregoing|stated|its)[[:space:]]+'
      || '((contract|contractual|agreement|compensation|payment|total|aggregate|overall|stated|foregoing|maximum'
      || '|not[[:space:]-]+to[[:space:]-]+exceed|nte|above)[[:space:]]+){0,3}(ceiling|ceilings|cap|nte|maximum)\y'
      || '(?![[:space:]]+(on|for|of|applicable[[:space:]]+to)[[:space:]]+([[:alpha:]-]+[[:space:]]+){0,2}'
      || '(liabilit|warrant|insur|indemn|damage|deductib|retain|repair|bond|coverage|task))')
    OR p_clause ~* ('\y(this|that|the|such|said|foregoing|stated)[[:space:]]+'
      || '(not[[:space:]-]+to[[:space:]-]+exceed|nte|maximum|aggregate|stated|foregoing|ceiling|contract)[[:space:]]+'
      || '(amount|sum|price|compensation|figure|limit)\y')
    OR p_clause ~* '\y(ceiling|cap|amount|figure|sum)[[:space:]]+(shown|stated|set[[:space:]]+forth|specified)[[:space:]]+(above|below|herein|in)\y',
    false)
$$;

-- A condition precedent in the clause: the obligation, payment or billing
-- under the ceiling waits on something that has not happened. Carve-outs that
-- describe how the ceiling may change or end are not conditions on it.
CREATE FUNCTION extraction_authority_private.a2_final_condition_precedent(p_clause text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(
    (p_clause ~* ('\y(unless|until|pending|only[[:space:]]+(if|after|upon|when|once|following|on)'
        || '|if[[:space:]]+and[[:space:]]+only[[:space:]]+if|provided[[:space:]]+(that|further|always)'
        || '|on[[:space:]]+(the[[:space:]]+)?conditions?[[:space:]]+(that|of)|subject[[:space:]]+to'
        || '|(contingent|conditional|conditioned|dependent|depending|depends?)[[:space:]]+(up)?on'
        || '|so[[:space:]]+long[[:space:]]+as|in[[:space:]]+the[[:space:]]+event|prior[[:space:]]+to'
        || '|(must|shall|will)[[:space:]]+first|first[[:space:]]+(be|have|been)'
        -- Extent, exception and absence: the ceiling is available only as far as something else allows.
        || '|((solely|only)[[:space:]]+)?to[[:space:]]+the[[:space:]]+extent|except[[:space:]]+(as|when|if)|absent'
        || '|(when|if)[[:space:]]+and[[:space:]]+(if|when)|requir(e|es|ing)'
        -- An act that has not happened yet.
        || '|await(s|ing|ed)?|not[[:space:]]+yet|yet[[:space:]]+to[[:space:]]+be|(has|have|had)[[:space:]]+not[[:space:]]+(yet[[:space:]]+)?been)\y')
      OR p_clause ~* '^[^[:alnum:]]*(if|when|once|after|upon|following)\y')
    AND NOT p_clause ~* ('\yrequir(e|es|ing)[[:space:]]+no\y|\ywithout[[:space:]]+(any[[:space:]]+)?(further|additional)\y'
      || '|\yunless[[:space:]]+((sooner|earlier)[[:space:]]+)?(otherwise[[:space:]]+)?terminated\y'
      || '|\yunless[[:space:]]+((both|all|the)[[:space:]]+)?parties\y|\yunless[[:space:]]+otherwise\y'
      || '|\yuntil[[:space:]]+(the[[:space:]]+)?(expiration|termination|end|completion|close)\y'
      || '|\ysubject[[:space:]]+to[[:space:]]+(the[[:space:]]+|all[[:space:]]+)?(terms|provisions|conditions)[[:space:]]+(of|in|set)\y'),
    false)
$$;

-- The clauses of a sentence: a semicolon or colon, or a comma (never one
-- inside a number) before a coordinating or relative word or a new subject.
-- With p_relative false a relative clause (", which ...") stays with the noun
-- it modifies: a condition on "the effective date, which is contingent ..."
-- still conditions the ceiling that takes effect on it.
CREATE FUNCTION extraction_authority_private.a2_final_clauses(p_sentence text, p_relative boolean)
RETURNS SETOF text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT btrim(c) FROM regexp_split_to_table(coalesce(p_sentence, ''),
    '[;:]|(?<![0-9]),(?![0-9])[[:space:]]*(?=(and|but|while|whereas|except|the|a|an|its|each|any'
    || CASE WHEN p_relative THEN '|which|who|whose' ELSE '' END || ')\y)'
    || '|[[:space:]]+(?=(and|but|while|whereas)[[:space:]]+(the|a|an|its|this|each|any|all)\y)', 'i') c
   WHERE btrim(c) ~ '[[:alnum:]]'
$$;

CREATE FUNCTION extraction_authority_private.a2_final_conditioned_ceiling(p_sentence text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM extraction_authority_private.a2_final_clauses(p_sentence, false) c
     WHERE extraction_authority_private.a2_final_ceiling_reference(c)
       AND extraction_authority_private.a2_final_condition_precedent(c)
       AND NOT extraction_authority_private.a2_final_modification(c))
    -- A leading conditional clause ("If the Council authorizes funds, the
    -- stated ceiling applies") conditions the clause that follows it.
    OR (p_sentence ~* '^[^[:alnum:]]*(if|unless|when|once|after|upon|following|provided)\y'
      AND extraction_authority_private.a2_final_ceiling_reference(p_sentence)
      AND extraction_authority_private.a2_final_condition_precedent(
        (SELECT c FROM extraction_authority_private.a2_final_clauses(p_sentence, false) c LIMIT 1))
      AND NOT extraction_authority_private.a2_final_modification(p_sentence))
$$;

-- ── 3. Operative context: the condition rule for ceilings ──────────────────
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_operative_context_withholding(
  p_snapshot jsonb, p_path jsonb, p_ref text
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v record;
  v_class text;
  v_pre text;
  v_lead text;
  v_tail text;
  v_above text;
  v_line text;
  v_lines integer := 0;
  v_crossed boolean := false;
  v_adjacent record;
  v_sentence text;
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

  v_pre := left(v.page_text, v.kw);
  v_lead := coalesce(substring(v_pre FROM '([^.;!?\n]*)$'), '');
  IF extraction_authority_private.a2_final_qualifies(v_lead) THEN RETURN 'claim_role_unproven'; END IF;
  v_tail := coalesce(substring(substr(v.page_text, v.ce + 1) FROM '^([^.;!?\n]*)'), '');
  IF extraction_authority_private.a2_final_qualifies(v_tail)
     AND NOT extraction_authority_private.a2_final_modification(v_tail) THEN
    RETURN 'claim_role_unproven';
  END IF;
  -- Short headings above the claim's line, continuing onto the previous page.
  v_above := regexp_replace(left(v_pre, length(v_pre) - length(v_lead)), '[[:space:]]+$', '');
  WHILE v_lines < 5 LOOP
    IF v_above = '' THEN
      EXIT WHEN v_crossed OR v.page_number IS NULL;
      v_crossed := true;
      v_above := regexp_replace(extraction_authority_private.a2_final_page(p_snapshot, v.page_number - 1), '[[:space:]]+$', '');
      CONTINUE;
    END IF;
    v_line := coalesce(substring(v_above FROM '[^\n]*$'), '');
    EXIT WHEN length(v_line) > 80 OR v_line ~ '[.;!?]["''”’)]*[[:space:]]*$';
    IF extraction_authority_private.a2_final_qualifies(v_line) THEN RETURN 'claim_role_unproven'; END IF;
    v_above := regexp_replace(left(v_above, length(v_above) - length(v_line)), '[[:space:]]+$', '');
    v_lines := v_lines + 1;
  END LOOP;
  -- The previous sentence and the next two, across headings and page breaks.
  FOR v_adjacent IN SELECT * FROM extraction_authority_private.a2_final_adjacent_sentences(p_snapshot, p_ref) LOOP
    IF (CASE WHEN v_class = 'ceiling'
           THEN extraction_authority_private.a2_final_named_claim(v_adjacent.sentence, v.source_key)
           ELSE extraction_authority_private.a2_final_refers(v_adjacent.sentence, v_class) END)
       AND extraction_authority_private.a2_final_qualifies(v_adjacent.sentence)
       AND NOT extraction_authority_private.a2_final_modification(v_adjacent.sentence) THEN
      RETURN 'claim_role_unproven';
    END IF;
  END LOOP;
  -- A distant condition or planning qualifier needs a named claim. "Only
  -- if" can express a condition without approval, vote, or execution wording.
  IF v_class IN ('ceiling', 'date') THEN
    FOR v_sentence IN SELECT * FROM extraction_authority_private.a2_final_document_sentences(p_snapshot) LOOP
      IF extraction_authority_private.a2_final_named_claim(v_sentence, v.source_key)
         AND (extraction_authority_private.a2_final_qualifies(v_sentence)
           OR v_sentence ~* '\yonly[[:space:]]+if\y')
         AND NOT extraction_authority_private.a2_final_modification(v_sentence) THEN
        RETURN 'claim_role_unproven';
      END IF;
      -- V1-S1/S2: anywhere in the document, a clause that names the ceiling
      -- and makes it wait on a future act (funding, certification, a vote,
      -- an authorization, an amendment, a condition).
      IF v_class = 'ceiling' AND extraction_authority_private.a2_final_conditioned_ceiling(v_sentence) THEN
        RETURN 'claim_role_unproven';
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;

-- ── 4. Competing ceilings: each amount with its own clause and subject ─────
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_competing_ceiling_withholding(
  p_snapshot jsonb, p_ref text, p_fact jsonb
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v record;
  v_pre text;
  v_lead text;
  v_tail text;
  v_claim numeric;
  v_text text;
  v_m text[];
  v_digits text;
  v_sentence text;
  v_clause text;
  c_scope constant text := '\y(initial|first|base|renewal|renewed|extension|extended|option(al)?|subsequent|additional)'
    || '[[:space:]]+(term|terms|period|periods|year|years|phase|phases)\y|\y(year|phase)[[:space:]]+([0-9]+|one|two|three|four|five|i|ii|iii|iv|v)\y';
  c_phase constant text := '\y(renewals?|renewed|subsequent[[:space:]]+terms?)\y'
    || '|\y(contract[[:space:]]+extensions?|extensions?[[:space:]]+of[[:space:]]+(this|the)[[:space:]]+(agreement|contract))\y'
    || '|\y(initial|extended|extension|option|additional|base)[[:space:]]+(terms?|periods?|years?)\y'
    || '|\y(contract|fiscal|second|third|fourth|fifth|following|each|every)[[:space:]]+years?\y'
    || '|\y(year|phase)[[:space:]]+([0-9]+|one|two|three|four|five|i|ii|iii|iv|v)\y';
  c_ceiling constant text := '\y(?:cap|caps|capped|ceiling|ceilings|maximum|limit|limits|nte)\y'
    || '|\ynot[[:space:]-]+(?:to[[:space:]-]+)?exceed\y';
  -- An amount bounding something other than contract compensation.
  c_other_subject constant text := '\y(liabilit(y|ies)|insurance|insured|deductibles?|warrant(y|ies)|indemni[[:alpha:]]*'
    || '|liquidated|damages|retainage|retention|repairs?|bonds?|bonding|coverage|penalt(y|ies)'
    || '|tasks?|subtasks?|work[[:space:]]+orders?|line[[:space:]]+items?)\y';
  c_compensation constant text := '\y(compensation|payments?|amount[[:space:]]+payable|contract[[:space:]]+price)\y';
BEGIN
  SELECT * INTO v FROM extraction_authority_private.a2_final_claim_span(p_snapshot, p_ref);
  IF v.page_text IS NULL OR v.source_key IS DISTINCT FROM 'nte_amount' OR v.ce > length(v.page_text) THEN RETURN NULL; END IF;
  v_tail := coalesce(substring(substr(v.page_text, v.ce + 1) FROM '^([^.;!?\n]*)'), '');
  IF v_tail ~ '\$[[:space:]]*[0-9]'
     AND (v_tail ~* '\y(or|and|then|thereafter|respectively|alternatively)\y'
       OR v_tail ~* '\y(in|for|during)[[:space:]]+(the[[:space:]]+)?(year|phase|period|term|fiscal|extended|renewal)\y') THEN
    RETURN 'claim_value_incomplete';
  END IF;
  IF v.kw IS NOT NULL AND v.kw <= v.cs THEN
    v_pre := left(v.page_text, v.kw);
    v_lead := coalesce(substring(v_pre FROM '([^.;!?\n]*)$'), '') || ' ' || substr(v.page_text, v.kw + 1, v.cs - v.kw);
    IF v_lead ~* c_scope OR v_tail ~* c_scope THEN RETURN 'claim_value_incomplete'; END IF;
  END IF;
  IF p_fact->>'field_value_number' IS NULL OR (p_fact->>'field_value_number') !~ '^-?[0-9]+(\.[0-9]+)?$' THEN RETURN NULL; END IF;
  v_claim := (p_fact->>'field_value_number')::numeric;
  -- V1-S3: compare the amount a contract-phase clause gives the ceiling. A
  -- clause bounding another subject has its own scope, wherever the sentence
  -- also restates the aggregate.
  FOR v_sentence IN SELECT * FROM extraction_authority_private.a2_final_document_sentences(p_snapshot) LOOP
    CONTINUE WHEN v_sentence !~* c_phase;
    FOR v_clause IN SELECT * FROM extraction_authority_private.a2_final_clauses(v_sentence, true) LOOP
      CONTINUE WHEN v_clause ~* c_other_subject AND v_clause !~* c_compensation;
      FOR v_m IN SELECT m FROM regexp_matches(v_clause,
          '(?:' || c_ceiling || ')[^$]{0,120}\$[[:space:]]*([0-9][0-9,]*(?:\.[0-9]{1,2})?)', 'gi') m LOOP
        v_digits := replace(regexp_replace(v_m[1], ',+$', ''), ',', '');
        IF v_digits !~ '^[0-9]+(\.[0-9]+)?$' OR v_digits::numeric IS DISTINCT FROM v_claim THEN
          RETURN 'claim_value_incomplete';
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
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

-- ── 5. Role: an explicitly scoped cap after the claim keeps its own subject ──
-- Unchanged from 20261117320000 except the next-sentence scope pattern.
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
  v_subject text;
  v_long_pre text;
  v_long_post text;
  v_rest text;
  v_next text;
  c_comp constant text := '\y(compensation|payments?|payment[[:space:]]+obligation|amount[[:space:]]+payable|fees?'
        || '|(contract|agreement)[[:space:]]+(amount|price|sum|value|total|ceiling)'
        || '|not[[:space:]-]+to[[:space:]-]+exceed[[:space:]]+(amount|price|sum|value|ceiling)'
        || '|nte[[:space:]]+(amount|price|sum|value|ceiling)'
        || '|total[[:space:]]+(amount|price|cost|value)'
        || '|maximum[[:space:]]+(amount|price|value|compensation)|ceiling)\y';
  c_following constant text := '\yif[[:space:]]+[^.;]{0,80}\y(approved|adopted|executed|ratified|awarded|accepted)\y'
        || '|\ysubject[[:space:]]+to[^.;]{0,80}\y(approval|ratification|adoption|acceptance)\y'
        || '|\yupon[[:space:]]+(approval|adoption|ratification)\y'
        || '|\y(proposed|pending|contingent|tentative|estimated|anticipated|projected|draft)\y';
  -- [closure] conditions and nonbinding statements after the amount.
  c_nonoperative constant text := '\yif\y(?![[:space:]]+(any|applicable)\y)'
        || '|\y(conditional|conditioned|provisional|hypothetical|illustrat[a-z]*|estimates?'
        || '|nonbinding|non-binding|null|void|voidable)\y'
        || '|\yonly[[:space:]]+(after|if|upon|when|once)\y'
        || '|\ynot[[:space:]]+(binding|effective|operative|enforceable|final)\y'
        || '|\yno[[:space:]]+(legal[[:space:]]+)?(force|effect)\y|\yof[[:space:]]+no[[:space:]]+(force|effect)\y'
        || '|\yfor[[:space:]]+(reference|information|informational|comparison|illustration|illustrative|example)\y'
        || '|\ysubject[[:space:]]+to\y'
        || '|\yprovided[[:space:]]+(that[[:space:]]+)?[^.;]{0,80}\y(approv[a-z]*|adopt[a-z]*|ratif[a-z]*|signs?|signed'
        || '|executes?|executed|accepts?|accepted|awards?|awarded)\y'
        || '|\y(once|after|when|upon)[[:space:]]+[^.;]{0,60}\y(approv[a-z]*|adopt[a-z]*|ratif[a-z]*|signs?|signed'
        || '|executes?|executed)\y';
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
  v_pre := regexp_replace(right(left(v_page, v_cs), 400), '^.*([.;!?][[:space:]]+|\n[[:space:]]*\n)', '');
  v_post := coalesce(substring(substr(v_page, v_ce + 1)
    FROM '^(.{0,240}?)(?:[.;!?](?:[[:space:]]|$)|\n[[:space:]]*\n|$)'), left(substr(v_page, v_ce + 1), 240));
  v_sentence := v_pre || substr(v_page, v_cs + 1, v_ce - v_cs) || v_post;
  -- [closure] the subject: the claim's clause before the keyword.
  v_subject := regexp_replace(left(v_pre, greatest(length(v_pre) - (v_cs - v_kw), 0)),
      '^.*([,;:]|\y(and|but|or|whereas|while)\y)', '');
  v_clause := v_subject
    || right(v_pre, least(v_cs - v_kw, length(v_pre)))
    || substr(v_page, v_cs + 1, v_ce - v_cs)
    || substring(v_post FROM '^(.*?)(?:[,;:]|\y(?:and|but|or|whereas|while)\y|$)');
  v_long_pre := extraction_authority_private.a2_nte_long_pre(v_page, v_kw) || substr(v_page, v_kw + 1, v_cs - v_kw);
  v_long_post := extraction_authority_private.a2_nte_long_post(v_page, v_ce);
  -- [closure] the next sentence: after the long sentence, across a paragraph
  -- break, or from the next page when this page ends.
  v_rest := regexp_replace(substr(v_page, v_ce + length(v_long_post) + 1), '^[].!?;"''”’)]*', '');
  IF v_rest ~ '^[[:space:]]*$' THEN
    SELECT p.value->>'text' INTO v_rest
      FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,page_text}') p(value)
      WHERE (p.value->>'page_number') ~ '^[0-9]+$'
        AND (p.value->>'page_number')::integer = (v_span->>'page')::integer + 1 LIMIT 1;
  END IF;
  v_rest := regexp_replace(coalesce(v_rest, ''), '^[[:space:]]+', '');
  v_next := extraction_authority_private.a2_nte_long_post(v_rest, 0);
  IF v_clause ~* c_comp
     AND v_sentence ~* ('\y(this|the|said)[[:space:]]+(agreement|contract)\y'
        || '|\y(contract|agreement)[[:space:]]+(amount|price|sum|value|total|ceiling)\y'
        || '|\ymaximum[[:space:]]+(contract|agreement)\y')
     AND NOT extraction_authority_private.a2_nte_sentence_disqualified(v_page, v_kw, v_cs, v_ce)
     AND v_long_pre !~* ('\y(proposed|tentative|estimated|anticipated|projected|quoted|draft|hypothetical'
        || '|illustrative|approximately|approximate|approx|sample)\y|\yfor[[:space:]]+(example|illustration)\y')
     AND v_long_pre !~* ('\y(prior|previous|former|original|historical|old)[[:space:]]+'
        || '((the|total|overall|contract|agreement|maximum)[[:space:]]+){0,3}'
        || '(compensation|payments?|fees?|amount|price|sum|value|ceiling|not[[:space:]-]+to[[:space:]-]+exceed|nte)\y')
     AND v_clause !~* '\y(was|were)\y'
     AND v_long_post !~* c_following
     -- [closure] a component of the compensation, not the compensation.
     AND v_subject !~* (c_comp || '.*\y(includ(e|es|ed|ing)|comprises?|comprising|consists?|consisting'
        || '|contains?|containing|covers?|covering)\y')
     -- [closure] a condition or nonbinding statement after the amount (the
     -- long sentence, ending at a numbered paragraph on a new line).
     AND regexp_replace(v_long_post, '\n[[:space:]]*(\(?[0-9]+(\.[0-9]+)*[.)]?|\([a-z]\)|[ivx]+[.)])[[:space:]].*$', '')
         !~* c_nonoperative
     -- [closure] the next sentence qualifies the ceiling.
     -- [closure] a heading above the sentence, or a disclaimer of what follows.
     AND NOT extraction_authority_private.a2_heading_marked(v_page,
       v_kw - length(extraction_authority_private.a2_nte_long_pre(v_page, v_kw)))
     AND NOT extraction_authority_private.a2_forward_disclaimer(v_page,
       v_kw - length(extraction_authority_private.a2_nte_long_pre(v_page, v_kw)), c_nonoperative || '|' || c_following)
     AND NOT (v_next !~* ('^[^[:alnum:]]*(the|this|that|such|said)[[:space:]]+'
           || '((extended|equipment|repair|general|aggregate)[[:space:]]+){0,2}'
           || '(liability|insurance|warranty|warranties|deductible)[[:space:]]+'
           || '((liability|coverage|insurance)[[:space:]]+)?(cap|limit|limitation|ceiling)\y'
           -- V1-S3: the same scope named after the noun ("this cap on repair liability").
           || '|^[^[:alnum:]]*(the|this|that|such|said)[[:space:]]+(cap|limit|limitation|ceiling)[[:space:]]+'
           || '(on|for|of|applicable[[:space:]]+to)[[:space:]]+([[:alpha:]-]+[[:space:]]+){0,2}'
           || '(liabilit(y|ies)|insurance|warrant(y|ies)|deductibles?|indemni[[:alpha:]]*|repairs?|damages)\y')
       AND v_next ~* ('^[^[:alnum:]]*((this|that|it|such|these|those)\y'
           || '|the[[:space:]]+(above|foregoing|preceding|stated)\y'
           || '|((the|said|its|our)[[:space:]]+)?([[:alpha:]-]+[[:space:]]+){0,2}(ceiling|limit|limitation|cap|figure'
           || '|amount|sum|maximum|nte|not[[:space:]-]+to[[:space:]-]+exceed|compensation|price|total)\y)')
       AND (v_next ~* c_nonoperative OR v_next ~* c_following)) THEN
    RETURN NULL;
  END IF;
  RETURN 'claim_role_unproven';
END;
$$;

REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_unwrap(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_ceiling_reference(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_condition_precedent(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_document_sentences(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_clauses(text, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_conditioned_ceiling(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_operative_context_withholding(jsonb, jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_competing_ceiling_withholding(jsonb, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_nte_role_withholding(jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── 6. History: the same predicate as a fresh publication ──────────────────
INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
SELECT g.id, array_agg(DISTINCT c.fact->>'field_key' ORDER BY c.fact->>'field_key'),
       '20261117320400_v1_operational_semantic_scope'
  FROM public.source_output_generations g
  JOIN public.document_extraction_publications p ON p.id = g.publication_id
  JOIN public.source_output_generation_candidates c ON c.generation_id = g.id
 WHERE g.owner = 'normalization' AND g.status IN ('complete', 'evidence_qualified_partial')
   AND c.evidence_verdict = 'verified' AND c.evidence_ref IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM extraction_authority_private.a2_d1_revoked_generations r
      WHERE r.generation_id = g.id)
   AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE
         WHEN jsonb_typeof(p.preferred_payload_snapshot #> '{extraction,evidence_v1,claim_spans}') = 'array'
         THEN p.preferred_payload_snapshot #> '{extraction,evidence_v1,claim_spans}' ELSE '[]'::jsonb END) s(value)
         WHERE s.value->>'id' = c.evidence_ref)
   AND NOT coalesce(extraction_authority_private.a2_claim_span_proves(
         p.preferred_payload_snapshot, c.source_path, c.evidence_ref, c.fact), false)
 GROUP BY g.id
ON CONFLICT (generation_id) DO NOTHING;

RESET lock_timeout;
