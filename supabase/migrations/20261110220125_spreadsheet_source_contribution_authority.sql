-- Bounded lock wait. This migration locks projects, extraction_source_artifacts and documents (index builds and a trigger). A wait longer than
-- this means another transaction holds a conflicting lock: fail the deploy
-- and retry after drain instead of queueing all traffic behind the request.
-- SET/RESET (not SET LOCAL) works whether or not the runner wraps the file
-- in one transaction. Measured lock hold: under 2 s at ~170x prod volume.
SET lock_timeout = '10s';

-- A2-S1 additive authority foundation. Legacy transaction writers/readers are
-- intentionally unchanged; no new transaction generation can be completed by
-- an application role until the separately qualified A2-S2 publisher exists.

CREATE SCHEMA IF NOT EXISTS spreadsheet_authority_private;
REVOKE ALL ON SCHEMA spreadsheet_authority_private FROM PUBLIC, anon, authenticated, service_role;

CREATE UNIQUE INDEX IF NOT EXISTS extraction_source_artifacts_org_document_id_key
  ON public.extraction_source_artifacts(organization_id, source_document_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS projects_id_organization_authority_key
  ON public.projects(id, organization_id);

CREATE TABLE public.spreadsheet_source_authority (
  document_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  selected_source_artifact_id uuid,
  authority_version bigint NOT NULL DEFAULT 0 CHECK (authority_version >= 0),
  selected_by uuid REFERENCES auth.users(id),
  selected_at timestamptz,
  FOREIGN KEY (document_id, organization_id)
    REFERENCES public.documents(id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, document_id, selected_source_artifact_id)
    REFERENCES public.extraction_source_artifacts(organization_id, source_document_id, id)
    ON DELETE RESTRICT,
  CHECK ((selected_source_artifact_id IS NULL AND selected_by IS NULL AND selected_at IS NULL AND authority_version = 0)
    OR (selected_source_artifact_id IS NOT NULL AND selected_by IS NOT NULL AND selected_at IS NOT NULL AND authority_version > 0))
);

CREATE TABLE public.spreadsheet_source_authority_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  document_id uuid NOT NULL,
  previous_source_artifact_id uuid,
  selected_source_artifact_id uuid NOT NULL,
  expected_version bigint NOT NULL CHECK (expected_version >= 0),
  authority_version bigint NOT NULL CHECK (authority_version > 0),
  actor_id uuid NOT NULL REFERENCES auth.users(id),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  request_key text NOT NULL CHECK (length(btrim(request_key)) BETWEEN 1 AND 128),
  request_payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (document_id, organization_id)
    REFERENCES public.documents(id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, document_id, selected_source_artifact_id)
    REFERENCES public.extraction_source_artifacts(organization_id, source_document_id, id)
    ON DELETE RESTRICT,
  UNIQUE (organization_id, document_id, authority_version),
  UNIQUE (organization_id, actor_id, request_key),
  CHECK (authority_version = expected_version + 1)
);
CREATE INDEX spreadsheet_source_decisions_document_idx
  ON public.spreadsheet_source_authority_decisions(document_id, authority_version DESC);

-- A2-S2 alone will create completed generations after publishing all rows.
-- No application role receives INSERT/UPDATE/DELETE on this table in A2-S1.
CREATE TABLE public.spreadsheet_transaction_generations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  document_id uuid NOT NULL,
  source_artifact_id uuid NOT NULL,
  source_authority_version bigint NOT NULL CHECK (source_authority_version > 0),
  status text NOT NULL CHECK (status IN ('staging', 'complete', 'failed')),
  expected_row_count bigint NOT NULL CHECK (expected_row_count >= 0),
  published_row_count bigint CHECK (published_row_count >= 0),
  content_digest_sha256 text CHECK (content_digest_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  FOREIGN KEY (project_id, organization_id)
    REFERENCES public.projects(id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (document_id, organization_id)
    REFERENCES public.documents(id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, document_id, source_artifact_id)
    REFERENCES public.extraction_source_artifacts(organization_id, source_document_id, id)
    ON DELETE RESTRICT,
  UNIQUE (organization_id, project_id, document_id, id),
  CHECK (status <> 'complete' OR (published_row_count = expected_row_count
    AND content_digest_sha256 IS NOT NULL AND completed_at IS NOT NULL))
);
CREATE INDEX spreadsheet_transaction_generations_source_idx
  ON public.spreadsheet_transaction_generations(document_id, source_artifact_id, source_authority_version, created_at DESC);

CREATE TABLE public.spreadsheet_project_contribution_authority (
  project_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  membership_version bigint NOT NULL DEFAULT 0 CHECK (membership_version >= 0),
  FOREIGN KEY (project_id, organization_id)
    REFERENCES public.projects(id, organization_id) ON DELETE RESTRICT
);

CREATE TABLE public.spreadsheet_project_contributions (
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  document_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('included', 'excluded')),
  generation_id uuid,
  coverage_state text NOT NULL DEFAULT 'unassessed'
    CHECK (coverage_state IN ('unassessed', 'review_required', 'reviewed')),
  membership_version bigint NOT NULL CHECK (membership_version > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, project_id, document_id),
  FOREIGN KEY (project_id, organization_id)
    REFERENCES public.projects(id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (document_id, organization_id)
    REFERENCES public.documents(id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, project_id, document_id, generation_id)
    REFERENCES public.spreadsheet_transaction_generations(organization_id, project_id, document_id, id)
    ON DELETE RESTRICT,
  CHECK ((state = 'included' AND generation_id IS NOT NULL)
    OR (state = 'excluded' AND generation_id IS NULL))
);
CREATE INDEX spreadsheet_contributions_project_state_idx
  ON public.spreadsheet_project_contributions(project_id, state, document_id);

CREATE TABLE public.spreadsheet_project_contribution_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  project_id uuid NOT NULL,
  document_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('include', 'exclude', 'replace')),
  replacement_document_id uuid,
  generation_id uuid,
  expected_version bigint NOT NULL CHECK (expected_version >= 0),
  membership_version bigint NOT NULL CHECK (membership_version > 0),
  actor_id uuid NOT NULL REFERENCES auth.users(id),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  request_key text NOT NULL CHECK (length(btrim(request_key)) BETWEEN 1 AND 128),
  request_payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id, organization_id)
    REFERENCES public.projects(id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (document_id, organization_id)
    REFERENCES public.documents(id, organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, project_id, document_id, generation_id)
    REFERENCES public.spreadsheet_transaction_generations(organization_id, project_id, document_id, id)
    ON DELETE RESTRICT,
  UNIQUE (organization_id, project_id, membership_version),
  UNIQUE (organization_id, actor_id, request_key),
  CHECK (membership_version = expected_version + 1),
  CHECK ((action = 'replace' AND replacement_document_id IS NOT NULL AND generation_id IS NOT NULL
      AND replacement_document_id <> document_id)
    OR (action = 'include' AND replacement_document_id IS NULL AND generation_id IS NOT NULL)
    OR (action = 'exclude' AND replacement_document_id IS NULL AND generation_id IS NULL))
);
CREATE INDEX spreadsheet_contribution_decisions_project_idx
  ON public.spreadsheet_project_contribution_decisions(project_id, membership_version DESC);

ALTER TABLE public.spreadsheet_source_authority ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.spreadsheet_source_authority_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.spreadsheet_transaction_generations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.spreadsheet_project_contribution_authority ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.spreadsheet_project_contributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.spreadsheet_project_contribution_decisions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.spreadsheet_source_authority,
  public.spreadsheet_source_authority_decisions,
  public.spreadsheet_transaction_generations,
  public.spreadsheet_project_contribution_authority,
  public.spreadsheet_project_contributions,
  public.spreadsheet_project_contribution_decisions
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.spreadsheet_source_authority,
  public.spreadsheet_source_authority_decisions,
  public.spreadsheet_transaction_generations,
  public.spreadsheet_project_contribution_authority,
  public.spreadsheet_project_contributions,
  public.spreadsheet_project_contribution_decisions TO service_role;

-- The database derives the human from the verified PostgREST JWT. No actor or
-- organization supplied in the request is trusted. Project-admin authorization
-- matches the existing owner/admin project mutation boundary.
CREATE FUNCTION spreadsheet_authority_private.operator_actor()
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_role text := coalesce(v_claims->>'role', auth.role());
  v_actor uuid := coalesce(nullif(v_claims->>'sub', '')::uuid, auth.uid());
BEGIN
  IF v_role IS DISTINCT FROM 'authenticated' OR v_actor IS NULL THEN
    RAISE EXCEPTION 'authenticated operator required' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles p
    WHERE p.id = v_actor AND p.organization_id IS NOT NULL
      AND lower(btrim(p.role)) IN ('owner', 'admin') FOR SHARE) THEN
    RAISE EXCEPTION 'project administrator required' USING ERRCODE = '42501';
  END IF;
  RETURN v_actor;
END;
$$;
REVOKE ALL ON FUNCTION spreadsheet_authority_private.operator_actor() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION spreadsheet_authority_private.operator_organization()
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_org uuid;
BEGIN
  SELECT p.organization_id INTO v_org FROM public.user_profiles p
  WHERE p.id = spreadsheet_authority_private.operator_actor();
  RETURN v_org;
END;
$$;
REVOKE ALL ON FUNCTION spreadsheet_authority_private.operator_organization() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION spreadsheet_authority_private.reject_decision_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'spreadsheet authority decision history is append-only' USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION spreadsheet_authority_private.reject_decision_mutation()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER spreadsheet_source_decisions_append_only
  BEFORE UPDATE OR DELETE ON public.spreadsheet_source_authority_decisions
  FOR EACH ROW EXECUTE FUNCTION spreadsheet_authority_private.reject_decision_mutation();
CREATE TRIGGER spreadsheet_contribution_decisions_append_only
  BEFORE UPDATE OR DELETE ON public.spreadsheet_project_contribution_decisions
  FOR EACH ROW EXECUTE FUNCTION spreadsheet_authority_private.reject_decision_mutation();

CREATE FUNCTION spreadsheet_authority_private.guard_generation_history()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'staging'
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.project_id IS DISTINCT FROM OLD.project_id
    OR NEW.document_id IS DISTINCT FROM OLD.document_id
    OR NEW.source_artifact_id IS DISTINCT FROM OLD.source_artifact_id
    OR NEW.source_authority_version IS DISTINCT FROM OLD.source_authority_version
    OR NEW.expected_row_count IS DISTINCT FROM OLD.expected_row_count
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'transaction generation evidence is immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION spreadsheet_authority_private.guard_generation_history()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER spreadsheet_generation_history_guard
  BEFORE UPDATE OR DELETE ON public.spreadsheet_transaction_generations
  FOR EACH ROW EXECUTE FUNCTION spreadsheet_authority_private.guard_generation_history();

CREATE FUNCTION spreadsheet_authority_private.guard_document_project_membership()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF (NEW.project_id IS DISTINCT FROM OLD.project_id
      OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
      OR NEW.document_type IS DISTINCT FROM OLD.document_type
      OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at) AND EXISTS (
    SELECT 1 FROM public.spreadsheet_project_contributions c
    WHERE c.organization_id = OLD.organization_id AND c.document_id = OLD.id
      AND c.state = 'included'
  ) THEN
    RAISE EXCEPTION 'included spreadsheet contribution must be excluded before document eligibility changes'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION spreadsheet_authority_private.guard_document_project_membership()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER spreadsheet_document_project_membership_guard
  BEFORE UPDATE OF project_id, organization_id, document_type, deleted_at ON public.documents
  FOR EACH ROW EXECUTE FUNCTION spreadsheet_authority_private.guard_document_project_membership();

CREATE FUNCTION public.select_spreadsheet_source(
  p_document_id uuid, p_source_artifact_id uuid, p_expected_version bigint,
  p_reason text, p_request_key text
) RETURNS TABLE(source_artifact_id uuid, authority_version bigint, replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_org uuid := spreadsheet_authority_private.operator_organization();
  v_actor uuid := spreadsheet_authority_private.operator_actor();
  v_row public.spreadsheet_source_authority%ROWTYPE;
  v_replay public.spreadsheet_source_authority_decisions%ROWTYPE;
  v_payload jsonb;
BEGIN
  IF p_document_id IS NULL OR p_source_artifact_id IS NULL OR p_expected_version IS NULL
    OR p_expected_version < 0 OR length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 1 AND 2000
    OR length(btrim(coalesce(p_request_key, ''))) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'invalid source decision' USING ERRCODE = '22023';
  END IF;
  v_payload := jsonb_build_object('document', p_document_id, 'artifact', p_source_artifact_id,
    'expected', p_expected_version, 'reason', btrim(p_reason));
  PERFORM 1 FROM public.documents d WHERE d.id = p_document_id
    AND d.organization_id = v_org AND d.document_type = 'transaction_data'
    AND d.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'spreadsheet document unavailable' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_replay FROM public.spreadsheet_source_authority_decisions x
  WHERE x.organization_id = v_org AND x.actor_id = v_actor AND x.request_key = p_request_key;
  IF FOUND THEN
    IF v_replay.request_payload IS DISTINCT FROM v_payload THEN
      RAISE EXCEPTION 'source decision replay conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_replay.selected_source_artifact_id, v_replay.authority_version, true;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.extraction_source_artifacts a
    WHERE a.organization_id = v_org AND a.source_document_id = p_document_id
      AND a.id = p_source_artifact_id) THEN
    RAISE EXCEPTION 'source artifact ownership mismatch' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.spreadsheet_source_authority(document_id, organization_id)
    VALUES (p_document_id, v_org) ON CONFLICT (document_id) DO NOTHING;
  SELECT * INTO v_row FROM public.spreadsheet_source_authority a
    WHERE a.document_id = p_document_id FOR UPDATE;
  IF v_row.authority_version <> p_expected_version THEN
    RAISE EXCEPTION 'stale spreadsheet source decision' USING ERRCODE = '55000';
  END IF;
  IF v_row.selected_source_artifact_id IS NOT DISTINCT FROM p_source_artifact_id THEN
    RAISE EXCEPTION 'source artifact already selected' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.spreadsheet_source_authority_decisions(
    organization_id, document_id, previous_source_artifact_id, selected_source_artifact_id,
    expected_version, authority_version, actor_id, reason, request_key, request_payload
  ) VALUES (v_org, p_document_id, v_row.selected_source_artifact_id, p_source_artifact_id,
    p_expected_version, p_expected_version + 1, v_actor, btrim(p_reason), p_request_key, v_payload);
  UPDATE public.spreadsheet_source_authority a SET
    selected_source_artifact_id = p_source_artifact_id,
    authority_version = p_expected_version + 1, selected_by = v_actor,
    selected_at = now() WHERE a.document_id = p_document_id;
  RETURN QUERY SELECT p_source_artifact_id, p_expected_version + 1, false;
END;
$$;
REVOKE ALL ON FUNCTION public.select_spreadsheet_source(uuid,uuid,bigint,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.select_spreadsheet_source(uuid,uuid,bigint,text,text)
  TO authenticated;

CREATE FUNCTION public.decide_spreadsheet_contribution(
  p_project_id uuid, p_document_id uuid, p_action text, p_generation_id uuid,
  p_replacement_document_id uuid, p_expected_version bigint,
  p_reason text, p_request_key text
) RETURNS TABLE(membership_version bigint, replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_org uuid := spreadsheet_authority_private.operator_organization();
  v_actor uuid := spreadsheet_authority_private.operator_actor();
  v_row public.spreadsheet_project_contribution_authority%ROWTYPE;
  v_replay public.spreadsheet_project_contribution_decisions%ROWTYPE;
  v_generation public.spreadsheet_transaction_generations%ROWTYPE;
  v_payload jsonb;
BEGIN
  IF p_project_id IS NULL OR p_document_id IS NULL OR p_expected_version IS NULL
    OR p_expected_version < 0 OR p_action NOT IN ('include', 'exclude', 'replace')
    OR length(btrim(coalesce(p_reason, ''))) NOT BETWEEN 1 AND 2000
    OR length(btrim(coalesce(p_request_key, ''))) NOT BETWEEN 1 AND 128
    OR (p_action = 'replace' AND (p_replacement_document_id IS NULL
      OR p_replacement_document_id = p_document_id OR p_generation_id IS NULL))
    OR (p_action = 'include' AND (p_replacement_document_id IS NOT NULL OR p_generation_id IS NULL))
    OR (p_action = 'exclude' AND (p_replacement_document_id IS NOT NULL OR p_generation_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'invalid contribution decision' USING ERRCODE = '22023';
  END IF;
  v_payload := jsonb_build_object('project', p_project_id, 'document', p_document_id,
    'action', p_action, 'generation', p_generation_id,
    'replacement', p_replacement_document_id, 'expected', p_expected_version,
    'reason', btrim(p_reason));
  PERFORM 1 FROM public.projects p WHERE p.id = p_project_id
    AND p.organization_id = v_org FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'project unavailable' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_replay FROM public.spreadsheet_project_contribution_decisions x
  WHERE x.organization_id = v_org AND x.actor_id = v_actor AND x.request_key = p_request_key;
  IF FOUND THEN
    IF v_replay.request_payload IS DISTINCT FROM v_payload THEN
      RAISE EXCEPTION 'contribution decision replay conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_replay.membership_version, true;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.documents d WHERE d.id = p_document_id
    AND d.project_id = p_project_id AND d.organization_id = v_org
    AND d.document_type = 'transaction_data' AND d.deleted_at IS NULL
    FOR SHARE) THEN
    RAISE EXCEPTION 'contribution document mismatch' USING ERRCODE = '42501';
  END IF;
  IF p_action <> 'exclude' THEN
    SELECT * INTO v_generation FROM public.spreadsheet_transaction_generations g
    WHERE g.id = p_generation_id AND g.organization_id = v_org
      AND g.project_id = p_project_id AND g.document_id = p_document_id
      AND g.status = 'complete' AND g.published_row_count = g.expected_row_count
      AND g.content_digest_sha256 IS NOT NULL AND g.completed_at IS NOT NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'completed generation required' USING ERRCODE = '55000'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.spreadsheet_source_authority a
      WHERE a.document_id = p_document_id AND a.organization_id = v_org
        AND a.selected_source_artifact_id = v_generation.source_artifact_id
        AND a.authority_version = v_generation.source_authority_version
      FOR SHARE) THEN
      RAISE EXCEPTION 'generation source is no longer selected' USING ERRCODE = '55000';
    END IF;
  END IF;
  INSERT INTO public.spreadsheet_project_contribution_authority(project_id, organization_id)
    VALUES (p_project_id, v_org) ON CONFLICT (project_id) DO NOTHING;
  SELECT * INTO v_row FROM public.spreadsheet_project_contribution_authority a
    WHERE a.project_id = p_project_id FOR UPDATE;
  IF v_row.membership_version <> p_expected_version THEN
    RAISE EXCEPTION 'stale contribution decision' USING ERRCODE = '55000';
  END IF;
  IF p_action = 'replace' THEN
    IF NOT EXISTS (SELECT 1 FROM public.spreadsheet_project_contributions c
      WHERE c.organization_id = v_org AND c.project_id = p_project_id
        AND c.document_id = p_replacement_document_id AND c.state = 'included') THEN
      RAISE EXCEPTION 'replacement target is not included' USING ERRCODE = '55000';
    END IF;
    UPDATE public.spreadsheet_project_contributions c SET state = 'excluded',
      generation_id = NULL, coverage_state = 'unassessed',
      membership_version = p_expected_version + 1, updated_at = now()
    WHERE c.organization_id = v_org AND c.project_id = p_project_id
      AND c.document_id = p_replacement_document_id;
  END IF;
  IF p_action = 'exclude' THEN
    IF NOT EXISTS (SELECT 1 FROM public.spreadsheet_project_contributions c
      WHERE c.organization_id = v_org AND c.project_id = p_project_id
        AND c.document_id = p_document_id AND c.state = 'included') THEN
      RAISE EXCEPTION 'included contribution required for exclusion' USING ERRCODE = '55000';
    END IF;
  END IF;
  INSERT INTO public.spreadsheet_project_contributions(
    organization_id, project_id, document_id, state, generation_id,
    coverage_state, membership_version
  ) VALUES (v_org, p_project_id, p_document_id,
    CASE WHEN p_action = 'exclude' THEN 'excluded' ELSE 'included' END,
    CASE WHEN p_action = 'exclude' THEN NULL ELSE p_generation_id END,
    'unassessed', p_expected_version + 1)
  ON CONFLICT (organization_id, project_id, document_id) DO UPDATE SET
    state = EXCLUDED.state, generation_id = EXCLUDED.generation_id,
    coverage_state = 'unassessed', membership_version = EXCLUDED.membership_version,
    updated_at = now();
  INSERT INTO public.spreadsheet_project_contribution_decisions(
    organization_id, project_id, document_id, action, replacement_document_id,
    generation_id, expected_version, membership_version, actor_id, reason,
    request_key, request_payload
  ) VALUES (v_org, p_project_id, p_document_id, p_action, p_replacement_document_id,
    p_generation_id, p_expected_version, p_expected_version + 1,
    v_actor, btrim(p_reason), p_request_key, v_payload);
  UPDATE public.spreadsheet_project_contribution_authority a
    SET membership_version = p_expected_version + 1 WHERE a.project_id = p_project_id;
  RETURN QUERY SELECT p_expected_version + 1, false;
END;
$$;
REVOKE ALL ON FUNCTION public.decide_spreadsheet_contribution(uuid,uuid,text,uuid,uuid,bigint,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_spreadsheet_contribution(uuid,uuid,text,uuid,uuid,bigint,text,text)
  TO authenticated;

-- One bounded, source-pinned observation for later server projections. A
-- selected source change does not rewrite an existing project contribution.
CREATE FUNCTION public.read_spreadsheet_contribution_authority(
  p_organization_id uuid, p_project_id uuid
) RETURNS TABLE(
  document_id uuid, generation_id uuid, generation_source_artifact_id uuid,
  selected_source_artifact_id uuid, source_matches_selected boolean,
  coverage_state text, membership_version bigint
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', auth.role())
    IS DISTINCT FROM 'service_role' OR NOT EXISTS (
    SELECT 1 FROM public.projects p WHERE p.id = p_project_id
      AND p.organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'scoped service read required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT c.document_id, c.generation_id, g.source_artifact_id,
      a.selected_source_artifact_id,
      coalesce(a.selected_source_artifact_id = g.source_artifact_id
        AND a.authority_version = g.source_authority_version, false),
      c.coverage_state, c.membership_version
    FROM public.spreadsheet_project_contributions c
    JOIN public.spreadsheet_transaction_generations g ON g.id = c.generation_id
    JOIN public.documents d ON d.id = c.document_id
      AND d.organization_id = c.organization_id AND d.project_id = c.project_id
      AND d.document_type = 'transaction_data' AND d.deleted_at IS NULL
    LEFT JOIN public.spreadsheet_source_authority a
      ON a.document_id = c.document_id AND a.organization_id = c.organization_id
    WHERE c.organization_id = p_organization_id AND c.project_id = p_project_id
      AND c.state = 'included'
    ORDER BY c.document_id;
END;
$$;
REVOKE ALL ON FUNCTION public.read_spreadsheet_contribution_authority(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_spreadsheet_contribution_authority(uuid,uuid)
  TO service_role;

RESET lock_timeout;
