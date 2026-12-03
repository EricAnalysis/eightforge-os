-- Gate 3 D1 extension: termination_clause needs a bounded termination
-- provision, not a keyword hit (founder decision 2026-11-18).
--
-- The typed extractor's termination_clause is the 200 characters starting at
-- the first of four keyword phrases (documentExtraction.ts:619-623, proved by
-- proveSlice at :889). On the real corpus that verified a mid-sentence cut
-- (Golden/Williamson "Termination for Cause, In the event ... natur"), a
-- convenience clause cut mid-sentence (TDOT) and an incidental lowercase
-- mention ("termination for convenience pursuant to Section XII", Lee).
--
-- This re-creates a2_contract_claim_withholding (20261117190000) with one
-- marked addition: a termination_clause proof is withheld
-- (claim_clause_unproven, pending) unless the claim is exactly a clause that
-- starts on its own line with a termination heading, states an operative
-- termination right, and ends at a sentence boundary. Like 20261117190000 it
-- can only withhold; the wrapper (a2_claim_span_proves) and the classifier
-- (a2_record_candidates) already call this function by name. The excerpt and
-- its location stay on the candidate. Every other field is unchanged.
SET lock_timeout = '10s';

CREATE OR REPLACE FUNCTION extraction_authority_private.a2_contract_claim_withholding(
  p_snapshot jsonb, p_path jsonb, p_ref text, p_fact jsonb
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_span jsonb;
  v_key text;
  v_quote text;
  v_cs integer;
  v_ce integer;
  v_pre text;
  v_post text;
  v_capture text;
  v_page text;
  v_start integer;
  v_heading text;
  -- Straight and curly quote marks, as they occur in the extracted text.
  q constant text := '["''“”‘’]';
BEGIN
  IF jsonb_typeof(p_path) IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
  IF jsonb_array_length(p_path) = 4 AND p_path->>0 = 'extraction' AND p_path->>1 = 'evidence_v1'
     AND p_path->>2 = 'structured_fields' THEN
    v_key := p_path->>3;
  ELSIF jsonb_array_length(p_path) = 3 AND p_path->>0 = 'fields' AND p_path->>1 = 'typed_fields'
     AND p_snapshot #>> '{fields,typed_fields,schema_type}' = 'contract' THEN
    v_key := p_path->>2;
  ELSE
    RETURN NULL;
  END IF;
  IF v_key NOT IN ('contract_date', 'executed_date', 'effective_date', 'expiration_date',
      'owner_name', 'contractor_name', 'vendor_name', 'insurance_requirements', 'bonding_requirements',
      'termination_clause') THEN
    RETURN NULL;
  END IF;
  IF v_key IN ('insurance_requirements', 'bonding_requirements') THEN
    RETURN 'claim_obligation_unproven';
  END IF;

  SELECT c.value INTO v_span
    FROM jsonb_array_elements(CASE
      WHEN jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,claim_spans}') = 'array'
      THEN p_snapshot #> '{extraction,evidence_v1,claim_spans}' ELSE '[]'::jsonb END) c(value)
    WHERE c.value->>'id' = p_ref;
  IF v_span IS NULL OR jsonb_typeof(v_span->'quote') IS DISTINCT FROM 'string'
     OR (v_span->>'capture_start') !~ '^[0-9]+$' OR (v_span->>'capture_end') !~ '^[0-9]+$' THEN
    RETURN 'claim_role_unproven';
  END IF;
  v_quote := v_span->>'quote';
  v_cs := (v_span->>'capture_start')::integer;
  v_ce := (v_span->>'capture_end')::integer;
  v_pre := substr(v_quote, 1, v_cs);
  v_post := substr(v_quote, v_ce + 1);
  v_capture := substr(v_quote, v_cs + 1, v_ce - v_cs);

  -- [20261117200000 addition] termination_clause: verified only as a whole,
  -- bounded termination provision. All must hold, else claim_clause_unproven
  -- (pending; never evidence that no termination provision exists):
  --   - the claim is the clause itself: nothing before or after the capture;
  --   - it starts at the beginning of a line (or page) with a capitalised
  --     termination heading closed by "." or ":";
  --   - after the heading it states an operative termination right
  --     ("may/shall/will ... terminate");
  --   - it ends at a sentence boundary ("." or ";"), not mid-sentence.
  -- The typed extractor's first-keyword 200-character slice meets none of
  -- the boundary conditions by construction.
  IF v_key = 'termination_clause' THEN
    v_start := CASE WHEN (v_span->>'start') ~ '^[0-9]+$' THEN (v_span->>'start')::integer END;
    SELECT p.value->>'text' INTO v_page
      FROM jsonb_array_elements(CASE
        WHEN jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,page_text}') = 'array'
        THEN p_snapshot #> '{extraction,evidence_v1,page_text}' ELSE '[]'::jsonb END) p(value)
      WHERE p.value->'page_number' = v_span->'page'
      LIMIT 1;
    v_heading := substring(v_capture FROM
      '^(?:(?:Termination|TERMINATION)(?:[[:space:]]+(?:for|FOR)[[:space:]]+(?:[Cc]onvenience|[Cc]ause|[Dd]efault|CONVENIENCE|CAUSE|DEFAULT))?|(?:Right|RIGHT)[[:space:]]+(?:to|TO)[[:space:]]+(?:[Tt]erminate|TERMINATE))[[:space:]]*[.:]');
    IF v_pre !~ '^[[:space:]]*$' OR v_post !~ '^[[:space:]]*$'
       OR v_start IS NULL OR v_page IS NULL
       OR (v_start > 0 AND substr(v_page, v_start, 1) NOT IN (chr(10), chr(13)))
       OR v_heading IS NULL
       OR substr(v_capture, length(v_heading) + 1) !~* '\y(may|shall|will)\y[^.;]*\yterminat'
       OR v_capture !~ '[.;]$' THEN
      RETURN 'claim_clause_unproven';
    END IF;
    RETURN NULL;
  END IF;

  IF v_key IN ('contract_date', 'executed_date', 'effective_date', 'expiration_date') THEN
    IF extraction_authority_private.a2_calendar_date_iso(v_capture) IS NULL THEN
      RETURN 'claim_date_invalid';
    END IF;
    IF (v_key = 'executed_date'
          AND (v_pre ~* '\y(executed([[:space:]]+(on|this))?|dated[[:space:]]+this)[^[:alnum:]]{0,30}$'
            OR (v_pre ~* '\ythis[[:space:]]+$' AND v_capture ~* '^[0-9]{1,2}(st|nd|rd|th)[[:space:]]+day[[:space:]]+of[[:space:]]')))
       OR (v_key = 'effective_date'
          AND v_pre ~* '\yeffective([[:space:]]+as[[:space:]]+of|[[:space:]]+date)[^[:alnum:]]{0,30}$')
       OR (v_key = 'expiration_date'
          AND v_pre ~* '\y(expires?[[:space:]]+on|expiration[[:space:]]+date|term[[:space:]]+ends?[[:space:]]+on)[^[:alnum:]]{0,30}$')
       OR (v_key = 'contract_date'
          AND v_pre ~* '\ycontract[[:space:]]+date[^[:alnum:]]{0,30}$') THEN
      RETURN NULL;
    END IF;
    RETURN 'claim_role_unproven';
  END IF;

  -- Parties: only the contract party transforms (invoice party proofs are
  -- label-bound by their own rule and are not touched here).
  IF v_span->>'transform' NOT IN ('party_name', 'contract_party_name') THEN
    RETURN NULL;
  END IF;
  IF v_key = 'owner_name' THEN
    IF v_pre ~* '\y(owner|client)[[:space:]]*[:=][[:space:]]*$' THEN RETURN NULL; END IF;
    RETURN 'claim_role_unproven';
  END IF;
  -- contractor_name / vendor_name
  IF v_pre ~* '\y(contractor|vendor|consultant)[[:space:]]*[:=][[:space:]]*$'
     OR v_post ~* ('^[[:space:]]*,?[[:space:]]*\([[:space:]]*(hereinafter[[:space:]]+(referred[[:space:]]+to[[:space:]]+as[[:space:]]+)?(the[[:space:]]+)?)?'
        || q || '?contractor' || q || '?[[:space:]]*\)')
     OR (v_pre ~* '\ybetween\y'
       AND v_pre ~* (q || '(county|city|state|owner)[,.]?' || q || '[[:space:]]*\)?[[:space:],]*and[^[:alnum:]]*$')) THEN
    RETURN NULL;
  END IF;
  RETURN 'claim_role_unproven';
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_contract_claim_withholding(jsonb,jsonb,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

RESET lock_timeout;
