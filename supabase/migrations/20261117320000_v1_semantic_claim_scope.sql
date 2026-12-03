-- Contract semantic proof: associate nonbinding context and separate ceilings
-- with the claim they govern. Preserve evidence and earlier revocations.
SET lock_timeout = '10s';

-- Keep the physical offsets used by the claim span. Lowercase text and an
-- uppercase continuation after an unfinished phrase can cross a single line
-- wrap. Punctuation and paragraph breaks remain boundaries.
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_unwrap(p_text text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT regexp_replace(
    regexp_replace(coalesce(p_text, ''), '\n(?=[[:blank:]]*[a-z])', ' ', 'g'),
    '(\y(A|AN|THE|OF|TO|FOR|AND|OR|IF|ONLY|UNDER|FAVORABLE|WORKING|SUBJECT)\y[[:blank:]]*\r?)\n(?=[[:blank:]]*[A-Z])',
    '\1 ', 'g')
$$;

CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_document_sentences(p_snapshot jsonb)
RETURNS SETOF text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT btrim(m[1])
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,page_text}') = 'array'
           THEN p_snapshot #> '{extraction,evidence_v1,page_text}' ELSE '[]'::jsonb END) p(value)
    CROSS JOIN LATERAL regexp_matches(extraction_authority_private.a2_final_unwrap(p.value->>'text'),
      '((?:[^.;!?\n]|(?<=[0-9])\.(?=[0-9]))+[.;!?]?)', 'g') m
   WHERE btrim(m[1]) ~ '[[:alnum:]]'
$$;

CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_qualifies(p_sentence text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  -- Nonbinding, planning-only, or dependent on an approval / vote / execution / condition.
  SELECT coalesce(
    p_sentence ~* ('\y(discussion|working[[:space:]]+assumptions?|assum(ed|ption|ptions)|approximate(ly)?|approx|estimates?'
      || '|estimated|tentative|tbd|to[[:space:]]+be[[:space:]]+(determined|confirmed|agreed)|possible|potential|proposed'
      || '|illustrat[a-z]*|hypothetical|placeholder|indicative|non-?binding|not[[:space:]]+binding|preliminary|draft'
      || '|sample|example)\y')
    -- Planning-only contexts, never planning as a subject ("capital planning services").
    OR p_sentence ~* ('\yplanning[[:space:]]+(only|purposes?|worksheets?|drafts?|estimates?|exercises?)\y'
      || '|\y(budget|budgetary|procurement)[[:space:]]+(planning[[:space:]]+)?worksheets?\y'
      || '|\yplanning[[:space:]]+calendars?[[:space:]]+only\y|\ypurposes?[[:space:]]+only\y')
    OR (p_sentence ~* ('\y(approv(al|als|e|es|ed|ing)|ratif(y|ies|ied|ication)|consent|authori[sz](ation|e|ed)'
          || '|sign[[:space:]-]?off|countersign[a-z]*|execution|executed|adopt(ion|ed)|vot(e|es|ed|ing))\y')
        AND p_sentence ~* ('\y(required|requires|require|subject[[:space:]]+to|pending|contingent|conditional|conditioned'
          || '|until|before|upon|after|following|once|when|if|unless|only|effective|effect|enforceable)\y'))
    OR p_sentence ~* ('\y(subject[[:space:]]+to|contingent[[:space:]]+(up)?on|conditional[[:space:]]+(up)?on)\y'
      || '|\y(take|takes|taking)[[:space:]]+effect\y|\y(becomes?|become|only)[[:space:]]+(effective|enforceable)\y'), false)
$$;

-- Distant clauses must name the field they qualify. An incidental reference
-- to a price, terms, or a date elsewhere is insufficient. The local checks
-- can also use referential wording such as "this date" because its subject is
-- established by the adjacent claim.
CREATE FUNCTION extraction_authority_private.a2_final_named_claim(p_sentence text, p_key text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(CASE p_key
    WHEN 'nte_amount' THEN p_sentence ~* (
      '(?:^[^[:alnum:]]*|\y(?:before|for|until|unless|when|if)[[:space:]]+)'
      || '(this|that|the|such|said|above|foregoing|stated)[[:space:]]+'
      || '((contract|agreement|compensation|payment|total|aggregate|overall|stated|foregoing)[[:space:]]+){0,3}(ceiling|cap|limit|amount|compensation|price|nte)\y'
      || '|\y(ceiling|cap|amount|figure)[[:space:]]+(shown|stated)[[:space:]]+(above|below)\y')
  END, p_sentence ~* (
    '(?:^[^[:alnum:]]*|,[[:space:]]*)'
    || '((the|this|that|stated|foregoing)[[:space:]]+)?'
    || '((contractual|contract|agreement|stated|foregoing)[[:space:]]+){0,2}'
    || CASE p_key
      WHEN 'expiration_date' THEN '(expiration|expiry)'
      WHEN 'effective_date' THEN 'effective'
      WHEN 'term_start_date' THEN '(start|commencement|effective)'
      WHEN 'term_end_date' THEN '(end|expiration|expiry)'
      WHEN 'contract_date' THEN '(contract|agreement)'
      WHEN 'executed_date' THEN '(execution|signature)'
    END || '[[:space:]]+date\y'), false)
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_named_claim(text, text)
  FROM PUBLIC, anon, authenticated, service_role;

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
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;

-- A ceiling on a named service component does not compete with the aggregate.
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_nte_other_subject(p_page text, p_kw integer)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT s.subj ~* '\y(optional|additional|ancillary)[[:space:]]+services?\y'
     OR (s.subj !~* ('\y(compensat[a-z]*|pay|pays|paid|payable|payments?|fees?|prices?|pricing|sums?|amounts?'
        || '|costs?|values?|totals?|ceilings?|contract[a-z]*|agreements?|obligations?|budgets?|projects?|works?'
        || '|services?|invoic[a-z]*|bill[a-z]*|charges?|consideration|maximum|limits?|nte|engagements?|scope'
        || '|jobs?|orders?|expenditures?|spend[a-z]*|funds?|funding|money|monies|dollars?|reimburs[a-z]*'
        || '|contractors?|consultants?|vendors?|owners?|clients?|part(y|ies)|count(y|ies)|city|state'
        || '|departments?|agenc(y|ies)|compan(y|ies)|firms?)\y')
     AND regexp_replace(s.subj, '\y(the|a|an|this|that|these|those|it|its|they|them|their|such|said|which|who'
        || '|shall|will|may|must|can|could|would|should|is|are|be|been|being|was|were|has|have|had|do|does|did'
        || '|not|no|never|in|on|at|of|for|to|by|with|from|into|under|upon|any|all|each|every|event|case|time'
        || '|herein|hereunder|thereunder|hereof|then|also|only|however|so|than|as|if|other'
        || '|sec|secs|section|sections|art|arts|article|articles|para|paras|paragraph|paragraphs|clause|clauses'
        || '|exhibit|exh|schedule|appendix|attachment|item|nos?)\y', ' ', 'gi')
         ~ '[[:alpha:]]{2,}')
  FROM (SELECT replace(regexp_replace(right(left(extraction_authority_private.a2_nte_masked(p_page), p_kw), 300),
    '^.*([.!?;][[:space:]]|\n[[:space:]]*\n|[,:(]|\y(and|but|or|whereas|while)\y)', ''), '_', ' ') AS subj) s
$$;

-- The original next-clause check remains fail-closed for an ambiguous
-- referent. An explicitly named ancillary liability limit has its own scope.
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
           || '((liability|coverage|insurance)[[:space:]]+)?(cap|limit|limitation|ceiling)\y')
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
  c_scope constant text := '\y(initial|first|base|renewal|renewed|extension|extended|option(al)?|subsequent|additional)'
    || '[[:space:]]+(term|terms|period|periods|year|years|phase|phases)\y|\y(year|phase)[[:space:]]+([0-9]+|one|two|three|four|five|i|ii|iii|iv|v)\y';
  c_phase constant text := '\y(renewals?|renewed|subsequent[[:space:]]+terms?)\y'
    || '|\y(contract[[:space:]]+extensions?|extensions?[[:space:]]+of[[:space:]]+(this|the)[[:space:]]+(agreement|contract))\y'
    || '|\y(initial|extended|extension|option|additional|base)[[:space:]]+(terms?|periods?|years?)\y'
    || '|\y(contract|fiscal|second|third|fourth|fifth|following|each|every)[[:space:]]+years?\y'
    || '|\y(year|phase)[[:space:]]+([0-9]+|one|two|three|four|five|i|ii|iii|iv|v)\y';
  c_ceiling constant text := '\y(?:cap|caps|capped|ceiling|ceilings|maximum|limit|limits|nte)\y'
    || '|\ynot[[:space:]-]+(?:to[[:space:]-]+)?exceed\y';
  c_other_subject constant text := '\y(liability|insurance|deductible|warranty|warranties)\y';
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
  -- Compare the amount governed by the ceiling expression in a contract
  -- phase. A separate liability or insurance limit has its own subject.
  FOR v_sentence IN SELECT * FROM extraction_authority_private.a2_final_document_sentences(p_snapshot) LOOP
    IF v_sentence ~* c_phase
       AND (v_sentence !~* c_other_subject OR v_sentence ~* c_compensation) THEN
      FOR v_m IN SELECT m FROM regexp_matches(v_sentence,
          '(?:' || c_ceiling || ')[^$]{0,120}\$[[:space:]]*([0-9][0-9,]*(?:\.[0-9]{1,2})?)', 'gi') m LOOP
        v_digits := replace(regexp_replace(v_m[1], ',+$', ''), ',', '');
        IF v_digits !~ '^[0-9]+(\.[0-9]+)?$' OR v_digits::numeric IS DISTINCT FROM v_claim THEN
          RETURN 'claim_value_incomplete';
        END IF;
      END LOOP;
    END IF;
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

-- Re-evaluate prior proof under the same predicate used for new publications.
-- Keep earlier ledger entries and original evidence. A fact withheld by a prior
-- rule can become current only through a fresh publication and promotion.
INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
SELECT g.id, array_agg(DISTINCT c.fact->>'field_key' ORDER BY c.fact->>'field_key'),
       '20261117320000_v1_semantic_claim_scope'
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
