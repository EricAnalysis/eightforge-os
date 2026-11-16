-- Focused Gate 3 FLAG-OFF shadow-isolation regression on a disposable, fully
-- migrated DB (mode is 'shadow', as the migration seeds it). Self-contained and
-- rolled back. Never run against production.
\set ON_ERROR_STOP 1
BEGIN;
CREATE SCHEMA gate3_shadow;
GRANT USAGE ON SCHEMA gate3_shadow TO service_role;
CREATE TABLE gate3_shadow.ids (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
GRANT SELECT ON gate3_shadow.ids TO service_role;
INSERT INTO gate3_shadow.ids(k) SELECT unnest(ARRAY['org','other_org','legacy','proc','job','sheet','fresh',
  'held','owned','other_doc','artifact_proc','artifact_job','artifact_other']);
CREATE FUNCTION gate3_shadow.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM gate3_shadow.ids WHERE k = p $$;
GRANT EXECUTE ON FUNCTION gate3_shadow.id(text) TO service_role;
INSERT INTO public.organizations(id,name) VALUES
  (gate3_shadow.id('org'),'Gate 3 shadow'),(gate3_shadow.id('other_org'),'Gate 3 shadow other');
INSERT INTO public.documents(id,organization_id,name,storage_path)
  SELECT gate3_shadow.id(k),gate3_shadow.id('org'),k,'shadow/'||k
  FROM unnest(ARRAY['legacy','proc','job','sheet','held','owned','fresh']) k
  UNION ALL SELECT gate3_shadow.id('other_doc'),gate3_shadow.id('other_org'),'other','shadow/other';
INSERT INTO public.extraction_source_artifacts(id,organization_id,source_document_id,source_sha256,
    storage_object_version,media_type_sniffed,byte_length,storage_bucket,storage_path) VALUES
  (gate3_shadow.id('artifact_proc'),gate3_shadow.id('org'),gate3_shadow.id('proc'),repeat('a',64),'v1','application/pdf',1,'documents','shadow/proc'),
  (gate3_shadow.id('artifact_job'),gate3_shadow.id('org'),gate3_shadow.id('job'),repeat('b',64),'v1','application/pdf',1,'documents','shadow/job'),
  (gate3_shadow.id('artifact_other'),gate3_shadow.id('other_org'),gate3_shadow.id('other_doc'),repeat('c',64),'v1','application/pdf',1,'documents','shadow/other');

-- Pre-existing production state, written the way the pre-Gate-3 writer did
-- (owner context with the sealing tokens): a blob plus two active facts on
-- every document, and one superseded historical fact.
DO $$
DECLARE d text; v_blob uuid;
BEGIN
  FOREACH d IN ARRAY ARRAY['legacy','proc','job','sheet','held','owned'] LOOP
    v_blob := gen_random_uuid();
    INSERT INTO extraction_authority_private.mutation_guards VALUES (txid_current(), gate3_shadow.id(d), v_blob, 'INSERT');
    INSERT INTO extraction_authority_private.fact_mutation_guards VALUES (txid_current(), gate3_shadow.id(d));
    INSERT INTO public.document_extractions(id,document_id,organization_id,data,created_at)
      VALUES (v_blob,gate3_shadow.id(d),gate3_shadow.id('org'),'{"fields":{"typed_fields":{"vendor_name":"Old Co"}}}',now() - interval '1 day');
    INSERT INTO public.document_extractions(document_id,organization_id,field_key,field_type,field_value_text,source,confidence,status) VALUES
      (gate3_shadow.id(d),gate3_shadow.id('org'),'vendor_name','text','Old Co','heuristic_extraction',0.7,'active'),
      (gate3_shadow.id(d),gate3_shadow.id('org'),'contract_number','text','OLD-1','heuristic_extraction',0.7,'active'),
      (gate3_shadow.id(d),gate3_shadow.id('org'),'vendor_name','text','Older Co','heuristic_extraction',0.7,'superseded');
    DELETE FROM extraction_authority_private.mutation_guards WHERE transaction_id = txid_current();
    DELETE FROM extraction_authority_private.fact_mutation_guards WHERE transaction_id = txid_current();
  END LOOP;
END $$;

-- What the existing readers see: active fact rows (loadExtractionRows and the
-- direct project/truth reads) and the newest blob (the "latest extraction" reads).
CREATE FUNCTION gate3_shadow.reader(p_doc uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'facts', (SELECT coalesce(jsonb_agg(jsonb_build_array(e.field_key, e.field_type,
        coalesce(e.field_value_text, e.field_value_number::text, e.field_value_date::text, e.field_value_boolean::text),
        e.source, e.confidence, e.source_generation_id) ORDER BY e.field_key, e.field_value_text), '[]'::jsonb)
      FROM public.document_extractions e WHERE e.document_id = p_doc AND e.status = 'active' AND e.field_key IS NOT NULL),
    'latest_blob', (SELECT e.id FROM public.document_extractions e WHERE e.document_id = p_doc
      AND e.field_key IS NULL ORDER BY e.created_at DESC LIMIT 1),
    'all_rows', (SELECT count(*) FROM public.document_extractions e WHERE e.document_id = p_doc))
$$;
CREATE FUNCTION gate3_shadow.form(p_doc uuid, p_artifact uuid, p_label text, p_value text) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id','ev-'||lower(p_label),'kind','form_field','source_document_id',p_doc::text,
    'source_artifact_id',p_artifact::text,'weak',false,'value',p_value,'location',jsonb_build_object('page',1,'label',p_label)) $$;
-- A candidate / fact exactly as the TypeScript adapter serializes it.
CREATE FUNCTION gate3_shadow.fact(p_key text, p_value text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('field_key',p_key,'field_type','text','field_value_text',p_value,
    'field_value_number',NULL,'field_value_date',NULL,'field_value_boolean',NULL,
    'source','heuristic_extraction','confidence',0.7,'data',NULL,'created_by',NULL) $$;
CREATE FUNCTION gate3_shadow.cand(p_key text, p_value text, p_ref text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('source_path',jsonb_build_array('fields','typed_fields',p_key),
    'evidence_ref',p_ref,'fact',gate3_shadow.fact(p_key,p_value)) $$;
CREATE TABLE gate3_shadow.before AS
  SELECT k, gate3_shadow.reader(gate3_shadow.id(k)) AS state FROM unnest(ARRAY['legacy','proc','job','sheet','held','owned']) k;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA gate3_shadow TO service_role;
GRANT SELECT ON gate3_shadow.before TO service_role;

SET ROLE service_role;
SELECT set_config('request.jwt.claim.role','service_role',false),
  set_config('request.jwt.claims','{"role":"service_role"}',false);

DO $$
DECLARE
  v_r record; v_r2 record; v_refused boolean; v_state text; v_n integer;
  v_payload jsonb; v_cands jsonb; v_legacy jsonb;
BEGIN
  -- 1. Existing active facts before shadow processing.
  IF (SELECT jsonb_array_length(state->'facts') FROM gate3_shadow.before WHERE k='proc') <> 2 THEN
    RAISE EXCEPTION 'fixture lacks existing active facts';
  END IF;
  RAISE NOTICE 'S1_EXISTING_ACTIVE_FACTS_PRESENT=PASS';
  IF public.read_canonical_authority_mode() IS DISTINCT FROM 'shadow' THEN
    RAISE EXCEPTION 'migration did not seed shadow mode';
  END IF;

  -- 2. Shadow A1/A2 computation for a processed document (processDocument shape).
  v_payload := jsonb_build_object('fields',jsonb_build_object('typed_fields',
      jsonb_build_object('vendor_name','New Co','contract_number','C-1')),
    'extraction',jsonb_build_object('content_layers_v1',jsonb_build_object('pdf',jsonb_build_object(
      'evidence',jsonb_build_array(gate3_shadow.form(gate3_shadow.id('proc'),gate3_shadow.id('artifact_proc'),'Contract Number','C-1'))))));
  v_cands := jsonb_build_array(gate3_shadow.cand('vendor_name','New Co',NULL),
    gate3_shadow.cand('contract_number','C-1','ev-contract number'));
  v_legacy := jsonb_build_array(gate3_shadow.fact('vendor_name','New Co'),gate3_shadow.fact('contract_number','C-1'));
  SELECT * INTO v_r FROM public.publish_shadow_blob_extraction(gate3_shadow.id('org'),gate3_shadow.id('proc'),
    'job-proc',v_payload,gate3_shadow.id('artifact_proc'),true,v_legacy,v_cands);
  IF v_r.replayed OR v_r.facts_replaced <> 2 OR v_r.shadow_generation_id IS NULL
     OR v_r.shadow_status <> 'evidence_qualified_partial' THEN
    RAISE EXCEPTION 'S2 shadow write: %', row_to_json(v_r);
  END IF;
  -- The processed document now shows exactly what the pre-Gate-3 writer
  -- produced: the new blob is latest, the old facts superseded, the new set active.
  IF gate3_shadow.reader(gate3_shadow.id('proc'))->'facts' IS DISTINCT FROM jsonb_build_array(
       jsonb_build_array('contract_number','text','C-1','heuristic_extraction',0.7,NULL),
       jsonb_build_array('vendor_name','text','New Co','heuristic_extraction',0.7,NULL))
     OR (gate3_shadow.reader(gate3_shadow.id('proc'))->>'latest_blob')::uuid IS DISTINCT FROM v_r.extraction_id THEN
    RAISE EXCEPTION 'S2 processed document differs from the existing writer: %', gate3_shadow.reader(gate3_shadow.id('proc'));
  END IF;
  RAISE NOTICE 'S2_SHADOW_WRITE_MATCHES_EXISTING_PRODUCTION_WRITER=PASS';

  -- 7. Candidate diagnostics retained, explicitly non-authoritative.
  IF (SELECT owner FROM public.source_output_generations WHERE id=v_r.shadow_generation_id) <> 'normalization_shadow'
     OR (SELECT publication_id FROM public.source_output_generations WHERE id=v_r.shadow_generation_id) IS NOT NULL
     OR (SELECT count(*) FROM public.source_output_generation_candidates WHERE generation_id=v_r.shadow_generation_id) <> 2
     OR (SELECT evidence_verdict FROM public.source_output_generation_candidates WHERE generation_id=v_r.shadow_generation_id
         AND source_path='["fields","typed_fields","contract_number"]') <> 'verified'
     OR (SELECT count(*) FROM public.document_extraction_shadow_writes WHERE generation_id=v_r.shadow_generation_id) <> 1 THEN
    RAISE EXCEPTION 'S7 diagnostics not retained';
  END IF;
  RAISE NOTICE 'S7_CANDIDATE_DIAGNOSTICS_RETAINED=PASS';

  -- 5 + 6. No A1 authority, no authoritative A2 generation, no A2-sourced fact.
  IF EXISTS (SELECT 1 FROM public.document_extraction_authority)
     OR EXISTS (SELECT 1 FROM public.document_extraction_publications)
     OR EXISTS (SELECT 1 FROM public.source_output_generations WHERE owner='normalization')
     OR EXISTS (SELECT 1 FROM public.document_extractions WHERE source_generation_id IS NOT NULL) THEN
    RAISE EXCEPTION 'S5/S6 authority moved in shadow mode';
  END IF;
  RAISE NOTICE 'S5_NO_A1_AUTHORITY_ADVANCE=PASS';
  RAISE NOTICE 'S6_NO_AUTHORITATIVE_A2_PROMOTION=PASS';

  -- The job route shape: blob only, facts untouched.
  SELECT * INTO v_r2 FROM public.publish_shadow_blob_extraction(gate3_shadow.id('org'),gate3_shadow.id('job'),
    'job-job','{"fields":{"typed_fields":{"vendor_name":"Job Co"}}}',gate3_shadow.id('artifact_job'),false,'[]',
    jsonb_build_array(gate3_shadow.cand('vendor_name','Job Co',NULL)));
  IF v_r2.facts_replaced <> 0 OR gate3_shadow.reader(gate3_shadow.id('job'))->'facts'
       IS DISTINCT FROM (SELECT state->'facts' FROM gate3_shadow.before WHERE k='job') THEN
    RAISE EXCEPTION 'S3 job-route shadow write changed facts';
  END IF;

  -- The spreadsheet transaction-data shape: facts only, no blob.
  SELECT public.replace_shadow_legacy_facts(gate3_shadow.id('org'),gate3_shadow.id('sheet'),
    jsonb_build_array(gate3_shadow.fact('vendor_name','Sheet Co'))) INTO v_n;
  IF v_n <> 1 OR (gate3_shadow.reader(gate3_shadow.id('sheet'))->>'latest_blob')
       IS DISTINCT FROM (SELECT state->>'latest_blob' FROM gate3_shadow.before WHERE k='sheet') THEN
    RAISE EXCEPTION 'S3 spreadsheet fact replacement: %', v_n;
  END IF;
  -- Empty normalizer output leaves facts exactly as they were (upsertMany).
  SELECT public.replace_shadow_legacy_facts(gate3_shadow.id('org'),gate3_shadow.id('sheet'),'[]') INTO v_n;
  IF v_n <> 0 OR jsonb_array_length(gate3_shadow.reader(gate3_shadow.id('sheet'))->'facts') <> 1 THEN
    RAISE EXCEPTION 'S3 empty normalizer output changed facts';
  END IF;

  -- The diagnostics update: data only.
  PERFORM public.update_shadow_blob_extraction(gate3_shadow.id('org'),gate3_shadow.id('proc'),
    v_r.extraction_id,'diag-1',v_payload || '{"diagnostics":true}');
  IF (SELECT data->>'diagnostics' FROM public.document_extractions WHERE id=v_r.extraction_id) <> 'true'
     OR jsonb_array_length(gate3_shadow.reader(gate3_shadow.id('proc'))->'facts') <> 2 THEN
    RAISE EXCEPTION 'S3 diagnostics update changed more than the blob';
  END IF;

  -- 3 + 4. Documents not processed: identical active facts and reader output.
  IF gate3_shadow.reader(gate3_shadow.id('legacy')) IS DISTINCT FROM (SELECT state FROM gate3_shadow.before WHERE k='legacy')
     OR gate3_shadow.reader(gate3_shadow.id('owned')) IS DISTINCT FROM (SELECT state FROM gate3_shadow.before WHERE k='owned') THEN
    RAISE EXCEPTION 'S3/S4 unrelated document changed';
  END IF;
  RAISE NOTICE 'S3_IDENTICAL_ACTIVE_FACTS_AFTERWARD=PASS';
  RAISE NOTICE 'S4_IDENTICAL_LEGACY_READER_RESULTS=PASS';

  -- A diagnostics failure (here an incomplete candidate inventory) is recorded
  -- as a failed shadow generation and never blocks the production write.
  SELECT * INTO v_r2 FROM public.publish_shadow_blob_extraction(gate3_shadow.id('org'),gate3_shadow.id('sheet'),
    'job-sheet-blob',v_payload,NULL,true,jsonb_build_array(gate3_shadow.fact('vendor_name','Sheet Blob Co')),'[]');
  IF v_r2.shadow_status <> 'failed' OR v_r2.facts_replaced <> 1
     OR (SELECT failure_code FROM public.source_output_generations WHERE id=v_r2.shadow_generation_id) <> '55000'
     OR (gate3_shadow.reader(gate3_shadow.id('sheet'))->>'latest_blob')::uuid IS DISTINCT FROM v_r2.extraction_id
     OR EXISTS (SELECT 1 FROM public.source_output_generation_candidates WHERE generation_id=v_r2.shadow_generation_id) THEN
    RAISE EXCEPTION 'S7 diagnostics failure blocked or leaked: %', row_to_json(v_r2);
  END IF;
  RAISE NOTICE 'S7_DIAGNOSTIC_FAILURE_RECORDED_WRITE_PRESERVED=PASS';

  -- 10. Shadow retry: the same request returns the first write, changes nothing.
  SELECT * INTO v_r2 FROM public.publish_shadow_blob_extraction(gate3_shadow.id('org'),gate3_shadow.id('proc'),
    'job-proc',v_payload,gate3_shadow.id('artifact_proc'),true,v_legacy,v_cands);
  IF NOT v_r2.replayed OR v_r2.extraction_id <> v_r.extraction_id
     OR (gate3_shadow.reader(gate3_shadow.id('proc'))->>'all_rows')::int <> 7
     OR EXISTS (SELECT 1 FROM public.document_extraction_authority) THEN
    RAISE EXCEPTION 'S10 shadow retry mutated state: % %', row_to_json(v_r2), gate3_shadow.reader(gate3_shadow.id('proc'));
  END IF;
  RAISE NOTICE 'S10_SHADOW_RETRY_DOES_NOT_MUTATE=PASS';

  -- 9. Tenant isolation.
  v_refused := false;
  BEGIN
    PERFORM public.publish_shadow_blob_extraction(gate3_shadow.id('other_org'),gate3_shadow.id('proc'),
      'x-tenant','{}',NULL,true,'[]','[]');
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'S9 cross-tenant write accepted'; END IF;
  v_refused := false;
  BEGIN
    PERFORM public.publish_shadow_blob_extraction(gate3_shadow.id('org'),gate3_shadow.id('proc'),
      'x-artifact','{}',gate3_shadow.id('artifact_other'),true,'[]','[]');
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'S9 foreign source artifact accepted'; END IF;
  v_refused := false;
  BEGIN
    PERFORM public.update_shadow_blob_extraction(gate3_shadow.id('org'),gate3_shadow.id('legacy'),
      v_r.extraction_id,'x-update','{}');
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'S9 update of another document''s blob accepted'; END IF;
  RAISE NOTICE 'S9_CROSS_TENANT_REFUSED=PASS';

  -- Authority paths refuse in shadow mode.
  v_refused := false;
  BEGIN
    -- A document with no blob yet, so only the mode requirement can refuse.
    PERFORM public.reserve_blob_extraction_publication(gate3_shadow.id('fresh'),gate3_shadow.id('org'),
      'insert','{"x":1}',NULL,NULL);
  EXCEPTION WHEN others THEN
    v_refused := SQLSTATE = '55000' AND SQLERRM LIKE 'canonical extraction authority is not active%';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'A1 reservation path open in shadow mode'; END IF;
  v_refused := false;
  BEGIN
    PERFORM public.promote_evidence_qualified_normalization(gate3_shadow.id('org'),gate3_shadow.id('legacy'),
      gen_random_uuid(),'shadow-promote','[]');
  EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000'; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'A2 promotion open in shadow mode'; END IF;
  IF EXISTS (SELECT 1 FROM public.document_extraction_authority) THEN
    RAISE EXCEPTION 'A1 authority row created in shadow mode';
  END IF;
  SELECT max(publication_status),count(fact_id) INTO v_state,v_n
    FROM public.read_a2_current_document_facts(gate3_shadow.id('org'),gate3_shadow.id('legacy'));
  IF v_state <> 'shadow' OR v_n <> 0 THEN RAISE EXCEPTION 'guarded reader served in shadow: % %',v_state,v_n; END IF;
  RAISE NOTICE 'S6_AUTHORITY_PATHS_REFUSED_AND_GUARDED_READER_NONSERVING=PASS';

  -- service_role cannot change the mode or write the ledger directly.
  v_refused := false;
  BEGIN UPDATE extraction_authority_private.canonical_authority_mode SET mode='authoritative';
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'service_role changed the authority mode'; END IF;
  v_refused := false;
  BEGIN INSERT INTO public.document_extraction_shadow_writes(organization_id,document_id,request_id,
      request_digest_sha256,operation,extraction_id,data,replace_facts,facts_replaced)
    VALUES (gate3_shadow.id('org'),gate3_shadow.id('proc'),'x',repeat('0',64),'insert',v_r.extraction_id,'{}',false,0);
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'service_role wrote the shadow ledger'; END IF;
  RAISE NOTICE 'S_MODE_AND_LEDGER_NOT_WRITABLE_BY_SERVICE_ROLE=PASS';
END $$;

-- 8. Processing Hold refuses an unadmitted shadow write.
RESET ROLE;
UPDATE public.document_processing_control SET held = true, held_since = now(), hold_version = hold_version + 1;
SET ROLE service_role;
DO $$
DECLARE v_refused boolean := false; v_detail text;
BEGIN
  BEGIN
    PERFORM public.publish_shadow_blob_extraction(gate3_shadow.id('org'),gate3_shadow.id('held'),
      'job-held','{"fields":{}}',NULL,true,jsonb_build_array(gate3_shadow.fact('vendor_name','Held Co')),'[]');
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
    v_refused := coalesce(v_detail,'') LIKE 'document_processing_write_fenced:%';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'S8 held shadow write accepted'; END IF;
  v_refused := false;
  BEGIN
    PERFORM public.replace_shadow_legacy_facts(gate3_shadow.id('org'),gate3_shadow.id('held'),
      jsonb_build_array(gate3_shadow.fact('vendor_name','Held Co')));
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
    v_refused := coalesce(v_detail,'') LIKE 'document_processing_write_fenced:%';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'S8 held shadow fact replacement accepted'; END IF;
  IF gate3_shadow.reader(gate3_shadow.id('held')) IS DISTINCT FROM (SELECT state FROM gate3_shadow.before WHERE k='held') THEN
    RAISE EXCEPTION 'S8 held document changed';
  END IF;
  RAISE NOTICE 'S8_PROCESSING_HOLD_REFUSAL=PASS';
END $$;
RESET ROLE;
UPDATE public.document_processing_control SET held = false, held_since = NULL;

-- A document that already has canonical authority is never written in shadow.
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'test';
INSERT INTO public.document_extraction_authority(document_id, organization_id)
  VALUES (gate3_shadow.id('owned'), gate3_shadow.id('org'));
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'shadow', reason = 'test';
SET ROLE service_role;
DO $$
DECLARE v_refused boolean := false;
BEGIN
  BEGIN
    PERFORM public.publish_shadow_blob_extraction(gate3_shadow.id('org'),gate3_shadow.id('owned'),
      'job-owned','{}',NULL,true,'[]','[]');
  EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000'; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'shadow write to an authoritative document accepted'; END IF;
  RAISE NOTICE 'S_NO_SECOND_AUTHORITY_PATH_FOR_INITIALIZED_DOCUMENT=PASS';
END $$;

-- Fail closed on an ambiguous mode: with no mode row, neither path writes.
RESET ROLE;
DELETE FROM extraction_authority_private.canonical_authority_mode;
SET ROLE service_role;
DO $$
DECLARE v_refused boolean := false;
BEGIN
  IF public.read_canonical_authority_mode() IS NOT NULL THEN RAISE EXCEPTION 'mode not unset'; END IF;
  BEGIN
    PERFORM public.publish_shadow_blob_extraction(gate3_shadow.id('org'),gate3_shadow.id('legacy'),
      'job-unset','{}',NULL,true,'[]','[]');
  EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000'; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'shadow write accepted with no mode'; END IF;
  RAISE NOTICE 'S_AMBIGUOUS_MODE_FAILS_CLOSED=PASS';
END $$;
RESET ROLE;
ROLLBACK;
