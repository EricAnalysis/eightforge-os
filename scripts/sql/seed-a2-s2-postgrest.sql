-- Synthetic disposable PostgREST qualification data. Never run on production.
INSERT INTO public.organizations(id,name) VALUES ('a2530000-0000-4000-8000-000000000101','A2 S2 REST org');
INSERT INTO auth.users(id) VALUES ('a2530000-0000-4000-8000-000000000001');
INSERT INTO public.user_profiles(id,organization_id,role) VALUES
  ('a2530000-0000-4000-8000-000000000001','a2530000-0000-4000-8000-000000000101','owner');
INSERT INTO public.projects(id,organization_id,name) VALUES
  ('a2530000-0000-4000-8000-000000000201','a2530000-0000-4000-8000-000000000101','A2 S2 REST project');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type) VALUES
  ('a2530000-0000-4000-8000-000000000301','a2530000-0000-4000-8000-000000000101','a2530000-0000-4000-8000-000000000201','source.xlsx','a/rest-source.xlsx','transaction_data');
INSERT INTO public.extraction_source_artifacts(id,organization_id,source_document_id,
  source_sha256,storage_object_version,media_type_sniffed,byte_length,storage_bucket,storage_path,identity_origin)
VALUES
  ('a2530000-0000-4000-8000-000000000401','a2530000-0000-4000-8000-000000000101','a2530000-0000-4000-8000-000000000301',repeat('a',64),'v1','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',100,'documents','a/rest-source.xlsx','upload'),
  ('a2530000-0000-4000-8000-000000000402','a2530000-0000-4000-8000-000000000101','a2530000-0000-4000-8000-000000000301',repeat('b',64),'v2','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',100,'documents','a/rest-source.xlsx','processing');
