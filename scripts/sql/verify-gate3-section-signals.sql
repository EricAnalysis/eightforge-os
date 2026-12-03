-- Gate 3 section signals (migration 20261117160000) through the real A1
-- publication and A2 normalization promotion. Self-contained; authoritative
-- mode is disposable and rolls back with everything else.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode
  SET mode = 'authoritative', reason = 'disposable section signal test';
CREATE TEMP TABLE ids (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO ids(k) VALUES ('org');
INSERT INTO public.organizations(id, name) SELECT id, 'section signal org' FROM ids WHERE k = 'org';
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM ids WHERE k = p $$;

-- Page 1: 'Federal Emergency Management Agency (FEMA) public assistance.' ; FEMA at 37..41.
-- Page 2: 'Scope of services.' ; no keyword of any proven signal.
CREATE FUNCTION pg_temp.p1() RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT 'Federal Emergency Management Agency (FEMA) public assistance.' $$;
CREATE FUNCTION pg_temp.p2() RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'Scope of services.' $$;
CREATE FUNCTION pg_temp.cov(p_page int, p_state text, p_reasons jsonb DEFAULT '[]') RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('page_number', p_page, 'final_state', p_state, 'reasons', p_reasons) $$;
-- p_texts: page texts; p_methods: their source methods; p_cov: coverage records;
-- p_signals: the stored section signals; p_claims: claim spans.
CREATE FUNCTION pg_temp.payload(p_texts text[], p_methods text[], p_cov jsonb, p_signals jsonb, p_claims jsonb,
  p_page_count int DEFAULT NULL) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('extraction', jsonb_build_object(
    'content_layers_v1', jsonb_build_object('pdf', jsonb_build_object(
      'text', jsonb_build_object('page_count', coalesce(p_page_count, array_length(p_texts, 1))),
      'page_extraction_coverage_v1', jsonb_build_object('pages', p_cov))),
    'evidence_v1', jsonb_build_object('parser_version', 'evidence_v1',
      'page_text', (SELECT jsonb_agg(jsonb_build_object('page_number', n, 'text', p_texts[n], 'source_method', p_methods[n]) ORDER BY n)
                      FROM generate_subscripts(p_texts, 1) n),
      'structured_fields', '{}'::jsonb, 'section_signals', p_signals, 'claim_spans', p_claims))) $$;
CREATE FUNCTION pg_temp.span(p_id text, p_key text, p_page int, p_start int, p_quote text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', p_id, 'source_path', jsonb_build_array('extraction','evidence_v1','section_signals', p_key),
    'rule', 'evidence_v1.section_signal.' || p_key || '@1', 'transform', 'section_signal', 'layer', 'evidence_v1.page_text',
    'page', p_page, 'start', p_start, 'end', p_start + length(p_quote), 'quote', p_quote,
    'capture_start', 0, 'capture_end', length(p_quote)) $$;
CREATE FUNCTION pg_temp.absent(p_id text, p_key text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', p_id, 'source_path', jsonb_build_array('extraction','evidence_v1','section_signals', p_key),
    'rule', 'evidence_v1.section_signal.' || p_key || '.absent@1', 'transform', 'section_signal_absent',
    'layer', 'evidence_v1.page_text') $$;
CREATE FUNCTION pg_temp.cand(p_key text, p_value boolean, p_ref text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('source_path', jsonb_build_array('extraction','evidence_v1','section_signals', p_key),
    'evidence_ref', p_ref, 'fact', jsonb_build_object('field_key', p_key, 'field_type', 'boolean',
      'field_value_text', NULL, 'field_value_number', NULL, 'field_value_date', NULL, 'field_value_boolean', p_value,
      'source', 'evidence_v1', 'confidence', 0.85, 'data', NULL, 'created_by', NULL)) $$;
CREATE FUNCTION pg_temp.run(p_key text, p_payload jsonb, p_cands jsonb) RETURNS record LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record;
BEGIN
  INSERT INTO ids(k, id) VALUES (p_key, v_doc);
  INSERT INTO public.documents(id, organization_id, name, storage_path) VALUES (v_doc, pg_temp.id('org'), p_key, 'ss/' || p_key);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), v_doc, repeat('c', 64), 'v1', 'application/pdf', 1, 'documents', 'ss/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.id('org'), 'insert', p_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('c', 64), 'v1', 'ss:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.id('org'), v_doc, v_p.publication_id,
    'ss:promote:' || p_key, p_cands);
  RETURN v_g;
END $$;
CREATE FUNCTION pg_temp.verdicts(p_generation uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_object_agg(c.fact->>'field_key', jsonb_build_array(c.evidence_verdict, c.withholding_reason)), '{}')
  FROM public.source_output_generation_candidates c WHERE c.generation_id = p_generation $$;
CREATE FUNCTION pg_temp.signals(p_tm boolean, p_fema boolean, p_permit boolean) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('time_and_materials_present', p_tm, 'fema_reference_present', p_fema,
    'permit_or_tdec_reference_present', p_permit,
    -- P-D diagnostics: present in the blob, never A2 candidates.
    'rate_section_present', false, 'rate_section_label', 'Rates', 'rate_section_pages', '[2]'::jsonb,
    'rate_items_detected', 3, 'rate_units_detected', '["CY"]'::jsonb, 'unit_price_structure_present', true,
    'insurance_requirements_present', true, 'federal_clause_signals', '["far"]'::jsonb) $$;
CREATE FUNCTION pg_temp.good_claims() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array(pg_temp.span('fema', 'fema_reference_present', 1, 37, 'FEMA'),
    pg_temp.absent('no-tm', 'time_and_materials_present'), pg_temp.absent('no-permit', 'permit_or_tdec_reference_present')) $$;
CREATE FUNCTION pg_temp.good_cands() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array(pg_temp.cand('time_and_materials_present', false, 'no-tm'),
    pg_temp.cand('fema_reference_present', true, 'fema'), pg_temp.cand('permit_or_tdec_reference_present', false, 'no-permit')) $$;
CREATE FUNCTION pg_temp.full_cov() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array(pg_temp.cov(1, 'native_complete', '["image_content_present"]'), pg_temp.cov(2, 'native_complete')) $$;

SELECT set_config('request.jwt.claim.role', 'service_role', false);
DO $$
DECLARE v_g record; v_got jsonb; v_case record; v_texts text[] := ARRAY[pg_temp.p1(), pg_temp.p2()];
  v_native text[] := ARRAY['pdf_text', 'pdf_text'];
BEGIN
  IF substr(pg_temp.p1(), 38, 4) <> 'FEMA' THEN RAISE EXCEPTION 'fixture offsets wrong'; END IF;

  -- SS1/SS2: a located FEMA keyword proves true; complete native coverage with
  -- no keyword proves both negatives; the diagnostics are not candidates, so
  -- the generation completes.
  v_g := pg_temp.run('good', pg_temp.payload(v_texts, v_native, pg_temp.full_cov(), pg_temp.signals(false, true, false),
    pg_temp.good_claims()), pg_temp.good_cands());
  v_got := pg_temp.verdicts(v_g.generation_id);
  IF v_g.generation_status IS DISTINCT FROM 'complete'
     OR v_got <> '{"time_and_materials_present": ["verified", null], "fema_reference_present": ["verified", null],
       "permit_or_tdec_reference_present": ["verified", null]}'::jsonb THEN
    RAISE EXCEPTION 'SS1 proven signals: % %', v_g.generation_status, v_got;
  END IF;
  RAISE NOTICE 'SS1_TRUE_SIGNAL_PROVEN_BY_LOCATED_KEYWORD=PASS';
  RAISE NOTICE 'SS2_FALSE_SIGNAL_PROVEN_ONLY_WITH_COMPLETE_COVERAGE=PASS';
  IF (SELECT count(*) FROM extraction_authority_private.a2_expected_paths(pg_temp.payload(v_texts, v_native, pg_temp.full_cov(),
       pg_temp.signals(false, true, false), '[]'))) <> 3 THEN
    RAISE EXCEPTION 'SS3 diagnostics entered the inventory';
  END IF;
  RAISE NOTICE 'SS3_RATE_AND_UNCONSUMED_SIGNALS_ARE_DIAGNOSTIC=PASS';

  -- SS4: incomplete coverage never proves a negative; withheld precisely.
  FOR v_case IN SELECT * FROM (VALUES
    ('ocr-page', pg_temp.payload(v_texts, ARRAY['pdf_text', 'ocr'], pg_temp.full_cov(), pg_temp.signals(false, true, false), pg_temp.good_claims())),
    ('mixed-ocr', pg_temp.payload(v_texts, v_native, jsonb_build_array(pg_temp.cov(1, 'native_complete'), pg_temp.cov(2, 'mixed_ocr_required')),
       pg_temp.signals(false, true, false), pg_temp.good_claims())),
    ('large-image', pg_temp.payload(v_texts, v_native, jsonb_build_array(pg_temp.cov(1, 'native_complete'),
       pg_temp.cov(2, 'native_complete', '["large_image_coverage"]')), pg_temp.signals(false, true, false), pg_temp.good_claims())),
    ('missing-page', pg_temp.payload(v_texts, v_native, pg_temp.full_cov(), pg_temp.signals(false, true, false), pg_temp.good_claims(), 3)),
    ('no-coverage', pg_temp.payload(v_texts, v_native, '[]'::jsonb, pg_temp.signals(false, true, false), pg_temp.good_claims())),
    ('blank-page', pg_temp.payload(ARRAY[pg_temp.p1(), '   '], v_native, pg_temp.full_cov(), pg_temp.signals(false, true, false), pg_temp.good_claims()))
  ) AS t(k, payload) LOOP
    v_g := pg_temp.run('cov-' || v_case.k, v_case.payload, pg_temp.good_cands());
    v_got := pg_temp.verdicts(v_g.generation_id);
    IF v_got->'time_and_materials_present' <> '["pending", "claim_negative_coverage_incomplete"]'
       OR v_got->'permit_or_tdec_reference_present' <> '["pending", "claim_negative_coverage_incomplete"]'
       OR v_got->'fema_reference_present' <> '["verified", null]' OR v_g.generation_status = 'complete' THEN
      RAISE EXCEPTION 'SS4 % coverage: % %', v_case.k, v_g.generation_status, v_got;
    END IF;
  END LOOP;
  RAISE NOTICE 'SS4_INCOMPLETE_COVERAGE_NEVER_PROVES_A_NEGATIVE=PASS';

  -- SS5: a keyword inside a longer word contradicts a negative ("permitted").
  v_g := pg_temp.run('contradicted', pg_temp.payload(ARRAY[pg_temp.p1(), 'Work is permitted on site.'], v_native,
    pg_temp.full_cov(), pg_temp.signals(false, true, false), pg_temp.good_claims()), pg_temp.good_cands());
  v_got := pg_temp.verdicts(v_g.generation_id);
  IF v_got->'permit_or_tdec_reference_present' <> '["pending", "claim_negative_contradicted"]'
     OR v_got->'time_and_materials_present' <> '["verified", null]' THEN
    RAISE EXCEPTION 'SS5 contradicted negative: %', v_got;
  END IF;
  RAISE NOTICE 'SS5_KEYWORD_OCCURRENCE_CONTRADICTS_A_NEGATIVE=PASS';

  -- SS6: forged or mismatched claims are invalid, never proven.
  FOR v_case IN SELECT * FROM (VALUES
    -- quote is not a FEMA keyword
    ('not-keyword', jsonb_build_array(pg_temp.span('fema', 'fema_reference_present', 1, 0, 'Federal'),
       pg_temp.absent('no-tm', 'time_and_materials_present'), pg_temp.absent('no-permit', 'permit_or_tdec_reference_present')),
     pg_temp.signals(false, true, false)),
    -- 'EMA' inside 'FEMA': not a whole word, and not a keyword
    ('inside-word', jsonb_build_array(pg_temp.span('fema', 'fema_reference_present', 1, 38, 'EMA'),
       pg_temp.absent('no-tm', 'time_and_materials_present'), pg_temp.absent('no-permit', 'permit_or_tdec_reference_present')),
     pg_temp.signals(false, true, false)),
    -- quote not at its offsets
    ('offset', jsonb_build_array(pg_temp.span('fema', 'fema_reference_present', 1, 36, 'FEMA'),
       pg_temp.absent('no-tm', 'time_and_materials_present'), pg_temp.absent('no-permit', 'permit_or_tdec_reference_present')),
     pg_temp.signals(false, true, false)),
    -- an absence claim offered for a TRUE stored signal
    ('absent-for-true', jsonb_build_array(pg_temp.absent('fema', 'fema_reference_present'),
       pg_temp.absent('no-tm', 'time_and_materials_present'), pg_temp.absent('no-permit', 'permit_or_tdec_reference_present')),
     pg_temp.signals(false, true, false))
  ) AS t(k, claims, signals) LOOP
    v_g := pg_temp.run('forged-' || v_case.k, pg_temp.payload(v_texts, v_native, pg_temp.full_cov(), v_case.signals, v_case.claims),
      pg_temp.good_cands());
    v_got := pg_temp.verdicts(v_g.generation_id);
    IF v_got->'fema_reference_present' <> '["unsupported", "claim_span_invalid"]' OR v_g.generation_status = 'complete' THEN
      RAISE EXCEPTION 'SS6 % accepted: % %', v_case.k, v_g.generation_status, v_got;
    END IF;
  END LOOP;
  -- A located FEMA span offered for a FALSE stored signal.
  v_g := pg_temp.run('true-span-for-false', pg_temp.payload(v_texts, v_native, pg_temp.full_cov(), pg_temp.signals(false, false, false),
    pg_temp.good_claims()), jsonb_build_array(pg_temp.cand('time_and_materials_present', false, 'no-tm'),
    pg_temp.cand('fema_reference_present', false, 'fema'), pg_temp.cand('permit_or_tdec_reference_present', false, 'no-permit')));
  IF pg_temp.verdicts(v_g.generation_id)->'fema_reference_present' <> '["unsupported", "claim_span_invalid"]' THEN
    RAISE EXCEPTION 'SS6 positive span proved a false signal';
  END IF;
  RAISE NOTICE 'SS6_FORGED_SIGNAL_CLAIMS_REFUSED=PASS';

  -- SS7: the producer's unlocated-span withholding is explained, never proven.
  v_g := pg_temp.run('unlocated', jsonb_set(pg_temp.payload(v_texts, v_native, pg_temp.full_cov(), pg_temp.signals(true, true, false),
      pg_temp.good_claims()), '{extraction,evidence_v1,claim_withholdings}', jsonb_build_array(jsonb_build_object(
      'source_path', '["extraction","evidence_v1","section_signals","time_and_materials_present"]'::jsonb,
      'reason', 'claim_signal_span_unlocated'))),
    jsonb_build_array(pg_temp.cand('time_and_materials_present', true, NULL), pg_temp.cand('fema_reference_present', true, 'fema'),
      pg_temp.cand('permit_or_tdec_reference_present', false, 'no-permit')));
  IF pg_temp.verdicts(v_g.generation_id)->'time_and_materials_present' <> '["pending", "claim_signal_span_unlocated"]' THEN
    RAISE EXCEPTION 'SS7 unlocated withholding: %', pg_temp.verdicts(v_g.generation_id);
  END IF;
  RAISE NOTICE 'SS7_UNLOCATED_TRUE_SIGNAL_WITHHELD_PRECISELY=PASS';
END $$;
ROLLBACK;
