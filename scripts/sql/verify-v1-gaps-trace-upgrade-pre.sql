-- V1 remaining acceptance gaps: the intelligence_trace source stamp backfill,
-- part 1 of 2. DISPOSABLE databases only. Run on a database migrated through
-- 20261117300000 (before 20261117310000):
--   python scripts/verify-v1-sql-disposable.py upgrade 20261117300000 \
--     verify-v1-gaps-trace-upgrade-pre.sql verify-v1-gaps-trace-upgrade-post.sql
-- Commits five documents (part 2 reads them): one source history; two
-- different source histories; no source; a trace already stamped; no trace.
\set ON_ERROR_STOP 1
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'authority_decision_receipts' AND column_name = 'intent_format') THEN
    RAISE EXCEPTION 'upgrade pre-state must be built before 20261117310000';
  END IF;
END $$;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);
SELECT set_config('request.jwt.claim.role', 'service_role', false);
CREATE TABLE public.tb_fixture (k text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO public.tb_fixture VALUES ('org', gen_random_uuid()), ('project', gen_random_uuid()), ('single', gen_random_uuid()),
  ('multi', gen_random_uuid()), ('sourceless', gen_random_uuid()), ('prestamped', gen_random_uuid()), ('notrace', gen_random_uuid());
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.tb_fixture WHERE k = p $$;
INSERT INTO public.organizations(id, name) VALUES (pg_temp.id('org'), 'trace backfill org');
INSERT INTO public.projects(id, organization_id, name) VALUES (pg_temp.id('project'), pg_temp.id('org'), 'trace backfill project');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type, intelligence_trace)
  SELECT pg_temp.id(k), pg_temp.id('org'), pg_temp.id('project'), k, 'tb/' || k, 'contract',
    CASE k WHEN 'notrace' THEN NULL
           WHEN 'prestamped' THEN jsonb_build_object('facts', '{}'::jsonb, 'source_identity',
             jsonb_build_object('version', 'trace_source_identity_v1', 'source_sha256', repeat('f', 64)))
           ELSE jsonb_build_object('facts', jsonb_build_object('nte_amount', 61700)) END
    FROM unnest(ARRAY['single', 'multi', 'sourceless', 'prestamped', 'notrace']) k;
INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256, storage_object_version,
    media_type_sniffed, byte_length, storage_bucket, storage_path, created_at)
  SELECT gen_random_uuid(), pg_temp.id('org'), pg_temp.id(k), repeat(c, 64), v, 'application/pdf', 1, 'documents', 'tb/' || k,
    clock_timestamp() + (n || ' seconds')::interval
    FROM (VALUES ('single', 'a', 'v1', 0), ('multi', 'b', 'v1', 0), ('multi', 'c', 'v2', 1), ('prestamped', 'd', 'v1', 0),
                 ('notrace', 'e', 'v1', 0)) v(k, c, v, n);
DO $$ BEGIN
  IF (SELECT current_source_sha256 FROM public.documents WHERE id = pg_temp.id('multi')) IS DISTINCT FROM repeat('c', 64)
     OR (SELECT current_source_sha256 FROM public.documents WHERE id = pg_temp.id('single')) IS DISTINCT FROM repeat('a', 64)
     OR (SELECT current_source_sha256 FROM public.documents WHERE id = pg_temp.id('sourceless')) IS NOT NULL THEN
    RAISE EXCEPTION 'TB pre: current source identity not maintained as expected';
  END IF;
  IF EXISTS (SELECT 1 FROM public.documents WHERE project_id = pg_temp.id('project') AND id <> pg_temp.id('prestamped')
       AND intelligence_trace ? 'source_identity') THEN
    RAISE EXCEPTION 'TB pre: a trace is stamped before the upgrade';
  END IF;
  RAISE NOTICE 'TB0_PRE_UPGRADE_TRACES_RECORDED=PASS (5 documents)';
END $$;
