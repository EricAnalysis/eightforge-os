-- Gate 3: rate-row scope integrity (Codex audit BLOCKED_ON_RATE_SCOPE_INTEGRITY
-- of ebd7159). Database-enforced corrections to the contract_rate_rows owner:
--
-- F1  The bound pricing scope record (version 2) carries each consumer row's
--     identity, family and values. Promotion reconciles the candidate list
--     against it exactly: every recorded row is represented once, in order,
--     with equal values; no extra priced candidate; placeholders only for
--     required reconstruction rows the consumer did not use; record identities
--     unique and the family consistent with its rows. An empty inventory never
--     completes.
-- F2  Processing Hold: the immediate and deferred generation fences cover the
--     rate-row owner exactly as they cover normalization.
-- F3  A served cell cites exactly its reconstruction cell's observations (minus
--     ruling-line refs, the documented pricing projection); every value-bearing
--     role in the source row is cited; unverifiable metadata is refused at top
--     level and served only under `diagnostic`, which the reader strips.
-- F4  The reader serves row facts only from a complete generation.
-- F5  The record names the guidance ranges and document type it was built
--     from; promotion refuses, and the reader reports scope_stale for, a record
--     that no longer matches contract_upload_guidance / documents.
-- No table or constraint changes.
SET lock_timeout = '10s';

-- ── F2: Processing Hold fences for the rate-row owner ──────────────────────
DROP TRIGGER a2_publication_processing_fence ON public.source_output_generations;
DROP TRIGGER a2_publication_processing_fence_commit ON public.source_output_generations;
CREATE TRIGGER a2_publication_processing_fence
  BEFORE INSERT OR UPDATE ON public.source_output_generations
  FOR EACH ROW WHEN (NEW.owner IN ('normalization', 'contract_rate_rows') AND NEW.publication_id IS NOT NULL)
  EXECUTE FUNCTION public.document_processing_write_fence();
CREATE CONSTRAINT TRIGGER a2_publication_processing_fence_commit
  AFTER INSERT OR UPDATE ON public.source_output_generations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.owner IN ('normalization', 'contract_rate_rows') AND NEW.publication_id IS NOT NULL)
  EXECUTE FUNCTION public.document_processing_write_fence();

-- ── F5: the record still describes the operator's current scope ────────────
CREATE FUNCTION extraction_authority_private.a2_rate_scope_current(p_record jsonb, p_organization_id uuid, p_document_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(p_record->'guidance_page_ranges', 'null'::jsonb)
           = coalesce((SELECT g.rate_schedule_page_ranges FROM public.contract_upload_guidance g
                       WHERE g.document_id = p_document_id AND g.organization_id = p_organization_id), 'null'::jsonb)
     AND (p_record->>'document_type') IS NOT DISTINCT FROM
           (SELECT d.document_type FROM public.documents d
            WHERE d.id = p_document_id AND d.organization_id = p_organization_id)
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_rate_scope_current(jsonb,uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── F3: exact cell coverage and served-metadata whitelist ──────────────────
ALTER FUNCTION extraction_authority_private.a2_rate_row_reason(jsonb, jsonb, jsonb, uuid, uuid)
  RENAME TO a2_rate_row_reason_core;

CREATE FUNCTION extraction_authority_private.a2_rate_row_reason(
  p_snapshot jsonb, p_path jsonb, p_fact jsonb, p_artifact uuid, p_document uuid
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_path text[];
  v_row jsonb;
  v_ruling text[];
  v_cell jsonb;
  v_src jsonb;
  v_expected jsonb;
  v_role text;
  v_amount text;
BEGIN
  IF p_fact->>'status' IS DISTINCT FROM 'priced' THEN
    RETURN extraction_authority_private.a2_rate_row_reason_core(p_snapshot, p_path, p_fact, p_artifact, p_document);
  END IF;
  -- Only fields the proof establishes may be served; everything else rides
  -- under `diagnostic` (never served).
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_fact) k WHERE k NOT IN ('status','row_id','source_kind','page',
       'description','unit','origin_destination','category','rate','rate_status','rate_text','rate_observation_ids',
       'cells','category_cell','diagnostic'))
     OR p_fact->>'source_kind' IS DISTINCT FROM 'page_priced_schedule'
     OR (p_fact ? 'diagnostic' AND jsonb_typeof(p_fact->'diagnostic') IS DISTINCT FROM 'object') THEN
    RETURN 'rate_row_unverified_metadata';
  END IF;
  IF jsonb_typeof(p_path) IS DISTINCT FROM 'array' OR jsonb_array_length(p_path) <> 8
     OR jsonb_typeof(p_fact->'cells') IS DISTINCT FROM 'array' THEN
    RETURN extraction_authority_private.a2_rate_row_reason_core(p_snapshot, p_path, p_fact, p_artifact, p_document);
  END IF;
  SELECT array_agg(x.value ORDER BY x.n) INTO v_path FROM jsonb_array_elements_text(p_path) WITH ORDINALITY x(value, n);
  v_row := p_snapshot #> v_path;
  IF jsonb_typeof(v_row) IS DISTINCT FROM 'object' OR jsonb_typeof(v_row->'cells') IS DISTINCT FROM 'array' THEN
    RETURN extraction_authority_private.a2_rate_row_reason_core(p_snapshot, p_path, p_fact, p_artifact, p_document);
  END IF;
  -- The pricing projection (pricingAuthoritativePage) removes exactly the
  -- page's ruling-line refs from cells; nothing else.
  SELECT coalesce(array_agg(r.value #>> '{source_ref,observation_id}'), '{}') INTO v_ruling
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_snapshot #> (v_path[1:6] || ARRAY['ruling_line_resolutions'])) = 'array'
      THEN p_snapshot #> (v_path[1:6] || ARRAY['ruling_line_resolutions']) ELSE '[]'::jsonb END) r(value)
    WHERE r.value #>> '{source_ref,observation_id}' IS NOT NULL;
  -- Every value-bearing role the source row has (after projection) is cited.
  FOREACH v_role IN ARRAY ARRAY['description','unit','origin_destination','rate'] LOOP
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_row->'cells') c(value)
               WHERE c.value->>'role' = v_role
                 AND EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(c.value->'source_refs', '[]'::jsonb)) s(value)
                             WHERE NOT coalesce(s.value->>'observation_id' = ANY (v_ruling), false)))
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_fact->'cells') f(value) WHERE f.value->>'role' = v_role) THEN
      RETURN 'rate_row_cell_missing';
    END IF;
  END LOOP;
  -- Each cited cell covers its source cell exactly: every ref identified, all
  -- of them, in order.
  FOR v_cell IN SELECT value FROM jsonb_array_elements(p_fact->'cells') LOOP
    SELECT c.value INTO v_src FROM jsonb_array_elements(v_row->'cells') c(value)
      WHERE c.value->>'role' = v_cell->>'role' LIMIT 1;
    IF v_src IS NULL THEN RETURN 'rate_row_observation_mismatch'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(v_src->'source_refs', '[]'::jsonb)) s(value)
               WHERE nullif(s.value->>'observation_id', '') IS NULL) THEN
      RETURN 'rate_row_observation_incomplete';
    END IF;
    SELECT coalesce(jsonb_agg(s.value->'observation_id' ORDER BY s.n), '[]'::jsonb) INTO v_expected
      FROM jsonb_array_elements(v_src->'source_refs') WITH ORDINALITY s(value, n)
      WHERE NOT (s.value->>'observation_id' = ANY (v_ruling));
    IF v_cell->'observation_ids' IS DISTINCT FROM v_expected THEN RETURN 'rate_row_observation_incomplete'; END IF;
    IF v_cell->>'role' = 'rate' THEN
      v_amount := v_src #>> '{structured_rate,amount_source_ref,observation_id}';
      IF v_amount IS NOT NULL THEN v_expected := jsonb_build_array(v_amount); END IF;
      IF p_fact->'rate_observation_ids' IS DISTINCT FROM v_expected THEN
        RETURN 'rate_row_observation_incomplete';
      END IF;
    END IF;
  END LOOP;
  RETURN extraction_authority_private.a2_rate_row_reason_core(p_snapshot, p_path, p_fact - 'diagnostic', p_artifact, p_document);
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_rate_row_reason(jsonb,jsonb,jsonb,uuid,uuid),
  extraction_authority_private.a2_rate_row_reason_core(jsonb,jsonb,jsonb,uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── F1: exact inventory reconciliation against the version-2 record ────────
CREATE FUNCTION extraction_authority_private.a2_rate_inventory_failure(
  p_snapshot jsonb, p_record jsonb, p_candidates jsonb
) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_rows jsonb;
  v_kinds integer;
  v_expected_family text;
BEGIN
  IF jsonb_typeof(p_record) IS DISTINCT FROM 'object' OR (p_record->>'version') IS DISTINCT FROM '2'
     OR jsonb_typeof(p_record->'rows') IS DISTINCT FROM 'array' OR jsonb_typeof(p_record->'priced_pages') IS DISTINCT FROM 'array' THEN
    RETURN 'scope_record_missing';
  END IF;
  v_rows := p_record->'rows';
  -- Record rows: identified, unique, family consistent with the rows.
  SELECT count(DISTINCT r.value->>'source_kind') INTO v_kinds FROM jsonb_array_elements(v_rows) r(value);
  v_expected_family := CASE WHEN v_kinds = 0 THEN 'none' WHEN v_kinds = 1 THEN (v_rows->0->>'source_kind') ELSE 'mixed' END;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) r(value)
             WHERE jsonb_typeof(r.value) IS DISTINCT FROM 'object'
                OR nullif(r.value->>'row_id', '') IS NULL OR nullif(r.value->>'source_kind', '') IS NULL)
     OR (SELECT count(DISTINCT r.value->>'row_id') FROM jsonb_array_elements(v_rows) r(value)) <> jsonb_array_length(v_rows)
     OR p_record->>'source_family' IS DISTINCT FROM v_expected_family THEN
    RETURN 'scope_record_invalid';
  END IF;
  -- Candidate shape: object facts with a known status, unique paths, unique row ids.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value)
             WHERE jsonb_typeof(c.value->'fact') IS DISTINCT FROM 'object'
                OR jsonb_typeof(c.value->'source_path') IS DISTINCT FROM 'array'
                OR coalesce(c.value #>> '{fact,status}', '') NOT IN ('priced','not_priced','unbound')
                OR nullif(c.value #>> '{fact,row_id}', '') IS NULL)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value) GROUP BY c.value->'source_path' HAVING count(*) > 1)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value) GROUP BY c.value #>> '{fact,row_id}' HAVING count(*) > 1) THEN
    RETURN 'candidate_shape';
  END IF;
  -- Exactly the recorded rows plus placeholders: nothing extra escapes.
  IF jsonb_array_length(p_candidates) <> jsonb_array_length(v_rows)
       + (SELECT count(*) FROM jsonb_array_elements(p_candidates) c(value) WHERE c.value #>> '{fact,status}' = 'not_priced') THEN
    RETURN 'inventory_count_mismatch';
  END IF;
  -- Each recorded row: one candidate of the matching kind at the matching path.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) WITH ORDINALITY r(value, n)
             WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value)
               WHERE c.value #>> '{fact,row_id}' = r.value->>'row_id'
                 AND CASE WHEN r.value->>'source_kind' = 'page_priced_schedule'
                       THEN c.value #>> '{fact,status}' = 'priced'
                            AND c.value->'source_path'->>3 = 'priced_schedule_reconstruction_v1'
                       ELSE c.value #>> '{fact,status}' = 'unbound'
                            AND c.value->'source_path' = jsonb_build_array('extraction','diagnostics',
                              'contract_pricing_scope_v1','rows',(r.n - 1)::text) END)) THEN
    RETURN 'consumer_row_missing';
  END IF;
  -- Placeholders stand only for unrecorded required rows, named by their path.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value)
             WHERE c.value #>> '{fact,status}' = 'not_priced'
               AND NOT EXISTS (SELECT 1 FROM extraction_authority_private.a2_rate_row_scoped_paths(p_snapshot, p_record->'priced_pages') e
                 WHERE e.path = c.value->'source_path'
                   AND c.value #>> '{fact,row_id}' = 'page_priced_schedule:p' || e.page || ':r' || e.row_index)) THEN
    RETURN 'placeholder_invalid';
  END IF;
  -- Priced reconstruction paths are exactly the required rows in scope.
  IF (SELECT count(*) FROM jsonb_array_elements(p_candidates) c(value) WHERE c.value->'source_path'->>3 = 'priced_schedule_reconstruction_v1')
       <> (SELECT count(*) FROM extraction_authority_private.a2_rate_row_scoped_paths(p_snapshot, p_record->'priced_pages'))
     OR EXISTS (SELECT 1 FROM extraction_authority_private.a2_rate_row_scoped_paths(p_snapshot, p_record->'priced_pages') e
       WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value) WHERE c.value->'source_path' = e.path)) THEN
    RETURN 'priced_inventory_mismatch';
  END IF;
  -- Consumer order of priced-schedule rows is preserved.
  IF (SELECT coalesce(jsonb_agg(c.value #> '{fact,row_id}' ORDER BY c.n), '[]'::jsonb)
        FROM jsonb_array_elements(p_candidates) WITH ORDINALITY c(value, n) WHERE c.value #>> '{fact,status}' = 'priced')
     IS DISTINCT FROM
     (SELECT coalesce(jsonb_agg(r.value->'row_id' ORDER BY r.n), '[]'::jsonb)
        FROM jsonb_array_elements(v_rows) WITH ORDINALITY r(value, n) WHERE r.value->>'source_kind' = 'page_priced_schedule') THEN
    RETURN 'inventory_order_mismatch';
  END IF;
  -- Candidate values are the recorded consumer values.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value)
             JOIN jsonb_array_elements(v_rows) r(value) ON r.value->>'row_id' = c.value #>> '{fact,row_id}'
             WHERE coalesce(c.value #> '{fact,description}', 'null') IS DISTINCT FROM coalesce(r.value->'description', 'null')
                OR coalesce(c.value #> '{fact,unit}', 'null') IS DISTINCT FROM coalesce(r.value->'unit', 'null')
                OR coalesce(c.value #> '{fact,page}', 'null') IS DISTINCT FROM coalesce(r.value->'page', 'null')
                OR (c.value #>> '{fact,status}' = 'priced'
                    AND coalesce(c.value #> '{fact,rate}', 'null') IS DISTINCT FROM coalesce(r.value->'rate', 'null'))) THEN
    RETURN 'consumer_row_value_mismatch';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_rate_inventory_failure(jsonb,jsonb,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.promote_contract_rate_rows(
  p_organization_id uuid, p_document_id uuid, p_publication_id uuid,
  p_request_key text, p_candidates jsonb
) RETURNS TABLE(generation_id uuid, inserted boolean, authority_version bigint, generation_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_publication public.document_extraction_publications%ROWTYPE;
  v_replay public.source_output_generations%ROWTYPE;
  v_snapshot jsonb;
  v_record jsonb;
  v_family text;
  v_digest text;
  v_generation uuid;
  v_failure text;
  v_item jsonb;
  v_path jsonb;
  v_reason text;
  v_ordinal integer := 0;
  v_eligible integer := 0;
  v_total integer;
  v_status text;
  v_record_row jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL OR p_document_id IS NULL OR p_publication_id IS NULL
     OR length(coalesce(p_request_key, '')) NOT BETWEEN 1 AND 128
     OR jsonb_typeof(p_candidates) IS DISTINCT FROM 'array' OR jsonb_array_length(p_candidates) > 2000 THEN
    RAISE EXCEPTION 'invalid rate-row request' USING ERRCODE = '22023';
  END IF;
  v_digest := encode(sha256(convert_to(p_candidates::text, 'UTF8')), 'hex');
  PERFORM 1 FROM public.documents d WHERE d.id = p_document_id AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_replay FROM public.source_output_generations g
    WHERE g.organization_id = p_organization_id AND g.request_key = p_request_key FOR UPDATE;
  IF FOUND THEN
    IF v_replay.document_id IS DISTINCT FROM p_document_id OR v_replay.publication_id IS DISTINCT FROM p_publication_id
       OR v_replay.owner IS DISTINCT FROM 'contract_rate_rows' OR v_replay.request_payload IS DISTINCT FROM p_candidates THEN
      RAISE EXCEPTION 'changed rate-row replay' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_replay.id, false, v_replay.authority_version, v_replay.status;
    RETURN;
  END IF;
  SELECT p.* INTO v_publication FROM public.document_extraction_publications p
    JOIN public.document_extraction_authority a ON a.current_publication_id = p.id
    WHERE p.id = p_publication_id AND p.document_id = p_document_id AND p.organization_id = p_organization_id
      AND a.document_id = p_document_id AND a.organization_id = p_organization_id
      AND a.authority_version = p.authority_version AND a.preferred_extraction_id = p.preferred_extraction_id;
  IF NOT FOUND OR v_publication.source_artifact_id IS NULL THEN
    RAISE EXCEPTION 'stale or unbound A1 publication' USING ERRCODE = '55000';
  END IF;
  PERFORM extraction_authority_private.require_authoritative_mode();
  v_snapshot := v_publication.preferred_payload_snapshot;
  v_record := v_snapshot #> '{extraction,diagnostics,contract_pricing_scope_v1}';
  v_family := v_record->>'source_family';

  -- Evidence problems become a recorded failed generation, never an exception.
  -- A scope the operator has since changed is reported as such first; only a
  -- current scope is reconciled row by row.
  IF jsonb_typeof(v_record) = 'object'
     AND NOT extraction_authority_private.a2_rate_scope_current(v_record, p_organization_id, p_document_id) THEN
    v_failure := 'scope_record_stale';
  ELSE
    v_failure := extraction_authority_private.a2_rate_inventory_failure(v_snapshot, v_record, p_candidates);
  END IF;
  IF v_failure IS NOT NULL THEN
    INSERT INTO public.source_output_generations(organization_id, document_id, source_family, source_identity,
      source_extraction_id, authority_version, owner, status, output_digest_sha256, request_key, request_payload,
      publication_id, candidate_count, eligible_count, candidate_digest_sha256, failure_code, failure_reason)
    VALUES (p_organization_id, p_document_id, 'blob_extraction', v_publication.preferred_extraction_id::text,
      v_publication.preferred_extraction_id, v_publication.authority_version, 'contract_rate_rows', 'failed',
      v_digest, p_request_key, p_candidates, p_publication_id, jsonb_array_length(p_candidates), 0, v_digest,
      v_failure, 'rate-row candidates do not reconcile with the bound pricing scope record')
    RETURNING id INTO v_generation;
    RETURN QUERY SELECT v_generation, true, v_publication.authority_version, 'failed'::text;
    RETURN;
  END IF;

  v_total := jsonb_array_length(p_candidates);
  INSERT INTO public.source_output_generations(organization_id, document_id, source_family, source_identity,
    source_extraction_id, authority_version, owner, status, output_digest_sha256, request_key, request_payload,
    publication_id, candidate_count, eligible_count, candidate_digest_sha256)
  VALUES (p_organization_id, p_document_id, 'blob_extraction', v_publication.preferred_extraction_id::text,
    v_publication.preferred_extraction_id, v_publication.authority_version, 'contract_rate_rows',
    'pending_evidence_review', v_digest, p_request_key, p_candidates, p_publication_id, v_total, 0, v_digest)
  RETURNING id INTO v_generation;
  FOR v_item IN SELECT c.value FROM jsonb_array_elements(p_candidates) WITH ORDINALITY c(value, n) ORDER BY c.n LOOP
    v_path := v_item->'source_path';
    IF v_path->>3 = 'priced_schedule_reconstruction_v1' THEN
      v_reason := extraction_authority_private.a2_rate_row_reason(v_snapshot, v_path, v_item->'fact',
        v_publication.source_artifact_id, p_document_id);
    ELSE
      v_record_row := v_record->'rows'->((v_path->>4)::integer);
      v_reason := extraction_authority_private.a2_unbound_rate_row_reason(v_record_row->>'source_kind', v_item->'fact');
    END IF;
    INSERT INTO public.source_output_generation_candidates(generation_id, candidate_ordinal, candidate_id,
      source_path, fact, evidence_ref, evidence_verdict, withholding_reason)
    VALUES (v_generation, v_ordinal,
      encode(sha256(convert_to(v_ordinal::text || ':' || v_path::text || ':' || (v_item->'fact')::text, 'UTF8')), 'hex'),
      v_path, v_item->'fact', NULL, CASE WHEN v_reason IS NULL THEN 'verified' ELSE 'unsupported' END, v_reason);
    IF v_reason IS NULL THEN v_eligible := v_eligible + 1; END IF;
    v_ordinal := v_ordinal + 1;
  END LOOP;
  -- Complete only for a single page_priced_schedule family whose every
  -- candidate verified (placeholders never verify); zero rows is never proof
  -- of no rates (P-A).
  v_status := CASE
    WHEN v_family = 'page_priced_schedule' AND v_total > 0 AND v_eligible = v_total THEN 'complete'
    WHEN v_eligible > 0 THEN 'evidence_qualified_partial'
    ELSE 'pending_evidence_review' END;
  UPDATE public.source_output_generations g SET status = v_status, eligible_count = v_eligible WHERE g.id = v_generation;
  RETURN QUERY SELECT v_generation, true, v_publication.authority_version, v_status;
END;
$$;
REVOKE ALL ON FUNCTION public.promote_contract_rate_rows(uuid,uuid,uuid,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.promote_contract_rate_rows(uuid,uuid,uuid,text,jsonb) TO service_role;

-- ── F4 + F5: complete-only serving; a stale scope serves nothing ───────────
DROP FUNCTION public.read_a2_current_contract_rate_rows(uuid, uuid);
CREATE FUNCTION public.read_a2_current_contract_rate_rows(p_organization_id uuid, p_document_id uuid)
RETURNS TABLE(publication_status text, publication_id uuid, generation_id uuid,
  candidate_ordinal integer, evidence_verdict text, withholding_reason text, row_fact jsonb, withheld_fact jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH owned AS (
    SELECT d.id FROM public.documents d WHERE d.id = p_document_id
      AND d.organization_id = p_organization_id AND auth.role() = 'service_role'
  ), current_a1 AS (
    SELECT a.current_publication_id AS id,
      (p.id IS NOT NULL AND a.authority_version = p.authority_version
       AND a.preferred_extraction_id = p.preferred_extraction_id) AS consistent,
      p.preferred_payload_snapshot #> '{extraction,diagnostics,contract_pricing_scope_v1}' AS record
    FROM public.document_extraction_authority a JOIN owned d ON d.id = a.document_id
    LEFT JOIN public.document_extraction_publications p
      ON p.id = a.current_publication_id AND p.document_id = a.document_id AND p.organization_id = a.organization_id
    WHERE a.organization_id = p_organization_id
  ), current_gen AS (
    SELECT g.id, g.status FROM public.source_output_generations g
      JOIN current_a1 a ON a.id = g.publication_id AND a.consistent
      WHERE g.organization_id = p_organization_id AND g.document_id = p_document_id AND g.owner = 'contract_rate_rows'
      ORDER BY (g.status = 'complete') DESC, g.attempt_ordinal DESC LIMIT 1
  ), state AS (
    SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM owned) THEN 'not_found'
      WHEN extraction_authority_private.current_authority_mode() IS DISTINCT FROM 'authoritative' THEN 'shadow'
      WHEN NOT EXISTS (SELECT 1 FROM current_a1) THEN 'uninitialized'
      WHEN NOT coalesce((SELECT consistent FROM current_a1), false) THEN 'stale'
      WHEN NOT EXISTS (SELECT 1 FROM current_gen) THEN 'pending'
      WHEN NOT extraction_authority_private.a2_rate_scope_current((SELECT record FROM current_a1),
             p_organization_id, p_document_id) THEN 'scope_stale'
      ELSE (SELECT status FROM current_gen) END AS status
  )
  SELECT s.status, (SELECT id FROM current_a1), (SELECT id FROM current_gen),
    c.candidate_ordinal, c.evidence_verdict, c.withholding_reason,
    -- Served only from a complete generation, never its diagnostics.
    CASE WHEN s.status = 'complete' AND c.evidence_verdict = 'verified' THEN c.fact - 'diagnostic' ELSE NULL END,
    -- Everything else is listed for review with no rate.
    CASE WHEN c.candidate_ordinal IS NOT NULL AND NOT (s.status = 'complete' AND c.evidence_verdict = 'verified')
      THEN c.fact || jsonb_build_object('rate', NULL) ELSE NULL END
  FROM state s
  LEFT JOIN public.source_output_generation_candidates c
    ON s.status IN ('complete', 'evidence_qualified_partial', 'pending_evidence_review', 'scope_stale')
   AND c.generation_id = (SELECT id FROM current_gen)
  ORDER BY c.candidate_ordinal;
$$;
REVOKE ALL ON FUNCTION public.read_a2_current_contract_rate_rows(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_a2_current_contract_rate_rows(uuid,uuid) TO service_role;

RESET lock_timeout;
