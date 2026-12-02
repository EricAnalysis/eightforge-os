-- Operator-confirmed improvement requests remain tenant-local. Only a strict,
-- text-free projection joins the existing platform triage and Plan V2 chain.
CREATE TABLE IF NOT EXISTS public.improvement_conversation_requests (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  submitted_by uuid NOT NULL REFERENCES public.user_profiles(id) ON DELETE RESTRICT,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE RESTRICT,
  statement text NOT NULL CHECK (char_length(btrim(statement)) BETWEEN 1 AND 2000),
  statement_digest_sha256 text NOT NULL CHECK (statement_digest_sha256 ~ '^[a-f0-9]{64}$'),
  request_kind text NOT NULL CHECK (request_kind IN ('defect', 'enhancement', 'unsure')),
  document_ids uuid[] NOT NULL DEFAULT '{}'::uuid[] CHECK (cardinality(document_ids) <= 10),
  idempotency_key uuid NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT improvement_conversation_requests_org_key_unique UNIQUE (organization_id, idempotency_key),
  CONSTRAINT improvement_conversation_requests_id_org_unique UNIQUE (id, organization_id)
);

CREATE INDEX IF NOT EXISTS improvement_conversation_requests_org_submitted_idx
  ON public.improvement_conversation_requests (organization_id, submitted_at DESC);

CREATE OR REPLACE FUNCTION public.reject_improvement_conversation_request_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'improvement_conversation_requests is append-only: % rejected', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
DROP TRIGGER IF EXISTS improvement_conversation_requests_immutable ON public.improvement_conversation_requests;
CREATE TRIGGER improvement_conversation_requests_immutable
  BEFORE UPDATE OR DELETE ON public.improvement_conversation_requests
  FOR EACH ROW EXECUTE FUNCTION public.reject_improvement_conversation_request_mutation();
ALTER TABLE public.improvement_conversation_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.improvement_conversation_requests FROM anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.improvement_conversation_requests TO service_role;
REVOKE ALL ON FUNCTION public.reject_improvement_conversation_request_mutation() FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.improvement_signal_submissions
  ADD COLUMN IF NOT EXISTS operator_request_id uuid;
DO $operator_request_fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.improvement_signal_submissions'::regclass
    AND conname = 'improvement_signal_submissions_operator_request_fk') THEN
    ALTER TABLE public.improvement_signal_submissions
      ADD CONSTRAINT improvement_signal_submissions_operator_request_fk
      FOREIGN KEY (operator_request_id, organization_id)
      REFERENCES public.improvement_conversation_requests(id, organization_id) ON DELETE RESTRICT;
  END IF;
END;
$operator_request_fk$;
CREATE UNIQUE INDEX IF NOT EXISTS improvement_signal_submissions_operator_request_unique
  ON public.improvement_signal_submissions (operator_request_id) WHERE operator_request_id IS NOT NULL;

-- The old friction_v1 branch retains every original shape and signal check.
-- The new branch is disjoint and carries no operator text or tenant identifiers.
ALTER TABLE public.improvement_signal_submissions
  DROP CONSTRAINT improvement_signal_submissions_schema_version_check,
  DROP CONSTRAINT improvement_signal_submissions_signal_kind_check,
  DROP CONSTRAINT improvement_signal_submissions_payload_shape_check;
ALTER TABLE public.improvement_signal_submissions
  ADD CONSTRAINT improvement_signal_submissions_source_shape_check CHECK (
    (schema_version = 'improvement_signal_submission_v1'
      AND operator_request_id IS NULL
      AND signal_kind IN ('recurring_deterministic_failure','recurring_manual_correction',
        'forgewing_rejected','qualification_demand','rule_semantics_review')
      AND jsonb_typeof(payload) = 'object'
      AND payload ?& ARRAY['schemaVersion','signalKind','code','catalogueFingerprint','counts',
        'recordRefs','rootCauseCategory','defectClass']
      AND (payload - ARRAY['schemaVersion','signalKind','code','catalogueFingerprint','counts',
        'recordRefs','rootCauseCategory','defectClass']) = '{}'::jsonb
      AND payload->>'schemaVersion' = 'friction_signal_v1'
      AND payload->>'signalKind' = signal_kind AND payload->>'code' = signal_code
      AND jsonb_typeof(payload->'counts') = 'object'
      AND jsonb_typeof(payload->'recordRefs') = 'array'
      AND jsonb_array_length(payload->'recordRefs') <= 10)
    OR
    (schema_version = 'operator_improvement_submission_v1'
      AND operator_request_id IS NOT NULL
      AND signal_kind = 'operator_reported_improvement'
      AND signal_code = 'operator_reported_improvement'
      AND jsonb_typeof(payload) = 'object'
      AND payload ?& ARRAY['schemaVersion','signalKind','code','requestId','requestKind',
        'statementDigestSha256','evidenceRefs']
      AND (payload - ARRAY['schemaVersion','signalKind','code','requestId','requestKind',
        'statementDigestSha256','evidenceRefs']) = '{}'::jsonb
      AND payload->>'schemaVersion' = 'operator_improvement_v1'
      AND payload->>'signalKind' = signal_kind AND payload->>'code' = signal_code
      AND payload->>'requestId' = operator_request_id::text
      AND payload->>'requestKind' IN ('defect','enhancement','unsure')
      AND payload->>'statementDigestSha256' ~ '^[a-f0-9]{64}$'
      AND jsonb_typeof(payload->'evidenceRefs') = 'array'
      AND jsonb_array_length(payload->'evidenceRefs') <= 10)
  );

-- Human-approved text is provider-visible only after a platform owner routes
-- this exact request to engineering. Existing signal triage rows remain null.
ALTER TABLE public.improvement_signal_triage_reviews
  ADD COLUMN IF NOT EXISTS reviewed_summary text;
ALTER TABLE public.improvement_signal_triage_reviews
  ADD CONSTRAINT improvement_signal_triage_reviewed_summary_check CHECK (
    (signal_kind = 'operator_reported_improvement' AND disposition = 'route_to_engineering'
      AND char_length(btrim(reviewed_summary)) BETWEEN 1 AND 500)
    OR ((signal_kind <> 'operator_reported_improvement' OR disposition <> 'route_to_engineering')
      AND reviewed_summary IS NULL)
  );

CREATE OR REPLACE FUNCTION public.submit_operator_improvement_request(
  p_organization_id uuid, p_actor_id uuid, p_project_id uuid, p_document_ids uuid[],
  p_statement text, p_request_kind text, p_idempotency_key uuid,
  p_request_id uuid, p_submission_id uuid, p_payload jsonb, p_payload_digest_sha256 text
)
RETURNS TABLE(request_id uuid, submission_id uuid, inserted boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_existing public.improvement_conversation_requests%ROWTYPE;
  v_submission_id uuid;
  v_statement_digest text;
  v_evidence_refs jsonb;
  v_documents uuid[];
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
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_organization_id::text || ':' || p_idempotency_key::text, 0));
  SELECT * INTO v_existing FROM public.improvement_conversation_requests AS r
    WHERE r.organization_id = p_organization_id AND r.idempotency_key = p_idempotency_key;
  IF v_existing.id IS NOT NULL THEN
    IF v_existing.submitted_by IS DISTINCT FROM p_actor_id OR v_existing.project_id IS DISTINCT FROM p_project_id
      OR v_existing.statement IS DISTINCT FROM p_statement OR v_existing.request_kind IS DISTINCT FROM p_request_kind
      OR v_existing.document_ids IS DISTINCT FROM v_documents THEN
      RAISE EXCEPTION 'operator improvement replay conflict' USING ERRCODE = '23505';
    END IF;
    SELECT s.id INTO v_submission_id FROM public.improvement_signal_submissions AS s
      WHERE s.operator_request_id = v_existing.id AND s.organization_id = p_organization_id;
    IF v_submission_id IS NULL THEN
      RAISE EXCEPTION 'operator improvement replay incomplete' USING ERRCODE = '55000';
    END IF;
    RETURN QUERY SELECT v_existing.id, v_submission_id, false;
    RETURN;
  END IF;
  INSERT INTO public.improvement_conversation_requests (
    id, organization_id, submitted_by, project_id, statement, statement_digest_sha256,
    request_kind, document_ids, idempotency_key)
  VALUES (p_request_id, p_organization_id, p_actor_id, p_project_id, p_statement,
    v_statement_digest, p_request_kind, v_documents, p_idempotency_key);
  INSERT INTO public.improvement_signal_submissions (
    id, organization_id, schema_version, signal_kind, signal_code, payload, payload_digest_sha256,
    read_bounds, submitted_by, operator_request_id)
  VALUES (p_submission_id, p_organization_id, 'operator_improvement_submission_v1',
    'operator_reported_improvement', 'operator_reported_improvement', p_payload,
    p_payload_digest_sha256, '{}'::jsonb, p_actor_id, p_request_id);
  RETURN QUERY SELECT p_request_id, p_submission_id, true;
END;
$$;
ALTER FUNCTION public.submit_operator_improvement_request(uuid,uuid,uuid,uuid[],text,text,uuid,uuid,uuid,jsonb,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.submit_operator_improvement_request(uuid,uuid,uuid,uuid[],text,text,uuid,uuid,uuid,jsonb,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_operator_improvement_request(uuid,uuid,uuid,uuid[],text,text,uuid,uuid,uuid,jsonb,text)
  TO service_role;
