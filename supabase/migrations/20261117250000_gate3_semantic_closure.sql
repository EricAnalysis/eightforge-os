-- V1 final semantic closure (Codex independent re-audit 2026-11-24, Audit A:
-- D-01, M-01, M-02, M-03). Withhold-only for every reproduced defect; no
-- table, constraint or grant change other than the REVOKEs below. Each
-- function keeps its name and signature, so the wrapper
-- (a2_contract_claim_withholding), a2_claim_span_proves, the classifier, the
-- binding trigger and the D1 guard reach the new rules by name.
--
-- M-02 token integrity (a2_monetary_claim_withholding). The capture is read
-- as one complete token with explicit boundaries; anything that is not a
-- boundary the token grammar knows withholds (claim_value_incomplete):
--   - grouping: a digit group continued by a space-like separator (no-break,
--     narrow no-break, thin, figure space) or an apostrophe ("$500 000",
--     "$500'000"), or by a plain space and three digits when the capture has
--     no decimal point;
--   - sign: a minus, hyphen, dash or plus attached before the currency marker
--     ("-$500,000", "−$500,000"); for the NTE ceiling also an opening
--     parenthesis attached before it ("($500,000)"), except the restatement of
--     an amount written in words ("... Dollars ($500,000)");
--   - currency: an attached prefix that is an upper-case code (other than US)
--     or a known currency code in any case ("chf$", "cad$"); a currency code or
--     name before the marker across spaces ("CAD $", "euro $"); a currency code
--     or name after the amount ("$500,000 SEK"); "USD" glued to more letters
--     or digits ("$500,000USD0");
--   - magnitude: a spaced single-letter magnitude ("$1.5 T", "$1.5 M") joins
--     the unsupported magnitudes (the supported ones stay scaled,
--     claim_derived_value_unsupported);
--   - unit (NTE ceiling): "a" / "an" + noun, every, daily, weekly, monthly,
--     annually, yearly join per / slash / each / hourly ("$500 a cubic yard").
--
-- M-01 operative ceilings (a2_nte_role_withholding). Three additions:
--   - a component cap: an inclusion verb (includes / including / comprises /
--     consists / contains / covers) after the compensation subject and before
--     the keyword ("Compensation ... includes a storage charge not to
--     exceed") binds the amount to a component, not the compensation;
--   - a following condition or nonbinding statement in the same (long)
--     sentence: if, only after|if|upon|when|once, conditional, conditioned,
--     provisional, hypothetical, illustrat*, estimate(s), nonbinding, null,
--     void, not binding|effective|operative|enforceable|final, no (legal)
--     force|effect, of no force|effect, for reference|information|comparison|
--     illustration|example ("if the board signs off", "has no force or
--     effect", "which is an estimate only"). "unless ..." (a modification
--     mechanism) is not a condition;
--   - the next sentence, also across a paragraph break or a page break, when
--     it refers back to the ceiling (this / that / it / such, the foregoing,
--     or a ceiling noun as its subject: ceiling, limit, cap, figure, amount,
--     sum, maximum, NTE, compensation, price, total) and carries any of those
--     markers or the existing following-condition markers ("This ceiling is
--     effective only after the board signs.", "This figure is for
--     illustration only and is not binding.").
--   Approval is never inferred.
--
-- M-03 competing ceilings (a2_monetary_claim_withholding conflict scan). The
-- scan also reads "limited to", "limit of", "ceiling of" and "not|no greater
-- than". Each competing amount is classified before comparison:
--   - a2_nte_sentence_disqualified (penalties, deposits, bids, statutes, ...)
--     now ignores an inclusion phrase AFTER the amount ("... capped at
--     $600,000 including all expenses" is a compensation ceiling and competes;
--     "... shall not exceed $500,000 including travel and expenses" is the
--     agreement's ceiling). The same function serves the claim's own role rule,
--     so the classification is identical for the claim and its competitors;
--   - an amount whose own clause names a subject with no compensation, payment
--     or party term (a2_nte_other_subject: "Equipment rental is capped at
--     $600,000.") bounds something else and is skipped. A subject that is
--     empty, a pronoun, a compensation/payment/contract term or a party
--     ("The Owner shall pay no more than", "It is capped at", "Not to exceed")
--     still competes. Every other differing amount still withholds.
--
-- D-01 applicability (a2_claim_applicability_withholding):
--   - label qualifiers add candidate, provisional, preliminary, placeholder,
--     assumed, specimen, template, suggested, possible, potential;
--   - inapplicability markers add no (legal) force|effect, of no force|effect,
--     null, ineffective, invalid, not effective|operative|valid|in force|in
--     effect, disregard, ignore, rescinded, revoked, withdrawn, cancel(l)ed,
--     erroneous, in error, provisional, candidate, preliminary, illustrative,
--     estimate(d|s), reference|information|illustration|comparison (purposes)
--     only;
--   - the next sentence refers back to the value when it starts with
--     this / that / such / these / those / it, names "the above|foregoing|
--     said|listed|stated|preceding|named ...", restates the value, or has the
--     field's own label noun as its subject ("The expiration date is ...",
--     "The contractor above ..."); a next line that starts with a marker is a
--     bare annotation of the value ("For comparison only");
--   - when the value's page ends, the next sentence is read from the next page;
--   - a heading-like line above the value (up to five short lines without
--     terminal punctuation) that marks the text as hypothetical, illustrative,
--     a specimen, template, draft, proposed, superseded, void, provisional,
--     preliminary, nonbinding or for comparison / reference only withholds.
--
-- The one relaxation is deliberate and narrow: an inclusion phrase after the
-- amount no longer disqualifies the agreement's own ceiling ("including
-- travel and expenses"), so that one classification serves both the claim
-- and its competitors. It cannot verify a ceiling the earlier rules would
-- have refused for any other reason; historical generations are not
-- re-promoted (only the revocation scan below runs).
--
-- Generations holding a verified claim-span candidate that the current rules
-- refuse are revoked through the existing ledger (history kept; a ledgered
-- generation stays as recorded; regeneration restores service).
SET lock_timeout = '10s';

-- M-03: the inclusion phrase after the amount ("including all expenses") is
-- not the subject of the bound; everything else is 20261117240000's rule.
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_nte_sentence_disqualified(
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
      -- [closure] the long sentence after the amount, cut at an inclusion phrase.
      || regexp_replace(extraction_authority_private.a2_nte_long_post(p_page, p_ce),
           '\y(including|inclusive[[:space:]]+of|includes|which[[:space:]]+includes?)\y.*$', '', 'i') AS v) s
$$;

-- M-03: the clause before the bound's keyword (0-based offset p_kw) names a
-- subject with no compensation, payment, contract or party term: the amount
-- bounds something else ("Equipment rental is capped at"). An empty subject,
-- or one made only of pronouns, determiners, auxiliaries, prepositions and
-- section references, is unknown and does NOT count as another subject.
CREATE FUNCTION extraction_authority_private.a2_nte_other_subject(p_page text, p_kw integer)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT s.subj !~* ('\y(compensat[a-z]*|pay|pays|paid|payable|payments?|fees?|prices?|pricing|sums?|amounts?'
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
         ~ '[[:alpha:]]{2,}'
  FROM (SELECT replace(regexp_replace(right(left(extraction_authority_private.a2_nte_masked(p_page), p_kw), 300),
    '^.*([.!?;][[:space:]]|\n[[:space:]]*\n|[,:(]|\y(and|but|or|whereas|while)\y)', ''), '_', ' ') AS subj) s
$$;

-- M-01 / D-01: a heading above the line holding 0-based offset p_at (up to five
-- heading-like lines: at most 80 characters, no terminal punctuation; blank
-- lines skipped) marks the text below it as not operative.
CREATE FUNCTION extraction_authority_private.a2_heading_marked(p_page text, p_at integer)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_above text := regexp_replace(left(p_page, p_at), '[^\n]*$', '');
  v_line text;
BEGIN
  FOR i IN 1..5 LOOP
    v_above := regexp_replace(v_above, '[[:space:]]+$', '');
    EXIT WHEN v_above = '';
    v_line := coalesce(substring(v_above FROM '[^\n]*$'), '');
    EXIT WHEN length(v_line) > 80 OR v_line ~ '[.;!?]["''”’)]*$';
    IF v_line ~* ('\y(hypothetical|illustrative|illustration|specimen|template|draft|proposed|superseded|void'
         || '|provisional|preliminary|nonbinding|non-binding)\y|\ynot[[:space:]]+binding\y'
         || '|\yfor[[:space:]]+(comparison|reference|illustration|information)\y|\ycomparison[[:space:]]+only\y') THEN
      RETURN true;
    END IF;
    v_above := left(v_above, length(v_above) - length(v_line));
  END LOOP;
  RETURN false;
END;
$$;

-- M-01 / D-01: the sentence (or line) just before 0-based offset p_at
-- disclaims what follows: it points forward (following, below, hereafter,
-- hereinafter, next) and carries a marker of p_marker ("The following figure
-- is for illustration only.").
CREATE FUNCTION extraction_authority_private.a2_forward_disclaimer(p_page text, p_at integer, p_marker text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(s.prev ~* '\y(following|below|hereafter|hereinafter|next)\y' AND s.prev ~* p_marker, false)
  FROM (SELECT substring(regexp_replace(left(p_page, p_at), '[[:space:]]+$', '')
    FROM '([^.;!?\n]*[.;!?:]?)$') AS prev) s
$$;

-- 20261117240000's a2_nte_role_withholding with the marked M-01 closure changes.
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
     AND NOT (v_next ~* ('^[^[:alnum:]]*((this|that|it|such|these|those)\y'
           || '|the[[:space:]]+(above|foregoing|preceding|stated)\y'
           || '|((the|said|its|our)[[:space:]]+)?([[:alpha:]-]+[[:space:]]+){0,2}(ceiling|limit|limitation|cap|figure'
           || '|amount|sum|maximum|nte|not[[:space:]-]+to[[:space:]-]+exceed|compensation|price|total)\y)')
       AND (v_next ~* c_nonoperative OR v_next ~* c_following)) THEN
    RETURN NULL;
  END IF;
  RETURN 'claim_role_unproven';
END;
$$;

-- 20261117240000's a2_claim_applicability_withholding with the marked D-01 closure changes.
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_claim_applicability_withholding(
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
  v_value text;
  v_noun text;
  c_marker constant text :=
    '((does|do|shall|will)[[:space:]]+not[[:space:]]+apply|\ynot[[:space:]]+applicable|\yinapplicable'
    || '|\ydiffer(s|ent)?[[:space:]]+from|\yfor[[:space:]]+comparison|\ycomparison[[:space:]]+only'
    || '|\yfor[[:space:]]+(reference|illustration|information|informational)[[:space:]]+(purposes[[:space:]]+)?only'
    || '|\ysubject[[:space:]]+to[^.;\n]{0,60}\y(approval|ratification|adoption|confirmation)'
    || '|\yif[[:space:]]+approved|\ypending[^.;\n]{0,40}\y(approval|ratification|adoption|execution)'
    || '|\ynot[[:space:]]+binding|\ynon-?binding|\y(proposed|tentative|draft|hypothetical|placeholder|superseded|void)\y'
    || '|\yno[[:space:]]+longer|\yto[[:space:]]+be[[:space:]]+determined|\ytbd\y'
    -- [closure] further inapplicability markers.
    || '|\yno[[:space:]]+(legal[[:space:]]+)?(force|effect)\y|\yof[[:space:]]+no[[:space:]]+(force|effect)\y'
    || '|\y(null|ineffective|invalid|rescinded|revoked|withdrawn|cancell?ed|erroneous|provisional|candidate'
    || '|preliminary|illustrative|estimated?|estimates)\y'
    || '|\ynot[[:space:]]+(effective|operative|valid|in[[:space:]]+(force|effect))\y'
    || '|\ydisregard|\yignore\y|\yin[[:space:]]+error\y|\y(replaced|obsolete)\y'
    || '|\y(reference|information|illustration|comparison)[[:space:]]+(purposes[[:space:]]+)?only\y)';
  -- [closure] a copula: the next sentence says what the referenced value IS.
  c_copula constant text :=
    '[[:space:]]+((is|was|are|were|has|have|had)|(shall|will|should|may|must|would)[[:space:]]+be)\y';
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
       || '|illustrative|requested|pending|superseded|prospective'
       -- [closure] further label qualifiers.
       || '|candidate|provisional|preliminary|placeholder|assumed|specimen|template|suggested|possible|potential)\y') THEN
    RETURN 'claim_role_unproven';
  END IF;
  -- [closure] a heading, or a disclaimer of what follows, above the label clause.
  IF extraction_authority_private.a2_heading_marked(v_page, v_cs - length(v_pre))
     OR extraction_authority_private.a2_forward_disclaimer(v_page, v_cs - length(v_pre), c_marker) THEN
    RETURN 'claim_role_unproven';
  END IF;
  -- The rest of the value's sentence on its line.
  v_rest := substr(v_page, v_ce + 1);
  v_tail := coalesce(substring(v_rest FROM '^([^\n]*?)(?:[.;!?](?:[[:space:]]|$)|\n|$)'), '');
  IF v_tail ~* c_marker THEN RETURN 'claim_role_unproven'; END IF;
  -- The next sentence of the paragraph.
  v_after := substr(v_rest, length(coalesce(substring(v_rest
    FROM '^([^\n]*?(?:[.;!?](?:[[:space:]]|$)|\n|$))'), '')) + 1);
  -- [closure] when the page ends, the next page continues the text.
  IF v_after ~ '^[[:space:]]*$' THEN
    SELECT p.value->>'text' INTO v_after
      FROM jsonb_array_elements(CASE
        WHEN jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,page_text}') = 'array'
        THEN p_snapshot #> '{extraction,evidence_v1,page_text}' ELSE '[]'::jsonb END) p(value)
      WHERE (p.value->>'page_number') ~ '^[0-9]+$'
        AND (p.value->>'page_number')::integer = (v_span->>'page')::integer + 1 LIMIT 1;
    v_after := regexp_replace(coalesce(v_after, ''), '^[[:space:]]+', '');
  END IF;
  IF v_after !~ '^[ \t]*\n' THEN
    v_next := coalesce(substring(v_after FROM '^[ \t]*([^\n]{0,200}?)(?:[.;!?](?:[[:space:]]|$)|\n|$)'), '');
    -- [closure] what refers back to the value: an anaphor (unchanged), "the
    -- above|foregoing|listed|stated|preceding|named <word>", the value restated
    -- as a subject, or the field's own label noun as a subject ("The expiration
    -- date is ...", "The contractor above was ..."); and a next line that starts
    -- with a marker annotates the value ("For comparison only").
    v_value := regexp_replace(substr(v_page, v_cs + 1, v_ce - v_cs), '[[:punct:][:space:]]+$', '');
    v_noun := CASE WHEN v_key IN ('owner_name') THEN '(owner|client)'
      WHEN v_key IN ('contractor_name', 'vendor_name') THEN '(contractor|vendor|consultant)'
      ELSE '(date|expiration|expiry|effective|term|termination|commencement|execution)' END;
    IF v_next ~* ('^[^[:alnum:]]*' || c_marker)
       OR (v_next ~* c_marker
         AND (v_next ~* ('^[^[:alnum:]]*(this|that|such|these|those|it|the[[:space:]]+(above|foregoing|said|listed|stated|preceding|named))\y')
           OR v_next ~* '\ythe[[:space:]]+(above|foregoing|listed|stated|preceding|named)[[:space:]]+[[:alpha:]]'
           OR (length(v_value) >= 4 AND position(lower(v_value) IN lower(v_next)) > 0
             AND substr(lower(v_next), position(lower(v_value) IN lower(v_next)) + length(v_value)) ~* ('^' || c_copula))
           OR v_next ~* ('^[^[:alnum:]]*(the[[:space:]]+)?((above|foregoing|said|listed|stated|preceding|named)[[:space:]]+)?'
                || '([[:alpha:]-]+[[:space:]]+)?' || v_noun || '([[:space:]]+[[:alpha:]-]+)?'
                || '([[:space:]]+(above|listed|named|shown|stated))?' || c_copula))) THEN
      RETURN 'claim_role_unproven';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

-- 20261117240000's a2_monetary_claim_withholding with the marked M-02 / M-03 closure changes.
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
  v_lead text;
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
  -- [closure] a / an + noun, every, for each|every, daily ... annually join the unit rates.
  c_unit_rate constant text :=
    '^[[:space:]]*(per\y|/[[:space:]]*[A-Za-z]|each\y|every\y|hourly\y|daily\y|weekly\y|monthly\y|annually\y|yearly\y'
    || '|for[[:space:]]+(each|every)\y|an?[[:space:]]+[A-Za-z])';
  -- [closure] a spaced single-letter magnitude ("$1.5 T") is unsupported too.
  c_unsupported_magnitude constant text :=
    '^([[:space:]]*(trillion|mil|mill|mln|mn|bn|mm|tn)\.?(?![A-Za-z])|(MM|BN|B|T|m|k)(?![A-Za-z0-9])'
    || '|[[:space:]]+(k|m|b|t)\.?(?![A-Za-z0-9/&''’-]))';
  -- [closure] currency codes (any case) and names; prefixes attach to "$".
  c_currency_code constant text :=
    'cad|aud|nzd|hkd|sgd|mxn|cdn|eur|gbp|chf|jpy|sek|nok|dkk|cny|rmb|inr|brl|zar|twd|ntd|krw|ars|clp|cop'
    || '|bsd|bbd|bzd|bmd|kyd|xcd|fjd|jmd|ttd|lrd|nad|sbd|srd|gyd|bnd';
  c_currency_name constant text :=
    'euros?|pounds?|sterling|yen|yuan|renminbi|francs?|pesos?|rupees?|reais|rand|kron(a|e|or|er)'
    || '|canadian|australian|mexican|singapore|taiwan(ese)?|hong[[:space:]]+kong|new[[:space:]]+zealand';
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
  -- [closure] Grouping continued past the capture: a space-like separator or
  -- an apostrophe before a digit, or a plain space and a three-digit group
  -- after an integer capture ("$500 000", "$500'000", "$500 000").
  IF v_after ~ '^[    ''’][0-9]'
     OR (v_digits !~ '\.' AND v_after ~ '^[ \t][0-9]{3}(?![0-9])')
     OR v_before ~ '[0-9][    ''’]\$?[[:space:]]*$' THEN
    RETURN 'claim_value_incomplete';
  END IF;
  -- Magnitude: supported (scaled, unreplayable) before unsupported.
  IF v_after ~* '^[[:space:]]*(thousand|million|billion)(?![A-Za-z])' OR v_after ~ '^(K|M)(?![A-Za-z0-9/&-])' THEN
    RETURN 'claim_derived_value_unsupported';
  END IF;
  IF v_after ~* c_unsupported_magnitude THEN
    RETURN 'claim_value_incomplete';
  END IF;
  -- Currency. A letter prefix on the "$".
  v_marker_before := CASE WHEN v_capture ~ '^\$' THEN v_before || '$' ELSE v_before END;
  v_prefix := substring(v_marker_before FROM '(?:^|[^A-Za-z])([A-Za-z]{1,3})\$[[:space:]]*$');
  IF (v_prefix ~ '^[A-Z]+$' AND v_prefix <> 'US')
     OR upper(v_prefix) IN ('CA', 'C', 'A', 'AU', 'NZ', 'HK', 'S', 'SG', 'MX', 'NT', 'R',
                            'CAD', 'AUD', 'NZD', 'HKD', 'SGD', 'MXN', 'CDN')
     OR v_after ~* '^[[:space:]]*(CAD|AUD|NZD|MXN|EUR|GBP|CDN|HKD|SGD|JPY|CHF)\y' THEN
    RETURN 'claim_value_incomplete';
  END IF;
  -- [closure] The token's left boundary: the text before the "$" (and any
  -- attached letter prefix).
  v_lead := CASE WHEN v_marker_before ~ '\$[[:space:]]*$'
    THEN regexp_replace(v_marker_before, '\$[[:space:]]*$', '') END;
  IF v_lead IS NOT NULL AND (
       -- a known currency code attached in any case ("chf$"), or a code or
       -- currency name before the marker across spaces ("CAD $", "euro $");
       v_lead ~* ('(^|[^A-Za-z])(' || c_currency_code || ')$')
       OR v_lead ~* ('(^|[^A-Za-z])(' || c_currency_code || '|' || c_currency_name || ')[[:space:]]+$')
       -- a sign attached before the marker ("-$", "−$", "+US$").
       OR v_lead ~ '(^|[^0-9A-Za-z])[-−–—+]([A-Za-z]{1,3})?$') THEN
    RETURN 'claim_value_incomplete';
  END IF;
  -- [closure] the token's right boundary: a currency code or name after the
  -- amount (also in parentheses or "in ..."), and "USD" glued to more letters or digits.
  IF v_after ~* ('^[[:space:]]*(\([[:space:]]*|in[[:space:]]+)?(' || c_currency_code || '|' || c_currency_name || ')\y')
     OR v_after ~* '^[[:space:]]*usd[A-Za-z0-9]' THEN
    RETURN 'claim_value_incomplete';
  END IF;
  IF NOT v_is_nte THEN RETURN NULL; END IF;

  -- NTE ceiling only: non-amounts, unit rates, qualifiers, conflicting ceilings.
  IF v_after ~* c_non_amount OR v_after ~* c_unit_rate THEN RETURN 'claim_value_incomplete'; END IF;
  -- Any other attached letter ([closure] "USD" only as a whole word), and ranges, from either end.
  IF (v_after ~ '^[A-Za-z]' AND v_after !~* '^usd(?![A-Za-z0-9])')
     OR v_after ~* '^[[:space:]]*([-–—]|to\y|through\y|thru\y)[[:space:]]*(us)?\$?[[:space:]]*[0-9]'
     OR v_marker_before ~* '\y(between|from)[[:space:]]+((us)?\$)?[[:space:]]*$'
     OR v_marker_before ~* '[0-9][[:space:]]*([-–—]|\yto|\ythrough|\ythru)[[:space:]]*((us)?\$)?[[:space:]]*$'
     OR v_marker_before ~* '\ybetween[[:space:]]+((us)?\$)?[[:space:]]*[0-9][0-9,.]*[[:space:]]+and[[:space:]]+((us)?\$)?[[:space:]]*$' THEN
    RETURN 'claim_value_incomplete';
  END IF;
  -- [closure] an accounting parenthesis attached before the marker ("($500,000)"),
  -- unless it restates an amount written in words ("... Dollars ($500,000)").
  IF v_lead ~ '\(([A-Za-z]{1,3})?$' AND v_lead !~* '\ydollars?[[:space:]]*\(([A-Za-z]{1,3})?$' THEN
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
    -- [closure] "limited to", "limit of", "ceiling of", "not|no greater than" join the grammars.
    SELECT m FROM regexp_matches(v_text,
        '(\y(?:not[[:space:]-]+(?:to[[:space:]-]+)?exceed|nte|maximum[[:space:]]+(?:amount|contract|price|of)'
        || '|capped[[:space:]]+at|cap[[:space:]]+of|(?:not|no)[[:space:]]+(?:more|greater)[[:space:]]+than|exceed'
        || '|limited[[:space:]]+to|limit[[:space:]]+of|ceiling[[:space:]]+of)\y'
        || '[^$]{0,120}\$[[:space:]]*([0-9,]+(?:\.[0-9]{1,2})?))', 'gi') m
  LOOP
    v_pos := strpos(substr(v_text, v_cursor), v_m[1]) + v_cursor - 1;
    v_cursor := v_pos + length(v_m[1]);
    v_tail := substr(v_text, v_cursor, 40);
    CONTINUE WHEN v_tail ~* c_unit_rate OR v_tail ~* c_non_amount;
    -- An amount that bounds something else is not a competing ceiling.
    CONTINUE WHEN extraction_authority_private.a2_nte_sentence_disqualified(
      v_text, v_pos - 1, v_cursor - 1 - length(v_m[2]), v_cursor - 1);
    -- [closure] nor is one whose own clause names another subject.
    CONTINUE WHEN extraction_authority_private.a2_nte_other_subject(v_text, v_pos - 1);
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

REVOKE ALL ON FUNCTION extraction_authority_private.a2_nte_sentence_disqualified(text, integer, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_nte_other_subject(text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_nte_role_withholding(jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_claim_applicability_withholding(jsonb, jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_monetary_claim_withholding(jsonb, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- Generations that verified a claim-span candidate the current rules refuse
-- (upgrade scan; rows and evidence kept; a ledgered generation stays as recorded).
INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
SELECT g.id, array_agg(DISTINCT c.fact->>'field_key' ORDER BY c.fact->>'field_key'),
       '20261117250000_gate3_semantic_closure'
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
