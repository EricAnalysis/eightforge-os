\set ON_ERROR_STOP 1
-- Focused Gate 3 A4 probe. Run after the audit t1.sql fixture on a disposable
-- database containing the corrected Gate 3 migrations. No production use.
SET ROLE service_role;
SELECT set_config('request.jwt.claim.role','service_role',false),
  set_config('request.jwt.claims','{"role":"service_role"}',false);

DO $$
DECLARE
  v_pub uuid;
  v_failed uuid;
  v_replay record;
  v_retry record;
  v_status text;
  v_count integer;
  v_candidate jsonb := jsonb_build_array(jsonb_build_object(
    'source_path',jsonb_build_array('fields','typed_fields','contract_number'),
    'evidence_ref','ev1',
    'fact',jsonb_build_object(
      'field_key','contract_number','field_type','text','field_value_text','C-1',
      'field_value_number',NULL,'field_value_date',NULL,'field_value_boolean',NULL,
      'source','heuristic_extraction','confidence',0.7,'data',NULL,'created_by',NULL)));
BEGIN
  SELECT current_publication_id INTO v_pub FROM public.document_extraction_authority
    WHERE document_id=qa.id('docA');
  IF v_pub IS NULL THEN RAISE EXCEPTION 'A4 fixture lacks current A1 publication'; END IF;
  SELECT generation_id INTO v_failed
    FROM public.record_failed_evidence_qualified_normalization(
      qa.id('orgA'),qa.id('docA'),v_pub,'a4-failed-1',v_candidate,
      '22023','normalization candidate failed');
  SELECT max(publication_status),count(fact_id) INTO v_status,v_count
    FROM public.read_a2_current_document_facts(qa.id('orgA'),qa.id('docA'));
  IF v_status <> 'failed' OR v_count <> 0 THEN
    RAISE EXCEPTION 'A4 failed generation served: % / %',v_status,v_count;
  END IF;
  PERFORM qa.ok('A4 failed attempt retained and reader reports failed, no facts');

  SELECT * INTO v_replay FROM public.record_failed_evidence_qualified_normalization(
    qa.id('orgA'),qa.id('docA'),v_pub,'a4-failed-1',v_candidate,
    '22023','normalization candidate failed');
  IF v_replay.generation_id <> v_failed OR v_replay.inserted THEN
    RAISE EXCEPTION 'A4 exact failure replay changed identity';
  END IF;
  PERFORM qa.ok('A4 exact failed-attempt replay idempotent');

  BEGIN
    PERFORM public.record_failed_evidence_qualified_normalization(
      qa.id('orgA'),qa.id('docA'),v_pub,'a4-failed-1',v_candidate,
      '22023','changed failure reason');
    RAISE EXCEPTION 'A4 changed failure replay accepted';
  EXCEPTION WHEN unique_violation THEN
    PERFORM qa.ok('A4 changed failure replay refused');
  END;

  BEGIN
    PERFORM public.promote_evidence_qualified_normalization(
      qa.id('orgA'),qa.id('docA'),v_pub,'a4-direct-second',v_candidate);
    RAISE EXCEPTION 'A4 direct second base promotion accepted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    PERFORM qa.ok('A4 direct base promotion cannot bypass retry lineage');
  END;

  SELECT * INTO v_retry FROM public.retry_evidence_qualified_normalization(
    qa.id('orgA'),qa.id('docA'),v_pub,v_failed,'a4-retry-1',v_candidate);
  SELECT max(publication_status),count(fact_id) INTO v_status,v_count
    FROM public.read_a2_current_document_facts(qa.id('orgA'),qa.id('docA'));
  IF v_retry.generation_status <> 'complete' OR NOT v_retry.inserted
     OR v_retry.generation_id = v_failed OR v_status <> 'complete' OR v_count <> 1 THEN
    RAISE EXCEPTION 'A4 corrected retry not complete: % / % / %',
      v_retry.generation_status,v_status,v_count;
  END IF;
  PERFORM qa.ok('A4 corrected retry complete with one active generation');

  BEGIN
    PERFORM public.record_failed_evidence_qualified_normalization(
      qa.id('orgA'),qa.id('docA'),v_pub,'a4-too-late',v_candidate,
      '22023','late failure');
    RAISE EXCEPTION 'A4 failure superseded complete';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    PERFORM qa.ok('A4 late failure cannot supersede complete');
  END;

  BEGIN
    PERFORM public.record_failed_evidence_qualified_normalization(
      qa.id('orgB'),qa.id('docA'),v_pub,'a4-cross-tenant',v_candidate,
      '22023','foreign document');
    RAISE EXCEPTION 'A4 cross-tenant failure accepted';
  EXCEPTION WHEN insufficient_privilege THEN
    PERFORM qa.ok('A4 cross-tenant diagnostic refused');
  END;

  BEGIN
    PERFORM public.record_failed_evidence_qualified_normalization(
      qa.id('orgA'),qa.id('docA'),gen_random_uuid(),'a4-stale',v_candidate,
      '22023','stale publication');
    RAISE EXCEPTION 'A4 stale publication diagnostic accepted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    PERFORM qa.ok('A4 stale publication diagnostic refused');
  END;
END $$;

-- A new A1 publication without a generation isolates the admission check
-- from the complete-generation guard above.
DO $$
DECLARE v_pub record;
BEGIN
  SELECT * INTO v_pub FROM qa.pub(qa.id('docA2'),qa.id('orgA'),
    qa.payload(qa.id('docA2'),qa.id('saA2'),'{"k":"v"}'::jsonb,
      jsonb_build_array(qa.ev('a4ev',qa.id('docA2'),qa.id('saA2'),'K','v'))),
    qa.id('saA2'),repeat('c',64),'v1','a4-hold-fixture');
  IF v_pub.publication_id IS NULL THEN RAISE EXCEPTION 'A4 hold fixture not published'; END IF;
END $$;
RESET ROLE;
UPDATE public.document_processing_control
  SET held=true, held_since=now(), hold_version=hold_version+1;
SET ROLE service_role;
DO $$
DECLARE v_pub uuid;
BEGIN
  SELECT current_publication_id INTO v_pub FROM public.document_extraction_authority
    WHERE document_id=qa.id('docA2');
  BEGIN
    PERFORM public.record_failed_evidence_qualified_normalization(
      qa.id('orgA'),qa.id('docA2'),v_pub,'a4-held','[]'::jsonb,
      '22023','held diagnostic');
    RAISE EXCEPTION 'A4 held unadmitted diagnostic accepted';
  EXCEPTION WHEN others THEN
    IF SQLERRM LIKE '%held_unadmitted%' THEN
      PERFORM qa.ok('A4 Processing Hold rejects unadmitted failure record');
    ELSE RAISE; END IF;
  END;
END $$;
RESET ROLE;
UPDATE public.document_processing_control SET held=false, held_since=NULL;
SET ROLE service_role;

SELECT name,verdict,detail FROM qa.log WHERE name LIKE 'A4 %' ORDER BY n;
