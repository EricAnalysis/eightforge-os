-- A1 source authority verification against the final (verified, mode-gated)
-- contract. Historical rows were seeded before A1. Every write made here,
-- including the disposable authoritative mode, rolls back.
BEGIN;
SET LOCAL request.jwt.claim.role = 'service_role';

INSERT INTO public.documents(id, organization_id, name, storage_path)
VALUES
  ('f9100000-0000-4000-8000-000000000011', 'f9100000-0000-4000-8000-000000000001', 'A1 document', 'a1/one'),
  ('f9100000-0000-4000-8000-000000000012', 'f9100000-0000-4000-8000-000000000001', 'A1 unpublished document', 'a1/two'),
  ('f9100000-0000-4000-8000-000000000013', 'f9100000-0000-4000-8000-000000000001', 'A1 fresh document', 'a1/three');
-- Verified source bytes, as trusted server processing records them.
INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
VALUES
  ('f9100000-0000-4000-8000-000000000031', 'f9100000-0000-4000-8000-000000000001',
   'f9100000-0000-4000-8000-000000000011', repeat('a', 64), 'v1', 'application/pdf', 1, 'documents', 'a1/one'),
  ('f9100000-0000-4000-8000-000000000033', 'f9100000-0000-4000-8000-000000000001',
   'f9100000-0000-4000-8000-000000000013', repeat('c', 64), 'v1', 'application/pdf', 1, 'documents', 'a1/three');

DO $$ BEGIN
  IF (SELECT count(*) FROM public.document_extractions
      WHERE id IN ('f9100000-0000-4000-8000-000000000021',
                   'f9100000-0000-4000-8000-000000000022',
                   'f9100000-0000-4000-8000-000000000023')) <> 3 THEN
    RAISE EXCEPTION 'A1 historical source setup missing';
  END IF;
END $$;

-- As deployed (shadow mode), A1 cannot create or move authority at all, and
-- the unverified legacy backfill is retired in every mode.
DO $$
DECLARE v_failed boolean;
BEGIN
  IF extraction_authority_private.current_authority_mode() IS DISTINCT FROM 'shadow' THEN
    RAISE EXCEPTION 'A1 fixture expects the deployed shadow mode';
  END IF;
  v_failed := false;
  BEGIN
    PERFORM * FROM public.reserve_blob_extraction_publication(
      'f9100000-0000-4000-8000-000000000013', 'f9100000-0000-4000-8000-000000000001',
      'insert', '{"extraction":{"text_preview":"fresh"}}'::jsonb);
  EXCEPTION WHEN sqlstate '55000' THEN
    v_failed := SQLERRM LIKE 'canonical extraction authority is not active%';
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'A1 reservation accepted in shadow mode'; END IF;
  v_failed := false;
  BEGIN
    PERFORM * FROM public.backfill_blob_extraction_authority(
      'f9100000-0000-4000-8000-000000000014', 'f9100000-0000-4000-8000-000000000001',
      ARRAY['f9100000-0000-4000-8000-000000000022'::uuid, 'f9100000-0000-4000-8000-000000000021'::uuid],
      'f9100000-0000-4000-8000-000000000021'::uuid);
  EXCEPTION WHEN sqlstate '55000' THEN v_failed := SQLERRM LIKE '%legacy backfill retired%';
  END;
  IF NOT v_failed OR EXISTS (SELECT 1 FROM public.document_extraction_authority) THEN
    RAISE EXCEPTION 'retired legacy backfill accepted';
  END IF;
END $$;

-- DISPOSABLE: exercise the authoritative path under its explicit mode. This
-- update rolls back with the fixture.
UPDATE extraction_authority_private.canonical_authority_mode
  SET mode = 'authoritative', reason = 'disposable A1 CI fixture';

DO $$
DECLARE
  v_reserve record;
  v_publish record;
  v_a uuid;
  v_b uuid;
  v_version bigint;
  v_failed boolean;
BEGIN
  -- A historical blob with an organization different from its parent document
  -- is refused before any authority exists.
  v_failed := false;
  BEGIN
    PERFORM * FROM public.reserve_blob_extraction_publication(
      'f9100000-0000-4000-8000-000000000015', 'f9100000-0000-4000-8000-000000000001',
      'insert', '{"extraction":{"text_preview":"x"}}'::jsonb);
  EXCEPTION WHEN insufficient_privilege THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'cross-tenant candidate entered authority'; END IF;

  -- A historical document (blobs, no authority) is refused by A1 and its
  -- source rows are untouched; only the verified LEG-2 bootstrap initializes it.
  v_failed := false;
  BEGIN
    PERFORM * FROM public.reserve_blob_extraction_publication(
      'f9100000-0000-4000-8000-000000000014', 'f9100000-0000-4000-8000-000000000001',
      'insert', '{"extraction":{"text_preview":"new"}}'::jsonb);
  EXCEPTION WHEN sqlstate '55000' THEN v_failed := SQLERRM = 'blob authority requires initial backfill';
  END;
  IF NOT v_failed
     OR (SELECT data FROM public.document_extractions WHERE id = 'f9100000-0000-4000-8000-000000000021')
        IS DISTINCT FROM '{"extraction":{"text_preview":"historical source"}}'::jsonb
     OR EXISTS (SELECT 1 FROM public.document_extraction_authority
                WHERE document_id = 'f9100000-0000-4000-8000-000000000014') THEN
    RAISE EXCEPTION 'historical document entered A1 without verified bootstrap';
  END IF;

  -- A failed first publication leaves no authority, blob or publication.
  SELECT * INTO v_reserve FROM public.reserve_blob_extraction_publication(
    'f9100000-0000-4000-8000-000000000013', 'f9100000-0000-4000-8000-000000000001',
    'insert', '{"extraction":{"text_preview":"fresh"}}'::jsonb);
  v_failed := false;
  BEGIN
    PERFORM * FROM public.publish_verified_blob_extraction_reservation(
      v_reserve.reservation_id, 0, '{}'::uuid[], v_reserve.candidate_id,
      'f9100000-0000-4000-8000-000000000033', repeat('c', 64), 'v1', 'a1-fresh-1', 'ci');
  EXCEPTION WHEN sqlstate '55000' THEN v_failed := true;
  END;
  IF NOT v_failed OR EXISTS (SELECT 1 FROM public.document_extraction_authority
                              WHERE document_id = 'f9100000-0000-4000-8000-000000000013')
     OR EXISTS (SELECT 1 FROM public.document_extractions
                 WHERE document_id = 'f9100000-0000-4000-8000-000000000013')
     OR EXISTS (SELECT 1 FROM public.document_extraction_publications
                 WHERE document_id = 'f9100000-0000-4000-8000-000000000013') THEN
    RAISE EXCEPTION 'failed first publication left partial authority';
  END IF;
  -- A new extraction needs verified source bytes; the artifact must match them.
  v_failed := false;
  BEGIN
    PERFORM * FROM public.publish_verified_blob_extraction_reservation(
      v_reserve.reservation_id, 0, ARRAY[v_reserve.candidate_id], v_reserve.candidate_id,
      NULL, NULL, NULL, 'a1-fresh-2', 'ci');
  EXCEPTION WHEN sqlstate '55000' THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'unverified new extraction published'; END IF;
  v_failed := false;
  BEGIN
    PERFORM * FROM public.publish_verified_blob_extraction_reservation(
      v_reserve.reservation_id, 0, ARRAY[v_reserve.candidate_id], v_reserve.candidate_id,
      'f9100000-0000-4000-8000-000000000033', repeat('d', 64), 'v1', 'a1-fresh-3', 'ci');
  EXCEPTION WHEN sqlstate '55000' THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'mismatched source bytes published'; END IF;
  SELECT * INTO v_publish FROM public.publish_verified_blob_extraction_reservation(
    v_reserve.reservation_id, 0, ARRAY[v_reserve.candidate_id], v_reserve.candidate_id,
    'f9100000-0000-4000-8000-000000000033', repeat('c', 64), 'v1', 'a1-fresh-4', 'ci');
  IF v_publish.authority_version <> 1 OR v_publish.replayed
     OR v_publish.source_artifact_id IS DISTINCT FROM 'f9100000-0000-4000-8000-000000000033'::uuid
     OR (SELECT current_publication_id FROM public.document_extraction_authority
          WHERE document_id = 'f9100000-0000-4000-8000-000000000013') IS DISTINCT FROM v_publish.publication_id THEN
    RAISE EXCEPTION 'first verified publication did not initialize authority';
  END IF;

  -- First usable extraction A is atomically inserted and published.
  SELECT * INTO v_reserve FROM public.reserve_blob_extraction_publication(
    'f9100000-0000-4000-8000-000000000011', 'f9100000-0000-4000-8000-000000000001',
    'insert', '{"extraction":{"text_preview":"source A"}}'::jsonb);
  IF v_reserve.authority_version <> 0 OR v_reserve.candidate_rank <> 0 THEN
    RAISE EXCEPTION 'initial reservation incorrect';
  END IF;
  v_a := v_reserve.candidate_id;
  SELECT * INTO v_publish FROM public.publish_verified_blob_extraction_reservation(
    v_reserve.reservation_id, v_reserve.authority_version, ARRAY[v_a], v_a,
    'f9100000-0000-4000-8000-000000000031', repeat('a', 64), 'v1', 'a1-one-a', 'ci');
  IF v_publish.preferred_extraction_id IS DISTINCT FROM v_a OR v_publish.authority_version <> 1 THEN
    RAISE EXCEPTION 'first publication incorrect';
  END IF;

  -- A newer unusable B is recorded while the TS selector's choice A stays
  -- preferred, inheriting A's verified snapshot. SQL verifies the complete
  -- ordered candidate identity and CAS; an incomplete set is atomic.
  SELECT * INTO v_reserve FROM public.reserve_blob_extraction_publication(
    'f9100000-0000-4000-8000-000000000011', 'f9100000-0000-4000-8000-000000000001',
    'insert', '{"fields":{"detected_document_type":"contract"}}'::jsonb);
  v_b := v_reserve.candidate_id;
  IF v_reserve.candidate_rank <> 0 THEN RAISE EXCEPTION 'newer candidate rank incorrect'; END IF;
  v_failed := false;
  BEGIN
    PERFORM * FROM public.publish_verified_blob_extraction_reservation(
      v_reserve.reservation_id, v_reserve.authority_version, ARRAY[v_b], v_a,
      'f9100000-0000-4000-8000-000000000031', repeat('a', 64), 'v1', 'a1-one-b1', 'ci');
  EXCEPTION WHEN sqlstate '55000' THEN v_failed := true;
  END;
  IF NOT v_failed OR EXISTS (SELECT 1 FROM public.document_extractions WHERE id = v_b) THEN
    RAISE EXCEPTION 'incomplete candidate publication was not atomic';
  END IF;
  SELECT * INTO v_publish FROM public.publish_verified_blob_extraction_reservation(
    v_reserve.reservation_id, v_reserve.authority_version, ARRAY[v_b, v_a], v_a,
    'f9100000-0000-4000-8000-000000000031', repeat('a', 64), 'v1', 'a1-one-b2', 'ci');
  IF v_publish.preferred_extraction_id IS DISTINCT FROM v_a OR v_publish.authority_version <> 2
     OR v_publish.preferred_payload_snapshot IS DISTINCT FROM '{"extraction":{"text_preview":"source A"}}'::jsonb THEN
    RAISE EXCEPTION 'newer unusable publication incorrect';
  END IF;

  -- A stale version cannot mutate either blob or pointer.
  SELECT * INTO v_reserve FROM public.reserve_blob_extraction_publication(
    'f9100000-0000-4000-8000-000000000011', 'f9100000-0000-4000-8000-000000000001',
    'update', '{"extraction":{"text_preview":"changed"}}'::jsonb,
    v_a, '{"extraction":{"text_preview":"source A"}}'::jsonb);
  v_failed := false;
  BEGIN
    PERFORM * FROM public.publish_verified_blob_extraction_reservation(
      v_reserve.reservation_id, 1, ARRAY[v_b, v_a], v_a, NULL, NULL, NULL, 'a1-one-stale', 'ci');
  EXCEPTION WHEN sqlstate '55000' THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'stale authority version accepted'; END IF;
  SELECT authority_version INTO v_version FROM public.document_extraction_authority
    WHERE document_id = 'f9100000-0000-4000-8000-000000000011';
  IF v_version <> 2 OR (SELECT data FROM public.document_extractions WHERE id = v_a)
       IS DISTINCT FROM '{"extraction":{"text_preview":"source A"}}'::jsonb THEN
    RAISE EXCEPTION 'failed update changed authority';
  END IF;

  -- Direct writes cannot mutate a blob without the private guard established
  -- by the publication RPC.
  v_failed := false;
  BEGIN
    UPDATE public.document_extractions SET data = '{}'::jsonb WHERE id = v_a;
  EXCEPTION WHEN insufficient_privilege THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'direct blob update bypassed publication'; END IF;
  v_failed := false;
  BEGIN
    DELETE FROM public.document_extractions WHERE id = v_b;
  EXCEPTION WHEN insufficient_privilege THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'direct blob delete bypassed publication'; END IF;
  v_failed := false;
  BEGIN
    INSERT INTO public.document_extractions(document_id, organization_id, data)
      VALUES ('f9100000-0000-4000-8000-000000000011', 'f9100000-0000-4000-8000-000000000001', '{}'::jsonb);
  EXCEPTION WHEN insufficient_privilege THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'direct blob insert bypassed publication'; END IF;

  -- Published history is immutable: the document cannot be deleted from under
  -- it (RESTRICT), and the publication row cannot be changed.
  v_failed := false;
  BEGIN
    DELETE FROM public.documents WHERE id = 'f9100000-0000-4000-8000-000000000011';
  EXCEPTION WHEN foreign_key_violation OR restrict_violation OR insufficient_privilege THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'published document deletion dropped history'; END IF;
  v_failed := false;
  BEGIN
    UPDATE public.document_extraction_publications SET reason = 'x'
      WHERE document_id = 'f9100000-0000-4000-8000-000000000011';
  EXCEPTION WHEN insufficient_privilege THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'publication history mutated'; END IF;
END;
$$;

-- Every deferred check (A1 pointer consistency, processing fence) runs now,
-- not at a commit this fixture never reaches.
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;

DO $$ BEGIN
  IF has_table_privilege('service_role', 'public.document_extractions', 'TRUNCATE') THEN
    RAISE EXCEPTION 'service_role retained TRUNCATE bypass';
  END IF;
  -- The unverified inner publisher and the legacy backfill are not callable.
  IF has_function_privilege('service_role',
       'public.publish_blob_extraction_reservation(uuid,bigint,uuid[],uuid)', 'EXECUTE')
     OR has_function_privilege('service_role',
       'public.backfill_blob_extraction_authority(uuid,uuid,uuid[],uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role can execute an unverified A1 path';
  END IF;
  IF has_function_privilege('authenticated',
       'public.publish_verified_blob_extraction_reservation(uuid,bigint,uuid[],uuid,uuid,text,text,text,text)', 'EXECUTE')
     OR has_function_privilege('anon',
       'public.reserve_blob_extraction_publication(uuid,uuid,text,jsonb,uuid,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'browser role can execute publication RPC';
  END IF;
  IF has_schema_privilege('service_role', 'extraction_authority_private', 'USAGE') THEN
    RAISE EXCEPTION 'private mutation guard exposed to service_role';
  END IF;
END $$;

-- The hosted service_role normally has table DML grants. Give the disposable
-- role those same grants inside this rolled-back fixture, then prove the row
-- trigger (rather than a missing table grant) rejects direct blob mutations.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.document_extractions TO service_role;
SET LOCAL ROLE service_role;
DO $$
DECLARE v_failed boolean;
BEGIN
  v_failed := false;
  BEGIN
    INSERT INTO public.document_extractions(document_id, organization_id, data)
      VALUES ('f9100000-0000-4000-8000-000000000011', 'f9100000-0000-4000-8000-000000000001', '{}'::jsonb);
  EXCEPTION WHEN insufficient_privilege THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'service-role direct insert bypassed guard'; END IF;
  v_failed := false;
  BEGIN
    UPDATE public.document_extractions SET data = '{}'::jsonb
      WHERE document_id = 'f9100000-0000-4000-8000-000000000011' AND field_key IS NULL;
  EXCEPTION WHEN insufficient_privilege THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'service-role direct update bypassed guard'; END IF;
  v_failed := false;
  BEGIN
    DELETE FROM public.document_extractions
      WHERE document_id = 'f9100000-0000-4000-8000-000000000011' AND field_key IS NULL;
  EXCEPTION WHEN insufficient_privilege THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'service-role direct delete bypassed guard'; END IF;
END $$;
RESET ROLE;

-- Unpublished documents still cascade cleanly through blob history (the
-- standalone child-delete guard stays active); published ones do not.
DELETE FROM public.documents WHERE id IN ('f9100000-0000-4000-8000-000000000012',
  'f9100000-0000-4000-8000-000000000014', 'f9100000-0000-4000-8000-000000000015');
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.document_extractions WHERE document_id IN (
       'f9100000-0000-4000-8000-000000000012', 'f9100000-0000-4000-8000-000000000014',
       'f9100000-0000-4000-8000-000000000015'))
     OR NOT EXISTS (SELECT 1 FROM public.document_extraction_authority
                    WHERE document_id = 'f9100000-0000-4000-8000-000000000011') THEN
    RAISE EXCEPTION 'document deletion left orphaned blobs or dropped live authority';
  END IF;
END $$;

ROLLBACK;
