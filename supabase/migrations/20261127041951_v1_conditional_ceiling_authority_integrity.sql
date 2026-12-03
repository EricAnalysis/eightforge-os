-- Bind contractual authorization to its operative subject before A2
-- promotion. A condition on the agreement's initial obligation is distinct
-- from a later increase to an already established ceiling or a routine invoice
-- administration requirement. The same source clauses feed presentation.
SET lock_timeout = '10s';

-- Scope a qualification to the obligation it actually modifies. Only an
-- independently named obligation or a recorded satisfaction of the same
-- requirement can remove a qualification from the established ceiling.
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_ceiling_qualifier_exceptions(p_snapshot jsonb)
RETURNS SETOF text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH sentences AS (
    SELECT s.sentence, lag(s.sentence) OVER (ORDER BY s.ord) AS preceding,
           lead(s.sentence) OVER (ORDER BY s.ord) AS following
      FROM extraction_authority_private.a2_final_document_sentences(p_snapshot)
        WITH ORDINALITY AS s(sentence, ord)
  ), identified AS (
    SELECT *,
      regexp_match(sentence, '\y(?:article|section)[[:space:]]+([0-9]+(?:\.[0-9]+)*)\y', 'i') AS article,
      regexp_match(preceding, '\y(?:article|section)[[:space:]]+([0-9]+(?:\.[0-9]+)*)\y', 'i') AS preceding_article,
      regexp_match(sentence, '\yrequires?[[:space:]]+([[:alpha:]][[:alpha:][:space:]''-]{0,80}?)[[:space:]]+(authorization|authorisation|approval|consent|ratification)[[:space:]]*[.!?]?$', 'i')
        AS prerequisite,
      regexp_match(following, '^[[:space:]]*(?:the[[:space:]]+)?([[:alpha:]][[:alpha:][:space:]''-]{0,80}?)[[:space:]]+'
        || '(?:granted|issued|gave)[[:space:]]+(?:that|this)[[:space:]]+(authorization|authorisation|approval|consent|ratification)[[:space:]]+'
        || '(?:by|in|under)[[:space:]]+(?:its[[:space:]]+)?(?:resolution|ordinance|order|certificate|written[[:space:]]+award)[[:space:]]+'
        || '(?:no\.[[:space:]]*)?[[:alpha:]-]*[0-9][[:alnum:]-]*\y', 'i') AS recorded_satisfaction
    FROM sentences
  )
  SELECT sentence
    FROM identified
   WHERE extraction_authority_private.a2_final_ceiling_reference(sentence)
     AND (
       (article = preceding_article
         AND preceding ~* '\y(warranty|warranties|insurance|coverage|liability|deductible|indemnity)\y'
         AND preceding !~* '\y(compensation|contract[[:space:]]+price|payment|payments|nte|not[[:space:]-]+to[[:space:]-]+exceed)\y'
         AND sentence !~* '\y(compensation|contract[[:space:]]+price|payment|payments|nte|not[[:space:]-]+to[[:space:]-]+exceed)\y')
       OR (lower(btrim(regexp_replace(prerequisite[1], '^the[[:space:]]+', '', 'i'))) =
             lower(btrim(recorded_satisfaction[1]))
           AND lower(prerequisite[2]) = lower(recorded_satisfaction[2]))
       OR coalesce((
         SELECT bool_and(NOT extraction_authority_private.a2_final_ceiling_reference(part.clause)
              AND part.clause ~* '\y(warranty|warranties|insurance|coverage|liability|deductible|indemnity)\y'
              AND part.clause !~* '\y(compensation|contract[[:space:]]+price|payments?|nte|not[[:space:]-]+to[[:space:]-]+exceed)\y')
           FROM extraction_authority_private.a2_final_clauses(sentence, false) AS part(clause)
          WHERE extraction_authority_private.a2_final_qualifies(part.clause)
             OR extraction_authority_private.a2_final_condition_precedent(part.clause)
       ), false)
     );
$$;

REVOKE ALL ON FUNCTION extraction_authority_private.a2_ceiling_qualifier_exceptions(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION extraction_authority_private.a2_ceiling_authorization_clauses(
  p_snapshot jsonb, p_ref text
) RETURNS TABLE(kind text, clause text, sentence_ordinal bigint, clause_ordinal bigint)
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH exceptions AS MATERIALIZED (
    SELECT sentence FROM extraction_authority_private.a2_ceiling_qualifier_exceptions(p_snapshot) AS e(sentence)
  ), nearby AS MATERIALIZED (
    SELECT sentence FROM extraction_authority_private.a2_final_adjacent_sentences(p_snapshot, p_ref)
  ), parts AS MATERIALIZED (
    SELECT s.ordinal AS sentence_ordinal, part.ord AS clause_ordinal, part.clause,
           strpos(part.clause, substr(span.page_text, span.kw + 1, span.ce - span.kw)) > 0
             AND strpos(span.page_text, part.clause) > 0 AS contains_claim,
           extraction_authority_private.a2_final_ceiling_reference(part.clause) AS ceiling_reference,
           regexp_match(part.clause,
             '^(.*?)(\y(?:only[[:space:]]+(?:after|upon|once|when|if|through)|solely[[:space:]]+(?:after|upon|once|when|if|through)'
             || '|subject[[:space:]]+to|depends?[[:space:]]+on|contingent[[:space:]]+(?:up)?on'
             || '|upon[[:space:]]+receipt[[:space:]]+of|unless|until|before|prior[[:space:]]+to)\y)(.+)$', 'i') AS gate,
           EXISTS (SELECT 1
             FROM nearby a WHERE a.sentence = s.sentence) AS adjacent,
           s.sentence,
           extraction_authority_private.a2_final_conditioned_ceiling(s.sentence) AS named_condition
      FROM extraction_authority_private.a2_final_claim_span(p_snapshot, p_ref) span
      CROSS JOIN LATERAL extraction_authority_private.a2_final_document_sentences(p_snapshot)
        WITH ORDINALITY AS s(sentence, ordinal)
      CROSS JOIN LATERAL extraction_authority_private.a2_final_clauses(s.sentence, false)
        WITH ORDINALITY AS part(clause, ord)
      WHERE span.source_key = 'nte_amount' AND span.page_number > 0 AND span.ce > span.kw
        AND NOT EXISTS (SELECT 1 FROM exceptions e WHERE e.sentence = s.sentence)
        AND part.clause !~* '\y(propos[[:alpha:]]*|request[[:alpha:]]*|draft|would|contemplat[[:alpha:]]*)\y'
  ), scoped AS (
    SELECT *,
      clause ~* '\y(unless|without)[[:space:]]+(((both|all|the)[[:space:]]+)?parties[[:space:]]+agree|mutually[[:space:]]+agreed)\y'
        AND clause ~* '\yin[[:space:]]+writing\y' AS written_agreement,
      extraction_authority_private.a2_final_modification(clause)
        OR (ceiling_reference AND clause ~* '\y(may|can|could)[[:space:]]+[^.;]{0,50}\y(raise|increase)\y') AS changes_ceiling,
      extraction_authority_private.a2_final_condition_precedent(clause)
        OR clause ~* ('\y(only[[:space:]]+through|with[[:space:]]+the[[:space:]]+prior'
          || '|with[[:space:]]+prior|without)[[:space:]]+[^.;]{0,100}\y(approv[[:alpha:]]*|authoriz[[:alpha:]]*|amendment|addendum|consent|countersign[[:alpha:]]*)\y')
        AS limited_increase,
      -- The gate attaches to overall entitlement under the agreement. A date
      -- for an invoice, a per-delivery payment, or a task-specific release is
      -- administrative and cannot qualify the entire contract ceiling.
      gate[1] ~* '\y(pay|payment|payments|payable|compensation|remuneration|fees?|financial[[:space:]]+obligation)\y'
        AND gate[1] ~* ('\y((under|pursuant[[:space:]]+to|of|for)[[:space:]]+((this|the|said)[[:space:]]+)?(agreement|contract)'
          || '|(agreement|contract|contractual)[[:space:]]+(payment|payments|compensation|fees?))\y')
        AND gate[1] !~* ('\y(each|individual|per|periodic|periodically|installments?|milestones?|invoice|invoices'
          || '|renewal|extension|task|work[ -]order|warranty|insurance|deductible|retainage|penalty|damages)\y')
        AND gate[3] ~* ('\y(award[[:alpha:]]*|appropriat[[:alpha:]]*|authoriz[[:alpha:]]*|authoris[[:alpha:]]*|consent'
          || '|funding|funds|budget[[:space:]]+release|ratif[[:alpha:]]*|approv[[:alpha:]]*'
          || '|execut[[:alpha:]]*|countersign[[:alpha:]]*|sign[[:alpha:]]*)\y')
        AND gate[3] !~* ('\y(invoice|invoices|billing|receipts?|inspection|deliverables?|completion'
          || '|warranty|insurance|deductible|retainage|damages|task|work[ -]order|renewal|extension)\y')
        AND (
          gate[2] !~* '^(before|prior[[:space:]]+to|until|unless)$'
          OR gate[1] ~* ('\y(no|not|never|cannot|neither|prohibit[[:alpha:]]*|barred|forbidden'
            || '|ineligible|ineffective|unenforceable|unavailable|withheld)\y')
        ) AS agreement_entitlement
    FROM parts
  ), classified AS (
    SELECT *,
      CASE
        WHEN (contains_claim AND written_agreement)
          OR (changes_ceiling AND limited_increase
              AND clause ~* '\y(increas[[:alpha:]]*|rais[[:alpha:]]*|exceed[[:alpha:]]*|additional[[:space:]]+funding)\y'
              AND (ceiling_reference OR contains_claim
                OR (adjacent AND clause ~* '\yadditional[[:space:]]+funding\y'
                  AND clause ~* '\y(contractual[[:space:]]+approval|(this|the)[[:space:]]+(agreement|contract))\y')))
          THEN 'future_increase'
        WHEN NOT changes_ceiling AND (
          agreement_entitlement
          OR ((ceiling_reference OR contains_claim)
            AND (extraction_authority_private.a2_final_condition_precedent(clause)
              OR (gate[2] ~* '^upon[[:space:]]+receipt[[:space:]]+of$'
                 AND gate[3] ~* '\y(approval|authorization|authorisation|appropriation|consent|award|funding)\y'))))
          THEN 'authorization_conditional'
      END AS effect
    FROM scoped
  )
  SELECT effect, clause, sentence_ordinal, clause_ordinal FROM classified WHERE effect IS NOT NULL
  UNION ALL
  -- A leading condition can precede the clause naming the ceiling.
  SELECT 'authorization_conditional', min(c.sentence), c.sentence_ordinal, 1
    FROM classified c WHERE c.named_condition
    GROUP BY c.sentence_ordinal HAVING NOT bool_or(c.effect IS NOT NULL);
$$;

REVOKE ALL ON FUNCTION extraction_authority_private.a2_ceiling_authorization_clauses(jsonb,text)
  FROM PUBLIC, anon, authenticated, service_role;

-- Keep existing non-ceiling qualifiers and apply clause scope to NTE only.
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
  v_exceptions text[] := ARRAY[]::text[];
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
  IF v_class = 'ceiling' THEN
    SELECT coalesce(array_agg(btrim(sentence, E' \n\r\t.;!?')), ARRAY[]::text[]) INTO v_exceptions
      FROM extraction_authority_private.a2_ceiling_qualifier_exceptions(p_snapshot) AS e(sentence);
  END IF;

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
    CONTINUE WHEN btrim(v_adjacent.sentence, E' \n\r\t.;!?') = ANY(v_exceptions);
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
      CONTINUE WHEN btrim(v_sentence, E' \n\r\t.;!?') = ANY(v_exceptions);
      IF extraction_authority_private.a2_final_named_claim(v_sentence, v.source_key)
         AND (extraction_authority_private.a2_final_qualifies(v_sentence)
           OR v_sentence ~* '\yonly[[:space:]]+if\y')
         AND NOT extraction_authority_private.a2_final_modification(v_sentence) THEN
        RETURN 'claim_role_unproven';
      END IF;
      -- V1-S1/S2: anywhere in the document, a clause that names the ceiling
      -- and makes it wait on a future act (funding, certification, a vote,
      -- an authorization, an amendment, a condition).
      -- Owner decision (NTE authority, 2026-11-26): the stated amount is
      -- correctly extracted but its authorization is conditional; the
      -- candidate keeps the amount and its evidence, and is not served as
      -- an unconditional authority.
      IF v_class = 'ceiling' AND extraction_authority_private.a2_final_conditioned_ceiling(v_sentence) THEN
        RETURN 'claim_authorization_conditional';
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;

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
  IF (v_next ~* c_nonoperative OR v_next ~* c_following) AND EXISTS (
    SELECT 1 FROM extraction_authority_private.a2_ceiling_qualifier_exceptions(p_snapshot) AS e(sentence)
      WHERE btrim(e.sentence, E' \n\r\t.;!?') =
            btrim(extraction_authority_private.a2_final_unwrap(v_next), E' \n\r\t.;!?')
  ) THEN
    v_next := '';
  END IF;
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
       AND (v_next ~* c_nonoperative OR v_next ~* c_following)
       -- Owner decision (NTE authority), Case A: a condition on a future
       -- increase ("may be increased, subject to appropriation") governs the
       -- increase, not the established ceiling.
       AND NOT extraction_authority_private.a2_final_modification(v_next)) THEN
    RETURN NULL;
  END IF;
  RETURN 'claim_role_unproven';
END;
$$;

-- Keep previously established reason codes and all existing monetary, claim,
-- and applicability proofs. A previously eligible claim now also needs to
-- clear the initial-authorization check before it can enter guarded serving.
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
    extraction_authority_private.a2_final_operative_context_withholding(p_snapshot, p_path, p_ref),
    CASE WHEN p_path = '["extraction","evidence_v1","structured_fields","nte_amount"]'::jsonb AND EXISTS (
      SELECT 1 FROM extraction_authority_private.a2_ceiling_authorization_clauses(p_snapshot, p_ref) qualification
      WHERE qualification.kind = 'authorization_conditional'
    ) THEN 'claim_authorization_conditional' END)
$$;

-- Use the same semantic result as the live boundary. Revocation is append-only;
-- promoting a new generation is the existing path for new current evidence.
INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
SELECT DISTINCT g.id, ARRAY['nte_amount'], '20261127041951_v1_conditional_ceiling_authority_integrity'
  FROM public.source_output_generations g
  JOIN public.document_extraction_publications p ON p.id = g.publication_id
  JOIN public.source_output_generation_candidates c ON c.generation_id = g.id
 WHERE g.owner = 'normalization' AND g.status IN ('complete', 'evidence_qualified_partial')
   AND c.evidence_verdict = 'verified' AND c.evidence_ref IS NOT NULL
   AND c.fact->>'field_key' = 'nte_amount'
   AND NOT EXISTS (SELECT 1 FROM extraction_authority_private.a2_d1_revoked_generations r
     WHERE r.generation_id = g.id)
   AND extraction_authority_private.a2_contract_claim_withholding(
         p.preferred_payload_snapshot, c.source_path, c.evidence_ref, c.fact) = 'claim_authorization_conditional'
ON CONFLICT (generation_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.read_contract_ceiling_presentation(
  p_organization_id uuid, p_project_id uuid, p_document_id uuid
) RETURNS TABLE (
  kind text, stated_amount numeric, amount_page integer, condition text,
  publication_id uuid, generation_id uuid
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH candidates AS MATERIALIZED (
    SELECT r.fact_scope, r.withholding_reason, c.fact, c.source_path, c.evidence_ref,
           p.preferred_payload_snapshot AS snapshot, r.publication_id, r.generation_id
      FROM public.read_a2_scoped_project_facts(p_organization_id, p_project_id) r
      JOIN public.document_extraction_publications p ON p.id = r.publication_id
        AND p.organization_id = p_organization_id AND p.document_id = p_document_id
      JOIN public.source_output_generation_candidates c ON c.generation_id = r.generation_id
        AND c.fact->>'field_key' = 'nte_amount'
      WHERE r.document_id = p_document_id AND r.duplicate_of_document_id IS NULL
        AND r.field_key = 'nte_amount'
        AND ((r.fact_scope = 'withheld' AND r.candidate_ordinal = c.candidate_ordinal
              AND r.withholding_reason IN ('claim_authorization_conditional', 'claim_role_unproven'))
          OR (r.fact_scope IN ('governing', 'verified_scoped') AND c.evidence_verdict = 'verified'
              AND r.field_value_number = (c.fact->>'field_value_number')::numeric))
        AND (SELECT count(*) FROM public.source_output_generation_candidates other
          WHERE other.generation_id = r.generation_id AND other.fact->>'field_key' = 'nte_amount') = 1
        AND NOT EXISTS (
          SELECT 1 FROM public.document_fact_overrides o
          WHERE o.organization_id = p_organization_id AND o.document_id = p_document_id
            AND o.is_active AND o.field_key IN ('nte_amount', 'contract_ceiling')
            AND o.reviewed_source_sha256 = p.source_sha256)
  ), sole_candidate AS (
    SELECT c.* FROM candidates c WHERE (SELECT count(*) FROM candidates) = 1
  )
  SELECT CASE WHEN c.fact_scope = 'withheld' THEN 'authorization_conditional' ELSE 'future_increase' END,
         CASE WHEN c.fact_scope = 'withheld' THEN (c.fact->>'field_value_number')::numeric END,
         span.page_number, notice.sentence, c.publication_id, c.generation_id
    FROM sole_candidate c
    CROSS JOIN LATERAL extraction_authority_private.a2_final_claim_span(c.snapshot, c.evidence_ref) span
    CROSS JOIN LATERAL (
      SELECT string_agg(qualification.clause, E'\n' ORDER BY qualification.sentence_ordinal,
                       qualification.clause_ordinal) AS sentence
        FROM extraction_authority_private.a2_ceiling_authorization_clauses(c.snapshot, c.evidence_ref) qualification
       WHERE qualification.kind = CASE WHEN c.fact_scope = 'withheld'
         THEN 'authorization_conditional' ELSE 'future_increase' END
      HAVING count(*) > 0
    ) notice
    WHERE span.page_number > 0 AND span.source_key = 'nte_amount'
      AND (c.fact->>'field_value_number')::numeric > 0
      -- Some direct conditions are recorded under the older, broader role
      -- hold. Require the same monetary and scope proof plus the actual
      -- conditional clause before presenting one of those observations.
      AND (c.withholding_reason IS DISTINCT FROM 'claim_role_unproven' OR (
        extraction_authority_private.a2_claim_span_proves_formal(c.snapshot, c.source_path, c.evidence_ref, c.fact)
        AND extraction_authority_private.a2_monetary_claim_withholding(c.snapshot, c.evidence_ref, c.fact) IS NULL
        AND extraction_authority_private.a2_final_monetary_token_withholding(c.snapshot, c.evidence_ref) IS NULL
        AND extraction_authority_private.a2_final_competing_ceiling_withholding(c.snapshot, c.evidence_ref, c.fact) IS NULL
        AND NOT extraction_authority_private.a2_nte_sentence_disqualified(span.page_text, span.kw, span.cs, span.ce)
        AND NOT extraction_authority_private.a2_heading_marked(span.page_text,
          span.kw - length(extraction_authority_private.a2_nte_long_pre(span.page_text, span.kw)))
        AND NOT extraction_authority_private.a2_nte_prospective_change(span.page_text, span.kw, span.ce)
      ));
$$;

RESET lock_timeout;
