-- Bounded lock wait. This migration locks document_extractions (ACCESS EXCLUSIVE for ADD COLUMN/ADD CONSTRAINT). A wait longer than
-- this means another transaction holds a conflicting lock: fail the deploy
-- and retry after drain instead of queueing all traffic behind the request.
-- SET/RESET (not SET LOCAL) works whether or not the runner wraps the file
-- in one transaction. Measured lock hold: under 2 s at ~170x prod volume.
SET lock_timeout = '10s';

-- A2: source-bound normalization publication. No serving reader is activated here.
-- This migration follows the corrected 20261109120000 RPC lineage in cumulative replay.

CREATE TABLE public.source_output_generations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  document_id uuid NOT NULL,
  source_family text NOT NULL,
  source_identity text NOT NULL,
  source_extraction_id uuid,
  authority_version bigint,
  owner text NOT NULL,
  status text NOT NULL CHECK (status IN ('complete', 'failed')),
  output_digest_sha256 text NOT NULL CHECK (output_digest_sha256 ~ '^[0-9a-f]{64}$'),
  request_key text NOT NULL CHECK (length(request_key) BETWEEN 1 AND 128),
  request_payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT source_output_generation_document_fk
    FOREIGN KEY (document_id, organization_id)
    REFERENCES public.documents(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT source_output_generation_extraction_fk
    FOREIGN KEY (document_id, source_extraction_id)
    REFERENCES public.document_extractions(document_id, id),
  CONSTRAINT source_output_generation_blob_identity_check CHECK (
    source_family <> 'blob_extraction'
    OR (source_extraction_id IS NOT NULL AND authority_version IS NOT NULL
        AND source_identity = source_extraction_id::text)
  ),
  CONSTRAINT source_output_generation_request_key UNIQUE (organization_id, request_key)
);
CREATE UNIQUE INDEX source_output_generation_complete_source_key
  ON public.source_output_generations(
    organization_id, document_id, owner, source_family, source_identity, authority_version
  ) WHERE status = 'complete' AND authority_version IS NOT NULL;
CREATE INDEX source_output_generation_document_owner_idx
  ON public.source_output_generations(document_id, owner, created_at DESC);
ALTER TABLE public.source_output_generations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.source_output_generations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.source_output_generations TO service_role;

ALTER TABLE public.document_extractions
  ADD COLUMN source_generation_id uuid REFERENCES public.source_output_generations(id),
  ADD COLUMN source_extraction_id uuid,
  ADD COLUMN source_authority_version bigint,
  ADD CONSTRAINT document_extractions_fact_source_fk
    FOREIGN KEY (document_id, source_extraction_id)
    REFERENCES public.document_extractions(document_id, id);
CREATE INDEX document_extractions_source_generation_idx
  ON public.document_extractions(source_generation_id) WHERE field_key IS NOT NULL;

-- The A1 trigger protects blob rows only. Seal direct fact-row writes so the
-- transaction below is the sole new current-fact publication path.
CREATE TABLE extraction_authority_private.fact_mutation_guards (
  transaction_id bigint NOT NULL,
  document_id uuid NOT NULL,
  PRIMARY KEY (transaction_id, document_id)
);
REVOKE ALL ON extraction_authority_private.fact_mutation_guards
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION extraction_authority_private.guard_fact_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_document_id uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.field_key IS NULL THEN RETURN NEW; END IF;
    v_document_id := NEW.document_id;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.field_key IS NULL AND NEW.field_key IS NULL THEN RETURN NEW; END IF;
    v_document_id := OLD.document_id;
    IF NEW.document_id IS DISTINCT FROM OLD.document_id
       OR NEW.field_key IS NULL THEN
      RAISE EXCEPTION 'fact identity cannot become a blob' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF OLD.field_key IS NULL THEN RETURN OLD; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.documents WHERE id = OLD.document_id) THEN
      RETURN OLD; -- parent deletion cascade
    END IF;
    v_document_id := OLD.document_id;
  END IF;
  IF v_document_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM extraction_authority_private.fact_mutation_guards g
    WHERE g.transaction_id = txid_current() AND g.document_id = v_document_id
  ) THEN
    RAISE EXCEPTION 'fact mutation requires source-bound publication'
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.guard_fact_mutation()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER document_extractions_fact_publication_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.document_extractions
FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.guard_fact_mutation();

CREATE FUNCTION public.promote_source_bound_normalized_facts(
  p_organization_id uuid,
  p_document_id uuid,
  p_source_extraction_id uuid,
  p_authority_version bigint,
  p_request_key text,
  p_facts jsonb
) RETURNS TABLE (
  generation_id uuid,
  inserted boolean,
  authority_version bigint,
  output_digest_sha256 text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_authority public.document_extraction_authority%ROWTYPE;
  v_replay public.source_output_generations%ROWTYPE;
  v_generation_id uuid;
  v_output_digest text;
  v_fact jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL OR p_document_id IS NULL OR p_source_extraction_id IS NULL
     OR p_authority_version IS NULL OR p_authority_version < 0
     OR p_request_key IS NULL OR length(p_request_key) NOT BETWEEN 1 AND 128
     OR p_facts IS NULL OR jsonb_typeof(p_facts) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_facts) > 900 THEN
    RAISE EXCEPTION 'invalid normalized fact publication' USING ERRCODE = '22023';
  END IF;
  FOR v_fact IN SELECT value FROM jsonb_array_elements(p_facts) LOOP
    IF jsonb_typeof(v_fact) IS DISTINCT FROM 'object'
       OR nullif(v_fact->>'field_key', '') IS NULL
       OR NOT coalesce((v_fact->>'field_type') IN ('text', 'number', 'date', 'boolean'), false)
       OR (v_fact ? 'status') OR (v_fact ? 'document_id')
       OR (v_fact ? 'organization_id') OR (v_fact ? 'source_generation_id')
       OR (v_fact ? 'source_extraction_id') THEN
      RAISE EXCEPTION 'invalid normalized fact row' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  v_output_digest := encode(sha256(convert_to(p_facts::text, 'UTF8')), 'hex');

  -- Same parent-row lock as A1 publication. This also serializes competing
  -- normalization attempts before their replay and authority checks.
  PERFORM 1 FROM public.documents d
    WHERE d.id = p_document_id AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'source document outside organization' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_replay FROM public.source_output_generations g
    WHERE g.organization_id = p_organization_id AND g.request_key = p_request_key FOR UPDATE;
  IF FOUND THEN
    IF v_replay.document_id IS DISTINCT FROM p_document_id
       OR v_replay.source_family IS DISTINCT FROM 'blob_extraction'
       OR v_replay.source_extraction_id IS DISTINCT FROM p_source_extraction_id
       OR v_replay.authority_version IS DISTINCT FROM p_authority_version
       OR v_replay.owner IS DISTINCT FROM 'normalization'
       OR v_replay.status IS DISTINCT FROM 'complete'
       OR v_replay.request_payload IS DISTINCT FROM p_facts THEN
      RAISE EXCEPTION 'changed normalized fact replay' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_replay.id, false, v_replay.authority_version,
                        v_replay.output_digest_sha256;
    RETURN;
  END IF;

  SELECT * INTO v_authority FROM public.document_extraction_authority a
    WHERE a.document_id = p_document_id FOR UPDATE;
  IF NOT FOUND OR v_authority.organization_id IS DISTINCT FROM p_organization_id
     OR v_authority.preferred_extraction_id IS DISTINCT FROM p_source_extraction_id
     OR v_authority.authority_version IS DISTINCT FROM p_authority_version THEN
    RAISE EXCEPTION 'stale normalized fact source authority' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.source_output_generations g
    WHERE g.organization_id = p_organization_id AND g.document_id = p_document_id
      AND g.owner = 'normalization' AND g.source_family = 'blob_extraction'
      AND g.source_identity = p_source_extraction_id::text
      AND g.authority_version = p_authority_version AND g.status = 'complete'
  ) THEN
    RAISE EXCEPTION 'normalized fact generation already complete for source'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.source_output_generations (
    organization_id, document_id, source_family, source_identity,
    source_extraction_id, authority_version, owner, status,
    output_digest_sha256, request_key, request_payload
  ) VALUES (
    p_organization_id, p_document_id, 'blob_extraction', p_source_extraction_id::text,
    p_source_extraction_id, p_authority_version, 'normalization', 'complete',
    v_output_digest, p_request_key, p_facts
  ) RETURNING id INTO v_generation_id;

  INSERT INTO extraction_authority_private.fact_mutation_guards(transaction_id, document_id)
  VALUES (txid_current(), p_document_id);
  UPDATE public.document_extractions e SET status = 'superseded'
    WHERE e.document_id = p_document_id AND e.field_key IS NOT NULL
      AND e.status = 'active';
  INSERT INTO public.document_extractions (
    document_id, organization_id, field_key, field_type, field_value_text,
    field_value_number, field_value_date, field_value_boolean, source,
    confidence, data, created_by, status, source_generation_id,
    source_extraction_id, source_authority_version
  ) SELECT
    p_document_id, p_organization_id, f.field_key, f.field_type,
    f.field_value_text, f.field_value_number, f.field_value_date,
    f.field_value_boolean, f.source, f.confidence, f.data, f.created_by,
    'active', v_generation_id, p_source_extraction_id, p_authority_version
  FROM jsonb_to_recordset(p_facts) AS f(
    field_key text, field_type text, field_value_text text,
    field_value_number numeric, field_value_date date,
    field_value_boolean boolean, source text, confidence numeric,
    data jsonb, created_by uuid
  );
  DELETE FROM extraction_authority_private.fact_mutation_guards g
    WHERE g.transaction_id = txid_current() AND g.document_id = p_document_id;
  RETURN QUERY SELECT v_generation_id, true, p_authority_version, v_output_digest;
END;
$$;
REVOKE ALL ON FUNCTION public.promote_source_bound_normalized_facts(uuid,uuid,uuid,bigint,text,jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.promote_source_bound_normalized_facts(uuid,uuid,uuid,bigint,text,jsonb)
  TO service_role;

RESET lock_timeout;
