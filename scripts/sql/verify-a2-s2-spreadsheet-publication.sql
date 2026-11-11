-- Rollback-only A2-S2 proof on a fully ordered cumulative PostgreSQL schema.
BEGIN;
INSERT INTO public.organizations(id,name) VALUES ('a2520000-0000-4000-8000-000000000101','A2 S2 org');
INSERT INTO auth.users(id) VALUES ('a2520000-0000-4000-8000-000000000001');
INSERT INTO public.user_profiles(id,organization_id,role) VALUES
  ('a2520000-0000-4000-8000-000000000001','a2520000-0000-4000-8000-000000000101','owner');
INSERT INTO public.projects(id,organization_id,name) VALUES
  ('a2520000-0000-4000-8000-000000000201','a2520000-0000-4000-8000-000000000101','A2 S2 project'),
  ('a2520000-0000-4000-8000-000000000202','a2520000-0000-4000-8000-000000000101','Other project');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type) VALUES
  ('a2520000-0000-4000-8000-000000000301','a2520000-0000-4000-8000-000000000101','a2520000-0000-4000-8000-000000000201','source.xlsx','a/source.xlsx','transaction_data');
INSERT INTO public.extraction_source_artifacts(id,organization_id,source_document_id,
  source_sha256,storage_object_version,media_type_sniffed,byte_length,storage_bucket,storage_path,identity_origin)
VALUES
  ('a2520000-0000-4000-8000-000000000401','a2520000-0000-4000-8000-000000000101','a2520000-0000-4000-8000-000000000301',repeat('a',64),'v1','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',100,'documents','a/source.xlsx','upload'),
  ('a2520000-0000-4000-8000-000000000402','a2520000-0000-4000-8000-000000000101','a2520000-0000-4000-8000-000000000301',repeat('b',64),'v2','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',100,'documents','a/source.xlsx','processing');
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"a2520000-0000-4000-8000-000000000001"}';
SET LOCAL ROLE authenticated;
SELECT * FROM public.select_spreadsheet_source('a2520000-0000-4000-8000-000000000301',
  'a2520000-0000-4000-8000-000000000401',0,'select source','a2-s2-source-1');
RESET ROLE;
-- Test-only digest calculation; the published RPC computes its own digest as
-- definer. This grant is rolled back with the fixture.
GRANT USAGE ON SCHEMA extensions TO service_role;
GRANT EXECUTE ON FUNCTION extensions.digest(bytea,text) TO service_role;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_org uuid := 'a2520000-0000-4000-8000-000000000101';
  v_project uuid := 'a2520000-0000-4000-8000-000000000201';
  v_doc uuid := 'a2520000-0000-4000-8000-000000000301';
  v_artifact uuid := 'a2520000-0000-4000-8000-000000000401';
  v_row1 text := '[{"id":"transaction:sheet:2","evidence_ref":"sheet:sheet:row:2","source_sheet_name":"Sheet","source_row_number":2,"raw_row":{"A":"one"}}]';
  v_row2 text := '[{"id":"transaction:sheet:3","evidence_ref":"sheet:sheet:row:3","source_sheet_name":"Sheet","source_row_number":3,"raw_row":{"A":"two"}}]';
  v_hash1 text;
  v_hash2 text;
  v_manifest text;
  v_gen uuid;
  v_other uuid;
  v_result record;
BEGIN
  v_hash1 := encode(extensions.digest(convert_to(v_row1,'UTF8'),'sha256'),'hex');
  v_hash2 := encode(extensions.digest(convert_to(v_row2,'UTF8'),'sha256'),'hex');
  v_manifest := encode(extensions.digest(convert_to(v_hash1||E'\n'||v_hash2,'UTF8'),'sha256'),'hex');
  SELECT * INTO v_result FROM public.begin_spreadsheet_transaction_generation(
    v_org,v_project,v_doc,v_artifact,1,2,2,v_manifest,'generation-one');
  v_gen := v_result.generation_id;
  IF v_result.replayed THEN RAISE EXCEPTION 'initial generation replayed'; END IF;
  SELECT * INTO v_result FROM public.begin_spreadsheet_transaction_generation(
    v_org,v_project,v_doc,v_artifact,1,2,2,v_manifest,'generation-one');
  IF v_result.generation_id<>v_gen OR NOT v_result.replayed THEN RAISE EXCEPTION 'generation replay failed'; END IF;
  BEGIN
    PERFORM public.begin_spreadsheet_transaction_generation(
      v_org,v_project,v_doc,v_artifact,1,3,2,v_manifest,'generation-one');
    RAISE EXCEPTION 'changed generation replay accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  SELECT * INTO v_result FROM public.stage_spreadsheet_transaction_batch(v_gen,0,v_row1,v_hash1);
  IF v_result.staged_row_count<>1 OR v_result.replayed THEN RAISE EXCEPTION 'first batch failed'; END IF;
  SELECT * INTO v_result FROM public.stage_spreadsheet_transaction_batch(v_gen,0,v_row1,v_hash1);
  IF NOT v_result.replayed THEN RAISE EXCEPTION 'batch replay failed'; END IF;
  BEGIN
    PERFORM public.stage_spreadsheet_transaction_batch(v_gen,0,v_row2,v_hash2);
    RAISE EXCEPTION 'altered batch replay accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    PERFORM public.complete_spreadsheet_transaction_generation(v_gen,v_manifest);
    RAISE EXCEPTION 'missing batch completed';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
  SELECT * INTO v_result FROM public.stage_spreadsheet_transaction_batch(v_gen,1,v_row2,v_hash2);
  IF v_result.staged_row_count<>1 THEN RAISE EXCEPTION 'second batch failed'; END IF;
  SELECT * INTO v_result FROM public.complete_spreadsheet_transaction_generation(v_gen,v_manifest);
  IF v_result.replayed THEN RAISE EXCEPTION 'first completion replayed'; END IF;
  SELECT * INTO v_result FROM public.complete_spreadsheet_transaction_generation(v_gen,v_manifest);
  IF NOT v_result.replayed THEN RAISE EXCEPTION 'completion replay failed'; END IF;
  IF (SELECT count(*) FROM public.spreadsheet_transaction_generation_rows WHERE generation_id=v_gen)<>2
    OR (SELECT publication_verified_at IS NULL FROM public.spreadsheet_transaction_generations WHERE id=v_gen)
    THEN RAISE EXCEPTION 'completed row evidence missing'; END IF;
  BEGIN
    PERFORM public.stage_spreadsheet_transaction_batch(v_gen,1,v_row1,v_hash1);
    RAISE EXCEPTION 'changed completed batch accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  SELECT * INTO v_result FROM public.begin_spreadsheet_transaction_generation(
    v_org,v_project,v_doc,v_artifact,1,1,1,
    encode(extensions.digest(convert_to(v_hash1,'UTF8'),'sha256'),'hex'),'generation-two');
  v_other := v_result.generation_id;
  BEGIN
    PERFORM public.stage_spreadsheet_transaction_batch(v_other,0,v_row1||' ',v_hash1);
    RAISE EXCEPTION 'incorrect batch digest accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN
    PERFORM public.stage_spreadsheet_transaction_batch(v_other,0,
      '['||trim(both '[]' from v_row1)||','||trim(both '[]' from v_row1)||']',
      encode(extensions.digest(convert_to('['||trim(both '[]' from v_row1)||','||trim(both '[]' from v_row1)||']','UTF8'),'sha256'),'hex'));
    RAISE EXCEPTION 'duplicate source row accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  IF EXISTS (SELECT 1 FROM public.spreadsheet_transaction_generation_batches WHERE generation_id=v_other)
    THEN RAISE EXCEPTION 'failed batch left metadata'; END IF;
  -- Complete does not imply contribution, and unassessed coverage cannot serve.
  SELECT * INTO v_result FROM public.read_spreadsheet_generation_publication(v_org,v_doc);
  IF v_result.serving_eligible IS TRUE THEN RAISE EXCEPTION 'unapproved generation served'; END IF;
END $$;
RESET ROLE;
-- A document move while a second generation is staging must make finalization
-- stale; returning the document does not destroy the first completed history.
UPDATE public.documents SET project_id='a2520000-0000-4000-8000-000000000202'
  WHERE id='a2520000-0000-4000-8000-000000000301';
SET LOCAL ROLE service_role;
DO $$ DECLARE v_other uuid; v_manifest text; BEGIN
  SELECT id, expected_manifest_sha256 INTO v_other,v_manifest
    FROM public.spreadsheet_transaction_generations WHERE publication_request_key='generation-two';
  BEGIN
    PERFORM public.complete_spreadsheet_transaction_generation(v_other,v_manifest);
    RAISE EXCEPTION 'moved document generation completed';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
  PERFORM public.fail_spreadsheet_transaction_generation(v_other,'Document moved during staging');
  IF (SELECT status FROM public.spreadsheet_transaction_generations WHERE id=v_other)<>'failed'
    THEN RAISE EXCEPTION 'failed state missing'; END IF;
  IF (SELECT publication_state FROM public.read_spreadsheet_generation_publication(
    'a2520000-0000-4000-8000-000000000101',
    'a2520000-0000-4000-8000-000000000301'))<>'failed' THEN
    RAISE EXCEPTION 'failed state read missing'; END IF;
  IF (SELECT replayed FROM public.fail_spreadsheet_transaction_generation(v_other,
    'Document moved during staging')) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'failed generation replay missing'; END IF;
  BEGIN
    PERFORM public.fail_spreadsheet_transaction_generation(v_other,'Changed reason');
    RAISE EXCEPTION 'changed failure replay accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
END $$;
RESET ROLE;
UPDATE public.documents SET project_id='a2520000-0000-4000-8000-000000000201'
  WHERE id='a2520000-0000-4000-8000-000000000301';
-- Legacy-style metadata claims cannot satisfy the A2-S2 contribution guard.
INSERT INTO public.spreadsheet_transaction_generations(id,organization_id,project_id,
  document_id,source_artifact_id,source_authority_version,status,expected_row_count,
  published_row_count,content_digest_sha256,completed_at)
VALUES ('a2520000-0000-4000-8000-000000000599',
  'a2520000-0000-4000-8000-000000000101','a2520000-0000-4000-8000-000000000201',
  'a2520000-0000-4000-8000-000000000301','a2520000-0000-4000-8000-000000000401',
  1,'complete',1,1,repeat('f',64),now());
SET LOCAL ROLE service_role;
DO $$ BEGIN
  IF (SELECT publication_state FROM public.read_spreadsheet_generation_publication(
    'a2520000-0000-4000-8000-000000000101',
    'a2520000-0000-4000-8000-000000000301'))<>'legacy_unverified' THEN
    RAISE EXCEPTION 'metadata-only generation not marked legacy unverified'; END IF;
END $$;
SELECT id AS verified_generation_id FROM public.spreadsheet_transaction_generations
  WHERE publication_request_key='generation-one' \gset
RESET ROLE;
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"a2520000-0000-4000-8000-000000000001"}';
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM public.decide_spreadsheet_contribution(
      'a2520000-0000-4000-8000-000000000201','a2520000-0000-4000-8000-000000000301',
      'include','a2520000-0000-4000-8000-000000000599',NULL,0,'metadata only','metadata-only');
    RAISE EXCEPTION 'metadata-only completed generation included';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
END $$;
SELECT * FROM public.decide_spreadsheet_contribution(
  'a2520000-0000-4000-8000-000000000201','a2520000-0000-4000-8000-000000000301',
  'include',:'verified_generation_id'::uuid,NULL,0,'include verified generation','include-one');
RESET ROLE;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
SET LOCAL ROLE service_role;
DO $$ DECLARE v_result record; BEGIN
  SELECT * INTO v_result FROM public.read_spreadsheet_generation_publication(
    'a2520000-0000-4000-8000-000000000101','a2520000-0000-4000-8000-000000000301');
  IF v_result.publication_state<>'complete' OR v_result.coverage_state<>'unassessed'
    OR v_result.serving_eligible IS TRUE THEN
    RAISE EXCEPTION 'unassessed contribution served'; END IF;
  BEGIN
    UPDATE public.spreadsheet_transaction_generation_rows SET source_record_id='tampered';
    RAISE EXCEPTION 'direct row update accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;
