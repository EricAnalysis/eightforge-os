-- V1 authority final closure (independent re-audit 2026-11-24, Audits B and D).
--
-- B. Human decisions become source-bound. A fact override or fact review now
--    records the source it was reviewed against: the document's current A1
--    publication (preferred) or, for a document without one, its latest
--    verified source artifact. Readers serve a decision only while the
--    document's current source has the same SHA-256 (identical bytes:
--    re-extraction, retry or an identical re-upload keep it applicable;
--    changed contents do not). Additive columns only; history is kept.
--    Existing rows are bound only where the source in force when the decision
--    was made is still the current source ('in_force_at_review'); every other
--    existing row stays unbound and is held out of current authority until
--    expressly re-approved.
--
-- D. Authority-changing writes are atomic with their journal. One function per
--    mutation (correction, review, precedence) locks the document rows in the
--    A1 publisher's order (documents FOR UPDATE), checks the expected
--    predecessor or decision state, applies the change and appends the
--    activity_events record in the same transaction. Retries are idempotent by
--    request id. Direct writes outside these functions are closed: the
--    override and review tables lose INSERT/UPDATE for anon and authenticated,
--    and a trigger refuses any change of a document's authority fields by
--    anon or authenticated callers.
--
-- No role or permission tier is added: the functions are SECURITY DEFINER
-- (the A1 publisher's pattern), executable by service_role only, and called by
-- the server after the existing authenticated-organization check.
SET lock_timeout = '10s';

-- ── B. Source binding columns ──────────────────────────────────────────────
ALTER TABLE public.document_fact_overrides
  ADD COLUMN reviewed_source_sha256 text
    CONSTRAINT document_fact_overrides_reviewed_sha_check
    CHECK (reviewed_source_sha256 IS NULL OR reviewed_source_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN reviewed_source_artifact_id uuid,
  ADD COLUMN reviewed_publication_id uuid,
  ADD COLUMN source_binding_origin text
    CONSTRAINT document_fact_overrides_binding_origin_check
    CHECK (source_binding_origin IS NULL OR source_binding_origin IN ('reviewed', 'in_force_at_review')),
  ADD COLUMN request_id text;
CREATE UNIQUE INDEX document_fact_overrides_request_unique
  ON public.document_fact_overrides (document_id, request_id) WHERE request_id IS NOT NULL;

ALTER TABLE public.document_fact_reviews
  ADD COLUMN reviewed_source_sha256 text
    CONSTRAINT document_fact_reviews_reviewed_sha_check
    CHECK (reviewed_source_sha256 IS NULL OR reviewed_source_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN reviewed_source_artifact_id uuid,
  ADD COLUMN reviewed_publication_id uuid,
  ADD COLUMN source_binding_origin text
    CONSTRAINT document_fact_reviews_binding_origin_check
    CHECK (source_binding_origin IS NULL OR source_binding_origin IN ('reviewed', 'in_force_at_review')),
  ADD COLUMN request_id text;
CREATE UNIQUE INDEX document_fact_reviews_request_unique
  ON public.document_fact_reviews (document_id, request_id) WHERE request_id IS NOT NULL;

-- The document's current source identity: its current A1 publication, else its
-- latest verified source artifact.
CREATE FUNCTION extraction_authority_private.document_current_source(p_organization_id uuid, p_document_id uuid)
RETURNS TABLE (source_sha256 text, source_artifact_id uuid, publication_id uuid)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT x.source_sha256, x.source_artifact_id, x.publication_id FROM (
    SELECT p.source_sha256, p.source_artifact_id, p.id AS publication_id, 0 AS rank
      FROM public.document_extraction_authority a
      JOIN public.document_extraction_publications p ON p.id = a.current_publication_id
     WHERE a.document_id = p_document_id AND a.organization_id = p_organization_id
    UNION ALL
    SELECT s.source_sha256, s.id, NULL::uuid, 1 FROM (
      SELECT sa.source_sha256, sa.id FROM public.extraction_source_artifacts sa
       WHERE sa.source_document_id = p_document_id AND sa.organization_id = p_organization_id
       ORDER BY sa.created_at DESC, sa.id DESC LIMIT 1) s
  ) x ORDER BY x.rank LIMIT 1
$$;

-- The source in force when a decision was made (publication history first).
CREATE FUNCTION extraction_authority_private.document_source_in_force_at(
  p_organization_id uuid, p_document_id uuid, p_at timestamptz
) RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(
    (SELECT p.source_sha256 FROM public.document_extraction_publications p
      WHERE p.document_id = p_document_id AND p.organization_id = p_organization_id AND p.published_at <= p_at
      ORDER BY p.published_at DESC, p.authority_version DESC LIMIT 1),
    (SELECT sa.source_sha256 FROM public.extraction_source_artifacts sa
      WHERE sa.source_document_id = p_document_id AND sa.organization_id = p_organization_id AND sa.created_at <= p_at
      ORDER BY sa.created_at DESC, sa.id DESC LIMIT 1))
$$;

-- Historical binding: only where the source in force at the decision is still
-- the current source. Nothing else is bound; no row is deleted.
UPDATE public.document_fact_overrides o
   SET reviewed_source_sha256 = c.source_sha256,
       reviewed_source_artifact_id = c.source_artifact_id,
       reviewed_publication_id = c.publication_id,
       source_binding_origin = 'in_force_at_review'
  FROM public.documents d
  CROSS JOIN LATERAL extraction_authority_private.document_current_source(d.organization_id, d.id) c
 WHERE d.id = o.document_id AND d.organization_id = o.organization_id
   AND o.reviewed_source_sha256 IS NULL
   AND c.source_sha256 IS NOT NULL
   AND extraction_authority_private.document_source_in_force_at(o.organization_id, o.document_id, o.created_at)
       = c.source_sha256;
UPDATE public.document_fact_reviews r
   SET reviewed_source_sha256 = c.source_sha256,
       reviewed_source_artifact_id = c.source_artifact_id,
       reviewed_publication_id = c.publication_id,
       source_binding_origin = 'in_force_at_review'
  FROM public.documents d
  CROSS JOIN LATERAL extraction_authority_private.document_current_source(d.organization_id, d.id) c
 WHERE d.id = r.document_id AND d.organization_id = r.organization_id
   AND r.reviewed_source_sha256 IS NULL
   AND c.source_sha256 IS NOT NULL
   AND extraction_authority_private.document_source_in_force_at(r.organization_id, r.document_id, r.reviewed_at)
       = c.source_sha256;

-- ── D. Atomic correction ───────────────────────────────────────────────────
-- p_alias_keys: every raw field key that shares the field's canonical key
-- (the effective-fact alias map), so one active assertion exists across
-- aliases. p_expected_active_ids: the active override ids the caller read; a
-- different set means a concurrent change and the call is refused (55000).
CREATE FUNCTION public.apply_document_fact_correction(
  p_organization_id uuid,
  p_document_id uuid,
  p_actor_id uuid,
  p_override_id uuid,
  p_request_id text,
  p_field_key text,
  p_alias_keys text[],
  p_value_json jsonb,
  p_raw_value text,
  p_action_type text,
  p_reason text,
  p_reapprove boolean,
  p_expected_active_ids uuid[],
  p_old_value jsonb,
  p_new_value jsonb
) RETURNS TABLE (override_id uuid, replayed boolean, reviewed_source_sha256 text, supersedes_override_id uuid,
                 value_json jsonb, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_document record;
  v_existing public.document_fact_overrides%ROWTYPE;
  v_source record;
  v_keys text[];
  v_active uuid[];
  v_expected uuid[];
  v_prior public.document_fact_overrides%ROWTYPE;
  v_value jsonb;
  v_count integer;
  v_new public.document_fact_overrides%ROWTYPE;
BEGIN
  IF p_request_id IS NULL OR btrim(p_request_id) = '' OR p_override_id IS NULL OR p_actor_id IS NULL
     OR p_field_key IS NULL OR btrim(p_field_key) = '' OR p_action_type NOT IN ('add', 'correct') THEN
    RAISE EXCEPTION 'invalid correction request' USING ERRCODE = '22023';
  END IF;
  SELECT d.id, d.project_id INTO v_document FROM public.documents d
    WHERE d.id = p_document_id AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501'; END IF;

  SELECT * INTO v_existing FROM public.document_fact_overrides o
    WHERE o.document_id = p_document_id AND o.request_id = p_request_id;
  IF FOUND THEN
    IF v_existing.field_key IS DISTINCT FROM p_field_key OR v_existing.organization_id IS DISTINCT FROM p_organization_id
       OR (NOT coalesce(p_reapprove, false) AND v_existing.value_json IS DISTINCT FROM p_value_json) THEN
      RAISE EXCEPTION 'correction request identity changed' USING ERRCODE = '55000';
    END IF;
    RETURN QUERY SELECT v_existing.id, true, v_existing.reviewed_source_sha256, v_existing.supersedes_override_id,
      v_existing.value_json, v_existing.created_at;
    RETURN;
  END IF;

  SELECT * INTO v_source FROM extraction_authority_private.document_current_source(p_organization_id, p_document_id);
  IF v_source.source_sha256 IS NULL THEN
    RAISE EXCEPTION 'correction requires a current verified source' USING ERRCODE = '55000';
  END IF;

  v_keys := array(SELECT DISTINCT k FROM unnest(coalesce(p_alias_keys, '{}'::text[]) || p_field_key) k WHERE k IS NOT NULL);
  SELECT coalesce(array_agg(o.id ORDER BY o.id), '{}'::uuid[]) INTO v_active
    FROM public.document_fact_overrides o
   WHERE o.organization_id = p_organization_id AND o.document_id = p_document_id
     AND o.is_active AND o.field_key = ANY (v_keys);
  v_expected := array(SELECT x FROM unnest(coalesce(p_expected_active_ids, '{}'::uuid[])) x ORDER BY x);
  IF v_active IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'correction predecessor changed' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO v_prior FROM public.document_fact_overrides o
    WHERE o.id = ANY (v_active) ORDER BY o.created_at DESC, o.id DESC LIMIT 1;

  IF coalesce(p_reapprove, false) THEN
    IF v_prior.id IS NULL THEN RAISE EXCEPTION 'no active correction to re-approve' USING ERRCODE = '22023'; END IF;
    v_value := v_prior.value_json;
  ELSE
    v_value := p_value_json;
  END IF;
  IF v_value IS NULL OR v_value = 'null'::jsonb THEN
    RAISE EXCEPTION 'correction value required' USING ERRCODE = '22023';
  END IF;

  IF cardinality(v_active) > 0 THEN
    UPDATE public.document_fact_overrides o SET is_active = false
     WHERE o.id = ANY (v_active) AND o.is_active;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count <> cardinality(v_active) THEN
      RAISE EXCEPTION 'correction predecessor changed' USING ERRCODE = '55000';
    END IF;
  END IF;

  INSERT INTO public.document_fact_overrides (
    id, organization_id, document_id, field_key, value_json, raw_value, action_type, reason, created_by,
    is_active, supersedes_override_id, reviewed_source_sha256, reviewed_source_artifact_id,
    reviewed_publication_id, source_binding_origin, request_id)
  VALUES (
    p_override_id, p_organization_id, p_document_id, p_field_key, v_value,
    CASE WHEN coalesce(p_reapprove, false) THEN v_prior.raw_value ELSE p_raw_value END,
    p_action_type, p_reason, p_actor_id, true, v_prior.id, v_source.source_sha256,
    v_source.source_artifact_id, v_source.publication_id, 'reviewed', p_request_id)
  RETURNING * INTO v_new;

  INSERT INTO public.activity_events (organization_id, project_id, entity_type, entity_id, event_type,
    old_value, new_value, changed_by)
  VALUES (p_organization_id, v_document.project_id, 'document', p_document_id, 'override_applied',
    p_old_value,
    coalesce(p_new_value, '{}'::jsonb) || jsonb_build_object(
      'override_id', v_new.id, 'field_key', v_new.field_key, 'value_json', v_new.value_json,
      'supersedes_override_id', v_new.supersedes_override_id,
      'superseded_override_ids', to_jsonb(v_active),
      'reapproval', coalesce(p_reapprove, false),
      'reviewed_source_sha256', v_new.reviewed_source_sha256,
      'reviewed_source_artifact_id', v_new.reviewed_source_artifact_id,
      'reviewed_publication_id', v_new.reviewed_publication_id),
    p_actor_id);

  RETURN QUERY SELECT v_new.id, false, v_new.reviewed_source_sha256, v_new.supersedes_override_id,
    v_new.value_json, v_new.created_at;
END;
$$;

-- ── D. Atomic fact review ──────────────────────────────────────────────────
CREATE FUNCTION public.record_document_fact_review(
  p_organization_id uuid,
  p_document_id uuid,
  p_actor_id uuid,
  p_review_id uuid,
  p_request_id text,
  p_field_key text,
  p_review_status text,
  p_reviewed_value_json jsonb,
  p_notes text,
  p_expected_latest_review_id uuid,
  p_event_type text,
  p_old_value jsonb,
  p_new_value jsonb
) RETURNS TABLE (review_id uuid, replayed boolean, reviewed_source_sha256 text, reviewed_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_document record;
  v_existing public.document_fact_reviews%ROWTYPE;
  v_source record;
  v_latest uuid;
  v_new public.document_fact_reviews%ROWTYPE;
BEGIN
  IF p_request_id IS NULL OR btrim(p_request_id) = '' OR p_review_id IS NULL OR p_actor_id IS NULL
     OR p_field_key IS NULL OR btrim(p_field_key) = ''
     OR p_event_type NOT IN ('review_recorded', 'review_correction_applied') THEN
    RAISE EXCEPTION 'invalid review request' USING ERRCODE = '22023';
  END IF;
  SELECT d.id, d.project_id INTO v_document FROM public.documents d
    WHERE d.id = p_document_id AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501'; END IF;

  SELECT * INTO v_existing FROM public.document_fact_reviews r
    WHERE r.document_id = p_document_id AND r.request_id = p_request_id;
  IF FOUND THEN
    IF v_existing.field_key IS DISTINCT FROM p_field_key OR v_existing.review_status IS DISTINCT FROM p_review_status
       OR v_existing.reviewed_value_json IS DISTINCT FROM p_reviewed_value_json THEN
      RAISE EXCEPTION 'review request identity changed' USING ERRCODE = '55000';
    END IF;
    RETURN QUERY SELECT v_existing.id, true, v_existing.reviewed_source_sha256, v_existing.reviewed_at;
    RETURN;
  END IF;

  SELECT * INTO v_source FROM extraction_authority_private.document_current_source(p_organization_id, p_document_id);
  IF v_source.source_sha256 IS NULL THEN
    RAISE EXCEPTION 'review requires a current verified source' USING ERRCODE = '55000';
  END IF;
  SELECT r.id INTO v_latest FROM public.document_fact_reviews r
   WHERE r.organization_id = p_organization_id AND r.document_id = p_document_id AND r.field_key = p_field_key
   ORDER BY r.reviewed_at DESC, r.id DESC LIMIT 1;
  IF v_latest IS DISTINCT FROM p_expected_latest_review_id THEN
    RAISE EXCEPTION 'review predecessor changed' USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.document_fact_reviews (
    id, organization_id, document_id, field_key, review_status, reviewed_value_json, reviewed_by, notes,
    reviewed_source_sha256, reviewed_source_artifact_id, reviewed_publication_id, source_binding_origin, request_id)
  VALUES (
    p_review_id, p_organization_id, p_document_id, p_field_key, p_review_status, p_reviewed_value_json,
    p_actor_id, p_notes, v_source.source_sha256, v_source.source_artifact_id, v_source.publication_id,
    'reviewed', p_request_id)
  RETURNING * INTO v_new;

  INSERT INTO public.activity_events (organization_id, project_id, entity_type, entity_id, event_type,
    old_value, new_value, changed_by)
  VALUES (p_organization_id, v_document.project_id, 'document', p_document_id, p_event_type, p_old_value,
    coalesce(p_new_value, '{}'::jsonb) || jsonb_build_object(
      'review_id', v_new.id, 'reviewed_source_sha256', v_new.reviewed_source_sha256,
      'reviewed_source_artifact_id', v_new.reviewed_source_artifact_id,
      'reviewed_publication_id', v_new.reviewed_publication_id),
    p_actor_id);

  RETURN QUERY SELECT v_new.id, false, v_new.reviewed_source_sha256, v_new.reviewed_at;
END;
$$;

-- ── D. Atomic precedence decision ──────────────────────────────────────────
-- p_expected: [{id, authority_status, operator_override_precedence,
--   precedence_rank, document_subtype}] — the state the decision was computed
--   on; any difference is a concurrent change (55000) and nothing is written.
-- p_updates: [{id, authority_status?, operator_override_precedence?,
--   precedence_rank?, document_subtype?}] — only the named keys are set.
-- p_events: [{entity_type, entity_id, event_type, old_value, new_value}],
--   at least one, appended in the same transaction.
CREATE FUNCTION public.apply_document_precedence_decision(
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

REVOKE ALL ON FUNCTION extraction_authority_private.document_current_source(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.document_source_in_force_at(uuid, uuid, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.apply_document_fact_correction(uuid, uuid, uuid, uuid, text, text, text[], jsonb, text,
  text, text, boolean, uuid[], jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_document_fact_correction(uuid, uuid, uuid, uuid, text, text, text[], jsonb, text,
  text, text, boolean, uuid[], jsonb, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.record_document_fact_review(uuid, uuid, uuid, uuid, text, text, text, jsonb, text,
  uuid, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_document_fact_review(uuid, uuid, uuid, uuid, text, text, text, jsonb, text,
  uuid, text, jsonb, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.apply_document_precedence_decision(uuid, uuid, uuid, jsonb, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_document_precedence_decision(uuid, uuid, uuid, jsonb, jsonb, jsonb)
  TO service_role;

-- ── Closing the direct write boundary ──────────────────────────────────────
REVOKE INSERT, UPDATE ON public.document_fact_overrides FROM anon, authenticated;
REVOKE INSERT, UPDATE ON public.document_fact_reviews FROM anon, authenticated;

CREATE FUNCTION extraction_authority_private.guard_document_authority_fields()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_claim_role text := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role';
BEGIN
  IF (NEW.authority_status, NEW.operator_override_precedence, NEW.precedence_rank, NEW.document_subtype)
       IS DISTINCT FROM (OLD.authority_status, OLD.operator_override_precedence, OLD.precedence_rank, OLD.document_subtype)
     AND (current_user IN ('anon', 'authenticated') OR v_claim_role IN ('anon', 'authenticated')) THEN
    RAISE EXCEPTION 'document authority fields change only through the audited precedence decision'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.guard_document_authority_fields()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER documents_authority_fields_guard
BEFORE UPDATE OF authority_status, operator_override_precedence, precedence_rank, document_subtype
ON public.documents
FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.guard_document_authority_fields();

RESET lock_timeout;
