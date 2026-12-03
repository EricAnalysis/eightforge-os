-- G-4 (2026-12-03, owner-approved D-G4-1/2/3): atomic duplicate prevention,
-- replacement-proposal lineage and historical recurrence for operator-reported
-- improvement requests.
--
-- Four identities stay distinct:
--   1. Transport idempotency: (organization_id, idempotency_key), unchanged. A
--      replay with the same key returns the first result; a changed payload
--      under the same key is refused (23505).
--   2. Logical request identity (D-G4-1): organization + project + the
--      whitespace/case-normalized statement + the exact document scope. It is
--      never global and never compared across organizations or projects.
--      Identical text with a different document scope is a different request.
--      The reporter's request kind (defect / enhancement / unsure) is a
--      classification, not part of the identity.
--   3. Equivalent ACTIVE request: a request with the same logical identity
--      whose lifecycle has not reached a terminal state. Exactly one may exist;
--      a second equivalent submission (any key, also concurrently) receives the
--      existing request back with outcome 'existing_active' and writes nothing.
--   4. Historical recurrence (D-G4-3): once the earlier equivalent request is
--      terminal, a new request is accepted and linked to it through
--      improvement_signal_submissions.recurrence_of_submission_id.
--
-- Lifecycle state is derived, never stored, from existing ledgers:
--   resolved = a 'deployed' improvement_lifecycle_events row for the submission;
--   closed   = the latest triage version is 'reject' or 'customer_config_or_mapping';
--   active   = otherwise (no triage yet, 'defer', or routed and not yet deployed).
--
-- Replacement proposals (D-G4-2): an approved proposal stays immutable. Changed
-- text is a NEW disclosure row with revision n+1 that names the row it
-- supersedes, approved explicitly by its own actor; it never inherits approval.
-- The current proposal is the highest revision. Triage routing and the plan
-- source bind only to the current proposal's digest, so a reviewer decision or
-- a plan job pinned to an earlier digest stays bound to that digest and can no
-- longer start new planning once superseded (a new triage version is needed).
-- No historical row is changed and nothing is backfilled.

-- ----------------------------------------------------------------------------
-- 1. Logical identity and derived lifecycle state (internal; no API grant).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.operator_improvement_logical_identity(
  p_project_id uuid, p_statement text, p_document_ids uuid[]
)
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT encode(extensions.digest(convert_to(
    'operator_improvement_identity_v1|' || p_project_id::text || '|'
      || lower(regexp_replace(btrim(p_statement), '\s+', ' ', 'g')) || '|'
      || coalesce((SELECT string_agg(d::text, ',' ORDER BY d) FROM unnest(p_document_ids) AS d), ''),
    'UTF8'), 'sha256'), 'hex');
$$;

CREATE OR REPLACE FUNCTION public.operator_improvement_submission_state(p_submission_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.improvement_lifecycle_events AS e
      WHERE e.submission_id = p_submission_id AND e.event_kind = 'deployed') THEN 'resolved'
    WHEN (SELECT t.disposition FROM public.improvement_signal_triage_reviews AS t
      WHERE t.submission_id = p_submission_id ORDER BY t.triage_version DESC LIMIT 1)
      IN ('reject', 'customer_config_or_mapping') THEN 'closed'
    ELSE 'active'
  END;
$$;

ALTER FUNCTION public.operator_improvement_logical_identity(uuid, text, uuid[]) OWNER TO postgres;
ALTER FUNCTION public.operator_improvement_submission_state(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.operator_improvement_logical_identity(uuid, text, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.operator_improvement_submission_state(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. Recurrence link on the text-free submission (platform-visible, no text).
-- ----------------------------------------------------------------------------
ALTER TABLE public.improvement_signal_submissions
  ADD COLUMN IF NOT EXISTS recurrence_of_submission_id uuid;
ALTER TABLE public.improvement_signal_submissions
  ADD CONSTRAINT improvement_signal_submissions_recurrence_fk
    FOREIGN KEY (recurrence_of_submission_id, organization_id, signal_kind)
    REFERENCES public.improvement_signal_submissions(id, organization_id, signal_kind) ON DELETE RESTRICT,
  ADD CONSTRAINT improvement_signal_submissions_recurrence_check CHECK (
    recurrence_of_submission_id IS NULL
    OR (signal_kind = 'operator_reported_improvement' AND recurrence_of_submission_id <> id));

-- ----------------------------------------------------------------------------
-- 3. Submission writer: idempotency, then atomic active-identity check.
-- ----------------------------------------------------------------------------
DROP FUNCTION public.submit_operator_improvement_request(uuid,uuid,uuid,uuid[],text,text,uuid,uuid,uuid,jsonb,text);
CREATE FUNCTION public.submit_operator_improvement_request(
  p_organization_id uuid, p_actor_id uuid, p_project_id uuid, p_document_ids uuid[],
  p_statement text, p_request_kind text, p_idempotency_key uuid,
  p_request_id uuid, p_submission_id uuid, p_payload jsonb, p_payload_digest_sha256 text
)
RETURNS TABLE(request_id uuid, submission_id uuid, inserted boolean, outcome text,
  recurrence_of_submission_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_existing public.improvement_conversation_requests%ROWTYPE;
  v_submission_id uuid;
  v_recurrence uuid;
  v_statement_digest text;
  v_identity text;
  v_evidence_refs jsonb;
  v_documents uuid[];
  v_active_request uuid;
  v_active_submission uuid;
BEGIN
  IF p_organization_id IS NULL OR p_actor_id IS NULL OR p_project_id IS NULL
    OR p_idempotency_key IS NULL OR p_request_id IS NULL OR p_submission_id IS NULL
    OR p_request_kind NOT IN ('defect','enhancement','unsure')
    OR p_statement IS NULL OR char_length(btrim(p_statement)) NOT BETWEEN 1 AND 2000
    OR p_document_ids IS NULL OR cardinality(p_document_ids) > 10
    OR p_payload_digest_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid operator improvement request' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(d ORDER BY d) INTO v_documents FROM unnest(p_document_ids) AS d;
  v_documents := coalesce(v_documents, '{}'::uuid[]);
  IF cardinality(v_documents) <> cardinality(p_document_ids) OR array_position(v_documents, NULL) IS NOT NULL
    OR (SELECT count(DISTINCT d) FROM unnest(v_documents) AS d) <> cardinality(v_documents) THEN
    RAISE EXCEPTION 'invalid improvement document scope' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles AS u WHERE u.id = p_actor_id
    AND u.organization_id = p_organization_id AND lower(btrim(u.role)) IN ('owner','admin'))
    OR NOT EXISTS (SELECT 1 FROM public.projects AS p WHERE p.id = p_project_id
      AND p.organization_id = p_organization_id)
    OR EXISTS (SELECT 1 FROM unnest(v_documents) AS d WHERE NOT EXISTS (
      SELECT 1 FROM public.documents AS doc WHERE doc.id = d AND doc.organization_id = p_organization_id
        AND doc.project_id = p_project_id AND doc.deleted_at IS NULL)) THEN
    RAISE EXCEPTION 'operator improvement scope unavailable' USING ERRCODE = '42501';
  END IF;
  v_statement_digest := encode(extensions.digest(convert_to(p_statement, 'UTF8'), 'sha256'), 'hex');
  SELECT coalesce(jsonb_agg('sha256:' || encode(extensions.digest(convert_to(d::text, 'UTF8'), 'sha256'), 'hex') ORDER BY d), '[]'::jsonb)
    INTO v_evidence_refs FROM unnest(v_documents) AS d;
  IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
    OR (SELECT count(*) FROM jsonb_object_keys(p_payload)) <> 7
    OR p_payload->>'schemaVersion' IS DISTINCT FROM 'operator_improvement_v1'
    OR p_payload->>'signalKind' IS DISTINCT FROM 'operator_reported_improvement'
    OR p_payload->>'code' IS DISTINCT FROM 'operator_reported_improvement'
    OR p_payload->>'requestId' IS DISTINCT FROM p_request_id::text
    OR p_payload->>'requestKind' IS DISTINCT FROM p_request_kind
    OR p_payload->>'statementDigestSha256' IS DISTINCT FROM v_statement_digest
    OR p_payload->'evidenceRefs' IS DISTINCT FROM v_evidence_refs THEN
    RAISE EXCEPTION 'operator improvement payload mismatch' USING ERRCODE = '22023';
  END IF;

  -- Transport idempotency first (lock order: key, then identity, always).
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_organization_id::text || ':' || p_idempotency_key::text, 0));
  SELECT * INTO v_existing FROM public.improvement_conversation_requests AS r
    WHERE r.organization_id = p_organization_id AND r.idempotency_key = p_idempotency_key;
  IF v_existing.id IS NOT NULL THEN
    IF v_existing.submitted_by IS DISTINCT FROM p_actor_id OR v_existing.project_id IS DISTINCT FROM p_project_id
      OR v_existing.statement IS DISTINCT FROM p_statement OR v_existing.request_kind IS DISTINCT FROM p_request_kind
      OR v_existing.document_ids IS DISTINCT FROM v_documents THEN
      RAISE EXCEPTION 'operator improvement replay conflict' USING ERRCODE = '23505';
    END IF;
    SELECT s.id, s.recurrence_of_submission_id INTO v_submission_id, v_recurrence
      FROM public.improvement_signal_submissions AS s
      WHERE s.operator_request_id = v_existing.id AND s.organization_id = p_organization_id;
    IF v_submission_id IS NULL THEN
      RAISE EXCEPTION 'operator improvement replay incomplete' USING ERRCODE = '55000';
    END IF;
    RETURN QUERY SELECT v_existing.id, v_submission_id, false, 'replayed'::text, v_recurrence;
    RETURN;
  END IF;

  -- Logical identity: serialize every equivalent submission in this
  -- organization and project, whatever its idempotency key.
  v_identity := public.operator_improvement_logical_identity(p_project_id, p_statement, v_documents);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'operator_improvement_identity:' || p_organization_id::text || ':' || v_identity, 0));

  SELECT r.id, s.id INTO v_active_request, v_active_submission
    FROM public.improvement_conversation_requests AS r
    JOIN public.improvement_signal_submissions AS s
      ON s.operator_request_id = r.id AND s.organization_id = r.organization_id
    WHERE r.organization_id = p_organization_id AND r.project_id = p_project_id
      AND public.operator_improvement_logical_identity(r.project_id, r.statement, r.document_ids) = v_identity
      AND public.operator_improvement_submission_state(s.id) = 'active'
    ORDER BY r.submitted_at, r.id
    LIMIT 1;
  IF v_active_request IS NOT NULL THEN
    RETURN QUERY SELECT v_active_request, v_active_submission, false, 'existing_active'::text,
      (SELECT s.recurrence_of_submission_id FROM public.improvement_signal_submissions AS s WHERE s.id = v_active_submission);
    RETURN;
  END IF;

  -- Recurrence: the most recent terminal equivalent request, when one exists.
  SELECT s.id INTO v_recurrence
    FROM public.improvement_conversation_requests AS r
    JOIN public.improvement_signal_submissions AS s
      ON s.operator_request_id = r.id AND s.organization_id = r.organization_id
    WHERE r.organization_id = p_organization_id AND r.project_id = p_project_id
      AND public.operator_improvement_logical_identity(r.project_id, r.statement, r.document_ids) = v_identity
    ORDER BY r.submitted_at DESC, r.id DESC
    LIMIT 1;

  INSERT INTO public.improvement_conversation_requests (
    id, organization_id, submitted_by, project_id, statement, statement_digest_sha256,
    request_kind, document_ids, idempotency_key)
  VALUES (p_request_id, p_organization_id, p_actor_id, p_project_id, p_statement,
    v_statement_digest, p_request_kind, v_documents, p_idempotency_key);
  INSERT INTO public.improvement_signal_submissions (
    id, organization_id, schema_version, signal_kind, signal_code, payload, payload_digest_sha256,
    read_bounds, submitted_by, operator_request_id, recurrence_of_submission_id)
  VALUES (p_submission_id, p_organization_id, 'operator_improvement_submission_v1',
    'operator_reported_improvement', 'operator_reported_improvement', p_payload,
    p_payload_digest_sha256, '{}'::jsonb, p_actor_id, p_request_id, v_recurrence);
  RETURN QUERY SELECT p_request_id, p_submission_id, true,
    CASE WHEN v_recurrence IS NULL THEN 'inserted' ELSE 'recurrence' END::text, v_recurrence;
END;
$$;
ALTER FUNCTION public.submit_operator_improvement_request(uuid,uuid,uuid,uuid[],text,text,uuid,uuid,uuid,jsonb,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.submit_operator_improvement_request(uuid,uuid,uuid,uuid[],text,text,uuid,uuid,uuid,jsonb,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_operator_improvement_request(uuid,uuid,uuid,uuid[],text,text,uuid,uuid,uuid,jsonb,text)
  TO service_role;

-- ----------------------------------------------------------------------------
-- 4. Proposal revisions: immutable rows linked by supersession.
-- ----------------------------------------------------------------------------
ALTER TABLE public.improvement_request_disclosures
  ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS supersedes_disclosure_id uuid;
ALTER TABLE public.improvement_request_disclosures
  DROP CONSTRAINT improvement_request_disclosures_request_unique;
ALTER TABLE public.improvement_request_disclosures
  ADD CONSTRAINT improvement_request_disclosures_revision_check CHECK (revision >= 1),
  ADD CONSTRAINT improvement_request_disclosures_request_revision_unique UNIQUE (request_id, revision),
  ADD CONSTRAINT improvement_request_disclosures_id_request_unique UNIQUE (id, request_id),
  ADD CONSTRAINT improvement_request_disclosures_supersedes_unique UNIQUE (supersedes_disclosure_id),
  ADD CONSTRAINT improvement_request_disclosures_lineage_check CHECK (
    (revision = 1) = (supersedes_disclosure_id IS NULL));
ALTER TABLE public.improvement_request_disclosures
  ADD CONSTRAINT improvement_request_disclosures_supersedes_fk
    FOREIGN KEY (supersedes_disclosure_id, request_id)
    REFERENCES public.improvement_request_disclosures(id, request_id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION public.current_operator_improvement_disclosure_digest(p_request_id uuid, p_organization_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.approved_text_digest_sha256 FROM public.improvement_request_disclosures AS d
  WHERE d.request_id = p_request_id AND d.organization_id = p_organization_id
  ORDER BY d.revision DESC LIMIT 1;
$$;
ALTER FUNCTION public.current_operator_improvement_disclosure_digest(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.current_operator_improvement_disclosure_digest(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, forgewing_engineering_worker;

-- First approval only. Different text for an already-approved request is
-- refused here; it needs the explicit replacement writer below.
DROP FUNCTION public.approve_operator_improvement_disclosure(uuid,uuid,uuid,uuid,text,text);
CREATE FUNCTION public.approve_operator_improvement_disclosure(
  p_organization_id uuid, p_actor_id uuid, p_request_id uuid, p_disclosure_id uuid,
  p_approved_text text, p_approved_text_digest_sha256 text
)
RETURNS TABLE(disclosure_id uuid, approved_text_digest_sha256 text, revision integer, inserted boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_digest text;
  v_current public.improvement_request_disclosures%ROWTYPE;
BEGIN
  IF p_organization_id IS NULL OR p_actor_id IS NULL OR p_request_id IS NULL OR p_disclosure_id IS NULL
    OR p_approved_text IS NULL OR char_length(p_approved_text) > 2000
    OR p_approved_text !~ '[^\t\n\v\f\r    -     　﻿]'
    OR p_approved_text_digest_sha256 IS NULL OR p_approved_text_digest_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid improvement disclosure' USING ERRCODE = '22023';
  END IF;
  v_digest := encode(extensions.digest(convert_to(p_approved_text, 'UTF8'), 'sha256'), 'hex');
  IF v_digest IS DISTINCT FROM p_approved_text_digest_sha256 THEN
    RAISE EXCEPTION 'improvement disclosure content mismatch' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles AS u WHERE u.id = p_actor_id
      AND u.organization_id = p_organization_id AND lower(btrim(u.role)) IN ('owner','admin'))
    OR NOT EXISTS (SELECT 1 FROM public.improvement_conversation_requests AS r
      WHERE r.id = p_request_id AND r.organization_id = p_organization_id) THEN
    RAISE EXCEPTION 'improvement disclosure scope unavailable' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('improvement_disclosure:' || p_request_id::text, 0));
  SELECT * INTO v_current FROM public.improvement_request_disclosures AS d
    WHERE d.request_id = p_request_id ORDER BY d.revision DESC LIMIT 1;
  IF v_current.id IS NOT NULL THEN
    IF v_current.approved_text_digest_sha256 IS DISTINCT FROM v_digest THEN
      RAISE EXCEPTION 'improvement disclosure already approved with different text' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_current.id, v_current.approved_text_digest_sha256, v_current.revision, false;
    RETURN;
  END IF;
  INSERT INTO public.improvement_request_disclosures (
    id, organization_id, request_id, approved_by, approved_text, approved_text_digest_sha256,
    purpose, recipient_scope, revision, supersedes_disclosure_id)
  VALUES (p_disclosure_id, p_organization_id, p_request_id, p_actor_id, p_approved_text, v_digest,
    'platform_improvement_triage', 'eightforge_platform_staff', 1, NULL);
  RETURN QUERY SELECT p_disclosure_id, v_digest, 1, true;
END;
$$;
ALTER FUNCTION public.approve_operator_improvement_disclosure(uuid,uuid,uuid,uuid,text,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.approve_operator_improvement_disclosure(uuid,uuid,uuid,uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.approve_operator_improvement_disclosure(uuid,uuid,uuid,uuid,text,text)
  TO service_role;

-- Sole replacement writer. The caller names the proposal it replaces; it must be
-- the current revision of an active request in the same project. Same-text
-- replay of the same replacement is acknowledged; anything else is refused.
CREATE FUNCTION public.replace_operator_improvement_disclosure(
  p_organization_id uuid, p_actor_id uuid, p_project_id uuid, p_request_id uuid,
  p_supersedes_disclosure_id uuid, p_disclosure_id uuid,
  p_approved_text text, p_approved_text_digest_sha256 text
)
RETURNS TABLE(disclosure_id uuid, approved_text_digest_sha256 text, revision integer, inserted boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_digest text;
  v_current public.improvement_request_disclosures%ROWTYPE;
  v_replay public.improvement_request_disclosures%ROWTYPE;
  v_submission uuid;
BEGIN
  IF p_organization_id IS NULL OR p_actor_id IS NULL OR p_project_id IS NULL OR p_request_id IS NULL
    OR p_supersedes_disclosure_id IS NULL OR p_disclosure_id IS NULL
    OR p_approved_text IS NULL OR char_length(p_approved_text) > 2000
    OR p_approved_text !~ '[^\t\n\v\f\r    -     　﻿]'
    OR p_approved_text_digest_sha256 IS NULL OR p_approved_text_digest_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid improvement disclosure replacement' USING ERRCODE = '22023';
  END IF;
  v_digest := encode(extensions.digest(convert_to(p_approved_text, 'UTF8'), 'sha256'), 'hex');
  IF v_digest IS DISTINCT FROM p_approved_text_digest_sha256 THEN
    RAISE EXCEPTION 'improvement disclosure content mismatch' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_profiles AS u WHERE u.id = p_actor_id
      AND u.organization_id = p_organization_id AND lower(btrim(u.role)) IN ('owner','admin'))
    OR NOT EXISTS (SELECT 1 FROM public.improvement_conversation_requests AS r
      WHERE r.id = p_request_id AND r.organization_id = p_organization_id AND r.project_id = p_project_id) THEN
    RAISE EXCEPTION 'improvement disclosure scope unavailable' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('improvement_disclosure:' || p_request_id::text, 0));
  SELECT * INTO v_replay FROM public.improvement_request_disclosures AS d
    WHERE d.request_id = p_request_id AND d.supersedes_disclosure_id = p_supersedes_disclosure_id;
  IF v_replay.id IS NOT NULL THEN
    IF v_replay.approved_text_digest_sha256 IS DISTINCT FROM v_digest THEN
      RAISE EXCEPTION 'improvement disclosure already replaced with different text' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_replay.id, v_replay.approved_text_digest_sha256, v_replay.revision, false;
    RETURN;
  END IF;
  SELECT * INTO v_current FROM public.improvement_request_disclosures AS d
    WHERE d.request_id = p_request_id ORDER BY d.revision DESC LIMIT 1;
  IF v_current.id IS NULL OR v_current.id IS DISTINCT FROM p_supersedes_disclosure_id
    OR v_current.organization_id IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'improvement disclosure replacement is stale' USING ERRCODE = '23505';
  END IF;
  IF v_current.approved_text_digest_sha256 = v_digest THEN
    RAISE EXCEPTION 'improvement disclosure replacement is unchanged' USING ERRCODE = '22023';
  END IF;
  SELECT s.id INTO v_submission FROM public.improvement_signal_submissions AS s
    WHERE s.operator_request_id = p_request_id AND s.organization_id = p_organization_id;
  IF v_submission IS NULL OR public.operator_improvement_submission_state(v_submission) <> 'active' THEN
    RAISE EXCEPTION 'improvement request is no longer active' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.improvement_request_disclosures (
    id, organization_id, request_id, approved_by, approved_text, approved_text_digest_sha256,
    purpose, recipient_scope, revision, supersedes_disclosure_id)
  VALUES (p_disclosure_id, p_organization_id, p_request_id, p_actor_id, p_approved_text, v_digest,
    'platform_improvement_triage', 'eightforge_platform_staff', v_current.revision + 1, v_current.id);
  RETURN QUERY SELECT p_disclosure_id, v_digest, v_current.revision + 1, true;
END;
$$;
ALTER FUNCTION public.replace_operator_improvement_disclosure(uuid,uuid,uuid,uuid,uuid,uuid,text,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.replace_operator_improvement_disclosure(uuid,uuid,uuid,uuid,uuid,uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.replace_operator_improvement_disclosure(uuid,uuid,uuid,uuid,uuid,uuid,text,text)
  TO service_role;

-- ----------------------------------------------------------------------------
-- 5. Routing and planning bind only to the CURRENT proposal.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_operator_improvement_triage_disclosure()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.signal_kind = 'operator_reported_improvement' AND NEW.disposition = 'route_to_engineering'
    AND NOT EXISTS (
      SELECT 1 FROM public.improvement_signal_submissions AS s
      WHERE s.id = NEW.submission_id AND s.organization_id = NEW.organization_id
        AND public.current_operator_improvement_disclosure_digest(s.operator_request_id, s.organization_id)
          = NEW.reviewed_disclosure_digest_sha256) THEN
    RAISE EXCEPTION 'routing an operator improvement needs the current customer-approved proposal'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_operator_improvement_triage_disclosure() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.operator_improvement_plan_source_authorized(p_triage_review_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.improvement_signal_triage_reviews AS triage
    JOIN public.improvement_signal_submissions AS submission
      ON submission.id = triage.submission_id
      AND submission.organization_id = triage.organization_id
    WHERE triage.id = p_triage_review_id
      AND triage.signal_kind = 'operator_reported_improvement'
      AND triage.reviewed_summary IS NOT NULL
      AND public.current_operator_improvement_disclosure_digest(submission.operator_request_id, submission.organization_id)
        = triage.reviewed_disclosure_digest_sha256
      AND coalesce((
        SELECT policy.approved
        FROM public.organization_forgewing_data_policy_events AS policy
        WHERE policy.organization_id = triage.organization_id
          AND policy.provider = 'anthropic'
          AND policy.content_class = 'text_excerpts'
        ORDER BY policy.recorded_at DESC, policy.id DESC
        LIMIT 1), false)
  );
$$;
ALTER FUNCTION public.operator_improvement_plan_source_authorized(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.operator_improvement_plan_source_authorized(uuid)
  FROM PUBLIC, anon, authenticated, service_role, forgewing_engineering_worker;
