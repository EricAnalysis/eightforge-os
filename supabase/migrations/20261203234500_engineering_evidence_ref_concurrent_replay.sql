-- Engineering evidence references: concurrent exact replay (G-phase finding).
--
-- 20261203233000 checked for an existing row and then inserted. Two concurrent
-- identical attaches both missed the check; the second insert then hit
-- UNIQUE (submission_id, ref_digest_sha256) and surfaced as 23505, which the
-- service reports as digest_conflict. Data stayed correct (one row) but an
-- exact replay was misreported as a conflict.
--
-- The writer now inserts with ON CONFLICT DO NOTHING on that unique key (named
-- by constraint: the RETURNS TABLE column ref_digest_sha256 would make a column
-- list ambiguous). A
-- concurrent second caller waits for the first transaction, inserts nothing,
-- re-reads the committed row and returns it with inserted=false. A different
-- kind or identity under the same digest is still refused 23505, as before.
-- Signature, owner, grants, checks and every other rule are unchanged; no row
-- is touched.

BEGIN;

CREATE OR REPLACE FUNCTION public.attach_improvement_engineering_evidence_ref(
  p_reviewer_id uuid, p_submission_id uuid, p_ref_id uuid, p_kind text, p_identity jsonb,
  p_ref_digest_sha256 text, p_attached_at timestamptz
) RETURNS TABLE(ref_id uuid, ref_digest_sha256 text, inserted boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_sub record;
  v_existing public.improvement_engineering_evidence_refs%ROWTYPE;
  v_inserted uuid;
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

  INSERT INTO public.improvement_engineering_evidence_refs AS r (
    id, submission_id, organization_id, signal_kind, schema_version, kind, scope, identity, ref_digest_sha256,
    attached_by, attached_at, source)
  VALUES (p_ref_id, v_sub.id, v_sub.organization_id, v_sub.signal_kind, 'qualification_evidence_ref_v1', p_kind,
    'engineering_evidence', p_identity, p_ref_digest_sha256, p_reviewer_id, p_attached_at, 'reviewer_attached')
  ON CONFLICT ON CONSTRAINT improvement_engineering_evidence_refs_unique DO NOTHING
  RETURNING r.id INTO v_inserted;
  IF v_inserted IS NOT NULL THEN
    RETURN QUERY SELECT v_inserted, p_ref_digest_sha256, true;
    RETURN;
  END IF;

  SELECT * INTO v_existing FROM public.improvement_engineering_evidence_refs r
    WHERE r.submission_id = p_submission_id AND r.ref_digest_sha256 = p_ref_digest_sha256;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'engineering evidence reference not readable after conflict' USING ERRCODE = '55000';
  END IF;
  IF v_existing.kind IS DISTINCT FROM p_kind OR v_existing.identity IS DISTINCT FROM p_identity THEN
    RAISE EXCEPTION 'engineering evidence digest conflict' USING ERRCODE = '23505';
  END IF;
  RETURN QUERY SELECT v_existing.id, v_existing.ref_digest_sha256, false;
END $$;

ALTER FUNCTION public.attach_improvement_engineering_evidence_ref(uuid, uuid, uuid, text, jsonb, text, timestamptz)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION
  public.attach_improvement_engineering_evidence_ref(uuid, uuid, uuid, text, jsonb, text, timestamptz)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.attach_improvement_engineering_evidence_ref(uuid, uuid, uuid, text, jsonb, text, timestamptz) TO service_role;

COMMIT;
