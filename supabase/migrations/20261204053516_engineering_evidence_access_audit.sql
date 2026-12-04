-- Controlled platform engineering-evidence access decisions. This journal
-- stores identities and digests, never artifact content or canonical facts.
-- Server-side trusted actor resolution is required before its sole INSERT path.
CREATE TABLE public.engineering_evidence_access_events (
  id uuid PRIMARY KEY,
  request_id text NOT NULL CHECK (length(request_id) BETWEEN 1 AND 128),
  actor_id uuid NOT NULL,
  execution_context text NOT NULL CHECK (execution_context = 'controlled_engineering_qualification'),
  ref_digest_sha256 text CHECK (ref_digest_sha256 ~ '^[a-f0-9]{64}$'),
  artifact_identity jsonb,
  retrieved_sha256 text CHECK (retrieved_sha256 ~ '^[a-f0-9]{64}$'),
  provider_id text CHECK (length(provider_id) BETWEEN 1 AND 80),
  authorization_decision text NOT NULL CHECK (authorization_decision IN ('allowed', 'denied')),
  retrieval text NOT NULL CHECK (retrieval IN ('verified', 'not_attempted', 'invalid_reference', 'digest_mismatch')),
  provider_disclosure text NOT NULL CHECK (provider_disclosure IN ('approved', 'withheld')),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT engineering_evidence_access_verified_digest CHECK
    (retrieval <> 'verified' OR (ref_digest_sha256 IS NOT NULL AND retrieved_sha256 IS NOT NULL)),
  CONSTRAINT engineering_evidence_access_disclosure_check CHECK
    (provider_disclosure <> 'approved' OR (authorization_decision = 'allowed' AND retrieval = 'verified' AND provider_id IS NOT NULL))
);

CREATE INDEX engineering_evidence_access_events_request_idx
  ON public.engineering_evidence_access_events (request_id, recorded_at);

COMMENT ON TABLE public.engineering_evidence_access_events IS
  'Append-only platform engineering evidence access and provider-disclosure decisions; artifact bytes are never stored.';

CREATE FUNCTION public.engineering_evidence_access_events_refuse_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'engineering evidence access events are append-only' USING ERRCODE = '55000';
END $$;

CREATE TRIGGER engineering_evidence_access_events_immutable
  BEFORE UPDATE OR DELETE ON public.engineering_evidence_access_events
  FOR EACH ROW EXECUTE FUNCTION public.engineering_evidence_access_events_refuse_mutation();
CREATE TRIGGER engineering_evidence_access_events_no_truncate
  BEFORE TRUNCATE ON public.engineering_evidence_access_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.engineering_evidence_access_events_refuse_mutation();

ALTER TABLE public.engineering_evidence_access_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.engineering_evidence_access_events FROM PUBLIC, anon, authenticated, service_role;
GRANT INSERT, SELECT ON TABLE public.engineering_evidence_access_events TO service_role;
REVOKE ALL ON FUNCTION public.engineering_evidence_access_events_refuse_mutation()
  FROM PUBLIC, anon, authenticated, service_role;
