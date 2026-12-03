-- A2 observational read boundary. This does not activate current-serving readers.
-- A single STABLE PostgreSQL statement observes A1 authority and the owner
-- generation together, avoiding a torn two-request PostgREST classification.

CREATE FUNCTION public.read_blob_source_output_generation(
  p_organization_id uuid,
  p_document_id uuid,
  p_owner text
) RETURNS TABLE (
  publication_status text,
  preferred_extraction_id uuid,
  authority_version bigint,
  generation_id uuid,
  generation_source_identity text,
  generation_authority_version bigint,
  output_digest_sha256 text,
  generation_created_at timestamptz
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL OR p_document_id IS NULL
     OR p_owner IS NULL OR btrim(p_owner) = '' THEN
    RAISE EXCEPTION 'invalid source generation read' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
    WITH owned AS (
      SELECT d.id FROM public.documents d
      WHERE d.id = p_document_id AND d.organization_id = p_organization_id
    ), authority AS (
      SELECT a.preferred_extraction_id, a.authority_version
      FROM public.document_extraction_authority a JOIN owned d ON d.id = a.document_id
      WHERE a.organization_id = p_organization_id
    ), current_generation AS (
      SELECT g.id, g.status, g.source_identity, g.authority_version,
             g.output_digest_sha256, g.created_at
      FROM public.source_output_generations g
      JOIN authority a ON a.preferred_extraction_id = g.source_extraction_id
        AND a.authority_version = g.authority_version
      WHERE g.organization_id = p_organization_id AND g.document_id = p_document_id
        AND g.owner = p_owner AND g.source_family = 'blob_extraction'
        AND g.source_identity = a.preferred_extraction_id::text
      ORDER BY g.created_at DESC, g.id DESC LIMIT 1
    ), earlier_generation AS (
      SELECT g.id, g.source_identity, g.authority_version,
             g.output_digest_sha256, g.created_at
      FROM public.source_output_generations g
      WHERE g.organization_id = p_organization_id AND g.document_id = p_document_id
        AND g.owner = p_owner
      ORDER BY g.created_at DESC, g.id DESC LIMIT 1
    ), legacy AS (
      SELECT EXISTS (
        SELECT 1 FROM public.document_extractions e
        WHERE p_owner = 'normalization' AND e.document_id = p_document_id
          AND e.organization_id = p_organization_id
          AND e.field_key IS NOT NULL AND e.status = 'active'
      ) AS has_normalized_facts
    )
    SELECT CASE
        WHEN NOT EXISTS (SELECT 1 FROM owned) THEN 'not_found'
        WHEN NOT EXISTS (SELECT 1 FROM authority) THEN 'uninitialized'
        WHEN (SELECT a.preferred_extraction_id FROM authority a) IS NULL THEN 'no_source'
        WHEN EXISTS (SELECT 1 FROM current_generation) THEN
          (SELECT c.status FROM current_generation c)
        WHEN EXISTS (SELECT 1 FROM earlier_generation) THEN 'stale'
        WHEN p_owner <> 'normalization' OR (SELECT l.has_normalized_facts FROM legacy l)
          THEN 'legacy_unverified'
        ELSE 'pending'
      END::text,
      (SELECT a.preferred_extraction_id FROM authority a),
      (SELECT a.authority_version FROM authority a),
      COALESCE((SELECT c.id FROM current_generation c),
               (SELECT e.id FROM earlier_generation e)),
      COALESCE((SELECT c.source_identity FROM current_generation c),
               (SELECT e.source_identity FROM earlier_generation e)),
      COALESCE((SELECT c.authority_version FROM current_generation c),
               (SELECT e.authority_version FROM earlier_generation e)),
      COALESCE((SELECT c.output_digest_sha256 FROM current_generation c),
               (SELECT e.output_digest_sha256 FROM earlier_generation e)),
      COALESCE((SELECT c.created_at FROM current_generation c),
               (SELECT e.created_at FROM earlier_generation e));
END;
$$;

REVOKE ALL ON FUNCTION public.read_blob_source_output_generation(uuid,uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_blob_source_output_generation(uuid,uuid,text)
  TO service_role;
