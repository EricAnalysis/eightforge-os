-- Gate 3 active-project lifecycle: one active project's documents through the
-- events of their life, against the real A1/A2 authority and the governed
-- readers. Fixture copied from verify-gate3-contract-rate-rows.sql (a priced
-- page-3 row with its bound scope record). Rollback-only; authoritative mode
-- is disposable.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable lifecycle test';
CREATE TEMP TABLE rr (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO rr(k) VALUES ('org');
INSERT INTO public.organizations(id, name) SELECT id, 'rate row org' FROM rr WHERE k = 'org';
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM rr WHERE k = p $$;
SELECT set_config('request.jwt.claim.role', 'service_role', false);

CREATE FUNCTION pg_temp.obs(p_id text, p_page int, p_text text, p_doc uuid, p_art uuid, p_method text) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', p_id, 'kind', 'pdf_layout_token', 'raw_text', p_text, 'text', p_text,
    'physical_page_number', p_page, 'source_document_id', p_doc::text, 'source_artifact_id', p_art::text,
    'source_method', p_method) $$;
CREATE FUNCTION pg_temp.ref(p_id text, p_text text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('observation_id', p_id, 'text', p_text, 'x_min', 0, 'x_max', 1, 'y_min', 0, 'y_max', 1) $$;
-- Page 3: one priced row "Vegetative debris | CY | $12.50", category "Collection".
-- Page 4 is semantically unresolved (structure only): no inventory row.
CREATE FUNCTION pg_temp.payload(p_doc uuid, p_art uuid, p_rate_method text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('extraction', jsonb_build_object('content_layers_v1', jsonb_build_object('pdf', jsonb_build_object(
    'layout_observations_v1', jsonb_build_object('source_document_id', p_doc::text, 'source_artifact_id', p_art::text,
      'observations', jsonb_build_array(
        pg_temp.obs('o1', 3, 'Vegetative', p_doc, p_art, 'pdfjs'), pg_temp.obs('o2', 3, 'debris', p_doc, p_art, 'pdfjs'),
        pg_temp.obs('o3', 3, 'CY', p_doc, p_art, 'pdfjs'), pg_temp.obs('o4', 3, '$12.50', p_doc, p_art, p_rate_method),
        pg_temp.obs('o5', 3, 'Collection', p_doc, p_art, 'pdfjs'), pg_temp.obs('o9', 2, '$99.00', p_doc, p_art, 'pdfjs'))),
    'priced_schedule_reconstruction_v1', jsonb_build_object('parser_version', 'v4', 'pages', jsonb_build_array(
      jsonb_build_object('physical_page_number', 3, 'semantic_status', 'resolved', 'rows', jsonb_build_array(
        jsonb_build_object('row_index', 0, 'cells', jsonb_build_array(
          jsonb_build_object('role', 'description', 'raw_text', 'Vegetative debris',
            'source_refs', jsonb_build_array(pg_temp.ref('o1', 'Vegetative'), pg_temp.ref('o2', 'debris'))),
          jsonb_build_object('role', 'unit', 'raw_text', 'CY', 'source_refs', jsonb_build_array(pg_temp.ref('o3', 'CY'))),
          jsonb_build_object('role', 'rate', 'raw_text', '$12.50', 'source_refs', jsonb_build_array(pg_temp.ref('o4', '$12.50')),
            'structured_rate', jsonb_build_object('amount_text', '$12.50', 'amount_source_ref', pg_temp.ref('o4', '$12.50')))),
          'unresolved_role_cells', jsonb_build_array(jsonb_build_object('column_index', 0, 'header_text', 'Category',
            'raw_text', 'Collection', 'source_refs', jsonb_build_array(pg_temp.ref('o5', 'Collection'))))))),
      jsonb_build_object('physical_page_number', 4, 'semantic_status', 'unresolved', 'rows', jsonb_build_array(
        jsonb_build_object('row_index', 0, 'cells', jsonb_build_array(
          jsonb_build_object('role', 'description', 'raw_text', 'x', 'source_refs', '[]'::jsonb),
          jsonb_build_object('role', 'rate', 'raw_text', '$1.00', 'source_refs', '[]'::jsonb))))))))))) $$;
CREATE FUNCTION pg_temp.fact() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('status', 'priced', 'row_id', 'page_priced_schedule:p3:r0', 'source_kind', 'page_priced_schedule', 'page', 3,
    'description', 'Vegetative debris', 'unit', 'CY', 'origin_destination', NULL, 'category', 'Collection',
    'rate', 12.50, 'rate_status', 'read', 'rate_text', '$12.50', 'rate_observation_ids', jsonb_build_array('o4'),
    'diagnostic', jsonb_build_object('canonical_category', 'vegetative_collection', 'category_resolution_status', 'resolved'),
    'category_cell', jsonb_build_object('raw_text', 'Collection', 'observation_ids', jsonb_build_array('o5')),
    'cells', jsonb_build_array(
      jsonb_build_object('role', 'description', 'raw_text', 'Vegetative debris', 'observation_ids', jsonb_build_array('o1', 'o2')),
      jsonb_build_object('role', 'unit', 'raw_text', 'CY', 'observation_ids', jsonb_build_array('o3')),
      jsonb_build_object('role', 'rate', 'raw_text', '$12.50', 'observation_ids', jsonb_build_array('o4')))) $$;
CREATE FUNCTION pg_temp.path() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT '["extraction","content_layers_v1","pdf","priced_schedule_reconstruction_v1","pages","0","rows","0"]'::jsonb $$;
-- Publish a document with this payload through verified A1 and promote rate rows.
-- Version-2 record: each consumer row with its identity, family and values.
CREATE FUNCTION pg_temp.record(p_family text, p_pages jsonb, p_rows jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('version', 2, 'builder', 'buildContractIntelligencePricingSourcePreparation@1',
    'document_type', NULL, 'guidance_page_ranges', NULL,
    'source_family', p_family, 'priced_pages', p_pages, 'rows', p_rows) $$;
CREATE FUNCTION pg_temp.rec_row(p_fact jsonb, p_kind text DEFAULT 'page_priced_schedule') RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('row_id', p_fact->'row_id', 'source_kind', p_kind, 'page', p_fact->'page',
    'description', p_fact->'description', 'unit', p_fact->'unit',
    'rate', CASE WHEN p_kind = 'page_priced_schedule' THEN p_fact->'rate' END) $$;
CREATE FUNCTION pg_temp.priced_record() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT pg_temp.record('page_priced_schedule', '[3]', jsonb_build_array(pg_temp.rec_row(pg_temp.fact()))) $$;
-- The record a consistent consumer would bind for these candidates: its
-- priced rows exactly as the candidates state them.
CREATE FUNCTION pg_temp.derived_record(p_cands jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT pg_temp.record(CASE WHEN count(*) = 0 THEN 'none' ELSE 'page_priced_schedule' END, '[3]',
    coalesce(jsonb_agg(pg_temp.rec_row(c.value->'fact') ORDER BY c.n), '[]'::jsonb))
  FROM jsonb_array_elements(p_cands) WITH ORDINALITY c(value, n) WHERE c.value #>> '{fact,status}' = 'priced' $$;
-- Publish a document with this payload (+ record) through verified A1.
CREATE FUNCTION pg_temp.publish(p_key text, p_rate_method text, p_record jsonb) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_payload jsonb;
BEGIN
  INSERT INTO rr(k, id) VALUES (p_key, v_doc);
  INSERT INTO public.documents(id, organization_id, name, storage_path) VALUES (v_doc, pg_temp.id('org'), p_key, 'rr/' || p_key);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), v_doc, repeat('a', 64), 'v1', 'application/pdf', 1, 'documents', 'rr/' || p_key);
  v_payload := pg_temp.payload(v_doc, v_art, p_rate_method);
  IF p_record IS DISTINCT FROM 'null'::jsonb THEN
    v_payload := jsonb_set(v_payload, '{extraction,diagnostics}', jsonb_build_object('contract_pricing_scope_v1', p_record));
  END IF;
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.id('org'), 'insert',
    v_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('a', 64), 'v1', 'rr:' || p_key, 'ci');
  RETURN v_p.publication_id;
END $$;
CREATE FUNCTION pg_temp.promote(p_key text, p_publication uuid, p_cands jsonb) RETURNS record LANGUAGE plpgsql AS $$
DECLARE v_g record;
BEGIN
  SELECT * INTO v_g FROM public.promote_contract_rate_rows(pg_temp.id('org'), pg_temp.id(p_key), p_publication,
    'rr:promote:' || p_key, p_cands);
  RETURN v_g;
END $$;
CREATE FUNCTION pg_temp.run(p_key text, p_rate_method text, p_cands jsonb, p_record jsonb DEFAULT NULL) RETURNS record LANGUAGE plpgsql AS $$
BEGIN
  RETURN pg_temp.promote(p_key, pg_temp.publish(p_key, p_rate_method, coalesce(p_record, pg_temp.derived_record(p_cands))), p_cands);
END $$;
CREATE FUNCTION pg_temp.failure(p_generation uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT failure_code FROM public.source_output_generations WHERE id = p_generation $$;
CREATE FUNCTION pg_temp.one(p_fact jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array(jsonb_build_object('source_path', pg_temp.path(), 'fact', p_fact)) $$;

-- Projects for the lifecycle; the fixture creates documents without one.
INSERT INTO rr(k) VALUES ('p1'), ('p2');
INSERT INTO public.projects(id, organization_id, name)
  SELECT id, pg_temp.id('org'), k FROM rr WHERE k IN ('p1', 'p2');
-- Publish a new A1 version of the document's current blob: same payload, one
-- changed diagnostic (an analysis rerun's inspection write). Returns the new publication.
CREATE FUNCTION pg_temp.diagnostics_update(p_key text, p_marker text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_target public.document_extractions%ROWTYPE; v_version bigint; v_r record; v_p record; v_next jsonb;
BEGIN
  SELECT e.* INTO v_target FROM public.document_extractions e
    JOIN public.document_extraction_authority a ON a.preferred_extraction_id = e.id
   WHERE a.document_id = pg_temp.id(p_key);
  SELECT authority_version INTO v_version FROM public.document_extraction_authority WHERE document_id = pg_temp.id(p_key);
  v_next := jsonb_set(v_target.data, '{extraction,diagnostics,inspection_marker}', to_jsonb(p_marker));
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(pg_temp.id(p_key), pg_temp.id('org'), 'update',
    v_next, v_target.id, v_target.data);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, v_version,
    (SELECT array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC) FROM public.document_extractions e
      WHERE e.document_id = pg_temp.id(p_key) AND e.field_key IS NULL),
    v_target.id, NULL, NULL, NULL, 'lc:' || p_key || ':' || p_marker, 'diagnostics_update');
  RETURN v_p.publication_id;
END $$;
CREATE FUNCTION pg_temp.current_publication(p_key text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT current_publication_id FROM public.document_extraction_authority WHERE document_id = pg_temp.id(p_key) $$;
CREATE FUNCTION pg_temp.schedule(p_key text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT max(schedule_authority) || ':' || count(*) FILTER (WHERE row_scope = 'governing') || ':' || max(publication_status)
  FROM public.read_a2_scoped_contract_rate_rows(pg_temp.id('org'), pg_temp.id(p_key)) $$;
CREATE FUNCTION pg_temp.in_project(p_project text, p_key text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts(pg_temp.id('org'), pg_temp.id(p_project))
    WHERE document_id = pg_temp.id(p_key)) $$;

DO $$
DECLARE v_g record; v_pub1 uuid; v_pub2 uuid; v_version bigint; v_s text; v_refused boolean;
BEGIN
  -- LC1: an active project's contract is published, its rate rows bound: governing.
  v_g := pg_temp.run('contract', 'pdfjs', pg_temp.one(pg_temp.fact()));
  UPDATE public.documents SET project_id = pg_temp.id('p1') WHERE id = pg_temp.id('contract');
  v_pub1 := pg_temp.current_publication('contract');
  v_s := pg_temp.schedule('contract');
  IF v_g.generation_status IS DISTINCT FROM 'complete' OR v_s IS DISTINCT FROM 'complete:1:complete'
     OR NOT pg_temp.in_project('p1', 'contract') THEN
    RAISE EXCEPTION 'LC1 baseline: % %', v_g.generation_status, v_s;
  END IF;
  RAISE NOTICE 'LC1_PUBLISHED_AND_BOUND_GOVERNING=PASS %', v_s;

  -- LC2: an analysis rerun writes diagnostics (A1 advances). The rate generation
  -- is bound to the superseded publication: it is never served; the schedule is
  -- nonserving until rebound. The complete-only reader serves nothing either.
  v_pub2 := pg_temp.diagnostics_update('contract', 'rerun-1');
  v_s := pg_temp.schedule('contract');
  IF v_pub2 IS NULL OR v_pub2 = v_pub1 OR v_s IS DISTINCT FROM 'nonserving:0:pending'
     OR (SELECT count(row_fact) FROM public.read_a2_current_contract_rate_rows(pg_temp.id('org'), pg_temp.id('contract'))) <> 0 THEN
    RAISE EXCEPTION 'LC2 stale rate generation served: % % %', v_pub1, v_pub2, v_s;
  END IF;
  RAISE NOTICE 'LC2_DIAGNOSTICS_WRITE_NEVER_SERVES_SUPERSEDED_RATES=PASS %', v_s;

  -- LC3: binding against the superseded publication is refused.
  v_refused := false;
  BEGIN
    PERFORM public.promote_contract_rate_rows(pg_temp.id('org'), pg_temp.id('contract'), v_pub1,
      'lc:promote:stale', pg_temp.one(pg_temp.fact()));
  EXCEPTION WHEN SQLSTATE '55000' THEN
    -- Only the stale-publication refusal counts; any other error fails the check.
    v_refused := SQLERRM = 'stale or unbound A1 publication';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'LC3 bound to a superseded publication (or refused for another reason)'; END IF;
  RAISE NOTICE 'LC3_SUPERSEDED_PUBLICATION_BINDING_REFUSED=PASS';

  -- LC4a: a rebind reusing the first bind's request key against the new
  -- publication is a changed replay and is refused; nothing is bound by it.
  v_refused := false;
  BEGIN
    PERFORM public.promote_contract_rate_rows(pg_temp.id('org'), pg_temp.id('contract'), v_pub2,
      'rr:promote:contract', pg_temp.one(pg_temp.fact()));
  EXCEPTION WHEN SQLSTATE '23505' THEN
    v_refused := SQLERRM = 'changed rate-row replay';
  END;
  IF NOT v_refused OR pg_temp.schedule('contract') IS DISTINCT FROM 'nonserving:0:pending' THEN
    RAISE EXCEPTION 'LC4a reused request key was not refused as a changed replay (schedule %)', pg_temp.schedule('contract');
  END IF;
  RAISE NOTICE 'LC4A_REUSED_REQUEST_KEY_REFUSED_AS_CHANGED_REPLAY=PASS';

  -- LC4: the rerun rebinds on the current publication with its own request key:
  -- governing again, and the earlier generation stays as history.
  SELECT * INTO v_g FROM public.promote_contract_rate_rows(pg_temp.id('org'), pg_temp.id('contract'), v_pub2,
    'lc:promote:contract:' || v_pub2::text, pg_temp.one(pg_temp.fact()));
  v_s := pg_temp.schedule('contract');
  IF v_g.generation_status IS DISTINCT FROM 'complete' OR v_s IS DISTINCT FROM 'complete:1:complete'
     OR (SELECT count(*) FROM public.source_output_generations
         WHERE document_id = pg_temp.id('contract') AND owner = 'contract_rate_rows') <> 2 THEN
    RAISE EXCEPTION 'LC4 rebind: % %', v_g.generation_status, v_s;
  END IF;
  RAISE NOTICE 'LC4_REBIND_RESTORES_GOVERNING_HISTORY_KEPT=PASS';

  -- LC5: replaying the identical diagnostics write does not advance A1.
  SELECT authority_version INTO v_version FROM public.document_extraction_authority WHERE document_id = pg_temp.id('contract');
  -- The same request (same id, same data) is an exact replay: it returns the
  -- existing publication, without error and without advancing.
  v_pub1 := pg_temp.diagnostics_update('contract', 'rerun-1');
  IF v_pub1 IS DISTINCT FROM v_pub2
     OR (SELECT authority_version FROM public.document_extraction_authority WHERE document_id = pg_temp.id('contract'))
       IS DISTINCT FROM v_version OR pg_temp.schedule('contract') IS DISTINCT FROM 'complete:1:complete' THEN
    RAISE EXCEPTION 'LC5 identical replay: returned % (current %), version moved or schedule changed', v_pub1, v_pub2;
  END IF;
  RAISE NOTICE 'LC5_IDENTICAL_REPLAY_DOES_NOT_ADVANCE=PASS';
END $$;

-- LC6: the document moves to another project: authority is per document and
-- follows it; only the current project reads it.
UPDATE public.documents SET project_id = (SELECT id FROM rr WHERE k = 'p2') WHERE id = (SELECT id FROM rr WHERE k = 'contract');
DO $$ BEGIN
  IF pg_temp.in_project('p1', 'contract') OR NOT pg_temp.in_project('p2', 'contract')
     OR pg_temp.schedule('contract') IS DISTINCT FROM 'complete:1:complete' THEN
    RAISE EXCEPTION 'LC6 move: p1 % p2 % %', pg_temp.in_project('p1', 'contract'), pg_temp.in_project('p2', 'contract'),
      pg_temp.schedule('contract');
  END IF;
  RAISE NOTICE 'LC6_MOVED_DOCUMENT_READ_ONLY_IN_ITS_PROJECT=PASS';
END $$;

-- LC7: soft deletion removes the document from the project read and from the
-- scoped document read; its authority history is retained.
UPDATE public.documents SET deleted_at = now() WHERE id = (SELECT id FROM rr WHERE k = 'contract');
DO $$ BEGIN
  IF pg_temp.in_project('p2', 'contract')
     OR (SELECT max(publication_status) FROM public.read_a2_scoped_document_facts(pg_temp.id('org'), pg_temp.id('contract')))
       IS DISTINCT FROM 'not_found'
     OR (SELECT count(*) FROM public.source_output_generations WHERE document_id = pg_temp.id('contract')) = 0 THEN
    RAISE EXCEPTION 'LC7 deleted document still read';
  END IF;
  RAISE NOTICE 'LC7_DELETED_DOCUMENT_NOT_READ_HISTORY_KEPT=PASS';
END $$;
ROLLBACK;
