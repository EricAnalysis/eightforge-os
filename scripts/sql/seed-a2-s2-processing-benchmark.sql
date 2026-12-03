-- Disposable database only. This fixture intentionally persists until its database is dropped.
INSERT INTO public.organizations(id,name) VALUES
  ('a2580000-0000-4000-8000-000000000101','A2 S2 processing benchmark');
INSERT INTO auth.users(id) VALUES ('a2580000-0000-4000-8000-000000000001');
INSERT INTO public.user_profiles(id,organization_id,role) VALUES
  ('a2580000-0000-4000-8000-000000000001','a2580000-0000-4000-8000-000000000101','owner');
INSERT INTO public.projects(id,organization_id,name) VALUES
  ('a2580000-0000-4000-8000-000000000201','a2580000-0000-4000-8000-000000000101','A2 S2 processing benchmark');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type) VALUES
  ('a2580000-0000-4000-8000-000000000301','a2580000-0000-4000-8000-000000000101',
    'a2580000-0000-4000-8000-000000000201','bench.xlsx','a/processing-bench.xlsx','transaction_data');
INSERT INTO public.extraction_source_artifacts(
  id,organization_id,source_document_id,source_sha256,storage_object_version,
  media_type_sniffed,byte_length,storage_bucket,storage_path,identity_origin)
SELECT 'a2580000-0000-4000-8000-000000000401',
  'a2580000-0000-4000-8000-000000000101',
  'a2580000-0000-4000-8000-000000000301',
  encode(extensions.digest(convert_to('one actual downloaded workbook','UTF8'),'sha256'),'hex'),
  'benchmark-version',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  octet_length('one actual downloaded workbook'),'documents','a/processing-bench.xlsx','processing';
BEGIN;
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"a2580000-0000-4000-8000-000000000001"}';
SET LOCAL ROLE authenticated;
SELECT * FROM public.select_spreadsheet_source(
  'a2580000-0000-4000-8000-000000000301',
  'a2580000-0000-4000-8000-000000000401',0,
  'Synthetic processing benchmark source','processing-bench-select');
RESET ROLE;
COMMIT;
-- The bare PostgreSQL replay harness does not install Supabase's ordinary
-- service-role table grants. Add them only in this disposable benchmark DB
-- so the pre-existing legacy application writer can be compared over REST.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.transaction_data_rows,
  public.transaction_data_datasets TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
