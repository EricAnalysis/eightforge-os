-- Gate 3 A1: keep the existing pointer, but require a verified source identity
-- and an immutable snapshot before a publication transaction may commit.
SET lock_timeout = '10s';

CREATE TABLE public.document_extraction_publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  document_id uuid NOT NULL,
  authority_version bigint NOT NULL CHECK (authority_version > 0),
  extraction_id uuid NOT NULL,
  extraction_payload_snapshot jsonb NOT NULL,
  extraction_created_at timestamptz,
  preferred_extraction_id uuid NOT NULL,
  source_artifact_id uuid NOT NULL,
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  storage_object_version text NOT NULL CHECK (btrim(storage_object_version) <> ''),
  preferred_payload_snapshot jsonb NOT NULL,
  payload_digest_sha256 text NOT NULL CHECK (payload_digest_sha256 ~ '^[0-9a-f]{64}$'),
  payload_encoding_version text NOT NULL DEFAULT 'jsonb_text_v1',
  decision text NOT NULL CHECK (decision IN ('selected_preferred')),
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  predecessor_publication_id uuid REFERENCES public.document_extraction_publications(id) ON DELETE RESTRICT,
  request_id text NOT NULL CHECK (btrim(request_id) <> ''),
  request_digest_sha256 text NOT NULL CHECK (request_digest_sha256 ~ '^[0-9a-f]{64}$'),
  actor_id uuid,
  CONSTRAINT document_extraction_publications_document_fk
    FOREIGN KEY (document_id, organization_id)
    REFERENCES public.documents(id, organization_id) ON DELETE RESTRICT,
  CONSTRAINT document_extraction_publications_extraction_fk
    FOREIGN KEY (document_id, preferred_extraction_id)
    REFERENCES public.document_extractions(document_id, id) ON DELETE RESTRICT,
  CONSTRAINT document_extraction_publications_candidate_fk
    FOREIGN KEY (document_id, extraction_id)
    REFERENCES public.document_extractions(document_id, id) ON DELETE RESTRICT,
  CONSTRAINT document_extraction_publications_source_fk
    FOREIGN KEY (organization_id, source_artifact_id)
    REFERENCES public.extraction_source_artifacts(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT document_extraction_publications_document_version_unique
    UNIQUE (document_id, authority_version),
  CONSTRAINT document_extraction_publications_request_unique
    UNIQUE (document_id, request_id)
);
ALTER TABLE public.document_extraction_publications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.document_extraction_publications FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.document_extraction_publications TO service_role;

CREATE FUNCTION extraction_authority_private.reject_publication_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'extraction publication history is immutable' USING ERRCODE = '42501';
END;
$$;
CREATE TRIGGER document_extraction_publications_immutable
BEFORE UPDATE OR DELETE ON public.document_extraction_publications
FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.reject_publication_mutation();
CREATE TRIGGER document_extraction_publications_processing_fence
BEFORE INSERT ON public.document_extraction_publications
FOR EACH ROW EXECUTE FUNCTION public.document_processing_write_fence();
CREATE CONSTRAINT TRIGGER document_extraction_publications_processing_fence_commit
AFTER INSERT ON public.document_extraction_publications
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.document_processing_write_fence();

ALTER TABLE public.document_extraction_authority
  ADD COLUMN current_publication_id uuid REFERENCES public.document_extraction_publications(id)
    DEFERRABLE INITIALLY DEFERRED;

-- Failed source verification retains extraction output for inspection only.
-- No authority pointer or normalized fact references this table.
CREATE TABLE public.document_extraction_diagnostic_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  document_id uuid NOT NULL,
  request_id text NOT NULL CHECK (btrim(request_id) <> ''),
  payload_snapshot jsonb NOT NULL,
  payload_digest_sha256 text NOT NULL CHECK (payload_digest_sha256 ~ '^[0-9a-f]{64}$'),
  withholding_reason text NOT NULL CHECK (btrim(withholding_reason) <> ''),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT document_extraction_diagnostic_document_fk
    FOREIGN KEY (document_id, organization_id)
    REFERENCES public.documents(id, organization_id) ON DELETE RESTRICT,
  CONSTRAINT document_extraction_diagnostic_request_unique UNIQUE(document_id, request_id)
);
ALTER TABLE public.document_extraction_diagnostic_candidates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.document_extraction_diagnostic_candidates FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.document_extraction_diagnostic_candidates TO service_role;
CREATE TRIGGER document_extraction_diagnostic_immutable
BEFORE UPDATE OR DELETE ON public.document_extraction_diagnostic_candidates
FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.reject_publication_mutation();
CREATE TRIGGER document_extraction_diagnostic_processing_fence
BEFORE INSERT ON public.document_extraction_diagnostic_candidates
FOR EACH ROW EXECUTE FUNCTION public.document_processing_write_fence();
CREATE CONSTRAINT TRIGGER document_extraction_diagnostic_processing_fence_commit
AFTER INSERT ON public.document_extraction_diagnostic_candidates
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.document_processing_write_fence();

CREATE FUNCTION public.preserve_unbound_extraction_candidate(
  p_organization_id uuid, p_document_id uuid, p_request_id text,
  p_payload jsonb, p_reason text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_existing public.document_extraction_diagnostic_candidates%ROWTYPE;
  v_digest text;
  v_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR btrim(p_request_id) = '' OR p_payload IS NULL
     OR p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'invalid diagnostic candidate' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.documents d WHERE d.id = p_document_id
    AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'source document outside organization' USING ERRCODE = '42501';
  END IF;
  v_digest := encode(extensions.digest(convert_to(p_payload::text, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_existing FROM public.document_extraction_diagnostic_candidates d
    WHERE d.document_id = p_document_id AND d.request_id = p_request_id;
  IF FOUND THEN
    IF v_existing.organization_id IS DISTINCT FROM p_organization_id
       OR v_existing.payload_digest_sha256 IS DISTINCT FROM v_digest
       OR v_existing.withholding_reason IS DISTINCT FROM p_reason THEN
      RAISE EXCEPTION 'diagnostic request identity changed' USING ERRCODE = '55000';
    END IF;
    RETURN v_existing.id;
  END IF;
  INSERT INTO public.document_extraction_diagnostic_candidates(
    organization_id, document_id, request_id, payload_snapshot,
    payload_digest_sha256, withholding_reason
  ) VALUES (p_organization_id, p_document_id, p_request_id, p_payload,
    v_digest, p_reason) RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.preserve_unbound_extraction_candidate(uuid,uuid,text,jsonb,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.preserve_unbound_extraction_candidate(uuid,uuid,text,jsonb,text)
  TO service_role;

-- Old service-role endpoints bypass source proof and must be retired before the
-- new guarded endpoint is exposed. The wrapper calls the old function inside
-- its own transaction, so a later ledger failure rolls the blob/pointer back.
REVOKE EXECUTE ON FUNCTION public.publish_blob_extraction_reservation(uuid,bigint,uuid[],uuid)
  FROM service_role;
REVOKE EXECUTE ON FUNCTION public.backfill_blob_extraction_authority(uuid,uuid,uuid[],uuid)
  FROM service_role;

CREATE FUNCTION public.publish_verified_blob_extraction_reservation(
  p_reservation_id uuid,
  p_expected_version bigint,
  p_candidate_ids uuid[],
  p_preferred_extraction_id uuid,
  p_source_artifact_id uuid,
  p_source_sha256 text,
  p_storage_object_version text,
  p_request_id text,
  p_reason text
) RETURNS TABLE (
  extraction_id uuid,
  preferred_extraction_id uuid,
  authority_version bigint,
  created_at timestamptz,
  publication_id uuid,
  source_artifact_id uuid,
  replayed boolean,
  preferred_payload_snapshot jsonb,
  extraction_payload_snapshot jsonb
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_reservation extraction_authority_private.reservations%ROWTYPE;
  v_prior public.document_extraction_publications%ROWTYPE;
  v_source public.extraction_source_artifacts%ROWTYPE;
  v_preferred public.document_extractions%ROWTYPE;
  v_publication public.document_extraction_publications%ROWTYPE;
  v_published record;
  v_digest text;
  v_payload_digest text;
  v_source_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR btrim(p_request_id) = '' OR length(p_request_id) > 200
     OR p_reason IS NULL OR btrim(p_reason) = '' OR length(p_reason) > 200 THEN
    RAISE EXCEPTION 'invalid publication request identity' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_reservation FROM extraction_authority_private.reservations r
    WHERE r.id = p_reservation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown blob publication reservation' USING ERRCODE = '22023';
  END IF;
  -- The digest is computed by PostgreSQL from the staged request, never
  -- accepted as an application assertion.
  v_digest := encode(extensions.digest(convert_to(jsonb_build_object(
    'document_id', v_reservation.document_id,
    'organization_id', v_reservation.organization_id,
    'operation', v_reservation.operation,
    'target_id', CASE WHEN v_reservation.operation = 'update' THEN v_reservation.candidate_id ELSE NULL END,
    'candidate_data', v_reservation.proposed_data,
    'source_artifact_id', p_source_artifact_id,
    'source_sha256', p_source_sha256,
    'storage_object_version', p_storage_object_version,
    'reason', p_reason
  )::text, 'UTF8'), 'sha256'), 'hex');

  PERFORM 1 FROM public.documents d
    WHERE d.id = v_reservation.document_id
      AND d.organization_id = v_reservation.organization_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'source document outside organization' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_prior FROM public.document_extraction_publications p
    WHERE p.document_id = v_reservation.document_id AND p.request_id = p_request_id;
  IF FOUND THEN
    IF v_prior.request_digest_sha256 IS DISTINCT FROM v_digest THEN
      RAISE EXCEPTION 'publication request identity changed' USING ERRCODE = '55000';
    END IF;
    DELETE FROM extraction_authority_private.reservations r WHERE r.id = p_reservation_id;
    created_at := v_prior.extraction_created_at;
    extraction_id := v_prior.extraction_id;
    preferred_extraction_id := v_prior.preferred_extraction_id;
    authority_version := v_prior.authority_version;
    publication_id := v_prior.id;
    source_artifact_id := v_prior.source_artifact_id;
    replayed := true;
    preferred_payload_snapshot := v_prior.preferred_payload_snapshot;
    extraction_payload_snapshot := v_prior.extraction_payload_snapshot;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_reservation.operation = 'insert' AND (
    p_source_artifact_id IS NULL OR p_source_sha256 IS NULL
    OR p_storage_object_version IS NULL) THEN
    RAISE EXCEPTION 'new extraction requires verified source binding' USING ERRCODE = '55000';
  END IF;

  IF p_source_artifact_id IS NOT NULL THEN
    SELECT * INTO v_source FROM public.extraction_source_artifacts a
      WHERE a.id = p_source_artifact_id
        AND a.organization_id = v_reservation.organization_id
        AND a.source_document_id = v_reservation.document_id
        AND a.source_sha256 = p_source_sha256
        AND a.storage_object_version = p_storage_object_version
        AND a.storage_bucket IS NOT NULL AND a.storage_path IS NOT NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'verified source artifact does not match document and bytes'
        USING ERRCODE = '55000';
    END IF;
  ELSIF p_source_sha256 IS NOT NULL OR p_storage_object_version IS NOT NULL THEN
    RAISE EXCEPTION 'incomplete source binding' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO v_prior FROM public.document_extraction_publications p
    JOIN public.document_extraction_authority a ON a.current_publication_id = p.id
    WHERE a.document_id = v_reservation.document_id;
  IF p_expected_version > 0 AND v_prior.id IS NULL THEN
    RAISE EXCEPTION 'legacy authority has no verified publication history'
      USING ERRCODE = '55000';
  END IF;

  -- For an update, the same selected extraction may inherit a previously
  -- verified immutable source. New candidates must bring freshly verified
  -- bytes from trusted server processing.
  v_source_id := p_source_artifact_id;
  IF v_source_id IS NULL AND v_reservation.operation = 'update'
     AND v_prior.preferred_extraction_id = p_preferred_extraction_id THEN
    v_source_id := v_prior.source_artifact_id;
  END IF;
  IF v_source_id IS NULL THEN
    RAISE EXCEPTION 'preferred extraction has no verified source binding'
      USING ERRCODE = '55000';
  END IF;

  SELECT * INTO v_published FROM public.publish_blob_extraction_reservation(
    p_reservation_id, p_expected_version, p_candidate_ids, p_preferred_extraction_id
  );
  SELECT * INTO v_preferred FROM public.document_extractions e
    WHERE e.id = v_published.preferred_extraction_id
      AND e.document_id = v_reservation.document_id;
  IF NOT FOUND OR v_preferred.data IS NULL THEN
    RAISE EXCEPTION 'preferred extraction snapshot unavailable' USING ERRCODE = '55000';
  END IF;
  IF v_reservation.operation = 'insert'
     AND v_published.preferred_extraction_id <> v_reservation.candidate_id THEN
    -- A fallback may only inherit an exact previously verified snapshot.
    IF v_prior.preferred_extraction_id IS DISTINCT FROM v_published.preferred_extraction_id
       OR v_preferred.data IS DISTINCT FROM v_prior.preferred_payload_snapshot THEN
      RAISE EXCEPTION 'fallback preferred extraction is not source verified'
        USING ERRCODE = '55000';
    END IF;
    v_source_id := v_prior.source_artifact_id;
  END IF;
  SELECT * INTO v_source FROM public.extraction_source_artifacts a
    WHERE a.id = v_source_id AND a.organization_id = v_reservation.organization_id
      AND a.source_document_id = v_reservation.document_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'publication source artifact unavailable' USING ERRCODE = '55000';
  END IF;
  v_payload_digest := encode(extensions.digest(convert_to(v_preferred.data::text, 'UTF8'), 'sha256'), 'hex');
  INSERT INTO public.document_extraction_publications (
    organization_id, document_id, authority_version, extraction_id,
    extraction_payload_snapshot, extraction_created_at, preferred_extraction_id,
    source_artifact_id, source_sha256, storage_object_version,
    preferred_payload_snapshot, payload_digest_sha256, decision, reason,
    predecessor_publication_id, request_id, request_digest_sha256
  ) VALUES (
    v_reservation.organization_id, v_reservation.document_id,
    v_published.authority_version, v_published.extraction_id,
    v_reservation.proposed_data, v_published.created_at, v_published.preferred_extraction_id,
    v_source.id, v_source.source_sha256, v_source.storage_object_version,
    v_preferred.data, v_payload_digest, 'selected_preferred', p_reason,
    v_prior.id, p_request_id, v_digest
  ) RETURNING * INTO v_publication;
  UPDATE public.document_extraction_authority a
    SET current_publication_id = v_publication.id
    WHERE a.document_id = v_reservation.document_id
      AND a.authority_version = v_publication.authority_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'publication pointer update failed' USING ERRCODE = '55000';
  END IF;
  extraction_id := v_published.extraction_id;
  preferred_extraction_id := v_published.preferred_extraction_id;
  authority_version := v_published.authority_version;
  created_at := v_published.created_at;
  publication_id := v_publication.id;
  source_artifact_id := v_publication.source_artifact_id;
  replayed := false;
  preferred_payload_snapshot := v_publication.preferred_payload_snapshot;
  extraction_payload_snapshot := v_publication.extraction_payload_snapshot;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.publish_verified_blob_extraction_reservation(
  uuid,bigint,uuid[],uuid,uuid,text,text,text,text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_verified_blob_extraction_reservation(
  uuid,bigint,uuid[],uuid,uuid,text,text,text,text
) TO service_role;

-- Update retries cannot reserve against their old base JSON after the first
-- update committed. Resolve an exact request before taking the CAS path.
CREATE FUNCTION public.read_verified_blob_publication_replay(
  p_organization_id uuid, p_document_id uuid, p_operation text,
  p_target_extraction_id uuid, p_candidate_data jsonb,
  p_source_artifact_id uuid, p_source_sha256 text,
  p_storage_object_version text, p_request_id text, p_reason text
) RETURNS TABLE (
  extraction_id uuid, preferred_extraction_id uuid, authority_version bigint,
  created_at timestamptz, publication_id uuid, source_artifact_id uuid,
  preferred_payload_snapshot jsonb, extraction_payload_snapshot jsonb
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_prior public.document_extraction_publications%ROWTYPE;
  v_digest text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_operation NOT IN ('insert','update') OR p_candidate_data IS NULL
     OR nullif(p_request_id,'') IS NULL OR nullif(p_reason,'') IS NULL THEN
    RAISE EXCEPTION 'invalid publication replay request' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.documents d WHERE d.id = p_document_id
    AND d.organization_id = p_organization_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'source document outside organization' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_prior FROM public.document_extraction_publications p
    WHERE p.document_id = p_document_id AND p.request_id = p_request_id;
  IF NOT FOUND THEN RETURN; END IF;
  v_digest := encode(extensions.digest(convert_to(jsonb_build_object(
    'document_id', p_document_id,
    'organization_id', p_organization_id,
    'operation', p_operation,
    'target_id', CASE WHEN p_operation = 'update' THEN p_target_extraction_id ELSE NULL END,
    'candidate_data', p_candidate_data,
    'source_artifact_id', p_source_artifact_id,
    'source_sha256', p_source_sha256,
    'storage_object_version', p_storage_object_version,
    'reason', p_reason
  )::text, 'UTF8'), 'sha256'), 'hex');
  IF v_prior.request_digest_sha256 IS DISTINCT FROM v_digest THEN
    RAISE EXCEPTION 'publication request identity changed' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.document_extraction_authority a
    WHERE a.document_id = p_document_id AND a.organization_id = p_organization_id
      AND a.current_publication_id = v_prior.id) THEN
    RAISE EXCEPTION 'publication replay is no longer current' USING ERRCODE = '55000';
  END IF;
  RETURN QUERY SELECT v_prior.extraction_id, v_prior.preferred_extraction_id,
    v_prior.authority_version, v_prior.extraction_created_at, v_prior.id,
    v_prior.source_artifact_id, v_prior.preferred_payload_snapshot,
    v_prior.extraction_payload_snapshot;
END;
$$;
REVOKE ALL ON FUNCTION public.read_verified_blob_publication_replay(
  uuid,uuid,text,uuid,jsonb,uuid,text,text,text,text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_verified_blob_publication_replay(
  uuid,uuid,text,uuid,jsonb,uuid,text,text,text,text
) TO service_role;

RESET lock_timeout;
