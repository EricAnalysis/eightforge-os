-- Project truth review ENG-5 / item 6: atomic document fact anchor
-- (20261205010000_atomic_document_fact_anchor). DISPOSABLE databases only;
-- rolls back. Each case asserts the persisted state, not only the return value.
\set ON_ERROR_STOP 1
BEGIN;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
CREATE TEMP TABLE fa_ids (k text PRIMARY KEY, id uuid NOT NULL);
INSERT INTO fa_ids VALUES ('org', gen_random_uuid()), ('org2', gen_random_uuid()), ('project', gen_random_uuid()),
  ('actor', gen_random_uuid()), ('doc', gen_random_uuid()), ('doc2', gen_random_uuid()), ('override', gen_random_uuid());
CREATE FUNCTION pg_temp.id(p_k text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM fa_ids WHERE k = p_k $$;
INSERT INTO public.organizations(id, name) VALUES (pg_temp.id('org'), 'anchor org'), (pg_temp.id('org2'), 'other tenant');
INSERT INTO public.projects(id, organization_id, name) VALUES (pg_temp.id('project'), pg_temp.id('org'), 'anchor project');
INSERT INTO auth.users(id) VALUES (pg_temp.id('actor'));
INSERT INTO public.user_profiles(id, organization_id, role) VALUES (pg_temp.id('actor'), pg_temp.id('org'), 'member');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type) VALUES
  (pg_temp.id('doc'), pg_temp.id('org'), pg_temp.id('project'), 'contract', 'fa/doc', 'contract'),
  (pg_temp.id('doc2'), pg_temp.id('org2'), NULL, 'other', 'fa/doc2', 'contract');

CREATE FUNCTION pg_temp.anchor(p_doc text, p_field text, p_page integer, p_override uuid DEFAULT NULL,
  p_org text DEFAULT 'org', p_type text DEFAULT 'text', p_reset text[] DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v public.document_fact_anchors%ROWTYPE;
BEGIN
  SELECT * INTO v FROM public.record_document_fact_anchor(pg_temp.id(p_org), pg_temp.id(p_doc), pg_temp.id('actor'),
    p_field, p_override, p_type, p_page, p_page, 'snippet', NULL, NULL, NULL, p_reset);
  RETURN v.id;
END $$;

-- FA1: first anchor is primary and journaled.
DO $$
DECLARE v_first uuid;
BEGIN
  v_first := pg_temp.anchor('doc', 'vendor_name', 1);
  INSERT INTO fa_ids VALUES ('first', v_first);
  IF NOT (SELECT is_primary FROM public.document_fact_anchors WHERE id = v_first) THEN RAISE EXCEPTION 'FA1 not primary'; END IF;
  IF (SELECT count(*) FROM public.activity_events WHERE entity_id = pg_temp.id('doc')
        AND new_value->>'kind' = 'fact_anchor_recorded' AND new_value->>'anchor_id' = v_first::text) <> 1 THEN
    RAISE EXCEPTION 'FA1 activity missing';
  END IF;
  RAISE NOTICE 'FA1 PASS';
END $$;

-- FA2: a replacement demotes the prior primary and names it in the journal.
DO $$
DECLARE v_second uuid;
BEGIN
  v_second := pg_temp.anchor('doc', 'vendor_name', 2);
  IF (SELECT is_primary FROM public.document_fact_anchors WHERE id = pg_temp.id('first')) THEN RAISE EXCEPTION 'FA2 prior still primary'; END IF;
  IF (SELECT count(*) FROM public.document_fact_anchors WHERE document_id = pg_temp.id('doc') AND field_key = 'vendor_name' AND is_primary) <> 1 THEN
    RAISE EXCEPTION 'FA2 primary count';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.activity_events WHERE new_value->>'anchor_id' = v_second::text
      AND new_value->'superseded_anchor_ids' ? pg_temp.id('first')::text) THEN
    RAISE EXCEPTION 'FA2 superseded not journaled';
  END IF;
  INSERT INTO fa_ids VALUES ('second', v_second);
  RAISE NOTICE 'FA2 PASS';
END $$;

-- FA3: a failed insert (invalid anchor type at the table check) rolls back the demotion.
DO $$
BEGIN
  BEGIN
    PERFORM public.record_document_fact_anchor(pg_temp.id('org'), pg_temp.id('doc'), pg_temp.id('actor'),
      'vendor_name', NULL, 'text', 1, 1, 'snippet', NULL, NULL, NULL, NULL);
    -- Force a failure after demotion by violating the journal: changed_by must exist.
    PERFORM public.record_document_fact_anchor(pg_temp.id('org'), pg_temp.id('doc'), gen_random_uuid(),
      'vendor_name', NULL, 'text', 3, 3, 'snippet', NULL, NULL, NULL, NULL);
    RAISE EXCEPTION 'FA3 expected failure';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  -- The sub-transaction rolled back both calls: the FA2 anchor is still the only primary.
  IF NOT (SELECT is_primary FROM public.document_fact_anchors WHERE id = pg_temp.id('second')) THEN
    RAISE EXCEPTION 'FA3 prior primary lost';
  END IF;
  IF (SELECT count(*) FROM public.document_fact_anchors WHERE document_id = pg_temp.id('doc') AND field_key = 'vendor_name' AND is_primary) <> 1 THEN
    RAISE EXCEPTION 'FA3 primary count';
  END IF;
  RAISE NOTICE 'FA3 PASS';
END $$;

-- FA4: cross-tenant document and foreign override are refused with no write.
DO $$
DECLARE v_before bigint := (SELECT count(*) FROM public.document_fact_anchors);
BEGIN
  BEGIN PERFORM pg_temp.anchor('doc2', 'vendor_name', 1); RAISE EXCEPTION 'FA4 cross tenant accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM pg_temp.anchor('doc', 'vendor_name', 1, gen_random_uuid()); RAISE EXCEPTION 'FA4 foreign override accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM pg_temp.anchor('doc', 'vendor_name', 0); RAISE EXCEPTION 'FA4 invalid page accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  IF (SELECT count(*) FROM public.document_fact_anchors) <> v_before THEN RAISE EXCEPTION 'FA4 wrote rows'; END IF;
  RAISE NOTICE 'FA4 PASS';
END $$;

-- FA5: rate-schedule reset touches only the listed anchor types.
DO $$
DECLARE v_text uuid; v_range uuid; v_range2 uuid;
BEGIN
  v_text := pg_temp.anchor('doc', 'rate_schedule_pages', 4);
  v_range := pg_temp.anchor('doc', 'rate_schedule_pages', 5, NULL, 'org', 'page_range', ARRAY['page_range', 'table_region']);
  v_range2 := pg_temp.anchor('doc', 'rate_schedule_pages', 6, NULL, 'org', 'table_region', ARRAY['page_range', 'table_region']);
  IF NOT (SELECT is_primary FROM public.document_fact_anchors WHERE id = v_text) THEN RAISE EXCEPTION 'FA5 text anchor demoted'; END IF;
  IF (SELECT is_primary FROM public.document_fact_anchors WHERE id = v_range) THEN RAISE EXCEPTION 'FA5 range not demoted'; END IF;
  RAISE NOTICE 'FA5 PASS';
END $$;

-- FA6: the function is service-role only and direct writes are closed.
DO $$
BEGIN
  IF has_function_privilege('authenticated', 'public.record_document_fact_anchor(uuid, uuid, uuid, text, uuid, text, integer, integer, text, text, jsonb, jsonb, text[])', 'EXECUTE')
     OR has_function_privilege('anon', 'public.record_document_fact_anchor(uuid, uuid, uuid, text, uuid, text, integer, integer, text, text, jsonb, jsonb, text[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'FA6 function executable by client roles';
  END IF;
  IF has_table_privilege('authenticated', 'public.document_fact_anchors', 'INSERT')
     OR has_table_privilege('authenticated', 'public.document_fact_anchors', 'UPDATE') THEN
    RAISE EXCEPTION 'FA6 direct writes open';
  END IF;
  RAISE NOTICE 'FA6 PASS';
END $$;

ROLLBACK;
