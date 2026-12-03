-- V1 final authority acceptance (Codex acceptance audit V1-B1, V1-S1, V1-R1).
-- Withhold-only for claims; no schema change to existing tables.
--
-- 1. V1-B1 current-source maintenance is serialized. The sync helper takes the
--    document's FOR NO KEY UPDATE lock before it selects the current source,
--    so the selection runs (read committed) after every earlier source write
--    on that document has committed: the materialized SHA/artifact pair always
--    equals document_current_source() once concurrent writes commit. FOR NO
--    KEY UPDATE does not conflict with the FOR KEY SHARE a concurrent artifact
--    insert holds, so two uploads queue instead of deadlocking. The choice of
--    source (current A1 publication, else latest artifact), same-byte rank
--    retention and the atomic rank retirement with its journal are unchanged.
--
-- 2. V1-R1 a service-only receipt lookup, so the application can send an
--    exact retry straight to the receipt-first decision RPC (which replays it,
--    or refuses a changed intent) instead of failing on state the original
--    request already changed.
--
-- 3. V1-S1 operative context and complete tokens (a2_contract_claim_withholding
--    reaches these by name; its body is unchanged):
--    - approval dependence includes a vote ("This cap requires a favorable vote
--      of the Board.") and planning-only contexts ("PROCUREMENT PLANNING
--      WORKSHEET", "PLANNING CALENDAR ONLY") are nonbinding;
--    - headings ending the previous page apply to a claim that opens its page,
--      and the next sentences continue across the page break wherever the
--      page ends (not only when the claim is the page's last text);
--    - a trailing "+" leaves the ceiling token incomplete ("$410,000+");
--    - a term-scoped ceiling is unresolved: a claim scoped to one term or phase
--      ("During the initial term, …"), or an adjacent sentence giving a
--      different cap for a renewal, extension, option, year or phase ("During
--      renewal, the compensation cap is $510,000.") withholds the unrestricted
--      value. The same amount restated for a renewal does not.
--    Historical generations the corrected predicate refuses are revoked
--    through the existing ledger (evidence kept).
SET lock_timeout = '10s';

-- ── 1. V1-B1 ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION extraction_authority_private.sync_document_current_source(p_organization_id uuid, p_document_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_source record;
BEGIN
  -- Lock first, then select: the selection (a new statement, so a new read-
  -- committed snapshot) sees every source write that held this lock before.
  PERFORM 1 FROM public.documents d
   WHERE d.id = p_document_id AND d.organization_id = p_organization_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT c.source_sha256, c.source_artifact_id INTO v_source
    FROM extraction_authority_private.document_current_source(p_organization_id, p_document_id) c;
  UPDATE public.documents d
     SET current_source_sha256 = v_source.source_sha256, current_source_artifact_id = v_source.source_artifact_id
   WHERE d.id = p_document_id AND d.organization_id = p_organization_id
     AND (d.current_source_sha256 IS DISTINCT FROM v_source.source_sha256
       OR d.current_source_artifact_id IS DISTINCT FROM v_source.source_artifact_id);
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.sync_document_current_source(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- Upgrade: a pair the race could have left behind is re-derived (history
-- untouched: artifacts, publications and journals are never rewritten), and a
-- manual rank whose bound source is no longer the current one is retired with
-- its journal entry, exactly as a source write would have done.
UPDATE public.documents d
   SET current_source_sha256 = c.source_sha256, current_source_artifact_id = c.source_artifact_id
  FROM public.documents d0
  CROSS JOIN LATERAL extraction_authority_private.document_current_source(d0.organization_id, d0.id) c
 WHERE d.id = d0.id
   AND (d0.current_source_sha256 IS DISTINCT FROM c.source_sha256
     OR d0.current_source_artifact_id IS DISTINCT FROM c.source_artifact_id);
SELECT extraction_authority_private.retire_stale_precedence(d.organization_id, d.id,
         'source_replaced', 'upgrade_20261117300000', NULL)
  FROM public.documents d
 WHERE (coalesce(d.operator_override_precedence, false) OR d.precedence_rank IS NOT NULL)
   AND d.current_source_sha256 IS NOT NULL
   AND d.precedence_source_sha256 IS DISTINCT FROM d.current_source_sha256
 ORDER BY d.id;

-- ── 2. V1-R1 ───────────────────────────────────────────────────────────────
-- The kind of decision already recorded under this request id in this
-- organization, or NULL. Reveals nothing else; the RPC still decides replay
-- versus refusal by the full request digest.
CREATE FUNCTION public.authority_decision_receipt_kind(p_organization_id uuid, p_request_id text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.decision_kind FROM public.authority_decision_receipts r
   WHERE r.organization_id = p_organization_id AND r.request_id = p_request_id
$$;
REVOKE ALL ON FUNCTION public.authority_decision_receipt_kind(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.authority_decision_receipt_kind(uuid, text) TO service_role;

-- ── 3. V1-S1 ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_final_qualifies(p_sentence text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  -- Nonbinding, planning-only, or dependent on an approval / vote / execution / condition.
  SELECT coalesce(
    p_sentence ~* ('\y(discussion|working[[:space:]]+assumptions?|assum(ed|ption|ptions)|approximate(ly)?|approx|estimates?'
      || '|estimated|tentative|tbd|to[[:space:]]+be[[:space:]]+(determined|confirmed|agreed)|possible|potential|proposed'
      || '|illustrat[a-z]*|hypothetical|placeholder|indicative|non-?binding|not[[:space:]]+binding|preliminary|draft'
      || '|sample|example)\y')
    OR p_sentence ~* ('\yplanning[[:space:]]+(only|worksheets?|calendars?|purposes?|documents?|drafts?|estimates?|tools?|exercises?)\y'
      || '|\y(procurement|budget|budgetary|capital|financial)[[:space:]]+planning\y|\yfor[[:space:]]+planning\y')
    OR (p_sentence ~* ('\y(approv(al|als|e|es|ed|ing)|ratif(y|ies|ied|ication)|consent|authori[sz](ation|e|ed)'
          || '|sign[[:space:]-]?off|countersign[a-z]*|execution|executed|adopt(ion|ed)|vot(e|es|ed|ing))\y')
        AND p_sentence ~* ('\y(required|requires|require|subject[[:space:]]+to|pending|contingent|conditional|conditioned'
          || '|until|before|upon|after|following|once|when|if|unless|only|effective|effect)\y'))
    OR p_sentence ~* ('\y(subject[[:space:]]+to|contingent[[:space:]]+(up)?on|conditional[[:space:]]+(up)?on)\y'
      || '|\y(take|takes|taking)[[:space:]]+effect\y|\y(becomes?|become|only)[[:space:]]+effective\y'), false)
$$;

-- The previous sentence of the claim (or the claim's line), then up to two
-- following sentences, skipping short heading lines and continuing onto the
-- next page wherever the claim's page ends. Ordinal 0 is the previous one.
CREATE FUNCTION extraction_authority_private.a2_final_adjacent_sentences(p_snapshot jsonb, p_ref text)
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
      SELECT p.value->>'text' INTO v_rest
        FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,page_text}') p(value)
       WHERE (p.value->>'page_number') ~ '^[0-9]+$' AND (p.value->>'page_number')::integer = v.page_number + 1 LIMIT 1;
      v_rest := coalesce(v_rest, '');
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
  -- Short headings above the claim's line (up to five lines without end
  -- punctuation); when they reach the top of the page, the headings ending the
  -- previous page continue the block.
  v_above := regexp_replace(left(v_pre, length(v_pre) - length(v_lead)), '[[:space:]]+$', '');
  WHILE v_lines < 5 LOOP
    IF v_above = '' THEN
      EXIT WHEN v_crossed OR v.page_number IS NULL;
      v_crossed := true;
      SELECT regexp_replace(coalesce(p.value->>'text', ''), '[[:space:]]+$', '') INTO v_above
        FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,page_text}') p(value)
       WHERE (p.value->>'page_number') ~ '^[0-9]+$' AND (p.value->>'page_number')::integer = v.page_number - 1 LIMIT 1;
      v_above := coalesce(v_above, '');
      CONTINUE;
    END IF;
    v_line := coalesce(substring(v_above FROM '[^\n]*$'), '');
    EXIT WHEN length(v_line) > 80 OR v_line ~ '[.;!?]["''”’)]*[[:space:]]*$';
    IF extraction_authority_private.a2_final_qualifies(v_line) THEN RETURN 'claim_role_unproven'; END IF;
    v_above := regexp_replace(left(v_above, length(v_above) - length(v_line)), '[[:space:]]+$', '');
    v_lines := v_lines + 1;
  END LOOP;
  -- The previous sentence and the next two, across headings and the page break.
  FOR v_adjacent IN SELECT * FROM extraction_authority_private.a2_final_adjacent_sentences(p_snapshot, p_ref) LOOP
    IF extraction_authority_private.a2_final_refers(v_adjacent.sentence, v_class)
       AND extraction_authority_private.a2_final_qualifies(v_adjacent.sentence)
       AND NOT extraction_authority_private.a2_final_modification(v_adjacent.sentence) THEN
      RETURN 'claim_role_unproven';
    END IF;
  END LOOP;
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
  -- Acceptance V1-S1: "$410,000+" is an open lower bound, not a ceiling.
  IF v_after ~ '^[[:space:] ]*[+＋]' THEN RETURN 'claim_value_incomplete'; END IF;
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
  v_adjacent record;
  c_scope constant text := '\y(initial|first|base|renewal|renewed|extension|extended|option(al)?|subsequent|additional)'
    || '[[:space:]]+(term|terms|period|periods|year|years|phase|phases)\y|\y(year|phase)[[:space:]]+([0-9]+|one|two|three|four|five|i|ii|iii|iv|v)\y';
  -- Named term phases only: an insurance limit "per year" or "additional
  -- services" is not a competing term of the agreement.
  c_phase constant text := '\y(renewals?|renewed|extensions?|extended|options?|optional|phases?|subsequent)\y'
    || '|\y(initial|additional|base)[[:space:]]+(terms?|periods?)\y'
    || '|\y(contract|option|fiscal|second|third|fourth|fifth|following|each|every)[[:space:]]+years?\y'
    || '|\yyears?[[:space:]]+([0-9]+|one|two|three|four|five)\y';
  c_ceiling constant text := '\y(cap|caps|capped|ceiling|ceilings|maximum|limit|limits|nte)\y'
    || '|\ynot[[:space:]-]+(to[[:space:]-]+)?exceed';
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
  -- Acceptance V1-S1: a ceiling scoped to one term or phase is not the
  -- agreement's unrestricted ceiling.
  IF v.kw IS NOT NULL AND v.kw <= v.cs THEN
    v_pre := left(v.page_text, v.kw);
    v_lead := coalesce(substring(v_pre FROM '([^.;!?\n]*)$'), '') || ' ' || substr(v.page_text, v.kw + 1, v.cs - v.kw);
    IF v_lead ~* c_scope OR v_tail ~* c_scope THEN RETURN 'claim_value_incomplete'; END IF;
  END IF;
  IF p_fact->>'field_value_number' IS NULL OR (p_fact->>'field_value_number') !~ '^-?[0-9]+(\.[0-9]+)?$' THEN RETURN NULL; END IF;
  v_claim := (p_fact->>'field_value_number')::numeric;
  -- Acceptance V1-S1: an adjacent sentence giving a different cap for a
  -- renewal, extension, option, year or phase leaves the scope unresolved.
  FOR v_adjacent IN SELECT * FROM extraction_authority_private.a2_final_adjacent_sentences(p_snapshot, p_ref) LOOP
    IF v_adjacent.sentence ~* c_ceiling AND v_adjacent.sentence ~* c_phase THEN
      FOR v_m IN SELECT m FROM regexp_matches(v_adjacent.sentence, '\$[[:space:]]*([0-9][0-9,]*(?:\.[0-9]{1,2})?)', 'g') m LOOP
        v_digits := replace(regexp_replace(v_m[1], ',+$', ''), ',', '');
        IF v_digits !~ '^[0-9]+(\.[0-9]+)?$' OR v_digits::numeric IS DISTINCT FROM v_claim THEN
          RETURN 'claim_value_incomplete';
        END IF;
      END LOOP;
    END IF;
  END LOOP;
  -- A different "maximum (amount) payable" anywhere in the document.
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

REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_qualifies(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_adjacent_sentences(jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_operative_context_withholding(jsonb, jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_monetary_token_withholding(jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_final_competing_ceiling_withholding(jsonb, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- Generations that verified a claim-span candidate the current rules refuse
-- (upgrade scan; rows and evidence kept; a ledgered generation stays as recorded).
INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
SELECT g.id, array_agg(DISTINCT c.fact->>'field_key' ORDER BY c.fact->>'field_key'),
       '20261117300000_v1_acceptance_closure'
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
