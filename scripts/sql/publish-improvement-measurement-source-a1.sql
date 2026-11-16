\set ON_ERROR_STOP on

-- The fixed historical B8.4c source predates A1 and has no verified source
-- binding, so it stays legacy: A1 refuses it (only the verified LEG-2
-- bootstrap could initialize it, and an unbound blob never qualifies), the
-- retired backfill refuses it, and the direct-write guard still protects it.
-- Its ID, timestamp and evidence stay exact. Every probe rolls back.
BEGIN;
SET LOCAL request.jwt.claim.role = 'service_role';
DO $b84m_a1_legacy$
DECLARE
  v_before public.document_extractions%ROWTYPE;
  v_refused boolean;
BEGIN
  SELECT * INTO STRICT v_before FROM public.document_extractions
  WHERE id = 'b84e0000-0000-4000-8000-000000000071';
  IF v_before.document_id IS DISTINCT FROM 'b84e0000-0000-4000-8000-0000000000d1'::uuid
     OR v_before.organization_id IS DISTINCT FROM 'b8d00000-0000-4000-8000-000000000001'::uuid
     OR v_before.created_at IS DISTINCT FROM '2026-09-15T00:00:00Z'::timestamptz THEN
    RAISE EXCEPTION 'B8.4c historical extraction identity changed';
  END IF;

  v_refused := false;
  BEGIN
    PERFORM * FROM public.backfill_blob_extraction_authority(
      v_before.document_id, v_before.organization_id, ARRAY[v_before.id], v_before.id);
  EXCEPTION WHEN sqlstate '55000' THEN v_refused := true;
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'B8.4c retired backfill accepted'; END IF;

  -- Refused in the deployed shadow mode, and in authoritative mode as well.
  FOR i IN 1..2 LOOP
    IF i = 2 THEN
      UPDATE extraction_authority_private.canonical_authority_mode
        SET mode = 'authoritative', reason = 'disposable B8.4c CI probe';
    END IF;
    v_refused := false;
    BEGIN
      PERFORM * FROM public.reserve_blob_extraction_publication(
        v_before.document_id, v_before.organization_id, 'update', v_before.data,
        v_before.id, v_before.data);
    EXCEPTION WHEN sqlstate '55000' THEN v_refused := true;
    END;
    IF NOT v_refused THEN RAISE EXCEPTION 'B8.4c legacy source entered A1 (pass %)', i; END IF;
  END LOOP;

  v_refused := false;
  BEGIN
    INSERT INTO public.document_extractions(id, organization_id, document_id, data)
    VALUES ('b84e0000-0000-4000-8000-000000000072',
            v_before.organization_id, v_before.document_id, '{}'::jsonb);
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true;
  END;
  IF NOT v_refused
     OR EXISTS (SELECT 1 FROM public.document_extractions WHERE id = 'b84e0000-0000-4000-8000-000000000072')
     OR EXISTS (SELECT 1 FROM public.document_extraction_authority WHERE document_id = v_before.document_id)
     OR (SELECT data FROM public.document_extractions WHERE id = v_before.id) IS DISTINCT FROM v_before.data THEN
    RAISE EXCEPTION 'B8.4c legacy source changed or the A1 direct-write guard was not active';
  END IF;
END
$b84m_a1_legacy$;
ROLLBACK;
\echo 'B8.4c HISTORICAL SOURCE STAYS LEGACY UNDER A1: PASS'
