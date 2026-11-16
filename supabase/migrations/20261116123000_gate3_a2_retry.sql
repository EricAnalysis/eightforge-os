-- Gate 3 A2: preserve failed normalization attempts and permit a corrected
-- attempt against the same still-current A1 publication. Nothing here serves
-- a non-complete generation or changes legacy facts.
SET lock_timeout = '10s';

ALTER TABLE public.source_output_generations
  ADD COLUMN failure_code text,
  ADD COLUMN failure_reason text,
  ADD COLUMN attempt_ordinal bigint GENERATED ALWAYS AS IDENTITY;

DROP INDEX public.source_output_generation_one_publication;
CREATE UNIQUE INDEX source_output_generation_one_publication
  ON public.source_output_generations(publication_id, owner)
  WHERE publication_id IS NOT NULL AND status = 'complete';

CREATE TABLE extraction_authority_private.a2_retry_guards (
  transaction_id bigint NOT NULL,
  document_id uuid NOT NULL,
  publication_id uuid NOT NULL,
  previous_generation_id uuid NOT NULL,
  PRIMARY KEY (transaction_id, document_id, publication_id)
);
REVOKE ALL ON extraction_authority_private.a2_retry_guards
  FROM PUBLIC, anon, authenticated, service_role;

-- The read boundary selects the newest generation. A diagnostic or retry must
-- never shadow a complete one, even before the partial unique index is reached.
CREATE FUNCTION extraction_authority_private.guard_a2_retry_after_complete()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.owner = 'normalization' AND NEW.publication_id IS NOT NULL THEN
    PERFORM 1 FROM public.documents d WHERE d.id = NEW.document_id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.source_output_generations g
      WHERE g.publication_id = NEW.publication_id AND g.owner = NEW.owner
        AND g.status = 'complete') THEN
      RAISE EXCEPTION 'A2 publication already has a complete generation'
        USING ERRCODE = '55000';
    END IF;
    IF EXISTS (SELECT 1 FROM public.source_output_generations g
      WHERE g.publication_id = NEW.publication_id AND g.owner = NEW.owner)
      AND NOT EXISTS (SELECT 1 FROM extraction_authority_private.a2_retry_guards r
        JOIN public.source_output_generations prior
          ON prior.id = r.previous_generation_id
        WHERE r.transaction_id = txid_current()
          AND r.document_id = NEW.document_id
          AND r.publication_id = NEW.publication_id
          AND prior.organization_id = NEW.organization_id
          AND prior.document_id = NEW.document_id
          AND prior.publication_id = NEW.publication_id
          AND prior.owner = 'normalization' AND prior.status <> 'complete') THEN
      RAISE EXCEPTION 'A2 retry requires a non-complete prior generation'
        USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.guard_a2_retry_after_complete()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER a2_retry_after_complete_guard
  BEFORE INSERT ON public.source_output_generations
  FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.guard_a2_retry_after_complete();

-- Called only after the normal promotion RPC failed. The failed attempt is a
-- diagnostic, not authority. Re-check A1 and the Processing Hold admission in
-- this new transaction; a late/stale failure cannot attach to a new version.
CREATE FUNCTION public.record_failed_evidence_qualified_normalization(
  p_organization_id uuid, p_document_id uuid, p_publication_id uuid,
  p_request_key text, p_candidates jsonb, p_failure_code text,
  p_failure_reason text, p_previous_generation_id uuid DEFAULT NULL
) RETURNS TABLE(generation_id uuid, inserted boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_publication public.document_extraction_publications%ROWTYPE;
  v_replay public.source_output_generations%ROWTYPE;
  v_digest text;
  v_generation uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL OR p_document_id IS NULL OR p_publication_id IS NULL
     OR length(coalesce(p_request_key,'')) NOT BETWEEN 1 AND 128
     OR jsonb_typeof(p_candidates) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_candidates) > 900
     OR length(coalesce(p_failure_code,'')) NOT BETWEEN 1 AND 16
     OR length(coalesce(p_failure_reason,'')) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'invalid failed A2 attempt' USING ERRCODE = '22023';
  END IF;
  v_digest := encode(sha256(convert_to(p_candidates::text,'UTF8')),'hex');
  PERFORM 1 FROM public.documents d WHERE d.id = p_document_id
    AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_publication FROM public.document_extraction_publications p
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
  SELECT * INTO v_replay FROM public.source_output_generations g
    WHERE g.organization_id = p_organization_id AND g.request_key = p_request_key FOR UPDATE;
  IF FOUND THEN
    IF v_replay.document_id IS DISTINCT FROM p_document_id
       OR v_replay.publication_id IS DISTINCT FROM p_publication_id
       OR v_replay.request_payload IS DISTINCT FROM p_candidates
       OR v_replay.status IS DISTINCT FROM 'failed'
       OR v_replay.failure_code IS DISTINCT FROM p_failure_code
       OR v_replay.failure_reason IS DISTINCT FROM p_failure_reason THEN
      RAISE EXCEPTION 'changed failed A2 replay' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_replay.id, false;
    RETURN;
  END IF;
  IF p_previous_generation_id IS NOT NULL THEN
    PERFORM 1 FROM public.source_output_generations g
      WHERE g.id = p_previous_generation_id AND g.organization_id = p_organization_id
        AND g.document_id = p_document_id AND g.publication_id = p_publication_id
        AND g.owner = 'normalization' AND g.status <> 'complete' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'failed A2 retry requires a non-complete prior generation'
        USING ERRCODE = '55000';
    END IF;
    INSERT INTO extraction_authority_private.a2_retry_guards(
      transaction_id,document_id,publication_id,previous_generation_id)
    VALUES(txid_current(),p_document_id,p_publication_id,p_previous_generation_id);
  END IF;
  INSERT INTO public.source_output_generations(
    organization_id,document_id,source_family,source_identity,source_extraction_id,
    authority_version,owner,status,output_digest_sha256,request_key,request_payload,
    publication_id,candidate_count,eligible_count,candidate_digest_sha256,
    failure_code,failure_reason)
  VALUES (p_organization_id,p_document_id,'blob_extraction',
    v_publication.preferred_extraction_id::text,v_publication.preferred_extraction_id,
    v_publication.authority_version,'normalization','failed',v_digest,p_request_key,
    p_candidates,p_publication_id,jsonb_array_length(p_candidates),0,v_digest,
    p_failure_code,p_failure_reason)
  RETURNING id INTO v_generation;
  IF p_previous_generation_id IS NOT NULL THEN
    DELETE FROM extraction_authority_private.a2_retry_guards r
      WHERE r.transaction_id=txid_current() AND r.document_id=p_document_id
        AND r.publication_id=p_publication_id;
  END IF;
  RETURN QUERY SELECT v_generation, true;
END;
$$;
REVOKE ALL ON FUNCTION public.record_failed_evidence_qualified_normalization(uuid,uuid,uuid,text,jsonb,text,text,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_failed_evidence_qualified_normalization(uuid,uuid,uuid,text,jsonb,text,text,uuid)
  TO service_role;

-- Retrying identical candidate bytes is an explicit action tied to a prior
-- non-complete generation. It reuses the existing promotion implementation,
-- including its inventory, evidence, current-A1, and admission checks.
CREATE FUNCTION public.retry_evidence_qualified_normalization(
  p_organization_id uuid, p_document_id uuid, p_publication_id uuid,
  p_previous_generation_id uuid, p_request_key text, p_candidates jsonb
) RETURNS TABLE(generation_id uuid, inserted boolean, authority_version bigint,
                output_digest_sha256 text, generation_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.documents d WHERE d.id = p_document_id
    AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.source_output_generations g
    WHERE g.id = p_previous_generation_id AND g.organization_id = p_organization_id
      AND g.document_id = p_document_id AND g.publication_id = p_publication_id
      AND g.owner = 'normalization' AND g.status <> 'complete' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A2 retry requires a non-complete prior generation'
      USING ERRCODE = '55000';
  END IF;
  INSERT INTO extraction_authority_private.a2_retry_guards(
    transaction_id,document_id,publication_id,previous_generation_id)
  VALUES(txid_current(),p_document_id,p_publication_id,p_previous_generation_id);
  RETURN QUERY SELECT p.generation_id, p.inserted, p.authority_version,
    p.output_digest_sha256, p.generation_status
    FROM public.promote_evidence_qualified_normalization(
      p_organization_id,p_document_id,p_publication_id,p_request_key,p_candidates) p;
  DELETE FROM extraction_authority_private.a2_retry_guards r
    WHERE r.transaction_id=txid_current() AND r.document_id=p_document_id
      AND r.publication_id=p_publication_id;
END;
$$;
REVOKE ALL ON FUNCTION public.retry_evidence_qualified_normalization(uuid,uuid,uuid,uuid,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.retry_evidence_qualified_normalization(uuid,uuid,uuid,uuid,text,jsonb)
  TO service_role;

-- Select the latest attempt by a durable monotonic ordinal; timestamps may tie.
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
      WHEN NOT EXISTS(SELECT 1 FROM current_a1) THEN 'uninitialized'
      WHEN (SELECT id FROM current_a1) IS NULL THEN 'pending'
      WHEN NOT coalesce((SELECT consistent FROM current_a1),false) THEN 'stale'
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
