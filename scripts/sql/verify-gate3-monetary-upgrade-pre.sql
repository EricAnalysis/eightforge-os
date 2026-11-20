-- Gate 3 F-3 monetary upgrade control, part 1 of 2. Run on a DISPOSABLE database
-- migrated through 20261117210000 (before 20261117220000_gate3_monetary_claim_completeness).
-- Commits generations that verified a magnitude-truncated amount under the
-- digits-only rule, plus an independently proven exact amount, for
-- verify-gate3-monetary-upgrade-post.sql to check after the migration is
-- applied. Never run against a shared database.
\set ON_ERROR_STOP 1
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'extraction_authority_private' AND p.proname = 'a2_monetary_claim_withholding') THEN
    RAISE EXCEPTION 'upgrade pre-state must be built before 20261117220000';
  END IF;
END $$;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable monetary upgrade test';
CREATE TABLE public.mu_upgrade_fixture (k text PRIMARY KEY, id uuid NOT NULL, publication uuid, generation uuid, candidates jsonb);
INSERT INTO public.mu_upgrade_fixture(k, id) VALUES ('org', gen_random_uuid());
INSERT INTO public.organizations(id, name) SELECT id, 'monetary upgrade org' FROM public.mu_upgrade_fixture WHERE k = 'org';
SELECT set_config('request.jwt.claim.role', 'service_role', false);

CREATE FUNCTION pg_temp.org() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.mu_upgrade_fixture WHERE k = 'org' $$;
CREATE FUNCTION pg_temp.publish(p_key text, p_payload jsonb, p_cands jsonb, p_type text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record;
BEGIN
  INSERT INTO public.documents(id, organization_id, name, storage_path, document_type)
    VALUES (v_doc, pg_temp.org(), p_key, 'mu/' || p_key, p_type);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.org(), v_doc, repeat('d', 64), 'v1', 'application/pdf', 1, 'documents', 'mu/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.org(), 'insert', p_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('d', 64), 'v1', 'mu:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.org(), v_doc, v_p.publication_id,
    'mu:promote:' || p_key, p_cands);
  INSERT INTO public.mu_upgrade_fixture(k, id, publication, generation, candidates)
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
  v_inv_page text := 'ACME DEBRIS SERVICES LLC' || chr(10) || 'Invoice Total: $1.5 million' || chr(10);
BEGIN
  -- 1. "$1.5 million" verified as 1.5 (complete).
  v_status := pg_temp.publish('mu_scaled', pg_temp.nte_payload('The not-to-exceed amount of this Agreement is $1.5 million.', '1.5', 1.5),
    jsonb_build_array(pg_temp.cand(v_nte, 'nte_amount', 'number', '1.5', 'span-nte')), 'contract');
  IF v_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'pre: scaled amount did not verify pre-fix: %', v_status; END IF;

  -- 2. "$2.25M" verified as 2.25 beside an unproven field (partial).
  v_status := pg_temp.publish('mu_partial', pg_temp.nte_payload('Not to exceed $2.25M for the term.', '2.25', 2.25,
      '{"project_name":"Debris Removal"}'),
    jsonb_build_array(pg_temp.cand(v_nte, 'nte_amount', 'number', '2.25', 'span-nte'),
      pg_temp.cand('["extraction","evidence_v1","structured_fields","project_name"]', 'project_name', 'text', '"Debris Removal"', NULL)),
    'contract');
  IF v_status IS DISTINCT FROM 'evidence_qualified_partial' THEN RAISE EXCEPTION 'pre: partial: %', v_status; END IF;

  -- 3. An invoice total "$1.5 million" verified as 1.5 by labeled_amount (complete).
  v_status := pg_temp.publish('mu_invoice', jsonb_build_object(
      'fields', jsonb_build_object('detected_document_type', 'invoice',
        'typed_fields', jsonb_build_object('schema_type', 'invoice', 'total_amount', 1.5)),
      'extraction', jsonb_build_object('evidence_v1', jsonb_build_object('parser_version', 'evidence_v1',
        'page_text', jsonb_build_array(jsonb_build_object('page_number', 1, 'text', v_inv_page, 'source_method', 'pdf_text',
          'physical_page_mapping_origin', 'extractor_page')),
        'structured_fields', '{}'::jsonb, 'section_signals', '{}'::jsonb,
        'claim_spans', jsonb_build_array(jsonb_build_object('id', 'inv-total',
          'source_path', '["fields","typed_fields","total_amount"]'::jsonb, 'rule', 'typed.invoice.total_amount@1',
          'transform', 'labeled_amount', 'layer', 'evidence_v1.page_text', 'page', 1,
          'start', strpos(v_inv_page, 'Invoice Total') - 1, 'end', strpos(v_inv_page, 'Invoice Total') - 1 + 19,
          'quote', 'Invoice Total: $1.5', 'capture_start', 16, 'capture_end', 19))))),
    jsonb_build_array(pg_temp.cand('["fields","typed_fields","total_amount"]', 'total_amount', 'number', '1.5', 'inv-total')),
    'invoice');
  IF v_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'pre: invoice total did not verify pre-fix: %', v_status; END IF;

  -- 4. An independently proven exact amount (complete).
-- [20261117230000] the positive NTE fixture binds its amount to the agreement's compensation
-- (NTE semantic role); quote and offsets are unchanged.
  v_status := pg_temp.publish('mu_exact', pg_temp.nte_payload('The not to exceed $5,000,000.00 compensation under this Agreement.', '5,000,000.00', 5000000),
    jsonb_build_array(pg_temp.cand(v_nte, 'nte_amount', 'number', '5000000', 'span-nte')), 'contract');
  IF v_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'pre: exact amount: %', v_status; END IF;

  -- Pre-fix serving: each truncated amount IS served before the upgrade.
  IF (SELECT count(*) FROM public.read_a2_current_document_facts(pg_temp.org(),
        (SELECT id FROM public.mu_upgrade_fixture WHERE k = 'mu_scaled')) WHERE field_key = 'nte_amount' AND field_value_number = 1.5) <> 1
     OR (SELECT count(*) FROM public.read_a2_current_document_facts(pg_temp.org(),
        (SELECT id FROM public.mu_upgrade_fixture WHERE k = 'mu_invoice')) WHERE field_key = 'total_amount' AND field_value_number = 1.5) <> 1
     OR (SELECT count(*) FROM public.read_a2_scoped_document_facts(pg_temp.org(),
        (SELECT id FROM public.mu_upgrade_fixture WHERE k = 'mu_partial')) WHERE field_key = 'nte_amount' AND fact_scope = 'verified_scoped') <> 1 THEN
    RAISE EXCEPTION 'pre: the truncated amounts were not served (fixture would pass for the wrong reason)';
  END IF;
  RAISE NOTICE 'MU0_PRE_FIX_TRUNCATED_AMOUNTS_SERVED=PASS (1.5 complete, 2.25 partial, invoice 1.5 complete, exact 5000000 complete)';
END $$;
