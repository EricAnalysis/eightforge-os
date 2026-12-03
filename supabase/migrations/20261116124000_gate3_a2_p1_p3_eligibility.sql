-- Gate 3 A2 P-1/P-2/P-3 (re-audit 2026-11-16). Diagnostic and evidence
-- eligibility only. No new source precedence, evidence family, or coercion.
--
-- P-1  A logical field_key repeated across source paths is retained as one
--      candidate row per source path. Every row in the group is withheld
--      (identical values: duplicate_field_key_unresolved; different values:
--      duplicate_field_key_conflict), so the generation is recorded and stays
--      nonserving. Merging into one served fact needs a candidate that carries
--      several source paths plus an approved rule for the served source and
--      confidence; neither exists, so this pass fails closed instead.
--      Uniqueness moves to the authority boundary: one VERIFIED candidate per
--      field_key per generation. Only a complete generation, in which every
--      candidate is verified, inserts active facts.
-- P-2  A form-field observation can verify only a fields.typed_fields claim.
--      A reference on any other path is withheld as evidence_family_unsupported
--      instead of failing the whole generation in the claim-binding trigger.
-- P-3  A date claim must be an exact, real ISO calendar date (YYYY-MM-DD).
--      Text that merely starts with a date pattern is text. This mirrors
--      inferType in lib/server/extractionNormalizer.ts.
-- P-4  Deferred: numeric-string equivalence ("250.50" vs 250.5) stays strict.
SET lock_timeout = '10s';

-- P-3: one exact calendar-date predicate, shared by the trigger. Mirrors
-- isIsoCalendarDate() in extractionNormalizer.ts (year >= 1, round trip).
CREATE FUNCTION extraction_authority_private.a2_is_iso_calendar_date(p_value text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
BEGIN
  IF p_value IS NULL OR p_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RETURN false;
  END IF;
  RETURN to_char(p_value::date, 'YYYY-MM-DD') = p_value;
EXCEPTION WHEN others THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_is_iso_calendar_date(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- P-1: retain every observation; enforce uniqueness where authority is granted.
DROP INDEX public.source_output_generation_one_field_key;
CREATE UNIQUE INDEX source_output_generation_one_verified_field_key
  ON public.source_output_generation_candidates(generation_id, (fact->>'field_key'))
  WHERE evidence_verdict = 'verified';

-- Claim-binding trigger from 20261116120000, with the P-3 type rules replaced.
-- Everything else is unchanged.
CREATE OR REPLACE FUNCTION extraction_authority_private.validate_a2_claim_candidate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_publication public.document_extraction_publications%ROWTYPE;
  v_path text[];
  v_key text;
  v_source text;
  v_confidence numeric;
  v_type text;
  v_value_key text;
  v_value jsonb;
  v_source_json jsonb;
  v_source_text text;
  v_evidence jsonb;
  v_evidence_count integer;
  v_evidence_rows jsonb;
BEGIN
  SELECT p.* INTO v_publication
  FROM public.source_output_generations g
  JOIN public.document_extraction_publications p ON p.id = g.publication_id
  JOIN public.document_extraction_authority a ON a.current_publication_id = p.id
  WHERE g.id = NEW.generation_id AND g.owner = 'normalization'
    AND g.organization_id = p.organization_id AND g.document_id = p.document_id
    AND a.document_id = p.document_id AND a.organization_id = p.organization_id
    AND a.authority_version = p.authority_version
    AND a.preferred_extraction_id = p.preferred_extraction_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A2 candidate has no current source-bound publication' USING ERRCODE = '55000';
  END IF;
  IF jsonb_typeof(NEW.source_path) IS DISTINCT FROM 'array'
     OR jsonb_array_length(NEW.source_path) NOT IN (2, 3, 4)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.source_path) x
       WHERE jsonb_typeof(x.value) IS DISTINCT FROM 'string') THEN
    RAISE EXCEPTION 'invalid A2 source path' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(x.value ORDER BY x.ordinality) INTO v_path
  FROM jsonb_array_elements_text(NEW.source_path) WITH ORDINALITY x(value, ordinality);

  IF v_path[1:2] = ARRAY['fields','typed_fields'] AND array_length(v_path, 1) = 3 THEN
    v_key := v_path[3]; v_source := 'heuristic_extraction'; v_confidence := 0.7;
  ELSIF v_path[1:2] = ARRAY['extraction','evidence_v1']
    AND v_path[3] IN ('structured_fields','section_signals') AND array_length(v_path, 1) = 4 THEN
    v_key := v_path[4]; v_source := 'evidence_v1'; v_confidence := 0.85;
  ELSIF NEW.source_path IN ('["fields","detected_document_type"]'::jsonb,
                           '["extraction","detected_document_type"]'::jsonb) THEN
    v_key := 'document_type'; v_source := 'heuristic_extraction'; v_confidence := 0.8;
  ELSIF NEW.source_path = '["fields","rate_mentions"]'::jsonb THEN
    v_key := 'has_rate_mentions'; v_source := 'heuristic_extraction'; v_confidence := NULL;
  ELSIF NEW.source_path = '["fields","compliance_mentions"]'::jsonb THEN
    v_key := 'has_compliance_mentions'; v_source := 'heuristic_extraction'; v_confidence := NULL;
  ELSE
    RAISE EXCEPTION 'unsupported A2 source path' USING ERRCODE = '55000';
  END IF;

  IF nullif(NEW.fact->'confidence', 'null'::jsonb) IS NOT NULL
     AND jsonb_typeof(NEW.fact->'confidence') IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'invalid A2 confidence shape' USING ERRCODE = '22023';
  END IF;
  IF NEW.fact->'confidence' IS NOT NULL
     AND jsonb_typeof(NEW.fact->'confidence') NOT IN ('number', 'null') THEN
    RAISE EXCEPTION 'invalid A2 confidence shape' USING ERRCODE = '22023';
  END IF;
  IF nullif(v_key, '') IS NULL OR NEW.fact->>'field_key' IS DISTINCT FROM v_key
     OR NEW.fact->>'source' IS DISTINCT FROM v_source
     OR (NEW.fact->>'confidence')::numeric IS DISTINCT FROM v_confidence
     OR nullif(NEW.fact->'data', 'null'::jsonb) IS NOT NULL
     OR nullif(NEW.fact->'created_by', 'null'::jsonb) IS NOT NULL
     OR NEW.fact ?| ARRAY['status','document_id','organization_id','source_generation_id'] THEN
    RAISE EXCEPTION 'A2 fact identity or metadata differs from source path' USING ERRCODE = '55000';
  END IF;
  v_type := NEW.fact->>'field_type';
  v_value_key := CASE v_type
    WHEN 'text' THEN 'field_value_text'
    WHEN 'number' THEN 'field_value_number'
    WHEN 'date' THEN 'field_value_date'
    WHEN 'boolean' THEN 'field_value_boolean'
    ELSE NULL END;
  IF v_value_key IS NULL THEN
    RAISE EXCEPTION 'invalid A2 typed value' USING ERRCODE = '22023';
  END IF;
  v_value := nullif(NEW.fact->v_value_key, 'null'::jsonb);
  IF v_value IS NULL OR jsonb_typeof(v_value) IS DISTINCT FROM (CASE v_type
      WHEN 'number' THEN 'number' WHEN 'boolean' THEN 'boolean' ELSE 'string' END)
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['field_value_text','field_value_number',
                    'field_value_date','field_value_boolean']) k
       WHERE k <> v_value_key AND nullif(NEW.fact->k, 'null'::jsonb) IS NOT NULL) THEN
    RAISE EXCEPTION 'A2 fact has conflicting typed value columns' USING ERRCODE = '55000';
  END IF;

  -- Unsupported candidates remain diagnostic. Only verified candidates can
  -- become active facts; verify their source value and observation again here.
  IF NEW.evidence_verdict = 'verified' THEN
    IF v_path[1:2] IS DISTINCT FROM ARRAY['fields','typed_fields'] THEN
      RAISE EXCEPTION 'A2 verified observation is not bound to a typed field' USING ERRCODE = '55000';
    END IF;
    v_source_json := v_publication.preferred_payload_snapshot #> v_path;
    v_source_text := v_publication.preferred_payload_snapshot #>> v_path;
    IF v_source_json IS NULL OR v_source_json = 'null'::jsonb
       OR v_source_text IS DISTINCT FROM NEW.fact->>v_value_key THEN
      RAISE EXCEPTION 'A2 typed value differs from published source' USING ERRCODE = '55000';
    END IF;
    -- The existing normalizer treats JSON numbers and booleans as their own
    -- types. For strings, only unambiguous text, decimal, and exact ISO
    -- calendar-date forms are admitted; other coercions stay outside the
    -- qualified evidence family (P-3, P-4).
    IF (v_type = 'boolean' AND jsonb_typeof(v_source_json) <> 'boolean')
       OR (v_type = 'number' AND jsonb_typeof(v_source_json) NOT IN ('number','string'))
       OR (v_type = 'text' AND jsonb_typeof(v_source_json) <> 'string')
       OR (v_type = 'date' AND (jsonb_typeof(v_source_json) <> 'string'
         OR NOT extraction_authority_private.a2_is_iso_calendar_date(v_source_text))) THEN
      RAISE EXCEPTION 'A2 typed value is not supported by source shape' USING ERRCODE = '55000';
    END IF;
    IF (v_type = 'number' AND jsonb_typeof(v_source_json) = 'string'
          AND v_source_text !~ '^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?$')
       OR (v_type = 'text' AND (v_source_text ~ '^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?$'
          OR extraction_authority_private.a2_is_iso_calendar_date(v_source_text))) THEN
      RAISE EXCEPTION 'A2 field type differs from source normalization' USING ERRCODE = '55000';
    END IF;
    v_evidence_rows := v_publication.preferred_payload_snapshot
      #> '{extraction,content_layers_v1,pdf,evidence}';
    IF jsonb_typeof(v_evidence_rows) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'A2 form observation missing' USING ERRCODE = '55000';
    END IF;
    SELECT count(*), (jsonb_agg(e.value)->0) INTO v_evidence_count, v_evidence
      FROM jsonb_array_elements(v_evidence_rows) e(value)
      WHERE e.value->>'id' = NEW.evidence_ref;
    IF v_evidence_count <> 1 OR v_evidence->>'kind' IS DISTINCT FROM 'form_field'
       OR v_evidence->>'source_document_id' IS DISTINCT FROM v_publication.document_id::text
       OR v_evidence->>'source_artifact_id' IS DISTINCT FROM v_publication.source_artifact_id::text
       OR v_evidence->>'weak' IS DISTINCT FROM 'false'
       OR (v_evidence #>> '{location,page}') !~ '^[1-9][0-9]*$'
       OR lower(regexp_replace(v_evidence #>> '{location,label}', '[^a-zA-Z0-9]+', '_', 'g'))
          IS DISTINCT FROM lower(v_key)
       OR v_evidence->>'value' IS DISTINCT FROM NEW.fact->>v_value_key THEN
      RAISE EXCEPTION 'A2 verified observation does not match source claim' USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.validate_a2_claim_candidate()
  FROM PUBLIC, anon, authenticated, service_role;

-- Promotion from 20261115163300 with the P-1 and P-2 classification added.
-- Replay, A1 currency, inventory, admission (via trigger), status, and fact
-- insertion are unchanged.
CREATE OR REPLACE FUNCTION public.promote_evidence_qualified_normalization(
  p_organization_id uuid, p_document_id uuid, p_publication_id uuid,
  p_request_key text, p_candidates jsonb
) RETURNS TABLE(generation_id uuid, inserted boolean, authority_version bigint,
                output_digest_sha256 text, generation_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_publication public.document_extraction_publications%ROWTYPE;
  v_replay public.source_output_generations%ROWTYPE;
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
  v_expected integer;
  v_digest text;
  v_generation uuid;
  v_status text;
  v_duplicates jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL OR p_document_id IS NULL OR p_publication_id IS NULL
     OR length(coalesce(p_request_key,'')) NOT BETWEEN 1 AND 128
     OR jsonb_typeof(p_candidates) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_candidates) > 900 THEN
    RAISE EXCEPTION 'invalid A2 candidate request' USING ERRCODE = '22023';
  END IF;
  v_digest := encode(sha256(convert_to(p_candidates::text, 'UTF8')), 'hex');
  PERFORM 1 FROM public.documents d WHERE d.id = p_document_id
    AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_replay FROM public.source_output_generations g
    WHERE g.organization_id = p_organization_id AND g.request_key = p_request_key FOR UPDATE;
  IF FOUND THEN
    IF v_replay.document_id IS DISTINCT FROM p_document_id
       OR v_replay.publication_id IS DISTINCT FROM p_publication_id
       OR v_replay.request_payload IS DISTINCT FROM p_candidates THEN
      RAISE EXCEPTION 'changed A2 replay' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_replay.id, false, v_replay.authority_version,
      v_replay.output_digest_sha256, v_replay.status;
    RETURN;
  END IF;
  SELECT p.* INTO v_publication FROM public.document_extraction_publications p
    JOIN public.document_extraction_authority a ON a.current_publication_id = p.id
    WHERE p.id = p_publication_id AND p.document_id = p_document_id
      AND p.organization_id = p_organization_id
      AND a.document_id = p_document_id AND a.organization_id = p_organization_id
      AND a.authority_version = p.authority_version
      AND a.preferred_extraction_id = p.preferred_extraction_id;
  IF NOT FOUND OR v_publication.preferred_extraction_id IS NULL
     OR v_publication.source_artifact_id IS NULL THEN
    RAISE EXCEPTION 'stale or unbound A1 publication' USING ERRCODE = '55000';
  END IF;
  SELECT count(*) INTO v_expected FROM extraction_authority_private.a2_expected_paths(
    v_publication.preferred_payload_snapshot);
  IF v_expected <> jsonb_array_length(p_candidates) THEN
    RAISE EXCEPTION 'incomplete A2 candidate inventory' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM extraction_authority_private.a2_expected_paths(
      v_publication.preferred_payload_snapshot) ep
    WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) AS c(value)
      WHERE c.value->'source_path' = ep.path)) THEN
    RAISE EXCEPTION 'A2 candidate source path missing' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) AS c(value)
    GROUP BY c.value->'source_path' HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'duplicate A2 candidate source path' USING ERRCODE = '55000';
  END IF;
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
  INSERT INTO public.source_output_generations(
    organization_id,document_id,source_family,source_identity,source_extraction_id,
    authority_version,owner,status,output_digest_sha256,request_key,request_payload,
    publication_id,candidate_count,eligible_count,candidate_digest_sha256)
  VALUES (p_organization_id,p_document_id,'blob_extraction',
    v_publication.preferred_extraction_id::text,v_publication.preferred_extraction_id,
    v_publication.authority_version,'normalization','pending_evidence_review',
    v_digest,p_request_key,p_candidates,p_publication_id,v_expected,0,v_digest)
  RETURNING id INTO v_generation;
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
    v_source_value := v_publication.preferred_payload_snapshot #>> v_source_path;
    v_ref := nullif(v_item->>'evidence_ref','');
    v_verdict := 'pending'; v_reason := 'claim_evidence_missing';
    IF v_duplicates ? (v_fact->>'field_key') THEN
      -- P-1: retained with its own path and reference; never authoritative.
      v_verdict := 'unsupported'; v_reason := v_duplicates->>(v_fact->>'field_key');
    ELSIF v_ref IS NOT NULL AND NOT (jsonb_array_length(v_path) = 3
        AND v_source_path[1:2] = ARRAY['fields','typed_fields']) THEN
      -- P-2: a form observation proves only a typed-field claim.
      v_verdict := 'unsupported'; v_reason := 'evidence_family_unsupported';
    ELSIF v_ref IS NOT NULL THEN
      -- Exact PDF form observation is the narrow initially supported proof.
      -- It must be from this source artifact, on a located page, with a matching
      -- field label and exact value. Other claim types remain retained/withheld.
      SELECT e.value INTO v_evidence FROM jsonb_array_elements(CASE
        WHEN jsonb_typeof(v_publication.preferred_payload_snapshot #> '{extraction,content_layers_v1,pdf,evidence}') = 'array'
        THEN v_publication.preferred_payload_snapshot #> '{extraction,content_layers_v1,pdf,evidence}'
        ELSE '[]'::jsonb END) AS e(value) WHERE e.value->>'id' = v_ref LIMIT 1;
      IF v_evidence IS NOT NULL AND v_evidence->>'kind' = 'form_field'
         AND v_evidence->>'source_document_id' = p_document_id::text
         AND v_evidence->>'source_artifact_id' = v_publication.source_artifact_id::text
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
    INSERT INTO public.source_output_generation_candidates(
      generation_id,candidate_ordinal,candidate_id,source_path,fact,evidence_ref,
      evidence_verdict,withholding_reason)
    VALUES (v_generation,v_ordinal,
      encode(sha256(convert_to(v_ordinal::text || ':' || v_path::text || ':' || v_fact::text,'UTF8')),'hex'),
      v_path,v_fact,v_ref,v_verdict,v_reason);
    v_ordinal := v_ordinal + 1;
  END LOOP;
  v_status := CASE WHEN v_expected > 0 AND v_eligible = v_expected THEN 'complete'
    WHEN v_eligible > 0 THEN 'evidence_qualified_partial'
    ELSE 'pending_evidence_review' END;
  UPDATE public.source_output_generations g SET status = v_status, eligible_count = v_eligible
    WHERE g.id = v_generation;
  IF v_status = 'complete' THEN
    INSERT INTO extraction_authority_private.fact_mutation_guards(transaction_id,document_id)
      VALUES(txid_current(),p_document_id) ON CONFLICT DO NOTHING;
    INSERT INTO public.document_extractions(
      document_id,organization_id,field_key,field_type,field_value_text,
      field_value_number,field_value_date,field_value_boolean,source,confidence,
      data,created_by,status,source_generation_id,source_extraction_id,source_authority_version)
    SELECT p_document_id,p_organization_id,c.fact->>'field_key',c.fact->>'field_type',
      c.fact->>'field_value_text',(c.fact->>'field_value_number')::numeric,
      (c.fact->>'field_value_date')::date,(c.fact->>'field_value_boolean')::boolean,
      c.fact->>'source',(c.fact->>'confidence')::numeric,c.fact->'data',
      (c.fact->>'created_by')::uuid,'active',v_generation,
      v_publication.preferred_extraction_id,v_publication.authority_version
    FROM public.source_output_generation_candidates c WHERE c.generation_id = v_generation;
    DELETE FROM extraction_authority_private.fact_mutation_guards g
      WHERE g.transaction_id = txid_current() AND g.document_id = p_document_id;
  END IF;
  RETURN QUERY SELECT v_generation,true,v_publication.authority_version,v_digest,v_status;
END;
$$;
REVOKE ALL ON FUNCTION public.promote_evidence_qualified_normalization(uuid,uuid,uuid,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.promote_evidence_qualified_normalization(uuid,uuid,uuid,text,jsonb)
  TO service_role;

RESET lock_timeout;
