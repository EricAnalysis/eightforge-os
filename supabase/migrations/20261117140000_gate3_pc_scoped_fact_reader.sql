-- Gate 3 P-C: governed serving of individually verified facts.
--
-- Founder policy P-C: scoped results are allowed, but never a project-wide
-- clean result while evidence is incomplete. These readers WRAP the existing
-- guarded readers (read_a2_current_document_facts,
-- read_a2_current_contract_rate_rows), so the A1/A2 state machine (shadow,
-- uninitialized, pending, stale, scope_stale, failed, superseded attempts,
-- tenancy) is decided in exactly one place. They add only:
--   * per-fact scope: 'governing' (complete generation, activated fact),
--     'verified_scoped' (verified candidate of the CURRENT partial generation),
--     'withheld' (unsupported/pending candidate: key, verdict and reason, never
--     a value), 'duplicate_source' (a verified fact of a document whose current
--     publication repeats another project document's source bytes);
--   * document coverage and inventory state, separately;
--   * a project read in one snapshot.
-- Nothing here writes, activates facts, or changes the complete-only readers,
-- which remain the only authority for consumers that need complete coverage
-- (Validator, billing, pricing). No table, constraint, fence or history change.
SET lock_timeout = '10s';

CREATE FUNCTION public.read_a2_scoped_document_facts(p_organization_id uuid, p_document_id uuid)
RETURNS TABLE(
  publication_status text, publication_id uuid, generation_id uuid,
  document_coverage text, inventory_state text, candidate_count integer, eligible_count integer,
  candidate_ordinal integer, candidate_id text, field_key text, fact_scope text,
  evidence_verdict text, withholding_reason text, fact_id uuid,
  field_type text, field_value_text text, field_value_number numeric, field_value_date date,
  field_value_boolean boolean, source text, confidence numeric, data jsonb, created_by uuid,
  fact_created_at timestamptz
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH guarded AS (
    SELECT * FROM public.read_a2_current_document_facts(p_organization_id, p_document_id)
  ), head AS (
    -- One statement, one snapshot: every guarded row carries the same state.
    SELECT CASE WHEN EXISTS (SELECT 1 FROM public.documents d WHERE d.id = p_document_id
                  AND d.organization_id = p_organization_id AND d.deleted_at IS NOT NULL)
             THEN 'not_found' ELSE g.publication_status END AS status,
      g.publication_id, g.generation_id
    FROM guarded g LIMIT 1
  ), gen AS (
    SELECT o.candidate_count, o.eligible_count FROM public.source_output_generations o
      JOIN head h ON h.generation_id = o.id
     WHERE o.organization_id = p_organization_id AND o.document_id = p_document_id
       AND o.owner = 'normalization'
  ), doc AS (
    SELECT h.status, h.publication_id, h.generation_id,
      CASE h.status WHEN 'complete' THEN 'complete'
        WHEN 'evidence_qualified_partial' THEN 'partial'
        WHEN 'pending_evidence_review' THEN 'unproven'
        ELSE 'nonserving' END AS coverage,
      CASE WHEN h.status NOT IN ('complete', 'evidence_qualified_partial', 'pending_evidence_review')
             OR NOT EXISTS (SELECT 1 FROM gen) THEN 'unknown'
        -- An empty inventory never establishes coverage (P-A).
        WHEN (SELECT candidate_count FROM gen) = 0 THEN 'empty'
        WHEN h.status = 'complete' THEN 'complete'
        ELSE 'incomplete' END AS inventory,
      (SELECT candidate_count FROM gen) AS candidate_count,
      (SELECT eligible_count FROM gen) AS eligible_count
    FROM head h
  ), governing AS (
    SELECT g.fact_id, g.field_key, g.field_type, g.field_value_text, g.field_value_number,
      g.field_value_date, g.field_value_boolean, g.source, g.confidence, g.data, g.created_by,
      g.fact_created_at
    FROM guarded g JOIN doc ON doc.status = 'complete' WHERE g.fact_id IS NOT NULL
  ), ledger AS (
    -- Only the CURRENT generation the guarded reader pinned; superseded,
    -- failed and stale attempts never reach this join.
    SELECT c.candidate_ordinal, c.candidate_id, c.fact, c.evidence_verdict, c.withholding_reason
    FROM public.source_output_generation_candidates c JOIN doc ON c.generation_id = doc.generation_id
    WHERE doc.status IN ('evidence_qualified_partial', 'pending_evidence_review')
  )
  SELECT d.status, d.publication_id, d.generation_id, d.coverage, d.inventory,
    d.candidate_count, d.eligible_count,
    NULL::integer, NULL::text, f.field_key, 'governing', 'verified', NULL::text, f.fact_id,
    f.field_type, f.field_value_text, f.field_value_number, f.field_value_date,
    f.field_value_boolean, f.source, f.confidence, f.data, f.created_by, f.fact_created_at
  FROM doc d JOIN governing f ON true
  UNION ALL
  SELECT d.status, d.publication_id, d.generation_id, d.coverage, d.inventory,
    d.candidate_count, d.eligible_count,
    l.candidate_ordinal, l.candidate_id, l.fact->>'field_key',
    CASE WHEN d.status = 'evidence_qualified_partial' AND l.evidence_verdict = 'verified'
      THEN 'verified_scoped' ELSE 'withheld' END,
    l.evidence_verdict, l.withholding_reason, NULL::uuid,
    -- A withheld candidate is listed by key, verdict and reason only.
    CASE WHEN s.verified THEN l.fact->>'field_type' END,
    CASE WHEN s.verified THEN l.fact->>'field_value_text' END,
    CASE WHEN s.verified THEN (l.fact->>'field_value_number')::numeric END,
    CASE WHEN s.verified THEN (l.fact->>'field_value_date')::date END,
    CASE WHEN s.verified THEN (l.fact->>'field_value_boolean')::boolean END,
    CASE WHEN s.verified THEN l.fact->>'source' END,
    CASE WHEN s.verified THEN (l.fact->>'confidence')::numeric END,
    CASE WHEN s.verified THEN l.fact->'data' END,
    CASE WHEN s.verified THEN (l.fact->>'created_by')::uuid END,
    NULL::timestamptz
  FROM doc d JOIN ledger l ON true
  CROSS JOIN LATERAL (SELECT d.status = 'evidence_qualified_partial'
    AND l.evidence_verdict = 'verified' AS verified) s
  UNION ALL
  -- The document state row: always present, so an empty result is a read
  -- failure and never an apparently clean empty fact set.
  SELECT d.status, d.publication_id, d.generation_id, d.coverage, d.inventory,
    d.candidate_count, d.eligible_count,
    NULL::integer, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::uuid,
    NULL::text, NULL::text, NULL::numeric, NULL::date, NULL::boolean, NULL::text, NULL::numeric,
    NULL::jsonb, NULL::uuid, NULL::timestamptz
  FROM doc d;
$$;
REVOKE ALL ON FUNCTION public.read_a2_scoped_document_facts(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_a2_scoped_document_facts(uuid,uuid) TO service_role;

-- A project in one snapshot. Every live project document is read through the
-- scoped document reader. A document whose current publication repeats the
-- source bytes of an earlier project document (created_at, id) contributes
-- nothing: its served facts become 'duplicate_source' (a deterministic
-- diagnostic, never a second contribution).
CREATE FUNCTION public.read_a2_scoped_project_facts(p_organization_id uuid, p_project_id uuid)
RETURNS TABLE(
  project_status text, document_id uuid, source_sha256 text, duplicate_of_document_id uuid,
  publication_status text, publication_id uuid, generation_id uuid,
  document_coverage text, inventory_state text, candidate_count integer, eligible_count integer,
  candidate_ordinal integer, candidate_id text, field_key text, fact_scope text,
  evidence_verdict text, withholding_reason text, fact_id uuid,
  field_type text, field_value_text text, field_value_number numeric, field_value_date date,
  field_value_boolean boolean, source text, confidence numeric, data jsonb, created_by uuid,
  fact_created_at timestamptz
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH project AS (
    SELECT p.id FROM public.projects p
     WHERE p.id = p_project_id AND p.organization_id = p_organization_id
       AND auth.role() = 'service_role'
  ), docs AS (
    SELECT d.id, d.created_at FROM public.documents d JOIN project p ON p.id = d.project_id
     WHERE d.organization_id = p_organization_id AND d.deleted_at IS NULL
  ), reads AS (
    SELECT d.id AS doc_id, d.created_at AS doc_created_at, r.*
    FROM docs d CROSS JOIN LATERAL public.read_a2_scoped_document_facts(p_organization_id, d.id) r
  ), sources AS (
    SELECT DISTINCT ON (r.doc_id) r.doc_id, r.doc_created_at, pub.source_sha256
    FROM reads r JOIN public.document_extraction_publications pub
      ON pub.id = r.publication_id AND pub.document_id = r.doc_id
     AND pub.organization_id = p_organization_id
  ), primaries AS (
    SELECT s.doc_id, first_value(s.doc_id) OVER (PARTITION BY s.source_sha256
      ORDER BY s.doc_created_at NULLS LAST, s.doc_id) AS primary_id, s.source_sha256
    FROM sources s
  ), state AS (
    SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM project) THEN 'not_found'
      WHEN NOT EXISTS (SELECT 1 FROM docs) THEN 'no_documents'
      ELSE 'read' END AS status
  )
  SELECT st.status, r.doc_id, pr.source_sha256,
    CASE WHEN pr.primary_id <> r.doc_id THEN pr.primary_id END,
    r.publication_status, r.publication_id, r.generation_id, r.document_coverage, r.inventory_state,
    r.candidate_count, r.eligible_count, r.candidate_ordinal, r.candidate_id, r.field_key,
    CASE WHEN pr.primary_id <> r.doc_id AND r.fact_scope IN ('governing', 'verified_scoped')
      THEN 'duplicate_source' ELSE r.fact_scope END,
    r.evidence_verdict, r.withholding_reason, r.fact_id,
    r.field_type, r.field_value_text, r.field_value_number, r.field_value_date,
    r.field_value_boolean, r.source, r.confidence, r.data, r.created_by, r.fact_created_at
  FROM state st JOIN reads r ON st.status = 'read'
  LEFT JOIN primaries pr ON pr.doc_id = r.doc_id
  UNION ALL
  SELECT st.status, NULL::uuid, NULL::text, NULL::uuid, NULL::text, NULL::uuid, NULL::uuid,
    NULL::text, NULL::text, NULL::integer, NULL::integer, NULL::integer, NULL::text, NULL::text,
    NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::numeric,
    NULL::date, NULL::boolean, NULL::text, NULL::numeric, NULL::jsonb, NULL::uuid, NULL::timestamptz
  FROM state st WHERE st.status <> 'read';
$$;
REVOKE ALL ON FUNCTION public.read_a2_scoped_project_facts(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_a2_scoped_project_facts(uuid,uuid) TO service_role;

-- Rate rows: individually verified rows of a partial generation become
-- inspectable ('verified_scoped'), but the schedule stays 'incomplete'. Only a
-- complete generation is a governing schedule. The Validator, billing and
-- pricing keep reading read_a2_current_contract_rate_rows, which serves rates
-- from a complete generation only; this reader changes nothing for them.
CREATE FUNCTION public.read_a2_scoped_contract_rate_rows(p_organization_id uuid, p_document_id uuid)
RETURNS TABLE(
  publication_status text, publication_id uuid, generation_id uuid, schedule_authority text,
  candidate_count integer, eligible_count integer, candidate_ordinal integer, row_scope text,
  evidence_verdict text, withholding_reason text, row_fact jsonb
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.publication_status, r.publication_id, r.generation_id,
    CASE r.publication_status WHEN 'complete' THEN 'complete'
      WHEN 'evidence_qualified_partial' THEN 'incomplete'
      WHEN 'pending_evidence_review' THEN 'incomplete'
      ELSE 'nonserving' END,
    g.candidate_count, g.eligible_count, r.candidate_ordinal,
    CASE WHEN r.candidate_ordinal IS NULL THEN NULL
      WHEN r.row_fact IS NOT NULL THEN 'governing'
      WHEN r.publication_status = 'evidence_qualified_partial' AND r.evidence_verdict = 'verified'
        THEN 'verified_scoped'
      ELSE 'review_required' END,
    r.evidence_verdict, r.withholding_reason,
    CASE WHEN r.row_fact IS NOT NULL THEN r.row_fact
      WHEN r.publication_status = 'evidence_qualified_partial' AND r.evidence_verdict = 'verified'
        THEN c.fact - 'diagnostic'
      ELSE r.withheld_fact END
  FROM public.read_a2_current_contract_rate_rows(p_organization_id, p_document_id) r
  LEFT JOIN public.source_output_generations g
    ON g.id = r.generation_id AND g.document_id = p_document_id
   AND g.organization_id = p_organization_id AND g.owner = 'contract_rate_rows'
  LEFT JOIN public.source_output_generation_candidates c
    ON c.generation_id = r.generation_id AND c.candidate_ordinal = r.candidate_ordinal
  ORDER BY r.candidate_ordinal NULLS FIRST;
$$;
REVOKE ALL ON FUNCTION public.read_a2_scoped_contract_rate_rows(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_a2_scoped_contract_rate_rows(uuid,uuid) TO service_role;
