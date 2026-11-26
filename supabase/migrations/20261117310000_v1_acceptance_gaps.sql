-- V1 remaining acceptance gaps (Codex corrected acceptance, 2026-11-25).
-- No change to the meaning of any existing row; withhold-only for claims.
--
-- 1. Effective authority revision. public.authority_revision(documents) is a
--    computed field (PostgREST: select=authority_revision) digesting everything
--    that changes a document's effective authority without changing its bytes:
--    the materialized source pair, the current A1 publication and authority
--    version, every A2 generation (normalization and contract_rate_rows) with
--    its revocation, and the document's corrections, reviews and region
--    assertions. A stored validation summary records it per dependent
--    document; readers compare. Read-only: no lock, no trigger, no write.
--
-- 2. Semantic proof (a2_contract_claim_withholding reaches these by name):
--    - a soft line wrap (a line break followed by lower-case text) is one
--      sentence ("…vote of the Board\nbefore it becomes enforceable.");
--    - a claim that opens its page reads the previous page's last sentence;
--    - a sentence anywhere in the document that conditions the ceiling
--      ("This cap requires a favorable vote of the Board.") withholds it, and a
--      differently priced cap for a renewal, extension, option year or phase
--      anywhere in the document leaves its term scope unresolved;
--    - "$410,000 ± $8,000" (a tolerance band) is not an exact ceiling;
--    - planning-only wording is narrowed to planning-only contexts, so
--      "capital planning services" is ordinary operative text again.
--    Historical generations the corrected predicate refuses are revoked through
--    the existing ledger. A generation 20261117300000 revoked stays revoked
--    (the ledger is immutable history); a new A1 publication regenerates it
--    under the corrected rules, which is the supported recovery path.
--
-- 3. Intelligence traces are stamped with the source they describe. Existing
--    traces are stamped only where the document's whole source history is its
--    current source; any other trace stays unstamped (it supplies no current
--    contract truth until the document is reprocessed).
--
-- 4. Relationship receipts written before this release hashed the normalized
--    relationship only. They are marked intent_format 1; an exact retry of such
--    a request replays when its normalized intent matches and the rest of its
--    intent agrees with the decision's durable journal (reason and evidence
--    reference) and proposal review. What durable evidence cannot verify is
--    refused (55000 'legacy decision receipt intent unverifiable'), never
--    assumed. New receipts (format 2) hash the whole intent.
SET lock_timeout = '10s';

-- ── 1. Effective authority revision ───────────────────────────────────────
CREATE FUNCTION public.authority_revision(p_document public.documents)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_role text := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role';
BEGIN
  -- Members see the revision of their own organization's documents only.
  IF coalesce(v_role IN ('anon', 'authenticated'), false) AND NOT EXISTS (
       SELECT 1 FROM public.user_profiles up
        WHERE up.id = auth.uid() AND up.organization_id = p_document.organization_id) THEN
    RETURN NULL;
  END IF;
  RETURN md5(concat_ws('|',
    'authority_revision_v1',
    p_document.current_source_sha256,
    p_document.current_source_artifact_id::text,
    (SELECT concat_ws(',', a.current_publication_id::text, a.authority_version::text, a.preferred_extraction_id::text)
       FROM public.document_extraction_authority a
      WHERE a.document_id = p_document.id AND a.organization_id = p_document.organization_id),
    (SELECT string_agg(concat_ws(':', g.id::text, g.owner, g.status, (r.generation_id IS NOT NULL)::text), ',' ORDER BY g.id)
       FROM public.source_output_generations g
       LEFT JOIN extraction_authority_private.a2_d1_revoked_generations r ON r.generation_id = g.id
      WHERE g.document_id = p_document.id AND g.organization_id = p_document.organization_id),
    (SELECT string_agg(concat_ws(':', o.id::text, o.is_active::text, o.reviewed_source_sha256), ',' ORDER BY o.id)
       FROM public.document_fact_overrides o
      WHERE o.document_id = p_document.id AND o.organization_id = p_document.organization_id),
    (SELECT string_agg(concat_ws(':', v.id::text, v.review_status, v.reviewed_at::text, v.reviewed_source_sha256), ',' ORDER BY v.id)
       FROM public.document_fact_reviews v
      WHERE v.document_id = p_document.id AND v.organization_id = p_document.organization_id),
    (SELECT string_agg(concat_ws(':', h.id::text, h.status), ',' ORDER BY h.id)
       FROM public.human_fact_assertions h
      WHERE h.source_document_id = p_document.id AND h.organization_id = p_document.organization_id)));
END;
$$;
REVOKE ALL ON FUNCTION public.authority_revision(public.documents) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.authority_revision(public.documents) TO authenticated, service_role;

-- ── 2. Semantic proof ──────────────────────────────────────────────────────
-- A soft line wrap is part of the sentence (length preserved: offsets hold).
CREATE FUNCTION extraction_authority_private.a2_final_unwrap(p_text text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT regexp_replace(coalesce(p_text, ''), '\n(?=[[:blank:]]*[a-z])', ' ', 'g')
$$;

CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_claim_span(p_snapshot jsonb, p_ref text)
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
  SELECT extraction_authority_private.a2_final_unwrap(p.value->>'text'), (v_span->>'start')::integer,
         (v_span->>'start')::integer + (v_span->>'capture_start')::integer,
         (v_span->>'start')::integer + (v_span->>'capture_end')::integer,
         (v_span->>'page')::integer,
         CASE WHEN jsonb_typeof(v_span->'source_path') = 'array' THEN v_span->'source_path'->>(jsonb_array_length(v_span->'source_path') - 1) END
    FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,page_text}') p(value)
   WHERE p.value->'page_number' = v_span->'page' AND p.value->>'text' IS NOT NULL
   LIMIT 1;
END;
$$;

-- The text of another page (unwrapped), or ''.
CREATE FUNCTION extraction_authority_private.a2_final_page(p_snapshot jsonb, p_page integer)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce((SELECT extraction_authority_private.a2_final_unwrap(p.value->>'text')
     FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,page_text}') p(value)
    WHERE (p.value->>'page_number') ~ '^[0-9]+$' AND (p.value->>'page_number')::integer = p_page LIMIT 1), '')
$$;

-- Every sentence of the document (unwrapped; a line or a terminated clause).
CREATE FUNCTION extraction_authority_private.a2_final_document_sentences(p_snapshot jsonb)
RETURNS SETOF text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT btrim(m[1])
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,page_text}') = 'array'
           THEN p_snapshot #> '{extraction,evidence_v1,page_text}' ELSE '[]'::jsonb END) p(value)
    CROSS JOIN LATERAL regexp_matches(extraction_authority_private.a2_final_unwrap(p.value->>'text'),
      '([^.;!?\n]+[.;!?]?)', 'g') m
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
    OR p_sentence ~* ('\yplanning[[:space:]]+(only|purposes?|worksheets?|calendars?|drafts?|estimates?|exercises?)\y'
      || '|\y(budget|budgetary|procurement)[[:space:]]+(planning[[:space:]]+)?worksheets?\y'
      || '|\ypurposes?[[:space:]]+only\y')
    OR (p_sentence ~* ('\y(approv(al|als|e|es|ed|ing)|ratif(y|ies|ied|ication)|consent|authori[sz](ation|e|ed)'
          || '|sign[[:space:]-]?off|countersign[a-z]*|execution|executed|adopt(ion|ed)|vot(e|es|ed|ing))\y')
        AND p_sentence ~* ('\y(required|requires|require|subject[[:space:]]+to|pending|contingent|conditional|conditioned'
          || '|until|before|upon|after|following|once|when|if|unless|only|effective|effect|enforceable)\y'))
    OR p_sentence ~* ('\y(subject[[:space:]]+to|contingent[[:space:]]+(up)?on|conditional[[:space:]]+(up)?on)\y'
      || '|\y(take|takes|taking)[[:space:]]+effect\y|\y(becomes?|become|only)[[:space:]]+(effective|enforceable)\y'), false)
$$;

CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_adjacent_sentences(p_snapshot jsonb, p_ref text)
RETURNS TABLE (ordinal integer, sentence text) LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v record;
  v_pre text;
  v_lead text;
  v_tail text;
  v_before text;
  v_rest text;
  v_next text;
  v_count integer := 0;
  v_crossed boolean := false;
BEGIN
  SELECT * INTO v FROM extraction_authority_private.a2_final_claim_span(p_snapshot, p_ref);
  IF v.page_text IS NULL OR v.ce > length(v.page_text) OR v.kw > v.cs THEN RETURN; END IF;
  v_pre := left(v.page_text, v.kw);
  v_lead := coalesce(substring(v_pre FROM '([^.;!?\n]*)$'), '');
  v_before := regexp_replace(left(v_pre, length(v_pre) - length(v_lead)), '[[:space:]]+$', '');
  -- A claim that opens its page: the previous sentence ends the previous page.
  IF v_before !~ '[[:alnum:]]' THEN
    v_before := regexp_replace(extraction_authority_private.a2_final_page(p_snapshot, v.page_number - 1), '[[:space:]]+$', '');
  END IF;
  ordinal := 0;
  sentence := coalesce(substring(v_before FROM '([^.;!?\n]*[.;!?]?)$'), '');
  RETURN NEXT;
  v_tail := coalesce(substring(substr(v.page_text, v.ce + 1) FROM '^([^.;!?\n]*)'), '');
  v_rest := substr(v.page_text, v.ce + length(v_tail) + 1);
  WHILE v_count < 2 LOOP
    v_rest := regexp_replace(v_rest, '^[].!?;"''”’)[:space:]]+', '');
    WHILE v_rest ~ '^[^\n.;!?]{1,60}\n' LOOP
      v_rest := regexp_replace(v_rest, '^[^\n.;!?]{1,60}\n[[:space:]]*', '');
    END LOOP;
    IF v_rest ~ '^[^[:alnum:]]*$' THEN
      EXIT WHEN v_crossed;
      v_crossed := true;
      v_rest := extraction_authority_private.a2_final_page(p_snapshot, v.page_number + 1);
      CONTINUE;
    END IF;
    v_next := coalesce(substring(v_rest FROM '^([^.;!?\n]*[.;!?]?)'), '');
    EXIT WHEN v_next = '';
    v_count := v_count + 1;
    ordinal := v_count;
    sentence := v_next;
    RETURN NEXT;
    v_rest := substr(v_rest, length(v_next) + 1);
  END LOOP;
END;
$$;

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
    IF extraction_authority_private.a2_final_refers(v_adjacent.sentence, v_class)
       AND extraction_authority_private.a2_final_qualifies(v_adjacent.sentence)
       AND NOT extraction_authority_private.a2_final_modification(v_adjacent.sentence) THEN
      RETURN 'claim_role_unproven';
    END IF;
  END LOOP;
  -- A condition on the ceiling anywhere in the document ("This cap requires a
  -- favorable vote of the Board." three pages later).
  IF v_class = 'ceiling' THEN
    FOR v_sentence IN SELECT * FROM extraction_authority_private.a2_final_document_sentences(p_snapshot) LOOP
      IF extraction_authority_private.a2_final_refers(v_sentence, 'ceiling')
         AND extraction_authority_private.a2_final_qualifies(v_sentence)
         AND NOT extraction_authority_private.a2_final_modification(v_sentence) THEN
        RETURN 'claim_role_unproven';
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_monetary_token_withholding(p_snapshot jsonb, p_ref text)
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
  v_before := regexp_replace(left(v.page_text, v.cs), '[A-Za-z]{0,3}\$[[:space:]]*$', '');
  v_after := substr(v.page_text, v.ce + 1, 32);
  IF v_capture !~ '\.' AND v_after ~ '^[[:space:] ]+[0-9]' THEN RETURN 'claim_value_incomplete'; END IF;
  IF v_before ~ '(^|[^0-9A-Za-z])[-−–—][[:space:]]+$' OR v_after ~ '^[-−–—]([^0-9]|$)' THEN
    RETURN 'claim_value_incomplete';
  END IF;
  IF v_after ~ '^[[:space:] ]*[+＋]' THEN RETURN 'claim_value_incomplete'; END IF;
  -- A tolerance band ("± $8,000", "+/- $8,000", "plus or minus $8,000").
  IF v_after ~* '^[[:space:] ]*(±|\+[[:space:]]*/[[:space:]]*-|plus[[:space:]]+or[[:space:]]+minus)' THEN
    RETURN 'claim_value_incomplete';
  END IF;
  IF v_before ~ ('(^|[^A-Za-z])(' || c_codes || ')[[:space:]]*$')
     OR v_after ~ ('^[[:space:]]*\(?(' || c_codes || ')([^A-Za-z]|$)') THEN
    RETURN 'claim_value_incomplete';
  END IF;
  RETURN NULL;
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
  c_phase constant text := '\y(renewals?|renewed|extensions?|extended|options?|optional|phases?|subsequent)\y'
    || '|\y(initial|additional|base)[[:space:]]+(terms?|periods?)\y'
    || '|\y(contract|option|fiscal|second|third|fourth|fifth|following|each|every)[[:space:]]+years?\y'
    || '|\yyears?[[:space:]]+([0-9]+|one|two|three|four|five)\y';
  c_ceiling constant text := '\y(cap|caps|capped|ceiling|ceilings|maximum|limit|limits|nte)\y'
    || '|\ynot[[:space:]-]+(to[[:space:]-]+)?exceed';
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
  -- A differently priced cap for a renewal, extension, option year or phase
  -- anywhere in the document leaves the unrestricted value's scope unresolved.
  FOR v_sentence IN SELECT * FROM extraction_authority_private.a2_final_document_sentences(p_snapshot) LOOP
    IF v_sentence ~* c_ceiling AND v_sentence ~* c_phase THEN
      FOR v_m IN SELECT m FROM regexp_matches(v_sentence, '\$[[:space:]]*([0-9][0-9,]*(?:\.[0-9]{1,2})?)', 'g') m LOOP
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

REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_unwrap(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_claim_span(jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_page(jsonb, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_document_sentences(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_qualifies(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_adjacent_sentences(jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_operative_context_withholding(jsonb, jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_monetary_token_withholding(jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_competing_ceiling_withholding(jsonb, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── 3. Trace source identity ───────────────────────────────────────────────
UPDATE public.documents d
   SET intelligence_trace = d.intelligence_trace || jsonb_build_object('source_identity',
         jsonb_build_object('version', 'trace_source_identity_v1', 'source_sha256', d.current_source_sha256))
 WHERE jsonb_typeof(d.intelligence_trace) = 'object'
   AND NOT (d.intelligence_trace ? 'source_identity')
   AND d.current_source_sha256 IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM public.extraction_source_artifacts sa
        WHERE sa.source_document_id = d.id AND sa.organization_id = d.organization_id
          AND sa.source_sha256 IS DISTINCT FROM d.current_source_sha256)
   AND NOT EXISTS (SELECT 1 FROM public.document_extraction_publications p
        WHERE p.document_id = d.id AND p.organization_id = d.organization_id
          AND p.source_sha256 IS DISTINCT FROM d.current_source_sha256);

-- ── 4. Relationship receipts: intent format ───────────────────────────────
ALTER TABLE public.authority_decision_receipts ADD COLUMN intent_format smallint NOT NULL DEFAULT 1
  CHECK (intent_format IN (1, 2));
ALTER TABLE public.authority_decision_receipts ALTER COLUMN intent_format SET DEFAULT 2;
COMMENT ON COLUMN public.authority_decision_receipts.intent_format IS
  '1: written before 20261117310000 (relationship digest over the normalized relationship only); 2: digest over the whole intent.';

CREATE FUNCTION extraction_authority_private.relationship_decision_receipt(
  p_organization_id uuid, p_request_id text, p_action text, p_relationship jsonb, p_digest text, p_core_digest text
) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v record;
  v_journal jsonb;
  v_reason text := nullif(btrim(coalesce(p_relationship->>'reason', '')), '');
  v_evidence text := nullif(btrim(coalesce(p_relationship->>'evidence_reference', '')), '');
  v_proposal text := nullif(btrim(coalesce(p_relationship->>'forgewing_proposal_id', '')), '');
BEGIN
  SELECT * INTO v FROM public.authority_decision_receipts r
   WHERE r.organization_id = p_organization_id AND r.request_id = p_request_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v.decision_kind <> 'relationship' THEN
    RAISE EXCEPTION 'decision request identity changed' USING ERRCODE = '55000';
  END IF;
  IF v.request_digest = p_digest THEN RETURN v.result; END IF;
  IF v.intent_format <> 1 OR v.request_digest <> p_core_digest THEN
    RAISE EXCEPTION 'decision request identity changed' USING ERRCODE = '55000';
  END IF;
  -- A receipt from before intent hashing: its normalized intent matches; the
  -- rest is verified from the decision's durable journal and proposal review.
  SELECT e.new_value INTO v_journal FROM public.activity_events e
   WHERE e.organization_id = p_organization_id AND e.new_value->>'request_id' = p_request_id
     AND e.event_type IN ('document_relationship_created', 'document_relationship_changed')
   ORDER BY e.created_at, e.id LIMIT 1;
  IF v_journal IS NOT NULL THEN
    IF nullif(btrim(coalesce(v_journal->>'reason', '')), '') IS DISTINCT FROM v_reason
       OR nullif(btrim(coalesce(v_journal->>'evidence_reference', '')), '') IS DISTINCT FROM v_evidence THEN
      RAISE EXCEPTION 'decision request identity changed' USING ERRCODE = '55000';
    END IF;
  ELSIF v_reason IS NOT NULL OR v_evidence IS NOT NULL THEN
    RAISE EXCEPTION 'legacy decision receipt intent unverifiable' USING ERRCODE = '55000';
  END IF;
  IF v_proposal IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.forgewing_relationship_proposal_reviews pr
       WHERE pr.organization_id = p_organization_id AND pr.proposal_id::text = v_proposal
         AND pr.disposition <> 'deferred' AND pr.relationship_id::text = v.result->>'relationship_id') THEN
    RAISE EXCEPTION 'legacy decision receipt intent unverifiable' USING ERRCODE = '55000';
  END IF;
  RETURN v.result || jsonb_build_object('legacy_receipt', true);
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.relationship_decision_receipt(uuid, text, text, jsonb, text, text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.apply_document_relationship_decision(
  p_organization_id uuid,
  p_project_id uuid,
  p_actor_id uuid,
  p_request_id text,
  p_action text,
  p_relationship jsonb,
  p_expected_documents jsonb,
  p_expected_relationship_ids uuid[],
  p_reviewed_sources jsonb,
  p_events jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_digest text;
  v_core_digest text;
  v_ids jsonb;
  v_prior jsonb;
  v_source uuid;
  v_target uuid;
  v_type text;
  v_existing record;
  v_id uuid;
  v_locked integer;
  v_endpoint uuid;
  v_event jsonb;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_request_id IS NULL OR btrim(p_request_id) = '' OR p_action NOT IN ('link', 'unlink')
     OR jsonb_typeof(p_relationship) IS DISTINCT FROM 'object' OR jsonb_typeof(p_events) IS DISTINCT FROM 'array'
     OR jsonb_typeof(coalesce(p_reviewed_sources, '{}'::jsonb)) <> 'object' THEN
    RAISE EXCEPTION 'invalid relationship decision' USING ERRCODE = '22023';
  END IF;
  v_ids := to_jsonb(array(SELECT x FROM unnest(p_expected_relationship_ids) x ORDER BY x));
  v_digest := md5(jsonb_build_array(p_project_id, p_action, p_relationship, p_expected_documents, v_ids, p_reviewed_sources)::text);
  -- The digest an intent_format 1 receipt holds: the normalized relationship only.
  v_core_digest := md5(jsonb_build_array(p_project_id, p_action,
    CASE p_action WHEN 'link' THEN jsonb_build_object('source_document_id', p_relationship->'source_document_id',
      'target_document_id', p_relationship->'target_document_id', 'relationship_type', p_relationship->'relationship_type')
    ELSE jsonb_build_object('id', p_relationship->'id') END,
    p_expected_documents, v_ids, p_reviewed_sources)::text);
  PERFORM 1 FROM public.projects p WHERE p.id = p_project_id AND p.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'project outside organization' USING ERRCODE = '42501'; END IF;
  v_prior := extraction_authority_private.relationship_decision_receipt(p_organization_id, p_request_id, p_action,
    p_relationship, v_digest, v_core_digest);
  IF v_prior IS NOT NULL THEN RETURN v_prior || jsonb_build_object('replayed', true); END IF;

  IF p_action = 'link' THEN
    v_source := (p_relationship->>'source_document_id')::uuid;
    v_target := (p_relationship->>'target_document_id')::uuid;
    v_type := p_relationship->>'relationship_type';
    IF v_source IS NULL OR v_target IS NULL OR v_source = v_target OR v_type IS NULL OR btrim(v_type) = '' THEN
      RAISE EXCEPTION 'invalid relationship' USING ERRCODE = '22023';
    END IF;
  ELSE
    SELECT r.* INTO v_existing FROM public.document_relationships r
     WHERE r.id = (p_relationship->>'id')::uuid AND r.organization_id = p_organization_id AND r.project_id = p_project_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'relationship not found' USING ERRCODE = 'P0002'; END IF;
    v_source := v_existing.source_document_id;
    v_target := v_existing.target_document_id;
    v_type := v_existing.relationship_type;
  END IF;

  SELECT count(*) INTO v_locked FROM (
    SELECT d.id FROM public.documents d
     WHERE d.id IN (v_source, v_target) AND d.organization_id = p_organization_id AND d.project_id = p_project_id
     ORDER BY d.id FOR UPDATE) l;
  IF v_locked <> 2 THEN
    RAISE EXCEPTION 'related documents must belong to the project' USING ERRCODE = '42501';
  END IF;
  PERFORM extraction_authority_private.require_project_decision_revision(
    p_organization_id, p_project_id, p_expected_documents, p_expected_relationship_ids);
  FOREACH v_endpoint IN ARRAY ARRAY[v_source, v_target] LOOP
    PERFORM extraction_authority_private.require_reviewed_source(
      p_organization_id, v_endpoint, p_reviewed_sources->>v_endpoint::text);
  END LOOP;

  IF p_action = 'link' THEN
    SELECT r.id INTO v_id FROM public.document_relationships r
     WHERE r.project_id = p_project_id AND r.source_document_id = v_source AND r.target_document_id = v_target
       AND r.relationship_type = v_type;
    IF v_id IS NOT NULL THEN
      v_result := jsonb_build_object('relationship_id', v_id, 'changed', false);
    ELSE
      INSERT INTO public.document_relationships (organization_id, project_id, source_document_id, target_document_id,
        relationship_type, created_by)
      VALUES (p_organization_id, p_project_id, v_source, v_target, v_type, p_actor_id)
      RETURNING id INTO v_id;
      v_result := jsonb_build_object('relationship_id', v_id, 'changed', true);
    END IF;
  ELSE
    DELETE FROM public.document_relationships r WHERE r.id = v_existing.id;
    v_result := jsonb_build_object('relationship_id', v_existing.id, 'changed', true);
  END IF;

  IF (v_result->>'changed')::boolean THEN
    IF jsonb_array_length(p_events) = 0 THEN
      RAISE EXCEPTION 'a relationship change requires its journal entry' USING ERRCODE = '22023';
    END IF;
    FOR v_event IN SELECT * FROM jsonb_array_elements(p_events) LOOP
      INSERT INTO public.activity_events (organization_id, project_id, entity_type, entity_id, event_type,
        old_value, new_value, changed_by)
      VALUES (p_organization_id, p_project_id, v_event->>'entity_type', (v_event->>'entity_id')::uuid,
        v_event->>'event_type', v_event->'old_value',
        coalesce(v_event->'new_value', '{}'::jsonb) || jsonb_build_object('relationship_id', v_result->>'relationship_id',
          'request_id', p_request_id, 'operator_reviewed_sources', coalesce(p_reviewed_sources, '{}'::jsonb)),
        p_actor_id);
    END LOOP;
  END IF;
  INSERT INTO public.authority_decision_receipts (organization_id, request_id, decision_kind, project_id, request_digest,
    result, actor_id, intent_format)
  VALUES (p_organization_id, p_request_id, 'relationship', p_project_id, v_digest, v_result, p_actor_id, 2);
  RETURN v_result || jsonb_build_object('replayed', false);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_document_relationship_decision(uuid, uuid, uuid, text, text, jsonb, jsonb, uuid[], jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_document_relationship_decision(uuid, uuid, uuid, text, text, jsonb, jsonb, uuid[], jsonb, jsonb)
  TO service_role;

-- ── Historical generations ────────────────────────────────────────────────
INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
SELECT g.id, array_agg(DISTINCT c.fact->>'field_key' ORDER BY c.fact->>'field_key'),
       '20261117310000_v1_acceptance_gaps'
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
