-- Gate 3 completion: rate-row scope binding (ADR-RATE-ROWS slice 2b).
--
-- Contract intelligence records the pricing scope it used (family, scope,
-- priced pages, guidance digest, document type, ordered consumer row
-- inventory) in extraction.diagnostics.contract_pricing_scope_v1, and that
-- record is bound into the A1 publication by the existing update path. The
-- contract_rate_rows promotion now verifies against that immutable record:
--   * candidates are exactly the recorded consumer rows, plus, for the
--     page_priced_schedule family, every required reconstruction row on the
--     recorded priced pages (a row the builder declined is a candidate with an
--     explicit reason, never dropped);
--   * page_priced_schedule rows must close over observations (unchanged);
--   * every other family is kept but always withheld with a database-chosen
--     reason (spec constants, review-required scans, unbound sources);
--   * complete only for a single page_priced_schedule family whose every
--     required row verifies.
SET lock_timeout = '10s';

-- Required page_priced_schedule rows on the recorded pages.
CREATE FUNCTION extraction_authority_private.a2_rate_row_scoped_paths(p_snapshot jsonb, p_pages jsonb)
RETURNS TABLE(path jsonb, page integer, row_index text) LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_build_array('extraction','content_layers_v1','pdf','priced_schedule_reconstruction_v1',
           'pages', (pg.n - 1)::text, 'rows', (rw.n - 1)::text),
         (pg.value->>'physical_page_number')::integer, rw.value->>'row_index'
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_snapshot #> '{extraction,content_layers_v1,pdf,priced_schedule_reconstruction_v1,pages}') = 'array'
         THEN p_snapshot #> '{extraction,content_layers_v1,pdf,priced_schedule_reconstruction_v1,pages}' ELSE '[]'::jsonb END)
       WITH ORDINALITY pg(value, n)
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(pg.value->'rows') = 'array'
         THEN pg.value->'rows' ELSE '[]'::jsonb END) WITH ORDINALITY rw(value, n)
  WHERE pg.value->>'semantic_status' IS DISTINCT FROM 'unresolved'
    AND (pg.value->>'physical_page_number') ~ '^[1-9][0-9]*$'
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_pages) = 'array' THEN p_pages ELSE '[]'::jsonb END) x(value)
                WHERE x.value = pg.value->'physical_page_number')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(rw.value->'cells') c(value) WHERE c.value->>'role' = 'description')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(rw.value->'cells') c(value) WHERE c.value->>'role' = 'rate')
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_rate_row_scoped_paths(jsonb,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- Reason for a non-priced-schedule consumer row: always withheld.
CREATE FUNCTION extraction_authority_private.a2_unbound_rate_row_reason(p_kind text, p_fact jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN p_kind IN ('mdot_section_905_bid_schedule', 'exhibit_a_text_recovery') THEN 'rate_spec_constant_not_source_evidence'
    WHEN p_fact->>'rate_status' = 'review_required' THEN 'rate_review_required'
    ELSE 'rate_source_unbound' END
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_unbound_rate_row_reason(text,jsonb)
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
  v_index integer;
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

  -- Inventory against the bound record (evidence problems become a failed
  -- generation, never an exception).
  IF jsonb_typeof(v_record) IS DISTINCT FROM 'object' OR (v_record->>'version') IS DISTINCT FROM '1'
     OR jsonb_typeof(v_record->'rows') IS DISTINCT FROM 'array' OR jsonb_typeof(v_record->'priced_pages') IS DISTINCT FROM 'array' THEN
    v_failure := 'scope_record_missing';
  ELSIF EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value)
      WHERE jsonb_typeof(c.value->'fact') IS DISTINCT FROM 'object' OR jsonb_typeof(c.value->'source_path') IS DISTINCT FROM 'array')
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value)
      GROUP BY c.value->'source_path' HAVING count(*) > 1) THEN
    v_failure := 'candidate_shape';
  -- Every recorded consumer row is a candidate exactly once, with its identity.
  ELSIF EXISTS (SELECT 1 FROM jsonb_array_elements(v_record->'rows') WITH ORDINALITY r(value, n)
      WHERE (SELECT count(*) FROM jsonb_array_elements(p_candidates) c(value)
             WHERE c.value #>> '{fact,row_id}' = r.value->>'row_id') <> 1) THEN
    v_failure := 'consumer_row_missing';
  -- Priced-schedule: candidate reconstruction paths are exactly the required rows.
  ELSIF (SELECT count(*) FROM jsonb_array_elements(p_candidates) c(value) WHERE c.value->'source_path'->>3 = 'priced_schedule_reconstruction_v1')
        <> (SELECT count(*) FROM extraction_authority_private.a2_rate_row_scoped_paths(v_snapshot, v_record->'priced_pages'))
     OR EXISTS (SELECT 1 FROM extraction_authority_private.a2_rate_row_scoped_paths(v_snapshot, v_record->'priced_pages') e
       WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value) WHERE c.value->'source_path' = e.path))
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_record->'rows') r(value)
       WHERE r.value->>'source_kind' = 'page_priced_schedule'
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value)
           WHERE c.value #>> '{fact,row_id}' = r.value->>'row_id' AND c.value->'source_path'->>3 = 'priced_schedule_reconstruction_v1')) THEN
    v_failure := 'priced_inventory_mismatch';
  -- Every other candidate points at its own recorded row.
  ELSIF EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) c(value)
      WHERE c.value->'source_path'->>3 IS DISTINCT FROM 'priced_schedule_reconstruction_v1'
        AND (c.value->'source_path'->>0 IS DISTINCT FROM 'extraction' OR c.value->'source_path'->>1 IS DISTINCT FROM 'diagnostics'
          OR c.value->'source_path'->>2 IS DISTINCT FROM 'contract_pricing_scope_v1' OR c.value->'source_path'->>3 IS DISTINCT FROM 'rows'
          OR jsonb_array_length(c.value->'source_path') <> 5
          OR (c.value->'source_path'->>4) !~ '^[0-9]+$'
          OR v_record #>> ARRAY['rows', c.value->'source_path'->>4, 'row_id'] IS DISTINCT FROM c.value #>> '{fact,row_id}'
          OR v_record #>> ARRAY['rows', c.value->'source_path'->>4, 'source_kind'] = 'page_priced_schedule')) THEN
    v_failure := 'unbound_inventory_mismatch';
  END IF;
  IF v_failure IS NOT NULL THEN
    INSERT INTO public.source_output_generations(organization_id, document_id, source_family, source_identity,
      source_extraction_id, authority_version, owner, status, output_digest_sha256, request_key, request_payload,
      publication_id, candidate_count, eligible_count, candidate_digest_sha256, failure_code, failure_reason)
    VALUES (p_organization_id, p_document_id, 'blob_extraction', v_publication.preferred_extraction_id::text,
      v_publication.preferred_extraction_id, v_publication.authority_version, 'contract_rate_rows', 'failed',
      v_digest, p_request_key, p_candidates, p_publication_id, jsonb_array_length(p_candidates), 0, v_digest,
      v_failure, 'rate-row candidates differ from the bound pricing scope record')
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
      v_index := (v_path->>4)::integer;
      v_record_row := v_record->'rows'->v_index;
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
  -- required row verified; zero rows is never proof of no rates (P-A).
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


-- The guarded reader also lists a withheld generation's rows
-- (pending_evidence_review: none verified, e.g. scanned OCR schedules) so
-- review-required and unbound rows stay visible as diagnostics. row_fact is
-- served only for a verified row; withheld_fact carries a withheld row's
-- recorded candidate (its rate is null by construction) and is never a rate.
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
       AND a.preferred_extraction_id = p.preferred_extraction_id) AS consistent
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
      WHEN EXISTS (SELECT 1 FROM current_gen) THEN (SELECT status FROM current_gen)
      ELSE 'pending' END AS status
  )
  SELECT s.status, (SELECT id FROM current_a1), (SELECT id FROM current_gen),
    c.candidate_ordinal, c.evidence_verdict, c.withholding_reason,
    CASE WHEN c.evidence_verdict = 'verified' THEN c.fact ELSE NULL END,
    CASE WHEN c.evidence_verdict IS DISTINCT FROM 'verified' AND c.candidate_ordinal IS NOT NULL
      THEN c.fact || jsonb_build_object('rate', NULL) ELSE NULL END
  FROM state s
  LEFT JOIN public.source_output_generation_candidates c
    ON s.status IN ('complete', 'evidence_qualified_partial', 'pending_evidence_review')
   AND c.generation_id = (SELECT id FROM current_gen)
  ORDER BY c.candidate_ordinal;
$$;
REVOKE ALL ON FUNCTION public.read_a2_current_contract_rate_rows(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_a2_current_contract_rate_rows(uuid,uuid) TO service_role;

RESET lock_timeout;
