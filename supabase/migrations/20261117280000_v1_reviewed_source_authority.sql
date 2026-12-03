-- V1 final authority closure (Codex final re-audit B-01, B-02, B-03, D-01A,
-- D-02A, and the shared current-source identity for G-01..G-05).
--
-- 1. Current source identity on the document. documents.current_source_sha256
--    and current_source_artifact_id hold exactly
--    extraction_authority_private.document_current_source (the current A1
--    publication, else the latest source artifact), maintained inside the
--    write that changes it (a new source artifact, a new current publication).
--    Every consumer, including readers that cannot see publications (the
--    browser), compares against this one identity; no consumer computes its
--    own.
-- 2. Reviewed-source intent (B-01). Corrections, reviews and governing
--    precedence decisions carry the source SHA-256 the operator reviewed. The
--    database compares it with the current source under the document lock and
--    refuses a different one (55000, 'reviewed source changed') and a missing
--    one (22023). The current source is never substituted for the reviewed
--    one. The same SHA (reprocessing, identical-byte re-upload) is the same
--    source. Retries replay before the comparison, so a committed request
--    stays idempotent.
-- 3. No source-less fresh governing rank (B-02): a decision that leaves a
--    document with a manual rank or override needs a current source.
-- 4. Protected fields on creation (B-03): an anon/authenticated INSERT cannot
--    initialize authority or source-identity fields.
-- 5. Precedence decisions (D-02A): a request id with a durable receipt (same
--    intent replays, a changed intent under the same id is refused), and the
--    caller's complete decision revision (every project document's authority
--    fields, the project's relationship set) checked inside the transaction.
-- 6. Relationship decisions (D-01A): link / unlink and their mandatory journal
--    entries are one transaction under the same project ordering, with the
--    same reviewed-source, revision and receipt rules. A relationship stays
--    evidence; whether it can govern is still the shared eligibility rule.
-- 7. The rank retirement lock is FOR NO KEY UPDATE, so it does not conflict
--    with the FOR KEY SHARE a concurrent source-artifact insert holds on the
--    same document (the availability risk the audit noted).
-- No role or permission tier. The previous function bodies are kept,
-- unchanged, as private implementations behind the checked public entry points.

SET lock_timeout = '5s';

-- ── 1. Current source identity ─────────────────────────────────────────────
ALTER TABLE public.documents
  ADD COLUMN current_source_sha256 text
    CONSTRAINT documents_current_source_sha256_check
    CHECK (current_source_sha256 IS NULL OR current_source_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN current_source_artifact_id uuid;
COMMENT ON COLUMN public.documents.current_source_sha256 IS
  'extraction_authority_private.document_current_source(): current A1 publication source, else latest source artifact. '
  'Maintained by the source-changing writes; the one current-source identity every consumer compares against.';

CREATE FUNCTION extraction_authority_private.sync_document_current_source(p_organization_id uuid, p_document_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_source record;
BEGIN
  SELECT c.source_sha256, c.source_artifact_id INTO v_source
    FROM extraction_authority_private.document_current_source(p_organization_id, p_document_id) c;
  UPDATE public.documents d
     SET current_source_sha256 = v_source.source_sha256, current_source_artifact_id = v_source.source_artifact_id
   WHERE d.id = p_document_id AND d.organization_id = p_organization_id
     AND (d.current_source_sha256 IS DISTINCT FROM v_source.source_sha256
       OR d.current_source_artifact_id IS DISTINCT FROM v_source.source_artifact_id);
END;
$$;

-- The rank retirement takes FOR NO KEY UPDATE (does not conflict with a
-- concurrent artifact insert's FOR KEY SHARE on the same document).
CREATE OR REPLACE FUNCTION extraction_authority_private.retire_stale_precedence(
  p_organization_id uuid, p_document_id uuid, p_reason text, p_origin text, p_reference uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_doc record;
  v_current text;
BEGIN
  PERFORM 1 FROM public.documents d
   WHERE d.id = p_document_id AND d.organization_id = p_organization_id
     AND (d.operator_override_precedence OR d.precedence_rank IS NOT NULL);
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT d.id, d.project_id, d.operator_override_precedence, d.precedence_rank, d.precedence_source_sha256
    INTO v_doc FROM public.documents d
   WHERE d.id = p_document_id AND d.organization_id = p_organization_id FOR NO KEY UPDATE;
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

CREATE OR REPLACE FUNCTION extraction_authority_private.retire_precedence_on_source_artifact()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM extraction_authority_private.sync_document_current_source(NEW.organization_id, NEW.source_document_id);
  PERFORM extraction_authority_private.retire_stale_precedence(
    NEW.organization_id, NEW.source_document_id, 'source_replaced', 'source_artifact', NEW.id);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION extraction_authority_private.retire_precedence_on_publication()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.current_publication_id IS NOT DISTINCT FROM OLD.current_publication_id THEN
    RETURN NULL;
  END IF;
  PERFORM extraction_authority_private.sync_document_current_source(NEW.organization_id, NEW.document_id);
  PERFORM extraction_authority_private.retire_stale_precedence(
    NEW.organization_id, NEW.document_id, 'source_replaced', 'publication', NEW.current_publication_id);
  RETURN NULL;
END;
$$;

-- ── 4. Protected fields: UPDATE and INSERT ─────────────────────────────────
CREATE OR REPLACE FUNCTION extraction_authority_private.guard_document_authority_fields()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_claim_role text := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role';
  -- coalesce: with no JWT claims v_claim_role is NULL, and NULL IN (...) is NULL, not false.
  v_direct boolean := current_user IN ('anon', 'authenticated');
  v_member boolean := v_direct OR coalesce(v_claim_role IN ('anon', 'authenticated'), false);
  v_source record;
BEGIN
  IF NOT v_member THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.authority_status IS NOT NULL OR coalesce(NEW.operator_override_precedence, false)
       OR NEW.precedence_rank IS NOT NULL OR NEW.document_subtype IS NOT NULL
       OR NEW.precedence_source_sha256 IS NOT NULL OR NEW.current_source_sha256 IS NOT NULL
       OR NEW.current_source_artifact_id IS NOT NULL THEN
      RAISE EXCEPTION 'document authority fields are set only through the audited precedence decision'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.authority_status, NEW.operator_override_precedence, NEW.precedence_rank, NEW.document_subtype,
      NEW.precedence_source_sha256, NEW.current_source_sha256, NEW.current_source_artifact_id)
       IS DISTINCT FROM (OLD.authority_status, OLD.operator_override_precedence, OLD.precedence_rank, OLD.document_subtype,
      OLD.precedence_source_sha256, OLD.current_source_sha256, OLD.current_source_artifact_id) THEN
    -- A member's request reaching the database's own SECURITY DEFINER source
    -- triggers (an upload, a publication) may do exactly two things, each
    -- checked against the derived current source so no caller supplies a
    -- value: record the derived current source, and retire a rank that the
    -- current source no longer matches. A direct member write changes nothing.
    IF NOT v_direct THEN
      SELECT c.source_sha256, c.source_artifact_id INTO v_source
        FROM extraction_authority_private.document_current_source(NEW.organization_id, NEW.id) c;
      IF (NEW.authority_status, NEW.document_subtype) IS NOT DISTINCT FROM (OLD.authority_status, OLD.document_subtype)
         AND ((NEW.current_source_sha256, NEW.current_source_artifact_id)
                IS NOT DISTINCT FROM (OLD.current_source_sha256, OLD.current_source_artifact_id)
              OR (NEW.current_source_sha256, NEW.current_source_artifact_id)
                IS NOT DISTINCT FROM (v_source.source_sha256, v_source.source_artifact_id))
         AND ((NEW.operator_override_precedence, NEW.precedence_rank, NEW.precedence_source_sha256)
                IS NOT DISTINCT FROM (OLD.operator_override_precedence, OLD.precedence_rank, OLD.precedence_source_sha256)
              OR (NOT coalesce(NEW.operator_override_precedence, false) AND NEW.precedence_rank IS NULL
                  AND NEW.precedence_source_sha256 IS NULL
                  AND OLD.precedence_source_sha256 IS DISTINCT FROM v_source.source_sha256)) THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'document authority fields change only through the audited precedence decision'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER documents_authority_fields_guard ON public.documents;
CREATE TRIGGER documents_authority_fields_guard
BEFORE UPDATE OF authority_status, operator_override_precedence, precedence_rank, document_subtype,
  precedence_source_sha256, current_source_sha256, current_source_artifact_id
ON public.documents
FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.guard_document_authority_fields();
CREATE TRIGGER documents_authority_fields_insert_guard
BEFORE INSERT ON public.documents
FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.guard_document_authority_fields();

-- Backfill the current source of every existing document.
UPDATE public.documents d
   SET current_source_sha256 = c.source_sha256, current_source_artifact_id = c.source_artifact_id
  FROM public.documents d0
  CROSS JOIN LATERAL extraction_authority_private.document_current_source(d0.organization_id, d0.id) c
 WHERE d.id = d0.id AND c.source_sha256 IS NOT NULL;

-- ── Durable decision receipts (D-02A) ──────────────────────────────────────
CREATE TABLE public.authority_decision_receipts (
  organization_id uuid NOT NULL,
  request_id text NOT NULL CHECK (btrim(request_id) <> ''),
  decision_kind text NOT NULL CHECK (decision_kind IN ('precedence', 'relationship')),
  project_id uuid NOT NULL,
  request_digest text NOT NULL CHECK (request_digest ~ '^[0-9a-f]{32}$'),
  result jsonb NOT NULL,
  actor_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, request_id)
);
ALTER TABLE public.authority_decision_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.authority_decision_receipts FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE public.authority_decision_receipts IS
  'One durable outcome per precedence / relationship decision request id; written only inside the decision transaction.';

-- ── 2. Reviewed-source check (shared) ──────────────────────────────────────
-- Under the caller's document lock: the reviewed SHA must be present and equal
-- the current source. Returns the current source.
CREATE FUNCTION extraction_authority_private.require_reviewed_source(
  p_organization_id uuid, p_document_id uuid, p_reviewed_source_sha256 text
) RETURNS text LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE v_current text;
BEGIN
  -- No current source: nothing can have been reviewed (55000, as before).
  SELECT c.source_sha256 INTO v_current
    FROM extraction_authority_private.document_current_source(p_organization_id, p_document_id) c;
  IF v_current IS NULL THEN
    RAISE EXCEPTION 'decision requires a current verified source' USING ERRCODE = '55000';
  END IF;
  IF p_reviewed_source_sha256 IS NULL OR p_reviewed_source_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'reviewed source required: the source SHA-256 the operator reviewed' USING ERRCODE = '22023';
  END IF;
  IF v_current <> p_reviewed_source_sha256 THEN
    RAISE EXCEPTION 'reviewed source changed: the document source is no longer the one that was reviewed'
      USING ERRCODE = '55000';
  END IF;
  RETURN v_current;
END;
$$;

-- ── Corrections and reviews: checked entry points ──────────────────────────
ALTER FUNCTION public.apply_document_fact_correction(uuid, uuid, uuid, uuid, text, text, text[], jsonb, text,
  text, text, boolean, uuid[], jsonb, jsonb) SET SCHEMA extraction_authority_private;
ALTER FUNCTION extraction_authority_private.apply_document_fact_correction(uuid, uuid, uuid, uuid, text, text, text[], jsonb,
  text, text, text, boolean, uuid[], jsonb, jsonb) RENAME TO apply_document_fact_correction_bound;
REVOKE ALL ON FUNCTION extraction_authority_private.apply_document_fact_correction_bound(uuid, uuid, uuid, uuid, text, text,
  text[], jsonb, text, text, text, boolean, uuid[], jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;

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
  p_new_value jsonb,
  p_reviewed_source_sha256 text
) RETURNS TABLE (override_id uuid, replayed boolean, reviewed_source_sha256 text, supersedes_override_id uuid,
                 value_json jsonb, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.documents d
    WHERE d.id = p_document_id AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501'; END IF;
  -- A committed request replays its recorded outcome (before the source check).
  IF NOT EXISTS (SELECT 1 FROM public.document_fact_overrides o
                  WHERE o.document_id = p_document_id AND o.request_id = p_request_id) THEN
    PERFORM extraction_authority_private.require_reviewed_source(p_organization_id, p_document_id, p_reviewed_source_sha256);
  END IF;
  RETURN QUERY SELECT * FROM extraction_authority_private.apply_document_fact_correction_bound(
    p_organization_id, p_document_id, p_actor_id, p_override_id, p_request_id, p_field_key, p_alias_keys,
    p_value_json, p_raw_value, p_action_type, p_reason, p_reapprove, p_expected_active_ids, p_old_value,
    coalesce(p_new_value, '{}'::jsonb) || jsonb_build_object('operator_reviewed_source_sha256', p_reviewed_source_sha256));
END;
$$;

ALTER FUNCTION public.record_document_fact_review(uuid, uuid, uuid, uuid, text, text, text, jsonb, text,
  uuid, text, jsonb, jsonb) SET SCHEMA extraction_authority_private;
ALTER FUNCTION extraction_authority_private.record_document_fact_review(uuid, uuid, uuid, uuid, text, text, text, jsonb,
  text, uuid, text, jsonb, jsonb) RENAME TO record_document_fact_review_bound;
REVOKE ALL ON FUNCTION extraction_authority_private.record_document_fact_review_bound(uuid, uuid, uuid, uuid, text, text,
  text, jsonb, text, uuid, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;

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
  p_new_value jsonb,
  p_reviewed_source_sha256 text
) RETURNS TABLE (review_id uuid, replayed boolean, reviewed_source_sha256 text, reviewed_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.documents d
    WHERE d.id = p_document_id AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.document_fact_reviews r
                  WHERE r.document_id = p_document_id AND r.request_id = p_request_id) THEN
    PERFORM extraction_authority_private.require_reviewed_source(p_organization_id, p_document_id, p_reviewed_source_sha256);
  END IF;
  RETURN QUERY SELECT * FROM extraction_authority_private.record_document_fact_review_bound(
    p_organization_id, p_document_id, p_actor_id, p_review_id, p_request_id, p_field_key, p_review_status,
    p_reviewed_value_json, p_notes, p_expected_latest_review_id, p_event_type, p_old_value,
    coalesce(p_new_value, '{}'::jsonb) || jsonb_build_object('operator_reviewed_source_sha256', p_reviewed_source_sha256));
END;
$$;

-- ── Decision revision (shared) ─────────────────────────────────────────────
-- The caller's complete view: every project document's authority fields and
-- the project's relationship ids. Any difference is a concurrent change.
CREATE FUNCTION extraction_authority_private.require_project_decision_revision(
  p_organization_id uuid, p_project_id uuid, p_expected_documents jsonb, p_expected_relationship_ids uuid[]
) RETURNS void LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE v_mismatch integer; v_relationships uuid[];
BEGIN
  IF jsonb_typeof(p_expected_documents) IS DISTINCT FROM 'array' OR p_expected_relationship_ids IS NULL THEN
    RAISE EXCEPTION 'decision revision required' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO v_mismatch FROM (
    SELECT d.id, d.authority_status, coalesce(d.operator_override_precedence, false) AS o, d.precedence_rank, d.document_subtype
      FROM public.documents d WHERE d.organization_id = p_organization_id AND d.project_id = p_project_id
    EXCEPT
    SELECT (e->>'id')::uuid, e->>'authority_status', coalesce((e->>'operator_override_precedence')::boolean, false),
           (e->>'precedence_rank')::integer, e->>'document_subtype'
      FROM jsonb_array_elements(p_expected_documents) e) diff;
  IF v_mismatch > 0 OR (SELECT count(*) FROM public.documents d
                         WHERE d.organization_id = p_organization_id AND d.project_id = p_project_id)
                       <> jsonb_array_length(p_expected_documents) THEN
    RAISE EXCEPTION 'document precedence changed concurrently' USING ERRCODE = '55000';
  END IF;
  v_relationships := array(SELECT r.id FROM public.document_relationships r
                            WHERE r.organization_id = p_organization_id AND r.project_id = p_project_id ORDER BY r.id);
  IF v_relationships IS DISTINCT FROM array(SELECT x FROM unnest(p_expected_relationship_ids) x ORDER BY x) THEN
    RAISE EXCEPTION 'document relationships changed concurrently' USING ERRCODE = '55000';
  END IF;
END;
$$;

-- A prior receipt for the same request: same digest replays, another is refused.
CREATE FUNCTION extraction_authority_private.decision_receipt(
  p_organization_id uuid, p_request_id text, p_kind text, p_digest text
) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE v record;
BEGIN
  SELECT * INTO v FROM public.authority_decision_receipts r
   WHERE r.organization_id = p_organization_id AND r.request_id = p_request_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v.decision_kind <> p_kind OR v.request_digest <> p_digest THEN
    RAISE EXCEPTION 'decision request identity changed' USING ERRCODE = '55000';
  END IF;
  RETURN v.result;
END;
$$;

-- ── Precedence decisions: checked entry point ──────────────────────────────
ALTER FUNCTION public.apply_document_precedence_decision(uuid, uuid, uuid, jsonb, jsonb, jsonb)
  SET SCHEMA extraction_authority_private;
ALTER FUNCTION extraction_authority_private.apply_document_precedence_decision(uuid, uuid, uuid, jsonb, jsonb, jsonb)
  RENAME TO apply_document_precedence_decision_bound;
REVOKE ALL ON FUNCTION extraction_authority_private.apply_document_precedence_decision_bound(uuid, uuid, uuid, jsonb, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- p_intent: the operator's request as sent (action and its arguments); the
-- receipt is keyed on it and the caller's view, never on the server-computed
-- update, so a retried move replays instead of moving again.
-- p_reviewed_sources: {document_id: reviewed sha256}; required for every
-- document the decision leaves with a manual rank or override.
CREATE FUNCTION public.apply_document_precedence_decision(
  p_organization_id uuid,
  p_project_id uuid,
  p_actor_id uuid,
  p_request_id text,
  p_intent jsonb,
  p_expected jsonb,
  p_updates jsonb,
  p_events jsonb,
  p_expected_documents jsonb,
  p_expected_relationship_ids uuid[],
  p_reviewed_sources jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_digest text;
  v_prior jsonb;
  v_ids uuid[];
  v_locked integer;
  v_update jsonb;
  v_doc record;
  v_ranked boolean;
  v_key text;
  v_count integer;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_request_id IS NULL OR btrim(p_request_id) = ''
     OR jsonb_typeof(p_intent) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_updates) IS DISTINCT FROM 'array' OR jsonb_typeof(coalesce(p_reviewed_sources, '{}'::jsonb)) <> 'object' THEN
    RAISE EXCEPTION 'invalid precedence decision' USING ERRCODE = '22023';
  END IF;
  v_digest := md5(jsonb_build_array(p_project_id, p_intent, p_expected_documents,
    to_jsonb(array(SELECT x FROM unnest(p_expected_relationship_ids) x ORDER BY x)), p_reviewed_sources)::text);
  -- Same project ordering as the decision body: project, then documents by id.
  PERFORM 1 FROM public.projects p WHERE p.id = p_project_id AND p.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'project outside organization' USING ERRCODE = '42501'; END IF;
  v_prior := extraction_authority_private.decision_receipt(p_organization_id, p_request_id, 'precedence', v_digest);
  IF v_prior IS NOT NULL THEN RETURN v_prior || jsonb_build_object('replayed', true); END IF;

  v_ids := array(SELECT DISTINCT (e->>'id')::uuid FROM jsonb_array_elements(coalesce(p_expected, '[]') || p_updates) e
    UNION SELECT k::uuid FROM jsonb_object_keys(coalesce(p_reviewed_sources, '{}'::jsonb)) k ORDER BY 1);
  SELECT count(*) INTO v_locked FROM (
    SELECT d.id FROM public.documents d
     WHERE d.id = ANY (v_ids) AND d.organization_id = p_organization_id AND d.project_id = p_project_id
     ORDER BY d.id FOR UPDATE) l;
  IF v_locked <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'precedence decision names documents outside the project' USING ERRCODE = '42501';
  END IF;
  PERFORM extraction_authority_private.require_project_decision_revision(
    p_organization_id, p_project_id, p_expected_documents, p_expected_relationship_ids);

  -- B-01 / B-02: every document the decision leaves with a manual rank or
  -- override must have been reviewed on its current source.
  FOR v_update IN SELECT * FROM jsonb_array_elements(p_updates) LOOP
    SELECT d.operator_override_precedence, d.precedence_rank INTO v_doc FROM public.documents d
     WHERE d.id = (v_update->>'id')::uuid;
    v_ranked := CASE WHEN v_update ? 'operator_override_precedence'
                     THEN coalesce((v_update->>'operator_override_precedence')::boolean, false)
                     ELSE coalesce(v_doc.operator_override_precedence, false) END
             OR CASE WHEN v_update ? 'precedence_rank' THEN v_update->'precedence_rank' <> 'null'::jsonb
                     ELSE v_doc.precedence_rank IS NOT NULL END;
    IF v_ranked THEN
      PERFORM extraction_authority_private.require_reviewed_source(
        p_organization_id, (v_update->>'id')::uuid, p_reviewed_sources->>(v_update->>'id'));
    END IF;
  END LOOP;

  v_count := extraction_authority_private.apply_document_precedence_decision_bound(
    p_organization_id, p_project_id, p_actor_id, coalesce(p_expected, '[]'), p_updates,
    (SELECT jsonb_agg(e || jsonb_build_object('new_value', coalesce(e->'new_value', '{}'::jsonb)
       || jsonb_build_object('request_id', p_request_id, 'operator_reviewed_sources', coalesce(p_reviewed_sources, '{}'::jsonb))))
       FROM jsonb_array_elements(p_events) e));
  v_result := jsonb_build_object('updated', v_count);
  INSERT INTO public.authority_decision_receipts (organization_id, request_id, decision_kind, project_id, request_digest,
    result, actor_id)
  VALUES (p_organization_id, p_request_id, 'precedence', p_project_id, v_digest, v_result, p_actor_id);
  RETURN v_result || jsonb_build_object('replayed', false);
END;
$$;

-- ── Relationship decisions (D-01A) ─────────────────────────────────────────
-- p_action 'link': p_relationship {source_document_id, target_document_id,
-- relationship_type}; an existing identical edge is 'unchanged' (no journal).
-- p_action 'unlink': p_relationship {id}. p_events: the journal entries for a
-- change (relationship event and any resulting governing changes), written in
-- this transaction; at least one is required when something changes.
CREATE FUNCTION public.apply_document_relationship_decision(
  p_organization_id uuid,
  p_project_id uuid,
  p_actor_id uuid,
  p_request_id text,
  p_action text,
  p_relationship jsonb,
  p_expected_documents jsonb,
  p_expected_relationship_ids uuid[],
  p_reviewed_sources jsonb,
  p_events jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_digest text;
  v_prior jsonb;
  v_source uuid;
  v_target uuid;
  v_type text;
  v_existing record;
  v_id uuid;
  v_locked integer;
  v_endpoint uuid;
  v_event jsonb;
  v_result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_request_id IS NULL OR btrim(p_request_id) = '' OR p_action NOT IN ('link', 'unlink')
     OR jsonb_typeof(p_relationship) IS DISTINCT FROM 'object' OR jsonb_typeof(p_events) IS DISTINCT FROM 'array'
     OR jsonb_typeof(coalesce(p_reviewed_sources, '{}'::jsonb)) <> 'object' THEN
    RAISE EXCEPTION 'invalid relationship decision' USING ERRCODE = '22023';
  END IF;
  v_digest := md5(jsonb_build_array(p_project_id, p_action, p_relationship, p_expected_documents,
    to_jsonb(array(SELECT x FROM unnest(p_expected_relationship_ids) x ORDER BY x)), p_reviewed_sources)::text);
  PERFORM 1 FROM public.projects p WHERE p.id = p_project_id AND p.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'project outside organization' USING ERRCODE = '42501'; END IF;
  v_prior := extraction_authority_private.decision_receipt(p_organization_id, p_request_id, 'relationship', v_digest);
  IF v_prior IS NOT NULL THEN RETURN v_prior || jsonb_build_object('replayed', true); END IF;

  IF p_action = 'link' THEN
    v_source := (p_relationship->>'source_document_id')::uuid;
    v_target := (p_relationship->>'target_document_id')::uuid;
    v_type := p_relationship->>'relationship_type';
    IF v_source IS NULL OR v_target IS NULL OR v_source = v_target OR v_type IS NULL OR btrim(v_type) = '' THEN
      RAISE EXCEPTION 'invalid relationship' USING ERRCODE = '22023';
    END IF;
  ELSE
    SELECT r.* INTO v_existing FROM public.document_relationships r
     WHERE r.id = (p_relationship->>'id')::uuid AND r.organization_id = p_organization_id AND r.project_id = p_project_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'relationship not found' USING ERRCODE = 'P0002'; END IF;
    v_source := v_existing.source_document_id;
    v_target := v_existing.target_document_id;
    v_type := v_existing.relationship_type;
  END IF;

  SELECT count(*) INTO v_locked FROM (
    SELECT d.id FROM public.documents d
     WHERE d.id IN (v_source, v_target) AND d.organization_id = p_organization_id AND d.project_id = p_project_id
     ORDER BY d.id FOR UPDATE) l;
  IF v_locked <> 2 THEN
    RAISE EXCEPTION 'related documents must belong to the project' USING ERRCODE = '42501';
  END IF;
  PERFORM extraction_authority_private.require_project_decision_revision(
    p_organization_id, p_project_id, p_expected_documents, p_expected_relationship_ids);
  FOREACH v_endpoint IN ARRAY ARRAY[v_source, v_target] LOOP
    PERFORM extraction_authority_private.require_reviewed_source(
      p_organization_id, v_endpoint, p_reviewed_sources->>v_endpoint::text);
  END LOOP;

  IF p_action = 'link' THEN
    SELECT r.id INTO v_id FROM public.document_relationships r
     WHERE r.project_id = p_project_id AND r.source_document_id = v_source AND r.target_document_id = v_target
       AND r.relationship_type = v_type;
    IF v_id IS NOT NULL THEN
      v_result := jsonb_build_object('relationship_id', v_id, 'changed', false);
    ELSE
      INSERT INTO public.document_relationships (organization_id, project_id, source_document_id, target_document_id,
        relationship_type, created_by)
      VALUES (p_organization_id, p_project_id, v_source, v_target, v_type, p_actor_id)
      RETURNING id INTO v_id;
      v_result := jsonb_build_object('relationship_id', v_id, 'changed', true);
    END IF;
  ELSE
    DELETE FROM public.document_relationships r WHERE r.id = v_existing.id;
    v_result := jsonb_build_object('relationship_id', v_existing.id, 'changed', true);
  END IF;

  IF (v_result->>'changed')::boolean THEN
    IF jsonb_array_length(p_events) = 0 THEN
      RAISE EXCEPTION 'a relationship change requires its journal entry' USING ERRCODE = '22023';
    END IF;
    FOR v_event IN SELECT * FROM jsonb_array_elements(p_events) LOOP
      INSERT INTO public.activity_events (organization_id, project_id, entity_type, entity_id, event_type,
        old_value, new_value, changed_by)
      VALUES (p_organization_id, p_project_id, v_event->>'entity_type', (v_event->>'entity_id')::uuid,
        v_event->>'event_type', v_event->'old_value',
        coalesce(v_event->'new_value', '{}'::jsonb) || jsonb_build_object('relationship_id', v_result->>'relationship_id',
          'request_id', p_request_id, 'operator_reviewed_sources', coalesce(p_reviewed_sources, '{}'::jsonb)),
        p_actor_id);
    END LOOP;
  END IF;
  INSERT INTO public.authority_decision_receipts (organization_id, request_id, decision_kind, project_id, request_digest,
    result, actor_id)
  VALUES (p_organization_id, p_request_id, 'relationship', p_project_id, v_digest, v_result, p_actor_id);
  RETURN v_result || jsonb_build_object('replayed', false);
END;
$$;

REVOKE ALL ON FUNCTION extraction_authority_private.sync_document_current_source(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.require_reviewed_source(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.require_project_decision_revision(uuid, uuid, jsonb, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION extraction_authority_private.decision_receipt(uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.apply_document_fact_correction(uuid, uuid, uuid, uuid, text, text, text[], jsonb, text,
  text, text, boolean, uuid[], jsonb, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_document_fact_correction(uuid, uuid, uuid, uuid, text, text, text[], jsonb, text,
  text, text, boolean, uuid[], jsonb, jsonb, text) TO service_role;
REVOKE ALL ON FUNCTION public.record_document_fact_review(uuid, uuid, uuid, uuid, text, text, text, jsonb, text,
  uuid, text, jsonb, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_document_fact_review(uuid, uuid, uuid, uuid, text, text, text, jsonb, text,
  uuid, text, jsonb, jsonb, text) TO service_role;
REVOKE ALL ON FUNCTION public.apply_document_precedence_decision(uuid, uuid, uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, uuid[], jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_document_precedence_decision(uuid, uuid, uuid, text, jsonb, jsonb, jsonb, jsonb, jsonb, uuid[], jsonb)
  TO service_role;
REVOKE ALL ON FUNCTION public.apply_document_relationship_decision(uuid, uuid, uuid, text, text, jsonb, jsonb, uuid[], jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_document_relationship_decision(uuid, uuid, uuid, text, text, jsonb, jsonb, uuid[], jsonb, jsonb)
  TO service_role;

RESET lock_timeout;
