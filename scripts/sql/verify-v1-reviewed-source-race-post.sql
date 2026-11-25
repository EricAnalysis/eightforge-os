-- V1 final closure, reviewed-source race, part 2 of 2. DISPOSABLE databases
-- only. Run after 20261117280000 on the pre-state: the same intents are refused.
\set ON_ERROR_STOP 1
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);
CREATE FUNCTION pg_temp.id(p_k text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.rsr_fixture WHERE k = p_k $$;
CREATE FUNCTION pg_temp.expect_error(p_sql text, p_state text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN false;
EXCEPTION WHEN others THEN
  IF SQLSTATE <> p_state THEN RAISE EXCEPTION 'expected % got % (%)', p_state, SQLSTATE, SQLERRM; END IF;
  RETURN true;
END $$;
DO $$
DECLARE v_events integer; v_rows integer;
BEGIN
  -- The upgrade backfilled the current source of every document.
  IF (SELECT current_source_sha256 FROM public.documents WHERE id = pg_temp.id('race2')) IS DISTINCT FROM repeat('d', 64) THEN
    RAISE EXCEPTION 'RSR1 backfill'; END IF;
  RAISE NOTICE 'RSR1_CURRENT_SOURCE_BACKFILLED_PUBLICATION_FIRST=PASS';

  SELECT count(*) INTO v_events FROM public.activity_events WHERE entity_id = pg_temp.id('race2');
  SELECT count(*) INTO v_rows FROM public.document_fact_overrides WHERE document_id = pg_temp.id('race2');
  -- B-01: the approval carries the reviewed source A; the document is on D now.
  IF NOT pg_temp.expect_error(format($q$SELECT * FROM public.apply_document_fact_correction(%L, %L, %L, gen_random_uuid(),
      'rsr-b01-post', 'nte_amount', ARRAY['nte_amount'], '150000'::jsonb, NULL, 'correct', 'reviewed on source C', false,
      '{}'::uuid[], NULL, '{}'::jsonb, %L)$q$, pg_temp.id('org'), pg_temp.id('race2'), pg_temp.id('actor'), repeat('c', 64)),
      '55000') THEN RAISE EXCEPTION 'RSR2 stale approval accepted'; END IF;
  IF (SELECT count(*) FROM public.document_fact_overrides WHERE document_id = pg_temp.id('race2')) <> v_rows
     OR (SELECT count(*) FROM public.activity_events WHERE entity_id = pg_temp.id('race2')) <> v_events THEN
    RAISE EXCEPTION 'RSR2 partial state'; END IF;
  RAISE NOTICE 'RSR2_STALE_APPROVAL_REFUSED_NOTHING_WRITTEN=PASS';

  -- B-02: a fresh rank on a source-less document is refused.
  IF NOT pg_temp.expect_error(format($q$SELECT public.apply_document_precedence_decision(%L, %L, %L, 'rsr-b02-post',
      '{"action":"set_governing"}'::jsonb, '[]'::jsonb, %L::jsonb, %L::jsonb, %L::jsonb, %L::uuid[], %L::jsonb)$q$,
      pg_temp.id('org'), pg_temp.id('project'), pg_temp.id('actor'),
      jsonb_build_array(jsonb_build_object('id', pg_temp.id('sourceless'), 'operator_override_precedence', true, 'precedence_rank', 1)),
      jsonb_build_array(jsonb_build_object('entity_type', 'document', 'entity_id', pg_temp.id('sourceless'),
        'event_type', 'governing_document_changed', 'old_value', NULL, 'new_value', '{}'::jsonb)),
      (SELECT jsonb_agg(jsonb_build_object('id', d.id, 'authority_status', d.authority_status,
        'operator_override_precedence', d.operator_override_precedence, 'precedence_rank', d.precedence_rank,
        'document_subtype', d.document_subtype)) FROM public.documents d WHERE d.project_id = pg_temp.id('project')),
      '{}'::uuid[], jsonb_build_object(pg_temp.id('sourceless'), repeat('e', 64))), '55000') THEN
    RAISE EXCEPTION 'RSR3 sourceless rank accepted'; END IF;
  RAISE NOTICE 'RSR3_SOURCELESS_FRESH_RANK_REFUSED=PASS';

  -- B-03: a member INSERT cannot initialize authority fields.
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  IF NOT pg_temp.expect_error(format($q$INSERT INTO public.documents(id, organization_id, project_id, name, storage_path,
      document_type, operator_override_precedence, precedence_rank) VALUES (gen_random_uuid(), %L, %L, 'member insert',
      'rsr/member', 'contract', true, 1)$q$, pg_temp.id('org'), pg_temp.id('project')), '42501') THEN
    RAISE EXCEPTION 'RSR4 member insert of authority fields accepted'; END IF;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RAISE NOTICE 'RSR4_MEMBER_INSERT_AUTHORITY_FIELDS_REFUSED=PASS';
END $$;
