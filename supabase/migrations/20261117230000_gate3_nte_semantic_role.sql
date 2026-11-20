-- DRAFT (owner decision pending): an NTE amount is the contract's ceiling only
-- when its own sentence says so. Branch claude/v1-nte-semantic-role-draft;
-- not part of the V1 candidate until the founder decides.
--
-- Defect (V1 integration report, blocker 4). The evidence_v1 nte_amount proof
-- (`decimal`, rule evidence_v1.nte_amount@1) shows only that a "not to exceed"
-- / "NTE" / "maximum amount|contract|price" phrase precedes an amount. It does
-- not show that the amount is the agreement's compensation ceiling. On the real
-- cohort it VERIFIED Lee County's "A CIVIL PENALTY NOT TO EXCEED $10,000.00" (a
-- statutory disclosure-form penalty) as nte_amount; 20261117220000 withholds it
-- only by accident (an OCR conflict on another page). A document whose only NTE
-- phrase is a penalty, deductible, liability cap, approval threshold or task
-- order cap would still verify it as the contract ceiling.
--
-- Rule (D1 model: positive binding, withhold-only). A located nte_amount proof
-- that already replays and passes 20261117220000 is additionally withheld as
-- claim_role_unproven (pending) unless the SENTENCE holding the capture
-- (previous sentence boundary .;!? or a blank line, through the next boundary;
-- at most 400 chars before and 240 after) contains ALL of:
--   1. a compensation subject: compensation, payment(s), payment obligation,
--      amount payable, fee(s), contract or agreement amount|price|sum|value|
--      total|ceiling, not-to-exceed or NTE amount|price|sum|value|ceiling,
--      total amount|price|cost|value, maximum amount|price|value|compensation,
--      ceiling;
--   2. an agreement scope: this|the|said agreement|contract, contract or
--      agreement amount|price|sum|value|total|ceiling, maximum contract|agreement;
-- and NONE of these (the amount bounds something else):
--   penalties, fines, punishment, damages, deductibles, insurance or coverage,
--   liability, indemnity, retainage, interest, bids, purchases or procurement,
--   thresholds, change|task|work|purchase|delivery orders, travel or expenses,
--   mobilization, subcontracts, per day|diem|occurrence|claim|violation|
--   incident|event, statutes, ordinances, "§", "F.S.", "U.S.C.".
-- A sentence that is cut by an abbreviation is shorter, never longer, so a
-- split can only withhold. The extractor is unchanged; withholding is never
-- evidence that the contract has no ceiling. The excerpt and location stay on
-- the candidate.
--
-- Same mechanics as 20261117220000: the semantic withholding wrapper is
-- re-created (monetary reason, then this NTE role reason, then the D1 reason),
-- so the claim-span wrapper, classifier, binding trigger and D1 guard reach the
-- rule by name. Generations holding a verified nte_amount that the rule now
-- refuses are revoked through the existing ledger (history kept). No table or
-- constraint change.
SET lock_timeout = '10s';

CREATE FUNCTION extraction_authority_private.a2_nte_role_withholding(p_snapshot jsonb, p_ref text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_span jsonb;
  v_page text;
  v_cs integer;
  v_ce integer;
  v_pre text;
  v_post text;
  v_sentence text;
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
  v_cs := (v_span->>'start')::integer + (v_span->>'capture_start')::integer;
  v_ce := (v_span->>'start')::integer + (v_span->>'capture_end')::integer;
  -- The sentence: back to the last boundary, forward to the next one.
  v_pre := regexp_replace(right(left(v_page, v_cs), 400), '^.*([.;!?][[:space:]]+|\n[[:space:]]*\n)', '');
  v_post := coalesce(substring(substr(v_page, v_ce + 1)
    FROM '^(.{0,240}?)(?:[.;!?](?:[[:space:]]|$)|\n[[:space:]]*\n|$)'), left(substr(v_page, v_ce + 1), 240));
  v_sentence := v_pre || substr(v_page, v_cs + 1, v_ce - v_cs) || v_post;
  IF v_sentence ~* ('\y(compensation|payments?|payment[[:space:]]+obligation|amount[[:space:]]+payable|fees?'
        || '|(contract|agreement)[[:space:]]+(amount|price|sum|value|total|ceiling)'
        || '|not[[:space:]-]+to[[:space:]-]+exceed[[:space:]]+(amount|price|sum|value|ceiling)'
        || '|nte[[:space:]]+(amount|price|sum|value|ceiling)'
        || '|total[[:space:]]+(amount|price|cost|value)'
        || '|maximum[[:space:]]+(amount|price|value|compensation)|ceiling)\y')
     AND v_sentence ~* ('\y(this|the|said)[[:space:]]+(agreement|contract)\y'
        || '|\y(contract|agreement)[[:space:]]+(amount|price|sum|value|total|ceiling)\y'
        || '|\ymaximum[[:space:]]+(contract|agreement)\y')
     AND v_sentence !~* ('\y(penalt[a-z]*|fines?|fined|punish[a-z]*|imprison[a-z]*|misdemeanor|felony|damages|liquidated'
        || '|deductibles?|insurance|coverage|liabilit[a-z]*|indemn[a-z]*|retainage|interest|bids?|bidding'
        || '|purchases?|procure[a-z]*|thresholds?|(change|task|work|purchase|delivery)[[:space:]]+orders?'
        || '|travel|expenses?|mobiliz[a-z]*|subcontract[a-z]*|statut[a-z]*|ordinances?'
        || '|per[[:space:]]+(day|diem|occurrence|claim|violation|incident|event))\y')
     AND v_sentence !~ '(§|F\.[[:space:]]?S\.|U\.[[:space:]]?S\.[[:space:]]?C)' THEN
    RETURN NULL;
  END IF;
  RETURN 'claim_role_unproven';
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_nte_role_withholding(jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;

-- 20261117220000's wrapper with the NTE role reason between the monetary and D1 reasons.
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_contract_claim_withholding(
  p_snapshot jsonb, p_path jsonb, p_ref text, p_fact jsonb
) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(
    extraction_authority_private.a2_monetary_claim_withholding(p_snapshot, p_ref, p_fact),
    extraction_authority_private.a2_nte_role_withholding(p_snapshot, p_ref),
    extraction_authority_private.a2_contract_claim_withholding_d1(p_snapshot, p_path, p_ref, p_fact))
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_contract_claim_withholding(jsonb, jsonb, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- Generations that verified an NTE amount the rule refuses (history kept).
INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
SELECT g.id, array_agg(DISTINCT c.fact->>'field_key' ORDER BY c.fact->>'field_key'),
       '20261117230000_gate3_nte_semantic_role'
  FROM public.source_output_generations g
  JOIN public.document_extraction_publications p ON p.id = g.publication_id
  JOIN public.source_output_generation_candidates c ON c.generation_id = g.id
 WHERE g.owner = 'normalization' AND g.status IN ('complete', 'evidence_qualified_partial')
   AND c.evidence_verdict = 'verified' AND c.evidence_ref IS NOT NULL
   AND c.source_path = '["extraction","evidence_v1","structured_fields","nte_amount"]'::jsonb
   AND NOT coalesce(extraction_authority_private.a2_claim_span_proves(
         p.preferred_payload_snapshot, c.source_path, c.evidence_ref, c.fact), false)
 GROUP BY g.id
ON CONFLICT (generation_id) DO NOTHING;

RESET lock_timeout;
