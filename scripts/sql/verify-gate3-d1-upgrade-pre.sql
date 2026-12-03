-- Gate 3 D1 upgrade control, part 1 of 2. Run on a DISPOSABLE database migrated
-- through 20261117200000 (before 20261117210000_gate3_d1_authority_closure).
-- Commits generations that verified D1 values under the pre-fix rules, plus an
-- independently proven fact, for verify-gate3-d1-upgrade-post.sql to check
-- after the closure migration is applied. Never run against a shared database.
\set ON_ERROR_STOP 1
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'extraction_authority_private' AND p.proname = 'a2_d1_contract_key') THEN
    RAISE EXCEPTION 'upgrade pre-state must be built before 20261117210000';
  END IF;
END $$;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable D1 upgrade test';
CREATE TABLE public.d1_upgrade_fixture (k text PRIMARY KEY, id uuid NOT NULL, publication uuid, generation uuid, candidates jsonb);
INSERT INTO public.d1_upgrade_fixture(k, id) VALUES ('org', gen_random_uuid());
INSERT INTO public.organizations(id, name) SELECT id, 'd1 upgrade org' FROM public.d1_upgrade_fixture WHERE k = 'org';
SELECT set_config('request.jwt.claim.role', 'service_role', false);

CREATE FUNCTION pg_temp.org() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.d1_upgrade_fixture WHERE k = 'org' $$;
-- Publish one document (payload built with its own ids) and promote; record it.
CREATE FUNCTION pg_temp.publish(p_key text, p_build text, p_cands jsonb) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record; v_payload jsonb;
BEGIN
  INSERT INTO public.documents(id, organization_id, name, storage_path) VALUES (v_doc, pg_temp.org(), p_key, 'up/' || p_key);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.org(), v_doc, repeat('a', 64), 'v1', 'application/pdf', 1, 'documents', 'up/' || p_key);
  EXECUTE format('SELECT %s', p_build) USING v_doc, v_art INTO v_payload;
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.org(), 'insert', v_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('a', 64), 'v1', 'up:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.org(), v_doc, v_p.publication_id,
    'up:promote:' || p_key, p_cands);
  INSERT INTO public.d1_upgrade_fixture(k, id, publication, generation, candidates)
    VALUES (p_key, v_doc, v_p.publication_id, v_g.generation_id, p_cands);
  RETURN v_g.generation_status;
END $$;
CREATE FUNCTION pg_temp.cand(p_path jsonb, p_key text, p_type text, p_value jsonb, p_ref text, p_source text, p_conf numeric)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('source_path', p_path, 'evidence_ref', p_ref, 'fact', jsonb_build_object(
    'field_key', p_key, 'field_type', p_type,
    'field_value_text', CASE WHEN p_type = 'text' THEN p_value #>> '{}' END,
    'field_value_number', CASE WHEN p_type = 'number' THEN p_value END,
    'field_value_date', NULL, 'field_value_boolean', NULL,
    'source', p_source, 'confidence', p_conf, 'data', NULL, 'created_by', NULL)) $$;
CREATE FUNCTION pg_temp.span(p_id text, p_path jsonb, p_transform text, p_page text, p_quote text, p_cs int, p_ce int)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', p_id, 'source_path', p_path, 'rule', 'd1.upgrade@1', 'transform', p_transform,
    'layer', 'evidence_v1.page_text', 'page', 1, 'start', strpos(p_page, p_quote) - 1,
    'end', strpos(p_page, p_quote) - 1 + length(p_quote), 'quote', p_quote, 'capture_start', p_cs, 'capture_end', p_ce) $$;

DO $$
DECLARE
  v_term_page text := 'AGREEMENT.' || chr(10) || 'Termination for Convenience. The County may terminate this Agreement upon thirty (30) days written notice to the Contractor.';
  v_term_q text := 'Termination for Convenience. The County may terminate this Agreement upon thirty (30) days written notice to the Contractor.';
  v_owner_page text := 'AGREEMENT.' || chr(10) || 'Owner: Williamson County';
-- [20261117230000] the positive NTE fixture binds its amount to the agreement's compensation
-- (NTE semantic role); quote and offsets are unchanged.
  v_nte_page text := 'The not to exceed $5,000,000.00 compensation under this Agreement.';
  v_status text;
BEGIN
  -- 1. termination_clause verified by 20261117200000's heading rule: complete.
  PERFORM set_config('up.term_page', v_term_page, false);
  v_status := pg_temp.publish('up_term', format($f$jsonb_build_object(
      'fields', jsonb_build_object('typed_fields', jsonb_build_object('schema_type', 'contract', 'termination_clause', %L)),
      'extraction', jsonb_build_object('evidence_v1', jsonb_build_object('parser_version', 'evidence_v1',
        'page_text', jsonb_build_array(jsonb_build_object('page_number', 1, 'text', %L, 'source_method', 'pdf_text')),
        'structured_fields', '{}'::jsonb, 'section_signals', '{}'::jsonb,
        'claim_spans', jsonb_build_array(pg_temp.span('span-term', '["fields","typed_fields","termination_clause"]', 'verbatim', %L, %L, 0, %s)))))$f$,
      v_term_q, v_term_page, v_term_page, v_term_q, length(v_term_q)),
    jsonb_build_array(pg_temp.cand('["fields","typed_fields","termination_clause"]', 'termination_clause', 'text',
      to_jsonb(v_term_q), 'span-term', 'heuristic_extraction', 0.7)));
  IF v_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'pre: termination did not verify pre-fix: %', v_status; END IF;

  -- 2. owner_name and contract_number from exact form observations: complete pre-fix.
  v_status := pg_temp.publish('up_form', $f$jsonb_build_object(
      'fields', jsonb_build_object('typed_fields', jsonb_build_object('schema_type', 'contract',
        'owner_name', 'Williamson County', 'contract_number', 'SWC 820')),
      'extraction', jsonb_build_object('content_layers_v1', jsonb_build_object('pdf', jsonb_build_object('evidence', jsonb_build_array(
        jsonb_build_object('id', 'form-owner', 'kind', 'form_field', 'source_document_id', $1::text, 'source_artifact_id', $2::text,
          'weak', false, 'location', jsonb_build_object('page', 1, 'label', 'Owner Name'), 'value', 'Williamson County'),
        jsonb_build_object('id', 'form-number', 'kind', 'form_field', 'source_document_id', $1::text, 'source_artifact_id', $2::text,
          'weak', false, 'location', jsonb_build_object('page', 1, 'label', 'Contract Number'), 'value', 'SWC 820'))))))$f$,
    jsonb_build_array(
      pg_temp.cand('["fields","typed_fields","owner_name"]', 'owner_name', 'text', '"Williamson County"', 'form-owner', 'heuristic_extraction', 0.7),
      pg_temp.cand('["fields","typed_fields","contract_number"]', 'contract_number', 'text', '"SWC 820"', 'form-number', 'heuristic_extraction', 0.7)));
  IF v_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'pre: form owner did not verify pre-fix: %', v_status; END IF;

  -- 3. owner_name by a VERBATIM transform (escaped the party check pre-fix) beside
  --    an unproven candidate: a partial generation serving the owner scoped.
  v_status := pg_temp.publish('up_partial', format($f$jsonb_build_object(
      'extraction', jsonb_build_object('evidence_v1', jsonb_build_object('parser_version', 'evidence_v1',
        'page_text', jsonb_build_array(jsonb_build_object('page_number', 1, 'text', %L, 'source_method', 'pdf_text')),
        'structured_fields', jsonb_build_object('owner_name', 'Williamson County', 'nte_amount', '7'), 'section_signals', '{}'::jsonb,
        'claim_spans', jsonb_build_array(pg_temp.span('span-owner', '["extraction","evidence_v1","structured_fields","owner_name"]',
          'verbatim', %L, 'Owner: Williamson County', 7, 24)))))$f$, v_owner_page, v_owner_page),
    jsonb_build_array(
      pg_temp.cand('["extraction","evidence_v1","structured_fields","owner_name"]', 'owner_name', 'text', '"Williamson County"', 'span-owner', 'evidence_v1', 0.85),
      pg_temp.cand('["extraction","evidence_v1","structured_fields","nte_amount"]', 'nte_amount', 'number', '7', NULL, 'evidence_v1', 0.85)));
  IF v_status IS DISTINCT FROM 'evidence_qualified_partial' THEN RAISE EXCEPTION 'pre: verbatim owner partial: %', v_status; END IF;

  -- 4. An independently proven non-D1 fact (CS1 shape): complete.
  v_status := pg_temp.publish('up_independent', format($f$jsonb_build_object(
      'extraction', jsonb_build_object('evidence_v1', jsonb_build_object('parser_version', 'evidence_v1',
        'page_text', jsonb_build_array(jsonb_build_object('page_number', 1, 'text', %L, 'source_method', 'pdf_text')),
        'structured_fields', jsonb_build_object('nte_amount', 5000000), 'section_signals', '{}'::jsonb,
        'claim_spans', jsonb_build_array(pg_temp.span('span-nte', '["extraction","evidence_v1","structured_fields","nte_amount"]',
          'decimal', %L, 'not to exceed $5,000,000.00', 15, 27)))))$f$, v_nte_page, v_nte_page),
    jsonb_build_array(pg_temp.cand('["extraction","evidence_v1","structured_fields","nte_amount"]', 'nte_amount', 'number', '5000000', 'span-nte', 'evidence_v1', 0.85)));
  IF v_status IS DISTINCT FROM 'complete' THEN
    RAISE EXCEPTION 'pre: independent fact: % (%)', v_status, (SELECT string_agg(c.evidence_verdict || ':' || coalesce(c.withholding_reason, '-'), ',')
      FROM public.source_output_generation_candidates c JOIN public.d1_upgrade_fixture f ON f.generation = c.generation_id WHERE f.k = 'up_independent');
  END IF;

  -- Pre-fix serving: each stale D1 value IS served before the upgrade.
  IF (SELECT count(*) FROM public.read_a2_current_document_facts(pg_temp.org(),
        (SELECT id FROM public.d1_upgrade_fixture WHERE k = 'up_term')) WHERE field_key = 'termination_clause') <> 1
     OR (SELECT count(*) FROM public.read_a2_current_document_facts(pg_temp.org(),
        (SELECT id FROM public.d1_upgrade_fixture WHERE k = 'up_form')) WHERE field_key = 'owner_name') <> 1
     OR (SELECT count(*) FROM public.read_a2_scoped_document_facts(pg_temp.org(),
        (SELECT id FROM public.d1_upgrade_fixture WHERE k = 'up_partial')) WHERE field_key = 'owner_name' AND fact_scope = 'verified_scoped') <> 1 THEN
    RAISE EXCEPTION 'pre: the pre-fix D1 values were not served (fixture would pass for the wrong reason)';
  END IF;
  RAISE NOTICE 'UP0_PRE_FIX_D1_VALUES_SERVED=PASS (termination complete, form owner complete, verbatim owner partial, independent nte complete)';
END $$;
