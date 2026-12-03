-- V1 final authority acceptance (V1-B1), upgrade control, part 1 of 2.
-- DISPOSABLE databases only. Run on a database migrated through 20261117290000
-- (before 20261117300000_v1_acceptance_closure):
--   python scripts/verify-v1-sql-disposable.py upgrade 20261117290000 \
--     verify-v1-acceptance-source-upgrade-pre.sql verify-v1-acceptance-source-upgrade-post.sql
-- Stages the states the pre-fix lock order could leave behind after two
-- overlapping uploads committed: a materialized pair naming an older artifact
-- than document_current_source(), and a manual rank bound to that stale pair.
-- A consistent ranked document is the control. Commits (part 2 reads it).
\set ON_ERROR_STOP 1
BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'extraction_authority_private' AND p.proname = 'a2_final_adjacent_sentences') THEN
    RAISE EXCEPTION 'upgrade pre-state must be built before 20261117300000';
  END IF;
END $$;
CREATE TABLE public.sau_source_fixture (k text PRIMARY KEY, id uuid NOT NULL, sha text);
INSERT INTO public.sau_source_fixture(k, id) VALUES ('org', gen_random_uuid()), ('project', gen_random_uuid()),
  ('drift', gen_random_uuid()), ('drift_ranked', gen_random_uuid()), ('control', gen_random_uuid());
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.sau_source_fixture WHERE k = p $$;
INSERT INTO public.organizations(id, name) VALUES (pg_temp.id('org'), 'V1 acceptance source upgrade org');
INSERT INTO public.projects(id, organization_id, name) VALUES (pg_temp.id('project'), pg_temp.id('org'), 'source upgrade project');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
  SELECT pg_temp.id(k), pg_temp.id('org'), pg_temp.id('project'), k, 'sau/' || k, 'contract'
    FROM unnest(ARRAY['drift', 'drift_ranked', 'control']) k;
CREATE FUNCTION pg_temp.artifact(p_doc text, p_version text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path, created_at)
    VALUES (v, pg_temp.id('org'), pg_temp.id(p_doc), encode(sha256(convert_to(p_version, 'UTF8')), 'hex'), p_version,
      'application/pdf', 1, 'documents', 'sau/' || p_version, clock_timestamp());
  INSERT INTO public.sau_source_fixture(k, id, sha) VALUES (p_version, v, encode(sha256(convert_to(p_version, 'UTF8')), 'hex'));
  RETURN v;
END $$;
SELECT pg_temp.artifact('drift', 'drift-older'), pg_temp.artifact('drift', 'drift-newer');
SELECT pg_temp.artifact('drift_ranked', 'ranked-older'), pg_temp.artifact('drift_ranked', 'ranked-newer');
SELECT pg_temp.artifact('control', 'control-only');
-- The race outcome: the pair names the older artifact (direct maintenance write;
-- the guard does not apply outside member requests).
UPDATE public.documents d SET current_source_sha256 = f.sha, current_source_artifact_id = f.id
  FROM public.sau_source_fixture f WHERE d.id = pg_temp.id('drift') AND f.k = 'drift-older';
UPDATE public.documents d SET current_source_sha256 = f.sha, current_source_artifact_id = f.id,
    operator_override_precedence = true, precedence_rank = 1, precedence_source_sha256 = f.sha
  FROM public.sau_source_fixture f WHERE d.id = pg_temp.id('drift_ranked') AND f.k = 'ranked-older';
UPDATE public.documents SET operator_override_precedence = true, precedence_rank = 2, precedence_source_sha256 = current_source_sha256
 WHERE id = pg_temp.id('control');
DO $$ BEGIN
  IF (SELECT count(*) FROM public.documents d
        CROSS JOIN LATERAL extraction_authority_private.document_current_source(d.organization_id, d.id) c
       WHERE d.project_id = pg_temp.id('project') AND d.current_source_artifact_id IS DISTINCT FROM c.source_artifact_id) <> 2 THEN
    RAISE EXCEPTION 'SAS0 expected two drifted pairs in the pre-state';
  END IF;
  RAISE NOTICE 'SAS0_PRE_STATE_TWO_DRIFTED_PAIRS_ONE_STALE_RANK=PASS';
END $$;
COMMIT;
