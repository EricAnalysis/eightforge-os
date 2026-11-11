-- Disposable baseline, not a production performance budget. Rollback only.
BEGIN;
INSERT INTO public.organizations(id,name) VALUES
  ('a2520000-0000-4000-8000-000000000101','A2 S1 performance org');
INSERT INTO auth.users(id) VALUES ('a2520000-0000-4000-8000-000000000001');
INSERT INTO public.user_profiles(id,organization_id,role) VALUES
  ('a2520000-0000-4000-8000-000000000001','a2520000-0000-4000-8000-000000000101','owner');
INSERT INTO public.projects(id,organization_id,name) VALUES
  ('a2520000-0000-4000-8000-000000000201','a2520000-0000-4000-8000-000000000101','A2 S1 performance project');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type)
SELECT ('a2520000-0000-4000-8000-'||lpad(to_hex(i),12,'0'))::uuid,
  'a2520000-0000-4000-8000-000000000101',
  'a2520000-0000-4000-8000-000000000201',
  'sheet-'||i||'.xlsx','perf/sheet-'||i||'.xlsx','transaction_data'
FROM generate_series(1,100) i;
INSERT INTO public.extraction_source_artifacts(
  id,organization_id,source_document_id,source_sha256,storage_object_version,
  media_type_sniffed,byte_length,storage_bucket,storage_path,identity_origin)
SELECT ('a2530000-0000-4000-8000-'||lpad(to_hex(i),12,'0'))::uuid,
  'a2520000-0000-4000-8000-000000000101',
  ('a2520000-0000-4000-8000-'||lpad(to_hex(i),12,'0'))::uuid,
  lpad(to_hex(i),64,'0'),'v1','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  100,'documents','perf/sheet-'||i||'.xlsx','upload'
FROM generate_series(1,100) i;
-- Synthetic scale only. Parsing and Validator are deliberately excluded.
INSERT INTO public.transaction_data_rows(organization_id,project_id,document_id,
  source_sheet_name,source_row_number)
SELECT 'a2520000-0000-4000-8000-000000000101',
  'a2520000-0000-4000-8000-000000000201',
  ('a2520000-0000-4000-8000-'||lpad(to_hex((g % 100)+1),12,'0'))::uuid,
  'Sheet1',g
FROM generate_series(1,200000) g;
INSERT INTO public.spreadsheet_transaction_generations(
  id,organization_id,project_id,document_id,source_artifact_id,
  source_authority_version,status,expected_row_count,published_row_count,
  content_digest_sha256,completed_at)
SELECT ('a2540000-0000-4000-8000-'||lpad(to_hex(i),12,'0'))::uuid,
  'a2520000-0000-4000-8000-000000000101',
  'a2520000-0000-4000-8000-000000000201',
  ('a2520000-0000-4000-8000-'||lpad(to_hex(i),12,'0'))::uuid,
  ('a2530000-0000-4000-8000-'||lpad(to_hex(i),12,'0'))::uuid,
  1,'complete',2000,2000,lpad(to_hex(i),64,'0'),now()
FROM generate_series(1,100) i;
SET LOCAL request.jwt.claims = '{"role":"authenticated","sub":"a2520000-0000-4000-8000-000000000001"}';
DO $$
DECLARE
  v_start timestamptz;
  v_end integer;
  v_begin integer := 1;
  v_version integer := 0;
  v_doc uuid;
  v_art uuid;
  v_gen uuid;
  v_row record;
BEGIN
  FOREACH v_end IN ARRAY ARRAY[10,30,100] LOOP
    v_start := clock_timestamp();
    FOR i IN v_begin..v_end LOOP
      v_doc := ('a2520000-0000-4000-8000-'||lpad(to_hex(i),12,'0'))::uuid;
      v_art := ('a2530000-0000-4000-8000-'||lpad(to_hex(i),12,'0'))::uuid;
      PERFORM public.select_spreadsheet_source(v_doc,v_art,0,'performance fixture','perf-s-'||i);
    END LOOP;
    RAISE NOTICE 'source selections docs=% calls=% elapsed_ms=%',
      v_end,v_end-v_begin+1,
      round(extract(epoch FROM clock_timestamp()-v_start)*1000,2);
    v_start := clock_timestamp();
    FOR i IN v_begin..v_end LOOP
      v_doc := ('a2520000-0000-4000-8000-'||lpad(to_hex(i),12,'0'))::uuid;
      v_gen := ('a2540000-0000-4000-8000-'||lpad(to_hex(i),12,'0'))::uuid;
      PERFORM public.decide_spreadsheet_contribution(
        'a2520000-0000-4000-8000-000000000201',v_doc,'include',v_gen,NULL,
        v_version,'performance fixture','perf-c-'||i);
      v_version := v_version + 1;
    END LOOP;
    RAISE NOTICE 'contribution decisions docs=% calls=% elapsed_ms=%',
      v_end,v_end-v_begin+1,
      round(extract(epoch FROM clock_timestamp()-v_start)*1000,2);
    PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
    v_start := clock_timestamp();
    FOR j IN 1..20 LOOP
      SELECT count(*) INTO v_row FROM public.read_spreadsheet_contribution_authority(
        'a2520000-0000-4000-8000-000000000101',
        'a2520000-0000-4000-8000-000000000201');
      IF v_row.count<>v_end THEN RAISE EXCEPTION 'authority read count mismatch'; END IF;
    END LOOP;
    RAISE NOTICE 'current authority reads docs=% calls=20 elapsed_ms=%',
      v_end,round(extract(epoch FROM clock_timestamp()-v_start)*1000,2);
    PERFORM set_config('request.jwt.claims',
      '{"role":"authenticated","sub":"a2520000-0000-4000-8000-000000000001"}',true);
    v_begin := v_end+1;
  END LOOP;
END $$;
ROLLBACK;
