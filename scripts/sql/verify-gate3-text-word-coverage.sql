-- Gate 3 Word / plain-text coverage (migration 20261117180000) through the real
-- A1 publication and A2 normalization promotion. Rollback-only; authoritative
-- mode is disposable.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode
  SET mode = 'authoritative', reason = 'disposable text/word coverage test';
CREATE TEMP TABLE ids (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO ids(k) VALUES ('org');
INSERT INTO public.organizations(id, name) SELECT id, 'text word org' FROM ids WHERE k = 'org';
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM ids WHERE k = p $$;

-- One body: 'FEMA' at offset 37; no T&M or permit/TDEC keyword anywhere.
CREATE FUNCTION pg_temp.body() RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT 'Federal Emergency Management Agency (FEMA) public assistance. Scope of services.' $$;
CREATE FUNCTION pg_temp.record(p_method text, p_complete boolean, p_characters int, p_gaps jsonb DEFAULT '[]') RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('parser', CASE p_method WHEN 'word' THEN 'word_extractor_v1' ELSE 'utf8_text_v1' END,
    'source_method', p_method, 'page_count', 1, 'characters', p_characters, 'complete', p_complete, 'gaps', p_gaps) $$;
-- p_layers: content_layers_v1; p_pages: evidence_v1.page_text.
CREATE FUNCTION pg_temp.payload(p_layers jsonb, p_pages jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('extraction', jsonb_build_object('content_layers_v1', p_layers,
    'evidence_v1', jsonb_build_object('parser_version', 'evidence_v1', 'page_text', p_pages,
      'structured_fields', '{}'::jsonb,
      'section_signals', jsonb_build_object('time_and_materials_present', false, 'fema_reference_present', true,
        'permit_or_tdec_reference_present', false),
      'claim_spans', jsonb_build_array(
        jsonb_build_object('id', 'fema', 'source_path', '["extraction","evidence_v1","section_signals","fema_reference_present"]'::jsonb,
          'rule', 'evidence_v1.section_signal.fema_reference_present@1', 'transform', 'section_signal',
          'layer', 'evidence_v1.page_text', 'page', 1, 'start', 37, 'end', 41, 'quote', 'FEMA',
          'capture_start', 0, 'capture_end', 4),
        jsonb_build_object('id', 'no-tm', 'source_path', '["extraction","evidence_v1","section_signals","time_and_materials_present"]'::jsonb,
          'rule', 'evidence_v1.section_signal.time_and_materials_present.absent@1', 'transform', 'section_signal_absent',
          'layer', 'evidence_v1.page_text'),
        jsonb_build_object('id', 'no-permit', 'source_path', '["extraction","evidence_v1","section_signals","permit_or_tdec_reference_present"]'::jsonb,
          'rule', 'evidence_v1.section_signal.permit_or_tdec_reference_present.absent@1', 'transform', 'section_signal_absent',
          'layer', 'evidence_v1.page_text'))))) $$;
CREATE FUNCTION pg_temp.page(p_method text, p_text text DEFAULT NULL, p_number int DEFAULT 1) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('page_number', p_number, 'text', coalesce(p_text, pg_temp.body()), 'source_method', p_method) $$;
CREATE FUNCTION pg_temp.cand(p_key text, p_value boolean, p_ref text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('source_path', jsonb_build_array('extraction','evidence_v1','section_signals', p_key),
    'evidence_ref', p_ref, 'fact', jsonb_build_object('field_key', p_key, 'field_type', 'boolean',
      'field_value_text', NULL, 'field_value_number', NULL, 'field_value_date', NULL, 'field_value_boolean', p_value,
      'source', 'evidence_v1', 'confidence', 0.85, 'data', NULL, 'created_by', NULL)) $$;
CREATE FUNCTION pg_temp.cands() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array(pg_temp.cand('time_and_materials_present', false, 'no-tm'),
    pg_temp.cand('fema_reference_present', true, 'fema'), pg_temp.cand('permit_or_tdec_reference_present', false, 'no-permit')) $$;
CREATE FUNCTION pg_temp.run(p_key text, p_payload jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record;
BEGIN
  INSERT INTO public.documents(id, organization_id, name, storage_path) VALUES (v_doc, pg_temp.id('org'), p_key, 'tw/' || p_key);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), v_doc, repeat('d', 64), 'v1', 'text/plain', 1, 'documents', 'tw/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.id('org'), 'insert', p_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('d', 64), 'v1', 'tw:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.id('org'), v_doc, v_p.publication_id,
    'tw:promote:' || p_key, pg_temp.cands());
  RETURN (SELECT jsonb_build_object('status', v_g.generation_status, 'verdicts',
      jsonb_object_agg(c.fact->>'field_key', jsonb_build_array(c.evidence_verdict, c.withholding_reason)))
    FROM public.source_output_generation_candidates c WHERE c.generation_id = v_g.generation_id);
END $$;

SELECT set_config('request.jwt.claim.role', 'service_role', false);
DO $$
DECLARE v_got jsonb; v_case record; v_len int := char_length(pg_temp.body());
  v_withheld jsonb := '["pending", "claim_negative_coverage_incomplete"]';
  v_verified jsonb := '["verified", null]';
BEGIN
  IF substr(pg_temp.body(), 38, 4) IS DISTINCT FROM 'FEMA' THEN RAISE EXCEPTION 'fixture offsets wrong'; END IF;

  -- TW1: a complete plain-text record proves the negatives; the positive is unaffected.
  v_got := pg_temp.run('text-complete', pg_temp.payload(jsonb_build_object('document_text_coverage_v1',
    pg_temp.record('text', true, v_len)), jsonb_build_array(pg_temp.page('text'))));
  IF v_got->>'status' IS DISTINCT FROM 'complete'
     OR v_got->'verdicts'->'time_and_materials_present' IS DISTINCT FROM v_verified
     OR v_got->'verdicts'->'permit_or_tdec_reference_present' IS DISTINCT FROM v_verified
     OR v_got->'verdicts'->'fema_reference_present' IS DISTINCT FROM v_verified THEN
    RAISE EXCEPTION 'TW1 complete text: %', v_got;
  END IF;
  RAISE NOTICE 'TW1_COMPLETE_TEXT_PROVES_NEGATIVES=PASS';

  -- TW2: a complete Word body record proves them too.
  v_got := pg_temp.run('word-complete', pg_temp.payload(jsonb_build_object('document_text_coverage_v1',
    pg_temp.record('word', true, v_len)), jsonb_build_array(pg_temp.page('word'))));
  IF v_got->'verdicts'->'permit_or_tdec_reference_present' IS DISTINCT FROM v_verified
     OR v_got->>'status' IS DISTINCT FROM 'complete' THEN
    RAISE EXCEPTION 'TW2 complete word: %', v_got;
  END IF;
  RAISE NOTICE 'TW2_COMPLETE_WORD_BODY_PROVES_NEGATIVES=PASS';

  -- TW3: every incomplete or inconsistent record withholds the negatives; the positive still verifies.
  FOR v_case IN SELECT * FROM (VALUES
    ('text-truncated', jsonb_build_object('document_text_coverage_v1', pg_temp.record('text', false, v_len, '["text_truncated"]')),
       jsonb_build_array(pg_temp.page('text'))),
    ('word-legacy-doc', jsonb_build_object('document_text_coverage_v1', pg_temp.record('word', false, v_len, '["legacy_doc_media_unknown"]')),
       jsonb_build_array(pg_temp.page('word'))),
    ('word-parts', jsonb_build_object('document_text_coverage_v1', pg_temp.record('word', false, v_len, '["word_parts_outside_body"]')),
       jsonb_build_array(pg_temp.page('word'))),
    ('characters-differ', jsonb_build_object('document_text_coverage_v1', pg_temp.record('text', true, v_len + 1)),
       jsonb_build_array(pg_temp.page('text'))),
    ('method-differs', jsonb_build_object('document_text_coverage_v1', pg_temp.record('text', true, v_len)),
       jsonb_build_array(pg_temp.page('word'))),
    ('parser-differs', jsonb_build_object('document_text_coverage_v1',
       pg_temp.record('text', true, v_len) || '{"parser":"word_extractor_v1"}'), jsonb_build_array(pg_temp.page('text'))),
    ('two-pages', jsonb_build_object('document_text_coverage_v1', pg_temp.record('text', true, v_len)),
       jsonb_build_array(pg_temp.page('text'), pg_temp.page('text', 'Appendix text body.', 2))),
    ('pdf-mixed', jsonb_build_object('document_text_coverage_v1', pg_temp.record('text', true, v_len),
       'pdf', jsonb_build_object('text', jsonb_build_object('page_count', 1))), jsonb_build_array(pg_temp.page('text'))),
    ('no-record', '{}'::jsonb, jsonb_build_array(pg_temp.page('text')))
  ) AS t(k, layers, pages) LOOP
    v_got := pg_temp.run(v_case.k, pg_temp.payload(v_case.layers, v_case.pages));
    IF v_got->'verdicts'->'time_and_materials_present' IS DISTINCT FROM v_withheld
       OR v_got->'verdicts'->'permit_or_tdec_reference_present' IS DISTINCT FROM v_withheld
       OR v_got->'verdicts'->'fema_reference_present' IS DISTINCT FROM v_verified
       OR v_got->>'status' = 'complete' THEN
      RAISE EXCEPTION 'TW3 % proved a negative or lost the positive: %', v_case.k, v_got;
    END IF;
  END LOOP;
  RAISE NOTICE 'TW3_INCOMPLETE_OR_INCONSISTENT_RECORD_WITHHOLDS_NEGATIVES=PASS';

  -- TW4: a keyword anywhere still contradicts a negative on complete text.
  v_got := pg_temp.run('text-contradicted', pg_temp.payload(jsonb_build_object('document_text_coverage_v1',
    pg_temp.record('text', true, char_length(pg_temp.body() || ' Permitted.'))),
    jsonb_build_array(pg_temp.page('text', pg_temp.body() || ' Permitted.'))));
  IF v_got->'verdicts'->'permit_or_tdec_reference_present' IS DISTINCT FROM '["pending", "claim_negative_contradicted"]' THEN
    RAISE EXCEPTION 'TW4 contradicted negative: %', v_got;
  END IF;
  RAISE NOTICE 'TW4_KEYWORD_CONTRADICTS_TEXT_NEGATIVE=PASS';
END $$;
ROLLBACK;
