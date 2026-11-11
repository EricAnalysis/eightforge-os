\set ON_ERROR_STOP on

-- Historical B8.4c source identity predates A1. Seed it only at the pre-A1
-- replay checkpoint; the final-schema fixture must publish through A1.
INSERT INTO public.organizations (id, name) VALUES
  ('b84b0000-0000-4000-8000-000000000001', 'B8.4b regression organization'),
  ('b8d00000-0000-4000-8000-000000000001', 'B8.3d regression organization');
INSERT INTO public.projects (id, organization_id, name) VALUES
  ('b84e0000-0000-4000-8000-000000000021',
   'b8d00000-0000-4000-8000-000000000001', 'B8.4c project');
INSERT INTO public.documents (id, organization_id, project_id, name, storage_path) VALUES
  ('b84e0000-0000-4000-8000-0000000000d1',
   'b8d00000-0000-4000-8000-000000000001',
   'b84e0000-0000-4000-8000-000000000021',
   'generic.pdf', 'b84e/generic.pdf');
INSERT INTO public.document_extractions (id, organization_id, document_id, data, created_at)
VALUES (
  'b84e0000-0000-4000-8000-000000000071',
  'b8d00000-0000-4000-8000-000000000001',
  'b84e0000-0000-4000-8000-0000000000d1',
  jsonb_build_object('extraction', jsonb_build_object(
    'runtime_identity_v1', jsonb_build_object('identity', jsonb_build_object(
      'deployment_revision', repeat('e', 40), 'deployment_environment', 'production')),
    'content_layers_v1', jsonb_build_object('pdf', jsonb_build_object('priced_schedule_reconstruction_v1',
      jsonb_build_object('pages', jsonb_build_array(jsonb_build_object('physical_page_number', 1,
        'customer_header_mapping_pins', jsonb_build_array(
          jsonb_build_object('revisionId', 'b84e0000-0000-4000-8000-000000000081', 'digest', repeat('9', 64)),
          jsonb_build_object('revisionId', 'b84e0000-0000-4000-8000-000000000081', 'digest', repeat('9', 64)))))))))),
  '2026-09-15T00:00:00Z');

-- A1's own backfill proof also needs genuine historical rows. Seed these at
-- the same version checkpoint instead of disabling its final-schema trigger.
INSERT INTO public.organizations(id, name) VALUES
  ('f9100000-0000-4000-8000-000000000001', 'A1 authority fixture'),
  ('f9100000-0000-4000-8000-000000000002', 'A1 mismatch fixture');
INSERT INTO public.documents(id, organization_id, name, storage_path) VALUES
  ('f9100000-0000-4000-8000-000000000014', 'f9100000-0000-4000-8000-000000000001', 'A1 historical document', 'a1/four'),
  ('f9100000-0000-4000-8000-000000000015', 'f9100000-0000-4000-8000-000000000001', 'A1 mismatch document', 'a1/five');
INSERT INTO public.document_extractions(id, document_id, organization_id, data, created_at)
VALUES
  ('f9100000-0000-4000-8000-000000000021',
   'f9100000-0000-4000-8000-000000000014', NULL,
   '{"extraction":{"text_preview":"historical source"}}'::jsonb,
   '2026-11-09 03:00:00.123456+00'),
  ('f9100000-0000-4000-8000-000000000022',
   'f9100000-0000-4000-8000-000000000014', NULL,
   '{"fields":{"detected_document_type":"contract"}}'::jsonb,
   '2026-11-09 03:00:00.123456+00'),
  ('f9100000-0000-4000-8000-000000000023',
   'f9100000-0000-4000-8000-000000000015',
   'f9100000-0000-4000-8000-000000000002',
   '{"extraction":{"text_preview":"cross tenant"}}'::jsonb, now());
