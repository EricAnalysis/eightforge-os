-- Governing source availability for cross-document ceiling applicability.
--
-- 20261128010000's read_contract_ceiling_qualifications returned only the
-- qualifying sentences of documents whose current read was complete, partial
-- or pending review. A document whose current generation was stale (revoked),
-- failed, never published or otherwise not serviceable returned nothing, which
-- is indistinguishable from a document that does not qualify the ceiling. The
-- application resolver then treated an eligible governing amendment in that
-- state as having no effect and restored the base ceiling.
--
-- The read now also returns one row per primary document whose current read is
-- not serviceable, with availability 'unavailable', its status, and no sentence
-- (its text is never used as authority). Whether that document governs is still
-- decided only by the application precedence resolver; a detached, supplemental,
-- archived, superseded or otherwise non-governing document is unaffected.
--
-- Read-only; no verdict, revocation, grant scope or schema change. The return
-- type gains two columns, so the function is dropped and re-created with the
-- same service_role-only grant.
SET lock_timeout = '10s';

DROP FUNCTION public.read_contract_ceiling_qualifications(uuid, uuid);

CREATE FUNCTION public.read_contract_ceiling_qualifications(p_organization_id uuid, p_project_id uuid)
RETURNS TABLE (document_id uuid, publication_id uuid, generation_id uuid, page_number integer, sentence text,
               availability text, generation_status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH reads AS (
    -- The scoped project reader's own selection: current publication, primary
    -- source only (a duplicate representation contributes nothing).
    SELECT DISTINCT r.document_id, r.publication_id, r.generation_id, r.publication_status
      FROM public.read_a2_scoped_project_facts(p_organization_id, p_project_id) r
     WHERE r.project_status = 'read' AND r.document_id IS NOT NULL
       AND r.duplicate_of_document_id IS NULL AND r.coverage_source = 'a2_normalization'
  ), serviceable AS (
    -- A current publication with an A2 generation: its source text is A1
    -- evidence whatever the generation's completeness.
    SELECT * FROM reads r
     WHERE r.publication_id IS NOT NULL
       AND r.publication_status IN ('complete', 'evidence_qualified_partial', 'pending_evidence_review')
  )
  SELECT c.document_id, c.publication_id, c.generation_id,
         (SELECT (pg.value->>'page_number')::integer
            FROM jsonb_array_elements(p.preferred_payload_snapshot #> '{extraction,evidence_v1,page_text}') pg(value)
           WHERE (pg.value->>'page_number') ~ '^[0-9]+$'
             AND strpos(extraction_authority_private.a2_final_unwrap(pg.value->>'text'), left(s.sentence, 60)) > 0
           ORDER BY (pg.value->>'page_number')::integer LIMIT 1),
         s.sentence, 'current'::text, c.publication_status
    FROM serviceable c
    JOIN public.document_extraction_publications p ON p.id = c.publication_id
      AND p.document_id = c.document_id AND p.organization_id = p_organization_id
    CROSS JOIN LATERAL extraction_authority_private.a2_final_document_sentences(p.preferred_payload_snapshot)
      WITH ORDINALITY AS s(sentence, ordinal)
   WHERE extraction_authority_private.a2_final_base_ceiling_qualification(s.sentence)
  UNION ALL
  -- [20261128030000] Present but not serviceable (stale, failed, uninitialized,
  -- shadow, nonserving): its authority cannot be determined.
  SELECT r.document_id, r.publication_id, r.generation_id, NULL::integer, NULL::text,
         'unavailable'::text, r.publication_status
    FROM reads r
   WHERE NOT EXISTS (SELECT 1 FROM serviceable s WHERE s.document_id = r.document_id)
  ORDER BY 1, 6, 5
$$;
REVOKE ALL ON FUNCTION public.read_contract_ceiling_qualifications(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_contract_ceiling_qualifications(uuid, uuid) TO service_role;

RESET lock_timeout;
