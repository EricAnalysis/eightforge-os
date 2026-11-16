-- Focused Gate 3 A2 P-1/P-2/P-3 regression on a disposable, fully migrated DB.
-- Self-contained; everything is rolled back. Never run against production.
\set ON_ERROR_STOP 1
BEGIN;
-- Disposable test only: exercise the authoritative path under its explicit mode.
UPDATE extraction_authority_private.canonical_authority_mode
  SET mode = 'authoritative', reason = 'disposable authoritative-path test';
CREATE SCHEMA gate3_p13;
GRANT USAGE ON SCHEMA gate3_p13 TO service_role;
CREATE TABLE gate3_p13.ids (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
GRANT SELECT ON gate3_p13.ids TO service_role;
INSERT INTO gate3_p13.ids(k) SELECT unnest(ARRAY['org','other_org','other_doc','other_artifact'])
  UNION ALL SELECT x || '_' || n FROM unnest(ARRAY['doc','artifact']) x,
    unnest(ARRAY['same','conflict','family','form','range','date','badDate','retry']) n;
CREATE FUNCTION gate3_p13.id(p_key text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM gate3_p13.ids WHERE k = p_key $$;
GRANT EXECUTE ON FUNCTION gate3_p13.id(text) TO service_role;
INSERT INTO public.organizations(id,name) VALUES
  (gate3_p13.id('org'),'Gate 3 P-1..P-3'),(gate3_p13.id('other_org'),'Gate 3 P-1..P-3 other');
INSERT INTO public.documents(id,organization_id,name,storage_path)
  SELECT gate3_p13.id('doc_'||n),gate3_p13.id('org'),n,'p13/'||n
  FROM unnest(ARRAY['same','conflict','family','form','range','date','badDate','retry']) n
  UNION ALL SELECT gate3_p13.id('other_doc'),gate3_p13.id('other_org'),'other','p13/other';
INSERT INTO public.extraction_source_artifacts(id,organization_id,source_document_id,source_sha256,
    storage_object_version,media_type_sniffed,byte_length,storage_bucket,storage_path)
  SELECT gate3_p13.id('artifact_'||n),gate3_p13.id('org'),gate3_p13.id('doc_'||n),
    encode(sha256(convert_to(n,'UTF8')),'hex'),'v1','application/pdf',1,'documents','p13/'||n
  FROM unnest(ARRAY['same','conflict','family','form','range','date','badDate','retry']) n
  UNION ALL SELECT gate3_p13.id('other_artifact'),gate3_p13.id('other_org'),gate3_p13.id('other_doc'),
    repeat('c',64),'v1','application/pdf',1,'documents','p13/other';

CREATE FUNCTION gate3_p13.form(p_id text,p_case text,p_label text,p_value text,p_foreign boolean DEFAULT false)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id',p_id,'kind','form_field',
    'source_document_id',(CASE WHEN p_foreign THEN gate3_p13.id('other_doc') ELSE gate3_p13.id('doc_'||p_case) END)::text,
    'source_artifact_id',(CASE WHEN p_foreign THEN gate3_p13.id('other_artifact') ELSE gate3_p13.id('artifact_'||p_case) END)::text,
    'weak',false,'value',p_value,'location',jsonb_build_object('page',1,'label',p_label)) $$;
-- Publishes one A1 snapshot for a case document; returns the publication.
CREATE FUNCTION gate3_p13.publish(p_case text,p_typed jsonb,p_structured jsonb,p_evidence jsonb)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_res record; v_pub record; v_payload jsonb;
BEGIN
  v_payload := jsonb_build_object('fields',jsonb_build_object('typed_fields',p_typed),
    'extraction',jsonb_build_object('evidence_v1',jsonb_build_object('structured_fields',p_structured),
      'content_layers_v1',jsonb_build_object('pdf',jsonb_build_object('evidence',p_evidence))));
  SELECT * INTO v_res FROM public.reserve_blob_extraction_publication(
    gate3_p13.id('doc_'||p_case),gate3_p13.id('org'),'insert',v_payload,NULL,NULL);
  SELECT * INTO v_pub FROM public.publish_verified_blob_extraction_reservation(
    v_res.reservation_id,v_res.authority_version,ARRAY[v_res.candidate_id],v_res.candidate_id,
    gate3_p13.id('artifact_'||p_case),encode(sha256(convert_to(p_case,'UTF8')),'hex'),'v1',
    'p13-'||p_case,'extraction_processing');
  RETURN v_pub.publication_id;
END $$;
-- A candidate exactly as the TypeScript adapter serializes it.
CREATE FUNCTION gate3_p13.c(p_path jsonb,p_type text,p_value text,p_ref text)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('source_path',p_path,'evidence_ref',p_ref,'fact',jsonb_build_object(
    'field_key',p_path->>(jsonb_array_length(p_path)-1),'field_type',p_type,
    'field_value_text',CASE WHEN p_type='text' THEN p_value END,
    'field_value_number',CASE WHEN p_type='number' THEN p_value::numeric END,
    'field_value_date',CASE WHEN p_type='date' THEN p_value END,
    'field_value_boolean',CASE WHEN p_type='boolean' THEN p_value::boolean END,
    'source',CASE WHEN p_path->>0='extraction' THEN 'evidence_v1' ELSE 'heuristic_extraction' END,
    'confidence',CASE WHEN p_path->>0='extraction' THEN 0.85 ELSE 0.7 END,
    'data',NULL,'created_by',NULL)) $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA gate3_p13 TO service_role;

SET ROLE service_role;
SELECT set_config('request.jwt.claim.role','service_role',false),
  set_config('request.jwt.claims','{"role":"service_role"}',false);

DO $$
DECLARE
  v_pub uuid; v_r record; v_r2 record; v_rows jsonb; v_refused boolean; v_state text; v_n integer;
  t_a jsonb := '["fields","typed_fields","a"]'; s_a jsonb := '["extraction","evidence_v1","structured_fields","a"]';
BEGIN
  -- 1. Identical duplicate observations: both kept, both withheld, nothing served.
  v_pub := gate3_p13.publish('same','{"a":"C-1"}','{"a":"C-1"}',
    jsonb_build_array(gate3_p13.form('ev-a','same','A','C-1')));
  SELECT * INTO v_r FROM public.promote_evidence_qualified_normalization(gate3_p13.id('org'),
    gate3_p13.id('doc_same'),v_pub,'p13-same',
    jsonb_build_array(gate3_p13.c(t_a,'text','C-1','ev-a'),gate3_p13.c(s_a,'text','C-1',NULL)));
  IF v_r.generation_status <> 'pending_evidence_review'
     OR (SELECT count(*) FROM public.source_output_generation_candidates WHERE generation_id=v_r.generation_id
         AND evidence_verdict='unsupported' AND withholding_reason='duplicate_field_key_unresolved') <> 2
     OR (SELECT evidence_ref FROM public.source_output_generation_candidates WHERE generation_id=v_r.generation_id
         AND source_path=t_a) IS DISTINCT FROM 'ev-a' THEN
    RAISE EXCEPTION 'P1 identical duplicate: %', row_to_json(v_r);
  END IF;
  RAISE NOTICE 'P1_IDENTICAL_DUPLICATE_RETAINED_WITHHELD=PASS';

  -- 3. The duplicate-key outcome is a durable generation the reader reports.
  SELECT max(publication_status),count(fact_id) INTO v_state,v_n
    FROM public.read_a2_current_document_facts(gate3_p13.id('org'),gate3_p13.id('doc_same'));
  IF v_state <> 'pending_evidence_review' OR v_n <> 0 THEN
    RAISE EXCEPTION 'P1 duplicate not recorded: % %',v_state,v_n;
  END IF;
  RAISE NOTICE 'P1_DUPLICATE_RECORDED_READER_NONSERVING=PASS';

  -- 9a. Exact replay returns the same generation; a changed replay is refused.
  SELECT * INTO v_r2 FROM public.promote_evidence_qualified_normalization(gate3_p13.id('org'),
    gate3_p13.id('doc_same'),v_pub,'p13-same',
    jsonb_build_array(gate3_p13.c(t_a,'text','C-1','ev-a'),gate3_p13.c(s_a,'text','C-1',NULL)));
  IF v_r2.inserted OR v_r2.generation_id <> v_r.generation_id THEN
    RAISE EXCEPTION 'P1 exact replay not idempotent';
  END IF;
  v_refused := false;
  BEGIN
    PERFORM public.promote_evidence_qualified_normalization(gate3_p13.id('org'),
      gate3_p13.id('doc_same'),v_pub,'p13-same',jsonb_build_array(gate3_p13.c(t_a,'text','C-1','ev-a'),
        gate3_p13.c(s_a,'text','C-1','ev-a')));
  EXCEPTION WHEN unique_violation THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'P1 changed replay accepted'; END IF;
  RAISE NOTICE 'P1_EXACT_REPLAY_IDEMPOTENT_CHANGED_REPLAY_REFUSED=PASS';

  -- 9b. Explicit retry tied to the non-complete generation is still allowed and
  --     stays nonserving; an unlinked second attempt is refused.
  SELECT * INTO v_r2 FROM public.retry_evidence_qualified_normalization(gate3_p13.id('org'),
    gate3_p13.id('doc_same'),v_pub,v_r.generation_id,'p13-same-retry',
    jsonb_build_array(gate3_p13.c(t_a,'text','C-1','ev-a'),gate3_p13.c(s_a,'text','C-1',NULL)));
  IF NOT v_r2.inserted OR v_r2.generation_status <> 'pending_evidence_review' THEN
    RAISE EXCEPTION 'P1 explicit retry: %', row_to_json(v_r2);
  END IF;
  v_refused := false;
  BEGIN
    PERFORM public.promote_evidence_qualified_normalization(gate3_p13.id('org'),
      gate3_p13.id('doc_same'),v_pub,'p13-same-unlinked',
      jsonb_build_array(gate3_p13.c(t_a,'text','C-1','ev-a'),gate3_p13.c(s_a,'text','C-1',NULL)));
  EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000'; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'P1 unlinked attempt accepted'; END IF;
  RAISE NOTICE 'P1_EXPLICIT_RETRY_PRESERVED=PASS';

  -- 2. Conflicting duplicate observations: explicit conflict, nothing served.
  v_pub := gate3_p13.publish('conflict','{"a":"C-1"}','{"a":"C-2"}',
    jsonb_build_array(gate3_p13.form('ev-a','conflict','A','C-1')));
  SELECT * INTO v_r FROM public.promote_evidence_qualified_normalization(gate3_p13.id('org'),
    gate3_p13.id('doc_conflict'),v_pub,'p13-conflict',
    jsonb_build_array(gate3_p13.c(t_a,'text','C-1','ev-a'),gate3_p13.c(s_a,'text','C-2',NULL)));
  IF v_r.generation_status <> 'pending_evidence_review'
     OR (SELECT count(*) FROM public.source_output_generation_candidates WHERE generation_id=v_r.generation_id
         AND evidence_verdict='unsupported' AND withholding_reason='duplicate_field_key_conflict') <> 2 THEN
    RAISE EXCEPTION 'P1 conflict: %', row_to_json(v_r);
  END IF;
  RAISE NOTICE 'P1_CONFLICT_RETAINED_WITHHELD=PASS';

  -- 4 + 8. A form observation on a structured-field claim is withheld, not a
  --        generation failure; the partial generation serves nothing.
  v_pub := gate3_p13.publish('family','{"a":"C-1"}','{"c":"Acme"}',
    jsonb_build_array(gate3_p13.form('ev-a','family','A','C-1'),gate3_p13.form('ev-c','family','C','Acme')));
  SELECT * INTO v_r FROM public.promote_evidence_qualified_normalization(gate3_p13.id('org'),
    gate3_p13.id('doc_family'),v_pub,'p13-family',
    jsonb_build_array(gate3_p13.c(t_a,'text','C-1','ev-a'),
      gate3_p13.c('["extraction","evidence_v1","structured_fields","c"]','text','Acme','ev-c')));
  SELECT max(publication_status),count(fact_id) INTO v_state,v_n
    FROM public.read_a2_current_document_facts(gate3_p13.id('org'),gate3_p13.id('doc_family'));
  IF v_r.generation_status <> 'evidence_qualified_partial' OR v_state <> 'evidence_qualified_partial' OR v_n <> 0
     OR (SELECT withholding_reason FROM public.source_output_generation_candidates
         WHERE generation_id=v_r.generation_id AND candidate_ordinal=1) IS DISTINCT FROM 'evidence_family_unsupported'
     OR EXISTS (SELECT 1 FROM public.document_extractions WHERE document_id=gate3_p13.id('doc_family')
         AND status='active' AND field_key IS NOT NULL) THEN
    RAISE EXCEPTION 'P2 family: % / % %', row_to_json(v_r), v_state, v_n;
  END IF;
  RAISE NOTICE 'P2_FAMILY_EVIDENCE_WITHHELD_PARTIAL_NONSERVING=PASS';

  -- 5 + 10. Legitimate PDF form evidence completes; a cross-tenant reference
  --         and a cross-tenant call do not.
  v_pub := gate3_p13.publish('form','{"a":"C-1"}','{}',
    jsonb_build_array(gate3_p13.form('ev-a','form','A','C-1'),gate3_p13.form('ev-x','form','A','C-1',true)));
  SELECT * INTO v_r FROM public.promote_evidence_qualified_normalization(gate3_p13.id('org'),
    gate3_p13.id('doc_form'),v_pub,'p13-form-foreign',jsonb_build_array(gate3_p13.c(t_a,'text','C-1','ev-x')));
  IF v_r.generation_status = 'complete' THEN RAISE EXCEPTION 'P2 cross-tenant reference completed'; END IF;
  v_refused := false;
  BEGIN
    PERFORM public.promote_evidence_qualified_normalization(gate3_p13.id('other_org'),
      gate3_p13.id('doc_form'),v_pub,'p13-form-tenant',jsonb_build_array(gate3_p13.c(t_a,'text','C-1','ev-a')));
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'cross-tenant call accepted'; END IF;
  RAISE NOTICE 'P2_CROSS_TENANT_EVIDENCE_REFUSED=PASS';
  SELECT * INTO v_r FROM public.retry_evidence_qualified_normalization(gate3_p13.id('org'),
    gate3_p13.id('doc_form'),v_pub,v_r.generation_id,'p13-form',jsonb_build_array(gate3_p13.c(t_a,'text','C-1','ev-a')));
  IF v_r.generation_status <> 'complete' OR (SELECT count(*) FROM public.read_a2_current_document_facts(
      gate3_p13.id('org'),gate3_p13.id('doc_form')) WHERE field_value_text='C-1') <> 1 THEN
    RAISE EXCEPTION 'P2 legitimate form evidence: %', row_to_json(v_r);
  END IF;
  RAISE NOTICE 'P2_LEGITIMATE_FORM_EVIDENCE_COMPLETE=PASS';

  -- 6. Date-range text is text, preserved exactly. A date claim for it does not
  --    match the source value, so it is withheld and serves nothing.
  v_pub := gate3_p13.publish('range','{"period":"2024-01-15 to 2024-02-15"}','{}',
    jsonb_build_array(gate3_p13.form('ev-p','range','Period','2024-01-15 to 2024-02-15')));
  SELECT * INTO v_r FROM public.promote_evidence_qualified_normalization(gate3_p13.id('org'),
    gate3_p13.id('doc_range'),v_pub,'p13-range-date',
    jsonb_build_array(gate3_p13.c('["fields","typed_fields","period"]','date','2024-01-15','ev-p')));
  IF v_r.generation_status <> 'pending_evidence_review'
     OR (SELECT withholding_reason FROM public.source_output_generation_candidates
         WHERE generation_id=v_r.generation_id) IS DISTINCT FROM 'evidence_reference_invalid'
     OR EXISTS (SELECT 1 FROM public.document_extractions WHERE document_id=gate3_p13.id('doc_range')
         AND status='active' AND field_key IS NOT NULL) THEN
    RAISE EXCEPTION 'P3 range served as a date: %', row_to_json(v_r);
  END IF;
  SELECT * INTO v_r FROM public.retry_evidence_qualified_normalization(gate3_p13.id('org'),
    gate3_p13.id('doc_range'),v_pub,v_r.generation_id,'p13-range',
    jsonb_build_array(gate3_p13.c('["fields","typed_fields","period"]','text','2024-01-15 to 2024-02-15','ev-p')));
  IF v_r.generation_status <> 'complete' OR (SELECT field_value_text FROM public.read_a2_current_document_facts(
      gate3_p13.id('org'),gate3_p13.id('doc_range'))) IS DISTINCT FROM '2024-01-15 to 2024-02-15' THEN
    RAISE EXCEPTION 'P3 range text: %', row_to_json(v_r);
  END IF;
  RAISE NOTICE 'P3_DATE_RANGE_TEXT_PRESERVED=PASS';

  -- 7. A real ISO date verifies as a date and must not be claimed as text.
  v_pub := gate3_p13.publish('date','{"start_date":"2024-01-15"}','{}',
    jsonb_build_array(gate3_p13.form('ev-d','date','Start Date','2024-01-15')));
  v_refused := false;
  BEGIN
    PERFORM public.promote_evidence_qualified_normalization(gate3_p13.id('org'),gate3_p13.id('doc_date'),
      v_pub,'p13-date-text',jsonb_build_array(gate3_p13.c('["fields","typed_fields","start_date"]','text','2024-01-15','ev-d')));
  EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000'; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'P3 real date accepted as text'; END IF;
  SELECT * INTO v_r FROM public.promote_evidence_qualified_normalization(gate3_p13.id('org'),
    gate3_p13.id('doc_date'),v_pub,'p13-date',
    jsonb_build_array(gate3_p13.c('["fields","typed_fields","start_date"]','date','2024-01-15','ev-d')));
  IF v_r.generation_status <> 'complete' OR (SELECT field_value_date FROM public.read_a2_current_document_facts(
      gate3_p13.id('org'),gate3_p13.id('doc_date'))) IS DISTINCT FROM DATE '2024-01-15' THEN
    RAISE EXCEPTION 'P3 legitimate date: %', row_to_json(v_r);
  END IF;
  RAISE NOTICE 'P3_LEGITIMATE_DATE_COMPLETE=PASS';

  -- 7b. An impossible calendar date is text (normalizer parity), never a date.
  v_pub := gate3_p13.publish('badDate','{"start_date":"2024-02-30"}','{}',
    jsonb_build_array(gate3_p13.form('ev-b','badDate','Start Date','2024-02-30')));
  v_refused := false;
  BEGIN
    PERFORM public.promote_evidence_qualified_normalization(gate3_p13.id('org'),gate3_p13.id('doc_badDate'),
      v_pub,'p13-bad-date',jsonb_build_array(gate3_p13.c('["fields","typed_fields","start_date"]','date','2024-02-30','ev-b')));
  EXCEPTION WHEN others THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'P3 impossible date accepted as a date'; END IF;
  SELECT * INTO v_r FROM public.promote_evidence_qualified_normalization(gate3_p13.id('org'),
    gate3_p13.id('doc_badDate'),v_pub,'p13-bad-text',
    jsonb_build_array(gate3_p13.c('["fields","typed_fields","start_date"]','text','2024-02-30','ev-b')));
  IF v_r.generation_status <> 'complete' THEN RAISE EXCEPTION 'P3 impossible date as text: %', row_to_json(v_r); END IF;
  RAISE NOTICE 'P3_IMPOSSIBLE_DATE_IS_TEXT=PASS';

  -- P-1 authority boundary: two verified rows for one key cannot coexist.
  v_refused := false;
  BEGIN
    INSERT INTO public.source_output_generation_candidates(generation_id,candidate_ordinal,candidate_id,
      source_path,fact,evidence_ref,evidence_verdict,withholding_reason)
    VALUES (v_r.generation_id,9,repeat('9',64),'["fields","typed_fields","x"]','{}','x','verified',NULL);
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'service_role wrote a candidate directly'; END IF;
  RAISE NOTICE 'P1_CANDIDATE_TABLE_NOT_DIRECTLY_WRITABLE=PASS';
END $$;

RESET ROLE;
-- Owner-level check of the verified-key index itself.
DO $$
DECLARE v_gen uuid; v_refused boolean := false;
BEGIN
  SELECT generation_id INTO v_gen FROM public.source_output_generation_candidates
    WHERE evidence_verdict='verified' LIMIT 1;
  BEGIN
    ALTER TABLE public.source_output_generation_candidates DISABLE TRIGGER a2_claim_binding;
    INSERT INTO public.source_output_generation_candidates(generation_id,candidate_ordinal,candidate_id,
      source_path,fact,evidence_ref,evidence_verdict,withholding_reason)
    SELECT generation_id,99,repeat('9',64),'["extraction","evidence_v1","structured_fields","dup"]',
      fact,evidence_ref,'verified',NULL FROM public.source_output_generation_candidates
      WHERE generation_id=v_gen AND evidence_verdict='verified' LIMIT 1;
  EXCEPTION WHEN unique_violation THEN v_refused := true; END;
  ALTER TABLE public.source_output_generation_candidates ENABLE TRIGGER a2_claim_binding;
  IF NOT v_refused THEN RAISE EXCEPTION 'second verified candidate for one key accepted'; END IF;
  RAISE NOTICE 'P1_ONE_VERIFIED_CANDIDATE_PER_KEY_ENFORCED=PASS';
END $$;
ROLLBACK;
