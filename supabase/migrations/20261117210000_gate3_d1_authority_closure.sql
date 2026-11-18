-- Gate 3 D1 closure: the remaining paths by which a contract fact could
-- verify without semantic authority (independent audit of 20261117190000 /
-- 20261117200000). Every change can only withhold or stop serving; none
-- creates a verified fact. No table is altered; one revocation ledger is added.
--
-- 1. Form observations. a2_record_candidates verified a typed field from an
--    exact PDF form observation (source, page, label, value) without the D1
--    rules, and the binding trigger accepted it. A D1 contract field
--    referenced by a form observation is now withheld in classification
--    (a2_d1_form_withholding), and a new candidate guard refuses any
--    verified D1 contract candidate that is not a claim span passing the
--    current a2_claim_span_proves - in every write path, binding included.
-- 2. Party transforms. A contract party proof with any transform other than
--    party_name / contract_party_name (verbatim, missing, unexpected) now
--    fails closed (claim_role_unproven) instead of skipping the role check.
-- 3. termination_clause. The single-span evidence model cannot prove that a
--    span is the applicable provision with its full boundary and material
--    conditions and no competing provision. It is always withheld
--    (claim_clause_unproven); coverage limit recorded in the D1 report.
-- 4. Generations verified under pre-D1 rules. A forward migration does not
--    re-classify stored candidates. The upgrade scan below records every
--    complete or partial normalization generation holding a verified D1
--    candidate that the current rules reject in
--    extraction_authority_private.a2_d1_revoked_generations; the guarded
--    reader treats it as 'stale', so it serves nothing through the complete
--    reader, the P-C scoped document/project readers or the Validator. The
--    rows and their evidence are kept unchanged (history). Regeneration
--    restores service under the current rules: a retry for a revoked
--    non-complete generation (existing retry contract), or a new A1
--    publication for a revoked complete one (existing advance contract).
--    Generations created after this migration cannot hold such a candidate
--    (guard in 1), so the ledger never needs to grow.
SET lock_timeout = '10s';

-- The D1 key a contract-field path claims, or NULL when the path is outside
-- D1 (non-contract typed fields, invoices, rates, signals, other keys).
CREATE FUNCTION extraction_authority_private.a2_d1_contract_key(p_snapshot jsonb, p_path jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN k.key IN ('contract_date', 'executed_date', 'effective_date', 'expiration_date',
      'owner_name', 'contractor_name', 'vendor_name', 'insurance_requirements', 'bonding_requirements',
      'termination_clause') THEN k.key END
  FROM (SELECT CASE
    WHEN jsonb_typeof(p_path) = 'array' AND jsonb_array_length(p_path) = 4 AND p_path->>0 = 'extraction'
      AND p_path->>1 = 'evidence_v1' AND p_path->>2 = 'structured_fields' THEN p_path->>3
    WHEN jsonb_typeof(p_path) = 'array' AND jsonb_array_length(p_path) = 3 AND p_path->>0 = 'fields'
      AND p_path->>1 = 'typed_fields' AND p_snapshot #>> '{fields,typed_fields,schema_type}' = 'contract'
      THEN p_path->>2
    END AS key) k
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_d1_contract_key(jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- Why a form observation cannot verify a D1 contract field.
CREATE FUNCTION extraction_authority_private.a2_d1_form_withholding(p_snapshot jsonb, p_path jsonb, p_fact jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN k.key IS NULL THEN NULL
    WHEN k.key IN ('insurance_requirements', 'bonding_requirements') THEN 'claim_obligation_unproven'
    WHEN k.key = 'termination_clause' THEN 'claim_clause_unproven'
    WHEN k.key IN ('contract_date', 'executed_date', 'effective_date', 'expiration_date')
      AND extraction_authority_private.a2_calendar_date_iso(
        coalesce(p_fact->>'field_value_date', p_fact->>'field_value_text')) IS NULL
      AND NOT coalesce(extraction_authority_private.a2_is_iso_calendar_date(p_fact->>'field_value_date'), false)
      THEN 'claim_date_invalid'
    ELSE 'claim_role_unproven' END
  FROM (SELECT extraction_authority_private.a2_d1_contract_key(p_snapshot, p_path) AS key) k
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_d1_form_withholding(jsonb, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- 20261117200000's a2_contract_claim_withholding with the two marked changes.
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

  -- [20261117210000 change 1] termination_clause never verifies from the
  -- current evidence model. One located span cannot establish that the text
  -- is the applicable provision, that it includes the provision's full
  -- boundary and material conditions, or that no competing provision
  -- governs; a heading, a modal verb and punctuation are not that proof.
  -- Withheld as claim_clause_unproven (pending); the excerpt and location
  -- stay on the candidate; withholding is never evidence of absence.
  IF v_key = 'termination_clause' THEN
    RETURN 'claim_clause_unproven';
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
  -- [20261117210000 change 2] A contract party proof must use an approved
  -- party transform; any other or missing transform (verbatim included)
  -- fails closed instead of escaping the role check.
  IF v_span->>'transform' IS NULL OR v_span->>'transform' NOT IN ('party_name', 'contract_party_name') THEN
    RETURN 'claim_role_unproven';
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

-- 20261117190000's a2_record_candidates with the one marked change.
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
    ELSIF v_ref IS NOT NULL
        AND extraction_authority_private.a2_d1_contract_key(p_snapshot, v_path) IS NOT NULL THEN
      -- [20261117210000 change] A form observation proves a label/value pair,
      -- not a contract field's role, obligation or clause boundary (D1): a D1
      -- contract field referenced by a form observation is withheld, whatever
      -- the observation's source, page, label and value.
      v_reason := extraction_authority_private.a2_d1_form_withholding(p_snapshot, v_path, v_fact);
      v_verdict := CASE WHEN v_reason = 'claim_date_invalid' THEN 'unsupported' ELSE 'pending' END;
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

-- Every write path: a verified D1 contract candidate must be a claim span that
-- the current rules prove. (validate_a2_claim_candidate keeps its own checks;
-- this guard adds the D1 requirement for every evidence family.)
CREATE FUNCTION extraction_authority_private.guard_a2_d1_verified_candidate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_snapshot jsonb;
BEGIN
  IF NEW.evidence_verdict IS DISTINCT FROM 'verified' THEN RETURN NEW; END IF;
  SELECT p.preferred_payload_snapshot INTO v_snapshot
    FROM public.source_output_generations g
    JOIN public.document_extraction_publications p ON p.id = g.publication_id
   WHERE g.id = NEW.generation_id;
  IF extraction_authority_private.a2_d1_contract_key(v_snapshot, NEW.source_path) IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.evidence_ref IS NULL OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE
        WHEN jsonb_typeof(v_snapshot #> '{extraction,evidence_v1,claim_spans}') = 'array'
        THEN v_snapshot #> '{extraction,evidence_v1,claim_spans}' ELSE '[]'::jsonb END) s(value)
        WHERE s.value->>'id' = NEW.evidence_ref)
     OR NOT coalesce(extraction_authority_private.a2_claim_span_proves(
          v_snapshot, NEW.source_path, NEW.evidence_ref, NEW.fact), false) THEN
    RAISE EXCEPTION 'A2 verified contract field lacks D1 semantic authority' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.guard_a2_d1_verified_candidate()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER a2_d1_verified_candidate_guard
  BEFORE INSERT OR UPDATE ON public.source_output_generation_candidates
  FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.guard_a2_d1_verified_candidate();

-- Generations verified under pre-D1 rules (upgrade scan; history kept).
CREATE TABLE extraction_authority_private.a2_d1_revoked_generations (
  generation_id uuid PRIMARY KEY REFERENCES public.source_output_generations(id) ON DELETE RESTRICT,
  field_keys text[] NOT NULL CHECK (cardinality(field_keys) > 0),
  revoked_by_migration text NOT NULL,
  revoked_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON extraction_authority_private.a2_d1_revoked_generations
  FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
SELECT g.id, array_agg(DISTINCT c.fact->>'field_key' ORDER BY c.fact->>'field_key'),
       '20261117210000_gate3_d1_authority_closure'
  FROM public.source_output_generations g
  JOIN public.document_extraction_publications p ON p.id = g.publication_id
  JOIN public.source_output_generation_candidates c ON c.generation_id = g.id
 WHERE g.owner = 'normalization' AND g.status IN ('complete', 'evidence_qualified_partial')
   AND c.evidence_verdict = 'verified'
   AND extraction_authority_private.a2_d1_contract_key(p.preferred_payload_snapshot, c.source_path) IS NOT NULL
   AND (c.evidence_ref IS NULL
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE
          WHEN jsonb_typeof(p.preferred_payload_snapshot #> '{extraction,evidence_v1,claim_spans}') = 'array'
          THEN p.preferred_payload_snapshot #> '{extraction,evidence_v1,claim_spans}' ELSE '[]'::jsonb END) s(value)
          WHERE s.value->>'id' = c.evidence_ref)
     OR NOT coalesce(extraction_authority_private.a2_claim_span_proves(
          p.preferred_payload_snapshot, c.source_path, c.evidence_ref, c.fact), false))
 GROUP BY g.id;

-- 20261116125000's read_a2_current_document_facts with the one marked change.
CREATE OR REPLACE FUNCTION public.read_a2_current_document_facts(
  p_organization_id uuid,p_document_id uuid
) RETURNS TABLE (
  publication_status text,publication_id uuid,generation_id uuid,fact_id uuid,
  field_key text,field_type text,field_value_text text,field_value_number numeric,
  field_value_date date,field_value_boolean boolean,source text,confidence numeric,
  data jsonb,created_by uuid,fact_created_at timestamptz
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH owned AS (
    SELECT d.id FROM public.documents d WHERE d.id = p_document_id
      AND d.organization_id = p_organization_id AND auth.role() = 'service_role'
  ), current_a1 AS (
    SELECT a.current_publication_id AS id,
      (p.id IS NOT NULL AND a.authority_version = p.authority_version
       AND a.preferred_extraction_id = p.preferred_extraction_id) AS consistent
    FROM public.document_extraction_authority a
    JOIN owned d ON d.id = a.document_id
    LEFT JOIN public.document_extraction_publications p
      ON p.id = a.current_publication_id AND p.document_id = a.document_id
       AND p.organization_id = a.organization_id
    WHERE a.organization_id = p_organization_id
  ), current_a2 AS (
    SELECT g.id,g.status FROM public.source_output_generations g
      JOIN current_a1 a ON a.id = g.publication_id AND a.consistent
      WHERE g.organization_id = p_organization_id AND g.document_id = p_document_id
        AND g.owner = 'normalization' ORDER BY g.attempt_ordinal DESC LIMIT 1
  ), state AS (
    SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM owned) THEN 'not_found'
      WHEN extraction_authority_private.current_authority_mode() IS DISTINCT FROM 'authoritative'
        THEN 'shadow'
      WHEN NOT EXISTS(SELECT 1 FROM current_a1) THEN 'uninitialized'
      WHEN (SELECT id FROM current_a1) IS NULL THEN 'pending'
      WHEN NOT coalesce((SELECT consistent FROM current_a1),false) THEN 'stale'
      -- [20261117210000 change] A generation verified under pre-D1 rules is
      -- stale until regenerated: it serves nothing here or downstream.
      WHEN EXISTS(SELECT 1 FROM current_a2 c
        JOIN extraction_authority_private.a2_d1_revoked_generations r ON r.generation_id = c.id) THEN 'stale'
      WHEN EXISTS(SELECT 1 FROM current_a2) THEN (SELECT status FROM current_a2)
      WHEN EXISTS(SELECT 1 FROM public.source_output_generations g
        WHERE g.organization_id=p_organization_id AND g.document_id=p_document_id
          AND g.owner='normalization') THEN 'stale'
      ELSE 'pending' END AS status
  )
  SELECT s.status,(SELECT id FROM current_a1),(SELECT id FROM current_a2),
    e.id,e.field_key,e.field_type,e.field_value_text,e.field_value_number,
    e.field_value_date,e.field_value_boolean,e.source,e.confidence,e.data,e.created_by,e.created_at
  FROM state s LEFT JOIN public.document_extractions e ON s.status = 'complete'
    AND e.document_id = p_document_id AND e.organization_id = p_organization_id
    AND e.source_generation_id = (SELECT id FROM current_a2)
    AND e.status = 'active' AND e.field_key IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.read_a2_current_document_facts(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_a2_current_document_facts(uuid,uuid) TO service_role;

RESET lock_timeout;
