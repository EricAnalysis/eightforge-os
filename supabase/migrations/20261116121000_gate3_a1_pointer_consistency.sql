-- Gate 3 A1 pointer consistency. The legacy publisher remains an inner step of
-- the verified wrapper; its standalone transaction cannot commit authority.
SET lock_timeout = '10s';

-- The old backfill has no role in the verified wrapper. Its zero-candidate
-- branch could create an empty authority row and invalidate legacy facts, so
-- retire the callable body even for owner-context sessions.
CREATE OR REPLACE FUNCTION public.backfill_blob_extraction_authority(
  p_document_id uuid,
  p_organization_id uuid,
  p_expected_candidate_ids uuid[],
  p_preferred_extraction_id uuid
) RETURNS TABLE (
  preferred_extraction_id uuid,
  authority_version bigint,
  changed boolean
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'verified A1 publication required; legacy backfill retired'
    USING ERRCODE = '55000';
END;
$$;
REVOKE ALL ON FUNCTION public.backfill_blob_extraction_authority(uuid,uuid,uuid[],uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION extraction_authority_private.require_current_a1_publication()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_final public.document_extraction_authority%ROWTYPE;
BEGIN
  -- This is a deferred check of the FINAL row. The verified wrapper first runs
  -- the legacy inner publisher, then inserts the immutable publication and
  -- updates the pointer in one transaction.
  SELECT * INTO v_final FROM public.document_extraction_authority a
    WHERE a.document_id = NEW.document_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_final.authority_version = 0
     AND v_final.preferred_extraction_id IS NULL
     AND v_final.current_publication_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_final.authority_version <= 0 OR v_final.current_publication_id IS NULL
     OR v_final.preferred_extraction_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.document_extraction_publications p
       WHERE p.id = v_final.current_publication_id
         AND p.document_id = v_final.document_id
         AND p.organization_id = v_final.organization_id
         AND p.authority_version = v_final.authority_version
         AND p.preferred_extraction_id = v_final.preferred_extraction_id
     ) THEN
    RAISE EXCEPTION 'A1 authority pointer, version and preferred extraction require one current publication'
      USING ERRCODE = '55000';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.require_current_a1_publication()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE CONSTRAINT TRIGGER a1_current_publication_consistency
AFTER INSERT OR UPDATE ON public.document_extraction_authority
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.require_current_a1_publication();

-- A version or preferred extraction transition also invalidates the prior
-- generation. A standalone legacy transition is subsequently refused by the
-- deferred consistency check, rolling its invalidation back as well.
CREATE OR REPLACE FUNCTION extraction_authority_private.invalidate_a2_on_a1_advance()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT'
     OR NEW.current_publication_id IS DISTINCT FROM OLD.current_publication_id
     OR NEW.authority_version IS DISTINCT FROM OLD.authority_version
     OR NEW.preferred_extraction_id IS DISTINCT FROM OLD.preferred_extraction_id THEN
    INSERT INTO extraction_authority_private.fact_mutation_guards(transaction_id, document_id)
      VALUES (txid_current(), NEW.document_id) ON CONFLICT DO NOTHING;
    UPDATE public.document_extractions e SET status = 'superseded'
      WHERE e.document_id = NEW.document_id AND e.field_key IS NOT NULL AND e.status = 'active';
    DELETE FROM extraction_authority_private.fact_mutation_guards g
      WHERE g.transaction_id = txid_current() AND g.document_id = NEW.document_id;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER a1_advance_invalidates_a2 ON public.document_extraction_authority;
CREATE TRIGGER a1_advance_invalidates_a2
AFTER INSERT OR UPDATE OF current_publication_id, authority_version, preferred_extraction_id
ON public.document_extraction_authority
FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.invalidate_a2_on_a1_advance();

CREATE OR REPLACE FUNCTION public.read_a2_current_document_facts(
  p_organization_id uuid,p_document_id uuid
) RETURNS TABLE (
  publication_status text,publication_id uuid,generation_id uuid,fact_id uuid,
  field_key text,field_type text,field_value_text text,field_value_number numeric,
  field_value_date date,field_value_boolean boolean,source text,confidence numeric,
  data jsonb,created_by uuid,fact_created_at timestamptz
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH owned AS (
    SELECT d.id FROM public.documents d WHERE d.id = p_document_id
      AND d.organization_id = p_organization_id AND auth.role() = 'service_role'
  ), current_a1 AS (
    SELECT a.current_publication_id AS id,
      (p.id IS NOT NULL AND a.authority_version = p.authority_version
       AND a.preferred_extraction_id = p.preferred_extraction_id) AS consistent
    FROM public.document_extraction_authority a
    JOIN owned d ON d.id = a.document_id
    LEFT JOIN public.document_extraction_publications p
      ON p.id = a.current_publication_id AND p.document_id = a.document_id
       AND p.organization_id = a.organization_id
    WHERE a.organization_id = p_organization_id
  ), current_a2 AS (
    SELECT g.id,g.status FROM public.source_output_generations g
      JOIN current_a1 a ON a.id = g.publication_id AND a.consistent
      WHERE g.organization_id = p_organization_id AND g.document_id = p_document_id
        AND g.owner = 'normalization' ORDER BY g.created_at DESC LIMIT 1
  ), state AS (
    SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM owned) THEN 'not_found'
      WHEN NOT EXISTS(SELECT 1 FROM current_a1) THEN 'uninitialized'
      WHEN (SELECT id FROM current_a1) IS NULL THEN 'pending'
      WHEN NOT coalesce((SELECT consistent FROM current_a1),false) THEN 'stale'
      WHEN EXISTS(SELECT 1 FROM current_a2) THEN (SELECT status FROM current_a2)
      WHEN EXISTS(SELECT 1 FROM public.source_output_generations g
        WHERE g.organization_id=p_organization_id AND g.document_id=p_document_id
          AND g.owner='normalization') THEN 'stale'
      ELSE 'pending' END AS status
  )
  SELECT s.status,(SELECT id FROM current_a1),(SELECT id FROM current_a2),
    e.id,e.field_key,e.field_type,e.field_value_text,e.field_value_number,
    e.field_value_date,e.field_value_boolean,e.source,e.confidence,e.data,e.created_by,e.created_at
  FROM state s LEFT JOIN public.document_extractions e ON s.status = 'complete'
    AND e.document_id = p_document_id AND e.organization_id = p_organization_id
    AND e.source_generation_id = (SELECT id FROM current_a2)
    AND e.status = 'active' AND e.field_key IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.read_a2_current_document_facts(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_a2_current_document_facts(uuid,uuid) TO service_role;

RESET lock_timeout;
