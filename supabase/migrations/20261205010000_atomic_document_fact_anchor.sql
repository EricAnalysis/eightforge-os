-- ============================================================================
-- MIGRATION: Atomic document fact anchor
-- Date: 2026-12-05
-- Purpose: Project truth review ENG-5 / item 6 (auditability). Recording a
--          human-selected fact anchor (fact anchor or rate-schedule page
--          range) used two separate PostgREST calls, demote-then-insert, and
--          wrote no activity record: a failed insert left the field with no
--          primary anchor, and a success left no audit trail.
--
--          record_document_fact_anchor performs, in one transaction under a
--          document row lock:
--            1. organization scope for the document (and the override, when
--               the anchor belongs to a correction);
--            2. demotion of the prior primary anchor(s) for the same field
--               and override;
--            3. insertion of the new primary anchor;
--            4. an activity_events row naming the new and superseded anchors.
--          Any failure rolls back all four: the prior primary anchor stays
--          primary and no success is reported without the audit row.
--
--          No existing anchor, override or audit row is modified beyond the
--          is_primary demotion the routes already performed. Direct INSERT
--          and UPDATE on document_fact_anchors from anon/authenticated are
--          closed (no browser client writes the table; the service-role
--          routes call this function). SELECT policies are unchanged.
--
-- Provenance: claude/project-truth-corrective cf3e448 (items 5-6).
-- Deployment: the anchor routes call this function; apply this migration
--          before or with the application release, or anchor writes
--          return 503 (PGRST202) until it is applied.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.record_document_fact_anchor(
  p_organization_id uuid,
  p_document_id uuid,
  p_actor_id uuid,
  p_field_key text,
  p_override_id uuid,
  p_anchor_type text,
  p_start_page integer,
  p_end_page integer,
  p_snippet text,
  p_quote_text text,
  p_rect_json jsonb,
  p_anchor_json jsonb,
  p_reset_anchor_types text[]
) RETURNS SETOF public.document_fact_anchors
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_document record;
  v_superseded uuid[];
  v_new public.document_fact_anchors%ROWTYPE;
BEGIN
  IF p_organization_id IS NULL OR p_document_id IS NULL OR p_actor_id IS NULL
     OR p_field_key IS NULL OR btrim(p_field_key) = ''
     OR p_anchor_type IS NULL OR p_anchor_type NOT IN ('text', 'region', 'page_range', 'table_region')
     OR p_start_page IS NULL OR p_start_page < 1
     OR p_end_page IS NULL OR p_end_page < p_start_page THEN
    RAISE EXCEPTION 'invalid anchor request' USING ERRCODE = '22023';
  END IF;

  SELECT d.id, d.project_id INTO v_document FROM public.documents d
    WHERE d.id = p_document_id AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501'; END IF;

  IF p_override_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.document_fact_overrides o
     WHERE o.id = p_override_id AND o.organization_id = p_organization_id AND o.document_id = p_document_id
  ) THEN
    RAISE EXCEPTION 'override outside document' USING ERRCODE = '42501';
  END IF;

  WITH demoted AS (
    UPDATE public.document_fact_anchors a SET is_primary = false
     WHERE a.organization_id = p_organization_id
       AND a.document_id = p_document_id
       AND a.field_key = p_field_key
       AND a.override_id IS NOT DISTINCT FROM p_override_id
       AND a.is_primary
       AND (p_reset_anchor_types IS NULL OR a.anchor_type = ANY (p_reset_anchor_types))
    RETURNING a.id
  )
  SELECT coalesce(array_agg(id ORDER BY id), '{}'::uuid[]) INTO v_superseded FROM demoted;

  INSERT INTO public.document_fact_anchors (
    organization_id, document_id, field_key, override_id, anchor_type, page_number, start_page, end_page,
    snippet, quote_text, rect_json, anchor_json, created_by, is_primary)
  VALUES (
    p_organization_id, p_document_id, p_field_key, p_override_id, p_anchor_type, p_start_page, p_start_page,
    p_end_page, p_snippet, p_quote_text, p_rect_json, p_anchor_json, p_actor_id, true)
  RETURNING * INTO v_new;

  INSERT INTO public.activity_events (organization_id, project_id, entity_type, entity_id, event_type,
    old_value, new_value, changed_by)
  VALUES (p_organization_id, v_document.project_id, 'document', p_document_id, 'updated',
    jsonb_build_object('kind', 'fact_anchor_recorded', 'superseded_anchor_ids', to_jsonb(v_superseded)),
    jsonb_build_object(
      'kind', 'fact_anchor_recorded',
      'anchor_id', v_new.id,
      'field_key', v_new.field_key,
      'override_id', v_new.override_id,
      'anchor_type', v_new.anchor_type,
      'start_page', v_new.start_page,
      'end_page', v_new.end_page,
      'superseded_anchor_ids', to_jsonb(v_superseded)),
    p_actor_id);

  RETURN NEXT v_new;
END;
$$;

REVOKE ALL ON FUNCTION public.record_document_fact_anchor(uuid, uuid, uuid, text, uuid, text, integer, integer,
  text, text, jsonb, jsonb, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_document_fact_anchor(uuid, uuid, uuid, text, uuid, text, integer, integer,
  text, text, jsonb, jsonb, text[]) TO service_role;

-- ── Closing the direct write boundary ──────────────────────────────────────
REVOKE INSERT, UPDATE ON public.document_fact_anchors FROM anon, authenticated;
