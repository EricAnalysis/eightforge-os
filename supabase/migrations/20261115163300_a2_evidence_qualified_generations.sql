-- Gate 3 A2: retain the full candidate set and grant fact authority only for
-- independently located claims from the immutable, source-bound A1 snapshot.
SET lock_timeout = '10s';

ALTER TABLE public.source_output_generations
  DROP CONSTRAINT source_output_generations_status_check;
ALTER TABLE public.source_output_generations
  ADD CONSTRAINT source_output_generations_status_check
  CHECK (status IN ('complete', 'evidence_qualified_partial', 'pending_evidence_review', 'failed'));
ALTER TABLE public.source_output_generations
  ADD COLUMN publication_id uuid REFERENCES public.document_extraction_publications(id),
  ADD COLUMN candidate_count integer,
  ADD COLUMN eligible_count integer,
  ADD COLUMN candidate_digest_sha256 text;
ALTER TABLE public.source_output_generations
  ADD CONSTRAINT source_output_generation_candidate_counts CHECK (
    candidate_count IS NULL OR (candidate_count >= 0 AND eligible_count BETWEEN 0 AND candidate_count
      AND candidate_digest_sha256 ~ '^[0-9a-f]{64}$'));
CREATE UNIQUE INDEX source_output_generation_one_publication
  ON public.source_output_generations(publication_id, owner)
  WHERE publication_id IS NOT NULL;

-- Even a nonserving candidate generation must retain the dispatch admission.
-- This keeps late A2 work from continuing after hold, close, or revocation.
CREATE TRIGGER a2_publication_processing_fence
  BEFORE INSERT OR UPDATE ON public.source_output_generations
  FOR EACH ROW WHEN (NEW.owner = 'normalization' AND NEW.publication_id IS NOT NULL)
  EXECUTE FUNCTION public.document_processing_write_fence();
CREATE CONSTRAINT TRIGGER a2_publication_processing_fence_commit
  AFTER INSERT OR UPDATE ON public.source_output_generations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.owner = 'normalization' AND NEW.publication_id IS NOT NULL)
  EXECUTE FUNCTION public.document_processing_write_fence();

CREATE TABLE public.source_output_generation_candidates (
  generation_id uuid NOT NULL REFERENCES public.source_output_generations(id) ON DELETE RESTRICT,
  candidate_ordinal integer NOT NULL CHECK (candidate_ordinal >= 0),
  candidate_id text NOT NULL CHECK (candidate_id ~ '^[0-9a-f]{64}$'),
  source_path jsonb NOT NULL CHECK (jsonb_typeof(source_path) = 'array'),
  fact jsonb NOT NULL CHECK (jsonb_typeof(fact) = 'object'),
  evidence_ref text,
  evidence_verdict text NOT NULL CHECK (evidence_verdict IN ('verified', 'unsupported', 'pending')),
  withholding_reason text,
  PRIMARY KEY (generation_id, candidate_ordinal),
  UNIQUE (generation_id, candidate_id),
  UNIQUE (generation_id, source_path)
);
ALTER TABLE public.source_output_generation_candidates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.source_output_generation_candidates FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.source_output_generation_candidates TO service_role;

-- A1 and A2 use the same document lock. Old facts become historical in the
-- exact transaction that advances A1, including if subsequent A2 fails.
CREATE FUNCTION extraction_authority_private.invalidate_a2_on_a1_advance()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.current_publication_id IS DISTINCT FROM OLD.current_publication_id THEN
    INSERT INTO extraction_authority_private.fact_mutation_guards(transaction_id, document_id)
      VALUES (txid_current(), NEW.document_id) ON CONFLICT DO NOTHING;
    UPDATE public.document_extractions e SET status = 'superseded'
      WHERE e.document_id = NEW.document_id AND e.field_key IS NOT NULL AND e.status = 'active';
    DELETE FROM extraction_authority_private.fact_mutation_guards g
      WHERE g.transaction_id = txid_current() AND g.document_id = NEW.document_id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.invalidate_a2_on_a1_advance()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER a1_advance_invalidates_a2
AFTER INSERT OR UPDATE OF current_publication_id ON public.document_extraction_authority
FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.invalidate_a2_on_a1_advance();

-- The old six-argument RPC is retained only as an explicit refusal so an old
-- server instance cannot publish unsupported active facts during cutover.
CREATE OR REPLACE FUNCTION public.promote_source_bound_normalized_facts(
  p_organization_id uuid, p_document_id uuid, p_source_extraction_id uuid,
  p_authority_version bigint, p_request_key text, p_facts jsonb
) RETURNS TABLE (generation_id uuid, inserted boolean, authority_version bigint,
                 output_digest_sha256 text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'A2 evidence-qualified publication required' USING ERRCODE = '55000';
END;
$$;

-- The expected inventory is derived from the immutable A1 payload, never a
-- caller-supplied count. This mirrors only the existing normalizer's candidate
-- enumeration, not its value-coercion or business interpretation.
CREATE FUNCTION extraction_authority_private.a2_expected_paths(p_payload jsonb)
RETURNS TABLE(path jsonb) LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_build_array('fields','typed_fields', f.key)
  FROM jsonb_each(CASE WHEN jsonb_typeof(p_payload #> '{fields,typed_fields}') = 'object'
    THEN p_payload #> '{fields,typed_fields}' ELSE '{}'::jsonb END) f
  WHERE f.key <> 'schema_type' AND (jsonb_typeof(f.value) IN ('string','number','boolean')
     OR (jsonb_typeof(f.value) = 'array' AND jsonb_array_length(f.value) > 0
       AND jsonb_typeof(f.value->0) IN ('string','number')))
  UNION ALL
  SELECT jsonb_build_array('extraction','evidence_v1', t.family, f.key)
  FROM (VALUES ('structured_fields'),('section_signals')) t(family)
  CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(p_payload #> ARRAY['extraction','evidence_v1',t.family]) = 'object'
    THEN p_payload #> ARRAY['extraction','evidence_v1',t.family] ELSE '{}'::jsonb END) f
  WHERE jsonb_typeof(f.value) IN ('string','number','boolean')
     OR (jsonb_typeof(f.value) = 'array' AND jsonb_array_length(f.value) > 0
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(f.value) AS x(value)
         WHERE jsonb_typeof(x.value) IN ('string','number') AND x.value #>> '{}' <> ''))
  UNION ALL
  SELECT CASE WHEN nullif(p_payload #>> '{fields,detected_document_type}','') IS NOT NULL
    THEN '["fields","detected_document_type"]'::jsonb
    ELSE '["extraction","detected_document_type"]'::jsonb END
  WHERE coalesce(nullif(p_payload #>> '{fields,detected_document_type}',''),
                 nullif(p_payload #>> '{extraction,detected_document_type}','')) IS NOT NULL
  UNION ALL
  SELECT jsonb_build_array('fields', t.family)
  FROM (VALUES ('rate_mentions'),('compliance_mentions')) t(family)
  WHERE jsonb_typeof(p_payload #> ARRAY['fields',t.family]) = 'array'
    AND jsonb_array_length(p_payload #> ARRAY['fields',t.family]) > 0;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_expected_paths(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.promote_evidence_qualified_normalization(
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
    -- Exact PDF form observation is the narrow initially supported proof.
    -- It must be from this source artifact, on a located page, with a matching
    -- field label and exact value. Other claim types remain retained/withheld.
    IF v_ref IS NOT NULL THEN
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

CREATE FUNCTION public.read_a2_current_document_facts(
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
    SELECT a.current_publication_id AS id FROM public.document_extraction_authority a
      JOIN owned d ON d.id = a.document_id WHERE a.organization_id = p_organization_id
  ), current_a2 AS (
    SELECT g.id,g.status FROM public.source_output_generations g
      JOIN current_a1 a ON a.id = g.publication_id
      WHERE g.organization_id = p_organization_id AND g.document_id = p_document_id
        AND g.owner = 'normalization' ORDER BY g.created_at DESC LIMIT 1
  ), state AS (
    SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM owned) THEN 'not_found'
      WHEN NOT EXISTS(SELECT 1 FROM current_a1) THEN 'uninitialized'
      WHEN (SELECT id FROM current_a1) IS NULL THEN 'pending'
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
