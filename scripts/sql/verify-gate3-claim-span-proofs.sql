-- Gate 3 checkpoint 1: located-span claim proofs, through the real A1
-- publication and A2 promotion. Self-contained; authoritative mode is
-- disposable and rolls back with everything else.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode
  SET mode = 'authoritative', reason = 'disposable claim-span proof test';
CREATE TEMP TABLE ids (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO ids(k) VALUES ('org'),('artifact');
INSERT INTO public.organizations(id, name) SELECT id, 'claim span org' FROM ids WHERE k = 'org';
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM ids WHERE k = p $$;
CREATE TEMP TABLE docs (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
GRANT SELECT ON ids, docs TO service_role;

-- Page 2 holds the proven text. Offsets: 'not to exceed $5,000,000.00' starts at 4.
CREATE FUNCTION pg_temp.page2() RETURNS text LANGUAGE sql IMMUTABLE AS $$
-- [20261117230000] the positive NTE fixture binds its amount to the agreement's compensation
-- (NTE semantic role); quote and offsets are unchanged.
  SELECT 'The not to exceed $5,000,000.00 compensation under this Agreement.' $$;
CREATE FUNCTION pg_temp.span(p_quote text, p_start int, p_end int, p_cs int, p_ce int, p_page int,
  p_transform text, p_path jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', 'span-1', 'source_path', p_path, 'rule', 'evidence_v1.nte_amount@1',
    'transform', p_transform, 'layer', 'evidence_v1.page_text', 'page', p_page, 'start', p_start, 'end', p_end,
    'quote', p_quote, 'capture_start', p_cs, 'capture_end', p_ce) $$;
CREATE FUNCTION pg_temp.payload(p_span jsonb, p_value jsonb, p_origin text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('extraction', jsonb_build_object('evidence_v1', jsonb_build_object(
    'parser_version', 'evidence_v1',
    'page_text', jsonb_build_array(
      jsonb_build_object('page_number', 1, 'text', 'AGREEMENT', 'source_method', 'pdf_text'),
      jsonb_build_object('page_number', 2, 'text', pg_temp.page2(), 'source_method', 'pdf_text',
        'physical_page_mapping_origin', p_origin)),
    'structured_fields', jsonb_build_object('nte_amount', p_value),
    'section_signals', '{}'::jsonb,
    'claim_spans', jsonb_build_array(p_span)))) $$;
CREATE FUNCTION pg_temp.cand(p_value numeric, p_ref text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array(jsonb_build_object(
    'source_path', jsonb_build_array('extraction','evidence_v1','structured_fields','nte_amount'),
    'evidence_ref', p_ref,
    'fact', jsonb_build_object('field_key','nte_amount','field_type','number','field_value_text',NULL,
      'field_value_number',p_value,'field_value_date',NULL,'field_value_boolean',NULL,
      'source','evidence_v1','confidence',0.85,'data',NULL,'created_by',NULL))) $$;
-- Publish one document with the payload through verified A1, then promote.
CREATE FUNCTION pg_temp.run(p_key text, p_payload jsonb, p_cands jsonb) RETURNS record LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record;
BEGIN
  INSERT INTO docs(k, id) VALUES (p_key, v_doc);
  INSERT INTO public.documents(id, organization_id, name, storage_path) VALUES (v_doc, pg_temp.id('org'), p_key, 'cs/' || p_key);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id('org'), v_doc, repeat('a', 64), 'v1', 'application/pdf', 1, 'documents', 'cs/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.id('org'), 'insert', p_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('a', 64), 'v1', 'cs:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.id('org'), v_doc, v_p.publication_id,
    'cs:promote:' || p_key, p_cands);
  RETURN v_g;
END $$;

SELECT set_config('request.jwt.claim.role', 'service_role', false);
DO $$
DECLARE
  v_path jsonb := '["extraction","evidence_v1","structured_fields","nte_amount"]';
  v_quote text := 'not to exceed $5,000,000.00';
  v_good jsonb;
  v_g record;
  v_case record;
  v_reason text;
BEGIN
  IF substr(pg_temp.page2(), 5, length(v_quote)) <> v_quote THEN RAISE EXCEPTION 'fixture offsets wrong'; END IF;
  v_good := pg_temp.span(v_quote, 4, 4 + length(v_quote), 15, 27, 2, 'decimal', v_path);

  -- A valid located proof verifies and the generation completes and serves.
  v_g := pg_temp.run('good', pg_temp.payload(v_good, '5000000', NULL), pg_temp.cand(5000000, 'span-1'));
  IF v_g.generation_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'CS1 valid proof did not complete: %', v_g; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.document_extractions e JOIN docs d ON d.id = e.document_id AND d.k = 'good'
       WHERE e.field_key = 'nte_amount' AND e.field_value_number = 5000000 AND e.status = 'active'
         AND e.source = 'evidence_v1' AND e.source_generation_id = v_g.generation_id)
     OR (SELECT count(*) FROM public.read_a2_current_document_facts(pg_temp.id('org'), (SELECT id FROM docs WHERE k = 'good'))
          WHERE publication_status = 'complete' AND field_key = 'nte_amount') <> 1 THEN
    RAISE EXCEPTION 'CS1 verified evidence_v1 fact not served';
  END IF;
  RAISE NOTICE 'CS1_LOCATED_SPAN_PROOF_COMPLETES_AND_SERVES=PASS';

  -- Every forgery or mismatch is withheld (claim_span_invalid) and nothing completes.
  FOR v_case IN SELECT * FROM (VALUES
    ('quote',   pg_temp.payload(pg_temp.span(v_quote || 'x', 4, 4 + length(v_quote), 15, 27, 2, 'decimal', v_path), '5000000', NULL), 5000000::numeric),
    ('offset',  pg_temp.payload(pg_temp.span(v_quote, 3, 3 + length(v_quote), 15, 27, 2, 'decimal', v_path), '5000000', NULL), 5000000::numeric),
    ('page',    pg_temp.payload(pg_temp.span(v_quote, 4, 4 + length(v_quote), 15, 27, 1, 'decimal', v_path), '5000000', NULL), 5000000::numeric),
    ('bounds',  pg_temp.payload(pg_temp.span(v_quote, 4, 400, 15, 27, 2, 'decimal', v_path), '5000000', NULL), 5000000::numeric),
    ('path',    pg_temp.payload(pg_temp.span(v_quote, 4, 4 + length(v_quote), 15, 27, 2, 'decimal',
                  '["extraction","evidence_v1","structured_fields","other"]'), '5000000', NULL), 5000000::numeric),
    ('unlocated', pg_temp.payload(v_good, '5000000', 'synthetic_unlocated'), 5000000::numeric),
    ('value',   pg_temp.payload(v_good, '5000001', NULL), 5000001::numeric),
    ('snapshot', pg_temp.payload(v_good, '6000000', NULL), 5000000::numeric),
    ('capture', pg_temp.payload(pg_temp.span(v_quote, 4, 4 + length(v_quote), 0, 3, 2, 'decimal', v_path), '5000000', NULL), 5000000::numeric),
    ('transform', pg_temp.payload(pg_temp.span(v_quote, 4, 4 + length(v_quote), 15, 27, 2, 'iso_date', v_path), '5000000', NULL), 5000000::numeric)
  ) AS t(k, payload, value) LOOP
    BEGIN
      v_g := pg_temp.run('bad-' || v_case.k, v_case.payload, pg_temp.cand(v_case.value, 'span-1'));
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'CS2 % raised instead of withholding: % %', v_case.k, SQLSTATE, SQLERRM;
    END;
    SELECT c.withholding_reason INTO v_reason FROM public.source_output_generation_candidates c
      WHERE c.generation_id = v_g.generation_id;
    IF v_g.generation_status = 'complete' OR v_reason IS DISTINCT FROM 'claim_span_invalid'
       OR EXISTS (SELECT 1 FROM public.document_extractions e JOIN docs d ON d.id = e.document_id
         WHERE d.k = 'bad-' || v_case.k AND e.field_key IS NOT NULL AND e.status = 'active') THEN
      RAISE EXCEPTION 'CS2 % accepted: % %', v_case.k, v_g.generation_status, v_reason;
    END IF;
  END LOOP;
  RAISE NOTICE 'CS2_FORGED_OR_MISMATCHED_PROOFS_WITHHELD=PASS';

  -- No reference: pending, never verified.
  v_g := pg_temp.run('noref', pg_temp.payload(v_good, '5000000', NULL), pg_temp.cand(5000000, NULL));
  IF v_g.generation_status = 'complete' THEN RAISE EXCEPTION 'CS3 unreferenced candidate completed'; END IF;
  RAISE NOTICE 'CS3_UNREFERENCED_CANDIDATE_NOT_VERIFIED=PASS';
END $$;

-- The claim-binding trigger independently refuses a forged 'verified' row.
RESET ROLE;
DO $$
DECLARE v_gen uuid; v_refused boolean := false;
BEGIN
  SELECT g.id INTO v_gen FROM public.source_output_generations g JOIN docs d ON d.id = g.document_id
    WHERE d.k = 'bad-quote' AND g.owner = 'normalization';
  BEGIN
    INSERT INTO public.source_output_generation_candidates(generation_id, candidate_ordinal, candidate_id,
      source_path, fact, evidence_ref, evidence_verdict, withholding_reason)
    SELECT v_gen, 99, repeat('f', 64), c.source_path, c.fact, c.evidence_ref, 'verified', NULL
      FROM public.source_output_generation_candidates c WHERE c.generation_id = v_gen;
  EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000' AND SQLERRM = 'A2 verified claim span does not prove the candidate';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'CS4 trigger accepted a forged verified claim span'; END IF;
  RAISE NOTICE 'CS4_TRIGGER_REFUSES_FORGED_VERIFIED_SPAN=PASS';
END $$;

-- Shadow mode: the same proof shows as a verified shadow diagnostic; no authority.
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'shadow', reason = 'disposable';
INSERT INTO public.documents(id, organization_id, name, storage_path)
  SELECT id, pg_temp.id('org'), 'shadow', 'cs/shadow' FROM ids WHERE k = 'artifact';
SET ROLE service_role;
DO $$
DECLARE v_r record; v_path jsonb := '["extraction","evidence_v1","structured_fields","nte_amount"]';
BEGIN
  SELECT * INTO v_r FROM public.publish_shadow_blob_extraction(pg_temp.id('org'), pg_temp.id('artifact'), 'cs-shadow',
    pg_temp.payload(pg_temp.span('not to exceed $5,000,000.00', 4, 31, 15, 27, 2, 'decimal', v_path), '5000000', NULL),
    NULL, false, '[]', pg_temp.cand(5000000, 'span-1'));
  IF v_r.shadow_status <> 'complete' THEN RAISE EXCEPTION 'CS5 shadow diagnostics: %', row_to_json(v_r); END IF;
  RAISE NOTICE 'CS5_SHADOW_DIAGNOSTICS_RECORD_VERIFIED_SPAN=PASS';
END $$;
RESET ROLE;

-- Contract-date proofs (executed_date / any_date transforms), authoritative.
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable';
-- Same caller shape as CS1 (owner session, service_role claim) so the fixture helper can write.
DO $$
DECLARE
  v_text text := 'executed this 28th day of August, 2025. This contract expires on December 31, 2026.';
  -- [20261117190000] The quotes carry their role labels (D1): a bare date no
  -- longer proves which contract date it is.
  v_exec_q text := 'executed this 28th day of August, 2025';
  v_exp_q text := 'expires on December 31, 2026';
  v_payload jsonb;
  v_cands jsonb;
  v_g record;
  v_bad jsonb;
BEGIN
  v_payload := jsonb_build_object('extraction', jsonb_build_object('evidence_v1', jsonb_build_object(
    'parser_version', 'evidence_v1',
    'page_text', jsonb_build_array(jsonb_build_object('page_number', 1, 'text', v_text, 'source_method', 'pdf_text')),
    'structured_fields', jsonb_build_object('executed_date', '2025-08-28', 'expiration_date', '2026-12-31'),
    'section_signals', '{}'::jsonb,
    'claim_spans', jsonb_build_array(
      jsonb_build_object('id', 'span-exec', 'source_path', '["extraction","evidence_v1","structured_fields","executed_date"]'::jsonb,
        'rule', 'evidence_v1.executed_date@1', 'transform', 'executed_date', 'layer', 'evidence_v1.page_text', 'page', 1,
        'start', strpos(v_text, v_exec_q) - 1, 'end', strpos(v_text, v_exec_q) - 1 + length(v_exec_q), 'quote', v_exec_q,
        'capture_start', length('executed this '), 'capture_end', length(v_exec_q)),
      jsonb_build_object('id', 'span-exp', 'source_path', '["extraction","evidence_v1","structured_fields","expiration_date"]'::jsonb,
        'rule', 'evidence_v1.expiration_date@1', 'transform', 'any_date', 'layer', 'evidence_v1.page_text', 'page', 1,
        'start', strpos(v_text, v_exp_q) - 1, 'end', strpos(v_text, v_exp_q) - 1 + length(v_exp_q), 'quote', v_exp_q,
        'capture_start', length('expires on '), 'capture_end', length(v_exp_q))))));
  v_cands := jsonb_build_array(
    jsonb_build_object('source_path', '["extraction","evidence_v1","structured_fields","executed_date"]'::jsonb, 'evidence_ref', 'span-exec',
      'fact', jsonb_build_object('field_key','executed_date','field_type','date','field_value_text',NULL,'field_value_number',NULL,
        'field_value_date','2025-08-28','field_value_boolean',NULL,'source','evidence_v1','confidence',0.85,'data',NULL,'created_by',NULL)),
    jsonb_build_object('source_path', '["extraction","evidence_v1","structured_fields","expiration_date"]'::jsonb, 'evidence_ref', 'span-exp',
      'fact', jsonb_build_object('field_key','expiration_date','field_type','date','field_value_text',NULL,'field_value_number',NULL,
        'field_value_date','2026-12-31','field_value_boolean',NULL,'source','evidence_v1','confidence',0.85,'data',NULL,'created_by',NULL)));
  v_g := pg_temp.run('dates', v_payload, v_cands);
  IF v_g.generation_status IS DISTINCT FROM 'complete'
     OR (SELECT count(*) FROM public.document_extractions e JOIN docs d ON d.id = e.document_id AND d.k = 'dates'
          WHERE e.status = 'active' AND e.field_type = 'date' AND e.source_generation_id = v_g.generation_id) <> 2 THEN
    RAISE EXCEPTION 'CS6 date proofs did not complete: %', row_to_json(v_g);
  END IF;
  -- A converted date that differs from the candidate is withheld.
  v_bad := jsonb_set(v_cands, '{1,fact,field_value_date}', '"2026-12-30"');
  v_g := pg_temp.run('dates-bad', jsonb_set(v_payload, '{extraction,evidence_v1,structured_fields,expiration_date}', '"2026-12-30"'), v_bad);
  IF v_g.generation_status = 'complete' THEN RAISE EXCEPTION 'CS6 mismatched date verified'; END IF;
  RAISE NOTICE 'CS6_CONTRACT_DATE_PROOFS_COMPLETE_MISMATCH_WITHHELD=PASS';
END $$;

-- SQL date mirrors equal the parser's conversions (table shared with
-- lib/extraction/claimEvidence/dateClaimSpans.test.ts DATE_PARITY).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('28th day of August, 2025', '2025-08-28', '2025-08-28'),
    (E'1st  day of\nMarch 2024', '2024-03-01', '2024-03-01'),
    ('August 28, 2025', NULL, '2025-08-28'),
    ('december 31 2026', NULL, '2026-12-31'),
    ('8/28/25', NULL, '2025-08-28'),
    ('08-28-2025', NULL, '2025-08-28'),
    ('the date of May 5, 2025', NULL, '2025-05-05'),
    ('13/01/2025', NULL, NULL),
    ('32nd day of May, 2025', NULL, NULL),
    ('May 5, 1899', NULL, NULL)) t(input, ordinal, anydate) LOOP
    IF extraction_authority_private.a2_ordinal_date_iso(r.input) IS DISTINCT FROM r.ordinal
       OR extraction_authority_private.a2_any_date_iso(r.input) IS DISTINCT FROM r.anydate THEN
      RAISE EXCEPTION 'CS7 parity % -> % / %', r.input,
        extraction_authority_private.a2_ordinal_date_iso(r.input), extraction_authority_private.a2_any_date_iso(r.input);
    END IF;
  END LOOP;
  RAISE NOTICE 'CS7_SQL_DATE_MIRRORS_MATCH_PARSER=PASS';
END $$;
-- Party-name proofs (party_name transform), authoritative.
DO $$
DECLARE
  v_text text := 'made by and between Maury County and Acme   Debris LLC ("Contractor").';
  -- [20261117190000] The quote includes the defined term that binds the role (D1).
  v_q text := 'Acme   Debris LLC ("Contractor")';
  v_payload jsonb;
  v_g record;
BEGIN
  v_payload := jsonb_build_object('extraction', jsonb_build_object('evidence_v1', jsonb_build_object(
    'parser_version', 'evidence_v1',
    'page_text', jsonb_build_array(jsonb_build_object('page_number', 1, 'text', v_text, 'source_method', 'pdf_text')),
    'structured_fields', jsonb_build_object('contractor_name', 'Acme Debris LLC'),
    'section_signals', '{}'::jsonb,
    'claim_spans', jsonb_build_array(jsonb_build_object('id', 'span-party',
      'source_path', '["extraction","evidence_v1","structured_fields","contractor_name"]'::jsonb,
      'rule', 'evidence_v1.contractor_name@1', 'transform', 'party_name', 'layer', 'evidence_v1.page_text', 'page', 1,
      'start', strpos(v_text, v_q) - 1, 'end', strpos(v_text, v_q) - 1 + length(v_q), 'quote', v_q,
      'capture_start', 0, 'capture_end', length('Acme   Debris LLC'))))));
  v_g := pg_temp.run('party', v_payload, jsonb_build_array(jsonb_build_object(
    'source_path', '["extraction","evidence_v1","structured_fields","contractor_name"]'::jsonb, 'evidence_ref', 'span-party',
    'fact', jsonb_build_object('field_key','contractor_name','field_type','text','field_value_text','Acme Debris LLC',
      'field_value_number',NULL,'field_value_date',NULL,'field_value_boolean',NULL,'source','evidence_v1',
      'confidence',0.85,'data',NULL,'created_by',NULL))));
  IF v_g.generation_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'CS8 party proof: %', row_to_json(v_g); END IF;
  v_g := pg_temp.run('party-bad', jsonb_set(v_payload, '{extraction,evidence_v1,structured_fields,contractor_name}', '"Acme Debris"'),
    jsonb_build_array(jsonb_build_object(
    'source_path', '["extraction","evidence_v1","structured_fields","contractor_name"]'::jsonb, 'evidence_ref', 'span-party',
    'fact', jsonb_build_object('field_key','contractor_name','field_type','text','field_value_text','Acme Debris',
      'field_value_number',NULL,'field_value_date',NULL,'field_value_boolean',NULL,'source','evidence_v1',
      'confidence',0.85,'data',NULL,'created_by',NULL))));
  IF v_g.generation_status = 'complete' THEN RAISE EXCEPTION 'CS8 truncated name verified'; END IF;
  RAISE NOTICE 'CS8_PARTY_NAME_PROOF_COMPLETES_MISMATCH_WITHHELD=PASS';
END $$;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('  Acme   Debris LLC ', 'Acme Debris LLC'),
    ('the County of Maury', 'County of Maury'),
    ('"The Hauler Co"', 'Hauler Co'),
    ('Board of the County', 'Board of  County'),
    ('Contract No. 12', NULL),
    ('ab', NULL),
    ('Notary Public', NULL),
    ('No. 4471', NULL)) t(input, expected) LOOP
    IF extraction_authority_private.a2_party_name(r.input) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'CS9 parity % -> %', r.input, extraction_authority_private.a2_party_name(r.input);
    END IF;
  END LOOP;
  RAISE NOTICE 'CS9_SQL_PARTY_NAME_MIRROR_MATCHES_PARSER=PASS';
END $$;
-- Typed-field proofs: a typed candidate whose reference names a claim span.
DO $$
DECLARE
  -- [20261117190000] An explicit "Contract Date:" label (D1); the positional
  -- rule's bare date is withheld (verify-gate3-contract-fact-semantics.sql).
  v_text text := 'SERVICES CONTRACT. Contract Date: August 28, 2025 and effective September 1, 2025.';
  v_q text := 'Contract Date: August 28, 2025';
  v_payload jsonb;
  v_g record;
  v_reason text;
  v_cand jsonb;
BEGIN
  v_payload := jsonb_build_object(
    'fields', jsonb_build_object('typed_fields', jsonb_build_object('schema_type', 'contract', 'contract_date', 'August 28, 2025')),
    'extraction', jsonb_build_object('evidence_v1', jsonb_build_object(
      'parser_version', 'evidence_v1',
      'page_text', jsonb_build_array(jsonb_build_object('page_number', 1, 'text', v_text, 'source_method', 'pdf_text')),
      'structured_fields', '{}'::jsonb, 'section_signals', '{}'::jsonb,
      'claim_spans', jsonb_build_array(jsonb_build_object('id', 'span-typed',
        'source_path', '["fields","typed_fields","contract_date"]'::jsonb,
        'rule', 'typed.contract.date_ordinal_1@1', 'transform', 'verbatim', 'layer', 'evidence_v1.page_text', 'page', 1,
        'start', strpos(v_text, v_q) - 1, 'end', strpos(v_text, v_q) - 1 + length(v_q), 'quote', v_q,
        'capture_start', length('Contract Date: '), 'capture_end', length(v_q))))));
  v_cand := jsonb_build_object('source_path', '["fields","typed_fields","contract_date"]'::jsonb, 'evidence_ref', 'span-typed',
    'fact', jsonb_build_object('field_key','contract_date','field_type','text','field_value_text','August 28, 2025',
      'field_value_number',NULL,'field_value_date',NULL,'field_value_boolean',NULL,'source','heuristic_extraction',
      'confidence',0.7,'data',NULL,'created_by',NULL));
  v_g := pg_temp.run('typed', v_payload, jsonb_build_array(v_cand));
  IF v_g.generation_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'CS10 typed proof: %', row_to_json(v_g); END IF;
  v_g := pg_temp.run('typed-bad',
    jsonb_set(v_payload, '{fields,typed_fields,contract_date}', '"August 29, 2025"'),
    jsonb_build_array(jsonb_set(v_cand, '{fact,field_value_text}', '"August 29, 2025"')));
  SELECT c.withholding_reason INTO v_reason FROM public.source_output_generation_candidates c WHERE c.generation_id = v_g.generation_id;
  IF v_g.generation_status = 'complete' OR v_reason IS DISTINCT FROM 'claim_span_invalid' THEN
    RAISE EXCEPTION 'CS10 mismatched typed value: % %', v_g.generation_status, v_reason;
  END IF;
  RAISE NOTICE 'CS10_TYPED_FIELD_CLAIM_SPAN_COMPLETES_MISMATCH_WITHHELD=PASS';
END $$;
-- Typed contract fixtures shared by CS11 and CS12.
CREATE FUNCTION pg_temp.typed_payload(p_typed jsonb, p_text text, p_spans jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object(
    'fields', jsonb_build_object('typed_fields', jsonb_build_object('schema_type', 'contract') || p_typed),
    'extraction', jsonb_build_object('evidence_v1', jsonb_build_object(
      'parser_version', 'evidence_v1',
      'page_text', jsonb_build_array(jsonb_build_object('page_number', 1, 'text', p_text, 'source_method', 'pdf_text')),
      'structured_fields', '{}'::jsonb, 'section_signals', '{}'::jsonb, 'claim_spans', p_spans))) $$;
CREATE FUNCTION pg_temp.typed_cand(p_key text, p_value text, p_ref text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('source_path', jsonb_build_array('fields','typed_fields',p_key), 'evidence_ref', p_ref,
    'fact', jsonb_build_object('field_key',p_key,'field_type','text','field_value_text',p_value,
      'field_value_number',NULL,'field_value_date',NULL,'field_value_boolean',NULL,'source','heuristic_extraction',
      'confidence',0.7,'data',NULL,'created_by',NULL)) $$;
CREATE FUNCTION pg_temp.located(p_text text, p_quote text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('page', 1, 'start', strpos(p_text, p_quote) - 1, 'end', strpos(p_text, p_quote) - 1 + length(p_quote),
    'quote', p_quote, 'capture_start', 0, 'capture_end', length(p_quote)) $$;
-- CS11: vendor_name through the extractor's cleaning (contract_party_name).
DO $$
DECLARE
  v_text text := 'entered into by and between the County and Acme Debris Removal, LLC (hereinafter "Contractor").';
  v_capture text := 'Acme Debris Removal, LLC ';
  v_span jsonb;
  v_g record;
  v_reason text;
BEGIN
  -- [20261117190000] The quote runs through the defined term that binds the
  -- contractor role (D1); the capture is unchanged.
  v_span := jsonb_build_object('id', 'span-vendor', 'source_path', '["fields","typed_fields","vendor_name"]'::jsonb,
    'rule', 'typed.contract.vendor_name.pattern_1@1', 'transform', 'contract_party_name', 'layer', 'evidence_v1.page_text')
    || pg_temp.located(v_text, v_capture || '(hereinafter "Contractor")')
    || jsonb_build_object('capture_end', length(v_capture));
  v_g := pg_temp.run('vendor', pg_temp.typed_payload('{"vendor_name":"Acme Debris Removal, LLC"}', v_text, jsonb_build_array(v_span)),
    jsonb_build_array(pg_temp.typed_cand('vendor_name', 'Acme Debris Removal, LLC', 'span-vendor')));
  IF v_g.generation_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'CS11 vendor proof: %', row_to_json(v_g); END IF;
  -- A value the cleaning does not produce from the located capture is withheld.
  v_g := pg_temp.run('vendor-bad', pg_temp.typed_payload('{"vendor_name":"Acme Debris Removal"}', v_text, jsonb_build_array(v_span)),
    jsonb_build_array(pg_temp.typed_cand('vendor_name', 'Acme Debris Removal', 'span-vendor')));
  SELECT c.withholding_reason INTO v_reason FROM public.source_output_generation_candidates c WHERE c.generation_id = v_g.generation_id;
  IF v_g.generation_status = 'complete' OR v_reason IS DISTINCT FROM 'claim_span_invalid' THEN
    RAISE EXCEPTION 'CS11 mismatched vendor: % %', v_g.generation_status, v_reason;
  END IF;
  -- A forged quote (not the stored page text) is withheld.
  v_g := pg_temp.run('vendor-forged', pg_temp.typed_payload('{"vendor_name":"Acme Debris Removal, LLC"}', v_text,
      jsonb_build_array(jsonb_set(v_span, '{start}', '0'))),
    jsonb_build_array(pg_temp.typed_cand('vendor_name', 'Acme Debris Removal, LLC', 'span-vendor')));
  IF v_g.generation_status = 'complete' THEN RAISE EXCEPTION 'CS11 forged vendor quote completed'; END IF;
  RAISE NOTICE 'CS11_VENDOR_NAME_PROOF_COMPLETES_MISMATCH_WITHHELD=PASS';
END $$;
-- CS12: a joined list (hauling_rates) located element by element.
DO $$
DECLARE
  v_text text := 'Hauling rate: $12.50 per cubic yard. Transport rate $9 per mile.';
  v_list jsonb;
  v_ok jsonb;
  v_g record;
  v_reason text;
  v_case record;
BEGIN
  v_list := jsonb_build_object('id', 'span-list', 'source_path', '["fields","typed_fields","hauling_rates"]'::jsonb,
    'rule', 'typed.contract.hauling_rates@1', 'transform', 'verbatim_list', 'layer', 'evidence_v1.page_text',
    'elements', jsonb_build_array(pg_temp.located(v_text, 'Hauling rate: $12.50'), pg_temp.located(v_text, 'Transport rate $9')));
  v_ok := '{"hauling_rates":["Hauling rate: $12.50","Transport rate $9"]}';
  v_g := pg_temp.run('list', pg_temp.typed_payload(v_ok, v_text, jsonb_build_array(v_list)),
    jsonb_build_array(pg_temp.typed_cand('hauling_rates', 'Hauling rate: $12.50, Transport rate $9', 'span-list')));
  IF v_g.generation_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'CS12 list proof: %', row_to_json(v_g); END IF;
  FOR v_case IN SELECT * FROM (VALUES
    ('reordered', '{"hauling_rates":["Transport rate $9","Hauling rate: $12.50"]}'::jsonb, 'Transport rate $9, Hauling rate: $12.50', v_list),
    ('short', '{"hauling_rates":["Hauling rate: $12.50"]}'::jsonb, 'Hauling rate: $12.50', v_list),
    ('tampered', v_ok, 'Hauling rate: $12.50, Transport rate $90', v_list),
    ('forged-element', v_ok, 'Hauling rate: $12.50, Transport rate $9',
      jsonb_set(v_list, '{elements,1,quote}', '"Transport rate $9 "'))) t(k, typed, value, span) LOOP
    v_g := pg_temp.run('list-' || v_case.k, pg_temp.typed_payload(v_case.typed, v_text, jsonb_build_array(v_case.span)),
      jsonb_build_array(pg_temp.typed_cand('hauling_rates', v_case.value, 'span-list')));
    SELECT c.withholding_reason INTO v_reason FROM public.source_output_generation_candidates c WHERE c.generation_id = v_g.generation_id;
    IF v_g.generation_status = 'complete' OR v_reason IS DISTINCT FROM 'claim_span_invalid' THEN
      RAISE EXCEPTION 'CS12 % list: % %', v_case.k, v_g.generation_status, v_reason;
    END IF;
  END LOOP;
  RAISE NOTICE 'CS12_JOINED_LIST_PROOF_COMPLETES_ALTERED_LISTS_WITHHELD=PASS';
END $$;
-- CS13: the SQL vendor cleaning mirrors cleanContractPartyName (same vector
-- table as typedFieldClaimSpans.test.ts).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('Acme Debris Removal, LLC (hereinafter "Contractor")', 'Acme Debris Removal, LLC'),
    ('  Phillips Heavy Inc | THIS CONTRACT is made', 'Phillips Heavy Inc'),
    ('"-Ceres Environmental Services, Inc.,', 'Ceres Environmental Services, Inc.'),
    ('Crowder Gulf Joint Venture on this 5th day', 'Crowder Gulf Joint Venture'),
    ('AB', NULL),
    ('DRC Emergency Services, LLC.', 'DRC Emergency Services, LLC.'),
    ('Looks Great Services of MS, Inc. hereinafter called', 'Looks Great Services of MS, Inc.'),
    ('Custom Tree Care THIS contract', 'Custom Tree Care'),
    ('Thereinafter Holdings LLC', NULL),
    ('Monster Tree Co.; ', 'Monster Tree Co.')) t(input, expected) LOOP
    IF extraction_authority_private.a2_contract_party_name(r.input) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'CS13 parity % -> %', r.input, extraction_authority_private.a2_contract_party_name(r.input);
    END IF;
  END LOOP;
  RAISE NOTICE 'CS13_SQL_CONTRACT_PARTY_NAME_MIRROR_MATCHES_EXTRACTOR=PASS';
END $$;
ROLLBACK;
