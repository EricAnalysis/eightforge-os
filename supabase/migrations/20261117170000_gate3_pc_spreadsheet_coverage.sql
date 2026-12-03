-- Gate 3 A2-S2 spreadsheets in the P-C governed project read (P-F: no cutover).
--
-- Spreadsheet transaction documents are never published through A1 (the
-- processing job writes no document_extractions blob for them); their source
-- authority is A2-S2. The P-C project reader therefore reported every one as
-- 'uninitialized' / nonserving, so a project with a spreadsheet could never be
-- complete and the reader said nothing true about it.
--
-- This takes a spreadsheet document's COVERAGE from A2-S2's own reader,
-- read_spreadsheet_generation_publication, inside the same snapshot. It
-- consumes A2-S2's decision (publication state, serving eligibility) and
-- redefines nothing:
--   serving_eligible                       -> complete
--   complete (verified) but not eligible   -> partial   (evidence exists; the
--                                              contribution or coverage review
--                                              is still open)
--   legacy_unverified, pending             -> unproven
--   stale, failed                          -> nonserving
-- Spreadsheets serve no facts through this reader; transaction rows keep their
-- existing serving path (no cutover). Shadow mode stays nonserving. No A2-S2
-- table, eligibility rule or writer changes. The previous definition
-- (20261117140000) is replaced with one added column, coverage_source.
SET lock_timeout = '10s';

DROP FUNCTION public.read_a2_scoped_project_facts(uuid, uuid);
CREATE FUNCTION public.read_a2_scoped_project_facts(p_organization_id uuid, p_project_id uuid)
RETURNS TABLE(
  project_status text, document_id uuid, source_sha256 text, duplicate_of_document_id uuid,
  publication_status text, publication_id uuid, generation_id uuid,
  document_coverage text, inventory_state text, candidate_count integer, eligible_count integer,
  candidate_ordinal integer, candidate_id text, field_key text, fact_scope text,
  evidence_verdict text, withholding_reason text, fact_id uuid,
  field_type text, field_value_text text, field_value_number numeric, field_value_date date,
  field_value_boolean boolean, source text, confidence numeric, data jsonb, created_by uuid,
  fact_created_at timestamptz, coverage_source text
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH project AS (
    SELECT p.id FROM public.projects p
     WHERE p.id = p_project_id AND p.organization_id = p_organization_id
       AND auth.role() = 'service_role'
  ), docs AS (
    SELECT d.id, d.created_at, d.document_type IS NOT DISTINCT FROM 'transaction_data' AS spreadsheet
      FROM public.documents d JOIN project p ON p.id = d.project_id
     WHERE d.organization_id = p_organization_id AND d.deleted_at IS NULL
  ), a2_reads AS (
    SELECT d.id AS doc_id, d.created_at AS doc_created_at, r.*
    FROM docs d CROSS JOIN LATERAL public.read_a2_scoped_document_facts(p_organization_id, d.id) r
    WHERE NOT d.spreadsheet
  ), sheet_reads AS (
    SELECT d.id AS doc_id, d.created_at AS doc_created_at,
      CASE WHEN extraction_authority_private.current_authority_mode() IS DISTINCT FROM 'authoritative'
        THEN 'shadow' ELSE coalesce(s.publication_state, 'pending') END AS publication_status,
      s.generation_id,
      CASE WHEN extraction_authority_private.current_authority_mode() IS DISTINCT FROM 'authoritative' THEN 'nonserving'
        WHEN s.serving_eligible THEN 'complete'
        WHEN s.publication_state = 'complete' THEN 'partial'
        WHEN s.publication_state IN ('legacy_unverified', 'pending') OR s.publication_state IS NULL THEN 'unproven'
        ELSE 'nonserving' END AS document_coverage,
      CASE WHEN extraction_authority_private.current_authority_mode() IS DISTINCT FROM 'authoritative' THEN 'unknown'
        WHEN s.serving_eligible THEN 'complete'
        WHEN s.publication_state IN ('stale', 'failed') THEN 'unknown'
        ELSE 'incomplete' END AS inventory_state
    FROM docs d
    LEFT JOIN LATERAL (
      SELECT x.* FROM public.read_spreadsheet_generation_publication(p_organization_id, d.id) x LIMIT 1
    ) s ON true
    WHERE d.spreadsheet
  ), sources AS (
    SELECT DISTINCT ON (r.doc_id) r.doc_id, r.doc_created_at, pub.source_sha256
    FROM a2_reads r JOIN public.document_extraction_publications pub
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
    r.field_value_boolean, r.source, r.confidence, r.data, r.created_by, r.fact_created_at,
    'a2_normalization'::text
  FROM state st JOIN a2_reads r ON st.status = 'read'
  LEFT JOIN primaries pr ON pr.doc_id = r.doc_id
  UNION ALL
  -- A spreadsheet document: one state row, no facts.
  SELECT st.status, s.doc_id, NULL::text, NULL::uuid,
    s.publication_status, NULL::uuid, s.generation_id, s.document_coverage, s.inventory_state,
    NULL::integer, NULL::integer, NULL::integer, NULL::text, NULL::text, NULL::text,
    NULL::text, NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::numeric, NULL::date, NULL::boolean,
    NULL::text, NULL::numeric, NULL::jsonb, NULL::uuid, NULL::timestamptz,
    'a2_s2_spreadsheet'::text
  FROM state st JOIN sheet_reads s ON st.status = 'read'
  UNION ALL
  SELECT st.status, NULL::uuid, NULL::text, NULL::uuid, NULL::text, NULL::uuid, NULL::uuid,
    NULL::text, NULL::text, NULL::integer, NULL::integer, NULL::integer, NULL::text, NULL::text,
    NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::numeric,
    NULL::date, NULL::boolean, NULL::text, NULL::numeric, NULL::jsonb, NULL::uuid, NULL::timestamptz,
    NULL::text
  FROM state st WHERE st.status <> 'read';
$$;
REVOKE ALL ON FUNCTION public.read_a2_scoped_project_facts(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_a2_scoped_project_facts(uuid,uuid) TO service_role;
