-- Gate 3 P-C governed scoped fact reader (migration 20261117140000), through
-- the real A1 publication and A2 normalization promotion. Self-contained;
-- authoritative mode is disposable and rolls back with everything else.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode
  SET mode = 'authoritative', reason = 'disposable P-C scoped reader test';
CREATE TEMP TABLE ids (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO ids(k) VALUES ('orgA'), ('orgB'), ('p1'), ('p2'), ('p3'), ('pEmpty');
INSERT INTO public.organizations(id, name) SELECT id, k FROM ids WHERE k IN ('orgA', 'orgB');
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM ids WHERE k = p $$;
INSERT INTO public.projects(id, organization_id, name) VALUES
  (pg_temp.id('p1'), pg_temp.id('orgA'), 'P-C project'), (pg_temp.id('p2'), pg_temp.id('orgA'), 'other project'),
  (pg_temp.id('p3'), pg_temp.id('orgB'), 'foreign project'), (pg_temp.id('pEmpty'), pg_temp.id('orgA'), 'empty project');

-- Page 2 holds the proven NTE: 'not to exceed $5,000,000.00' starts at offset 4.
CREATE FUNCTION pg_temp.page2() RETURNS text LANGUAGE sql IMMUTABLE AS $$
-- [20261117230000] the positive NTE fixture binds its amount to the agreement's compensation
-- (NTE semantic role); quote and offsets are unchanged.
  SELECT 'The not to exceed $5,000,000.00 compensation under this Agreement.' $$;
CREATE FUNCTION pg_temp.span() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id', 'span-1', 'source_path', '["extraction","evidence_v1","structured_fields","nte_amount"]'::jsonb,
    'rule', 'evidence_v1.nte_amount@1', 'transform', 'decimal', 'layer', 'evidence_v1.page_text', 'page', 2,
    'start', 4, 'end', 31, 'quote', 'not to exceed $5,000,000.00', 'capture_start', 15, 'capture_end', 27) $$;
-- p_fields: the structured fields (the A2 inventory) of the payload.
CREATE FUNCTION pg_temp.payload(p_fields jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('extraction', jsonb_build_object('evidence_v1', jsonb_build_object(
    'parser_version', 'evidence_v1',
    'page_text', jsonb_build_array(
      jsonb_build_object('page_number', 1, 'text', 'AGREEMENT', 'source_method', 'pdf_text'),
      jsonb_build_object('page_number', 2, 'text', pg_temp.page2(), 'source_method', 'pdf_text')),
    'structured_fields', p_fields, 'section_signals', '{}'::jsonb,
    'claim_spans', jsonb_build_array(pg_temp.span())))) $$;
CREATE FUNCTION pg_temp.nte(p_ref text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('source_path', '["extraction","evidence_v1","structured_fields","nte_amount"]'::jsonb,
    'evidence_ref', p_ref, 'fact', jsonb_build_object('field_key','nte_amount','field_type','number',
      'field_value_text',NULL,'field_value_number',5000000,'field_value_date',NULL,'field_value_boolean',NULL,
      'source','evidence_v1','confidence',0.85,'data',NULL,'created_by',NULL)) $$;
CREATE FUNCTION pg_temp.contract_number() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('source_path', '["extraction","evidence_v1","structured_fields","contract_number"]'::jsonb,
    'evidence_ref', NULL, 'fact', jsonb_build_object('field_key','contract_number','field_type','text',
      'field_value_text','C-77','field_value_number',NULL,'field_value_date',NULL,'field_value_boolean',NULL,
      'source','evidence_v1','confidence',0.85,'data',NULL,'created_by',NULL)) $$;
CREATE FUNCTION pg_temp.complete_payload() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT pg_temp.payload('{"nte_amount":5000000}') $$;
CREATE FUNCTION pg_temp.partial_payload() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT pg_temp.payload('{"nte_amount":5000000,"contract_number":"C-77"}') $$;
CREATE FUNCTION pg_temp.partial_cands() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array(pg_temp.nte('span-1'), pg_temp.contract_number()) $$;

-- Create a project document and publish the payload through verified A1.
CREATE FUNCTION pg_temp.publish(p_key text, p_org text, p_project text, p_sha text, p_payload jsonb)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record;
BEGIN
  INSERT INTO ids(k, id) VALUES (p_key, v_doc);
  INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, created_at)
    VALUES (v_doc, pg_temp.id(p_org), pg_temp.id(p_project), p_key, 'pc/' || p_key,
      clock_timestamp());
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id(p_org), v_doc, p_sha, 'v1', 'application/pdf', 1, 'documents', 'pc/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.id(p_org), 'insert', p_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, p_sha, 'v1', 'pc:' || p_key, 'ci');
  RETURN v_p.publication_id;
END $$;
-- Publish a second A1 version of an existing document (the prior A2 goes stale).
CREATE FUNCTION pg_temp.republish(p_key text, p_org text, p_sha text, p_payload jsonb) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_art uuid := gen_random_uuid(); v_r record; v_p record; v_version bigint; v_tag text;
BEGIN
  SELECT authority_version INTO v_version FROM public.document_extraction_authority WHERE document_id = pg_temp.id(p_key);
  v_tag := 'v' || (v_version + 1);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.id(p_org), pg_temp.id(p_key), p_sha, v_tag, 'application/pdf', 1, 'documents', 'pc/' || p_key || '/' || v_tag);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(pg_temp.id(p_key), pg_temp.id(p_org), 'insert', p_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, v_version,
    (SELECT array_agg(x.id ORDER BY x.created_at DESC NULLS FIRST, x.id DESC) FROM (
      SELECT e.id, e.created_at FROM public.document_extractions e
       WHERE e.document_id = pg_temp.id(p_key) AND e.field_key IS NULL
      UNION ALL SELECT v_r.candidate_id, v_r.candidate_created_at) x), v_r.candidate_id,
    v_art, p_sha, v_tag, 'pc:' || p_key || ':' || v_tag, 'ci');
  RETURN v_p.publication_id;
END $$;
CREATE FUNCTION pg_temp.promote(p_key text, p_org text, p_publication uuid, p_cands jsonb, p_request text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_g record;
BEGIN
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.id(p_org), pg_temp.id(p_key),
    p_publication, coalesce(p_request, 'pc:promote:' || p_key), p_cands);
  RETURN v_g.generation_id;
END $$;
CREATE FUNCTION pg_temp.run(p_key text, p_project text, p_sha text, p_payload jsonb, p_cands jsonb, p_org text DEFAULT 'orgA')
RETURNS uuid LANGUAGE plpgsql AS $$
BEGIN
  RETURN pg_temp.promote(p_key, p_org, pg_temp.publish(p_key, p_org, p_project, p_sha, p_payload), p_cands);
END $$;
CREATE FUNCTION pg_temp.sha(p int) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT lpad(to_hex(p), 64, '0') $$;

SELECT set_config('request.jwt.claim.role', 'service_role', false);

DO $$
DECLARE v_gen uuid; v_old uuid; v_new uuid; v_pub uuid; v_r record; v_n integer; v_m integer; v_k integer; v_s text;
BEGIN
  -- ---------------------------------------------------------------- fixtures
  v_gen := pg_temp.run('complete', 'p1', pg_temp.sha(1), pg_temp.complete_payload(), jsonb_build_array(pg_temp.nte('span-1')));
  v_gen := pg_temp.run('partial', 'p1', pg_temp.sha(2), pg_temp.partial_payload(), pg_temp.partial_cands());
  v_gen := pg_temp.run('unproven', 'p1', pg_temp.sha(3), pg_temp.complete_payload(), jsonb_build_array(pg_temp.nte(NULL)));
  v_gen := pg_temp.run('empty', 'p1', pg_temp.sha(4), pg_temp.payload('{}'), '[]'::jsonb);
  v_gen := pg_temp.run('dup', 'p1', pg_temp.sha(2), pg_temp.partial_payload(), pg_temp.partial_cands());
  v_pub := pg_temp.publish('failed', 'orgA', 'p1', pg_temp.sha(5), pg_temp.partial_payload());
  PERFORM public.record_failed_evidence_qualified_normalization(pg_temp.id('orgA'), pg_temp.id('failed'), v_pub,
    'pc:failed', pg_temp.partial_cands(), '22023', 'normalization candidate failed');
  v_gen := pg_temp.run('stale', 'p1', pg_temp.sha(6), pg_temp.partial_payload(), pg_temp.partial_cands());
  PERFORM pg_temp.republish('stale', 'orgA', pg_temp.sha(6), pg_temp.partial_payload());
  v_gen := pg_temp.run('deleted', 'p1', pg_temp.sha(7), pg_temp.complete_payload(), jsonb_build_array(pg_temp.nte('span-1')));
  UPDATE public.documents SET deleted_at = now() WHERE id = pg_temp.id('deleted');
  v_gen := pg_temp.run('other', 'p2', pg_temp.sha(8), pg_temp.complete_payload(), jsonb_build_array(pg_temp.nte('span-1')));
  v_gen := pg_temp.run('foreign', 'p3', pg_temp.sha(9), pg_temp.complete_payload(), jsonb_build_array(pg_temp.nte('span-1')), 'orgB');

  -- ---------------------------------------------------------- complete (base)
  SELECT count(*) FILTER (WHERE fact_scope = 'governing' AND field_key = 'nte_amount' AND fact_id IS NOT NULL
      AND field_value_number = 5000000),
    max(document_coverage) || '/' || max(inventory_state)
    INTO v_n, v_s FROM public.read_a2_scoped_document_facts(pg_temp.id('orgA'), pg_temp.id('complete'));
  IF v_n <> 1 OR v_s <> 'complete/complete' THEN RAISE EXCEPTION 'PC0 complete document: % %', v_n, v_s; END IF;
  RAISE NOTICE 'PC0_COMPLETE_GENERATION_SERVES_GOVERNING_FACTS=PASS';

  -- PC1: a verified fact of a partial generation is served, scoped, from the
  -- current generation; the complete-only reader still serves nothing.
  SELECT count(*) FILTER (WHERE fact_scope = 'verified_scoped' AND field_key = 'nte_amount'
      AND field_value_number = 5000000 AND evidence_verdict = 'verified' AND fact_id IS NULL AND candidate_id IS NOT NULL),
    count(*) FILTER (WHERE fact_scope IN ('governing', 'verified_scoped')),
    max(document_coverage) || '/' || max(inventory_state) || '/' || max(eligible_count) || '/' || max(candidate_count)
    INTO v_n, v_m, v_s FROM public.read_a2_scoped_document_facts(pg_temp.id('orgA'), pg_temp.id('partial'));
  IF v_n <> 1 OR v_m <> 1 OR v_s <> 'partial/incomplete/1/2' THEN RAISE EXCEPTION 'PC1 partial: % % %', v_n, v_m, v_s; END IF;
  SELECT max(publication_status), count(fact_id) INTO v_s, v_n
    FROM public.read_a2_current_document_facts(pg_temp.id('orgA'), pg_temp.id('partial'));
  IF v_s <> 'evidence_qualified_partial' OR v_n <> 0 THEN RAISE EXCEPTION 'PC1 complete-only reader changed: % %', v_s, v_n; END IF;
  RAISE NOTICE 'PC1_VERIFIED_FACT_IN_PARTIAL_GENERATION_SERVED_SCOPED=PASS';

  -- PC2: the withheld fact of the same generation: key, verdict, reason; never a value.
  SELECT * INTO v_r FROM public.read_a2_scoped_document_facts(pg_temp.id('orgA'), pg_temp.id('partial'))
    WHERE field_key = 'contract_number';
  IF v_r.fact_scope <> 'withheld' OR v_r.evidence_verdict = 'verified' OR v_r.withholding_reason IS NULL
     OR num_nonnulls(v_r.field_type, v_r.field_value_text, v_r.field_value_number, v_r.field_value_date,
       v_r.field_value_boolean, v_r.source, v_r.confidence, v_r.data, v_r.created_by, v_r.fact_id) <> 0 THEN
    RAISE EXCEPTION 'PC2 withheld fact leaked: %', row_to_json(v_r);
  END IF;
  RAISE NOTICE 'PC2_WITHHELD_FACT_LISTED_WITHOUT_VALUE=PASS reason=%', v_r.withholding_reason;

  -- PC3: an entirely unproven document serves nothing and is not covered.
  SELECT count(*) FILTER (WHERE fact_scope IN ('governing', 'verified_scoped')),
    count(*) FILTER (WHERE fact_scope = 'withheld'), max(document_coverage) || '/' || max(inventory_state)
    INTO v_n, v_m, v_s FROM public.read_a2_scoped_document_facts(pg_temp.id('orgA'), pg_temp.id('unproven'));
  IF v_n <> 0 OR v_m <> 1 OR v_s <> 'unproven/incomplete' THEN RAISE EXCEPTION 'PC3 unproven: % % %', v_n, v_m, v_s; END IF;
  RAISE NOTICE 'PC3_UNPROVEN_DOCUMENT_SERVES_NOTHING=PASS';

  -- PC5: an empty candidate inventory never establishes coverage.
  SELECT count(*) FILTER (WHERE field_key IS NOT NULL), max(publication_status) || '/' || max(document_coverage)
      || '/' || max(inventory_state)
    INTO v_n, v_s FROM public.read_a2_scoped_document_facts(pg_temp.id('orgA'), pg_temp.id('empty'));
  IF v_n <> 0 OR v_s <> 'pending_evidence_review/unproven/empty' THEN RAISE EXCEPTION 'PC5 empty inventory: % %', v_n, v_s; END IF;
  RAISE NOTICE 'PC5_EMPTY_INVENTORY_IS_NOT_COVERAGE=PASS';

  -- PC6: a stale publication (new A1, A2 not yet promoted) serves nothing.
  SELECT count(*) FILTER (WHERE field_key IS NOT NULL), max(publication_status) || '/' || max(document_coverage)
    INTO v_n, v_s FROM public.read_a2_scoped_document_facts(pg_temp.id('orgA'), pg_temp.id('stale'));
  IF v_n <> 0 OR v_s <> 'stale/nonserving' THEN RAISE EXCEPTION 'PC6 stale publication: % %', v_n, v_s; END IF;
  RAISE NOTICE 'PC6_STALE_PUBLICATION_SERVES_NOTHING=PASS';

  -- PC7: superseded generation. Promote on the new publication; only the new
  -- generation's candidates are read, never the superseded one's.
  SELECT g.id INTO v_old FROM public.source_output_generations g
    WHERE g.document_id = pg_temp.id('stale') AND g.owner = 'normalization' ORDER BY g.attempt_ordinal LIMIT 1;
  SELECT current_publication_id INTO v_pub FROM public.document_extraction_authority WHERE document_id = pg_temp.id('stale');
  v_new := pg_temp.promote('stale', 'orgA', v_pub, pg_temp.partial_cands(), 'pc:promote:stale:2');
  SELECT count(*) FILTER (WHERE generation_id = v_new), count(*) FILTER (WHERE generation_id IS DISTINCT FROM v_new),
    count(*) FILTER (WHERE fact_scope = 'verified_scoped')
    INTO v_n, v_m, v_k FROM public.read_a2_scoped_document_facts(pg_temp.id('orgA'), pg_temp.id('stale'));
  IF v_old = v_new OR v_n <> 3 OR v_m <> 0 OR v_k <> 1 THEN RAISE EXCEPTION 'PC7 superseded generation read: % % % %', v_old, v_new, v_n, v_m; END IF;
  RAISE NOTICE 'PC7_SUPERSEDED_GENERATION_NEVER_READ=PASS';
  -- Leave a stale document in the project for PC15.
  PERFORM pg_temp.republish('stale', 'orgA', pg_temp.sha(6), pg_temp.partial_payload());

  -- PC8: a failed generation serves nothing.
  SELECT count(*) FILTER (WHERE field_key IS NOT NULL), max(publication_status) || '/' || max(document_coverage)
    INTO v_n, v_s FROM public.read_a2_scoped_document_facts(pg_temp.id('orgA'), pg_temp.id('failed'));
  IF v_n <> 0 OR v_s <> 'failed/nonserving' THEN RAISE EXCEPTION 'PC8 failed generation: % %', v_n, v_s; END IF;
  RAISE NOTICE 'PC8_FAILED_GENERATION_SERVES_NOTHING=PASS';

  -- PC10: the duplicate source contributes nothing; the primary is unchanged.
  SELECT count(*) FILTER (WHERE fact_scope = 'duplicate_source' AND duplicate_of_document_id = pg_temp.id('partial')),
    count(*) FILTER (WHERE fact_scope IN ('governing', 'verified_scoped'))
    INTO v_n, v_m FROM public.read_a2_scoped_project_facts(pg_temp.id('orgA'), pg_temp.id('p1'))
    WHERE document_id = pg_temp.id('dup');
  IF v_n <> 1 OR v_m <> 0 THEN RAISE EXCEPTION 'PC10 duplicate contribution: % %', v_n, v_m; END IF;
  SELECT count(*) FILTER (WHERE fact_scope = 'verified_scoped' AND duplicate_of_document_id IS NULL)
    INTO v_n FROM public.read_a2_scoped_project_facts(pg_temp.id('orgA'), pg_temp.id('p1'))
    WHERE document_id = pg_temp.id('partial');
  IF v_n <> 1 THEN RAISE EXCEPTION 'PC10 primary contribution changed: %', v_n; END IF;
  RAISE NOTICE 'PC10_DUPLICATE_SOURCE_CONTRIBUTES_NOTHING=PASS';

  -- PC14: tenancy and project scope.
  IF (SELECT array_agg(DISTINCT project_status) FROM public.read_a2_scoped_project_facts(pg_temp.id('orgB'), pg_temp.id('p1')))
       <> ARRAY['not_found']
     OR (SELECT count(*) FROM public.read_a2_scoped_project_facts(pg_temp.id('orgB'), pg_temp.id('p1'))) <> 1
     OR (SELECT max(publication_status) || count(*) FILTER (WHERE field_key IS NOT NULL)
         FROM public.read_a2_scoped_document_facts(pg_temp.id('orgA'), pg_temp.id('foreign'))) <> 'not_found0'
     OR (SELECT max(publication_status) FROM public.read_a2_scoped_document_facts(pg_temp.id('orgA'), pg_temp.id('deleted')))
       <> 'not_found'
     OR EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts(pg_temp.id('orgA'), pg_temp.id('p1'))
       WHERE document_id IN (pg_temp.id('other'), pg_temp.id('foreign'), pg_temp.id('deleted'))) THEN
    RAISE EXCEPTION 'PC14 tenancy or project scope crossed';
  END IF;
  RAISE NOTICE 'PC14_CROSS_PROJECT_AND_CROSS_TENANT_REFUSED=PASS';

  -- PC15: project-level coverage, one row set per live project document.
  SELECT string_agg(k || '=' || cov, ',' ORDER BY k) INTO v_s FROM (
    SELECT i.k, max(r.document_coverage) || ':' || max(r.inventory_state) AS cov
    FROM public.read_a2_scoped_project_facts(pg_temp.id('orgA'), pg_temp.id('p1')) r
    JOIN ids i ON i.id = r.document_id GROUP BY i.k) x;
  IF v_s <> 'complete=complete:complete,dup=partial:incomplete,empty=unproven:empty,failed=nonserving:unknown,'
      || 'partial=partial:incomplete,stale=nonserving:unknown,unproven=unproven:incomplete' THEN
    RAISE EXCEPTION 'PC15 project coverage: %', v_s;
  END IF;
  IF (SELECT array_agg(DISTINCT project_status) FROM public.read_a2_scoped_project_facts(pg_temp.id('orgA'), pg_temp.id('pEmpty')))
       <> ARRAY['no_documents'] THEN
    RAISE EXCEPTION 'PC15 empty project not reported';
  END IF;
  RAISE NOTICE 'PC15_PROJECT_COVERAGE_REPORTED_PER_DOCUMENT=PASS %', v_s;
END $$;

-- PC16: party-name proofs must prove a name (migration 20261117150000). The
-- corpus values that located-only proofs verified are refused; real names pass.
DO $$
DECLARE v_bad text; v_good text;
BEGIN
  SELECT string_agg(v, ' | ') INTO v_good FROM unnest(ARRAY['Aftermath Disaster Recovery, Inc.',
    'AFTERMATH DISASTER RECOVERY, INC.', 'City of Springfield', 'Acme Debris Services LLC', 'Phillips & Jordan, Inc.',
    'Town of Goodlettsville', 'Mississippi Valley State University']) v
    WHERE NOT extraction_authority_private.a2_proper_party_name(v);
  SELECT string_agg(v, ' | ') INTO v_bad FROM unnest(ARRAY['crews', 'of Bentonville',
    'anticipates utilizing one haul-out trucks', 'anticipates utilizing one haul-out trucks to transport the material to final disp',
    'the City', 'and Contractor', 'X', '12', '', '   ']) v
    WHERE extraction_authority_private.a2_proper_party_name(v);
  IF v_good IS NOT NULL OR v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'PC16 proper-name form: refused % / accepted %', v_good, v_bad;
  END IF;
  RAISE NOTICE 'PC16_PARTY_NAME_PROOFS_REQUIRE_A_NAME=PASS';
END $$;

-- Non-service callers read nothing.
SELECT set_config('request.jwt.claim.role', 'authenticated', false);
DO $$
BEGIN
  IF (SELECT max(publication_status) FROM public.read_a2_scoped_document_facts(pg_temp.id('orgA'), pg_temp.id('complete')))
       <> 'not_found'
     OR (SELECT max(project_status) FROM public.read_a2_scoped_project_facts(pg_temp.id('orgA'), pg_temp.id('p1')))
       <> 'not_found' THEN
    RAISE EXCEPTION 'PC14 non-service caller read facts';
  END IF;
  RAISE NOTICE 'PC14_NON_SERVICE_CALLER_REFUSED=PASS';
END $$;
SELECT set_config('request.jwt.claim.role', 'service_role', false);

-- Shadow mode: every document is the explicit nonserving state 'shadow'.
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'shadow', reason = 'disposable P-C shadow check';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts(pg_temp.id('orgA'), pg_temp.id('p1'))
      WHERE publication_status <> 'shadow' OR document_coverage <> 'nonserving' OR field_key IS NOT NULL) THEN
    RAISE EXCEPTION 'PC-SHADOW shadow mode served facts';
  END IF;
  RAISE NOTICE 'PC_SHADOW_MODE_SERVES_NOTHING=PASS';
END $$;
ROLLBACK;
