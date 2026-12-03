-- Disposable PostgREST regression fixture for A2-S2 processing integration.
-- Synthetic identities only. Never run against production. Persists until the
-- disposable database is dropped; source selection is performed by the test.
INSERT INTO public.organizations(id, name) VALUES
  ('a25e0000-0000-4000-8000-000000000101', 'A2-S2 regression org'),
  ('a25e0000-0000-4000-8000-000000000102', 'A2-S2 regression other org');
INSERT INTO auth.users(id) VALUES ('a25e0000-0000-4000-8000-000000000001');
INSERT INTO public.user_profiles(id, organization_id, role) VALUES
  ('a25e0000-0000-4000-8000-000000000001', 'a25e0000-0000-4000-8000-000000000101', 'owner');
INSERT INTO public.projects(id, organization_id, name) VALUES
  ('a25e0000-0000-4000-8000-000000000201', 'a25e0000-0000-4000-8000-000000000101', 'A2-S2 regression project'),
  ('a25e0000-0000-4000-8000-000000000202', 'a25e0000-0000-4000-8000-000000000101', 'A2-S2 regression move target');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
SELECT ('a25e0000-0000-4000-8000-00000000030' || n)::uuid,
  'a25e0000-0000-4000-8000-000000000101', 'a25e0000-0000-4000-8000-000000000201',
  'd' || n || '.xlsx', 'a25e/d' || n || '.xlsx', 'transaction_data'
FROM generate_series(1, 5) n;
-- One immutable artifact per downloaded workbook version. A and B are two
-- versions of the same storage object for document 1.
INSERT INTO public.extraction_source_artifacts(
  id, organization_id, source_document_id, source_sha256, storage_object_version,
  media_type_sniffed, byte_length, storage_bucket, storage_path, identity_origin)
SELECT a.id::uuid, 'a25e0000-0000-4000-8000-000000000101', a.document::uuid,
  encode(extensions.digest(convert_to(a.bytes, 'UTF8'), 'sha256'), 'hex'), a.version,
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  octet_length(a.bytes), 'documents', a.path, 'processing'
FROM (VALUES
  ('a25e0000-0000-4000-8000-000000000401', 'a25e0000-0000-4000-8000-000000000301', 'regression workbook A', 'vA', 'a25e/d1.xlsx'),
  ('a25e0000-0000-4000-8000-000000000402', 'a25e0000-0000-4000-8000-000000000301', 'regression workbook B', 'vB', 'a25e/d1.xlsx'),
  ('a25e0000-0000-4000-8000-000000000403', 'a25e0000-0000-4000-8000-000000000302', 'regression workbook C', 'vC', 'a25e/d2.xlsx'),
  ('a25e0000-0000-4000-8000-000000000405', 'a25e0000-0000-4000-8000-000000000304', 'regression workbook E', 'vE', 'a25e/d4.xlsx'),
  ('a25e0000-0000-4000-8000-000000000406', 'a25e0000-0000-4000-8000-000000000305', 'regression workbook F', 'vF', 'a25e/d5.xlsx')
) AS a(id, document, bytes, version, path);
