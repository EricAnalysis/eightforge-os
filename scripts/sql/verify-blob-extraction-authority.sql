-- A1 source authority verification. All test writes roll back.
BEGIN;
SET LOCAL request.jwt.claim.role = 'service_role';

INSERT INTO public.organizations(id, name)
VALUES ('f9100000-0000-4000-8000-000000000001', 'A1 authority fixture'),
       ('f9100000-0000-4000-8000-000000000002', 'A1 mismatch fixture');
INSERT INTO public.documents(id, organization_id, name, storage_path)
VALUES
  ('f9100000-0000-4000-8000-000000000011', 'f9100000-0000-4000-8000-000000000001', 'A1 document', 'a1/one'),
  ('f9100000-0000-4000-8000-000000000012', 'f9100000-0000-4000-8000-000000000001', 'A1 delete document', 'a1/two'),
  ('f9100000-0000-4000-8000-000000000013', 'f9100000-0000-4000-8000-000000000001', 'A1 fresh document', 'a1/three'),
  ('f9100000-0000-4000-8000-000000000014', 'f9100000-0000-4000-8000-000000000001', 'A1 historical document', 'a1/four'),
  ('f9100000-0000-4000-8000-000000000015', 'f9100000-0000-4000-8000-000000000001', 'A1 mismatch document', 'a1/five');

-- Existing historical rows may share an exact timestamp and have null org ID.
-- Seed them under the fixture owner's temporary trigger disable, then restore
-- the guard before any authority RPC or bypass assertion runs.
ALTER TABLE public.document_extractions DISABLE TRIGGER document_extractions_authority_guard;
INSERT INTO public.document_extractions(id, document_id, organization_id, data, created_at)
VALUES
  ('f9100000-0000-4000-8000-000000000021',
   'f9100000-0000-4000-8000-000000000014', NULL,
   '{"extraction":{"text_preview":"historical source"}}'::jsonb,
   '2026-11-09 03:00:00.123456+00'),
  ('f9100000-0000-4000-8000-000000000022',
   'f9100000-0000-4000-8000-000000000014', NULL,
   '{"fields":{"detected_document_type":"contract"}}'::jsonb,
   '2026-11-09 03:00:00.123456+00'),
  ('f9100000-0000-4000-8000-000000000023',
   'f9100000-0000-4000-8000-000000000015',
   'f9100000-0000-4000-8000-000000000002',
   '{"extraction":{"text_preview":"cross tenant"}}'::jsonb, now());
ALTER TABLE public.document_extractions ENABLE TRIGGER document_extractions_authority_guard;

-- Existing schema permits a historical blob with an organization different
-- from its parent document. A1 must refuse to publish that cross-tenant set.
DO $$
DECLARE v_failed boolean := false;
BEGIN
  BEGIN
    PERFORM * FROM public.backfill_blob_extraction_authority(
      'f9100000-0000-4000-8000-000000000015',
      'f9100000-0000-4000-8000-000000000001',
      ARRAY['f9100000-0000-4000-8000-000000000023'::uuid],
      'f9100000-0000-4000-8000-000000000023');
  EXCEPTION WHEN insufficient_privilege THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'cross-tenant candidate entered authority'; END IF;
END $$;

DO $$
DECLARE
  v_reserve record;
  v_publish record;
  v_backfill record;
  v_a uuid;
  v_b uuid;
  v_version bigint;
  v_failed boolean;
BEGIN
  -- A failed first publication leaves even the authority row absent. Reserve
  -- itself is staging, not a null-pointer publication.
  SELECT * INTO v_reserve FROM public.reserve_blob_extraction_publication(
    'f9100000-0000-4000-8000-000000000013',
    'f9100000-0000-4000-8000-000000000001',
    'insert', '{"extraction":{"text_preview":"fresh"}}'::jsonb);
  v_failed := false;
  BEGIN
    PERFORM * FROM public.publish_blob_extraction_reservation(
      v_reserve.reservation_id, 0, '{}'::uuid[], v_reserve.candidate_id);
  EXCEPTION WHEN sqlstate '55000' THEN v_failed := true;
  END;
  IF NOT v_failed OR EXISTS (SELECT 1 FROM public.document_extraction_authority
                              WHERE document_id = 'f9100000-0000-4000-8000-000000000013')
     OR EXISTS (SELECT 1 FROM public.document_extractions
                 WHERE document_id = 'f9100000-0000-4000-8000-000000000013') THEN
    RAISE EXCEPTION 'failed first publication left partial authority';
  END IF;
  SELECT * INTO v_publish FROM public.publish_blob_extraction_reservation(
    v_reserve.reservation_id, 0, ARRAY[v_reserve.candidate_id], v_reserve.candidate_id);
  IF v_publish.authority_version <> 1 THEN
    RAISE EXCEPTION 'first publication did not initialize authority';
  END IF;

  -- Equal timestamps order by UUID DESC; backfill never changes source rows.
  v_failed := false;
  BEGIN
    PERFORM * FROM public.backfill_blob_extraction_authority(
      'f9100000-0000-4000-8000-000000000014',
      'f9100000-0000-4000-8000-000000000001',
      ARRAY['f9100000-0000-4000-8000-000000000022'::uuid],
      'f9100000-0000-4000-8000-000000000021'::uuid);
  EXCEPTION WHEN sqlstate '55000' THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'incomplete backfill candidates accepted'; END IF;
  SELECT * INTO v_backfill FROM public.backfill_blob_extraction_authority(
    'f9100000-0000-4000-8000-000000000014',
    'f9100000-0000-4000-8000-000000000001',
    ARRAY['f9100000-0000-4000-8000-000000000022'::uuid,
          'f9100000-0000-4000-8000-000000000021'::uuid],
    'f9100000-0000-4000-8000-000000000021'::uuid);
  IF NOT v_backfill.changed OR v_backfill.authority_version <> 1
     OR (SELECT data FROM public.document_extractions
          WHERE id = 'f9100000-0000-4000-8000-000000000021')
          IS DISTINCT FROM '{"extraction":{"text_preview":"historical source"}}'::jsonb THEN
    RAISE EXCEPTION 'historical backfill changed source evidence';
  END IF;

  -- No-blob backfill is a real null identity; repeated backfill is a no-op.
  SELECT * INTO v_backfill FROM public.backfill_blob_extraction_authority(
    'f9100000-0000-4000-8000-000000000011',
    'f9100000-0000-4000-8000-000000000001', '{}'::uuid[], NULL);
  IF v_backfill.preferred_extraction_id IS NOT NULL
     OR v_backfill.authority_version <> 0 OR NOT v_backfill.changed THEN
    RAISE EXCEPTION 'no-blob backfill failed';
  END IF;
  SELECT * INTO v_backfill FROM public.backfill_blob_extraction_authority(
    'f9100000-0000-4000-8000-000000000011',
    'f9100000-0000-4000-8000-000000000001', '{}'::uuid[], NULL);
  IF v_backfill.authority_version <> 0 OR v_backfill.changed THEN
    RAISE EXCEPTION 'unchanged backfill mutated authority';
  END IF;

  -- First usable extraction A is atomically inserted and published.
  SELECT * INTO v_reserve FROM public.reserve_blob_extraction_publication(
    'f9100000-0000-4000-8000-000000000011',
    'f9100000-0000-4000-8000-000000000001',
    'insert', '{"extraction":{"text_preview":"source A"}}'::jsonb);
  IF v_reserve.authority_version <> 0 OR v_reserve.candidate_rank <> 0 THEN
    RAISE EXCEPTION 'initial reservation incorrect';
  END IF;
  v_a := v_reserve.candidate_id;
  SELECT * INTO v_publish FROM public.publish_blob_extraction_reservation(
    v_reserve.reservation_id, v_reserve.authority_version,
    ARRAY[v_a], v_a);
  IF v_publish.preferred_extraction_id IS DISTINCT FROM v_a
     OR v_publish.authority_version <> 1 THEN
    RAISE EXCEPTION 'first publication incorrect';
  END IF;

  -- A newer unusable B is still recorded, while the TS selector's choice A is
  -- published. SQL verifies only ordered candidate identity and CAS.
  SELECT * INTO v_reserve FROM public.reserve_blob_extraction_publication(
    'f9100000-0000-4000-8000-000000000011',
    'f9100000-0000-4000-8000-000000000001',
    'insert', '{"fields":{"detected_document_type":"contract"}}'::jsonb);
  v_b := v_reserve.candidate_id;
  IF v_reserve.candidate_rank <> 0 THEN
    RAISE EXCEPTION 'newer candidate rank incorrect';
  END IF;
  v_failed := false;
  BEGIN
    PERFORM * FROM public.publish_blob_extraction_reservation(
      v_reserve.reservation_id, v_reserve.authority_version,
      ARRAY[v_b], v_a);
  EXCEPTION WHEN sqlstate '55000' THEN v_failed := true;
  END;
  IF NOT v_failed OR EXISTS (SELECT 1 FROM public.document_extractions WHERE id = v_b) THEN
    RAISE EXCEPTION 'incomplete candidate publication was not atomic';
  END IF;
  SELECT * INTO v_publish FROM public.publish_blob_extraction_reservation(
    v_reserve.reservation_id, v_reserve.authority_version,
    ARRAY[v_b, v_a], v_a);
  IF v_publish.preferred_extraction_id IS DISTINCT FROM v_a
     OR v_publish.authority_version <> 2 THEN
    RAISE EXCEPTION 'newer unusable publication incorrect';
  END IF;

  -- A stale version cannot mutate either blob or pointer.
  SELECT * INTO v_reserve FROM public.reserve_blob_extraction_publication(
    'f9100000-0000-4000-8000-000000000011',
    'f9100000-0000-4000-8000-000000000001',
    'update', '{"extraction":{"text_preview":"changed"}}'::jsonb,
    v_a, '{"extraction":{"text_preview":"source A"}}'::jsonb);
  v_failed := false;
  BEGIN
    PERFORM * FROM public.publish_blob_extraction_reservation(
      v_reserve.reservation_id, 1, ARRAY[v_b, v_a], v_a);
  EXCEPTION WHEN sqlstate '55000' THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'stale authority version accepted'; END IF;
  SELECT authority_version INTO v_version FROM public.document_extraction_authority
    WHERE document_id = 'f9100000-0000-4000-8000-000000000011';
  IF v_version <> 2 THEN RAISE EXCEPTION 'failed update changed authority'; END IF;

  -- Direct writes, including the service-role Data API shape, cannot mutate
  -- a blob without the private guard established by the publication RPC.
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
      VALUES ('f9100000-0000-4000-8000-000000000011',
              'f9100000-0000-4000-8000-000000000001', '{}'::jsonb);
  EXCEPTION WHEN insufficient_privilege THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'direct blob insert bypassed publication'; END IF;

  -- A parent delete must cascade cleanly through authority, reservations, and
  -- blob history; the standalone child-delete guard remains active.
  SELECT * INTO v_backfill FROM public.backfill_blob_extraction_authority(
    'f9100000-0000-4000-8000-000000000012',
    'f9100000-0000-4000-8000-000000000001', '{}'::uuid[], NULL);
  SELECT * INTO v_reserve FROM public.reserve_blob_extraction_publication(
    'f9100000-0000-4000-8000-000000000012',
    'f9100000-0000-4000-8000-000000000001', 'insert',
    '{"extraction":{"text_preview":"delete source"}}'::jsonb);
  SELECT * INTO v_publish FROM public.publish_blob_extraction_reservation(
    v_reserve.reservation_id, v_reserve.authority_version,
    ARRAY[v_reserve.candidate_id], v_reserve.candidate_id);
  DELETE FROM public.documents WHERE id = 'f9100000-0000-4000-8000-000000000012';
  IF EXISTS (SELECT 1 FROM public.document_extraction_authority
             WHERE document_id = 'f9100000-0000-4000-8000-000000000012')
     OR EXISTS (SELECT 1 FROM public.document_extractions
                 WHERE document_id = 'f9100000-0000-4000-8000-000000000012') THEN
    RAISE EXCEPTION 'parent deletion left orphaned authority or blobs';
  END IF;
END;
$$;

DO $$ BEGIN
  IF has_table_privilege('service_role', 'public.document_extractions', 'TRUNCATE') THEN
    RAISE EXCEPTION 'service_role retained TRUNCATE bypass';
  END IF;
  IF has_function_privilege('authenticated',
       'public.publish_blob_extraction_reservation(uuid,bigint,uuid[],uuid)', 'EXECUTE')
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
      VALUES ('f9100000-0000-4000-8000-000000000011',
              'f9100000-0000-4000-8000-000000000001', '{}'::jsonb);
  EXCEPTION WHEN insufficient_privilege THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'service-role direct insert bypassed guard'; END IF;
  v_failed := false;
  BEGIN
    UPDATE public.document_extractions SET data = '{}'::jsonb
      WHERE document_id = 'f9100000-0000-4000-8000-000000000011'
        AND field_key IS NULL;
  EXCEPTION WHEN insufficient_privilege THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'service-role direct update bypassed guard'; END IF;
  v_failed := false;
  BEGIN
    DELETE FROM public.document_extractions
      WHERE document_id = 'f9100000-0000-4000-8000-000000000011'
        AND field_key IS NULL;
  EXCEPTION WHEN insufficient_privilege THEN v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'service-role direct delete bypassed guard'; END IF;
END $$;
RESET ROLE;

-- The existing documents -> organizations FK has NO ACTION, so deleting an
-- organization with live documents must fail without changing authority.
DO $$
DECLARE v_failed boolean := false;
BEGIN
  BEGIN
    DELETE FROM public.organizations
      WHERE id = 'f9100000-0000-4000-8000-000000000001';
  EXCEPTION WHEN foreign_key_violation THEN v_failed := true;
  END;
  IF NOT v_failed OR NOT EXISTS (
    SELECT 1 FROM public.document_extraction_authority
    WHERE document_id = 'f9100000-0000-4000-8000-000000000011'
  ) THEN
    RAISE EXCEPTION 'organization deletion failed to preserve live authority';
  END IF;
END $$;
DELETE FROM public.documents
  WHERE organization_id = 'f9100000-0000-4000-8000-000000000001';
DELETE FROM public.organizations WHERE id = 'f9100000-0000-4000-8000-000000000001';
DELETE FROM public.organizations WHERE id = 'f9100000-0000-4000-8000-000000000002';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.documents
             WHERE organization_id = 'f9100000-0000-4000-8000-000000000001')
     OR EXISTS (SELECT 1 FROM public.document_extractions
                 WHERE organization_id = 'f9100000-0000-4000-8000-000000000001')
     OR EXISTS (SELECT 1 FROM public.document_extraction_authority
                 WHERE organization_id = 'f9100000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'organization deletion left extraction authority or blobs';
  END IF;
END $$;

ROLLBACK;
