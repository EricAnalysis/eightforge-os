-- V1 authority final closure, historical binding upgrade control, part 2 of 2.
-- DISPOSABLE databases only. Run after 20261117260000 on the pre-state.
\set ON_ERROR_STOP 1
DO $$
DECLARE v record; v_rows integer;
BEGIN
  -- ATU1 a correction made while its current source was in force is bound to it.
  SELECT o.* INTO v FROM public.document_fact_overrides o JOIN public.atu_fixture f ON f.id = o.document_id WHERE f.k = 'in_force';
  IF v.reviewed_source_sha256 IS DISTINCT FROM repeat('a', 64) OR v.source_binding_origin IS DISTINCT FROM 'in_force_at_review'
     OR NOT v.is_active OR v.value_json <> '150000'::jsonb THEN RAISE EXCEPTION 'ATU1 %', row_to_json(v); END IF;
  SELECT r.* INTO v FROM public.document_fact_reviews r JOIN public.atu_fixture f ON f.id = r.document_id WHERE f.k = 'in_force';
  IF v.reviewed_source_sha256 IS DISTINCT FROM repeat('a', 64) THEN RAISE EXCEPTION 'ATU1 review'; END IF;
  RAISE NOTICE 'ATU1_IN_FORCE_DECISIONS_BOUND=PASS';
  -- ATU2 a correction made before its source was replaced stays unbound (held), with history unchanged.
  SELECT o.* INTO v FROM public.document_fact_overrides o JOIN public.atu_fixture f ON f.id = o.document_id WHERE f.k = 'replaced';
  IF v.reviewed_source_sha256 IS NOT NULL OR v.source_binding_origin IS NOT NULL OR NOT v.is_active
     OR v.value_json <> '200000'::jsonb THEN RAISE EXCEPTION 'ATU2 %', row_to_json(v); END IF;
  RAISE NOTICE 'ATU2_REPLACED_SOURCE_CORRECTION_UNBOUND_HISTORY_KEPT=PASS';
  -- ATU3 a correction on a document without a verified source stays unbound.
  SELECT o.* INTO v FROM public.document_fact_overrides o JOIN public.atu_fixture f ON f.id = o.document_id WHERE f.k = 'unsourced';
  IF v.reviewed_source_sha256 IS NOT NULL OR NOT v.is_active THEN RAISE EXCEPTION 'ATU3'; END IF;
  RAISE NOTICE 'ATU3_UNSOURCED_CORRECTION_UNBOUND=PASS';
  -- ATU4 nothing deleted.
  SELECT count(*) INTO v_rows FROM public.document_fact_overrides o JOIN public.atu_fixture f ON f.id = o.document_id;
  IF v_rows <> 3 THEN RAISE EXCEPTION 'ATU4 rows %', v_rows; END IF;
  RAISE NOTICE 'ATU4_NO_HISTORY_DELETED=PASS';
END $$;
