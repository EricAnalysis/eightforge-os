\set ON_ERROR_STOP on

-- Continue the fixed historical B8.4c source through A1's backfill and
-- authorized update publication. Its ID, timestamp, and evidence stay exact.
BEGIN;
SET LOCAL request.jwt.claim.role = 'service_role';
DO $b84m_a1_publication$
DECLARE
  v_before public.document_extractions%ROWTYPE;
  v_after public.document_extractions%ROWTYPE;
  v_backfill record;
  v_reservation record;
  v_published record;
  v_refused boolean := false;
BEGIN
  SELECT * INTO STRICT v_before FROM public.document_extractions
  WHERE id = 'b84e0000-0000-4000-8000-000000000071';
  IF v_before.document_id IS DISTINCT FROM 'b84e0000-0000-4000-8000-0000000000d1'::uuid
     OR v_before.organization_id IS DISTINCT FROM 'b8d00000-0000-4000-8000-000000000001'::uuid
     OR v_before.created_at IS DISTINCT FROM '2026-09-15T00:00:00Z'::timestamptz THEN
    RAISE EXCEPTION 'B8.4c historical extraction identity changed';
  END IF;

  SELECT * INTO v_backfill FROM public.backfill_blob_extraction_authority(
    v_before.document_id, v_before.organization_id, ARRAY[v_before.id], v_before.id);
  IF NOT v_backfill.changed OR v_backfill.authority_version <> 1
     OR v_backfill.preferred_extraction_id IS DISTINCT FROM v_before.id THEN
    RAISE EXCEPTION 'B8.4c A1 backfill did not preserve preferred source';
  END IF;

  SELECT * INTO v_reservation FROM public.reserve_blob_extraction_publication(
    v_before.document_id, v_before.organization_id, 'update', v_before.data,
    v_before.id, v_before.data);
  SELECT * INTO v_published FROM public.publish_blob_extraction_reservation(
    v_reservation.reservation_id, v_reservation.authority_version,
    ARRAY[v_before.id], v_before.id);
  SELECT * INTO STRICT v_after FROM public.document_extractions WHERE id = v_before.id;
  IF v_published.extraction_id IS DISTINCT FROM v_before.id
     OR v_published.preferred_extraction_id IS DISTINCT FROM v_before.id
     OR v_published.authority_version <> 2
     OR v_after.data IS DISTINCT FROM v_before.data
     OR v_after.created_at IS DISTINCT FROM v_before.created_at THEN
    RAISE EXCEPTION 'B8.4c A1 publication changed historical evidence';
  END IF;

  BEGIN
    INSERT INTO public.document_extractions(id, organization_id, document_id, data)
    VALUES ('b84e0000-0000-4000-8000-000000000072',
            v_before.organization_id, v_before.document_id, '{}'::jsonb);
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true;
  END;
  IF NOT v_refused OR EXISTS (
    SELECT 1 FROM public.document_extractions
    WHERE id = 'b84e0000-0000-4000-8000-000000000072') THEN
    RAISE EXCEPTION 'A1 direct blob insert guard was not active';
  END IF;
END
$b84m_a1_publication$;
COMMIT;
\echo 'B8.4c A1 HISTORICAL SOURCE PUBLICATION: PASS'
