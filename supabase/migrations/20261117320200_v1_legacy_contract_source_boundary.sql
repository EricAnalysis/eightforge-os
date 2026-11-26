-- Distinguish independent legacy inputs from A1/A2-backed evidence.
-- No role changes, data rewrites, or authority activation.
SET lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.authority_revision(p_document public.documents)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_role text := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role';
BEGIN
  -- Members see the revision of their own organization's documents only.
  IF coalesce(v_role IN ('anon', 'authenticated'), false) AND NOT EXISTS (
       SELECT 1 FROM public.user_profiles up
        WHERE up.id = auth.uid() AND up.organization_id = p_document.organization_id) THEN
    RETURN NULL;
  END IF;
  -- Shadow writers never own a document admitted to A1. Keep an explicit
  -- provenance class in the existing opaque revision so compatibility readers
  -- cannot turn an A2-only historical value into a current legacy value.
  RETURN CASE WHEN EXISTS (
    SELECT 1 FROM public.document_extraction_authority a
     WHERE a.document_id = p_document.id AND a.organization_id = p_document.organization_id
  ) OR EXISTS (
    SELECT 1 FROM public.source_output_generations g
     WHERE g.document_id = p_document.id AND g.organization_id = p_document.organization_id
       AND g.owner IN ('normalization', 'contract_rate_rows')
  ) THEN 'a2:' ELSE 'legacy:' END || md5(concat_ws('|',
    'authority_revision_v1',
    p_document.current_source_sha256,
    p_document.current_source_artifact_id::text,
    (SELECT concat_ws(',', a.current_publication_id::text, a.authority_version::text, a.preferred_extraction_id::text)
       FROM public.document_extraction_authority a
      WHERE a.document_id = p_document.id AND a.organization_id = p_document.organization_id),
    (SELECT string_agg(concat_ws(':', g.id::text, g.owner, g.status, (r.generation_id IS NOT NULL)::text), ',' ORDER BY g.id)
       FROM public.source_output_generations g
       LEFT JOIN extraction_authority_private.a2_d1_revoked_generations r ON r.generation_id = g.id
      WHERE g.document_id = p_document.id AND g.organization_id = p_document.organization_id),
    (SELECT string_agg(concat_ws(':', o.id::text, o.is_active::text, o.reviewed_source_sha256), ',' ORDER BY o.id)
       FROM public.document_fact_overrides o
      WHERE o.document_id = p_document.id AND o.organization_id = p_document.organization_id),
    (SELECT string_agg(concat_ws(':', v.id::text, v.review_status, v.reviewed_at::text, v.reviewed_source_sha256), ',' ORDER BY v.id)
       FROM public.document_fact_reviews v
      WHERE v.document_id = p_document.id AND v.organization_id = p_document.organization_id),
    (SELECT string_agg(concat_ws(':', h.id::text, h.status), ',' ORDER BY h.id)
       FROM public.human_fact_assertions h
      WHERE h.source_document_id = p_document.id AND h.organization_id = p_document.organization_id)));
END;
$$;
