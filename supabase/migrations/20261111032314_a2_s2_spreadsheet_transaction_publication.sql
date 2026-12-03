-- A2-S2 additive, source-bound transaction publication. Legacy transaction
-- tables and their writers/readers are unchanged until a separately gated cutover.
ALTER TABLE public.spreadsheet_transaction_generations
  ADD COLUMN expected_batch_count integer CHECK (expected_batch_count >= 0),
  ADD COLUMN expected_manifest_sha256 text CHECK (expected_manifest_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN publication_request_key text,
  ADD COLUMN publication_request_payload jsonb,
  ADD COLUMN publication_verified_at timestamptz,
  ADD COLUMN failure_reason text,
  ADD COLUMN failed_at timestamptz,
  ADD COLUMN publication_sequence bigint GENERATED ALWAYS AS IDENTITY;
CREATE UNIQUE INDEX spreadsheet_generation_request_key_idx
  ON public.spreadsheet_transaction_generations(organization_id, document_id, publication_request_key)
  WHERE publication_request_key IS NOT NULL;
CREATE INDEX spreadsheet_generation_status_source_idx
  ON public.spreadsheet_transaction_generations(document_id, source_artifact_id,
    source_authority_version, publication_sequence DESC) WHERE status IN ('staging','complete','failed');

CREATE TABLE public.spreadsheet_transaction_generation_batches (
  generation_id uuid NOT NULL REFERENCES public.spreadsheet_transaction_generations(id) ON DELETE RESTRICT,
  batch_index integer NOT NULL CHECK (batch_index >= 0),
  row_count integer NOT NULL CHECK (row_count BETWEEN 1 AND 150),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (generation_id, batch_index)
);
CREATE TABLE public.spreadsheet_transaction_generation_rows (
  generation_id uuid NOT NULL REFERENCES public.spreadsheet_transaction_generations(id) ON DELETE RESTRICT,
  batch_index integer NOT NULL,
  batch_ordinal integer NOT NULL CHECK (batch_ordinal BETWEEN 1 AND 150),
  source_record_id text NOT NULL CHECK (length(source_record_id) BETWEEN 1 AND 500),
  source_sheet_name text NOT NULL,
  source_row_number integer NOT NULL CHECK (source_row_number >= 0),
  evidence_ref text NOT NULL,
  record_json jsonb NOT NULL,
  raw_row_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (generation_id, source_record_id),
  UNIQUE (generation_id, batch_index, batch_ordinal),
  FOREIGN KEY (generation_id, batch_index)
    REFERENCES public.spreadsheet_transaction_generation_batches(generation_id, batch_index)
    ON DELETE RESTRICT
);
CREATE INDEX spreadsheet_generation_rows_batch_idx
  ON public.spreadsheet_transaction_generation_rows(generation_id, batch_index);
ALTER TABLE public.spreadsheet_transaction_generation_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.spreadsheet_transaction_generation_rows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.spreadsheet_transaction_generation_batches,
  public.spreadsheet_transaction_generation_rows FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.spreadsheet_transaction_generation_batches,
  public.spreadsheet_transaction_generation_rows TO service_role;
CREATE TRIGGER spreadsheet_generation_batches_append_only
  BEFORE UPDATE OR DELETE ON public.spreadsheet_transaction_generation_batches
  FOR EACH ROW EXECUTE FUNCTION spreadsheet_authority_private.reject_decision_mutation();
CREATE TRIGGER spreadsheet_generation_rows_append_only
  BEFORE UPDATE OR DELETE ON public.spreadsheet_transaction_generation_rows
  FOR EACH ROW EXECUTE FUNCTION spreadsheet_authority_private.reject_decision_mutation();

CREATE FUNCTION spreadsheet_authority_private.require_publisher()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', auth.role())
    IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service publisher required' USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION spreadsheet_authority_private.require_publisher()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.begin_spreadsheet_transaction_generation(
  p_organization_id uuid, p_project_id uuid, p_document_id uuid,
  p_source_artifact_id uuid, p_source_authority_version bigint,
  p_expected_row_count bigint, p_expected_batch_count integer,
  p_expected_manifest_sha256 text, p_request_key text
) RETURNS TABLE(generation_id uuid, replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_existing public.spreadsheet_transaction_generations%ROWTYPE;
  v_payload jsonb;
BEGIN
  PERFORM spreadsheet_authority_private.require_publisher();
  IF p_organization_id IS NULL OR p_project_id IS NULL OR p_document_id IS NULL
    OR p_source_artifact_id IS NULL OR p_source_authority_version IS NULL
    OR p_source_authority_version < 1 OR p_expected_row_count IS NULL
    OR p_expected_row_count < 0 OR p_expected_batch_count IS NULL
    OR p_expected_batch_count < 0
    OR (p_expected_row_count = 0) IS DISTINCT FROM (p_expected_batch_count = 0)
    OR p_expected_row_count > p_expected_batch_count::bigint * 150
    OR p_expected_row_count < p_expected_batch_count::bigint
    OR p_expected_manifest_sha256 !~ '^[0-9a-f]{64}$'
    OR length(btrim(coalesce(p_request_key,''))) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'invalid generation request' USING ERRCODE = '22023';
  END IF;
  v_payload := jsonb_build_object('organization',p_organization_id,'project',p_project_id,
    'document',p_document_id,'artifact',p_source_artifact_id,'authority',p_source_authority_version,
    'rows',p_expected_row_count,'batches',p_expected_batch_count,'manifest',p_expected_manifest_sha256);
  PERFORM 1 FROM public.documents d WHERE d.id=p_document_id
    AND d.organization_id=p_organization_id AND d.project_id=p_project_id
    AND d.document_type='transaction_data' AND d.deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'spreadsheet document unavailable' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_existing FROM public.spreadsheet_transaction_generations g
    WHERE g.organization_id=p_organization_id AND g.document_id=p_document_id
      AND g.publication_request_key=p_request_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.publication_request_payload IS DISTINCT FROM v_payload THEN
      RAISE EXCEPTION 'generation request replay conflict' USING ERRCODE='23505';
    END IF;
    RETURN QUERY SELECT v_existing.id, true; RETURN;
  END IF;
  PERFORM 1 FROM public.spreadsheet_source_authority a WHERE a.document_id=p_document_id
    AND a.organization_id=p_organization_id AND a.selected_source_artifact_id=p_source_artifact_id
    AND a.authority_version=p_source_authority_version FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'selected spreadsheet source changed' USING ERRCODE='55000'; END IF;
  INSERT INTO public.spreadsheet_transaction_generations(
    organization_id,project_id,document_id,source_artifact_id,source_authority_version,
    status,expected_row_count,expected_batch_count,expected_manifest_sha256,
    publication_request_key,publication_request_payload)
  VALUES (p_organization_id,p_project_id,p_document_id,p_source_artifact_id,
    p_source_authority_version,'staging',p_expected_row_count,p_expected_batch_count,
    p_expected_manifest_sha256,p_request_key,v_payload)
  RETURNING id INTO generation_id;
  replayed := false; RETURN NEXT;
EXCEPTION WHEN unique_violation THEN
  -- Concurrent identical attempts converge; a changed request cannot take the key.
  SELECT * INTO v_existing FROM public.spreadsheet_transaction_generations g
    WHERE g.organization_id=p_organization_id AND g.document_id=p_document_id
      AND g.publication_request_key=p_request_key;
  IF NOT FOUND OR v_existing.publication_request_payload IS DISTINCT FROM v_payload THEN
    RAISE EXCEPTION 'generation request replay conflict' USING ERRCODE='23505';
  END IF;
  RETURN QUERY SELECT v_existing.id, true;
END;
$$;
REVOKE ALL ON FUNCTION public.begin_spreadsheet_transaction_generation(uuid,uuid,uuid,uuid,bigint,bigint,integer,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.begin_spreadsheet_transaction_generation(uuid,uuid,uuid,uuid,bigint,bigint,integer,text,text) TO service_role;

CREATE FUNCTION public.stage_spreadsheet_transaction_batch(
  p_generation_id uuid, p_batch_index integer, p_rows_text text, p_payload_sha256 text
) RETURNS TABLE(staged_row_count integer, replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_generation public.spreadsheet_transaction_generations%ROWTYPE;
  v_existing public.spreadsheet_transaction_generation_batches%ROWTYPE;
  v_rows jsonb;
  v_count integer;
BEGIN
  PERFORM spreadsheet_authority_private.require_publisher();
  IF p_generation_id IS NULL OR p_batch_index IS NULL OR p_batch_index < 0
    OR p_rows_text IS NULL OR octet_length(p_rows_text) > 4000000
    OR p_payload_sha256 !~ '^[0-9a-f]{64}$'
    OR encode(extensions.digest(convert_to(p_rows_text,'UTF8'),'sha256'),'hex') <> p_payload_sha256 THEN
    RAISE EXCEPTION 'invalid transaction batch' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_generation FROM public.spreadsheet_transaction_generations g
    WHERE g.id=p_generation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'generation unavailable' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_existing FROM public.spreadsheet_transaction_generation_batches b
    WHERE b.generation_id=p_generation_id AND b.batch_index=p_batch_index;
  IF FOUND THEN
    IF v_existing.payload_sha256 IS DISTINCT FROM p_payload_sha256 THEN
      RAISE EXCEPTION 'changed batch replay' USING ERRCODE='23505';
    END IF;
    RETURN QUERY SELECT v_existing.row_count, true; RETURN;
  END IF;
  IF v_generation.status <> 'staging' OR p_batch_index >= v_generation.expected_batch_count THEN
    RAISE EXCEPTION 'generation is not staged at this batch' USING ERRCODE='55000';
  END IF;
  v_rows := p_rows_text::jsonb;
  IF jsonb_typeof(v_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'batch rows must be an array' USING ERRCODE='22023';
  END IF;
  v_count := jsonb_array_length(v_rows);
  IF v_count NOT BETWEEN 1 AND 150 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_rows) e(r)
    WHERE jsonb_typeof(e.r) <> 'object'
      OR length(coalesce(e.r->>'id','')) NOT BETWEEN 1 AND 500
      OR length(coalesce(e.r->>'evidence_ref','')) < 1
      OR length(coalesce(e.r->>'source_sheet_name','')) < 1
      OR (e.r->>'source_row_number') !~ '^[0-9]+$'
      OR jsonb_typeof(e.r->'raw_row') IS DISTINCT FROM 'object'
  ) THEN RAISE EXCEPTION 'invalid source-row evidence' USING ERRCODE='22023'; END IF;
  INSERT INTO public.spreadsheet_transaction_generation_batches(generation_id,batch_index,row_count,payload_sha256)
    VALUES (p_generation_id,p_batch_index,v_count,p_payload_sha256);
  INSERT INTO public.spreadsheet_transaction_generation_rows(
    generation_id,batch_index,batch_ordinal,source_record_id,source_sheet_name,
    source_row_number,evidence_ref,record_json,raw_row_json)
  SELECT p_generation_id,p_batch_index,e.ordinality,(e.r->>'id'),(e.r->>'source_sheet_name'),
    (e.r->>'source_row_number')::integer,(e.r->>'evidence_ref'),e.r,e.r->'raw_row'
  FROM jsonb_array_elements(v_rows) WITH ORDINALITY e(r,ordinality);
  RETURN QUERY SELECT v_count, false;
END;
$$;
REVOKE ALL ON FUNCTION public.stage_spreadsheet_transaction_batch(uuid,integer,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stage_spreadsheet_transaction_batch(uuid,integer,text,text) TO service_role;

CREATE FUNCTION public.complete_spreadsheet_transaction_generation(
  p_generation_id uuid, p_expected_manifest_sha256 text
) RETURNS TABLE(generation_id uuid, replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_generation public.spreadsheet_transaction_generations%ROWTYPE;
  v_manifest text;
  v_batch_count integer;
  v_row_count bigint;
BEGIN
  PERFORM spreadsheet_authority_private.require_publisher();
  IF p_generation_id IS NULL OR p_expected_manifest_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid finalization request' USING ERRCODE='22023';
  END IF;
  -- Document lock is the source-selector's serialization boundary. It also
  -- prevents a project move from racing the final eligibility check.
  PERFORM 1 FROM public.documents d JOIN public.spreadsheet_transaction_generations g
    ON g.document_id=d.id WHERE g.id=p_generation_id FOR UPDATE OF d;
  SELECT * INTO v_generation FROM public.spreadsheet_transaction_generations g
    WHERE g.id=p_generation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'generation unavailable' USING ERRCODE='42501'; END IF;
  IF v_generation.expected_manifest_sha256 IS DISTINCT FROM p_expected_manifest_sha256 THEN
    RAISE EXCEPTION 'changed finalization request' USING ERRCODE='23505';
  END IF;
  IF v_generation.status='complete' AND v_generation.publication_verified_at IS NOT NULL THEN
    RETURN QUERY SELECT v_generation.id, true; RETURN;
  END IF;
  IF v_generation.status <> 'staging' OR v_generation.expected_batch_count IS NULL
    OR NOT EXISTS (SELECT 1 FROM public.documents d WHERE d.id=v_generation.document_id
      AND d.organization_id=v_generation.organization_id AND d.project_id=v_generation.project_id
      AND d.document_type='transaction_data' AND d.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'generation no longer eligible' USING ERRCODE='55000';
  END IF;
  PERFORM 1 FROM public.spreadsheet_source_authority a WHERE a.document_id=v_generation.document_id
    AND a.organization_id=v_generation.organization_id
    AND a.selected_source_artifact_id=v_generation.source_artifact_id
    AND a.authority_version=v_generation.source_authority_version FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'selected spreadsheet source changed' USING ERRCODE='55000'; END IF;
  SELECT count(*),coalesce(sum(b.row_count),0),
    encode(extensions.digest(convert_to(coalesce(string_agg(b.payload_sha256,E'\n' ORDER BY b.batch_index),''),'UTF8'),'sha256'),'hex')
    INTO v_batch_count,v_row_count,v_manifest
  FROM public.spreadsheet_transaction_generation_batches b WHERE b.generation_id=p_generation_id;
  IF v_batch_count <> v_generation.expected_batch_count
    OR v_row_count <> v_generation.expected_row_count
    OR v_manifest IS DISTINCT FROM p_expected_manifest_sha256
    OR EXISTS (SELECT 1 FROM public.spreadsheet_transaction_generation_batches b
      WHERE b.generation_id=p_generation_id AND b.batch_index >= v_generation.expected_batch_count)
    OR EXISTS (SELECT 1 FROM generate_series(0,v_generation.expected_batch_count-1) i
      WHERE NOT EXISTS (SELECT 1 FROM public.spreadsheet_transaction_generation_batches b
        WHERE b.generation_id=p_generation_id AND b.batch_index=i)) THEN
    RAISE EXCEPTION 'incomplete or changed generation' USING ERRCODE='55000';
  END IF;
  UPDATE public.spreadsheet_transaction_generations g SET status='complete',
    published_row_count=v_row_count,content_digest_sha256=v_manifest,
    completed_at=now(),publication_verified_at=now() WHERE g.id=p_generation_id;
  RETURN QUERY SELECT p_generation_id, false;
END;
$$;
REVOKE ALL ON FUNCTION public.complete_spreadsheet_transaction_generation(uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.complete_spreadsheet_transaction_generation(uuid,text) TO service_role;

CREATE FUNCTION public.fail_spreadsheet_transaction_generation(
  p_generation_id uuid, p_reason text
) RETURNS TABLE(generation_id uuid, replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_generation public.spreadsheet_transaction_generations%ROWTYPE;
BEGIN
  PERFORM spreadsheet_authority_private.require_publisher();
  IF p_generation_id IS NULL OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'invalid generation failure' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_generation FROM public.spreadsheet_transaction_generations g
    WHERE g.id=p_generation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'generation unavailable' USING ERRCODE='42501'; END IF;
  IF v_generation.status='failed' THEN
    IF v_generation.failure_reason IS DISTINCT FROM btrim(p_reason) THEN
      RAISE EXCEPTION 'changed failure replay' USING ERRCODE='23505'; END IF;
    RETURN QUERY SELECT p_generation_id,true; RETURN;
  END IF;
  IF v_generation.status<>'staging' THEN
    RAISE EXCEPTION 'completed generation cannot fail' USING ERRCODE='55000'; END IF;
  UPDATE public.spreadsheet_transaction_generations g SET status='failed',
    failure_reason=btrim(p_reason),failed_at=now() WHERE g.id=p_generation_id;
  RETURN QUERY SELECT p_generation_id,false;
END;
$$;
REVOKE ALL ON FUNCTION public.fail_spreadsheet_transaction_generation(uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fail_spreadsheet_transaction_generation(uuid,text) TO service_role;

-- Strengthen the existing history guard for the added publication contract.
CREATE OR REPLACE FUNCTION spreadsheet_authority_private.guard_generation_history()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'staging'
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.project_id IS DISTINCT FROM OLD.project_id
    OR NEW.document_id IS DISTINCT FROM OLD.document_id
    OR NEW.source_artifact_id IS DISTINCT FROM OLD.source_artifact_id
    OR NEW.source_authority_version IS DISTINCT FROM OLD.source_authority_version
    OR NEW.expected_row_count IS DISTINCT FROM OLD.expected_row_count
    OR NEW.expected_batch_count IS DISTINCT FROM OLD.expected_batch_count
    OR NEW.expected_manifest_sha256 IS DISTINCT FROM OLD.expected_manifest_sha256
    OR NEW.publication_request_key IS DISTINCT FROM OLD.publication_request_key
    OR NEW.publication_request_payload IS DISTINCT FROM OLD.publication_request_payload
    OR NEW.publication_sequence IS DISTINCT FROM OLD.publication_sequence
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.status NOT IN ('complete','failed') THEN
    RAISE EXCEPTION 'transaction generation evidence is immutable' USING ERRCODE='42501';
  END IF;
  IF NEW.status='complete' AND (NEW.publication_verified_at IS NULL
    OR NEW.published_row_count IS DISTINCT FROM NEW.expected_row_count
    OR NEW.content_digest_sha256 IS DISTINCT FROM NEW.expected_manifest_sha256) THEN
    RAISE EXCEPTION 'unverified generation completion' USING ERRCODE='55000';
  END IF;
  IF NEW.status='failed' AND (NEW.failure_reason IS NULL OR NEW.failed_at IS NULL
    OR NEW.publication_verified_at IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid failed generation evidence' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END;
$$;

-- Existing A2-S1 decision RPC remains byte-for-byte unchanged. The table
-- boundary now refuses metadata-only completed generations for inclusion.
CREATE FUNCTION spreadsheet_authority_private.require_verified_contribution()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.state='included' AND NOT EXISTS (
    SELECT 1 FROM public.spreadsheet_transaction_generations g
    WHERE g.id=NEW.generation_id AND g.organization_id=NEW.organization_id
      AND g.project_id=NEW.project_id AND g.document_id=NEW.document_id
      AND g.status='complete' AND g.publication_verified_at IS NOT NULL
      AND g.published_row_count=g.expected_row_count
      AND g.content_digest_sha256=g.expected_manifest_sha256
  ) THEN
    RAISE EXCEPTION 'verified transaction publication required' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION spreadsheet_authority_private.require_verified_contribution()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER spreadsheet_contribution_verified_generation
  BEFORE INSERT OR UPDATE ON public.spreadsheet_project_contributions
  FOR EACH ROW EXECUTE FUNCTION spreadsheet_authority_private.require_verified_contribution();

-- A single bounded, service-only observation; no Project Truth reader calls
-- this until an explicit serving cutover. Coverage is a separate gate.
CREATE FUNCTION public.read_spreadsheet_generation_publication(
  p_organization_id uuid, p_document_id uuid
) RETURNS TABLE(
  generation_id uuid, publication_state text, source_artifact_id uuid,
  source_authority_version bigint, contribution_state text,
  coverage_state text, serving_eligible boolean
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM spreadsheet_authority_private.require_publisher();
  IF NOT EXISTS (SELECT 1 FROM public.documents d WHERE d.id=p_document_id
    AND d.organization_id=p_organization_id AND d.document_type='transaction_data'
    AND d.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'spreadsheet document unavailable' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
  SELECT g.id,
    CASE WHEN c.state='included' AND (a.selected_source_artifact_id IS DISTINCT FROM g.source_artifact_id
      OR a.authority_version IS DISTINCT FROM g.source_authority_version) THEN 'stale'
      WHEN g.status='complete' AND g.publication_verified_at IS NOT NULL THEN 'complete'
      WHEN g.status='complete' AND g.publication_verified_at IS NULL THEN 'legacy_unverified'
      WHEN g.status='staging' THEN 'pending'
      WHEN g.status='failed' THEN 'failed'
      WHEN g.id IS NULL AND EXISTS (SELECT 1 FROM public.transaction_data_datasets legacy
        WHERE legacy.document_id=d.id AND legacy.project_id=d.project_id)
        THEN 'legacy_unverified'
      ELSE 'pending' END,
    g.source_artifact_id,g.source_authority_version,c.state,c.coverage_state,
    coalesce((g.status='complete' AND g.publication_verified_at IS NOT NULL
      AND c.state='included' AND c.generation_id=g.id AND c.coverage_state='reviewed'
      AND a.selected_source_artifact_id=g.source_artifact_id
      AND a.authority_version=g.source_authority_version),false)
  FROM public.documents d
  LEFT JOIN public.spreadsheet_source_authority a ON a.document_id=d.id
  LEFT JOIN public.spreadsheet_project_contributions c ON c.document_id=d.id
    AND c.project_id=d.project_id AND c.organization_id=d.organization_id
  LEFT JOIN LATERAL (
    SELECT gen.* FROM public.spreadsheet_transaction_generations gen
    WHERE gen.id=c.generation_id OR (c.generation_id IS NULL AND gen.document_id=d.id
      AND gen.source_artifact_id=a.selected_source_artifact_id
      AND gen.source_authority_version=a.authority_version)
    ORDER BY (gen.id=c.generation_id) DESC, gen.publication_sequence DESC LIMIT 1
  ) g ON true
  WHERE d.id=p_document_id AND d.organization_id=p_organization_id;
END;
$$;
REVOKE ALL ON FUNCTION public.read_spreadsheet_generation_publication(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_spreadsheet_generation_publication(uuid,uuid) TO service_role;
