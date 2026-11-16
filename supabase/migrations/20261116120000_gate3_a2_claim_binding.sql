-- Gate 3 A2 claim binding. This is additive to the audited A2 publication RPC:
-- candidates cannot acquire authority by supplying a plausible evidence ID
-- with a different field identity, typed value, or caller-controlled columns.
SET lock_timeout = '10s';

CREATE UNIQUE INDEX source_output_generation_one_field_key
  ON public.source_output_generation_candidates(generation_id, (fact->>'field_key'));

CREATE FUNCTION extraction_authority_private.validate_a2_claim_candidate()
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
    -- types. For strings, only unambiguous text and decimal forms are admitted;
    -- other coercions stay outside the qualified evidence family.
    IF (v_type = 'boolean' AND jsonb_typeof(v_source_json) <> 'boolean')
       OR (v_type = 'number' AND jsonb_typeof(v_source_json) NOT IN ('number','string'))
       OR (v_type = 'text' AND jsonb_typeof(v_source_json) <> 'string')
       OR (v_type = 'date' AND (jsonb_typeof(v_source_json) <> 'string'
         OR v_source_text !~ '^\d{4}-\d{2}-\d{2}$')) THEN
      RAISE EXCEPTION 'A2 typed value is not supported by source shape' USING ERRCODE = '55000';
    END IF;
    IF (v_type = 'number' AND jsonb_typeof(v_source_json) = 'string'
          AND v_source_text !~ '^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?$')
       OR (v_type = 'text' AND (v_source_text ~ '^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?$'
          OR v_source_text ~ '^\d{4}-\d{2}-\d{2}')) THEN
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
CREATE TRIGGER a2_claim_binding
  BEFORE INSERT ON public.source_output_generation_candidates
  FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.validate_a2_claim_candidate();

RESET lock_timeout;
