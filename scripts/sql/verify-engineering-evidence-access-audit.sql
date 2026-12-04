BEGIN;

DO $$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.engineering_evidence_access_events'::regclass) THEN
    RAISE EXCEPTION 'engineering evidence audit RLS absent';
  END IF;
  IF has_table_privilege('anon', 'public.engineering_evidence_access_events', 'SELECT')
    OR has_table_privilege('authenticated', 'public.engineering_evidence_access_events', 'SELECT')
    OR has_table_privilege('authenticated', 'public.engineering_evidence_access_events', 'INSERT')
    OR has_table_privilege('service_role', 'public.engineering_evidence_access_events', 'UPDATE') THEN
    RAISE EXCEPTION 'engineering evidence audit grants too broad';
  END IF;
END $$;

INSERT INTO public.engineering_evidence_access_events (
  id, request_id, actor_id, execution_context, ref_digest_sha256, artifact_identity,
  retrieved_sha256, provider_id, authorization_decision, retrieval, provider_disclosure
) VALUES (
  '11111111-1111-4111-8111-111111111111', 'run4-local-test',
  '22222222-2222-4222-8222-222222222222', 'controlled_engineering_qualification',
  repeat('a', 64), '{"repository":"EricAnalysis/eightforge-os"}'::jsonb,
  repeat('b', 64), NULL, 'allowed', 'verified', 'withheld'
);

DO $$
BEGIN
  IF (SELECT count(*) FROM public.engineering_evidence_access_events
      WHERE request_id = 'run4-local-test') <> 1 THEN
    RAISE EXCEPTION 'engineering evidence audit insert failed';
  END IF;
  BEGIN
    UPDATE public.engineering_evidence_access_events SET authorization_decision = 'denied'
      WHERE request_id = 'run4-local-test';
    RAISE EXCEPTION 'engineering evidence audit update unexpectedly succeeded';
  EXCEPTION WHEN sqlstate '55000' THEN NULL;
  END;
  BEGIN
    DELETE FROM public.engineering_evidence_access_events WHERE request_id = 'run4-local-test';
    RAISE EXCEPTION 'engineering evidence audit delete unexpectedly succeeded';
  EXCEPTION WHEN sqlstate '55000' THEN NULL;
  END;
END $$;

ROLLBACK;
