-- V1 final authority acceptance (V1-R1, V1-B1): the receipt lookup the
-- relationship route uses for receipt-first retries, and the serialized
-- current-source maintenance. DISPOSABLE databases only; rolls back.
-- The two-connection overlap itself is scripts/verify-v1-source-identity-concurrency.sh.
\set ON_ERROR_STOP 1
BEGIN;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
CREATE TEMP TABLE ac_ids (k text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO ac_ids VALUES ('org', gen_random_uuid()), ('org2', gen_random_uuid()), ('project', gen_random_uuid()),
  ('actor', gen_random_uuid()), ('doc', gen_random_uuid());
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM ac_ids WHERE k = p $$;
INSERT INTO public.organizations(id, name) VALUES (pg_temp.id('org'), 'acceptance org'), (pg_temp.id('org2'), 'other tenant');
INSERT INTO public.projects(id, organization_id, name) VALUES (pg_temp.id('project'), pg_temp.id('org'), 'acceptance project');

-- AC1 the receipt lookup: the recorded kind in the caller's organization only.
INSERT INTO public.authority_decision_receipts(organization_id, request_id, decision_kind, project_id, request_digest, result, actor_id)
  VALUES (pg_temp.id('org'), 'ac-link-1', 'relationship', pg_temp.id('project'), md5('ac'), '{"relationship_id":null,"changed":true}', pg_temp.id('actor'));
DO $$ BEGIN
  IF public.authority_decision_receipt_kind(pg_temp.id('org'), 'ac-link-1') IS DISTINCT FROM 'relationship'
     OR public.authority_decision_receipt_kind(pg_temp.id('org'), 'ac-unknown') IS NOT NULL
     OR public.authority_decision_receipt_kind(pg_temp.id('org2'), 'ac-link-1') IS NOT NULL THEN
    RAISE EXCEPTION 'AC1 receipt lookup scope';
  END IF;
  RAISE NOTICE 'AC1_RECEIPT_KIND_SCOPED_TO_ORGANIZATION=PASS';
END $$;

-- AC2 only the service role can call it; the receipts stay unreadable directly.
DO $$ BEGIN
  IF has_function_privilege('anon', 'public.authority_decision_receipt_kind(uuid, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.authority_decision_receipt_kind(uuid, text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.authority_decision_receipt_kind(uuid, text)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'public.authority_decision_receipts', 'SELECT')
     OR has_table_privilege('service_role', 'public.authority_decision_receipts', 'SELECT') THEN
    RAISE EXCEPTION 'AC2 receipt lookup grants';
  END IF;
  RAISE NOTICE 'AC2_RECEIPT_LOOKUP_SERVICE_ONLY_TABLE_UNREADABLE=PASS';
END $$;

-- AC3 single-connection maintenance still derives the live source on every
-- source write (artifact fallback, then publication first) and the sync
-- helper stays private.
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
  VALUES (pg_temp.id('doc'), pg_temp.id('org'), pg_temp.id('project'), 'ac', 'ac/ac', 'contract');
DO $$
DECLARE v_first uuid := gen_random_uuid(); v_second uuid := gen_random_uuid(); v record;
BEGIN
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256, storage_object_version,
      media_type_sniffed, byte_length, storage_bucket, storage_path, created_at)
    VALUES (v_first, pg_temp.id('org'), pg_temp.id('doc'), repeat('1', 64), 'v1', 'application/pdf', 1, 'documents', 'ac/1', clock_timestamp());
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256, storage_object_version,
      media_type_sniffed, byte_length, storage_bucket, storage_path, created_at)
    VALUES (v_second, pg_temp.id('org'), pg_temp.id('doc'), repeat('2', 64), 'v2', 'application/pdf', 1, 'documents', 'ac/2', clock_timestamp());
  SELECT d.current_source_artifact_id AS materialized, c.source_artifact_id AS live INTO v
    FROM public.documents d CROSS JOIN LATERAL extraction_authority_private.document_current_source(d.organization_id, d.id) c
   WHERE d.id = pg_temp.id('doc');
  IF v.materialized IS DISTINCT FROM v_second OR v.live IS DISTINCT FROM v_second THEN
    RAISE EXCEPTION 'AC3 artifact fallback: materialized % live %', v.materialized, v.live;
  END IF;
  IF has_function_privilege('service_role', 'extraction_authority_private.sync_document_current_source(uuid, uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'extraction_authority_private.sync_document_current_source(uuid, uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'AC3 sync helper is callable';
  END IF;
  RAISE NOTICE 'AC3_SOURCE_WRITES_MAINTAIN_LIVE_SOURCE_SYNC_PRIVATE=PASS';
END $$;
ROLLBACK;
