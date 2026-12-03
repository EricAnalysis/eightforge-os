-- Focused Gate 3 LEG-2 / LEG-3 regression on a disposable, fully migrated DB
-- (mode 'shadow', as 20261116125000 seeds it). Phase 1 assesses in shadow mode;
-- phase 2 switches THIS disposable database to authoritative to exercise the
-- bootstrap. Self-contained and rolled back. Never run against production.
\set ON_ERROR_STOP 1
BEGIN;
CREATE SCHEMA gate3_leg;
GRANT USAGE ON SCHEMA gate3_leg TO service_role;
CREATE TABLE gate3_leg.ids (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
GRANT SELECT ON gate3_leg.ids TO service_role;
INSERT INTO gate3_leg.ids(k) SELECT unnest(ARRAY['org','other_org',
  'legacy','complete','partial','changed','stale','edited','empty','held','other_doc',
  'a_complete','a_partial','a_changed','a_stale','a_edited','a_held','a_other']);
CREATE FUNCTION gate3_leg.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM gate3_leg.ids WHERE k = p $$;
INSERT INTO public.organizations(id,name) VALUES
  (gate3_leg.id('org'),'Gate 3 LEG'),(gate3_leg.id('other_org'),'Gate 3 LEG other');
INSERT INTO public.documents(id,organization_id,name,storage_path)
  SELECT gate3_leg.id(k),gate3_leg.id('org'),k,'leg/'||k
  FROM unnest(ARRAY['legacy','complete','partial','changed','stale','edited','empty','held']) k
  UNION ALL SELECT gate3_leg.id('other_doc'),gate3_leg.id('other_org'),'other','leg/other';
INSERT INTO public.extraction_source_artifacts(id,organization_id,source_document_id,source_sha256,
    storage_object_version,media_type_sniffed,byte_length,storage_bucket,storage_path)
  SELECT gate3_leg.id('a_'||k),gate3_leg.id('org'),gate3_leg.id(k),repeat('a',64),'v1',
    'application/pdf',1,'documents','leg/'||k
  FROM unnest(ARRAY['complete','partial','changed','stale','edited','held']) k
  UNION ALL SELECT gate3_leg.id('a_other'),gate3_leg.id('other_org'),gate3_leg.id('other_doc'),
    repeat('a',64),'v1','application/pdf',1,'documents','leg/other';

-- Pre-Gate-3 production state on every document but 'empty': one blob and two
-- active facts, written the way the pre-Gate-3 writer did (sealing tokens).
DO $$
DECLARE d text; v_blob uuid;
BEGIN
  FOREACH d IN ARRAY ARRAY['legacy','complete','partial','changed','stale','edited','held','other_doc'] LOOP
    v_blob := gen_random_uuid();
    INSERT INTO extraction_authority_private.mutation_guards VALUES (txid_current(), gate3_leg.id(d), v_blob, 'INSERT');
    INSERT INTO extraction_authority_private.fact_mutation_guards VALUES (txid_current(), gate3_leg.id(d));
    INSERT INTO public.document_extractions(id,document_id,organization_id,data,created_at)
      VALUES (v_blob,gate3_leg.id(d),(SELECT organization_id FROM public.documents WHERE id=gate3_leg.id(d)),
        '{"fields":{"typed_fields":{"vendor_name":"Old Co"}}}',now() - interval '30 days');
    INSERT INTO public.document_extractions(document_id,organization_id,field_key,field_type,field_value_text,source,confidence,status)
      SELECT gate3_leg.id(d),organization_id,f.k,'text',f.v,'heuristic_extraction',0.7,'active'
      FROM public.documents, (VALUES ('vendor_name','Old Co'),('contract_number','OLD-1')) f(k,v)
      WHERE id = gate3_leg.id(d);
    DELETE FROM extraction_authority_private.mutation_guards WHERE transaction_id = txid_current();
    DELETE FROM extraction_authority_private.fact_mutation_guards WHERE transaction_id = txid_current();
  END LOOP;
END $$;

CREATE FUNCTION gate3_leg.reader(p_doc uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'facts', (SELECT coalesce(jsonb_agg(jsonb_build_array(e.field_key, e.field_value_text,
        e.source_generation_id) ORDER BY e.field_key, e.field_value_text), '[]'::jsonb)
      FROM public.document_extractions e WHERE e.document_id = p_doc AND e.status = 'active' AND e.field_key IS NOT NULL),
    'blobs', (SELECT coalesce(jsonb_agg(jsonb_build_array(e.id, md5(e.data::text)) ORDER BY e.created_at DESC, e.id DESC), '[]'::jsonb)
      FROM public.document_extractions e WHERE e.document_id = p_doc AND e.field_key IS NULL),
    'all_rows', (SELECT count(*) FROM public.document_extractions e WHERE e.document_id = p_doc))
$$;
CREATE FUNCTION gate3_leg.form(p_doc uuid, p_artifact uuid, p_label text, p_value text) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id','ev-'||lower(p_label),'kind','form_field','source_document_id',p_doc::text,
    'source_artifact_id',p_artifact::text,'weak',false,'value',p_value,'location',jsonb_build_object('page',1,'label',p_label)) $$;
CREATE FUNCTION gate3_leg.fact(p_key text, p_value text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('field_key',p_key,'field_type','text','field_value_text',p_value,
    'field_value_number',NULL,'field_value_date',NULL,'field_value_boolean',NULL,
    'source','heuristic_extraction','confidence',0.7,'data',NULL,'created_by',NULL) $$;
CREATE FUNCTION gate3_leg.cand(p_key text, p_value text, p_ref text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('source_path',jsonb_build_array('fields','typed_fields',p_key),
    'evidence_ref',p_ref,'fact',gate3_leg.fact(p_key,p_value)) $$;
-- A payload whose only claim is a typed field proven by an exact form observation.
CREATE FUNCTION gate3_leg.payload(p_doc text, p_value text) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('fields',jsonb_build_object('typed_fields',jsonb_build_object('contract_number',p_value)),
    'extraction',jsonb_build_object('content_layers_v1',jsonb_build_object('pdf',jsonb_build_object(
      'evidence',jsonb_build_array(gate3_leg.form(gate3_leg.id(p_doc),gate3_leg.id('a_'||p_doc),'Contract Number',p_value)))))) $$;
CREATE FUNCTION gate3_leg.blob_ids(p_doc uuid) RETURNS uuid[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC), '{}')
  FROM public.document_extractions e WHERE e.document_id = p_doc AND e.field_key IS NULL $$;
CREATE TABLE gate3_leg.state (k text PRIMARY KEY, v jsonb);
CREATE TABLE gate3_leg.assessments (k text PRIMARY KEY, id uuid, outcome text);
GRANT ALL ON gate3_leg.state, gate3_leg.assessments TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA gate3_leg TO service_role;

SET ROLE service_role;
SELECT set_config('request.jwt.claim.role','service_role',false),
  set_config('request.jwt.claims','{"role":"service_role"}',false);

-- Documents processed by the shadow writer (job-route shape: blob only, the
-- legacy facts stay). 'partial' has one claim without an observation.
DO $$
DECLARE d text; v_r record;
BEGIN
  FOREACH d IN ARRAY ARRAY['complete','changed','stale','edited','held'] LOOP
    SELECT * INTO v_r FROM public.publish_shadow_blob_extraction(gate3_leg.id('org'),gate3_leg.id(d),
      'job-'||d,gate3_leg.payload(d,'C-1'),gate3_leg.id('a_'||d),false,'[]',
      jsonb_build_array(gate3_leg.cand('contract_number','C-1','ev-contract number')));
    IF v_r.shadow_status <> 'complete' THEN RAISE EXCEPTION 'fixture % not complete: %', d, row_to_json(v_r); END IF;
  END LOOP;
  SELECT * INTO v_r FROM public.publish_shadow_blob_extraction(gate3_leg.id('org'),gate3_leg.id('partial'),
    'job-partial',gate3_leg.payload('partial','C-1') #- '{fields,typed_fields}'
      || jsonb_build_object('fields',jsonb_build_object('typed_fields',jsonb_build_object('contract_number','C-1','vendor_name','New Co'))),
    gate3_leg.id('a_partial'),false,'[]',
    jsonb_build_array(gate3_leg.cand('contract_number','C-1','ev-contract number'),gate3_leg.cand('vendor_name','New Co',NULL)));
  IF v_r.shadow_status <> 'evidence_qualified_partial' THEN RAISE EXCEPTION 'partial fixture: %', row_to_json(v_r); END IF;
END $$;
INSERT INTO gate3_leg.state SELECT k, gate3_leg.reader(gate3_leg.id(k))
  FROM unnest(ARRAY['legacy','complete','partial','changed','stale','edited','empty','held']) k;

-- ---------------------------------------------------------------------------
-- Phase 1: LEG-3 assessment in shadow mode
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_r record; v_refused boolean; v_n integer; v_pending uuid[]; v_k text; v_preferred uuid;
  v_auth_before bigint; v_gen_before bigint;
BEGIN
  IF public.read_canonical_authority_mode() IS DISTINCT FROM 'shadow' THEN RAISE EXCEPTION 'not shadow'; END IF;
  SELECT count(*) INTO v_gen_before FROM public.source_output_generations;

  -- Resumable work list: every document of the organization, stable ID order.
  SELECT array_agg(document_id ORDER BY document_id) INTO v_pending
    FROM public.list_legacy_backfill_pending(gate3_leg.id('org'),'run-1',NULL,500);
  IF cardinality(v_pending) <> 8 OR gate3_leg.id('other_doc') = ANY(v_pending) THEN
    RAISE EXCEPTION 'L3 initial pending list: %', v_pending;
  END IF;

  FOREACH v_k IN ARRAY ARRAY['legacy','complete','partial','changed','stale','edited','empty'] LOOP
    v_preferred := (gate3_leg.blob_ids(gate3_leg.id(v_k)))[1];
    SELECT * INTO v_r FROM public.record_legacy_backfill_assessment(gate3_leg.id('org'),gate3_leg.id(v_k),'run-1',
      gate3_leg.blob_ids(gate3_leg.id(v_k)), v_preferred,
      CASE WHEN v_k = 'legacy' THEN NULL WHEN v_k = 'changed' THEN repeat('b',64) ELSE repeat('a',64) END,
      CASE WHEN v_k = 'legacy' THEN NULL ELSE 'v1' END,
      CASE WHEN v_k = 'empty' THEN '[]'::jsonb
           WHEN v_k = 'legacy' THEN jsonb_build_array(gate3_leg.cand('vendor_name','Old Co',NULL))
           WHEN v_k = 'partial' THEN jsonb_build_array(gate3_leg.cand('contract_number','C-1','ev-contract number'),gate3_leg.cand('vendor_name','New Co',NULL))
           ELSE jsonb_build_array(gate3_leg.cand('contract_number','C-1','ev-contract number')) END);
    INSERT INTO gate3_leg.assessments VALUES (v_k, v_r.assessment_id, v_r.outcome);
  END LOOP;
  IF (SELECT jsonb_object_agg(k,outcome) FROM gate3_leg.assessments) IS DISTINCT FROM jsonb_build_object(
      'legacy','source_unbound','complete','evidence_complete','partial','evidence_incomplete',
      'changed','source_changed','stale','evidence_complete','edited','evidence_complete','empty','no_extraction') THEN
    RAISE EXCEPTION 'L1 outcomes: % reasons: %', (SELECT jsonb_object_agg(k,outcome) FROM gate3_leg.assessments),
      (SELECT jsonb_object_agg(l.k, a.reason) FROM gate3_leg.assessments l JOIN public.document_extraction_backfill_assessments a ON a.id = l.id);
  END IF;
  RAISE NOTICE 'L1_ASSESSMENT_OUTCOMES=PASS';

  -- Diagnostics retained, explicitly non-authoritative.
  IF EXISTS (SELECT 1 FROM public.source_output_generations g
       JOIN public.document_extraction_backfill_assessments a ON a.shadow_generation_id = g.id
       WHERE g.owner <> 'normalization_shadow' OR g.publication_id IS NOT NULL)
     OR (SELECT g.status FROM public.source_output_generations g JOIN public.document_extraction_backfill_assessments a
          ON a.shadow_generation_id = g.id WHERE a.id = (SELECT id FROM gate3_leg.assessments WHERE k='complete')) <> 'complete'
     OR (SELECT count(*) FROM public.source_output_generation_candidates c JOIN public.document_extraction_backfill_assessments a
          ON a.shadow_generation_id = c.generation_id WHERE a.run_id = 'run-1') <> 7
     OR (SELECT count(*) FROM public.document_extraction_shadow_writes WHERE operation = 'assess') <> 6 THEN
    RAISE EXCEPTION 'L1 diagnostics not retained as shadow';
  END IF;
  RAISE NOTICE 'L1_DIAGNOSTICS_RETAINED_NON_AUTHORITATIVE=PASS';

  -- Assessment never writes blobs, facts or authority.
  IF EXISTS (SELECT 1 FROM gate3_leg.state s WHERE gate3_leg.reader(gate3_leg.id(s.k)) IS DISTINCT FROM s.v)
     OR EXISTS (SELECT 1 FROM public.document_extraction_authority)
     OR EXISTS (SELECT 1 FROM public.document_extraction_publications)
     OR EXISTS (SELECT 1 FROM public.source_output_generations WHERE owner = 'normalization')
     OR EXISTS (SELECT 1 FROM public.document_extractions WHERE source_generation_id IS NOT NULL) THEN
    RAISE EXCEPTION 'L1 assessment changed production state';
  END IF;
  RAISE NOTICE 'L1_ASSESSMENT_CHANGES_NO_FACTS_BLOBS_OR_AUTHORITY=PASS';

  -- The candidate set and preferred blob are re-checked by the database.
  v_refused := false;
  BEGIN
    PERFORM public.record_legacy_backfill_assessment(gate3_leg.id('org'),gate3_leg.id('complete'),'run-x',
      (gate3_leg.blob_ids(gate3_leg.id('complete')))[1:1], (gate3_leg.blob_ids(gate3_leg.id('complete')))[1],
      repeat('a',64),'v1','[]');
  EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000' AND SQLERRM = 'blob candidate set changed'; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'L2 partial candidate set accepted'; END IF;
  v_refused := false;
  BEGIN
    PERFORM public.record_legacy_backfill_assessment(gate3_leg.id('org'),gate3_leg.id('complete'),'run-x',
      gate3_leg.blob_ids(gate3_leg.id('complete')), (gate3_leg.blob_ids(gate3_leg.id('legacy')))[1],
      repeat('a',64),'v1','[]');
  EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000'; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'L2 foreign preferred blob accepted'; END IF;
  RAISE NOTICE 'L2_CANDIDATE_SET_AND_PREFERRED_RECHECKED=PASS';

  -- A failed attempt is durable and keeps the document pending; terminal
  -- outcomes leave the list; the cursor pages in stable order.
  PERFORM public.record_legacy_backfill_failure(gate3_leg.id('org'),gate3_leg.id('held'),'run-1','storage read timed out');
  SELECT array_agg(document_id ORDER BY document_id), max(failed_attempts) INTO v_pending, v_n
    FROM public.list_legacy_backfill_pending(gate3_leg.id('org'),'run-1',NULL,500);
  IF v_pending IS DISTINCT FROM ARRAY[gate3_leg.id('held')] OR v_n <> 1 THEN
    RAISE EXCEPTION 'L3 resume list after failure: % %', v_pending, v_n;
  END IF;
  IF EXISTS (SELECT 1 FROM public.list_legacy_backfill_pending(gate3_leg.id('org'),'run-1',gate3_leg.id('held'),500)) THEN
    RAISE EXCEPTION 'L3 cursor not exclusive';
  END IF;
  IF (SELECT count(*) FROM public.list_legacy_backfill_pending(gate3_leg.id('org'),'run-2',NULL,3)) <> 3 THEN
    RAISE EXCEPTION 'L3 page bound / fresh run';
  END IF;
  RAISE NOTICE 'L3_RESUMABLE_LEDGER_FAILURES_STAY_PENDING=PASS';

  -- A diagnostics failure (incomplete inventory) is a retryable failure, not
  -- a terminal evidence verdict, and still writes nothing.
  SELECT * INTO v_r FROM public.record_legacy_backfill_assessment(gate3_leg.id('org'),gate3_leg.id('complete'),'run-3',
    gate3_leg.blob_ids(gate3_leg.id('complete')), (gate3_leg.blob_ids(gate3_leg.id('complete')))[1],
    repeat('a',64),'v1','[]');
  IF v_r.outcome <> 'failed' OR v_r.shadow_generation_id IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM public.list_legacy_backfill_pending(gate3_leg.id('org'),'run-3',NULL,500)
       WHERE document_id = gate3_leg.id('complete') AND failed_attempts = 1) THEN
    RAISE EXCEPTION 'L3 diagnostics failure: %', row_to_json(v_r);
  END IF;
  RAISE NOTICE 'L3_DIAGNOSTICS_FAILURE_IS_RETRYABLE=PASS';

  -- Tenant isolation.
  v_refused := false;
  BEGIN
    PERFORM public.record_legacy_backfill_assessment(gate3_leg.id('other_org'),gate3_leg.id('complete'),'run-x',
      gate3_leg.blob_ids(gate3_leg.id('complete')), (gate3_leg.blob_ids(gate3_leg.id('complete')))[1],
      repeat('a',64),'v1','[]');
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'L5 cross-tenant assessment accepted'; END IF;
  v_refused := false;
  BEGIN
    PERFORM public.record_legacy_backfill_failure(gate3_leg.id('other_org'),gate3_leg.id('complete'),'run-x','x');
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'L5 cross-tenant failure record accepted'; END IF;
  IF EXISTS (SELECT 1 FROM public.list_legacy_backfill_pending(gate3_leg.id('other_org'),'run-1',NULL,500)
             WHERE document_id <> gate3_leg.id('other_doc')) THEN
    RAISE EXCEPTION 'L5 pending list crossed tenants';
  END IF;
  RAISE NOTICE 'L5_CROSS_TENANT_REFUSED=PASS';

  -- Bootstrap is refused while shadow-only.
  v_refused := false;
  BEGIN
    PERFORM public.bootstrap_legacy_extraction_authority(gate3_leg.id('org'),gate3_leg.id('complete'),
      (SELECT id FROM gate3_leg.assessments WHERE k='complete'),'boot-shadow',repeat('a',64),'v1');
  EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000' AND SQLERRM LIKE 'canonical extraction authority is not active%'; END;
  IF NOT v_refused OR EXISTS (SELECT 1 FROM public.document_extraction_authority) THEN
    RAISE EXCEPTION 'L4 bootstrap open in shadow mode';
  END IF;
  RAISE NOTICE 'L4_BOOTSTRAP_REFUSED_IN_SHADOW=PASS';

  -- service_role cannot write or rewrite the ledger directly.
  v_refused := false;
  BEGIN INSERT INTO public.document_extraction_backfill_assessments(run_id,organization_id,document_id,outcome)
    VALUES ('x',gate3_leg.id('org'),gate3_leg.id('partial'),'evidence_complete');
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'L12 service_role inserted an assessment'; END IF;
  v_refused := false;
  BEGIN UPDATE public.document_extraction_backfill_assessments SET outcome='evidence_complete' WHERE document_id=gate3_leg.id('partial');
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'L12 service_role rewrote an assessment'; END IF;
  RAISE NOTICE 'L12_LEDGER_NOT_WRITABLE_BY_SERVICE_ROLE=PASS';
END $$;

-- Changes after assessment: a new shadow blob on 'stale', a diagnostics edit
-- of the preferred blob on 'edited'.
DO $$
BEGIN
  PERFORM public.publish_shadow_blob_extraction(gate3_leg.id('org'),gate3_leg.id('stale'),
    'job-stale-2',gate3_leg.payload('stale','C-2'),gate3_leg.id('a_stale'),false,'[]',
    jsonb_build_array(gate3_leg.cand('contract_number','C-2','ev-contract number')));
  PERFORM public.update_shadow_blob_extraction(gate3_leg.id('org'),gate3_leg.id('edited'),
    (gate3_leg.blob_ids(gate3_leg.id('edited')))[1],'diag-edited',gate3_leg.payload('edited','C-1') || '{"diagnostics":true}');
END $$;

-- Processing Hold refuses assessment work (shadow mode).
RESET ROLE;
UPDATE public.document_processing_control SET held = true, held_since = now(), hold_version = hold_version + 1;
SET ROLE service_role;
DO $$
DECLARE v_refused boolean := false; v_detail text;
BEGIN
  BEGIN
    PERFORM public.record_legacy_backfill_assessment(gate3_leg.id('org'),gate3_leg.id('held'),'run-1',
      gate3_leg.blob_ids(gate3_leg.id('held')), (gate3_leg.blob_ids(gate3_leg.id('held')))[1],
      repeat('a',64),'v1',jsonb_build_array(gate3_leg.cand('contract_number','C-1','ev-contract number')));
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
    v_refused := coalesce(v_detail,'') LIKE 'document_processing_write_fenced:%';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'L6 held assessment accepted'; END IF;
  RAISE NOTICE 'L6_PROCESSING_HOLD_REFUSES_ASSESSMENT=PASS';
END $$;
RESET ROLE;
UPDATE public.document_processing_control SET held = false, held_since = NULL;
SET ROLE service_role;
DO $$
DECLARE v_r record;
BEGIN
  SELECT * INTO v_r FROM public.record_legacy_backfill_assessment(gate3_leg.id('org'),gate3_leg.id('held'),'run-1',
    gate3_leg.blob_ids(gate3_leg.id('held')), (gate3_leg.blob_ids(gate3_leg.id('held')))[1],
    repeat('a',64),'v1',jsonb_build_array(gate3_leg.cand('contract_number','C-1','ev-contract number')));
  INSERT INTO gate3_leg.assessments VALUES ('held', v_r.assessment_id, v_r.outcome);
  IF v_r.outcome <> 'evidence_complete'
     OR EXISTS (SELECT 1 FROM public.list_legacy_backfill_pending(gate3_leg.id('org'),'run-1',NULL,500)) THEN
    RAISE EXCEPTION 'L3 resumed run did not finish: %', row_to_json(v_r);
  END IF;
  RAISE NOTICE 'L3_RESUMED_RUN_COMPLETES=PASS';
END $$;

-- ---------------------------------------------------------------------------
-- Phase 2: LEG-2 bootstrap (DISPOSABLE authoritative mode)
-- ---------------------------------------------------------------------------
RESET ROLE;
UPDATE extraction_authority_private.canonical_authority_mode
  SET mode = 'authoritative', reason = 'disposable LEG-2 test', changed_at = now();
INSERT INTO gate3_leg.state VALUES ('stale_after', gate3_leg.reader(gate3_leg.id('stale'))),
  ('edited_after', gate3_leg.reader(gate3_leg.id('edited')));
SET ROLE service_role;

DO $$
DECLARE
  v_k text; v_refused boolean; v_msg text; v_r record; v_r2 record; v_state text; v_n integer;
BEGIN
  -- Every non-qualifying case is refused and leaves the document unchanged.
  FOREACH v_k IN ARRAY ARRAY['legacy','partial','changed','stale','edited','empty'] LOOP
    v_refused := false; v_msg := NULL;
    BEGIN
      PERFORM public.bootstrap_legacy_extraction_authority(gate3_leg.id('org'),gate3_leg.id(v_k),
        (SELECT id FROM gate3_leg.assessments WHERE k=v_k),'boot-'||v_k,repeat('a',64),'v1');
    EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000'; v_msg := SQLERRM; END;
    IF NOT v_refused OR EXISTS (SELECT 1 FROM public.document_extraction_authority WHERE document_id = gate3_leg.id(v_k))
       OR gate3_leg.reader(gate3_leg.id(v_k)) IS DISTINCT FROM (SELECT v FROM gate3_leg.state
            WHERE k = CASE v_k WHEN 'stale' THEN 'stale_after' WHEN 'edited' THEN 'edited_after' ELSE v_k END) THEN
      RAISE EXCEPTION 'L7 bootstrap of % not refused cleanly: %', v_k, v_msg;
    END IF;
    RAISE NOTICE 'L7 % refused: %', v_k, v_msg;
  END LOOP;
  IF v_msg IS NULL THEN RAISE EXCEPTION 'L7 no message'; END IF;

  -- Stored bytes re-hashed immediately before the call must still match.
  v_refused := false;
  BEGIN
    PERFORM public.bootstrap_legacy_extraction_authority(gate3_leg.id('org'),gate3_leg.id('held'),
      (SELECT id FROM gate3_leg.assessments WHERE k='held'),'boot-bytes',repeat('c',64),'v1');
  EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000' AND SQLERRM LIKE 'current source bytes differ%'; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'L7 changed bytes accepted'; END IF;
  v_refused := false;
  BEGIN
    PERFORM public.bootstrap_legacy_extraction_authority(gate3_leg.id('org'),gate3_leg.id('held'),
      (SELECT id FROM gate3_leg.assessments WHERE k='held'),'boot-version',repeat('a',64),'v2');
  EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000'; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'L7 changed storage version accepted'; END IF;
  -- Cross-tenant bootstrap.
  v_refused := false;
  BEGIN
    PERFORM public.bootstrap_legacy_extraction_authority(gate3_leg.id('other_org'),gate3_leg.id('held'),
      (SELECT id FROM gate3_leg.assessments WHERE k='held'),'boot-x',repeat('a',64),'v1');
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'L5 cross-tenant bootstrap accepted'; END IF;
  RAISE NOTICE 'L7_NON_QUALIFYING_BOOTSTRAPS_REFUSED_UNCHANGED=PASS';
  RAISE NOTICE 'L5_CROSS_TENANT_BOOTSTRAP_REFUSED=PASS';

  -- 'complete' is no longer the latest assessment (a later run-3 attempt failed).
  v_refused := false;
  BEGIN
    PERFORM public.bootstrap_legacy_extraction_authority(gate3_leg.id('org'),gate3_leg.id('complete'),
      (SELECT id FROM gate3_leg.assessments WHERE k='complete'),'boot-old',repeat('a',64),'v1');
  EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000' AND SQLERRM LIKE 'bootstrap requires the latest%'; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'L7 superseded assessment accepted'; END IF;
  RAISE NOTICE 'L7_ONLY_LATEST_ASSESSMENT_COUNTS=PASS';

  -- The A1 path still refuses documents that hold blobs but no authority.
  v_refused := false;
  BEGIN
    PERFORM public.reserve_blob_extraction_publication(gate3_leg.id('legacy'),gate3_leg.id('org'),'insert','{"x":1}',NULL,NULL);
  EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000' AND SQLERRM = 'blob authority requires initial backfill'; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'L10 uninitialized legacy reservation accepted'; END IF;
  RAISE NOTICE 'L10_UNINITIALIZED_DOCUMENT_STILL_REFUSED_BY_A1=PASS';
END $$;

-- Processing Hold refuses the bootstrap.
RESET ROLE;
UPDATE public.document_processing_control SET held = true, held_since = now(), hold_version = hold_version + 1;
SET ROLE service_role;
DO $$
DECLARE v_refused boolean := false; v_detail text;
BEGIN
  BEGIN
    PERFORM public.bootstrap_legacy_extraction_authority(gate3_leg.id('org'),gate3_leg.id('held'),
      (SELECT id FROM gate3_leg.assessments WHERE k='held'),'boot-held',repeat('a',64),'v1');
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
    v_refused := coalesce(v_detail,'') LIKE 'document_processing_write_fenced:%';
  END;
  IF NOT v_refused OR EXISTS (SELECT 1 FROM public.document_extraction_authority)
     OR gate3_leg.reader(gate3_leg.id('held')) IS DISTINCT FROM (SELECT v FROM gate3_leg.state WHERE k='held') THEN
    RAISE EXCEPTION 'L6 held bootstrap accepted or leaked';
  END IF;
  RAISE NOTICE 'L6_PROCESSING_HOLD_REFUSES_BOOTSTRAP=PASS';
END $$;
RESET ROLE;
UPDATE public.document_processing_control SET held = false, held_since = NULL;
SET ROLE service_role;

DO $$
DECLARE v_r record; v_r2 record; v_state text; v_n integer; v_refused boolean;
BEGIN
  -- The qualifying document: one transaction initializes A1, publishes the
  -- unchanged preferred blob bound to its verified source, and promotes a
  -- complete A2 generation that replaces the legacy facts.
  SELECT * INTO v_r FROM public.bootstrap_legacy_extraction_authority(gate3_leg.id('org'),gate3_leg.id('held'),
    (SELECT id FROM gate3_leg.assessments WHERE k='held'),'boot-held',repeat('a',64),'v1');
  IF v_r.replayed OR v_r.authority_version <> 1 OR v_r.publication_id IS NULL OR v_r.generation_id IS NULL THEN
    RAISE EXCEPTION 'L8 bootstrap result: %', row_to_json(v_r);
  END IF;
  IF (SELECT row(a.authority_version, a.current_publication_id, a.preferred_extraction_id)::text
        FROM public.document_extraction_authority a WHERE a.document_id = gate3_leg.id('held'))
       IS DISTINCT FROM row(1::bigint, v_r.publication_id, (gate3_leg.blob_ids(gate3_leg.id('held')))[1])::text
     OR (SELECT source_artifact_id FROM public.document_extraction_publications WHERE id = v_r.publication_id)
       IS DISTINCT FROM gate3_leg.id('a_held')
     OR (gate3_leg.reader(gate3_leg.id('held'))->'blobs') IS DISTINCT FROM
        ((SELECT v FROM gate3_leg.state WHERE k='held')->'blobs')
     OR gate3_leg.reader(gate3_leg.id('held'))->'facts' IS DISTINCT FROM
        jsonb_build_array(jsonb_build_array('contract_number','C-1',v_r.generation_id))
     OR (SELECT count(*) FROM public.document_extractions WHERE document_id = gate3_leg.id('held')
          AND field_key IS NOT NULL AND status = 'superseded') <> 2 THEN
    RAISE EXCEPTION 'L8 bootstrap state: %', gate3_leg.reader(gate3_leg.id('held'));
  END IF;
  SELECT max(publication_status), count(fact_id) INTO v_state, v_n
    FROM public.read_a2_current_document_facts(gate3_leg.id('org'),gate3_leg.id('held'));
  IF v_state <> 'complete' OR v_n <> 1 THEN RAISE EXCEPTION 'L8 guarded reader: % %', v_state, v_n; END IF;
  -- No other document moved.
  IF (SELECT count(*) FROM public.document_extraction_authority) <> 1
     OR EXISTS (SELECT 1 FROM gate3_leg.state s WHERE s.k IN ('legacy','partial','changed','complete','empty')
       AND gate3_leg.reader(gate3_leg.id(s.k)) IS DISTINCT FROM s.v) THEN
    RAISE EXCEPTION 'L8 bootstrap moved another document';
  END IF;
  RAISE NOTICE 'L8_BOOTSTRAP_INITIALIZES_A1_A2_ATOMICALLY=PASS';

  -- Exact retry returns the committed bootstrap; a new request is refused.
  SELECT * INTO v_r2 FROM public.bootstrap_legacy_extraction_authority(gate3_leg.id('org'),gate3_leg.id('held'),
    (SELECT id FROM gate3_leg.assessments WHERE k='held'),'boot-held',repeat('a',64),'v1');
  IF NOT v_r2.replayed OR v_r2.publication_id <> v_r.publication_id OR v_r2.generation_id <> v_r.generation_id
     OR (SELECT count(*) FROM public.document_extraction_publications) <> 1
     OR (SELECT count(*) FROM public.source_output_generations WHERE owner = 'normalization') <> 1 THEN
    RAISE EXCEPTION 'L9 retry: %', row_to_json(v_r2);
  END IF;
  v_refused := false;
  BEGIN
    PERFORM public.bootstrap_legacy_extraction_authority(gate3_leg.id('org'),gate3_leg.id('held'),
      (SELECT id FROM gate3_leg.assessments WHERE k='held'),'boot-held-again',repeat('a',64),'v1');
  EXCEPTION WHEN others THEN v_refused := SQLSTATE = '55000'; END;
  IF NOT v_refused THEN RAISE EXCEPTION 'L9 second bootstrap accepted'; END IF;
  RAISE NOTICE 'L9_BOOTSTRAP_RETRY_IDEMPOTENT=PASS';

  -- A re-assessment reports it initialized; the normal A1 path now accepts it.
  SELECT * INTO v_r2 FROM public.record_legacy_backfill_assessment(gate3_leg.id('org'),gate3_leg.id('held'),'run-9',
    gate3_leg.blob_ids(gate3_leg.id('held')), NULL, NULL, NULL, '[]');
  IF v_r2.outcome <> 'already_initialized' THEN RAISE EXCEPTION 'L11 re-assessment: %', row_to_json(v_r2); END IF;
  SELECT * INTO v_r2 FROM public.reserve_blob_extraction_publication(gate3_leg.id('held'),gate3_leg.id('org'),
    'insert','{"x":1}',NULL,NULL);
  IF v_r2.authority_version <> 1 THEN RAISE EXCEPTION 'L10 A1 reservation after bootstrap: %', row_to_json(v_r2); END IF;
  RAISE NOTICE 'L11_INITIALIZED_DOCUMENT_JOINS_NORMAL_A1=PASS';
END $$;

-- Functions are not callable by client roles.
RESET ROLE;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.record_legacy_backfill_assessment(uuid,uuid,text,uuid[],uuid,text,text,jsonb)',
    'public.record_legacy_backfill_failure(uuid,uuid,text,text)',
    'public.list_legacy_backfill_pending(uuid,text,uuid,integer)',
    'public.bootstrap_legacy_extraction_authority(uuid,uuid,uuid,text,text,text)'] LOOP
    IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE')
       OR NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'L12 grant on %', f;
    END IF;
  END LOOP;
  RAISE NOTICE 'L12_CLIENT_ROLES_CANNOT_EXECUTE=PASS';
END $$;
ROLLBACK;
