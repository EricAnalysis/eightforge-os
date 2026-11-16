\set ON_ERROR_STOP 1
-- Run on a disposable database after Gate 3 migrations through 20261116121000.
-- No fixture survives the outer rollback.
BEGIN;
-- Disposable test only: exercise the authoritative path under its explicit mode.
UPDATE extraction_authority_private.canonical_authority_mode
  SET mode = 'authoritative', reason = 'disposable authoritative-path test';
SET LOCAL request.jwt.claim.role = 'service_role';
CREATE TEMP TABLE gate3_a1_pointer_test (
  org_id uuid NOT NULL, doc_id uuid NOT NULL, empty_doc_id uuid NOT NULL,
  source_id uuid NOT NULL, extraction_id uuid, publication_id uuid
) ON COMMIT DROP;

DO $$
DECLARE
  v_org uuid := gen_random_uuid();
  v_doc uuid := gen_random_uuid();
  v_empty uuid := gen_random_uuid();
  v_source uuid := gen_random_uuid();
  v_reserved record;
  v_published record;
  v_authority record;
BEGIN
  INSERT INTO public.organizations(id,name) VALUES (v_org,'Gate 3 A1 pointer probe');
  INSERT INTO public.documents(id,organization_id,name,storage_path) VALUES
    (v_doc,v_org,'A1 pointer probe','a1-pointer/probe'),
    (v_empty,v_org,'A1 empty backfill probe','a1-pointer/empty');
  INSERT INTO public.extraction_source_artifacts(
    id,organization_id,source_document_id,source_sha256,
    storage_object_version,media_type_sniffed,byte_length,storage_bucket,storage_path
  ) VALUES (v_source,v_org,v_doc,repeat('a',64),'v1','application/pdf',10,
    'documents','a1-pointer/probe');
  SELECT * INTO v_reserved FROM public.reserve_blob_extraction_publication(
    v_doc,v_org,'insert','{"fields":{"typed_fields":{"contract_number":"A-1"}}}'::jsonb,NULL,NULL);
  SELECT * INTO v_published FROM public.publish_verified_blob_extraction_reservation(
    v_reserved.reservation_id,v_reserved.authority_version,
    ARRAY[v_reserved.candidate_id],v_reserved.candidate_id,
    v_source,repeat('a',64),'v1','a1-pointer-probe-1','extraction_processing');
  SELECT * INTO v_authority FROM public.document_extraction_authority a WHERE a.document_id=v_doc;
  IF v_published.replayed OR v_authority.current_publication_id IS DISTINCT FROM v_published.publication_id
     OR v_authority.authority_version IS DISTINCT FROM v_published.authority_version
     OR v_authority.preferred_extraction_id IS DISTINCT FROM v_published.preferred_extraction_id THEN
    RAISE EXCEPTION 'verified wrapper did not close A1 pointer';
  END IF;
  INSERT INTO gate3_a1_pointer_test VALUES
    (v_org,v_doc,v_empty,v_source,v_published.extraction_id,v_published.publication_id);
END $$;
SET CONSTRAINTS a1_current_publication_consistency IMMEDIATE;
SET CONSTRAINTS a1_current_publication_consistency DEFERRED;
DO $$ BEGIN RAISE NOTICE 'A1 pointer: verified wrapper accepted'; END $$;

-- A callable legacy publisher may do its inner work but cannot COMMIT a
-- version advance without the immutable verified publication and pointer.
DO $$
DECLARE
  v_ids gate3_a1_pointer_test%ROWTYPE;
  v_reserved record;
  v_rejected boolean := false;
BEGIN
  SELECT * INTO v_ids FROM gate3_a1_pointer_test;
  BEGIN
    SELECT * INTO v_reserved FROM public.reserve_blob_extraction_publication(
      v_ids.doc_id,v_ids.org_id,'insert','{"fields":{"typed_fields":{"contract_number":"A-2"}}}'::jsonb,NULL,NULL);
    PERFORM public.publish_blob_extraction_reservation(
      v_reserved.reservation_id,v_reserved.authority_version,
      ARRAY[v_reserved.candidate_id,v_ids.extraction_id],v_reserved.candidate_id);
    EXECUTE 'SET CONSTRAINTS a1_current_publication_consistency IMMEDIATE';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    v_rejected := true;
  END;
  IF NOT v_rejected THEN RAISE EXCEPTION 'legacy A1 publish bypass accepted'; END IF;
  IF EXISTS (SELECT 1 FROM public.document_extraction_authority a
             WHERE a.document_id=v_ids.doc_id
               AND (a.authority_version<>1 OR a.current_publication_id<>v_ids.publication_id)) THEN
    RAISE EXCEPTION 'legacy publish changed current authority';
  END IF;
  RAISE NOTICE 'A1 pointer: owner-context legacy publish refused';
END $$;

DO $$
DECLARE
  v_ids gate3_a1_pointer_test%ROWTYPE;
  v_rejected boolean := false;
BEGIN
  SELECT * INTO v_ids FROM gate3_a1_pointer_test;
  BEGIN
    PERFORM public.backfill_blob_extraction_authority(
      v_ids.empty_doc_id,v_ids.org_id,'{}'::uuid[],NULL);
  EXCEPTION WHEN SQLSTATE '55000' THEN
    v_rejected := true;
  END;
  IF NOT v_rejected OR EXISTS (SELECT 1 FROM public.document_extraction_authority a
                              WHERE a.document_id=v_ids.empty_doc_id) THEN
    RAISE EXCEPTION 'legacy empty backfill bypass accepted';
  END IF;
  RAISE NOTICE 'A1 pointer: owner-context legacy backfill refused';
END $$;

-- The guarded reader must never serve a publication whose pointer version or
-- preferred extraction disagrees with the authority row, even transiently.
DO $$
DECLARE
  v_ids gate3_a1_pointer_test%ROWTYPE;
  v_status text;
  v_count integer;
  v_rejected boolean := false;
BEGIN
  SELECT * INTO v_ids FROM gate3_a1_pointer_test;
  BEGIN
    UPDATE public.document_extraction_authority a
      SET authority_version = authority_version + 1
      WHERE a.document_id=v_ids.doc_id;
    SELECT max(r.publication_status),count(r.fact_id) INTO v_status,v_count
      FROM public.read_a2_current_document_facts(v_ids.org_id,v_ids.doc_id) r;
    IF v_status <> 'stale' OR v_count <> 0 THEN
      RAISE EXCEPTION 'mismatched A1 pointer served facts: %, %',v_status,v_count;
    END IF;
    EXECUTE 'SET CONSTRAINTS a1_current_publication_consistency IMMEDIATE';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    v_rejected := true;
  END;
  IF NOT v_rejected THEN RAISE EXCEPTION 'mismatched A1 pointer committed'; END IF;
  RAISE NOTICE 'A1 pointer: stale reader and deferred consistency refusal';
END $$;

ROLLBACK;
