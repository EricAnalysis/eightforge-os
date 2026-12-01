-- Disposable database only. Run in a NEW psql session after scoped-same-source-reprocess.sql commits.
\set ON_ERROR_STOP 1
BEGIN;
SELECT set_config('request.jwt.claim.role', 'service_role', true);
DO $read$
DECLARE
  v_org uuid := '30000000-0000-4000-8000-000000000001';
  v_project uuid := '30000000-0000-4000-8000-000000000301';
  v_doc uuid := '30000000-0000-4000-8000-000000000101';
  v_sha text := '8844eb6245736f6a29b8bd19df049123f7f1f932cadeb6eb13e3fb3416ea07f9';
  v_override record; v_event record; v_authority record; v_generation record; v_fact record;
  v_publications integer; v_extractions integer; v_generations integer;
BEGIN
  SELECT * INTO v_override FROM public.document_fact_overrides
    WHERE document_id = v_doc AND field_key = 'effective_date' AND is_active;
  IF NOT FOUND OR v_override.value_json IS DISTINCT FROM '"2026-03-01"'::jsonb
     OR v_override.reviewed_source_sha256 IS DISTINCT FROM v_sha THEN
    RAISE EXCEPTION 'durable correction missing or changed'; END IF;
  SELECT * INTO v_event FROM public.activity_events
    WHERE entity_id = v_doc AND event_type = 'override_applied'
      AND new_value->>'override_id' = v_override.id::text
    ORDER BY created_at DESC LIMIT 1;
  IF NOT FOUND OR v_event.new_value->>'reviewed_source_sha256' IS DISTINCT FROM v_sha THEN
    RAISE EXCEPTION 'durable correction event missing'; END IF;
  SELECT a.*, p.source_artifact_id, p.source_sha256, p.predecessor_publication_id
    INTO v_authority FROM public.document_extraction_authority a
    JOIN public.document_extraction_publications p ON p.id = a.current_publication_id
    WHERE a.document_id = v_doc;
  IF NOT FOUND OR v_authority.source_sha256 IS DISTINCT FROM v_sha
     OR v_authority.predecessor_publication_id IS NULL THEN
    RAISE EXCEPTION 'durable second publication/source not current'; END IF;
  SELECT count(*) INTO v_publications FROM public.document_extraction_publications WHERE document_id = v_doc;
  SELECT count(*) INTO v_extractions FROM public.document_extractions WHERE document_id = v_doc AND field_key IS NULL;
  SELECT count(*) INTO v_generations FROM public.source_output_generations
    WHERE document_id = v_doc AND owner = 'normalization';
  IF (v_publications, v_extractions, v_generations) IS DISTINCT FROM (2, 2, 2) THEN
    RAISE EXCEPTION 'durable inventory mismatch: publications %, extractions %, generations %',
      v_publications, v_extractions, v_generations; END IF;
  IF (SELECT e.data #>> '{fields,typed_fields,effective_date}' FROM public.document_extractions e
      WHERE e.id = v_authority.preferred_extraction_id) IS DISTINCT FROM 'February 28, 2027' THEN
    RAISE EXCEPTION 'durable raw machine value missing'; END IF;
  SELECT * INTO v_generation FROM public.source_output_generations
    WHERE document_id = v_doc AND owner = 'normalization' ORDER BY attempt_ordinal DESC LIMIT 1;
  IF NOT FOUND OR v_generation.publication_id IS DISTINCT FROM v_authority.current_publication_id THEN
    RAISE EXCEPTION 'durable current A2 generation not tied to current A1 publication'; END IF;
  SELECT * INTO v_fact FROM public.read_a2_scoped_project_facts(v_org, v_project)
    WHERE document_id = v_doc AND field_key = 'effective_date';
  IF NOT FOUND OR v_fact.fact_scope IS DISTINCT FROM 'withheld'
     OR v_fact.field_value_text IS NOT NULL OR v_fact.field_value_date IS NOT NULL THEN
    RAISE EXCEPTION 'guarded reader exposed wrong machine value'; END IF;
  RAISE NOTICE 'DURABLE correction=%, event=%, publication=%, predecessor=%, extraction=%, generation=%, sha=%',
    v_override.id, v_event.id, v_authority.current_publication_id,
    v_authority.predecessor_publication_id, v_authority.preferred_extraction_id,
    v_generation.id, v_authority.source_sha256;
  RAISE NOTICE 'DURABLE inventory publications=% extractions=% normalization_generations=% machine_raw=% guarded_scope=% correction=%',
    v_publications, v_extractions, v_generations,
    (SELECT e.data #>> '{fields,typed_fields,effective_date}' FROM public.document_extractions e
      WHERE e.id = v_authority.preferred_extraction_id), v_fact.fact_scope, v_override.value_json;
  RAISE NOTICE 'DURABLE_SAME_SOURCE_CORRECTION_PERSISTED=PASS';
END $read$;
ROLLBACK;
