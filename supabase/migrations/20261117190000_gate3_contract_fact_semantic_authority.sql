-- Gate 3 D1: contract facts need semantic authority, not only provenance.
--
-- Found by the existing-project cohort (docs/audits/gate3-existing-project-
-- cohort-2026-11-18): located-span proofs replay the extractor's rule, which
-- proves where text sits but not what it means (ADR-CLAIM-PROOF section 4).
-- On real contracts they verified:
--   - "12-3-309" (Tenn. Code Ann. citation) as effective and expiration date
--     (rule typed.contract.date_ordinal_2/3: the 2nd/3rd date-like token);
--   - "January 24, 2026" (an emergency declaration) as Golden's effective and
--     expiration date (positional);
--   - "Billing Address" ("State Agency Billing Address") and "Board Approval
--     Date" ("County Board Approval Date") as owner_name: the owner pattern
--     accepts entity words (county, agency, ...) as if they were role labels;
--   - a bid-protest clause as bonding_requirements and unrelated text as
--     insurance_requirements (first-keyword 150-character slices).
--
-- Founder decision 2026-11-18 (D1). A contract fact is verified only when the
-- claim's own quote establishes the field's contractual role. This migration
-- adds one deterministic requirement to every located proof of these fields;
-- like 20261117150000 it can only withhold a proof, never create one:
--   - contract_date / executed_date / effective_date / expiration_date: the
--     capture is a valid calendar date AND the text immediately before it is
--     that field's explicit label (the labels the evidence_v1 producer's own
--     date patterns use; contract_date only "contract date"). A positional
--     date has no label and is withheld (claim_role_unproven); a non-date is
--     unsupported (claim_date_invalid). "effective as of" proves an effective
--     date, not an execution date.
--   - owner_name / contractor_name / vendor_name (contract party transforms):
--     an explicit role label with a separator ("Owner:", "Contractor:"), a
--     defined-term marker right after the name ('("Contractor")',
--     '(hereinafter "Contractor")'), or, for the
--     contractor, the party after "and" in a "between" clause whose other party
--     is explicitly defined there as the public owner (County, City, State,
--     Owner). Entity words alone (county, city, agency, company) and party
--     order alone are not roles (claim_role_unproven).
--   - insurance_requirements / bonding_requirements: keyword excerpts do not
--     establish an obligation; withheld as claim_obligation_unproven (pending),
--     so they never verify and never satisfy completeness. The excerpt and its
--     location stay on the candidate.
-- Invoice proofs (label-bound since 20261117130000), rate rows, signals and
-- every other field are unchanged. The proof dispatcher is kept byte-for-byte
-- by renaming it (as 20261117150000 did); a2_record_candidates is re-created
-- from 20261117160000 with one marked change so the reason is precise. No
-- table or constraint change.
SET lock_timeout = '10s';

-- The capture as an ISO calendar date, or NULL (existing parsers, then the
-- existing strict calendar check: rejects "12-3-309", "February 30, 2026").
CREATE FUNCTION extraction_authority_private.a2_calendar_date_iso(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN extraction_authority_private.a2_is_iso_calendar_date(d.iso) THEN d.iso END
  FROM (SELECT extraction_authority_private.a2_any_date_iso(p) AS iso) d
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_calendar_date_iso(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- Why a located, replaying proof of a contract fact still does not establish
-- the field (D1), or NULL when it does / the field is out of scope.
CREATE FUNCTION extraction_authority_private.a2_contract_claim_withholding(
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
      'owner_name', 'contractor_name', 'vendor_name', 'insurance_requirements', 'bonding_requirements') THEN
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

ALTER FUNCTION extraction_authority_private.a2_claim_span_proves(jsonb, jsonb, text, jsonb)
  RENAME TO a2_claim_span_proves_formal;

CREATE FUNCTION extraction_authority_private.a2_claim_span_proves(
  p_snapshot jsonb, p_path jsonb, p_ref text, p_fact jsonb
) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
BEGIN
  IF NOT coalesce(extraction_authority_private.a2_claim_span_proves_formal(p_snapshot, p_path, p_ref, p_fact), false) THEN
    RETURN false;
  END IF;
  RETURN extraction_authority_private.a2_contract_claim_withholding(p_snapshot, p_path, p_ref, p_fact) IS NULL;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_claim_span_proves(jsonb,jsonb,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- 20261117160000's a2_record_candidates with the one marked change.
CREATE OR REPLACE FUNCTION extraction_authority_private.a2_record_candidates(
  p_generation uuid, p_snapshot jsonb, p_document_id uuid,
  p_source_artifact_id uuid, p_candidates jsonb
) RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_item jsonb;
  v_fact jsonb;
  v_path jsonb;
  v_source_path text[];
  v_evidence jsonb;
  v_source_value text;
  v_ref text;
  v_verdict text;
  v_reason text;
  v_ordinal integer := 0;
  v_eligible integer := 0;
  v_duplicates jsonb;
  v_withheld text;
BEGIN
  -- P-1: a field_key claimed by more than one source path. The values are
  -- compared exactly as the candidate typed them (type plus the four value
  -- columns); no family outranks another.
  SELECT coalesce(jsonb_object_agg(d.field_key, CASE WHEN d.shapes = 1
      THEN 'duplicate_field_key_unresolved' ELSE 'duplicate_field_key_conflict' END), '{}'::jsonb)
    INTO v_duplicates
    FROM (SELECT c.value #>> '{fact,field_key}' AS field_key,
            count(DISTINCT jsonb_build_array(c.value #> '{fact,field_type}',
              c.value #> '{fact,field_value_text}', c.value #> '{fact,field_value_number}',
              c.value #> '{fact,field_value_date}', c.value #> '{fact,field_value_boolean}')) AS shapes
          FROM jsonb_array_elements(p_candidates) AS c(value)
          WHERE nullif(c.value #>> '{fact,field_key}', '') IS NOT NULL
          GROUP BY 1 HAVING count(*) > 1) d;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_candidates) LOOP
    v_fact := v_item->'fact'; v_path := v_item->'source_path';
    IF jsonb_typeof(v_fact) IS DISTINCT FROM 'object'
       OR jsonb_typeof(v_path) IS DISTINCT FROM 'array'
       OR nullif(v_fact->>'field_key','') IS NULL
       OR (v_fact->>'field_type') NOT IN ('text','number','date','boolean')
       OR v_fact ?| ARRAY['status','document_id','organization_id','source_generation_id'] THEN
      RAISE EXCEPTION 'invalid A2 candidate fact' USING ERRCODE = '22023';
    END IF;
    SELECT array_agg(value ORDER BY ordinality) INTO STRICT v_source_path
      FROM jsonb_array_elements_text(v_path) WITH ORDINALITY AS p(value, ordinality);
    v_source_value := p_snapshot #>> v_source_path;
    v_ref := nullif(v_item->>'evidence_ref','');
    v_verdict := 'pending'; v_reason := 'claim_evidence_missing';
    IF v_duplicates ? (v_fact->>'field_key') THEN
      -- P-1: retained with its own path and reference; never authoritative.
      v_verdict := 'unsupported'; v_reason := v_duplicates->>(v_fact->>'field_key');
    ELSIF v_path = '["fields","typed_fields","current_amount_due"]'::jsonb
        AND p_snapshot #>> '{fields,typed_fields,schema_type}' = 'invoice'
        AND p_snapshot #>> '{fields,typed_fields,raw_sections,current_amount_due_basis}' IS DISTINCT FROM 'explicit_due' THEN
      -- Founder decision 2026-11-17: a total copied into the amount due is
      -- never an amount due; only an explicit amount-due line can prove one.
      v_verdict := 'unsupported'; v_reason := 'amount_due_not_explicit';
    ELSIF v_ref IS NOT NULL
        AND ((jsonb_array_length(v_path) = 4 AND v_source_path[1:2] = ARRAY['extraction','evidence_v1'])
          OR (jsonb_array_length(v_path) = 3 AND v_source_path[1:2] = ARRAY['fields','typed_fields']))
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE
          WHEN jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,claim_spans}') = 'array'
          THEN p_snapshot #> '{extraction,evidence_v1,claim_spans}' ELSE '[]'::jsonb END) AS s(value)
          WHERE s.value->>'id' = v_ref) THEN
      -- Located-span claim proof (ADR-CLAIM-PROOF): the database replays it.
      -- A reference that is not a claim span keeps the P-2 withholding below.
      IF extraction_authority_private.a2_claim_span_proves(p_snapshot, v_path, v_ref, v_fact) THEN
        v_verdict := 'verified'; v_reason := NULL; v_eligible := v_eligible + 1;
      ELSIF extraction_authority_private.a2_claim_span_proves_formal(p_snapshot, v_path, v_ref, v_fact) THEN
        -- [20261117190000 change] The span is located and replays, but the
        -- field's contractual meaning is not established (D1): withheld with
        -- the semantic reason. An invalid date is unsupported; an unproven
        -- role or obligation is pending.
        v_reason := extraction_authority_private.a2_contract_claim_withholding(p_snapshot, v_path, v_ref, v_fact);
        v_verdict := CASE WHEN v_reason = 'claim_date_invalid' THEN 'unsupported' ELSE 'pending' END;
      ELSE
        -- [20261117160000 change 1] A consistent section-signal negative that
        -- is not proven is withheld precisely (coverage or contradiction),
        -- pending; anything else stays claim_span_invalid.
        v_reason := extraction_authority_private.a2_signal_absence_withholding(p_snapshot, v_path, v_ref, v_fact);
        v_verdict := CASE WHEN v_reason IS NULL THEN 'unsupported' ELSE 'pending' END;
        v_reason := coalesce(v_reason, 'claim_span_invalid');
      END IF;
    ELSIF v_ref IS NOT NULL AND NOT (jsonb_array_length(v_path) = 3
        AND v_source_path[1:2] = ARRAY['fields','typed_fields']) THEN
      -- P-2: a form observation proves only a typed-field claim.
      v_verdict := 'unsupported'; v_reason := 'evidence_family_unsupported';
    ELSIF v_ref IS NOT NULL THEN
      -- Exact PDF form observation is the narrow initially supported proof.
      -- It must be from this source artifact, on a located page, with a matching
      -- field label and exact value. Other claim types remain retained/withheld.
      SELECT e.value INTO v_evidence FROM jsonb_array_elements(CASE
        WHEN jsonb_typeof(p_snapshot #> '{extraction,content_layers_v1,pdf,evidence}') = 'array'
        THEN p_snapshot #> '{extraction,content_layers_v1,pdf,evidence}'
        ELSE '[]'::jsonb END) AS e(value) WHERE e.value->>'id' = v_ref LIMIT 1;
      IF v_evidence IS NOT NULL AND v_evidence->>'kind' = 'form_field'
         AND v_evidence->>'source_document_id' = p_document_id::text
         AND v_evidence->>'source_artifact_id' = p_source_artifact_id::text
         AND (v_evidence #>> '{location,page}') ~ '^[1-9][0-9]*$'
         AND v_evidence->>'weak' = 'false'
         AND lower(regexp_replace(v_evidence #>> '{location,label}', '[^a-zA-Z0-9]+', '_', 'g')) = lower(v_fact->>'field_key')
         AND v_source_value = coalesce(v_fact->>'field_value_text',
             v_fact->>'field_value_number',v_fact->>'field_value_date',
             v_fact->>'field_value_boolean')
         AND v_evidence->>'value' = coalesce(v_fact->>'field_value_text',
             v_fact->>'field_value_number',v_fact->>'field_value_date',
             v_fact->>'field_value_boolean') THEN
        v_verdict := 'verified'; v_reason := NULL; v_eligible := v_eligible + 1;
      ELSE
        v_verdict := 'unsupported'; v_reason := 'evidence_reference_invalid';
      END IF;
    END IF;
    IF v_verdict = 'pending' THEN
      -- The producer's precise reason for a field it could not prove (closed
      -- set); it explains a withholding and can never verify anything.
      SELECT w.value->>'reason' INTO v_withheld
        FROM jsonb_array_elements(CASE
          WHEN jsonb_typeof(p_snapshot #> '{extraction,evidence_v1,claim_withholdings}') = 'array'
          THEN p_snapshot #> '{extraction,evidence_v1,claim_withholdings}' ELSE '[]'::jsonb END) w(value)
        WHERE w.value->'source_path' = v_path
          -- [20261117160000 change 2] claim_signal_span_unlocated added.
          AND w.value->>'reason' IN ('claim_label_not_found', 'claim_label_conflict', 'claim_value_differs_from_label',
            'claim_page_unlocated', 'claim_value_incomplete', 'claim_derived_value_unsupported',
            'claim_signal_span_unlocated')
        ORDER BY w.value->>'reason' LIMIT 1;
      v_reason := coalesce(v_withheld, v_reason);
    END IF;
    INSERT INTO public.source_output_generation_candidates(
      generation_id,candidate_ordinal,candidate_id,source_path,fact,evidence_ref,
      evidence_verdict,withholding_reason)
    VALUES (p_generation,v_ordinal,
      encode(sha256(convert_to(v_ordinal::text || ':' || v_path::text || ':' || v_fact::text,'UTF8')),'hex'),
      v_path,v_fact,v_ref,v_verdict,v_reason);
    v_ordinal := v_ordinal + 1;
  END LOOP;
  RETURN v_eligible;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_record_candidates(uuid,jsonb,uuid,uuid,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

RESET lock_timeout;
