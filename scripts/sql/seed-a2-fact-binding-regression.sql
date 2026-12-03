-- Disposable PostgREST regression fixture for A2 normalized-fact binding (R1).
-- Synthetic identities only. Never run against production.
INSERT INTO public.organizations(id, name) VALUES
  ('a2fb0000-0000-4000-8000-000000000101', 'A2 fact binding regression org');
INSERT INTO public.projects(id, organization_id, name) VALUES
  ('a2fb0000-0000-4000-8000-000000000201', 'a2fb0000-0000-4000-8000-000000000101', 'A2 fact binding project');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type) VALUES
  ('a2fb0000-0000-4000-8000-000000000301', 'a2fb0000-0000-4000-8000-000000000101',
   'a2fb0000-0000-4000-8000-000000000201', 'fresh.pdf', 'a2fb/fresh.pdf', 'contract'),
  ('a2fb0000-0000-4000-8000-000000000302', 'a2fb0000-0000-4000-8000-000000000101',
   'a2fb0000-0000-4000-8000-000000000201', 'legacy.pdf', 'a2fb/legacy.pdf', 'contract');
-- Historical validation evidence that fact publication must never touch.
-- V1 R-3 (20261129020000): a complete run carries the revision its inputs were read at.
INSERT INTO public.project_validation_runs (project_id, triggered_by, rule_version, status, inputs_authority_revision)
VALUES ('a2fb0000-0000-4000-8000-000000000201', 'manual', '1.0.0', 'complete', 0);
-- Production-shaped history for the legacy document: one pre-A1 blob and the
-- legacy writer's active fact rows, with no A1 authority and no A2 generation.
-- The A1/A2 guards are disabled only for this seeding statement block.
BEGIN;
ALTER TABLE public.document_extractions DISABLE TRIGGER document_extractions_authority_guard;
ALTER TABLE public.document_extractions DISABLE TRIGGER document_extractions_fact_publication_guard;
INSERT INTO public.document_extractions(id, document_id, organization_id, data, created_at) VALUES
  ('a2fb0000-0000-4000-8000-000000000401', 'a2fb0000-0000-4000-8000-000000000302',
   'a2fb0000-0000-4000-8000-000000000101',
   '{"extraction":{"text_preview":"Legacy contract text"},"fields":{"typed_fields":{"contract_ceiling":"75"}}}',
   '2026-09-01T00:00:00Z');
INSERT INTO public.document_extractions(document_id, organization_id, field_key, field_type,
  field_value_number, source, confidence, status, created_at) VALUES
  ('a2fb0000-0000-4000-8000-000000000302', 'a2fb0000-0000-4000-8000-000000000101',
   'contract_ceiling', 'number', 75, 'heuristic_extraction', 0.7, 'active', '2026-09-01T00:00:01Z'),
  ('a2fb0000-0000-4000-8000-000000000302', 'a2fb0000-0000-4000-8000-000000000101',
   'legacy_only_key', 'number', 1, 'heuristic_extraction', 0.7, 'active', '2026-09-01T00:00:01Z');
ALTER TABLE public.document_extractions ENABLE TRIGGER document_extractions_authority_guard;
ALTER TABLE public.document_extractions ENABLE TRIGGER document_extractions_fact_publication_guard;
COMMIT;
