-- Gate 3 LEG-2 / LEG-3: verified legacy assessment (resumable, any mode) and a
-- verified bootstrap of A1/A2 authority (authoritative mode only).
--
-- Shadow mode (20261116125000) leaves every document, legacy or newly
-- processed, with blobs but no A1 authority. Activation therefore needs one
-- initialization path for all of them. This migration adds:
--
--   LEG-3  record_legacy_backfill_assessment / record_legacy_backfill_failure
--          An append-only, database-held work ledger. Each assessment
--          re-checks the document's complete ordered blob set, the preferred
--          blob's verified source binding, and the current storage bytes
--          against that binding, and records A2 diagnostics for the preferred
--          blob. It never writes blobs, facts or authority, in any mode.
--          Failures are recorded, never skipped: the runner re-assesses any
--          document without a terminal assessment in its run.
--
--   LEG-2  bootstrap_legacy_extraction_authority
--          Authoritative mode only. For a document whose latest assessment is
--          evidence_complete and still current (same blob set, same preferred
--          payload, and stored bytes re-hashed by the runner immediately before
--          the call equal to the bound source artifact), run the existing verified A1
--          update publication on the preferred blob and the existing A2
--          promotion in one transaction. The generation must be complete or
--          everything rolls back, so legacy facts are replaced only by a
--          complete verified set, atomically. No other outcome initializes.
--
-- A blob's source is proven only by a binding recorded when it was written:
-- the shadow writer's ledger (extraction_id -> verified source_artifact_id).
-- Pre-Gate-3 blobs have no such binding: they are 'source_unbound' and need
-- reprocessing, which is an owner decision this migration does not make.
SET lock_timeout = '10s';

-- One complete generation per source and authority version is an authority
-- invariant. Shadow diagnostics carry no authority (version 0, no publication)
-- and the same blob may be evaluated more than once (shadow write, then each
-- assessment), so the invariant is narrowed to authoritative owners only.
DROP INDEX public.source_output_generation_complete_source_key;
CREATE UNIQUE INDEX source_output_generation_complete_source_key
  ON public.source_output_generations(
    organization_id, document_id, owner, source_family, source_identity, authority_version
  ) WHERE status = 'complete' AND authority_version IS NOT NULL
    AND owner <> 'normalization_shadow';

ALTER TABLE public.document_extraction_shadow_writes
  DROP CONSTRAINT document_extraction_shadow_writes_operation_check;
ALTER TABLE public.document_extraction_shadow_writes
  ADD CONSTRAINT document_extraction_shadow_writes_operation_check
  CHECK (operation IN ('insert', 'update', 'assess'));

CREATE TABLE public.document_extraction_backfill_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id text NOT NULL CHECK (length(run_id) BETWEEN 1 AND 128),
  organization_id uuid NOT NULL,
  document_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN (
    'evidence_complete', 'evidence_incomplete', 'source_unbound', 'source_changed',
    'no_extraction', 'already_initialized', 'failed')),
  candidate_ids uuid[] NOT NULL DEFAULT '{}',
  preferred_extraction_id uuid,
  preferred_data_digest_sha256 text CHECK (preferred_data_digest_sha256 ~ '^[0-9a-f]{64}$'),
  source_artifact_id uuid REFERENCES public.extraction_source_artifacts(id),
  current_sha256 text CHECK (current_sha256 ~ '^[0-9a-f]{64}$'),
  current_storage_version text,
  shadow_generation_id uuid REFERENCES public.source_output_generations(id),
  reason text CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT document_extraction_backfill_assessments_document_fk
    FOREIGN KEY (document_id, organization_id)
    REFERENCES public.documents(id, organization_id) ON DELETE CASCADE
);
CREATE INDEX document_extraction_backfill_assessments_document_idx
  ON public.document_extraction_backfill_assessments(document_id, created_at DESC);
CREATE INDEX document_extraction_backfill_assessments_run_idx
  ON public.document_extraction_backfill_assessments(run_id, document_id);
ALTER TABLE public.document_extraction_backfill_assessments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.document_extraction_backfill_assessments FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.document_extraction_backfill_assessments TO service_role;
CREATE TRIGGER document_extraction_backfill_assessments_immutable
  BEFORE UPDATE OR DELETE ON public.document_extraction_backfill_assessments
  FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.reject_shadow_write_mutation();
-- Assessments are processing work: the Processing Hold applies to them too.
CREATE TRIGGER document_extraction_backfill_assessments_processing_fence
  BEFORE INSERT ON public.document_extraction_backfill_assessments
  FOR EACH ROW EXECUTE FUNCTION public.document_processing_write_fence();
CREATE CONSTRAINT TRIGGER document_extraction_backfill_assessments_processing_fence_commit
  AFTER INSERT ON public.document_extraction_backfill_assessments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.document_processing_write_fence();

-- The verified source a blob was written from, if one was recorded.
CREATE FUNCTION extraction_authority_private.bound_source_artifact(p_document_id uuid, p_extraction_id uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.source_artifact_id FROM public.document_extraction_shadow_writes s
  WHERE s.document_id = p_document_id AND s.extraction_id = p_extraction_id
    AND s.operation = 'insert' AND s.source_artifact_id IS NOT NULL
  ORDER BY s.created_at LIMIT 1
$$;
-- The complete blob set in the database's authority order.
CREATE FUNCTION extraction_authority_private.ordered_blob_ids(p_document_id uuid)
RETURNS uuid[] LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC), '{}')
  FROM public.document_extractions e
  WHERE e.document_id = p_document_id AND e.field_key IS NULL
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.bound_source_artifact(uuid,uuid),
  extraction_authority_private.ordered_blob_ids(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- LEG-3: verified assessment
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.record_legacy_backfill_assessment(
  p_organization_id uuid, p_document_id uuid, p_run_id text,
  p_candidate_ids uuid[], p_preferred_extraction_id uuid,
  p_current_sha256 text, p_current_storage_version text, p_candidates jsonb
) RETURNS TABLE(assessment_id uuid, outcome text, shadow_generation_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_ids uuid[];
  v_preferred public.document_extractions%ROWTYPE;
  v_artifact public.extraction_source_artifacts%ROWTYPE;
  v_artifact_id uuid;
  v_outcome text;
  v_reason text;
  v_generation uuid;
  v_status text;
  v_expected integer;
  v_eligible integer;
  v_digest text;
  v_candidates_digest text;
  v_state text;
  v_message text;
  v_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL OR p_document_id IS NULL OR p_candidate_ids IS NULL
     OR length(coalesce(p_run_id, '')) NOT BETWEEN 1 AND 128
     OR jsonb_typeof(p_candidates) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_candidates) > 900
     OR (p_current_sha256 IS NOT NULL AND p_current_sha256 !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'invalid legacy backfill assessment' USING ERRCODE = '22023';
  END IF;
  IF extraction_authority_private.current_authority_mode() IS NULL THEN
    RAISE EXCEPTION 'canonical extraction authority mode is unset' USING ERRCODE = '55000';
  END IF;
  PERFORM 1 FROM public.documents d WHERE d.id = p_document_id
    AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501'; END IF;

  v_ids := extraction_authority_private.ordered_blob_ids(p_document_id);
  IF v_ids IS DISTINCT FROM p_candidate_ids THEN
    RAISE EXCEPTION 'blob candidate set changed' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM public.document_extraction_authority a WHERE a.document_id = p_document_id) THEN
    v_outcome := 'already_initialized';
  ELSIF cardinality(v_ids) = 0 THEN
    IF p_preferred_extraction_id IS NOT NULL THEN
      RAISE EXCEPTION 'preferred extraction outside candidate set' USING ERRCODE = '55000';
    END IF;
    v_outcome := 'no_extraction';
  ELSE
    IF p_preferred_extraction_id IS NULL OR NOT (p_preferred_extraction_id = ANY (v_ids)) THEN
      RAISE EXCEPTION 'preferred extraction outside candidate set' USING ERRCODE = '55000';
    END IF;
    SELECT * INTO v_preferred FROM public.document_extractions e WHERE e.id = p_preferred_extraction_id;
    IF v_preferred.data IS NULL OR jsonb_typeof(v_preferred.data) <> 'object' THEN
      RAISE EXCEPTION 'preferred extraction has no payload' USING ERRCODE = '55000';
    END IF;
    v_artifact_id := extraction_authority_private.bound_source_artifact(p_document_id, p_preferred_extraction_id);
    IF v_artifact_id IS NOT NULL THEN
      SELECT * INTO v_artifact FROM public.extraction_source_artifacts a
        WHERE a.id = v_artifact_id AND a.organization_id = p_organization_id
          AND a.source_document_id = p_document_id;
      IF NOT FOUND THEN v_artifact_id := NULL; END IF;
    END IF;
    IF v_artifact_id IS NULL THEN
      v_outcome := 'source_unbound';
      v_reason := 'preferred blob has no verified source binding; reprocessing required';
    ELSIF p_current_sha256 IS DISTINCT FROM v_artifact.source_sha256
       OR p_current_storage_version IS DISTINCT FROM v_artifact.storage_object_version THEN
      v_outcome := 'source_changed';
      v_reason := 'current storage bytes or version differ from the bound source artifact';
    END IF;

    -- Diagnostics for the preferred blob, with the same evaluation as promotion.
    v_digest := encode(sha256(convert_to(jsonb_build_array('assess', p_document_id, p_run_id,
      p_candidate_ids, p_preferred_extraction_id, v_preferred.data, p_candidates, clock_timestamp())::text, 'UTF8')), 'hex');
    v_candidates_digest := encode(sha256(convert_to(p_candidates::text, 'UTF8')), 'hex');
    BEGIN
      v_expected := extraction_authority_private.a2_check_inventory(v_preferred.data, p_candidates);
      INSERT INTO public.source_output_generations(
        organization_id, document_id, source_family, source_identity, source_extraction_id,
        authority_version, owner, status, output_digest_sha256, request_key, request_payload,
        publication_id, candidate_count, eligible_count, candidate_digest_sha256)
      VALUES (p_organization_id, p_document_id, 'blob_extraction', p_preferred_extraction_id::text,
        p_preferred_extraction_id, 0, 'normalization_shadow', 'pending_evidence_review',
        v_candidates_digest, 'assess:' || v_digest, p_candidates, NULL, v_expected, 0, v_candidates_digest)
      RETURNING id INTO v_generation;
      INSERT INTO public.document_extraction_shadow_writes(organization_id, document_id, request_id,
        request_digest_sha256, operation, extraction_id, source_artifact_id, data, replace_facts,
        facts_replaced, generation_id)
      VALUES (p_organization_id, p_document_id, p_run_id, v_digest, 'assess', p_preferred_extraction_id,
        v_artifact_id, v_preferred.data, false, 0, v_generation);
      v_eligible := extraction_authority_private.a2_record_candidates(
        v_generation, v_preferred.data, p_document_id, v_artifact_id, p_candidates);
      v_status := CASE WHEN v_expected > 0 AND v_eligible = v_expected THEN 'complete'
        WHEN v_eligible > 0 THEN 'evidence_qualified_partial'
        ELSE 'pending_evidence_review' END;
      UPDATE public.source_output_generations g SET status = v_status, eligible_count = v_eligible
        WHERE g.id = v_generation;
    EXCEPTION WHEN others THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
      v_generation := NULL;
      v_status := 'failed';
      v_reason := coalesce(v_reason || '; ', '') || 'diagnostics failed: ' || left(v_state || ' ' || v_message, 400);
    END;
    -- A diagnostics failure is retryable, never a terminal evidence verdict.
    IF v_outcome IS NULL THEN
      v_outcome := CASE WHEN v_status = 'complete' THEN 'evidence_complete'
        WHEN v_status = 'failed' THEN 'failed' ELSE 'evidence_incomplete' END;
    END IF;
  END IF;

  INSERT INTO public.document_extraction_backfill_assessments(run_id, organization_id, document_id,
    outcome, candidate_ids, preferred_extraction_id, preferred_data_digest_sha256, source_artifact_id,
    current_sha256, current_storage_version, shadow_generation_id, reason)
  VALUES (p_run_id, p_organization_id, p_document_id, v_outcome, v_ids, p_preferred_extraction_id,
    CASE WHEN v_preferred.data IS NOT NULL
      THEN encode(sha256(convert_to(v_preferred.data::text, 'UTF8')), 'hex') END,
    v_artifact_id, p_current_sha256, p_current_storage_version, v_generation, left(v_reason, 500))
  RETURNING id INTO v_id;
  RETURN QUERY SELECT v_id, v_outcome, v_generation;
END;
$$;
REVOKE ALL ON FUNCTION public.record_legacy_backfill_assessment(uuid,uuid,text,uuid[],uuid,text,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_legacy_backfill_assessment(uuid,uuid,text,uuid[],uuid,text,text,jsonb)
  TO service_role;

-- A failed attempt is durable and reviewable, and does not count as done.
CREATE FUNCTION public.record_legacy_backfill_failure(
  p_organization_id uuid, p_document_id uuid, p_run_id text, p_reason text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF length(coalesce(p_run_id, '')) NOT BETWEEN 1 AND 128 OR length(coalesce(p_reason, '')) = 0 THEN
    RAISE EXCEPTION 'invalid legacy backfill failure' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.documents d WHERE d.id = p_document_id AND d.organization_id = p_organization_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501'; END IF;
  INSERT INTO public.document_extraction_backfill_assessments(run_id, organization_id, document_id, outcome, reason)
  VALUES (p_run_id, p_organization_id, p_document_id, 'failed', left(p_reason, 500))
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.record_legacy_backfill_failure(uuid,uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_legacy_backfill_failure(uuid,uuid,text,text) TO service_role;

-- The run's remaining work, in stable document order: documents of the
-- organization with no terminal (non-failed) assessment in this run.
CREATE FUNCTION public.list_legacy_backfill_pending(
  p_organization_id uuid, p_run_id text, p_after_document_id uuid, p_limit integer
) RETURNS TABLE(document_id uuid, failed_attempts integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500 OR length(coalesce(p_run_id, '')) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'invalid legacy backfill page' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT d.id, (SELECT count(*)::integer FROM public.document_extraction_backfill_assessments f
      WHERE f.run_id = p_run_id AND f.document_id = d.id AND f.outcome = 'failed')
  FROM public.documents d
  WHERE d.organization_id = p_organization_id
    AND (p_after_document_id IS NULL OR d.id > p_after_document_id)
    AND NOT EXISTS (SELECT 1 FROM public.document_extraction_backfill_assessments a
      WHERE a.run_id = p_run_id AND a.document_id = d.id AND a.outcome <> 'failed')
  ORDER BY d.id
  LIMIT p_limit;
END;
$$;
REVOKE ALL ON FUNCTION public.list_legacy_backfill_pending(uuid,text,uuid,integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_legacy_backfill_pending(uuid,text,uuid,integer) TO service_role;

-- ---------------------------------------------------------------------------
-- LEG-2: verified bootstrap (authoritative mode only)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.bootstrap_legacy_extraction_authority(
  p_organization_id uuid, p_document_id uuid, p_assessment_id uuid, p_request_id text,
  p_current_sha256 text, p_current_storage_version text
) RETURNS TABLE(publication_id uuid, generation_id uuid, authority_version bigint, replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_assessment public.document_extraction_backfill_assessments%ROWTYPE;
  v_latest uuid;
  v_artifact public.extraction_source_artifacts%ROWTYPE;
  v_data jsonb;
  v_candidates jsonb;
  v_reservation record;
  v_published record;
  v_promoted record;
  v_existing public.document_extraction_publications%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF length(coalesce(p_request_id, '')) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'invalid bootstrap request' USING ERRCODE = '22023';
  END IF;
  PERFORM extraction_authority_private.require_authoritative_mode();
  PERFORM 1 FROM public.documents d WHERE d.id = p_document_id
    AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501'; END IF;

  -- Exact retry of a committed bootstrap returns it.
  SELECT * INTO v_existing FROM public.document_extraction_publications p
    WHERE p.document_id = p_document_id AND p.request_id = 'legacy-bootstrap:' || p_request_id;
  IF FOUND THEN
    RETURN QUERY SELECT v_existing.id,
      (SELECT g.id FROM public.source_output_generations g WHERE g.publication_id = v_existing.id
         AND g.owner = 'normalization' AND g.status = 'complete'),
      v_existing.authority_version, true;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.document_extraction_authority a WHERE a.document_id = p_document_id) THEN
    RAISE EXCEPTION 'document already has canonical extraction authority' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO v_assessment FROM public.document_extraction_backfill_assessments a
    WHERE a.id = p_assessment_id AND a.document_id = p_document_id
      AND a.organization_id = p_organization_id;
  SELECT a.id INTO v_latest FROM public.document_extraction_backfill_assessments a
    WHERE a.document_id = p_document_id ORDER BY a.created_at DESC, a.id DESC LIMIT 1;
  IF v_assessment.id IS NULL OR v_latest IS DISTINCT FROM v_assessment.id
     OR v_assessment.outcome <> 'evidence_complete'
     OR v_assessment.created_at < clock_timestamp() - interval '1 hour' THEN
    RAISE EXCEPTION 'bootstrap requires the latest, recent evidence_complete assessment'
      USING ERRCODE = '55000';
  END IF;
  IF extraction_authority_private.ordered_blob_ids(p_document_id) IS DISTINCT FROM v_assessment.candidate_ids THEN
    RAISE EXCEPTION 'blob candidate set changed since assessment' USING ERRCODE = '55000';
  END IF;
  SELECT e.data INTO v_data FROM public.document_extractions e WHERE e.id = v_assessment.preferred_extraction_id;
  IF v_data IS NULL OR encode(sha256(convert_to(v_data::text, 'UTF8')), 'hex')
       IS DISTINCT FROM v_assessment.preferred_data_digest_sha256 THEN
    RAISE EXCEPTION 'preferred blob changed since assessment' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO v_artifact FROM public.extraction_source_artifacts a
    WHERE a.id = v_assessment.source_artifact_id AND a.organization_id = p_organization_id
      AND a.source_document_id = p_document_id;
  IF NOT FOUND OR extraction_authority_private.bound_source_artifact(
       p_document_id, v_assessment.preferred_extraction_id) IS DISTINCT FROM v_artifact.id THEN
    RAISE EXCEPTION 'preferred blob source binding unavailable' USING ERRCODE = '55000';
  END IF;
  -- The runner re-reads and re-hashes the stored bytes immediately before this
  -- call (version before and after the download). They must still be exactly
  -- the bytes the blob was written from.
  IF p_current_sha256 IS NULL OR p_current_storage_version IS NULL
     OR p_current_sha256 IS DISTINCT FROM v_artifact.source_sha256
     OR p_current_storage_version IS DISTINCT FROM v_artifact.storage_object_version THEN
    RAISE EXCEPTION 'current source bytes differ from the bound source artifact' USING ERRCODE = '55000';
  END IF;
  SELECT g.request_payload INTO v_candidates FROM public.source_output_generations g
    WHERE g.id = v_assessment.shadow_generation_id AND g.owner = 'normalization_shadow'
      AND g.status = 'complete';
  IF v_candidates IS NULL THEN
    RAISE EXCEPTION 'assessment has no complete diagnostic generation' USING ERRCODE = '55000';
  END IF;

  -- The existing verified A1 path: initial authority row, an update
  -- publication of the unchanged preferred blob bound to its verified source,
  -- then the existing A2 promotion. Any failure rolls all of it back.
  INSERT INTO public.document_extraction_authority(document_id, organization_id)
    VALUES (p_document_id, p_organization_id);
  SELECT * INTO v_reservation FROM public.reserve_blob_extraction_publication(
    p_document_id, p_organization_id, 'update', v_data, v_assessment.preferred_extraction_id, v_data);
  SELECT * INTO v_published FROM public.publish_verified_blob_extraction_reservation(
    v_reservation.reservation_id, v_reservation.authority_version, v_assessment.candidate_ids,
    v_assessment.preferred_extraction_id, v_artifact.id, v_artifact.source_sha256,
    v_artifact.storage_object_version, 'legacy-bootstrap:' || p_request_id, 'legacy_bootstrap');
  SELECT * INTO v_promoted FROM public.promote_evidence_qualified_normalization(
    p_organization_id, p_document_id, v_published.publication_id,
    'legacy-bootstrap:' || encode(sha256(convert_to(p_request_id, 'UTF8')), 'hex'), v_candidates);
  IF v_promoted.generation_status IS DISTINCT FROM 'complete' THEN
    RAISE EXCEPTION 'legacy bootstrap requires an evidence-complete generation (got %)',
      v_promoted.generation_status USING ERRCODE = '55000';
  END IF;
  RETURN QUERY SELECT v_published.publication_id, v_promoted.generation_id,
    v_published.authority_version, false;
END;
$$;
REVOKE ALL ON FUNCTION public.bootstrap_legacy_extraction_authority(uuid,uuid,uuid,text,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.bootstrap_legacy_extraction_authority(uuid,uuid,uuid,text,text,text) TO service_role;

RESET lock_timeout;
