-- DRAFT (owner decision pending). Gate 3 NTE semantic-role upgrade control, part 1 of 2.
-- Run on a DISPOSABLE database migrated through 20261117220000 (before
-- 20261117230000_gate3_nte_semantic_role). Commits a generation that verified a
-- bare, unbound NTE amount and one whose sentence binds it to the agreement's
-- compensation, for verify-gate3-nte-role-upgrade-post.sql. Never run against a
-- shared database.
\set ON_ERROR_STOP 1
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'extraction_authority_private' AND p.proname = 'a2_nte_role_withholding') THEN
    RAISE EXCEPTION 'upgrade pre-state must be built before 20261117230000';
  END IF;
END $$;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable NTE role upgrade test';
CREATE TABLE public.nr_upgrade_fixture (k text PRIMARY KEY, id uuid NOT NULL, publication uuid, generation uuid, candidates jsonb);
INSERT INTO public.nr_upgrade_fixture(k, id) VALUES ('org', gen_random_uuid());
INSERT INTO public.organizations(id, name) SELECT id, 'nte role upgrade org' FROM public.nr_upgrade_fixture WHERE k = 'org';
SELECT set_config('request.jwt.claim.role', 'service_role', false);

CREATE FUNCTION pg_temp.org() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.nr_upgrade_fixture WHERE k = 'org' $$;
CREATE FUNCTION pg_temp.publish(p_key text, p_payload jsonb, p_cands jsonb, p_type text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record;
BEGIN
  INSERT INTO public.documents(id, organization_id, name, storage_path, document_type)
    VALUES (v_doc, pg_temp.org(), p_key, 'nru/' || p_key, p_type);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.org(), v_doc, repeat('d', 64), 'v1', 'application/pdf', 1, 'documents', 'nru/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.org(), 'insert', p_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('d', 64), 'v1', 'nru:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.org(), v_doc, v_p.publication_id,
    'nru:promote:' || p_key, p_cands);
  INSERT INTO public.nr_upgrade_fixture(k, id, publication, generation, candidates)
    VALUES (p_key, v_doc, v_p.publication_id, v_g.generation_id, p_cands);
  RETURN v_g.generation_status;
END $$;
CREATE FUNCTION pg_temp.cand(p_path jsonb, p_key text, p_type text, p_value jsonb, p_ref text) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('source_path', p_path, 'evidence_ref', p_ref, 'fact', jsonb_build_object(
    'field_key', p_key, 'field_type', p_type,
    'field_value_text', CASE WHEN p_type = 'text' THEN p_value #>> '{}' END,
    'field_value_number', CASE WHEN p_type = 'number' THEN p_value END,
    'field_value_date', NULL, 'field_value_boolean', NULL,
    'source', CASE WHEN p_path->>0 = 'fields' THEN 'heuristic_extraction' ELSE 'evidence_v1' END,
    'confidence', CASE WHEN p_path->>0 = 'fields' THEN 0.7 ELSE 0.85 END, 'data', NULL, 'created_by', NULL)) $$;
-- The pre-F-3 evidence_v1 artifact: a decimal proof over the digits of the
-- first not-to-exceed amount on page 1.
CREATE FUNCTION pg_temp.nte_payload(p_page text, p_digits text, p_value numeric, p_extra jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('extraction', jsonb_build_object('evidence_v1', jsonb_build_object(
    'parser_version', 'evidence_v1',
    'page_text', jsonb_build_array(jsonb_build_object('page_number', 1, 'text', p_page, 'source_method', 'pdf_text',
      'physical_page_mapping_origin', 'extractor_page')),
    'structured_fields', jsonb_build_object('nte_amount', p_value) || p_extra, 'section_signals', '{}'::jsonb,
    'claim_spans', jsonb_build_array(jsonb_build_object('id', 'span-nte',
      'source_path', '["extraction","evidence_v1","structured_fields","nte_amount"]'::jsonb,
      'rule', 'evidence_v1.nte_amount@1', 'transform', 'decimal', 'layer', 'evidence_v1.page_text', 'page', 1,
      'start', strpos(lower(p_page), 'not') - 1, 'end', strpos(p_page, p_digits) - 1 + length(p_digits),
      'quote', substr(p_page, strpos(lower(p_page), 'not'), strpos(p_page, p_digits) + length(p_digits) - strpos(lower(p_page), 'not')),
      'capture_start', strpos(p_page, p_digits) - strpos(lower(p_page), 'not'),
      'capture_end', strpos(p_page, p_digits) - strpos(lower(p_page), 'not') + length(p_digits))))))
$$;

DO $$
DECLARE
  v_status text;
  v_nte jsonb := '["extraction","evidence_v1","structured_fields","nte_amount"]';
BEGIN
  v_status := pg_temp.publish('nr_bare', pg_temp.nte_payload('The not to exceed $5,000,000.00 for all work.', '5,000,000.00', 5000000),
    jsonb_build_array(pg_temp.cand(v_nte, 'nte_amount', 'number', '5000000', 'span-nte')), 'contract');
  IF v_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'pre: bare NTE did not verify pre-rule: %', v_status; END IF;
  v_status := pg_temp.publish('nr_bound', pg_temp.nte_payload('The total compensation under this Agreement shall not exceed $150,000.', '150,000', 150000),
    jsonb_build_array(pg_temp.cand(v_nte, 'nte_amount', 'number', '150000', 'span-nte')), 'contract');
  IF v_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'pre: bound NTE: %', v_status; END IF;
  IF (SELECT count(*) FROM public.read_a2_current_document_facts(pg_temp.org(),
        (SELECT id FROM public.nr_upgrade_fixture WHERE k = 'nr_bare')) WHERE field_key = 'nte_amount') <> 1 THEN
    RAISE EXCEPTION 'pre: the bare NTE was not served (fixture would pass for the wrong reason)';
  END IF;
  RAISE NOTICE 'NRU0_PRE_RULE_BARE_NTE_SERVED=PASS (bare complete, bound complete)';
END $$;
