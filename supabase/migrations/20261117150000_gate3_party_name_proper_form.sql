-- Gate 3 P-C prerequisite: party-name proofs must prove a NAME.
--
-- Found by the P-C real-document qualification: the party-name transforms
-- (party_name, contract_party_name) replay the extractor's capture and
-- cleaning, which proves where the text sits but not that it is a name. On the
-- corpus they verified "crews" (from "contractor crews"), "of Bentonville"
-- (from "City of Bentonville") and "anticipates utilizing one haul-out trucks"
-- (from "Contractor anticipates utilizing ..."). Before P-C these never reached
-- a reader because their generations never completed; a complete generation
-- would have served them as governing facts.
--
-- This adds one deterministic requirement to every party-name proof
-- (party_name, contract_party_name, invoice_party_name): the proven value has
-- proper-name form. It can only withhold a proof, never create one. The
-- existing dispatcher is kept byte-for-byte by renaming it (as 20261116134000
-- did); callers (a2_record_candidates, the claim-binding trigger) resolve the
-- name at run time and reach the new dispatcher. No table or constraint change.
SET lock_timeout = '10s';

-- Proper-name form: the first word starts with an uppercase letter or digit;
-- every word starts with an uppercase letter, a digit or an opening mark, or
-- is a lowercase name connector, or is punctuation only; at least one word has
-- two letters. "Aftermath Disaster Recovery, Inc.", "City of Springfield" and
-- "AFTERMATH DISASTER RECOVERY, INC." pass; "crews", "of Bentonville" and
-- "anticipates utilizing one haul-out trucks" do not.
CREATE FUNCTION extraction_authority_private.a2_proper_party_name(p text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p IS NOT NULL AND btrim(p) <> ''
    AND btrim(p) ~ '^[[:upper:][:digit:]]'
    AND btrim(p) ~ '[[:alpha:]]{2}'
    AND NOT EXISTS (
      SELECT 1 FROM regexp_split_to_table(btrim(p), '[[:space:]]+') AS w(word)
      WHERE NOT (w.word ~ '^[[:upper:][:digit:]&("''“]'
        OR w.word ~ '^[[:punct:]]+$'
        OR lower(w.word) IN ('of', 'and', 'the', 'for', 'de', 'du', 'del', 'la', 'le', 'y', 'at', 'dba', 'd/b/a')))
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_proper_party_name(text)
  FROM PUBLIC, anon, authenticated, service_role;

ALTER FUNCTION extraction_authority_private.a2_claim_span_proves(jsonb, jsonb, text, jsonb)
  RENAME TO a2_claim_span_proves_located;

CREATE FUNCTION extraction_authority_private.a2_claim_span_proves(
  p_snapshot jsonb, p_path jsonb, p_ref text, p_fact jsonb
) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_transform text;
BEGIN
  IF NOT coalesce(extraction_authority_private.a2_claim_span_proves_located(p_snapshot, p_path, p_ref, p_fact), false) THEN
    RETURN false;
  END IF;
  -- The located proof passed, so exactly one claim has this id.
  SELECT c.value->>'transform' INTO v_transform
    FROM jsonb_array_elements(p_snapshot #> '{extraction,evidence_v1,claim_spans}') c(value)
    WHERE c.value->>'id' = p_ref;
  IF v_transform IN ('party_name', 'contract_party_name', 'invoice_party_name') THEN
    RETURN extraction_authority_private.a2_proper_party_name(p_fact->>'field_value_text');
  END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_claim_span_proves(jsonb,jsonb,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
