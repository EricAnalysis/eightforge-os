-- Rollback-only synthetic 200,000-row publication baseline; disposable DB only.
BEGIN;
INSERT INTO public.organizations(id,name) VALUES ('a2560000-0000-4000-8000-000000000101','A2 S2 bench org');
INSERT INTO auth.users(id) VALUES ('a2560000-0000-4000-8000-000000000001');
INSERT INTO public.user_profiles(id,organization_id,role) VALUES
  ('a2560000-0000-4000-8000-000000000001','a2560000-0000-4000-8000-000000000101','owner');
INSERT INTO public.projects(id,organization_id,name) VALUES
  ('a2560000-0000-4000-8000-000000000201','a2560000-0000-4000-8000-000000000101','A2 S2 bench project');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type) VALUES
  ('a2560000-0000-4000-8000-000000000301','a2560000-0000-4000-8000-000000000101','a2560000-0000-4000-8000-000000000201','bench.xlsx','a/bench.xlsx','transaction_data');
INSERT INTO public.extraction_source_artifacts(id,organization_id,source_document_id,
  source_sha256,storage_object_version,media_type_sniffed,byte_length,storage_bucket,storage_path,identity_origin)
VALUES ('a2560000-0000-4000-8000-000000000401','a2560000-0000-4000-8000-000000000101',
  'a2560000-0000-4000-8000-000000000301',repeat('a',64),'v1',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',100,'documents','a/bench.xlsx','upload');
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"a2560000-0000-4000-8000-000000000001"}';
SET LOCAL ROLE authenticated;
SELECT * FROM public.select_spreadsheet_source('a2560000-0000-4000-8000-000000000301',
  'a2560000-0000-4000-8000-000000000401',0,'bench source','bench-source');
RESET ROLE;
GRANT USAGE ON SCHEMA extensions TO service_role;
GRANT EXECUTE ON FUNCTION extensions.digest(bytea,text) TO service_role;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
SET LOCAL ROLE service_role;
CREATE TEMP TABLE a2_s2_benchmark_batches ON COMMIT DROP AS
  SELECT ((n-1)/150)::integer AS batch_index,
    jsonb_agg(jsonb_build_object('id','transaction:sheet:'||n,
      'evidence_ref','sheet:sheet:row:'||n,'source_sheet_name','Sheet',
      'source_row_number',n,'raw_row',jsonb_build_object('A',n),
      'invoice_number','I-'||n,'extended_cost',n) ORDER BY n)::text AS rows_text
  FROM generate_series(1,200000) n GROUP BY (n-1)/150;
ALTER TABLE a2_s2_benchmark_batches ADD COLUMN digest text;
UPDATE a2_s2_benchmark_batches SET digest=
  encode(extensions.digest(convert_to(rows_text,'UTF8'),'sha256'),'hex');
DO $$
DECLARE
  v_manifest text;
  v_generation uuid;
  v_start timestamptz;
  v_finish timestamptz;
  v_batch record;
  v_read record;
BEGIN
  SELECT encode(extensions.digest(convert_to(string_agg(digest,E'\n' ORDER BY batch_index),'UTF8'),'sha256'),'hex')
    INTO v_manifest FROM a2_s2_benchmark_batches;
  SELECT generation_id INTO v_generation FROM public.begin_spreadsheet_transaction_generation(
    'a2560000-0000-4000-8000-000000000101','a2560000-0000-4000-8000-000000000201',
    'a2560000-0000-4000-8000-000000000301','a2560000-0000-4000-8000-000000000401',
    1,200000,(SELECT count(*)::integer FROM a2_s2_benchmark_batches),v_manifest,'bench-generation');
  v_start:=clock_timestamp();
  FOR v_batch IN SELECT * FROM a2_s2_benchmark_batches ORDER BY batch_index LOOP
    PERFORM public.stage_spreadsheet_transaction_batch(v_generation,v_batch.batch_index,
      v_batch.rows_text,v_batch.digest);
  END LOOP;
  v_finish:=clock_timestamp();
  RAISE NOTICE 'A2-S2 stage rows=200000 batches=% elapsed_ms=%',
    (SELECT count(*) FROM a2_s2_benchmark_batches),
    round(extract(epoch FROM (v_finish-v_start))*1000,2);
  v_start:=clock_timestamp();
  PERFORM public.complete_spreadsheet_transaction_generation(v_generation,v_manifest);
  RAISE NOTICE 'A2-S2 finalize rows=200000 elapsed_ms=%',
    round(extract(epoch FROM (clock_timestamp()-v_start))*1000,2);
  v_start:=clock_timestamp();
  SELECT * INTO v_read FROM public.read_spreadsheet_generation_publication(
    'a2560000-0000-4000-8000-000000000101','a2560000-0000-4000-8000-000000000301');
  IF v_read.publication_state<>'complete' OR v_read.serving_eligible IS TRUE THEN
    RAISE EXCEPTION 'benchmark read breached serving boundary'; END IF;
  RAISE NOTICE 'A2-S2 current read elapsed_ms=%',
    round(extract(epoch FROM (clock_timestamp()-v_start))*1000,2);
  RAISE NOTICE 'A2-S2 row_count=% row_bytes=% batch_bytes=%',
    (SELECT count(*) FROM public.spreadsheet_transaction_generation_rows WHERE generation_id=v_generation),
    pg_relation_size('public.spreadsheet_transaction_generation_rows'),
    pg_relation_size('public.spreadsheet_transaction_generation_batches');
END $$;
EXPLAIN SELECT * FROM public.spreadsheet_transaction_generation_rows
  WHERE generation_id=(SELECT id FROM public.spreadsheet_transaction_generations
    WHERE publication_request_key='bench-generation');
ROLLBACK;
