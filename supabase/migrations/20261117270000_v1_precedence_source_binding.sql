-- V1 authority closure, owner decision 2026-11-24: a manual precedence rank is
-- source-bound, under the same source-identity rule as human corrections
-- (20261117260000_v1_source_bound_atomic_authority.sql).
--
-- * A manual rank / operator override records the source it was set against:
--   extraction_authority_private.document_current_source (the current A1
--   publication, else the latest source artifact). The audited decision RPC
--   (apply_document_precedence_decision) binds it; nothing else can.
-- * Same source identity (reprocessing, a new publication or an identical-byte
--   upload over the same SHA-256) keeps the rank.
-- * A changed source identity retires the rank's governing effect in the same
--   transaction as the write that changed it (a new source artifact or a new
--   current publication): override and rank are cleared and the previous rank,
--   override and bound source are kept in the activity journal
--   (document_precedence_changed, reason source_replaced). The replacement
--   source gets a manual rank only through a new decision.
-- * Existing ranks: bound only where every recorded source identity of the
--   document (all artifacts and publications) is the current one, so the
--   source cannot have changed since the rank; any other rank is retired the
--   same way (reason source_history_unverifiable), never silently kept.
-- * Ranking never makes a reference-only, superseded or archived document
--   govern: that is the shared family predicate, unchanged here.
-- Additive column; no role, permission tier or new event type.

SET lock_timeout = '5s';

ALTER TABLE public.documents
  ADD COLUMN precedence_source_sha256 text
    CONSTRAINT documents_precedence_source_sha256_check
    CHECK (precedence_source_sha256 IS NULL OR precedence_source_sha256 ~ '^[0-9a-f]{64}$');

COMMENT ON COLUMN public.documents.precedence_source_sha256 IS
  'Source SHA-256 the manual precedence rank / operator override was set against (document_current_source); '
  'a rank whose bound source is no longer current is retired.';

-- Retire a manual rank whose bound source is no longer the current source.
-- No-op for an unranked document or a rank bound to the current source.
CREATE FUNCTION extraction_authority_private.retire_stale_precedence(
  p_organization_id uuid, p_document_id uuid, p_reason text, p_origin text, p_reference uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_doc record;
  v_current text;
BEGIN
  -- Cheap unlocked check first: most source writes touch unranked documents.
  PERFORM 1 FROM public.documents d
   WHERE d.id = p_document_id AND d.organization_id = p_organization_id
     AND (d.operator_override_precedence OR d.precedence_rank IS NOT NULL);
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT d.id, d.project_id, d.operator_override_precedence, d.precedence_rank, d.precedence_source_sha256
    INTO v_doc FROM public.documents d
   WHERE d.id = p_document_id AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND OR NOT (coalesce(v_doc.operator_override_precedence, false) OR v_doc.precedence_rank IS NOT NULL) THEN
    RETURN false;
  END IF;
  SELECT c.source_sha256 INTO v_current
    FROM extraction_authority_private.document_current_source(p_organization_id, p_document_id) c;
  IF v_doc.precedence_source_sha256 IS NOT DISTINCT FROM v_current THEN RETURN false; END IF;

  UPDATE public.documents d
     SET operator_override_precedence = false, precedence_rank = NULL, precedence_source_sha256 = NULL
   WHERE d.id = p_document_id AND d.organization_id = p_organization_id;
  INSERT INTO public.activity_events (organization_id, project_id, entity_type, entity_id, event_type,
    old_value, new_value, changed_by)
  VALUES (p_organization_id, v_doc.project_id, 'document', p_document_id, 'document_precedence_changed',
    jsonb_build_object(
      'operator_override_precedence', coalesce(v_doc.operator_override_precedence, false),
      'precedence_rank', v_doc.precedence_rank,
      'precedence_source_sha256', v_doc.precedence_source_sha256),
    jsonb_build_object(
      'operator_override_precedence', false,
      'precedence_rank', NULL,
      'precedence_source_sha256', NULL,
      'reason', p_reason,
      'current_source_sha256', v_current,
      'origin', p_origin,
      'origin_reference', p_reference,
      'requires', 'a new manual ranking decision against the current source'),
    NULL);
  RETURN true;
END;
$$;

-- ── The decision RPC binds every rank it sets ──────────────────────────────
-- Same signature and checks as 20261117260000; after applying each update, the
-- document's binding is set to its current source when it carries a manual
-- override or rank, and cleared when it carries neither.
CREATE OR REPLACE FUNCTION public.apply_document_precedence_decision(
  p_organization_id uuid,
  p_project_id uuid,
  p_actor_id uuid,
  p_expected jsonb,
  p_updates jsonb,
  p_events jsonb
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_ids uuid[];
  v_locked integer;
  v_mismatch integer;
  v_update jsonb;
  v_event jsonb;
  v_count integer := 0;
BEGIN
  IF p_actor_id IS NULL OR jsonb_typeof(p_expected) IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_updates) IS DISTINCT FROM 'array' OR jsonb_typeof(p_events) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_events) = 0 THEN
    RAISE EXCEPTION 'invalid precedence decision' USING ERRCODE = '22023';
  END IF;
  v_ids := array(SELECT DISTINCT (e->>'id')::uuid FROM jsonb_array_elements(p_expected || p_updates) e ORDER BY 1);
  PERFORM 1 FROM public.projects p WHERE p.id = p_project_id AND p.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'project outside organization' USING ERRCODE = '42501'; END IF;
  SELECT count(*) INTO v_locked FROM (
    SELECT d.id FROM public.documents d
     WHERE d.id = ANY (v_ids) AND d.organization_id = p_organization_id AND d.project_id = p_project_id
     ORDER BY d.id FOR UPDATE) l;
  IF v_locked <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'precedence decision names documents outside the project' USING ERRCODE = '42501';
  END IF;
  SELECT count(*) INTO v_mismatch FROM jsonb_array_elements(p_expected) e
    JOIN public.documents d ON d.id = (e->>'id')::uuid
   WHERE d.authority_status IS DISTINCT FROM (e->>'authority_status')
      OR d.operator_override_precedence IS DISTINCT FROM coalesce((e->>'operator_override_precedence')::boolean, false)
      OR d.precedence_rank IS DISTINCT FROM (e->>'precedence_rank')::integer
      OR d.document_subtype IS DISTINCT FROM (e->>'document_subtype');
  IF v_mismatch > 0 THEN
    RAISE EXCEPTION 'document precedence changed concurrently' USING ERRCODE = '55000';
  END IF;
  FOR v_update IN SELECT * FROM jsonb_array_elements(p_updates) LOOP
    UPDATE public.documents d SET
      authority_status = CASE WHEN v_update ? 'authority_status' THEN v_update->>'authority_status' ELSE d.authority_status END,
      operator_override_precedence = CASE WHEN v_update ? 'operator_override_precedence'
        THEN coalesce((v_update->>'operator_override_precedence')::boolean, false) ELSE d.operator_override_precedence END,
      precedence_rank = CASE WHEN v_update ? 'precedence_rank' THEN (v_update->>'precedence_rank')::integer ELSE d.precedence_rank END,
      document_subtype = CASE WHEN v_update ? 'document_subtype' THEN v_update->>'document_subtype' ELSE d.document_subtype END
     WHERE d.id = (v_update->>'id')::uuid AND d.organization_id = p_organization_id AND d.project_id = p_project_id;
    -- Source binding: a manual rank or override is bound to the source it was
    -- decided against; a document with neither carries no binding.
    UPDATE public.documents d SET precedence_source_sha256 = CASE
        WHEN coalesce(d.operator_override_precedence, false) OR d.precedence_rank IS NOT NULL
        THEN (SELECT c.source_sha256 FROM extraction_authority_private.document_current_source(p_organization_id, d.id) c)
        ELSE NULL END
     WHERE d.id = (v_update->>'id')::uuid AND d.organization_id = p_organization_id AND d.project_id = p_project_id;
    v_count := v_count + 1;
  END LOOP;
  FOR v_event IN SELECT * FROM jsonb_array_elements(p_events) LOOP
    INSERT INTO public.activity_events (organization_id, project_id, entity_type, entity_id, event_type,
      old_value, new_value, changed_by)
    VALUES (p_organization_id, p_project_id, v_event->>'entity_type', (v_event->>'entity_id')::uuid,
      v_event->>'event_type', v_event->'old_value', v_event->'new_value', p_actor_id);
  END LOOP;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_document_precedence_decision(uuid, uuid, uuid, jsonb, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_document_precedence_decision(uuid, uuid, uuid, jsonb, jsonb, jsonb)
  TO service_role;

-- ── The binding is an authority field ──────────────────────────────────────
CREATE OR REPLACE FUNCTION extraction_authority_private.guard_document_authority_fields()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_claim_role text := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role';
BEGIN
  IF (NEW.authority_status, NEW.operator_override_precedence, NEW.precedence_rank, NEW.document_subtype,
      NEW.precedence_source_sha256)
       IS DISTINCT FROM (OLD.authority_status, OLD.operator_override_precedence, OLD.precedence_rank, OLD.document_subtype,
      OLD.precedence_source_sha256)
     AND (current_user IN ('anon', 'authenticated') OR v_claim_role IN ('anon', 'authenticated')) THEN
    RAISE EXCEPTION 'document authority fields change only through the audited precedence decision'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER documents_authority_fields_guard ON public.documents;
CREATE TRIGGER documents_authority_fields_guard
BEFORE UPDATE OF authority_status, operator_override_precedence, precedence_rank, document_subtype, precedence_source_sha256
ON public.documents
FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.guard_document_authority_fields();

-- ── Historical upgrade ─────────────────────────────────────────────────────
-- Bind an existing rank only where the document's whole recorded source
-- history is the current source identity (or it has no source at all).
UPDATE public.documents d
   SET precedence_source_sha256 = c.source_sha256
  FROM public.documents d0
  CROSS JOIN LATERAL extraction_authority_private.document_current_source(d0.organization_id, d0.id) c
 WHERE d.id = d0.id
   AND (coalesce(d0.operator_override_precedence, false) OR d0.precedence_rank IS NOT NULL)
   AND c.source_sha256 IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM public.extraction_source_artifacts sa
      WHERE sa.source_document_id = d0.id AND sa.organization_id = d0.organization_id
        AND sa.source_sha256 IS DISTINCT FROM c.source_sha256)
   AND NOT EXISTS (
     SELECT 1 FROM public.document_extraction_publications p
      WHERE p.document_id = d0.id AND p.organization_id = d0.organization_id
        AND p.source_sha256 IS DISTINCT FROM c.source_sha256);
-- Every other existing rank over a source is retired with its journal entry.
SELECT extraction_authority_private.retire_stale_precedence(d.organization_id, d.id,
         'source_history_unverifiable', 'upgrade_20261117270000', NULL)
  FROM public.documents d
 WHERE (coalesce(d.operator_override_precedence, false) OR d.precedence_rank IS NOT NULL)
 ORDER BY d.id;

-- ── Source-changing writes retire a stale rank in the same transaction ─────
CREATE FUNCTION extraction_authority_private.retire_precedence_on_source_artifact()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM extraction_authority_private.retire_stale_precedence(
    NEW.organization_id, NEW.source_document_id, 'source_replaced', 'source_artifact', NEW.id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER extraction_source_artifacts_retire_stale_precedence
AFTER INSERT ON public.extraction_source_artifacts
FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.retire_precedence_on_source_artifact();

CREATE FUNCTION extraction_authority_private.retire_precedence_on_publication()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.current_publication_id IS NOT DISTINCT FROM OLD.current_publication_id THEN
    RETURN NULL;
  END IF;
  PERFORM extraction_authority_private.retire_stale_precedence(
    NEW.organization_id, NEW.document_id, 'source_replaced', 'publication', NEW.current_publication_id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER document_extraction_authority_retire_stale_precedence
AFTER INSERT OR UPDATE OF current_publication_id ON public.document_extraction_authority
FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.retire_precedence_on_publication();

REVOKE ALL ON FUNCTION extraction_authority_private.retire_stale_precedence(uuid, uuid, text, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.retire_precedence_on_source_artifact()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.retire_precedence_on_publication()
  FROM PUBLIC, anon, authenticated, service_role;

RESET lock_timeout;
