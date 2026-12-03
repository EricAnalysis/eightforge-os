-- G-5 (2026-12-03, owner-approved Option 1): customer-approved shareable
-- improvement proposal.
--
-- Four kinds of text stay separate:
--   1. the original operator statement: tenant-local in
--      improvement_conversation_requests; never readable by the platform;
--   2. the customer-approved proposal (this table): text an organization
--      owner/admin explicitly approved for EightForge platform staff, which is
--      the only customer-authored request text platform reviewers may read;
--   3. the reviewer summary: improvement_signal_triage_reviews.reviewed_summary
--      (D-1), written by the platform reviewer;
--   4. the engineering plan: built from (3) and approved evidence (G-6).
--
-- The pattern is reused from the intake and workflow-review contracts: a sole
-- SECURITY DEFINER writer, no INSERT grant, an append-only trigger, a digest
-- re-derived in SQL, idempotent replay, and an organization-bound composite FK.
-- Approval is never inferred: requests without a row here stay blocked from
-- engineering routing, which a database trigger enforces below. Approving for
-- platform staff is not approval for any AI provider; that remains
-- organization_forgewing_data_policy_events (checked by G-6).

CREATE TABLE IF NOT EXISTS public.improvement_request_disclosures (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  request_id uuid NOT NULL,
  approved_by uuid NOT NULL REFERENCES public.user_profiles(id) ON DELETE RESTRICT,
  approved_text text NOT NULL CHECK (
    char_length(approved_text) <= 2000
    AND approved_text ~ '[^\t\n\v\f\r    -     　﻿]'),
  approved_text_digest_sha256 text NOT NULL CHECK (approved_text_digest_sha256 ~ '^[a-f0-9]{64}$'),
  purpose text NOT NULL CHECK (purpose = 'platform_improvement_triage'),
  recipient_scope text NOT NULL CHECK (recipient_scope = 'eightforge_platform_staff'),
  approved_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT improvement_request_disclosures_request_fk FOREIGN KEY (request_id, organization_id)
    REFERENCES public.improvement_conversation_requests(id, organization_id) ON DELETE RESTRICT,
  -- One approval per request. Different text needs a new request with a new
  -- explicit approval; an approved proposal is never edited.
  CONSTRAINT improvement_request_disclosures_request_unique UNIQUE (request_id)
);

CREATE OR REPLACE FUNCTION public.reject_improvement_request_disclosure_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'improvement_request_disclosures is append-only: % rejected', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
DROP TRIGGER IF EXISTS improvement_request_disclosures_immutable ON public.improvement_request_disclosures;
CREATE TRIGGER improvement_request_disclosures_immutable
  BEFORE UPDATE OR DELETE ON public.improvement_request_disclosures
  FOR EACH ROW EXECUTE FUNCTION public.reject_improvement_request_disclosure_mutation();
ALTER TABLE public.improvement_request_disclosures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.improvement_request_disclosures FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.improvement_request_disclosures TO service_role;
REVOKE ALL ON FUNCTION public.reject_improvement_request_disclosure_mutation() FROM PUBLIC, anon, authenticated, service_role;

-- Sole writer. An organization owner/admin approves the exact text. The client
-- sends the digest of the text it displayed; the function re-derives it and
-- refuses any mismatch, so the approval binds to that exact content.
CREATE OR REPLACE FUNCTION public.approve_operator_improvement_disclosure(
  p_organization_id uuid, p_actor_id uuid, p_request_id uuid, p_disclosure_id uuid,
  p_approved_text text, p_approved_text_digest_sha256 text
)
RETURNS TABLE(disclosure_id uuid, approved_text_digest_sha256 text, inserted boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_digest text;
  v_existing public.improvement_request_disclosures%ROWTYPE;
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
  SELECT * INTO v_existing FROM public.improvement_request_disclosures AS d WHERE d.request_id = p_request_id;
  IF v_existing.id IS NOT NULL THEN
    IF v_existing.approved_text_digest_sha256 IS DISTINCT FROM v_digest THEN
      RAISE EXCEPTION 'improvement disclosure already approved with different text' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_existing.id, v_existing.approved_text_digest_sha256, false;
    RETURN;
  END IF;
  INSERT INTO public.improvement_request_disclosures (
    id, organization_id, request_id, approved_by, approved_text, approved_text_digest_sha256,
    purpose, recipient_scope)
  VALUES (p_disclosure_id, p_organization_id, p_request_id, p_actor_id, p_approved_text, v_digest,
    'platform_improvement_triage', 'eightforge_platform_staff');
  RETURN QUERY SELECT p_disclosure_id, v_digest, true;
END;
$$;
ALTER FUNCTION public.approve_operator_improvement_disclosure(uuid,uuid,uuid,uuid,text,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.approve_operator_improvement_disclosure(uuid,uuid,uuid,uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.approve_operator_improvement_disclosure(uuid,uuid,uuid,uuid,text,text)
  TO service_role;

-- Triage binds a routed operator request to the exact approved proposal the
-- reviewer read. A pre-check fails loudly rather than backfill: an existing
-- routed operator row has no approved proposal to bind to.
DO $g5$
DECLARE v_rows bigint;
BEGIN
  SELECT count(*) INTO v_rows FROM public.improvement_signal_triage_reviews
  WHERE signal_kind = 'operator_reported_improvement' AND disposition = 'route_to_engineering';
  IF v_rows > 0 THEN
    RAISE EXCEPTION 'G-5: % routed operator triage row(s) predate approved disclosure; resolve by human re-triage, not backfill', v_rows
      USING ERRCODE = '23514';
  END IF;
END
$g5$;

ALTER TABLE public.improvement_signal_triage_reviews
  ADD COLUMN IF NOT EXISTS reviewed_disclosure_digest_sha256 text;
ALTER TABLE public.improvement_signal_triage_reviews
  ADD CONSTRAINT improvement_signal_triage_reviewed_disclosure_check CHECK ((CASE
    WHEN signal_kind = 'operator_reported_improvement' AND disposition = 'route_to_engineering'
      THEN reviewed_disclosure_digest_sha256 ~ '^[a-f0-9]{64}$'
    ELSE reviewed_disclosure_digest_sha256 IS NULL
  END) IS TRUE);

CREATE OR REPLACE FUNCTION public.guard_operator_improvement_triage_disclosure()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.signal_kind = 'operator_reported_improvement' AND NEW.disposition = 'route_to_engineering'
    AND NOT EXISTS (
      SELECT 1 FROM public.improvement_signal_submissions AS s
      JOIN public.improvement_request_disclosures AS d
        ON d.request_id = s.operator_request_id AND d.organization_id = s.organization_id
      WHERE s.id = NEW.submission_id AND s.organization_id = NEW.organization_id
        AND d.approved_text_digest_sha256 = NEW.reviewed_disclosure_digest_sha256) THEN
    RAISE EXCEPTION 'routing an operator improvement needs the exact customer-approved proposal'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_operator_improvement_triage_disclosure() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS improvement_signal_triage_disclosure_guard ON public.improvement_signal_triage_reviews;
CREATE TRIGGER improvement_signal_triage_disclosure_guard
  BEFORE INSERT ON public.improvement_signal_triage_reviews
  FOR EACH ROW EXECUTE FUNCTION public.guard_operator_improvement_triage_disclosure();
