-- Owner-approved invariant (NTE authority, Case A): a condition on a possible
-- future adjustment does not invalidate an independently established current
-- ceiling. An unsatisfied condition on the initial ceiling still withholds it.
--
-- Two forms still lost the established ceiling after 20261127120000:
--
-- 1. Same sentence. "Contractor compensation under this agreement shall not
--    exceed $284,650, but the parties may increase this NTE only after both
--    parties sign a written amendment." a2_nte_role_withholding tested the whole
--    text after the amount (v_long_post) for condition words, so the condition
--    on the later increase withheld the amount (claim_role_unproven). Its
--    20261127120000 exemption covered only the next sentence; a semicolon ends
--    v_long_post, so the semicolon form already passed.
-- 2. Gerund. "Increasing this NTE requires prior written Board approval of the
--    increase." a2_final_ceiling_adjustment recognized modal and intransitive
--    forms only, so a2_final_conditioned_ceiling read the approval of the
--    increase as an approval of the established ceiling
--    (claim_authorization_conditional).
--
-- The correction is clause-scoped. Only a clause whose change verb takes the
-- ceiling itself (the shared a2_final_ceiling_adjustment) and that carries no
-- nonbinding wording is set aside; any other condition after the amount, such
-- as "only after Board approval" on the amount itself, still withholds.
--
-- Withholding verdicts are recorded at promotion. Existing generations are not
-- rewritten; corrected current evidence requires a fresh publication and
-- promotion, and existing revocations stay.
SET lock_timeout = '10s';

-- ── 2. The text after an amount without its later-adjustment clauses ──────
-- Mirrors a2_final_adjustment_confined's nonbinding wording: an adjustment
-- clause that is itself estimated, proposed or nonbinding is kept.
CREATE FUNCTION extraction_authority_private.a2_final_without_adjustments(p_text text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(string_agg(c.clause, ' ' ORDER BY c.ord) FILTER (WHERE NOT (
      extraction_authority_private.a2_final_ceiling_adjustment(c.clause)
      AND c.clause !~* ('\y(discussion|working[[:space:]]+assumptions?|assum(ed|ption|ptions)|approximate(ly)?|approx'
        || '|estimates?|estimated|tentative|tbd|possible|potential|proposed|illustrat[a-z]*|hypothetical|placeholder'
        || '|indicative|non-?binding|not[[:space:]]+binding|preliminary|draft|sample|example|provisional|projected'
        || '|anticipated|void|voidable)\y'))), '')
    FROM extraction_authority_private.a2_final_clauses(p_text, false) WITH ORDINALITY AS c(clause, ord)
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_without_adjustments(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- 20261117320400's a2_nte_prospective_change, tested without the sentence's
-- later-adjustment clauses. Used only by the ceiling presentation, which shows
-- a withheld amount's own condition; a proposed or requested amount is still
-- refused because its wording is not an adjustment of the ceiling.
CREATE FUNCTION extraction_authority_private.a2_nte_prospective_change_scoped(p_page text, p_kw integer, p_ce integer)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT extraction_authority_private.a2_final_without_adjustments(
      extraction_authority_private.a2_nte_long_pre(p_page, p_kw) || substr(p_page, p_kw + 1, p_ce - p_kw)
      || extraction_authority_private.a2_nte_long_post(p_page, p_ce))
    ~* ('\y(propos(ed|es|e|al|als)|request(ed|s)?|draft|would|contemplat(ed|es)'
      || '|(may|might|could)[[:space:]]+(be[[:space:]]+)?(increas|rais|amend|adjust|revis)[a-z]*'
      || '|(has|have)[[:space:]]+not[[:space:]]+(yet[[:space:]]+)?been[[:space:]]+(executed|approved|adopted|signed))\y')
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_nte_prospective_change_scoped(text, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── 1. Ceiling adjustment: 20261127120000's function, one marked change ──
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_ceiling_adjustment(p_clause text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH np AS (
    -- The aggregate ceiling as a noun phrase (as a2_final_ceiling_reference),
    -- never a cap or limit on another subject.
    SELECT '(this|that|the|such|said|above|foregoing|stated|its)[[:space:]]+'
      || '(((contract|contractual|agreement|compensation|payment|total|aggregate|overall|stated|foregoing|maximum'
      || '|not[[:space:]-]+to[[:space:]-]+exceed|nte|above)[[:space:]]+){0,3}(ceiling|ceilings|cap|nte|maximum)'
      || '|(not[[:space:]-]+to[[:space:]-]+exceed|nte|maximum|aggregate|stated|ceiling|contract)[[:space:]]+'
      || '(amount|sum|price|compensation|figure|limit))\y'
      || '(?![[:space:]]+(on|for|of|applicable[[:space:]]+to)[[:space:]]+([[:alpha:]-]+[[:space:]]+){0,2}'
      || '(liabilit|warrant|insur|indemn|damage|deductib|retain|repair|bond|coverage|task))' AS ref
  )
  SELECT coalesce(extraction_authority_private.a2_final_modification(p_clause)
    OR ((
         -- Active: a modal, then a change verb whose object is the ceiling
         -- ("may increase this NTE", "can, by amendment, raise the stated ceiling").
         p_clause ~* ('\y(may|can|could|might|shall|will)[[:space:]]+[^.;]{0,80}?\y'
           || '(increase|raise|amend|adjust|modify|revise|supplement|reduce|decrease)[[:space:]]+' || np.ref)
         -- Intransitive: the ceiling as the subject of the change ("this NTE may increase").
         OR p_clause ~* (np.ref || '[[:space:]]+(may|can|could|might|shall|will)[[:space:]]+(not[[:space:]]+)?'
           || '(only[[:space:]]+)?(increase|rise|change)\y')
         -- [20261127180000] Gerund subject: the clause opens with the change of
         -- the ceiling ("Increasing this NTE requires prior Board approval").
         OR p_clause ~* ('^[^[:alnum:]]*(increasing|raising|amending|adjusting|modifying|revising|supplementing'
           || '|reducing|decreasing|exceeding)[[:space:]]+' || np.ref))
       -- Not a change when the same clause also authorizes or establishes the
       -- ceiling ("the Board will approve or revise the stated ceiling").
       AND p_clause !~* ('\y(approv|authori[sz]|ratif|award|appropriat|fund|establish|confirm|accept|execut)[[:alpha:]]*\y'
           || '[^.;]{0,40}' || np.ref)), false)
    FROM np
$$;

-- ── 3. NTE role: 20261127120000's function, two marked changes ──────────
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
     -- [20261127180000] Conditions and nonbinding wording after the amount are
     -- tested without the clauses that only change the ceiling later ("…
     -- $284,650, but the parties may increase this NTE only after …").
     AND extraction_authority_private.a2_final_without_adjustments(v_long_post) !~* c_following
     -- [closure] a component of the compensation, not the compensation.
     AND v_subject !~* (c_comp || '.*\y(includ(e|es|ed|ing)|comprises?|comprising|consists?|consisting'
        || '|contains?|containing|covers?|covering)\y')
     -- [closure] a condition or nonbinding statement after the amount (the
     -- long sentence, ending at a numbered paragraph on a new line).
     AND extraction_authority_private.a2_final_without_adjustments(
           regexp_replace(v_long_post, '\n[[:space:]]*(\(?[0-9]+(\.[0-9]+)*[.)]?|\([a-z]\)|[ivx]+[.)])[[:space:]].*$', ''))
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
       AND NOT extraction_authority_private.a2_final_modification(v_next)
       -- [20261127120000] The active and intransitive forms ("the parties may
       -- increase this NTE", "this NTE may increase"), confined to the change.
       AND NOT extraction_authority_private.a2_final_adjustment_confined(v_next)) THEN
    RETURN NULL;
  END IF;
  RETURN 'claim_role_unproven';
END;
$$;

-- ── 4. Operative context: 20261127120000's function, one marked change ──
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
     AND NOT extraction_authority_private.a2_final_modification(v_tail)
     -- [20261127180000] The rest of the claim's sentence only changes the ceiling later.
     AND NOT (v_class = 'ceiling' AND extraction_authority_private.a2_final_adjustment_confined(v_tail)) THEN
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
       AND NOT extraction_authority_private.a2_final_modification(v_adjacent.sentence)
       -- [20261127120000] A qualification confined to a future change of the ceiling.
       AND NOT (v_class = 'ceiling' AND extraction_authority_private.a2_final_adjustment_confined(v_adjacent.sentence)) THEN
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
         AND NOT extraction_authority_private.a2_final_modification(v_sentence)
         -- [20261127120000] A qualification confined to a future change of the ceiling.
         AND NOT (v_class = 'ceiling' AND extraction_authority_private.a2_final_adjustment_confined(v_sentence)) THEN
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

-- ── 5. Presentation: 20261127041951's function, one marked change ──────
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
        -- [20261127180000] A later-adjustment clause in the same sentence ("…, but the
        -- parties may increase this NTE by written amendment") is not a
        -- prospective change of the stated amount.
        AND NOT extraction_authority_private.a2_nte_prospective_change_scoped(span.page_text, span.kw, span.ce)
      ));
$$;

-- ── 6. Upgrade: same append-only revocation statement as 20261127120000 ─
-- Nothing previously withheld or revoked is restored here.
INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
SELECT DISTINCT g.id, ARRAY['nte_amount'], '20261127180000_v1_case_a_adjustment_clause_scope'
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

RESET lock_timeout;
