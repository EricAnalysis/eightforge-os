-- Phase B: persist the qualification evidence reference contract
-- (lib/server/qualificationEvidenceRef.ts, qualification_evidence_ref_v1).
--
-- A reference names engineering evidence (a qualification manifest, case,
-- verifier assertion, run artifact or acceptance report) by hash or git object
-- id, attached to one improvement signal submission by the platform owner for
-- triage and planning. It is ENGINEERING evidence:
--   * never canonical truth: no canonical, Validator, Ask or project read path
--     reads this table;
--   * never a grant: holding or reading a reference gives no access to the
--     artifact it names; EightForge stores no artifact bytes here;
--   * never customer- or model-attached: the sole writer requires service_role
--     AND a current platform-owner grant for the attaching actor.
-- Append-only. The server computes the reference digest with the contract and
-- re-verifies it on every read; SQL enforces the exact identity shape per kind
-- so no prose, excerpt or extra key can be stored.

CREATE TABLE public.improvement_engineering_evidence_refs (
  id uuid PRIMARY KEY,
  submission_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  signal_kind text NOT NULL,
  schema_version text NOT NULL CHECK (schema_version = 'qualification_evidence_ref_v1'),
  kind text NOT NULL CHECK (kind IN ('qualification_manifest','qualification_case','verifier_assertion','run_artifact','acceptance_report')),
  scope text NOT NULL CHECK (scope = 'engineering_evidence'),
  identity jsonb NOT NULL,
  ref_digest_sha256 text NOT NULL CHECK (ref_digest_sha256 ~ '^[a-f0-9]{64}$'),
  attached_by uuid NOT NULL,
  attached_at timestamptz NOT NULL,
  source text NOT NULL CHECK (source = 'reviewer_attached'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT improvement_engineering_evidence_refs_submission_fkey
    FOREIGN KEY (submission_id, organization_id, signal_kind)
    REFERENCES public.improvement_signal_submissions(id, organization_id, signal_kind) ON DELETE RESTRICT,
  -- One reference to the same artifact per submission, whoever attaches it.
  CONSTRAINT improvement_engineering_evidence_refs_unique UNIQUE (submission_id, ref_digest_sha256)
);

CREATE INDEX improvement_engineering_evidence_refs_submission_idx
  ON public.improvement_engineering_evidence_refs (submission_id, recorded_at);

COMMENT ON TABLE public.improvement_engineering_evidence_refs IS
  'Append-only qualification evidence references (qualification_evidence_ref_v1) attached to an improvement submission by the platform owner. Engineering evidence only: never canonical truth, never an artifact access grant. Sole writer: attach_improvement_engineering_evidence_ref.';

CREATE FUNCTION public.improvement_engineering_evidence_refs_refuse_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'improvement engineering evidence references are append-only' USING ERRCODE = '55000';
END $$;

CREATE TRIGGER improvement_engineering_evidence_refs_immutable
  BEFORE UPDATE OR DELETE ON public.improvement_engineering_evidence_refs
  FOR EACH ROW EXECUTE FUNCTION public.improvement_engineering_evidence_refs_refuse_mutation();
CREATE TRIGGER improvement_engineering_evidence_refs_no_truncate
  BEFORE TRUNCATE ON public.improvement_engineering_evidence_refs
  FOR EACH STATEMENT EXECUTE FUNCTION public.improvement_engineering_evidence_refs_refuse_mutation();

-- Exact identity shape per kind, mirroring the contract's strict schemas.
-- (No NUL check: jsonb cannot hold U+0000, so a NUL never reaches here.)
CREATE FUNCTION public.qualification_evidence_identity_valid(p_kind text, p_identity jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_keys text[];
  sha text := '^[a-f0-9]{64}$';
  tok text := '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$';
  git text := '^([a-f0-9]{40}|[a-f0-9]{64})$';
  v_path text;
  v_seg text;
BEGIN
  IF p_identity IS NULL OR jsonb_typeof(p_identity) <> 'object' THEN RETURN false; END IF;
  SELECT array_agg(k ORDER BY k) INTO v_keys FROM jsonb_object_keys(p_identity) AS k;
  -- Every value except byteLength must be a JSON string.
  IF EXISTS (SELECT 1 FROM jsonb_each(p_identity) e WHERE e.key <> 'byteLength' AND jsonb_typeof(e.value) <> 'string') THEN
    RETURN false;
  END IF;
  CASE p_kind
    WHEN 'qualification_manifest' THEN
      RETURN v_keys = ARRAY['manifestSha256'] AND p_identity->>'manifestSha256' ~ sha;
    WHEN 'qualification_case' THEN
      RETURN v_keys = ARRAY['caseId','manifestSha256'] AND p_identity->>'manifestSha256' ~ sha AND p_identity->>'caseId' ~ tok;
    WHEN 'verifier_assertion' THEN
      RETURN v_keys = ARRAY['caseId','dimension','failClosedReason','manifestSha256']
        AND p_identity->>'manifestSha256' ~ sha AND p_identity->>'caseId' ~ tok AND p_identity->>'dimension' ~ tok
        AND p_identity->>'failClosedReason' ~ '^[a-z0-9_]{1,64}$';
    WHEN 'run_artifact' THEN
      IF NOT (v_keys = ARRAY['byteLength','fileName','runId','sha256']) OR jsonb_typeof(p_identity->'byteLength') <> 'number' THEN
        RETURN false;
      END IF;
      RETURN p_identity->>'runId' ~ tok AND p_identity->>'sha256' ~ sha
        AND p_identity->>'byteLength' ~ '^[0-9]+$' AND (p_identity->>'byteLength')::numeric <= 2147483648
        AND length(p_identity->>'fileName') BETWEEN 1 AND 200 AND p_identity->>'fileName' !~ '[/\\]'
        AND p_identity->>'fileName' NOT IN ('.', '..');
    WHEN 'acceptance_report' THEN
      IF NOT (v_keys = ARRAY['blobSha','commitSha','path','repository']) THEN RETURN false; END IF;
      v_path := p_identity->>'path';
      IF length(v_path) NOT BETWEEN 1 AND 300 OR left(v_path, 1) = '/' OR v_path ~ '\\' THEN
        RETURN false;
      END IF;
      FOREACH v_seg IN ARRAY string_to_array(v_path, '/') LOOP
        IF v_seg IN ('', '.', '..') THEN RETURN false; END IF;
      END LOOP;
      RETURN p_identity->>'repository' ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'
        AND p_identity->>'commitSha' ~ git AND p_identity->>'blobSha' ~ git;
    ELSE
      RETURN false;
  END CASE;
END $$;

ALTER TABLE public.improvement_engineering_evidence_refs
  ADD CONSTRAINT improvement_engineering_evidence_refs_identity_check
  CHECK (public.qualification_evidence_identity_valid(kind, identity));

-- Sole writer. Idempotent on (submission, digest): an exact replay returns the
-- first row; the same id with different content, or a non-owner, is refused.
CREATE FUNCTION public.attach_improvement_engineering_evidence_ref(
  p_reviewer_id uuid, p_submission_id uuid, p_ref_id uuid, p_kind text, p_identity jsonb,
  p_ref_digest_sha256 text, p_attached_at timestamptz
) RETURNS TABLE(ref_id uuid, ref_digest_sha256 text, inserted boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_sub record;
  v_existing public.improvement_engineering_evidence_refs%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_reviewer_id IS NULL OR p_submission_id IS NULL OR p_ref_id IS NULL OR p_attached_at IS NULL THEN
    RAISE EXCEPTION 'engineering evidence reference input required' USING ERRCODE = '22023';
  END IF;
  IF NOT public.is_platform_owner(p_reviewer_id) THEN
    RAISE EXCEPTION 'platform owner required' USING ERRCODE = '42501';
  END IF;
  IF NOT public.qualification_evidence_identity_valid(p_kind, p_identity)
     OR p_ref_digest_sha256 IS NULL OR p_ref_digest_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'invalid engineering evidence reference' USING ERRCODE = '22023';
  END IF;
  SELECT s.id, s.organization_id, s.signal_kind INTO v_sub
    FROM public.improvement_signal_submissions s WHERE s.id = p_submission_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'improvement submission not found' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_existing FROM public.improvement_engineering_evidence_refs r
    WHERE r.submission_id = p_submission_id AND r.ref_digest_sha256 = p_ref_digest_sha256;
  IF FOUND THEN
    IF v_existing.kind IS DISTINCT FROM p_kind OR v_existing.identity IS DISTINCT FROM p_identity THEN
      RAISE EXCEPTION 'engineering evidence digest conflict' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_existing.id, v_existing.ref_digest_sha256, false;
    RETURN;
  END IF;

  INSERT INTO public.improvement_engineering_evidence_refs(
    id, submission_id, organization_id, signal_kind, schema_version, kind, scope, identity, ref_digest_sha256,
    attached_by, attached_at, source)
  VALUES (p_ref_id, v_sub.id, v_sub.organization_id, v_sub.signal_kind, 'qualification_evidence_ref_v1', p_kind,
    'engineering_evidence', p_identity, p_ref_digest_sha256, p_reviewer_id, p_attached_at, 'reviewer_attached');
  RETURN QUERY SELECT p_ref_id, p_ref_digest_sha256, true;
END $$;

ALTER TABLE public.improvement_engineering_evidence_refs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.improvement_engineering_evidence_refs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.improvement_engineering_evidence_refs TO service_role;
REVOKE ALL ON FUNCTION
  public.improvement_engineering_evidence_refs_refuse_mutation(),
  public.qualification_evidence_identity_valid(text, jsonb),
  public.attach_improvement_engineering_evidence_ref(uuid, uuid, uuid, text, jsonb, text, timestamptz)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.qualification_evidence_identity_valid(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION
  public.attach_improvement_engineering_evidence_ref(uuid, uuid, uuid, text, jsonb, text, timestamptz) TO service_role;
